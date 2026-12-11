import {
  ColorMode,
  ColorbarConfig,
  ColormapId,
  PARTICLE_SPECS,
  PARTICLE_TYPE_A,
  PARTICLE_TYPE_B,
  ParticleTypeConfig,
  RegionZone3D,
  ScaleMode,
  createDefaultParticleTypes,
} from '../types/sim';
import {
  CONTINUOUS_MODE_META,
  getColormapSrgbLut,
  invertNormalizedValue,
  isContinuousColorMode,
} from '../renderer/colormaps';

export interface ColorbarCallbacks {
  onConfigChange: (config: ColorbarConfig) => void;
  onAutoFit: () => void;
}

const COLORMAP_OPTIONS: readonly { id: ColormapId; label: string }[] = [
  { id: 'turbo', label: 'Turbo' },
  { id: 'jet', label: 'Jet' },
  { id: 'viridis', label: 'Viridis' },
];

function formatTickValue(val: number): string {
  const abs = Math.abs(val);
  if (abs === 0) return '0';
  if (abs >= 100) return val.toFixed(0);
  if (abs >= 10) return val.toFixed(1);
  if (abs >= 1) return val.toFixed(2);
  return val.toFixed(3);
}

function hexToCss(hex: number): string {
  return `#${(hex & 0xffffff).toString(16).padStart(6, '0')}`;
}

function cloneColorbarConfig(c: ColorbarConfig): ColorbarConfig {
  return {
    colormap: c.colormap,
    scaleMode: c.scaleMode,
    ranges: {
      velocity: { ...c.ranges.velocity },
      force: { ...c.ranges.force },
      residenceAge: { ...c.ranges.residenceAge },
    },
  };
}

/**
 * Engineering colorbar legend overlay with Turbo/Jet/Viridis colormaps,
 * Linear/Log scale toggle, 5-step analytical tick marks, Auto-Fit (99th pct),
 * Min/Max range locking, and discrete category legend fallback.
 */
export class ColorbarOverlay {
  private readonly rootEl: HTMLElement;
  private readonly continuousBodyEl: HTMLDivElement;
  private readonly discreteBodyEl: HTMLDivElement;
  private readonly titleEl: HTMLSpanElement;
  private readonly lockBtnEl: HTMLButtonElement;
  private readonly fitBtnEl: HTMLButtonElement;
  private readonly canvasEl: HTMLCanvasElement;
  private readonly tickEls: HTMLSpanElement[] = [];
  private readonly colormapButtons = new Map<ColormapId, HTMLButtonElement>();
  private readonly scaleLinearBtn: HTMLButtonElement;
  private readonly scaleLogBtn: HTMLButtonElement;
  private readonly minInputEl: HTMLInputElement;
  private readonly maxInputEl: HTMLInputElement;
  private readonly discreteListEl: HTMLDivElement;

  private readonly container: HTMLElement;
  private readonly callbacks: ColorbarCallbacks;
  private resizeObserver: ResizeObserver | null = null;
  private colorMode: ColorMode;
  private config: ColorbarConfig;
  private particleTypes: readonly ParticleTypeConfig[] = createDefaultParticleTypes();
  private lastCanvasColormap: ColormapId | null = null;
  private lastZoneSig = '';

  constructor(
    container: HTMLElement,
    initialColorMode: ColorMode,
    initialConfig: ColorbarConfig,
    callbacks: ColorbarCallbacks
  ) {
    this.container = container;
    this.colorMode = initialColorMode;
    this.config = cloneColorbarConfig(initialConfig);
    this.callbacks = callbacks;

    this.rootEl = document.createElement('section');
    this.rootEl.className = 'colorbar-overlay glass-panel';
    this.rootEl.setAttribute('aria-label', 'Engineering Colorbar Legend');

    // Continuous body
    this.continuousBodyEl = document.createElement('div');
    this.continuousBodyEl.className = 'colorbar-continuous';

    const headerRow = document.createElement('div');
    headerRow.className = 'colorbar-header';

    this.titleEl = document.createElement('span');
    this.titleEl.className = 'colorbar-title';

    const headerActions = document.createElement('div');
    headerActions.className = 'colorbar-header-actions';

    this.fitBtnEl = document.createElement('button');
    this.fitBtnEl.type = 'button';
    this.fitBtnEl.className = 'colorbar-mini-btn colorbar-fit-btn';
    this.fitBtnEl.title = '現在の全粒子データ (99パーセンタイル) にレンジを合わせる';
    this.fitBtnEl.textContent = 'Fit';
    this.fitBtnEl.addEventListener('click', () => this.callbacks.onAutoFit());

    this.lockBtnEl = document.createElement('button');
    this.lockBtnEl.type = 'button';
    this.lockBtnEl.className = 'colorbar-mini-btn colorbar-lock-btn';
    this.lockBtnEl.title = 'Auto（推奨初期値） / Lock（Min・Max 固定）切替';
    this.lockBtnEl.addEventListener('click', () => {
      if (!isContinuousColorMode(this.colorMode)) return;
      const cur = this.config.ranges[this.colorMode];
      const nextLocked = !cur.locked;
      if (!nextLocked) {
        const meta = CONTINUOUS_MODE_META[this.colorMode];
        cur.min = meta.defaultMin;
        cur.max = meta.defaultMax;
      }
      cur.locked = nextLocked;
      this.renderContinuousState();
      this.callbacks.onConfigChange(cloneColorbarConfig(this.config));
    });

    headerActions.append(this.fitBtnEl, this.lockBtnEl);
    headerRow.append(this.titleEl, headerActions);

    this.canvasEl = document.createElement('canvas');
    this.canvasEl.className = 'colorbar-canvas';
    this.canvasEl.width = 256;
    this.canvasEl.height = 14;

    const ticksRow = document.createElement('div');
    ticksRow.className = 'colorbar-ticks mono-num';
    for (let i = 0; i < 5; i++) {
      const tick = document.createElement('span');
      tick.className = 'colorbar-tick';
      this.tickEls.push(tick);
      ticksRow.append(tick);
    }

    const controlsRow = document.createElement('div');
    controlsRow.className = 'colorbar-controls-row';

    const cmapGroup = document.createElement('div');
    cmapGroup.className = 'colorbar-pill-group';
    for (const opt of COLORMAP_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'colorbar-pill-btn';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        if (this.config.colormap === opt.id) return;
        this.config.colormap = opt.id;
        this.renderContinuousState();
        this.callbacks.onConfigChange(cloneColorbarConfig(this.config));
      });
      this.colormapButtons.set(opt.id, btn);
      cmapGroup.append(btn);
    }

    const scaleGroup = document.createElement('div');
    scaleGroup.className = 'colorbar-pill-group';

    this.scaleLinearBtn = document.createElement('button');
    this.scaleLinearBtn.type = 'button';
    this.scaleLinearBtn.className = 'colorbar-pill-btn';
    this.scaleLinearBtn.textContent = 'Linear';
    this.scaleLinearBtn.addEventListener('click', () => this.setScaleMode('linear'));

    this.scaleLogBtn = document.createElement('button');
    this.scaleLogBtn.type = 'button';
    this.scaleLogBtn.className = 'colorbar-pill-btn';
    this.scaleLogBtn.textContent = 'Log';
    this.scaleLogBtn.addEventListener('click', () => this.setScaleMode('log'));

    scaleGroup.append(this.scaleLinearBtn, this.scaleLogBtn);
    controlsRow.append(cmapGroup, scaleGroup);

    const rangeRow = document.createElement('div');
    rangeRow.className = 'colorbar-range-row mono-num';

    const minLabel = document.createElement('label');
    minLabel.className = 'colorbar-range-field';
    const minText = document.createElement('span');
    minText.textContent = 'Min';
    this.minInputEl = document.createElement('input');
    this.minInputEl.type = 'number';
    this.minInputEl.step = 'any';
    this.minInputEl.className = 'colorbar-range-input';
    this.minInputEl.addEventListener('change', () => this.handleRangeInputChange());
    minLabel.append(minText, this.minInputEl);

    const maxLabel = document.createElement('label');
    maxLabel.className = 'colorbar-range-field';
    const maxText = document.createElement('span');
    maxText.textContent = 'Max';
    this.maxInputEl = document.createElement('input');
    this.maxInputEl.type = 'number';
    this.maxInputEl.step = 'any';
    this.maxInputEl.className = 'colorbar-range-input';
    this.maxInputEl.addEventListener('change', () => this.handleRangeInputChange());
    maxLabel.append(maxText, this.maxInputEl);

    rangeRow.append(minLabel, maxLabel);

    this.continuousBodyEl.append(
      headerRow,
      this.canvasEl,
      ticksRow,
      controlsRow,
      rangeRow
    );

    // Discrete body
    this.discreteBodyEl = document.createElement('div');
    this.discreteBodyEl.className = 'colorbar-discrete';
    this.discreteListEl = document.createElement('div');
    this.discreteListEl.className = 'colorbar-discrete-list';
    this.discreteBodyEl.append(this.discreteListEl);

    this.rootEl.append(this.continuousBodyEl, this.discreteBodyEl);
    container.append(this.rootEl);

    this.syncView([]);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.updateHudClearance());
      this.resizeObserver.observe(this.rootEl);
    }
    this.updateHudClearance();
  }

  private setScaleMode(mode: ScaleMode): void {
    if (this.config.scaleMode === mode) return;
    this.config.scaleMode = mode;
    this.renderContinuousState();
    this.callbacks.onConfigChange(cloneColorbarConfig(this.config));
  }

  private handleRangeInputChange(): void {
    if (!isContinuousColorMode(this.colorMode)) return;
    const rawMin = Number(this.minInputEl.value);
    const rawMax = Number(this.maxInputEl.value);
    if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax)) {
      this.renderContinuousState();
      return;
    }
    const minVal = rawMin;
    const maxVal = rawMax > minVal + 1e-6 ? rawMax : minVal + 0.1;
    const cur = this.config.ranges[this.colorMode];
    cur.min = minVal;
    cur.max = maxVal;
    cur.locked = true;
    this.renderContinuousState();
    this.callbacks.onConfigChange(cloneColorbarConfig(this.config));
  }

  public setState(
    colorMode: ColorMode,
    config: ColorbarConfig,
    zones: readonly RegionZone3D[] = [],
    particleTypes?: readonly ParticleTypeConfig[]
  ): void {
    this.colorMode = colorMode;
    this.config = cloneColorbarConfig(config);
    if (particleTypes) {
      this.particleTypes = particleTypes;
    }
    this.syncView(zones);
  }

  public updateParticleTypes(particleTypes: readonly ParticleTypeConfig[]): void {
    this.particleTypes = particleTypes;
    if (this.colorMode === 'type') {
      this.renderDiscreteLegend([]);
    }
  }

  public updateZones(zones: readonly RegionZone3D[]): void {
    if (this.colorMode === 'zone') {
      this.renderDiscreteLegend(zones);
    }
  }

  private syncView(zones: readonly RegionZone3D[]): void {
    const continuous = isContinuousColorMode(this.colorMode);
    this.continuousBodyEl.classList.toggle('is-hidden', !continuous);
    this.discreteBodyEl.classList.toggle('is-hidden', continuous);
    if (continuous) {
      this.renderContinuousState();
    } else {
      this.renderDiscreteLegend(zones);
    }
    this.updateHudClearance();
  }

  private updateHudClearance(): void {
    const rect = this.rootEl.getBoundingClientRect();
    if (rect.height > 0) {
      this.container.style.setProperty('--hud-top-clearance', `${Math.ceil(rect.bottom + 10)}px`);
    }
  }

  private renderContinuousState(): void {
    if (!isContinuousColorMode(this.colorMode)) return;
    const meta = CONTINUOUS_MODE_META[this.colorMode];
    const range = this.config.ranges[this.colorMode];

    this.titleEl.textContent = `${meta.title} [${meta.unit}]`;
    this.lockBtnEl.classList.toggle('is-locked', range.locked);
    this.lockBtnEl.textContent = range.locked ? 'Locked' : 'Auto';
    this.lockBtnEl.setAttribute('aria-pressed', String(range.locked));

    for (const [id, btn] of this.colormapButtons.entries()) {
      btn.classList.toggle('is-active', id === this.config.colormap);
    }
    this.scaleLinearBtn.classList.toggle(
      'is-active',
      this.config.scaleMode === 'linear'
    );
    this.scaleLogBtn.classList.toggle(
      'is-active',
      this.config.scaleMode === 'log'
    );

    if (document.activeElement !== this.minInputEl) {
      this.minInputEl.value = formatTickValue(range.min);
    }
    if (document.activeElement !== this.maxInputEl) {
      this.maxInputEl.value = formatTickValue(range.max);
    }

    for (let i = 0; i < 5; i++) {
      const t = i / 4;
      const val = invertNormalizedValue(
        t,
        range.min,
        range.max,
        this.config.scaleMode
      );
      this.tickEls[i].textContent = formatTickValue(val);
    }

    if (this.lastCanvasColormap !== this.config.colormap) {
      this.drawGradientCanvas(this.config.colormap);
      this.lastCanvasColormap = this.config.colormap;
    }
  }

  private drawGradientCanvas(colormap: ColormapId): void {
    const ctx = this.canvasEl.getContext('2d');
    if (!ctx) return;
    const width = this.canvasEl.width;
    const height = this.canvasEl.height;
    const lut = getColormapSrgbLut(colormap);
    const img = ctx.createImageData(width, height);
    const data = img.data;

    for (let x = 0; x < width; x++) {
      const lutIdx = Math.min(255, Math.round((x / (width - 1)) * 255)) * 3;
      const r = lut[lutIdx];
      const g = lut[lutIdx + 1];
      const b = lut[lutIdx + 2];
      for (let y = 0; y < height; y++) {
        const p = (y * width + x) * 4;
        data[p] = r;
        data[p + 1] = g;
        data[p + 2] = b;
        data[p + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  private renderDiscreteLegend(zones: readonly RegionZone3D[]): void {
    const sig =
      this.colorMode === 'type'
        ? `type:${this.particleTypes
            .map((t) => `${t.enabled ? 1 : 0}:${t.label}:${t.colorHex}`)
            .join('|')}`
        : `zone:${zones
            .filter((z) => z.enabled)
            .map((z) => `${z.id}:${z.label}:${z.colorHex}`)
            .join('|')}`;
    if (sig === this.lastZoneSig) return;
    this.lastZoneSig = sig;
    this.discreteListEl.replaceChildren();

    if (this.colorMode === 'type') {
      let anyShown = false;
      for (const t of this.particleTypes) {
        if (!t.enabled) continue;
        this.appendDiscreteItem(hexToCss(t.colorHex), t.label);
        anyShown = true;
      }
      if (!anyShown) {
        this.appendDiscreteItem(
          hexToCss(PARTICLE_SPECS[PARTICLE_TYPE_A].colorHex),
          PARTICLE_SPECS[PARTICLE_TYPE_A].label
        );
        this.appendDiscreteItem(
          hexToCss(PARTICLE_SPECS[PARTICLE_TYPE_B].colorHex),
          PARTICLE_SPECS[PARTICLE_TYPE_B].label
        );
      }
      return;
    }

    for (const z of zones) {
      if (!z.enabled) continue;
      this.appendDiscreteItem(hexToCss(z.colorHex), z.label);
    }
    this.appendDiscreteItem('#64748b', '境界外 (Outside)');
  }

  private appendDiscreteItem(cssColor: string, label: string): void {
    const item = document.createElement('div');
    item.className = 'colorbar-discrete-item';
    const dot = document.createElement('span');
    dot.className = 'colorbar-discrete-dot';
    dot.style.backgroundColor = cssColor;
    const text = document.createElement('span');
    text.textContent = label;
    item.append(dot, text);
    this.discreteListEl.append(item);
  }

  public dispose(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.rootEl.remove();
  }
}
