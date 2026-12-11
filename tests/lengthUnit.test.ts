import { describe, expect, it } from 'vitest';
import {
  formatLength,
  formatLengthCompact,
  fromDisplayLength,
  getLengthUnitFactor,
  scaleLengthStep,
  toDisplayLength,
} from '../src/ui/lengthUnit';
import { serializeProject, parseProjectJson } from '../src/ui/projectSerializer';
import { DEFAULT_SIM_PARAMS } from '../src/types/sim';

describe('lengthUnit conversion & formatting', () => {
  it('converts meters accurately to m, cm, and mm and back', () => {
    expect(getLengthUnitFactor('m')).toBe(1);
    expect(getLengthUnitFactor('cm')).toBe(100);
    expect(getLengthUnitFactor('mm')).toBe(1000);

    expect(toDisplayLength(4.6, 'm')).toBe(4.6);
    expect(toDisplayLength(4.6, 'cm')).toBe(460);
    expect(toDisplayLength(4.6, 'mm')).toBe(4600);

    expect(toDisplayLength(0.095, 'm', true)).toBe(0.095);
    expect(toDisplayLength(0.095, 'cm', true)).toBe(9.5);
    expect(toDisplayLength(0.095, 'mm', true)).toBe(95);

    expect(fromDisplayLength(4600, 'mm')).toBeCloseTo(4.6, 8);
    expect(fromDisplayLength(9.5, 'cm')).toBeCloseTo(0.095, 8);
    expect(fromDisplayLength(0.095, 'm')).toBeCloseTo(0.095, 8);
  });

  it('formats coarse and fine lengths cleanly across units', () => {
    expect(formatLength(4.8, 'm')).toBe('4.80 m');
    expect(formatLength(4.8, 'cm')).toBe('480.0 cm');
    expect(formatLength(4.8, 'mm')).toBe('4800 mm');

    expect(formatLength(0.095, 'm', true)).toBe('0.095 m');
    expect(formatLength(0.095, 'cm', true)).toBe('9.50 cm');
    expect(formatLength(0.095, 'mm', true)).toBe('95.0 mm');

    expect(formatLength(0.0005, 'm', true)).toBe('0.0005 m');
    expect(formatLength(0.0005, 'cm', true)).toBe('0.050 cm');
    expect(formatLength(0.0005, 'mm', true)).toBe('0.5 mm');

    expect(formatLengthCompact(3.124, 'm')).toBe('3.12m');
    expect(formatLengthCompact(3.124, 'cm')).toBe('312.4cm');
    expect(formatLengthCompact(3.124, 'mm')).toBe('3124mm');

    expect(scaleLengthStep(0.005, 'mm')).toBe(5);
    expect(scaleLengthStep(0.005, 'cm')).toBe(0.5);
    expect(scaleLengthStep(0.2, 'mm')).toBe(200);
  });

  it('scales display length and particle radius by metersPerSimUnit so model mm and particle mm always match', () => {
    const scale100mm = 0.1;
    expect(toDisplayLength(1.8, 'mm', false, scale100mm)).toBe(180);
    expect(toDisplayLength(1.8, 'cm', false, scale100mm)).toBe(18);
    expect(toDisplayLength(1.8, 'm', false, scale100mm)).toBe(0.18);

    expect(toDisplayLength(0.025, 'mm', true, scale100mm)).toBe(2.5);
    expect(formatLengthCompact(0.025 * 2, 'mm', true, scale100mm)).toBe('5.0mm');
    expect(fromDisplayLength(2.5, 'mm', scale100mm)).toBeCloseTo(0.025, 8);

    const scaleAuto180 = 0.025;
    expect(toDisplayLength(7.2, 'mm', false, scaleAuto180)).toBe(180);
    const rSim = fromDisplayLength(2.5, 'mm', scaleAuto180);
    expect(rSim).toBeCloseTo(0.1, 8);
    expect(toDisplayLength(rSim * 2, 'mm', true, scaleAuto180)).toBe(5);
  });

  it('round-trips lengthUnit inside projectSerializer without breaking default params', () => {
    const json = serializeProject({
      params: { ...DEFAULT_SIM_PARAMS, lengthUnit: 'mm' },
      colorMode: 'type',
      spawnPoints: [],
      zones: [],
      customMesh: null,
    });
    const { data } = parseProjectJson(json);
    expect(data.params.lengthUnit).toBe('mm');
  });
});
