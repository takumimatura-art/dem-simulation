import {
  CppHistoryRow,
  CppRevolutionRecord,
  CppStatsSnapshot,
  CppStatusMessage,
  DEFAULT_SELF_SEAL_THRESHOLD,
  InteractionState,
  MAX_PARTICLES,
  RegionZone3D,
  SimStats,
  StabilityStatus,
  ToolMode,
} from '../types/sim';

const STABILITY_LABELS: Record<StabilityStatus, string> = {
  stable: 'STABLE',
  warning: 'WARNING',
  unstable: 'UNSTABLE',
};

export type HudChartMode = 'flow' | 'packing' | 'drive' | 'rtd' | 'fourWay' | 'rotPerf' | 'chamberMass';

export const HUD_TREND_CAPACITY = 180;
export const HUD_TREND_MAX_ZONES = 8;

/**
 * Zero-GC fixed-capacity ring buffer for live HUD sparkline time-series plotting.
 */
export class HudTrendBuffer {
  public readonly capacity: number;
  public readonly sampleIntervalSec: number;
  public readonly simTime: Float32Array;
  public readonly inflowMassRate: Float32Array;
  public readonly gateMassRate: Float32Array;
  public readonly inflowParticleRate: Float32Array;
  public readonly gateParticleRate: Float32Array;
  public readonly drivePowerOrForce: Float32Array;
  public readonly reposeAngleDeg: Float32Array;
  public readonly zonePacking: Float32Array;

  private head = 0;
  private length = 0;
  private lastSampleTime = -Infinity;

  constructor(capacity = HUD_TREND_CAPACITY, sampleIntervalSec = 0.1) {
    this.capacity = Math.max(4, Math.floor(capacity));
    this.sampleIntervalSec = Math.max(0.01, sampleIntervalSec);
    this.simTime = new Float32Array(this.capacity);
    this.inflowMassRate = new Float32Array(this.capacity);
    this.gateMassRate = new Float32Array(this.capacity);
    this.inflowParticleRate = new Float32Array(this.capacity);
    this.gateParticleRate = new Float32Array(this.capacity);
    this.drivePowerOrForce = new Float32Array(this.capacity);
    this.reposeAngleDeg = new Float32Array(this.capacity);
    this.zonePacking = new Float32Array(HUD_TREND_MAX_ZONES * this.capacity);
  }

  public clear(): void {
    this.head = 0;
    this.length = 0;
    this.lastSampleTime = -Infinity;
  }

  public getCount(): number {
    return this.length;
  }

  public getChronologicalIndex(offset: number): number {
    if (this.length < this.capacity) {
      return offset;
    }
    return (this.head + offset) % this.capacity;
  }

  public maybePush(stats: SimStats, zones: readonly RegionZone3D[]): boolean {
    if (
      this.length > 0 &&
      (stats.simTime === 0 || stats.simTime < this.lastSampleTime - 1e-6)
    ) {
      this.clear();
    }
    if (
      this.length > 0 &&
      stats.simTime - this.lastSampleTime < this.sampleIntervalSec - 1e-6
    ) {
      return false;
    }

    const slot = this.head;
    this.simTime[slot] = stats.simTime;
    this.inflowMassRate[slot] = stats.inflowMassRate ?? 0;
    this.gateMassRate[slot] = stats.gateMassFlowRate ?? 0;
    this.inflowParticleRate[slot] = stats.inflowParticleRate ?? 0;
    this.gateParticleRate[slot] = stats.flowRate ?? 0;
    const wl = stats.wallLoad;
    this.drivePowerOrForce[slot] = wl
      ? wl.hasActiveDrive
        ? wl.emaPowerW
        : wl.emaForceN
      : 0;
    this.reposeAngleDeg[slot] = stats.dynamicReposeAngleDeg ?? 0;

    let zSlot = 0;
    for (let i = 0; i < zones.length && zSlot < HUD_TREND_MAX_ZONES; i++) {
      const z = zones[i];
      if (!z.enabled) continue;
      this.zonePacking[zSlot * this.capacity + slot] = (z.packingFraction ?? 0) * 100;
      zSlot++;
    }
    for (; zSlot < HUD_TREND_MAX_ZONES; zSlot++) {
      this.zonePacking[zSlot * this.capacity + slot] = 0;
    }

    this.head = (this.head + 1) % this.capacity;
    if (this.length < this.capacity) {
      this.length++;
    }
    this.lastSampleTime = stats.simTime;
    return true;
  }
}

function hexToCss(hex: number): string {
  return `#${(hex & 0xffffff).toString(16).padStart(6, '0')}`;
}

/**
 * Bottom-left telemetry HUD displaying 3D particle capacity, solver timing,
 * time-step stability, measurement gate flux, zone label counts, and active tool/interaction pill.
 */
export class SimHUD {
  private readonly rootEl: HTMLElement;
  private readonly bodyEl: HTMLDivElement;
  private readonly toggleBtnEl: HTMLButtonElement;
  private readonly compactSummaryEl: HTMLSpanElement;
  private readonly stabilityBadgeEl: HTMLSpanElement;
  private readonly interactionPillEl: HTMLSpanElement;
  private readonly particleCountEl: HTMLSpanElement;
  private readonly typeCountsEl: HTMLSpanElement;
  private readonly simTimeEl: HTMLSpanElement;
  private readonly capacityFillEl: HTMLDivElement;
  private readonly fpsEl: HTMLSpanElement;
  private readonly stepDetailEl: HTMLSpanElement;
  private readonly stabilityDetailEl: HTMLSpanElement;
  private readonly stabilitySubEl: HTMLSpanElement;
  private readonly fluxLabelEl: HTMLSpanElement;
  private readonly fluxValueEl: HTMLSpanElement;
  private readonly fluxSubEl: HTMLSpanElement;
  private readonly wallLoadValueEl: HTMLSpanElement;
  private readonly wallLoadSubEl: HTMLSpanElement;
  private readonly chartBlockEl: HTMLDivElement;
  private readonly chartCanvasEl: HTMLCanvasElement;
  private readonly chartCtx: CanvasRenderingContext2D | null;
  private readonly chartLegendEl: HTMLDivElement;
  private readonly chartTabBtns = new Map<HudChartMode, HTMLButtonElement>();
  private readonly trendBuffer = new HudTrendBuffer();
  private chartMode: HudChartMode = 'flow';
  private rtdZoneCursor = 0;

  private lastStability: StabilityStatus | null = null;
  private isCompact = false;

  // C++20 telemetry history for HUD chart rendering
  private cppStats: CppStatsSnapshot | null = null;
  private cppHistory: CppHistoryRow[] = [];
  private cppRevolutions: CppRevolutionRecord[] = [];

  constructor(container: HTMLElement) {
    this.rootEl = document.createElement('section');
    this.rootEl.className = 'sim-hud glass-panel';
    this.rootEl.setAttribute('aria-label', 'Simulation Telemetry');

    // Top row: HUD label + active tool/interaction pill + stability badge + collapse toggle
    const topRow = document.createElement('div');
    topRow.className = 'hud-top-row';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'hud-title-wrap';

    const titleEl = document.createElement('span');
    titleEl.className = 'hud-title';
    titleEl.textContent = '3D Telemetry';

    this.compactSummaryEl = document.createElement('span');
    this.compactSummaryEl.className = 'hud-compact-summary mono-num is-hidden';
    this.compactSummaryEl.textContent = '60 FPS · 0';

    titleWrap.append(titleEl, this.compactSummaryEl);

    const badgesEl = document.createElement('div');
    badgesEl.className = 'hud-badges';

    this.interactionPillEl = document.createElement('span');
    this.interactionPillEl.className = 'interaction-pill is-active is-camera';
    this.interactionPillEl.textContent = 'CAMERA ORBIT';

    this.stabilityBadgeEl = document.createElement('span');
    this.stabilityBadgeEl.className = 'status-badge status-badge--stable';
    this.stabilityBadgeEl.textContent = 'STABLE';

    this.toggleBtnEl = document.createElement('button');
    this.toggleBtnEl.type = 'button';
    this.toggleBtnEl.className = 'hud-collapse-btn';
    this.toggleBtnEl.title = 'テレメトリ HUD を折りたたむ / 展開';
    this.toggleBtnEl.setAttribute('aria-label', 'Toggle HUD compact mode');
    this.toggleBtnEl.textContent = '−';
    this.toggleBtnEl.addEventListener('click', () => {
      this.isCompact = !this.isCompact;
      this.rootEl.classList.toggle('is-compact', this.isCompact);
      this.bodyEl.classList.toggle('is-hidden', this.isCompact);
      this.compactSummaryEl.classList.toggle('is-hidden', !this.isCompact);
      this.toggleBtnEl.textContent = this.isCompact ? '+' : '−';
    });

    badgesEl.append(this.interactionPillEl, this.stabilityBadgeEl, this.toggleBtnEl);
    topRow.append(titleWrap, badgesEl);

    this.bodyEl = document.createElement('div');
    this.bodyEl.className = 'hud-body';

    // Particle capacity block
    const capacityBlock = document.createElement('div');
    capacityBlock.className = 'hud-capacity-block';

    const capLine = document.createElement('div');
    capLine.className = 'hud-metric-line';

    const capLabel = document.createElement('span');
    capLabel.className = 'hud-metric-label';
    capLabel.textContent = 'Particles';

    this.particleCountEl = document.createElement('span');
    this.particleCountEl.className = 'hud-metric-value mono-num';
    this.particleCountEl.textContent = `0 / ${MAX_PARTICLES.toLocaleString()}`;

    capLine.append(capLabel, this.particleCountEl);

    const capTrack = document.createElement('div');
    capTrack.className = 'capacity-track';
    this.capacityFillEl = document.createElement('div');
    this.capacityFillEl.className = 'capacity-fill';
    capTrack.append(this.capacityFillEl);

    const capSubRow = document.createElement('div');
    capSubRow.className = 'hud-capacity-subrow mono-num';

    this.typeCountsEl = document.createElement('span');
    this.typeCountsEl.className = 'hud-type-counts';
    this.typeCountsEl.textContent = 'A: 0 · B: 0 · C: 0';

    this.simTimeEl = document.createElement('span');
    this.simTimeEl.className = 'hud-sim-time';
    this.simTimeEl.title = 'シミュレーション経過時間 [s]';
    this.simTimeEl.textContent = 't = 0.00 s';

    capSubRow.append(this.typeCountsEl, this.simTimeEl);
    capacityBlock.append(capLine, capTrack, capSubRow);

    // Metrics grid
    const grid = document.createElement('div');
    grid.className = 'hud-grid';

    const perfCard = createHudCard('Performance');
    this.fpsEl = perfCard.valueEl;
    this.stepDetailEl = perfCard.subEl;

    const stabCard = createHudCard('Solver Stability');
    this.stabilityDetailEl = stabCard.valueEl;
    this.stabilitySubEl = stabCard.subEl;
    this.stabilitySubEl.textContent = 'dt -- · -- sub';

    const fluxCard = createHudCard('Measurement Gate');
    fluxCard.cardEl.style.gridColumn = 'span 2';
    this.fluxLabelEl = fluxCard.labelEl;
    this.fluxValueEl = fluxCard.valueEl;
    this.fluxSubEl = fluxCard.subEl;

    const wallCard = createHudCard('Wall Load (EMA 0.2s)');
    wallCard.cardEl.style.gridColumn = 'span 2';
    this.wallLoadValueEl = wallCard.valueEl;
    this.wallLoadSubEl = wallCard.subEl;
    this.wallLoadValueEl.textContent = '壁面反力 0.00 N';
    this.wallLoadSubEl.textContent = '静止境界';

    grid.append(perfCard.cardEl, stabCard.cardEl, fluxCard.cardEl, wallCard.cardEl);

    // Live Telemetry Mini-Chart (Time-Series Sparkline & RTD E(t)/F(t) Histogram)
    this.chartBlockEl = document.createElement('div');
    this.chartBlockEl.className = 'hud-chart-block';

    const chartHeader = document.createElement('div');
    chartHeader.className = 'hud-chart-header';

    const chartTitle = document.createElement('span');
    chartTitle.className = 'hud-chart-title';
    chartTitle.textContent = 'Live Waveform';

    const chartTabs = document.createElement('div');
    chartTabs.className = 'hud-chart-tabs';

    const modes: readonly { id: HudChartMode; label: string }[] = [
      { id: 'flow', label: '流量・収支' },
      { id: 'packing', label: '充填率 φ' },
      { id: 'drive', label: '負荷・安息角' },
      { id: 'rtd', label: 'RTD E(t)' },
      { id: 'fourWay', label: '4経路輸送' },
      { id: 'chamberMass', label: '3室質量' },
      { id: 'rotPerf', label: '1回転別' },
    ];

    for (const m of modes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `hud-chart-tab-btn ${
        m.id === this.chartMode ? 'is-active' : ''
      }`;
      btn.textContent = m.label;
      btn.addEventListener('click', () => {
        if (this.chartMode === m.id && m.id === 'rtd') {
          this.rtdZoneCursor++;
        }
        this.chartMode = m.id;
        for (const [id, b] of this.chartTabBtns) {
          b.classList.toggle('is-active', id === this.chartMode);
        }
      });
      this.chartTabBtns.set(m.id, btn);
      chartTabs.append(btn);
    }

    chartHeader.append(chartTitle, chartTabs);

    this.chartCanvasEl = document.createElement('canvas');
    this.chartCanvasEl.className = 'hud-chart-canvas';
    this.chartCanvasEl.width = 640;
    this.chartCanvasEl.height = 236;
    this.chartCtx = this.chartCanvasEl.getContext('2d');

    this.chartLegendEl = document.createElement('div');
    this.chartLegendEl.className = 'hud-chart-legend mono-num';
    this.chartLegendEl.textContent = '供給 0.00 kg/s · 通過 0.00 kg/s';

    this.chartBlockEl.append(chartHeader, this.chartCanvasEl, this.chartLegendEl);

    this.bodyEl.append(capacityBlock, grid, this.chartBlockEl);
    this.rootEl.append(topRow, this.bodyEl);
    container.append(this.rootEl);
  }

  public update(
    stats: SimStats,
    measurementLabel: string,
    _interaction: InteractionState,
    toolMode: ToolMode = 'camera',
    zones: readonly RegionZone3D[] = [],
    _unlabeledCount = 0
  ): void {
    // Particle count & capacity bar (uses stats.maxParticles dynamically)
    this.particleCountEl.textContent = `${stats.particleCount.toLocaleString()} / ${stats.maxParticles.toLocaleString()}`;
    const ratio = stats.maxParticles > 0 ? Math.min(1, stats.particleCount / stats.maxParticles) : 0;
    this.capacityFillEl.style.width = `${(ratio * 100).toFixed(1)}%`;
    if (stats.typeCounts) {
      const [cA, cB, cC] = stats.typeCounts;
      this.typeCountsEl.textContent =
        cC > 0
          ? `A: ${cA.toLocaleString()} · B: ${cB.toLocaleString()} · C: ${cC.toLocaleString()}`
          : `A: ${cA.toLocaleString()} · B: ${cB.toLocaleString()}`;
    } else {
      this.typeCountsEl.textContent = '';
    }

    // Sim time, FPS & step time
    const fpsRounded = Math.round(stats.fps);
    this.simTimeEl.textContent = `t = ${stats.simTime.toFixed(2)} s`;
    this.fpsEl.textContent = `${fpsRounded} FPS`;
    this.stepDetailEl.textContent = `Physics ${stats.stepTimeMs.toFixed(2)} ms`;
    this.compactSummaryEl.textContent = `${fpsRounded} FPS · ${stats.particleCount.toLocaleString()} · t=${stats.simTime.toFixed(1)}s`;

    // Stability badge & details
    if (stats.stability !== this.lastStability) {
      this.stabilityBadgeEl.className = `status-badge status-badge--${stats.stability}`;
      this.stabilityBadgeEl.textContent = STABILITY_LABELS[stats.stability];
      this.lastStability = stats.stability;
    }
    this.stabilityDetailEl.textContent = `ovl ${(stats.maxOverlapRatio * 100).toFixed(1)}%`;
    this.stabilitySubEl.textContent = `dt ${(stats.dt * 1000).toFixed(2)}ms · ${stats.substeps} sub`;

    // Measurement gate flux & supply vs. transfer mass balance
    this.fluxLabelEl.textContent = measurementLabel || 'Measurement Gate';
    const massFlow = stats.gateMassFlowRate ?? 0;
    this.fluxValueEl.textContent = `${stats.flowRate.toFixed(1)} /s · ${massFlow.toFixed(2)} kg/s`;
    const crossedMass = stats.totalCrossedMass ?? 0;
    const inMass = stats.inflowMassRate ?? 0;
    const diffMass = stats.massBalanceDiff ?? inMass - massFlow;
    const sign = diffMass > 0.005 ? '+' : '';
    const balanceTag =
      inMass <= 1e-4 && massFlow <= 1e-4
        ? '待機'
        : Math.abs(diffMass) <= Math.max(0.05, inMass * 0.1)
          ? '定常均衡'
          : diffMass > 0
            ? '上流蓄積'
            : '下流排出';
    let crossedTypePart = '';
    if (stats.gateCrossedByType) {
      const [gA, gB, gC] = stats.gateCrossedByType;
      crossedTypePart =
        gC > 0 ? ` (A:${gA}/B:${gB}/C:${gC})` : ` (A:${gA}/B:${gB})`;
    }
    const backflowRatio = stats.gateBackflowRatio ?? 0;
    const netMassFlow = stats.gateNetMassFlowRate ?? massFlow;
    const dirPart =
      massFlow > 1e-4
        ? ` · 正味 ${netMassFlow.toFixed(2)}kg/s (逆流 ${(backflowRatio * 100).toFixed(0)}%)`
        : '';
    this.fluxSubEl.textContent = `通過 ${stats.totalCrossed.toLocaleString()}個${crossedTypePart} (${crossedMass.toFixed(1)}kg)${dirPart} · 供給 ${inMass.toFixed(2)}kg/s (ΔM ${sign}${diffMass.toFixed(2)}kg/s: ${balanceTag})`;

    // Wall reaction force, torque, power draw, rotational Froude number & dynamic angle of repose
    const wl = stats.wallLoad;
    const fr = stats.froudeNumber ?? 0;
    const frPart = fr > 0 ? ` · フルード数 Fr ${fr.toFixed(4)}` : ' · Fr 0.0000';
    const thetaR = stats.dynamicReposeAngleDeg ?? 0;
    const thetaPart = thetaR > 0.05 ? ` · 安息角 θr ${thetaR.toFixed(1)}°` : '';
    if (wl) {
      this.wallLoadValueEl.textContent = `壁面反力 ${wl.emaForceN.toFixed(2)} N${frPart}${thetaPart}`;
      this.wallLoadSubEl.textContent = wl.hasActiveDrive
        ? `トルク ${wl.emaTorqueNm.toFixed(3)} N·m · 動力 ${wl.emaPowerW.toFixed(2)} W`
        : `静止境界 (回転・振動なし)${thetaPart}`;
    } else {
      this.wallLoadValueEl.textContent = `壁面反力 0.00 N${frPart}${thetaPart}`;
      this.wallLoadSubEl.textContent = '静止境界';
    }

    // Active tool pill
    if (toolMode === 'place-spawner') {
      this.interactionPillEl.className = 'interaction-pill is-active is-place-spawner';
      this.interactionPillEl.textContent = 'PLACE SPAWNER';
    } else if (toolMode === 'place-zone') {
      this.interactionPillEl.className = 'interaction-pill is-active is-place-zone';
      this.interactionPillEl.textContent = 'PLACE ZONE';
    } else {
      this.interactionPillEl.className = 'interaction-pill is-active is-camera';
      this.interactionPillEl.textContent = 'CAMERA ORBIT';
    }

    // Live waveform & RTD mini-chart
    this.trendBuffer.maybePush(stats, zones);
    this.renderLiveChart(stats, zones);
  }

/**
   * Exports the current live waveform / RTD histogram canvas with a dark slate background
   * and legend caption as a publication-ready PNG Data URL.
   */
  public captureChartDataUrl(): string {
    const srcW = this.chartCanvasEl.width;
    const srcH = this.chartCanvasEl.height;
    const outCanvas = document.createElement("canvas");
    outCanvas.width = srcW;
    outCanvas.height = srcH + 34;
    const ctx = outCanvas.getContext("2d");
    if (!ctx) {
      return this.chartCanvasEl.toDataURL("image/png");
    }
    ctx.fillStyle = "#0b0f19";
    ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);
    ctx.drawImage(this.chartCanvasEl, 0, 0);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "600 15px \"JetBrains Mono\", ui-monospace, monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(this.chartLegendEl.textContent || "", 16, srcH + 17);
    return outCanvas.toDataURL("image/png");
  }

  public setCppTelemetry(msg: CppStatusMessage | null): void {
    if (!msg) {
      this.cppStats = null;
      this.cppHistory = [];
      this.cppRevolutions = [];
      return;
    }

    if (msg.history) {
      this.cppHistory = msg.history;
    } else if (msg.latestHistoryRow) {
      const lastT =
        this.cppHistory.length > 0
          ? this.cppHistory[this.cppHistory.length - 1].simTimeSec
          : -1;
      if (msg.latestHistoryRow.simTimeSec < lastT - 1e-6) {
        this.cppHistory = [msg.latestHistoryRow];
      } else if (msg.latestHistoryRow.simTimeSec > lastT + 1e-6) {
        this.cppHistory.push(msg.latestHistoryRow);
      }
    }
    if (msg.revolutions) this.cppRevolutions = msg.revolutions;
    if (msg.stats) this.cppStats = msg.stats;
  }

  public dispose(): void {
    this.rootEl.remove();
  }

  private renderLiveChart(
    stats: SimStats,
    zones: readonly RegionZone3D[]
  ): void {
    const ctx = this.chartCtx;
    if (!ctx) return;

    const w = this.chartCanvasEl.width;
    const h = this.chartCanvasEl.height;
    ctx.clearRect(0, 0, w, h);

    const hasRightAxis = this.chartMode === 'drive' || this.chartMode === 'rtd';
    const padL = 68;
    const padR = hasRightAxis ? 56 : 18;
    const padT = 30;
    const padB = 34;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const n = this.trendBuffer.getCount();
    const enabledZones = zones.filter((z) => z.enabled);
    const windowSpanSec =
      (this.trendBuffer.capacity - 1) * this.trendBuffer.sampleIntervalSec;
    const xTicksTime: readonly [string, string, string] = [
      `-${windowSpanSec.toFixed(0)}s`,
      `-${(windowSpanSec * 0.5).toFixed(0)}s`,
      `t=${stats.simTime.toFixed(1)}s`,
    ];

    if (this.chartMode === 'flow') {
      let rawMax = 0.05;
      let useParticleRate = true;
      for (let i = 0; i < n; i++) {
        const idx = this.trendBuffer.getChronologicalIndex(i);
        const im = this.trendBuffer.inflowMassRate[idx];
        const gm = this.trendBuffer.gateMassRate[idx];
        if (im > 1e-4 || gm > 1e-4) {
          useParticleRate = false;
        }
      }
      for (let i = 0; i < n; i++) {
        const idx = this.trendBuffer.getChronologicalIndex(i);
        const v1 = useParticleRate
          ? this.trendBuffer.inflowParticleRate[idx]
          : this.trendBuffer.inflowMassRate[idx];
        const v2 = useParticleRate
          ? this.trendBuffer.gateParticleRate[idx]
          : this.trendBuffer.gateMassRate[idx];
        if (v1 > rawMax) rawMax = v1;
        if (v2 > rawMax) rawMax = v2;
      }
      const maxVal = niceAxisMax(rawMax * 1.1);
      const unit = useParticleRate ? '/s' : 'kg/s';

      this.drawChartAxes(ctx, {
        padL,
        padT,
        plotW,
        plotH,
        leftMax: maxVal,
        leftUnit: unit,
        leftColor: '#94a3b8',
        xTicks: xTicksTime,
      });

      this.drawTrendSeries(
        ctx,
        n,
        (idx) =>
          useParticleRate
            ? this.trendBuffer.inflowParticleRate[idx]
            : this.trendBuffer.inflowMassRate[idx],
        maxVal,
        '#38bdf8',
        padL,
        padT,
        plotW,
        plotH
      );
      this.drawTrendSeries(
        ctx,
        n,
        (idx) =>
          useParticleRate
            ? this.trendBuffer.gateParticleRate[idx]
            : this.trendBuffer.gateMassRate[idx],
        maxVal,
        '#34d399',
        padL,
        padT,
        plotW,
        plotH
      );

      const curIn = useParticleRate
        ? (stats.inflowParticleRate ?? 0).toFixed(1)
        : (stats.inflowMassRate ?? 0).toFixed(2);
      const curGate = useParticleRate
        ? stats.flowRate.toFixed(1)
        : (stats.gateMassFlowRate ?? 0).toFixed(2);
      this.chartLegendEl.textContent = `■ 供給 ${curIn} ${unit} (水色) · ■ ゲート通過 ${curGate} ${unit} (緑)`;
    } else if (this.chartMode === 'packing') {
      const zLimit = Math.min(enabledZones.length, HUD_TREND_MAX_ZONES);
      let rawMaxPhi = 40;
      for (let z = 0; z < zLimit; z++) {
        const threshPct =
          (enabledZones[z].selfSealThreshold ?? DEFAULT_SELF_SEAL_THRESHOLD) * 100;
        if (threshPct + 8 > rawMaxPhi) rawMaxPhi = threshPct + 8;
        for (let i = 0; i < n; i++) {
          const idx = this.trendBuffer.getChronologicalIndex(i);
          const val =
            this.trendBuffer.zonePacking[z * this.trendBuffer.capacity + idx];
          if (val + 5 > rawMaxPhi) rawMaxPhi = val + 5;
        }
      }
      const maxPhi = Math.min(100, niceAxisMax(rawMaxPhi));

      this.drawChartAxes(ctx, {
        padL,
        padT,
        plotW,
        plotH,
        leftMax: maxPhi,
        leftUnit: 'φ [%]',
        leftColor: '#94a3b8',
        xTicks: xTicksTime,
      });

      if (zLimit > 0) {
        const primaryThresh =
          (enabledZones[0].selfSealThreshold ?? DEFAULT_SELF_SEAL_THRESHOLD) * 100;
        const ty = padT + plotH * (1 - Math.min(1, primaryThresh / maxPhi));
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.65)';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([7, 5]);
        ctx.beginPath();
        ctx.moveTo(padL, ty);
        ctx.lineTo(padL + plotW, ty);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = 'rgba(110, 231, 183, 0.85)';
        ctx.font = '600 17px "JetBrains Mono", ui-monospace, monospace';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillText(`閾値 ${primaryThresh.toFixed(0)}%`, padL + plotW - 4, Math.max(padT + 16, ty - 3));
      }

      const parts: string[] = [];
      for (let z = 0; z < zLimit; z++) {
        const zone = enabledZones[z];
        const color = hexToCss(zone.colorHex);
        const cap = this.trendBuffer.capacity;
        this.drawTrendSeries(
          ctx,
          n,
          (idx) => this.trendBuffer.zonePacking[z * cap + idx],
          maxPhi,
          color,
          padL,
          padT,
          plotW,
          plotH
        );
        parts.push(
          `${zone.label} ${((zone.packingFraction ?? 0) * 100).toFixed(1)}%`
        );
      }
      this.chartLegendEl.textContent =
        parts.length > 0
          ? `${parts.join(' · ')} (破線=シール閾値)`
          : '有効な計測ゾーンがありません';
    } else if (this.chartMode === 'drive') {
      let rawMaxLoad = 1.0;
      for (let i = 0; i < n; i++) {
        const idx = this.trendBuffer.getChronologicalIndex(i);
        const v = this.trendBuffer.drivePowerOrForce[idx];
        if (v > rawMaxLoad) rawMaxLoad = v;
      }
      const maxLoad = niceAxisMax(rawMaxLoad * 1.1);
      const maxAngle = 60.0;
      const wl = stats.wallLoad;
      const loadUnit = wl?.hasActiveDrive ? 'P [W]' : 'F [N]';

      this.drawChartAxes(ctx, {
        padL,
        padT,
        plotW,
        plotH,
        leftMax: maxLoad,
        leftUnit: loadUnit,
        leftColor: '#fbbf24',
        rightMax: maxAngle,
        rightUnit: 'θr [°]',
        rightColor: '#c4b5fd',
        xTicks: xTicksTime,
      });

      this.drawTrendSeries(
        ctx,
        n,
        (idx) => this.trendBuffer.drivePowerOrForce[idx],
        maxLoad,
        '#fbbf24',
        padL,
        padT,
        plotW,
        plotH
      );
      this.drawTrendSeries(
        ctx,
        n,
        (idx) => this.trendBuffer.reposeAngleDeg[idx],
        maxAngle,
        '#a78bfa',
        padL,
        padT,
        plotW,
        plotH
      );
      const loadText = wl?.hasActiveDrive
        ? `動力 ${wl.emaPowerW.toFixed(2)}W`
        : `反力 ${(wl?.emaForceN ?? 0).toFixed(2)}N`;
      const theta = (stats.dynamicReposeAngleDeg ?? 0).toFixed(1);
      this.chartLegendEl.textContent = `■ ${loadText} (黄) · ■ 動的安息角 θr ${theta}° (紫)`;
    } else if (this.chartMode === 'rtd') {
      // RTD E(t) & F(t) live histogram preview
      if (enabledZones.length === 0) {
        this.drawChartAxes(ctx, {
          padL,
          padT,
          plotW,
          plotH,
          leftMax: 1.0,
          leftUnit: 'E(t)',
          leftColor: '#94a3b8',
          rightMax: 1.0,
          rightUnit: 'F(t)',
          rightColor: '#fbbf24',
          xTicks: ['0s', '6s', '12s'],
        });
        this.chartLegendEl.textContent = '有効な計測ゾーンがありません';
        return;
      }
      const zIdx = this.rtdZoneCursor % enabledZones.length;
      const zone = enabledZones[zIdx];
      const eBins = zone.rtd?.previewETotal;
      const fBins = zone.rtd?.previewFTotal;
      const maxT = zone.rtd?.previewMaxTime ?? 12;
      const nOut = zone.rtd?.total.sampleCount ?? 0;

      let rawMaxE = 0.1;
      if (eBins && eBins.length > 0 && nOut > 0) {
        rawMaxE = 1e-4;
        for (let b = 0; b < eBins.length; b++) {
          if (eBins[b] > rawMaxE) rawMaxE = eBins[b];
        }
        rawMaxE *= 1.12;
      }
      const maxE = niceAxisMax(rawMaxE);

      this.drawChartAxes(ctx, {
        padL,
        padT,
        plotW,
        plotH,
        leftMax: maxE,
        leftUnit: 'E(t)',
        leftColor: hexToCss(zone.colorHex),
        rightMax: 1.0,
        rightUnit: 'F(t)',
        rightColor: '#fbbf24',
        xTicks: ['0s', `${(maxT * 0.5).toFixed(1)}s`, `${maxT.toFixed(1)}s`],
      });

      if (eBins && fBins && eBins.length > 0 && nOut > 0) {
        const binCount = eBins.length;
        const barW = plotW / binCount;
        const barColor = hexToCss(zone.colorHex);

        ctx.fillStyle = barColor;
        ctx.globalAlpha = 0.6;
        for (let b = 0; b < binCount; b++) {
          const bh = Math.min(plotH, (eBins[b] / maxE) * plotH);
          const bx = padL + b * barW + 1;
          const by = padT + plotH - bh;
          ctx.fillRect(bx, by, Math.max(1.5, barW - 2), bh);
        }
        ctx.globalAlpha = 1.0;

        // Overlay F(t) cumulative curve in amber
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        for (let b = 0; b < binCount; b++) {
          const fx = padL + (b + 0.5) * barW;
          const fy = padT + plotH * (1 - Math.min(1, Math.max(0, fBins[b])));
          if (b === 0) ctx.moveTo(fx, fy);
          else ctx.lineTo(fx, fy);
        }
        ctx.stroke();
      }
      const meanT =
        nOut > 0 ? `${(zone.rtd?.total.meanRtd ?? 0).toFixed(2)}s` : '--';
      this.chartLegendEl.textContent = `[${zone.label}] E(t)棒 · F(t)累積線 · t̄=${meanT} (N=${nOut}, 0..${maxT.toFixed(1)}s)`;
    } else if (this.chartMode === 'fourWay') {
      const hRows = this.cppHistory;
      if (hRows.length >= 2) {
        let maxCnt = 5;
        for (const r of hRows) {
          maxCnt = Math.max(maxCnt, r.rightToMechCount, r.mechToLeftCount, r.leftToMechCount, r.mechToRightCount);
        }
        const yMax = niceAxisMax(maxCnt * 1.1);
        const tMax = hRows[hRows.length - 1].simTimeSec;
        this.drawChartAxes(ctx, {
          padL,
          padT,
          plotW,
          plotH,
          leftMax: yMax,
          leftUnit: '個数',
          leftColor: '#94a3b8',
          xTicks: [`0s`, `${(tMax * 0.5).toFixed(1)}s`, `${tMax.toFixed(1)}s`],
        });
        const series: readonly { color: string; read: (i: number) => number }[] = [
          { color: '#38bdf8', read: (i) => hRows[i].rightToMechCount },
          { color: '#34d399', read: (i) => hRows[i].mechToLeftCount },
          { color: '#fbbf24', read: (i) => hRows[i].leftToMechCount },
          { color: '#f87171', read: (i) => hRows[i].mechToRightCount },
          { color: '#e2e8f0', read: (i) => Math.max(0, hRows[i].netRightToLeftCount) },
        ];
        for (const s of series) {
          ctx.strokeStyle = s.color;
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          for (let i = 0; i < hRows.length; i++) {
            const x = padL + (i / (hRows.length - 1)) * plotW;
            const y = padT + plotH * (1 - Math.min(1, s.read(i) / yMax));
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
        const last = hRows[hRows.length - 1];
        this.chartLegendEl.textContent =
          `■右→機(${last.rightToMechCount}) ■機→左(${last.mechToLeftCount}) ■左→機(${last.leftToMechCount}) ■機→右(${last.mechToRightCount}) ■純(${last.netRightToLeftCount})`;
      } else {
        const fw = this.cppStats?.fourWay;
        const vals = fw
          ? [fw.rightToMechCount, fw.mechToLeftCount, fw.leftToMechCount, fw.mechToRightCount]
          : [0, 0, 0, 0];
        const yMax = niceAxisMax(Math.max(4, ...vals) * 1.15);
        this.drawChartAxes(ctx, {
          padL,
          padT,
          plotW,
          plotH,
          leftMax: yMax,
          leftUnit: '個数',
          leftColor: '#94a3b8',
          xTicks: ['右→機 / 機→左', '4経路累積比較', '左→機 / 機→右'],
        });
        const colors = ['#38bdf8', '#34d399', '#fbbf24', '#f87171'];
        const barSlot = plotW / 4;
        for (let b = 0; b < 4; b++) {
          const bh = (vals[b] / yMax) * plotH;
          ctx.fillStyle = colors[b];
          ctx.fillRect(padL + b * barSlot + barSlot * 0.2, padT + plotH - bh, barSlot * 0.6, bh);
        }
        this.chartLegendEl.textContent = 'C++ 4経路比較: 右→機(青) · 機→左(緑) · 左→機(黄) · 機→右(赤)';
      }
    } else if (this.chartMode === 'rotPerf') {
      const revs = this.cppRevolutions;
      const yMax = niceAxisMax(
        Math.max(1e-4, ...revs.map((r) => Math.max(r.mechToLeftMassKg, r.mechToRightMassKg, 0))) * 1.15
      );
      this.drawChartAxes(ctx, {
        padL,
        padT,
        plotW,
        plotH,
        leftMax: yMax,
        leftUnit: 'kg/rev',
        leftColor: '#34d399',
        xTicks: ['1回転目', `${Math.max(1, Math.ceil(revs.length / 2))}回転`, `${Math.max(1, revs.length)}回転`],
      });
      if (revs.length > 0) {
        const slot = plotW / revs.length;
        for (let i = 0; i < revs.length; i++) {
          const r = revs[i];
          const netKg = Math.max(0, r.mechToLeftMassKg - r.leftToMechMassKg);
          const cbKg = r.mechToRightMassKg;
          const x = padL + i * slot + slot * 0.14;
          const bw = Math.max(3, slot * 0.34);
          const h1 = Math.min(plotH, (netKg / yMax) * plotH);
          const h2 = Math.min(plotH, (cbKg / yMax) * plotH);
          ctx.fillStyle = '#34d399';
          ctx.fillRect(x, padT + plotH - h1, bw, h1);
          ctx.fillStyle = '#f87171';
          ctx.fillRect(x + bw + 2, padT + plotH - h2, bw, h2);
        }
        const lastR = revs[revs.length - 1];
        this.chartLegendEl.textContent =
          `完了 ${revs.length}回転 (周期 ${lastR.periodSec.toFixed(2)}s) · 緑:純輸送/回転 · 赤:機→右戻し/回転`;
      } else {
        this.chartLegendEl.textContent = '1回転完了ごとに回転別輸送データ (kg/rev) が描画されます';
      }
    } else if (this.chartMode === 'chamberMass') {
      const hist = this.cppHistory;
      const yMax = niceAxisMax(
        Math.max(
          1e-4,
          ...hist.map((h) =>
            Math.max(
              h.rightChamberMassKg ?? 0,
              h.mechMassKg ?? 0,
              h.leftChamberMassKg ?? 0
            )
          )
        ) * 1.15
      );
      const tMax = hist.length > 0 ? Math.max(0.5, hist[hist.length - 1].simTimeSec) : 3.0;
      this.drawChartAxes(ctx, {
        padL,
        padT,
        plotW,
        plotH,
        leftMax: yMax,
        leftUnit: '質量kg',
        leftColor: '#38bdf8',
        xTicks: ['0s', `${(tMax * 0.5).toFixed(1)}s`, `${tMax.toFixed(1)}s`],
      });
      if (hist.length >= 2) {
        const drawMassLine = (getter: (h: CppHistoryRow) => number, color: string) => {
          ctx.beginPath();
          for (let i = 0; i < hist.length; i++) {
            const x = padL + (hist[i].simTimeSec / tMax) * plotW;
            const y = padT + plotH - Math.min(plotH, (Math.max(0, getter(hist[i])) / yMax) * plotH);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          ctx.stroke();
        };
        drawMassLine((h) => h.rightChamberMassKg ?? 0, '#38bdf8');
        drawMassLine((h) => h.mechMassKg ?? 0, '#fbbf24');
        drawMassLine((h) => h.leftChamberMassKg ?? 0, '#34d399');
        const last = hist[hist.length - 1];
        this.chartLegendEl.textContent =
          `右室 ${(last.rightChamberMassKg ?? 0).toFixed(3)}kg (青) · 機構 ${(last.mechMassKg ?? 0).toFixed(3)}kg (黄) · 左室 ${(last.leftChamberMassKg ?? 0).toFixed(3)}kg (緑)`;
      } else {
        this.chartLegendEl.textContent = 'C++ 解析中に3室（右室・機構・左室）の保有質量バランス推移を表示します';
      }
    }
  }

  private drawChartAxes(
    ctx: CanvasRenderingContext2D,
    opts: {
      padL: number;
      padT: number;
      plotW: number;
      plotH: number;
      leftMax: number;
      leftUnit: string;
      leftColor: string;
      rightMax?: number;
      rightUnit?: string;
      rightColor?: string;
      xTicks: readonly [string, string, string];
    }
  ): void {
    const { padL, padT, plotW, plotH, leftMax, leftUnit, leftColor, xTicks } = opts;
    const axisFont = '600 18px "JetBrains Mono", ui-monospace, monospace';

    // Horizontal & vertical gridlines (4 divisions horizontally, 2 vertically)
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    for (let g = 1; g <= 4; g++) {
      const gy = padT + (plotH * (4 - g)) / 4;
      ctx.strokeStyle = g % 2 === 0 ? 'rgba(148, 163, 184, 0.22)' : 'rgba(148, 163, 184, 0.1)';
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + plotW, gy);
      ctx.stroke();
    }
    for (let xStep = 1; xStep <= 2; xStep++) {
      const gx = padL + (plotW * xStep) / 2;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + plotH);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Primary L-shaped axes (left Y + bottom X)
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(padL, padT);
    ctx.lineTo(padL, padT + plotH);
    ctx.lineTo(padL + plotW, padT + plotH);
    ctx.stroke();

    // Optional right Y-axis line
    if (opts.rightMax !== undefined) {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.42)';
      ctx.beginPath();
      ctx.moveTo(padL + plotW, padT);
      ctx.lineTo(padL + plotW, padT + plotH);
      ctx.stroke();
    }

    // Y-axis unit header & 3 ticks (0, mid, max)
    ctx.font = axisFont;
    ctx.fillStyle = leftColor;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(leftUnit, padL, 5);

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const yRatios = [0, 0.5, 1];
    for (const r of yRatios) {
      const ty = padT + plotH * (1 - r);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
      ctx.beginPath();
      ctx.moveTo(padL - 5, ty);
      ctx.lineTo(padL, ty);
      ctx.stroke();

      ctx.fillStyle = 'rgba(203, 213, 225, 0.86)';
      ctx.fillText(formatAxisTick(leftMax * r), padL - 8, ty);
    }

    // Optional right Y-axis unit & ticks
    if (opts.rightMax !== undefined && opts.rightUnit) {
      const rightX = padL + plotW;
      ctx.fillStyle = opts.rightColor ?? '#cbd5e1';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillText(opts.rightUnit, rightX, 5);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (const r of yRatios) {
        const ty = padT + plotH * (1 - r);
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
        ctx.beginPath();
        ctx.moveTo(rightX, ty);
        ctx.lineTo(rightX + 5, ty);
        ctx.stroke();

        ctx.fillStyle = opts.rightColor ?? 'rgba(203, 213, 225, 0.86)';
        ctx.fillText(formatAxisTick(opts.rightMax * r), rightX + 8, ty);
      }
    }

    // X-axis ticks (start, mid, end)
    const xBaseY = padT + plotH;
    ctx.fillStyle = 'rgba(148, 163, 184, 0.9)';
    ctx.textBaseline = 'top';

    const xPositions = [padL, padL + plotW * 0.5, padL + plotW];
    const xAligns: CanvasTextAlign[] = ['left', 'center', 'right'];
    for (let i = 0; i < 3; i++) {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
      ctx.beginPath();
      ctx.moveTo(xPositions[i], xBaseY);
      ctx.lineTo(xPositions[i], xBaseY + 5);
      ctx.stroke();

      ctx.textAlign = xAligns[i];
      ctx.fillText(xTicks[i], xPositions[i], xBaseY + 8);
    }
  }

  private drawTrendSeries(
    ctx: CanvasRenderingContext2D,
    count: number,
    readValue: (slot: number) => number,
    maxValue: number,
    strokeColor: string,
    padL: number,
    padT: number,
    plotW: number,
    plotH: number
  ): void {
    if (count < 2 || maxValue <= 0) return;
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 2.6;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    const denom = Math.max(1, this.trendBuffer.capacity - 1);
    const startOffset = this.trendBuffer.capacity - count;
    for (let i = 0; i < count; i++) {
      const slot = this.trendBuffer.getChronologicalIndex(i);
      const val = Math.max(0, readValue(slot));
      const normY = Math.min(1, val / maxValue);
      const x = padL + ((startOffset + i) / denom) * plotW;
      const y = padT + plotH * (1 - normY);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

function niceAxisMax(rawMax: number): number {
  if (!Number.isFinite(rawMax) || rawMax <= 0) return 1;
  const exp = Math.floor(Math.log10(rawMax));
  const pow = 10 ** exp;
  const frac = rawMax / pow;
  const steps = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
  for (const s of steps) {
    if (frac <= s + 1e-9) {
      return s * pow;
    }
  }
  return 10 * pow;
}

function formatAxisTick(val: number): string {
  if (Math.abs(val) < 1e-9) return '0';
  if (val >= 100) return val.toFixed(0);
  if (val >= 10) return Number(val.toFixed(1)).toString();
  if (val >= 1) return Number(val.toFixed(2)).toString();
  return Number(val.toFixed(3)).toString();
}

function createHudCard(title: string): {
  cardEl: HTMLDivElement;
  labelEl: HTMLSpanElement;
  valueEl: HTMLSpanElement;
  subEl: HTMLSpanElement;
} {
  const cardEl = document.createElement('div');
  cardEl.className = 'hud-card';

  const labelEl = document.createElement('span');
  labelEl.className = 'hud-card-label';
  labelEl.textContent = title;

  const valueEl = document.createElement('span');
  valueEl.className = 'hud-card-value mono-num';
  valueEl.textContent = '--';

  const subEl = document.createElement('span');
  subEl.className = 'hud-card-sub mono-num';
  subEl.textContent = '--';

  cardEl.append(labelEl, valueEl, subEl);
  return { cardEl, labelEl, valueEl, subEl };
}
