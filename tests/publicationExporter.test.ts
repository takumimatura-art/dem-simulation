import { describe, expect, it } from 'vitest';
import type { CppHistoryRow } from '../src/types/sim';
import { buildPublicationFigureSvg } from '../src/ui/publicationExporter';

const SAMPLE_HISTORY: CppHistoryRow[] = [
  {
    simTimeSec: 0,
    phase: 'settling',
    particleCount: 500,
    rpm: 0,
    completedRevolutions: 0,
    rightChamberCount: 500,
    mechCount: 0,
    leftChamberCount: 0,
    rightChamberMassKg: 0.25,
    mechMassKg: 0,
    leftChamberMassKg: 0,
    rightToMechCount: 0,
    mechToLeftCount: 0,
    leftToMechCount: 0,
    mechToRightCount: 0,
    netRightToLeftCount: 0,
    rightToMechMassKg: 0,
    mechToLeftMassKg: 0,
    leftToMechMassKg: 0,
    mechToRightMassKg: 0,
    netRightToLeftMassKg: 0,
    roundTripParticles: 0,
    carryBackCount: 0,
    carryBackMassKg: 0,
    gateNetMassKg: 0,
    gateNetMassRateKgS: 0,
    gateBackflowRatio: 0,
    wallTorqueAxisNm: 0,
    wallPowerW: 0,
    totalMechanicalEnergyJ: 0.5,
    maxOverlapRatio: 0.01,
  },
  {
    simTimeSec: 0.5,
    phase: 'settling',
    particleCount: 500,
    rpm: 0,
    completedRevolutions: 0,
    rightChamberCount: 500,
    mechCount: 0,
    leftChamberCount: 0,
    rightChamberMassKg: 0.25,
    mechMassKg: 0,
    leftChamberMassKg: 0,
    rightToMechCount: 0,
    mechToLeftCount: 0,
    leftToMechCount: 0,
    mechToRightCount: 0,
    netRightToLeftCount: 0,
    rightToMechMassKg: 0,
    mechToLeftMassKg: 0,
    leftToMechMassKg: 0,
    mechToRightMassKg: 0,
    netRightToLeftMassKg: 0,
    roundTripParticles: 0,
    carryBackCount: 0,
    carryBackMassKg: 0,
    gateNetMassKg: 0,
    gateNetMassRateKgS: 0,
    gateBackflowRatio: 0,
    wallTorqueAxisNm: 0,
    wallPowerW: 0,
    totalMechanicalEnergyJ: 0.2,
    maxOverlapRatio: 0.01,
  },
  {
    simTimeSec: 1.5,
    phase: 'active',
    particleCount: 500,
    rpm: 20,
    completedRevolutions: 0.5,
    rightChamberCount: 380,
    mechCount: 70,
    leftChamberCount: 50,
    rightChamberMassKg: 0.19,
    mechMassKg: 0.035,
    leftChamberMassKg: 0.025,
    rightToMechCount: 120,
    mechToLeftCount: 50,
    leftToMechCount: 2,
    mechToRightCount: 4,
    netRightToLeftCount: 48,
    rightToMechMassKg: 0.06,
    mechToLeftMassKg: 0.025,
    leftToMechMassKg: 0.001,
    mechToRightMassKg: 0.002,
    netRightToLeftMassKg: 0.024,
    roundTripParticles: 1,
    carryBackCount: 4,
    carryBackMassKg: 0.002,
    gateNetMassKg: 0.024,
    gateNetMassRateKgS: 0.016,
    gateBackflowRatio: 0.05,
    wallTorqueAxisNm: 0.2,
    wallPowerW: 0.42,
    totalMechanicalEnergyJ: 0.65,
    maxOverlapRatio: 0.012,
  },
];

describe('publicationExporter', () => {
  it('renders crisp white-background 2400x1500 SVG for all publication figure kinds', () => {
    const fourWay = buildPublicationFigureSvg('four-way', { history: SAMPLE_HISTORY });
    expect(fourWay).toContain('viewBox="0 0 2400 1500"');
    expect(fourWay).toContain('fill="#ffffff"');
    expect(fourWay).toContain('4-Way Cumulative Particle Transport');
    expect(fourWay).toContain('<polyline');
    expect(fourWay).toContain('Settling');

    const chamberMass = buildPublicationFigureSvg('chamber-mass', { history: SAMPLE_HISTORY });
    expect(chamberMass).toContain('Chamber Mass (g)');
    expect(chamberMass).toContain('Right Chamber');
    expect(chamberMass).toContain('Seal Mechanism');

    const packing = buildPublicationFigureSvg('packing', {
      packingSeries: [
        { simTimeSec: 0, packingFraction: 0.1, minLocalPackingFraction: 0.02 },
        { simTimeSec: 1.5, packingFraction: 0.52, minLocalPackingFraction: 0.34 },
      ],
      selfSealThreshold: 0.45,
    });
    expect(packing).toContain('Packing Fraction φ (-)');
    expect(packing).toContain('Self-Seal Threshold (φ = 0.45)');
    expect(packing).toContain('Min Local φ (Void Check)');
  });

  it('escapes XML special characters and handles empty datasets gracefully', () => {
    const emptySvg = buildPublicationFigureSvg('four-way', {
      history: [],
      titleNote: 'A & B <test>',
    });
    expect(emptySvg).toContain('<svg');
    expect(emptySvg).toContain('A &amp; B &lt;test&gt;');
    expect(emptySvg).toContain('データがありません');
  });
});
