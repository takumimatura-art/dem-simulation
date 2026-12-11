import { describe, expect, it } from 'vitest';
import type { RegionZone3D } from '../src/types/sim';
import { computeBatchFillCapacityEstimate } from '../src/ui/controlsHelpers';

function makeZone(partial: Partial<RegionZone3D>): RegionZone3D {
  return {
    id: 'zr',
    label: 'Right',
    role: 'right-chamber',
    x: 0,
    y: 0,
    z: 0,
    halfX: 0.05,
    halfY: 0.05,
    halfZ: 0.05,
    colorHex: 0xffffff,
    enabled: true,
    insideCount: 0,
    enteredCount: 0,
    exitedCount: 0,
    entryRate: 0,
    exitRate: 0,
    ...partial,
  };
}

describe('computeBatchFillCapacityEstimate', () => {
  it('uses box geometric volume and the 0.62 random-close-pack limit', () => {
    const zone = makeZone({});
    const r = 0.005;
    const est = computeBatchFillCapacityEstimate([zone], 'right-chamber', r);
    const boxVol = 8 * 0.05 * 0.05 * 0.05; // 1e-3 m^3
    const partVol = (4 / 3) * Math.PI * r ** 3;
    expect(est.zoneVolumeM3).toBeCloseTo(boxVol, 12);
    expect(est.maxCount).toBe(Math.floor((boxVol * 0.62) / partVol));
    expect(est.effectiveLabel).toBe('幾何体積');
    expect(est.maxMassKg).toBeCloseTo(est.maxCount * partVol * 1150, 9);
  });

  it('prefers calibrated effective volume and cylinder geometry', () => {
    const cyl = makeZone({ shape: 'cylinder', radius: 0.05, halfLength: 0.05 });
    const est = computeBatchFillCapacityEstimate([cyl], 'right-chamber', 0.005);
    expect(est.zoneVolumeM3).toBeCloseTo(Math.PI * 0.05 * 0.05 * 0.1, 12);

    const calibrated = makeZone({ effectiveVolumeM3: 5e-4 });
    const est2 = computeBatchFillCapacityEstimate([calibrated], 'right-chamber', 0.005);
    expect(est2.zoneVolumeM3).toBeCloseTo(5e-4, 12);
    expect(est2.effectiveLabel).toBe('実効体積');
  });

  it('returns zero capacity when the target zone is missing or radius invalid', () => {
    expect(computeBatchFillCapacityEstimate([], 'right-chamber', 0.005).maxCount).toBe(0);
    expect(computeBatchFillCapacityEstimate([makeZone({})], 'left-chamber', 0.005).maxCount).toBe(0);
    expect(computeBatchFillCapacityEstimate([makeZone({})], 'right-chamber', 0).maxCount).toBe(0);
  });
});
