import type {
  ColorMode,
  ColorbarConfig,
  ColorbarRanges,
  ColormapId,
  ContinuousColorMode,
  ScaleMode,
} from '../types/sim';

export const COLORMAP_LUT_SIZE = 256;
export const COLORMAP_LUT_MAX_INDEX = COLORMAP_LUT_SIZE - 1;

export interface ContinuousModeMeta {
  readonly mode: ContinuousColorMode;
  readonly title: string;
  readonly unit: string;
  readonly defaultMin: number;
  readonly defaultMax: number;
}

export const CONTINUOUS_MODE_META: Record<ContinuousColorMode, ContinuousModeMeta> = {
  velocity: {
    mode: 'velocity',
    title: 'Particle Velocity',
    unit: 'm/s',
    defaultMin: 0,
    defaultMax: 10,
  },
  force: {
    mode: 'force',
    title: 'Contact Force',
    unit: 'N',
    defaultMin: 0,
    defaultMax: 50,
  },
  residenceAge: {
    mode: 'residenceAge',
    title: 'Residence Age',
    unit: 's',
    defaultMin: 0,
    defaultMax: 10,
  },
};

export function isContinuousColorMode(
  mode: ColorMode
): mode is ContinuousColorMode {
  return mode === 'velocity' || mode === 'force' || mode === 'residenceAge';
}

export function createDefaultColorbarRanges(): ColorbarRanges {
  return {
    velocity: {
      min: CONTINUOUS_MODE_META.velocity.defaultMin,
      max: CONTINUOUS_MODE_META.velocity.defaultMax,
      locked: false,
    },
    force: {
      min: CONTINUOUS_MODE_META.force.defaultMin,
      max: CONTINUOUS_MODE_META.force.defaultMax,
      locked: false,
    },
    residenceAge: {
      min: CONTINUOUS_MODE_META.residenceAge.defaultMin,
      max: CONTINUOUS_MODE_META.residenceAge.defaultMax,
      locked: false,
    },
  };
}

export function createDefaultColorbarConfig(): ColorbarConfig {
  return {
    colormap: 'turbo',
    scaleMode: 'linear',
    ranges: createDefaultColorbarRanges(),
  };
}

const TURBO_STOPS: readonly number[] = [
  0x30123b, 0x4145ab, 0x4675ed, 0x39a2fc, 0x1bcfd4,
  0x24eca6, 0x61fc6c, 0xa4fc3b, 0xd1e834, 0xf3c63a,
  0xfe9b2d, 0xf36315, 0xd93806, 0xb11901, 0x7a0402,
];

const JET_STOPS: readonly number[] = [
  0x00007f, 0x0000ff, 0x007fff, 0x00ffff, 0x7fff7f,
  0xffff00, 0xff7f00, 0xff0000, 0x7f0000,
];

const VIRIDIS_STOPS: readonly number[] = [
  0x440154, 0x482878, 0x3e4989, 0x31688e, 0x26828e,
  0x1f9e89, 0x35b779, 0x6ece58, 0xb5de2b, 0xfde725,
];

const COLORMAP_STOPS: Record<ColormapId, readonly number[]> = {
  turbo: TURBO_STOPS,
  jet: JET_STOPS,
  viridis: VIRIDIS_STOPS,
};

function srgbChannelToLinear(c: number): number {
  return c < 0.04045
    ? c * 0.0773993808
    : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4);
}

export function hexToLinearRgb(
  hex: number,
  out: [number, number, number] = [0, 0, 0]
): [number, number, number] {
  const r = ((hex >> 16) & 255) / 255;
  const g = ((hex >> 8) & 255) / 255;
  const b = (hex & 255) / 255;
  out[0] = srgbChannelToLinear(r);
  out[1] = srgbChannelToLinear(g);
  out[2] = srgbChannelToLinear(b);
  return out;
}

function buildLutPair(stops: readonly number[]): {
  linearLut: Float32Array;
  srgbLut: Uint8ClampedArray;
} {
  const linearLut = new Float32Array(COLORMAP_LUT_SIZE * 3);
  const srgbLut = new Uint8ClampedArray(COLORMAP_LUT_SIZE * 3);
  const segCount = stops.length - 1;

  for (let i = 0; i < COLORMAP_LUT_SIZE; i++) {
    const t = i / COLORMAP_LUT_MAX_INDEX;
    const scaled = t * segCount;
    const idx0 = Math.min(segCount - 1, Math.floor(scaled));
    const localT = scaled - idx0;

    const hex0 = stops[idx0];
    const hex1 = stops[idx0 + 1];

    const r0 = (hex0 >> 16) & 255;
    const g0 = (hex0 >> 8) & 255;
    const b0 = hex0 & 255;

    const r1 = (hex1 >> 16) & 255;
    const g1 = (hex1 >> 8) & 255;
    const b1 = hex1 & 255;

    // Interpolate in sRGB [0..255] for canvas & convert linearly or interpolate linear-sRGB
    const sr = r0 + (r1 - r0) * localT;
    const sg = g0 + (g1 - g0) * localT;
    const sb = b0 + (b1 - b0) * localT;

    const base = i * 3;
    srgbLut[base] = Math.round(sr);
    srgbLut[base + 1] = Math.round(sg);
    srgbLut[base + 2] = Math.round(sb);

    linearLut[base] = srgbChannelToLinear(sr / 255);
    linearLut[base + 1] = srgbChannelToLinear(sg / 255);
    linearLut[base + 2] = srgbChannelToLinear(sb / 255);
  }

  return { linearLut, srgbLut };
}

const LUT_CACHE: Record<
  ColormapId,
  { linearLut: Float32Array; srgbLut: Uint8ClampedArray }
> = {
  turbo: buildLutPair(COLORMAP_STOPS.turbo),
  jet: buildLutPair(COLORMAP_STOPS.jet),
  viridis: buildLutPair(COLORMAP_STOPS.viridis),
};

export function getColormapLinearLut(colormap: ColormapId): Float32Array {
  return LUT_CACHE[colormap].linearLut;
}

export function getColormapSrgbLut(colormap: ColormapId): Uint8ClampedArray {
  return LUT_CACHE[colormap].srgbLut;
}

/**
 * Normalizes a scalar value in [min, max] onto [0, 1] using either linear or logarithmic mapping.
 * When min <= 0 in log mode, uses a smooth shifted-log1p mapping anchored at min -> 0 and max -> 1
 * so zero values (e.g., resting velocity or zero contact force) map cleanly without -Infinity.
 */
export function normalizeScalarValue(
  value: number,
  min: number,
  max: number,
  scaleMode: ScaleMode
): number {
  if (!Number.isFinite(value)) return 0;
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) ? max : safeMin + 1;
  const span = safeMax - safeMin;
  if (span <= 1e-12) {
    return value >= safeMax ? 1 : 0;
  }

  const clamped = value <= safeMin ? safeMin : value >= safeMax ? safeMax : value;
  if (scaleMode === 'linear') {
    return (clamped - safeMin) / span;
  }

  if (safeMin > 0) {
    const logRatio = Math.log10(safeMax / safeMin);
    if (logRatio <= 1e-12) return 0;
    return Math.log10(clamped / safeMin) / logRatio;
  }

  const ref = Math.max(1e-4, span * 0.02);
  const denom = Math.log1p(span / ref);
  if (denom <= 1e-12) return 0;
  return Math.log1p((clamped - safeMin) / ref) / denom;
}

/**
 * Exact analytical inverse of normalizeScalarValue for colorbar tick generation.
 */
export function invertNormalizedValue(
  t: number,
  min: number,
  max: number,
  scaleMode: ScaleMode
): number {
  const safeT = t <= 0 ? 0 : t >= 1 ? 1 : t;
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) ? max : safeMin + 1;
  const span = safeMax - safeMin;
  if (span <= 1e-12) {
    return safeMin;
  }

  if (scaleMode === 'linear') {
    return safeMin + safeT * span;
  }

  if (safeMin > 0) {
    return safeMin * Math.pow(safeMax / safeMin, safeT);
  }

  const ref = Math.max(1e-4, span * 0.02);
  const denom = Math.log1p(span / ref);
  return safeMin + ref * Math.expm1(safeT * denom);
}
