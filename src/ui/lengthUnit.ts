import type { LengthUnit } from '../types/sim';

export const LENGTH_UNIT_OPTIONS: readonly { id: LengthUnit; label: string }[] = [
  { id: 'm', label: 'm' },
  { id: 'cm', label: 'cm' },
  { id: 'mm', label: 'mm' },
];

export function isLengthUnit(value: unknown): value is LengthUnit {
  return value === 'm' || value === 'cm' || value === 'mm';
}

export function getLengthUnitFactor(
  unit: LengthUnit,
  metersPerSimUnit = 1
): number {
  const safeScale =
    Number.isFinite(metersPerSimUnit) && metersPerSimUnit > 0
      ? metersPerSimUnit
      : 1;
  if (unit === 'mm') return 1000 * safeScale;
  if (unit === 'cm') return 100 * safeScale;
  return safeScale;
}

export function getLengthDecimals(
  unit: LengthUnit,
  fine = false,
  simUnits?: number,
  metersPerSimUnit = 1
): number {
  const safeScale =
    Number.isFinite(metersPerSimUnit) && metersPerSimUnit > 0
      ? metersPerSimUnit
      : 1;
  const physicalMeters =
    simUnits !== undefined ? simUnits * safeScale : undefined;

  if (unit === 'mm') {
    if (
      fine &&
      physicalMeters !== undefined &&
      Math.abs(physicalMeters) > 0 &&
      Math.abs(physicalMeters) < 0.0001
    ) {
      return 2;
    }
    return fine ? 1 : 0;
  }
  if (unit === 'cm') {
    if (
      fine &&
      physicalMeters !== undefined &&
      Math.abs(physicalMeters) > 0 &&
      Math.abs(physicalMeters) < 0.01
    ) {
      return 3;
    }
    return fine ? 2 : 1;
  }
  if (
    fine &&
    physicalMeters !== undefined &&
    Math.abs(physicalMeters) > 0 &&
    Math.abs(physicalMeters) < 0.01
  ) {
    return 4;
  }
  return fine ? 3 : 2;
}

export function toDisplayLength(
  simUnits: number,
  unit: LengthUnit,
  fine = false,
  metersPerSimUnit = 1
): number {
  const factor = getLengthUnitFactor(unit, metersPerSimUnit);
  const decimals = getLengthDecimals(unit, fine, simUnits, metersPerSimUnit);
  return Number((simUnits * factor).toFixed(decimals));
}

export function fromDisplayLength(
  displayValue: number,
  unit: LengthUnit,
  metersPerSimUnit = 1
): number {
  return displayValue / getLengthUnitFactor(unit, metersPerSimUnit);
}

export function formatLengthValue(
  simUnits: number,
  unit: LengthUnit,
  fine = false,
  metersPerSimUnit = 1
): string {
  const factor = getLengthUnitFactor(unit, metersPerSimUnit);
  const decimals = getLengthDecimals(unit, fine, simUnits, metersPerSimUnit);
  return (simUnits * factor).toFixed(decimals);
}

export function formatLength(
  simUnits: number,
  unit: LengthUnit,
  fine = false,
  metersPerSimUnit = 1
): string {
  return `${formatLengthValue(simUnits, unit, fine, metersPerSimUnit)} ${unit}`;
}

export function formatLengthCompact(
  simUnits: number,
  unit: LengthUnit,
  fine = false,
  metersPerSimUnit = 1
): string {
  return `${formatLengthValue(simUnits, unit, fine, metersPerSimUnit)}${unit}`;
}

export function scaleLengthStep(
  stepSimUnits: number,
  unit: LengthUnit,
  metersPerSimUnit = 1
): number {
  return Number(
    (stepSimUnits * getLengthUnitFactor(unit, metersPerSimUnit)).toFixed(4)
  );
}
