import { describe, it, expect } from 'vitest';
import {
  COLORMAP_LUT_SIZE,
  CONTINUOUS_MODE_META,
  createDefaultColorbarConfig,
  getColormapLinearLut,
  getColormapSrgbLut,
  invertNormalizedValue,
  normalizeScalarValue,
} from '../src/renderer/colormaps';
import { measureCompactScalarRange } from '../src/renderer/particleMesh';

describe('Engineering Colormaps & Linear/Log Scale Verification', () => {
  it('generates consistent 256-entry linear and sRGB LUTs for Turbo, Jet, and Viridis', () => {
    for (const cmap of ['turbo', 'jet', 'viridis'] as const) {
      const lin = getColormapLinearLut(cmap);
      const srgb = getColormapSrgbLut(cmap);
      expect(lin.length).toBe(COLORMAP_LUT_SIZE * 3);
      expect(srgb.length).toBe(COLORMAP_LUT_SIZE * 3);
      for (let i = 0; i < lin.length; i++) {
        expect(lin[i]).toBeGreaterThanOrEqual(0);
        expect(lin[i]).toBeLessThanOrEqual(1);
      }
    }
  });

  it('normalizes and inverts linear and log scales accurately at boundaries (including min = 0 and min > 0)', () => {
    // Linear [2, 12]
    expect(normalizeScalarValue(0, 2, 12, 'linear')).toBe(0);
    expect(normalizeScalarValue(2, 2, 12, 'linear')).toBe(0);
    expect(normalizeScalarValue(7, 2, 12, 'linear')).toBeCloseTo(0.5, 6);
    expect(normalizeScalarValue(12, 2, 12, 'linear')).toBe(1);
    expect(normalizeScalarValue(99, 2, 12, 'linear')).toBe(1);

    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const v = invertNormalizedValue(t, 2, 12, 'linear');
      expect(normalizeScalarValue(v, 2, 12, 'linear')).toBeCloseTo(t, 6);
    }

    // Positive Log [0.1, 100]
    expect(normalizeScalarValue(0.1, 0.1, 100, 'log')).toBeCloseTo(0, 6);
    expect(normalizeScalarValue(1.0, 0.1, 100, 'log')).toBeCloseTo(1 / 3, 6);
    expect(normalizeScalarValue(10.0, 0.1, 100, 'log')).toBeCloseTo(2 / 3, 6);
    expect(normalizeScalarValue(100, 0.1, 100, 'log')).toBeCloseTo(1, 6);

    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const v = invertNormalizedValue(t, 0.1, 100, 'log');
      expect(normalizeScalarValue(v, 0.1, 100, 'log')).toBeCloseTo(t, 6);
    }

    // Zero-anchored Log [0, 50] (must not produce NaN or -Infinity)
    expect(normalizeScalarValue(0, 0, 50, 'log')).toBe(0);
    expect(normalizeScalarValue(50, 0, 50, 'log')).toBeCloseTo(1, 6);
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const v = invertNormalizedValue(t, 0, 50, 'log');
      expect(Number.isFinite(v)).toBe(true);
      expect(normalizeScalarValue(v, 0, 50, 'log')).toBeCloseTo(t, 6);
    }
  });

  it('measures compact C++ frame scalar ranges and maps normalized values consistently to colormap LUT', () => {
    const cb = createDefaultColorbarConfig();
    cb.colormap = 'viridis';
    cb.scaleMode = 'linear';
    cb.ranges.velocity = { min: 2, max: 6, locked: true };

    const count = 3;
    const buf = new ArrayBuffer(16 + count * 36);
    const view = new DataView(buf);
    view.setUint32(0, 0x4d454443, true);
    view.setUint32(4, count, true);
    view.setUint32(8, count, true);
    const speeds = [0.5, 4.0, 9.0];
    const forces = [1.0, 10.0, 50.0];
    const ages = [0.2, 1.5, 8.0];
    for (let i = 0; i < count; i++) {
      const off = 16 + i * 36;
      view.setFloat32(off + 12, 0.0025, true);
      view.setFloat32(off + 16, speeds[i], true);
      view.setFloat32(off + 20, forces[i], true);
      view.setFloat32(off + 24, ages[i], true);
    }

    const velStats = measureCompactScalarRange(count, view, 'velocity');
    expect(velStats.min).toBeCloseTo(0.5, 5);
    expect(velStats.max).toBeCloseTo(9.0, 5);
    expect(measureCompactScalarRange(count, view, 'force').max).toBeCloseTo(50.0, 5);
    expect(measureCompactScalarRange(count, view, 'residenceAge').min).toBeCloseTo(0.2, 5);

    const lut = getColormapLinearLut('viridis');
    const t0 = normalizeScalarValue(speeds[0], 2, 6, cb.scaleMode);
    const t1 = normalizeScalarValue(speeds[1], 2, 6, cb.scaleMode);
    const t2 = normalizeScalarValue(speeds[2], 2, 6, cb.scaleMode);
    expect(t0).toBe(0);
    expect(t1).toBeCloseTo(0.5, 6);
    expect(t2).toBe(1);
    const midOff = Math.round(t1 * 255) * 3;
    expect(lut[midOff]).toBeGreaterThanOrEqual(0);
    expect(lut[midOff]).toBeLessThanOrEqual(1);

    expect(CONTINUOUS_MODE_META.velocity.unit).toBe('m/s');
    expect(CONTINUOUS_MODE_META.force.unit).toBe('N');
    expect(CONTINUOUS_MODE_META.residenceAge.unit).toBe('s');
  });
});
