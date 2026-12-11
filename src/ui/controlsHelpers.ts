import { MIN_PARTICLE_RADIUS, type RegionZone3D, type SpawnPoint3D } from '../types/sim';

export type IconName =
  | 'play'
  | 'pause'
  | 'step'
  | 'reset'
  | 'camera'
  | 'front-view'
  | 'axes'
  | 'orbit'
  | 'place-spawner'
  | 'place-zone'
  | 'upload'
  | 'save'
  | 'folder'
  | 'csv'
  | 'mesh'
  | 'close'
  | 'chevron-right'
  | 'sliders';

export interface SegmentedOption<T extends string> {
  readonly id: T;
  readonly label: string;
  readonly shortcut?: string;
  readonly icon?: IconName;
  readonly tooltip?: string;
}

export function zoneColorHexToCss(hex: number): string {
  return `#${(hex & 0xffffff).toString(16).padStart(6, '0')}`;
}

export function formatSpawnProgress(point: SpawnPoint3D): string {
  if (point.quantity <= 0) {
    return point.emitted > 0 ? `∞ 連続 (${point.emitted.toLocaleString()})` : '∞ 連続';
  }
  return `${point.emitted.toLocaleString()} / ${point.quantity.toLocaleString()}`;
}

export function createAdvancedDisclosure(summaryText: string, contentEl: HTMLElement): HTMLDetailsElement {
  const details = document.createElement('details');
  details.className = 'advanced-disclosure';
  const summary = document.createElement('summary');
  summary.className = 'advanced-disclosure-summary';
  summary.textContent = summaryText;
  const body = document.createElement('div');
  body.className = 'advanced-disclosure-body';
  body.append(contentEl);
  details.append(summary, body);
  return details;
}

export const RADIUS_SLIDER_MAX_T = 1000;
export const RADIUS_SLIDER_MIN_M = MIN_PARTICLE_RADIUS;
export const RADIUS_SLIDER_MAX_M = 0.30;

export function radiusToSliderPos(rMeters: number): number {
  const clamped = Math.max(RADIUS_SLIDER_MIN_M, Math.min(RADIUS_SLIDER_MAX_M, rMeters));
  const ratio =
    Math.log(clamped / RADIUS_SLIDER_MIN_M) /
    Math.log(RADIUS_SLIDER_MAX_M / RADIUS_SLIDER_MIN_M);
  return Math.round(ratio * RADIUS_SLIDER_MAX_T);
}

export function sliderPosToRadius(pos: number): number {
  const t = Math.max(0, Math.min(1, pos / RADIUS_SLIDER_MAX_T));
  const raw =
    RADIUS_SLIDER_MIN_M * Math.pow(RADIUS_SLIDER_MAX_M / RADIUS_SLIDER_MIN_M, t);
  if (raw < 0.005) return Number(raw.toFixed(4));
  if (raw < 0.05) return Math.round(raw * 2000) / 2000;
  return Math.round(raw * 200) / 200;
}

export function createSpawnNumField(
  labelText: string,
  initialValue: number,
  options: {
    min?: number;
    max?: number;
    step?: number;
    integer?: boolean;
    decimals?: number;
    title?: string;
  },
  onCommit: (value: number) => void
): { wrapEl: HTMLLabelElement; inputEl: HTMLInputElement } {
  const wrapEl = document.createElement('label');
  wrapEl.className = 'spawn-field';
  if (options.title) {
    wrapEl.title = options.title;
  }

  const labelEl = document.createElement('span');
  labelEl.className = 'spawn-field-label';
  labelEl.textContent = labelText;

  const inputEl = document.createElement('input');
  inputEl.type = 'number';
  inputEl.className = 'spawn-num-input mono-num';
  if (options.min !== undefined) {
    inputEl.min = String(options.min);
  }
  if (options.max !== undefined) {
    inputEl.max = String(options.max);
  }
  if (options.step !== undefined) {
    inputEl.step = String(options.step);
  }
  const decimals = options.decimals ?? 2;
  inputEl.value = options.integer
    ? String(Math.round(initialValue))
    : String(Number(initialValue.toFixed(decimals)));

  inputEl.addEventListener('input', () => {
    const num = Number(inputEl.value);
    if (Number.isFinite(num)) {
      onCommit(num);
    }
  });

  inputEl.addEventListener('change', () => {
    let num = Number(inputEl.value);
    if (!Number.isFinite(num)) {
      num = initialValue;
    }
    if (options.min !== undefined) {
      num = Math.max(options.min, num);
    }
    if (options.max !== undefined) {
      num = Math.min(options.max, num);
    }
    if (options.integer) {
      num = Math.round(num);
    }
    inputEl.value = options.integer ? String(num) : String(Number(num.toFixed(decimals)));
    onCommit(num);
  });

  wrapEl.append(labelEl, inputEl);
  return { wrapEl, inputEl };
}

export function createMeshToggle(
  text: string,
  initialChecked: boolean,
  onChange: (checked: boolean) => void
): { labelEl: HTMLLabelElement; inputEl: HTMLInputElement } {
  const labelEl = document.createElement('label');
  labelEl.className = 'mesh-toggle-chip';

  const inputEl = document.createElement('input');
  inputEl.type = 'checkbox';
  inputEl.className = 'mesh-toggle-checkbox';
  inputEl.checked = initialChecked;
  inputEl.addEventListener('change', () => onChange(inputEl.checked));

  const spanEl = document.createElement('span');
  spanEl.textContent = text;

  labelEl.append(inputEl, spanEl);
  return { labelEl, inputEl };
}

export function createLegendChip(
  text: string,
  dotModifier: string,
  customColorCss?: string
): HTMLElement {
  const chip = document.createElement('span');
  chip.className = 'legend-chip';

  const dot = document.createElement('span');
  dot.className = dotModifier ? `legend-dot ${dotModifier}` : 'legend-dot';
  if (customColorCss) {
    dot.style.backgroundColor = customColorCss;
  }

  const label = document.createElement('span');
  label.textContent = text;

  chip.append(dot, label);
  return chip;
}

export function createHintItem(
  keyText: string,
  actionText: string
): { itemEl: HTMLElement; actionEl: HTMLSpanElement } {
  const itemEl = document.createElement('div');
  itemEl.className = 'hint-item';

  const key = document.createElement('span');
  key.className = 'hint-key';
  key.textContent = keyText;

  const actionEl = document.createElement('span');
  actionEl.className = 'hint-action';
  actionEl.textContent = actionText;

  itemEl.append(key, actionEl);
  return { itemEl, actionEl };
}

export function iconSvg(name: IconName): string {
  switch (name) {
    case 'play':
      return '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4 2.8v10.4L13 8 4 2.8z"/></svg>';
    case 'pause':
      return '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="3.5" y="2.8" width="3.2" height="10.4" rx="0.8"/><rect x="9.3" y="2.8" width="3.2" height="10.4" rx="0.8"/></svg>';
    case 'step':
      return '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M3 3.2v9.6L10.2 8 3 3.2z"/><rect x="11.2" y="3.2" width="2" height="9.6" rx="0.6"/></svg>';
    case 'reset':
      return '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.8 7.5A5.2 5.2 0 1 1 4.4 11.7"/><path d="M2.5 3.6v3.9h3.9"/></svg>';
    case 'camera':
      return '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2 13 5v6l-5 2.8L3 11V5l5-2.8z"/><path d="M3 5l5 2.8L13 5M8 7.8v6"/></svg>';
    case 'front-view':
      return '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.4" y="3.2" width="11.2" height="9.6" rx="1.5"/><circle cx="8" cy="8" r="2.1"/></svg>';
    case 'axes':
      return '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 2.5v8h8"/><path d="M5.5 10.5 2.5 13.5"/><path d="M4 4l1.5-1.5L7 4"/><path d="M12 9l1.5 1.5L12 12"/></svg>';
    case 'orbit':
      return '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="8" cy="8" rx="5.8" ry="2.6" transform="rotate(-24 8 8)"/><circle cx="8" cy="8" r="1.5" fill="currentColor"/></svg>';
    case 'place-spawner':
      return '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="6.5" r="2.2"/><path d="M8 2v1.6M8 9.4v4.2M3.5 6.5h1.6M10.9 6.5h1.6"/></svg>';
    case 'place-zone':
      return '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.6" y="3.2" width="10.8" height="9.6" rx="1.4" stroke-dasharray="2.4 1.6"/><path d="M8 6.2v3.6M6.2 8h3.6"/></svg>';
    case 'upload':
      return '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 10.5V2.8"/><path d="M5 5.6 8 2.6l3 3"/><path d="M2.6 10.8v1.8a1.2 1.2 0 0 0 1.2 1.2h8.4a1.2 1.2 0 0 0 1.2-1.2v-1.8"/></svg>';
    case 'save':
      return '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 2.5h8.2l2.3 2.3v8.7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z"/><path d="M5 2.5v3.2h5.2V2.5"/><rect x="4.6" y="9" width="6.8" height="4.5" rx="0.5"/></svg>';
    case 'folder':
      return '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4.2a1 1 0 0 1 1-1h3.2l1.3 1.5H13a1 1 0 0 1 1 1v6.6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4.2z"/></svg>';
    case 'csv':
      return '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 2.2h6l3 3v8.6a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1z"/><path d="M9.5 2.2v3h3"/><path d="M5 8.5h6M5 11.2h6"/></svg>';
    case 'mesh':
      return '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2 13.5 11.8H2.5L8 2z"/><path d="M8 2v9.8M5.2 7h5.6"/></svg>';
    case 'close':
      return '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
    case 'chevron-right':
      return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5"/></svg>';
    case 'sliders':
      return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M2.5 4.5h11M2.5 11.5h11"/><circle cx="5.5" cy="4.5" r="1.6" fill="currentColor"/><circle cx="10.5" cy="11.5" r="1.6" fill="currentColor"/></svg>';
  }
}

export interface BatchFillCapacityEstimate {
  readonly zoneVolumeM3: number;
  readonly maxCount: number;
  readonly maxMassKg: number;
  readonly effectiveLabel: string;
}

/**
 * Estimates the maximum number of monodisperse spheres (radius r) that fit in the target
 * chamber zone at a random-close-pack limit (default phi = 0.62).
 * Zone volume prefers the calibrated effective volume when available.
 */
export function computeBatchFillCapacityEstimate(
  zones: readonly RegionZone3D[],
  targetZoneRole: 'right-chamber' | 'left-chamber',
  particleRadiusM: number,
  packingLimit = 0.62,
  particleDensityKgM3 = 1150
): BatchFillCapacityEstimate {
  const zone = zones.find((z) => z.enabled && z.role === targetZoneRole);
  if (!zone || !(particleRadiusM > 0)) {
    return { zoneVolumeM3: 0, maxCount: 0, maxMassKg: 0, effectiveLabel: 'ゾーン未設定' };
  }
  let geomVol: number;
  if (zone.shape === 'cylinder' && zone.radius && zone.halfLength) {
    geomVol = Math.PI * zone.radius * zone.radius * 2 * zone.halfLength;
  } else {
    geomVol = 8 * zone.halfX * zone.halfY * zone.halfZ;
  }
  const eff = zone.effectiveVolumeM3 && zone.effectiveVolumeM3 > 0 ? zone.effectiveVolumeM3 : geomVol;
  const partVol = (4 / 3) * Math.PI * particleRadiusM ** 3;
  const maxCount = Math.max(0, Math.floor((eff * packingLimit) / partVol));
  return {
    zoneVolumeM3: eff,
    maxCount,
    maxMassKg: maxCount * partVol * particleDensityKgM3,
    effectiveLabel: zone.effectiveVolumeM3 && zone.effectiveVolumeM3 > 0 ? '実効体積' : '幾何体積',
  };
}
