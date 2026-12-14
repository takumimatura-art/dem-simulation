import type { CppReplayFrame } from '../types/sim';

export interface ReplayBarCallbacks {
  readonly onSeekFrame: (index: number, frame: CppReplayFrame) => void;
  readonly onInterpolateFrame?: (
    frameA: CppReplayFrame,
    frameB: CppReplayFrame,
    alpha: number,
    simTime: number
  ) => void;
  readonly onPlayStateChange?: (playing: boolean) => void;
}

/**
 * Circular / decimation-aware frame buffer storing C++ WebSocket CDEM snapshots
 * paired with their telemetry stats for post-run 3D timeline scrubbing and replay.
 */
export class CppReplayBuffer {
  private readonly maxFrames: number;
  private readonly maxBytes: number;
  private frames: CppReplayFrame[] = [];
  private totalBytes = 0;
  private acceptStride = 1;
  private incomingCount = 0;
  private latestOffStride = false;

  constructor(maxFrames = 300, maxBytes = 256 * 1024 * 1024) {
    this.maxFrames = Math.max(2, Math.floor(maxFrames));
    this.maxBytes = Math.max(1024 * 1024, Math.floor(maxBytes));
  }

  public clear(): void {
    this.frames = [];
    this.totalBytes = 0;
    this.acceptStride = 1;
    this.incomingCount = 0;
    this.latestOffStride = false;
  }

  public getCount(): number {
    return this.frames.length;
  }

  public getLatestIndex(): number {
    return this.frames.length - 1;
  }

  public getTotalBytes(): number {
    return this.totalBytes;
  }

  public getLastSimTime(): number {
    if (this.frames.length === 0) return -1;
    return this.frames[this.frames.length - 1].simTime;
  }

  public getFrame(index: number): CppReplayFrame | null {
    if (index < 0 || index >= this.frames.length) return null;
    return this.frames[index];
  }

  public push(input: Omit<CppReplayFrame, 'frameIndex'>): number {
    const byteLen = input.compactBuffer.byteLength;
    if (byteLen > this.maxBytes) {
      return -1;
    }
    const seq = this.incomingCount++;

    // Always drop any temporary off-stride tail before deciding whether to keep or decimate.
    if (this.latestOffStride && this.frames.length > 0) {
      const popped = this.frames.pop();
      if (popped) {
        this.totalBytes = Math.max(0, this.totalBytes - popped.compactBuffer.byteLength);
      }
      this.latestOffStride = false;
    }

    // If capacity or byte budget would be exceeded, thin uniformly and double acceptStride.
    while (
      this.frames.length >= 4 &&
      (this.frames.length >= this.maxFrames || this.totalBytes + byteLen > this.maxBytes)
    ) {
      this.decimateHalf();
    }

    // Fallback drop-oldest if a single very large frame still needs headroom.
    while (this.frames.length > 0 && this.totalBytes + byteLen > this.maxBytes) {
      const removed = this.frames.shift();
      if (removed) {
        this.totalBytes = Math.max(0, this.totalBytes - removed.compactBuffer.byteLength);
      }
    }

    const frame: CppReplayFrame = {
      ...input,
      frameIndex: this.frames.length,
    };
    this.frames.push(frame);
    this.totalBytes += byteLen;
    this.latestOffStride = seq % this.acceptStride !== 0;
    return this.frames.length - 1;
  }

  private decimateHalf(): void {
    const kept: CppReplayFrame[] = [];
    let bytes = 0;
    for (let i = 0; i < this.frames.length; i++) {
      if (i % 2 === 0) {
        const f = this.frames[i];
        kept.push({ ...f, frameIndex: kept.length });
        bytes += f.compactBuffer.byteLength;
      }
    }
    this.frames = kept;
    this.totalBytes = bytes;
    this.acceptStride *= 2;
  }
}

/**
 * Bottom-center viewport timeline bar for rewinding, scrubbing, stepping,
 * and replaying completed or paused C++ DEM simulation frames.
 */
export class ReplayBar {
  private readonly root: HTMLDivElement;
  private readonly playBtn: HTMLButtonElement;
  private readonly prevBtn: HTMLButtonElement;
  private readonly nextBtn: HTMLButtonElement;
  private readonly speedSelect: HTMLSelectElement;
  private readonly scrubInput: HTMLInputElement;
  private readonly readoutEl: HTMLSpanElement;
  private readonly callbacks: ReplayBarCallbacks;

  private buffer: CppReplayBuffer | null = null;
  private currentIndex = 0;
  private playing = false;
  private playbackSpeed = 1.0;
  private rafId: number | null = null;
  private lastWallMs = 0;
  private playSimCursor = 0;

  constructor(container: HTMLElement, callbacks: ReplayBarCallbacks) {
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.className = 'replay-bar is-hidden';
    this.root.setAttribute('role', 'region');
    this.root.setAttribute('aria-label', 'タイムラインリプレイ');

    const controls = document.createElement('div');
    controls.className = 'replay-bar-controls';

    this.prevBtn = document.createElement('button');
    this.prevBtn.type = 'button';
    this.prevBtn.className = 'replay-btn';
    this.prevBtn.textContent = '⏮ -1';
    this.prevBtn.title = '1フレーム戻る';
    this.prevBtn.addEventListener('click', () => {
      this.stopPlayback();
      this.seekTo(this.currentIndex - 1);
    });

    this.playBtn = document.createElement('button');
    this.playBtn.type = 'button';
    this.playBtn.className = 'replay-btn is-primary';
    this.playBtn.textContent = '▶';
    this.playBtn.title = 'リプレイ再生 / 一時停止';
    this.playBtn.addEventListener('click', () => {
      this.setPlaying(!this.playing);
    });

    this.nextBtn = document.createElement('button');
    this.nextBtn.type = 'button';
    this.nextBtn.className = 'replay-btn';
    this.nextBtn.textContent = '+1 ⏭';
    this.nextBtn.title = '1フレーム進む';
    this.nextBtn.addEventListener('click', () => {
      this.stopPlayback();
      this.seekTo(this.currentIndex + 1);
    });

    this.speedSelect = document.createElement('select');
    this.speedSelect.className = 'replay-speed-select';
    this.speedSelect.title = '再生速度倍率';
    for (const speed of [0.25, 0.5, 1.0, 2.0, 4.0]) {
      const opt = document.createElement('option');
      opt.value = String(speed);
      opt.textContent = `${speed}x`;
      if (speed === 1.0) opt.selected = true;
      this.speedSelect.appendChild(opt);
    }
    this.speedSelect.addEventListener('change', () => {
      const parsed = Number(this.speedSelect.value);
      this.playbackSpeed = Number.isFinite(parsed) && parsed > 0 ? parsed : 1.0;
    });

    controls.append(this.prevBtn, this.playBtn, this.nextBtn, this.speedSelect);

    this.scrubInput = document.createElement('input');
    this.scrubInput.type = 'range';
    this.scrubInput.className = 'replay-scrub';
    this.scrubInput.min = '0';
    this.scrubInput.max = '0';
    this.scrubInput.step = '1';
    this.scrubInput.value = '0';
    this.scrubInput.setAttribute('aria-label', 'タイムライン位置');
    this.scrubInput.addEventListener('input', () => {
      this.stopPlayback();
      this.seekTo(Number(this.scrubInput.value));
    });

    this.readoutEl = document.createElement('span');
    this.readoutEl.className = 'replay-readout';
    this.readoutEl.textContent = 't = 0.00 s / 0.00 s · 0 rev · 0粒';

    this.root.append(controls, this.scrubInput, this.readoutEl);
    container.appendChild(this.root);
  }

  public isVisible(): boolean {
    return !this.root.classList.contains('is-hidden');
  }

  public isPlaying(): boolean {
    return this.playing;
  }

  public setVisible(visible: boolean): void {
    this.root.classList.toggle('is-hidden', !visible);
    if (!visible) {
      this.stopPlayback();
    }
  }

  public getCurrentIndex(): number {
    return this.currentIndex;
  }

  public syncFromBuffer(buffer: CppReplayBuffer, activeIndex?: number): void {
    this.buffer = buffer;
    const count = buffer.getCount();
    const maxIdx = Math.max(0, count - 1);
    this.scrubInput.min = '0';
    this.scrubInput.max = String(maxIdx);

    const targetIdx =
      activeIndex !== undefined
        ? Math.max(0, Math.min(maxIdx, Math.round(activeIndex)))
        : maxIdx;
    this.currentIndex = targetIdx;
    this.scrubInput.value = String(targetIdx);
    this.updateUI();
  }

  public seekTo(index: number): void {
    if (!this.buffer) return;
    const count = this.buffer.getCount();
    if (count === 0) return;

    const clamped = Math.max(0, Math.min(count - 1, Math.round(index)));
    const frame = this.buffer.getFrame(clamped);
    if (!frame) return;

    this.currentIndex = clamped;
    this.playSimCursor = frame.simTime;
    this.scrubInput.value = String(clamped);
    this.updateUI();
    this.callbacks.onSeekFrame(clamped, frame);
  }

  public setPlaying(playing: boolean): void {
    if (!this.buffer || this.buffer.getCount() < 2) {
      this.stopPlayback();
      return;
    }

    if (!playing) {
      this.stopPlayback();
      return;
    }

    const lastIdx = this.buffer.getCount() - 1;
    if (this.currentIndex >= lastIdx) {
      this.seekTo(0);
    }

    const curFrame = this.buffer.getFrame(this.currentIndex);
    this.playSimCursor = curFrame ? curFrame.simTime : 0;
    this.playing = true;
    this.lastWallMs = performance.now();
    this.playBtn.textContent = '⏸';
    this.callbacks.onPlayStateChange?.(true);
    this.scheduleNextTick();
  }

  public stopPlayback(): void {
    const wasPlaying = this.playing;
    this.playing = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.playBtn.textContent = '▶';
    if (wasPlaying) {
      this.callbacks.onPlayStateChange?.(false);
    }
  }

  public dispose(): void {
    this.stopPlayback();
    this.root.remove();
  }

  private scheduleNextTick(): void {
    if (!this.playing) return;
    this.rafId = requestAnimationFrame((nowMs) => {
      if (!this.playing || !this.buffer) return;
      const dtWallSec = Math.min(0.1, Math.max(0, (nowMs - this.lastWallMs) / 1000));
      this.lastWallMs = nowMs;

      const count = this.buffer.getCount();
      if (count < 2) {
        this.stopPlayback();
        return;
      }

      const lastIdx = count - 1;
      const lastFrame = this.buffer.getFrame(lastIdx);
      const firstFrame = this.buffer.getFrame(0);
      if (!lastFrame || !firstFrame) {
        this.stopPlayback();
        return;
      }

      // Advance cursor by simTime delta; fallback to uniform step if timestamps match.
      const totalSpan = lastFrame.simTime - firstFrame.simTime;
      if (totalSpan > 1e-6) {
        this.playSimCursor += dtWallSec * this.playbackSpeed;
        let targetIdx = this.currentIndex;
        while (targetIdx < lastIdx) {
          const nextFrame = this.buffer.getFrame(targetIdx + 1);
          if (!nextFrame || nextFrame.simTime > this.playSimCursor) break;
          targetIdx++;
        }
        if (targetIdx !== this.currentIndex) {
          this.currentIndex = targetIdx;
          const active = this.buffer.getFrame(targetIdx);
          if (active) {
            this.scrubInput.value = String(targetIdx);
            this.callbacks.onSeekFrame(targetIdx, active);
          }
        }
        if (this.currentIndex >= lastIdx || this.playSimCursor >= lastFrame.simTime) {
          this.stopPlayback();
          this.seekTo(lastIdx);
          return;
        }
        const fA = this.buffer.getFrame(this.currentIndex);
        const fB = this.buffer.getFrame(this.currentIndex + 1);
        if (fA && fB) {
          const span = fB.simTime - fA.simTime;
          const alpha = span > 1e-6 ? Math.max(0, Math.min(1, (this.playSimCursor - fA.simTime) / span)) : 0;
          this.callbacks.onInterpolateFrame?.(fA, fB, alpha, this.playSimCursor);
        }
        this.updateUI(Math.min(lastFrame.simTime, this.playSimCursor));
      } else {
        const nextIdx = this.currentIndex + 1;
        if (nextIdx > lastIdx) {
          this.stopPlayback();
          return;
        }
        this.seekTo(nextIdx);
        if (nextIdx >= lastIdx) {
          this.stopPlayback();
          return;
        }
      }

      this.scheduleNextTick();
    });
  }

  private updateUI(overrideSimTime?: number): void {
    const count = this.buffer?.getCount() ?? 0;
    const frame = this.buffer?.getFrame(this.currentIndex) ?? null;
    const endFrame = this.buffer?.getFrame(Math.max(0, count - 1)) ?? null;

    const disabled = count < 2;
    this.playBtn.disabled = disabled;
    this.scrubInput.disabled = disabled;
    this.prevBtn.disabled = disabled || this.currentIndex <= 0;
    this.nextBtn.disabled = disabled || this.currentIndex >= count - 1;

    const curT = overrideSimTime ?? (frame ? frame.simTime : 0);
    const maxT = endFrame ? endFrame.simTime : 0;
    const rev = frame ? frame.completedRevolutions : 0;
    const pCount = frame ? frame.totalParticles : 0;

    this.readoutEl.textContent = `t = ${curT.toFixed(2)} s / ${maxT.toFixed(2)} s · ${rev.toFixed(1)} rev · ${pCount}粒`;
  }
}
