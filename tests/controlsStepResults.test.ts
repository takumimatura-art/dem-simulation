import { describe, expect, it } from 'vitest';
import type { CppStatsSnapshot, CppStatusMessage, CppZoneStats, RegionZone3D } from '../src/types/sim';
import {
  computeResultsDashboardViewModel,
  formatCompactMass,
} from '../src/ui/controlsStepResults';

function makeZone(overrides: Partial<CppZoneStats> = {}): CppZoneStats {
  return {
    id: 'z-1',
    label: 'Zone',
    role: 'custom',
    insideCount: 0,
    insideMassKg: 0,
    packingFraction: 0,
    porosity: 1,
    isSelfSealed: false,
    enteredCount: 0,
    exitedCount: 0,
    enteredMassKg: 0,
    exitedMassKg: 0,
    meanRtdSec: 0,
    activeMeanAgeSec: 0,
    ergunPressureDropPa: 0,
    ...overrides,
  };
}

function makeStatusMsg(statsOverrides: Partial<CppStatsSnapshot> = {}): CppStatusMessage {
  const stats: CppStatsSnapshot = {
    particleCount: 1000,
    simTime: 10.8,
    phase: 'active',
    totalRotationAngleRad: 1.8 * 2 * Math.PI,
    completedRevolutions: 1,
    rpm: 10,
    rotationPeriodSec: 6.0,
    froudeNumber: 0.05,
    wallForceMag: 1.2,
    wallTorqueAxis: 0.3,
    wallPowerW: 0.4,
    spawnedTotalCount: 1000,
    spawnedTotalMassKg: 1.5,
    gate: {
      forwardCount: 100,
      backwardCount: 5,
      totalCrossed: 105,
      forwardMassKg: 0.15,
      backwardMassKg: 0.0075,
      netMassKg: 0.1425,
      forwardMassRateKgS: 0.015,
      backwardMassRateKgS: 0.00075,
      netMassRateKgS: 0.01425,
      backflowRatio: 0.05,
    },
    fourWay: {
      rightToMechCount: 120,
      mechToLeftCount: 90,
      leftToMechCount: 4,
      mechToRightCount: 6,
      netRightToLeftCount: 86,
      rightToMechMassKg: 0.18,
      mechToLeftMassKg: 0.135,
      leftToMechMassKg: 0.006,
      mechToRightMassKg: 0.009,
      netRightToLeftMassKg: 0.129,
      rightToMechRateCountPerS: 11.1,
      mechToLeftRateCountPerS: 8.3,
      leftToMechRateCountPerS: 0.37,
      mechToRightRateCountPerS: 0.56,
      netRateCountPerS: 7.96,
      rightToMechRateMassKgS: 0.016,
      mechToLeftRateMassKgS: 0.0125,
      leftToMechRateMassKgS: 0.00055,
      mechToRightRateMassKgS: 0.00083,
      netRateMassKgS: 0.0119,
      roundTripParticles: 3,
      totalRoundTripEvents: 5,
      carryBackCount: 6,
      carryBackMassKg: 0.009,
    },
    energy: {
      translationalKE: 0.1,
      rotationalKE: 0.02,
      potentialEnergy: 0.5,
      totalMechanicalEnergy: 0.62,
      cumulativeWallWork: 0.2,
    },
    diagnostics: {
      dtSubUsed: 1e-4,
      rayleighDtMin: 2e-4,
      lastSubsteps: 10,
      maxOverlapRatio: 0.01,
      particlePairOverflows: 0,
      wallPairOverflows: 0,
      meshPairOverflows: 0,
      knCapActivations: 0,
      depenetrationEvents: 0,
      stability: 'stable',
    },
    meshTransform: {
      posX: 0,
      posY: 0,
      posZ: 0,
      rotX: 0,
      rotY: 0,
      rotZ: 1.8 * 2 * Math.PI,
      angle: 1.8 * 2 * Math.PI,
    },
    zones: [
      makeZone({ id: 'z-right', role: 'right-chamber', insideCount: 600, insideMassKg: 0.9 }),
      makeZone({
        id: 'z-mech',
        role: 'mechanism',
        insideCount: 250,
        insideMassKg: 0.375,
        packingFraction: 0.52,
        minLocalPackingFraction: 0.41,
        voidChannelAreaRatio: 0.08,
        hasGasLeakChannel: false,
      }),
      makeZone({ id: 'z-left', role: 'left-chamber', insideCount: 150, insideMassKg: 0.225 }),
    ],
    ...statsOverrides,
  };

  return {
    type: 'status',
    status: 'completed',
    mode: 'single',
    jobId: 'job-1',
    progress: 1,
    wallElapsedSec: 2.5,
    simTime: stats.simTime,
    targetTimeSec: 10.8,
    particleCount: stats.particleCount,
    currentRpm: stats.rpm,
    error: null,
    stats,
    historyCount: 20,
    revolutionsCount: 1,
  };
}

describe('formatCompactMass', () => {
  it('formats zero, sub-10g values in grams, >=10g values in kg, and negative values', () => {
    expect(formatCompactMass(0)).toBe('0.000 kg');
    expect(formatCompactMass(0.0025)).toBe('2.50 g');
    expect(formatCompactMass(-0.00456)).toBe('-4.56 g');
    expect(formatCompactMass(0.01)).toBe('0.010 kg');
    expect(formatCompactMass(0.129, 4)).toBe('0.1290 kg');
    expect(formatCompactMass(Number.NaN)).toBe('0 g');
  });
});

describe('computeResultsDashboardViewModel', () => {
  it('detects missing mechanism role and warns explicitly', () => {
    const msg = makeStatusMsg({
      zones: [
        makeZone({ id: 'z-r', role: 'right-chamber', insideCount: 500 }),
        makeZone({ id: 'z-l', role: 'left-chamber', insideCount: 100 }),
      ],
    });
    const vm = computeResultsDashboardViewModel(msg);
    expect(vm.missingRoles).toEqual(['機構']);
    expect(vm.roleWarningText).toContain('機構');
    expect(vm.mechNodeText).toBe('未設定');
    expect(vm.sealStatus).toBe('none');
    expect(vm.voidText).toBe('--');
  });

  it('aggregates multiple zones per role (sum counts, weighted phi, worst local min/void/leak)', () => {
    const msg = makeStatusMsg({
      zones: [
        makeZone({ id: 'r1', role: 'right-chamber', insideCount: 400, insideMassKg: 0.4 }),
        makeZone({ id: 'r2', role: 'right-chamber', insideCount: 250, insideMassKg: 0.25 }),
        makeZone({
          id: 'm1',
          role: 'mechanism',
          insideCount: 100,
          packingFraction: 0.6,
          effectiveVolumeM3: 1.0,
          minLocalPackingFraction: 0.45,
          voidChannelAreaRatio: 0.05,
          hasGasLeakChannel: false,
        }),
        makeZone({
          id: 'm2',
          role: 'mechanism',
          insideCount: 80,
          packingFraction: 0.4,
          effectiveVolumeM3: 3.0,
          minLocalPackingFraction: 0.22,
          voidChannelAreaRatio: 0.35,
          hasGasLeakChannel: true,
        }),
        makeZone({ id: 'l1', role: 'left-chamber', insideCount: 1200, insideMassKg: 1.2 }),
      ],
    });
    const vm = computeResultsDashboardViewModel(msg);
    expect(vm.missingRoles).toEqual([]);
    expect(vm.roleWarningText).toBe('');
    expect(vm.rightNodeText).toBe('650個');
    expect(vm.leftNodeText).toBe('1,200個');
    // Volume-weighted average: (0.6*1 + 0.4*3) / 4 = 0.45 -> 45%
    expect(vm.mechNodeText).toBe('φ=45%');
    // Worst minLocalPackingFraction = 22.0%, max voidChannelAreaRatio = 35%
    expect(vm.voidText).toBe('22.0% / 35%');
    expect(vm.sealStatus).toBe('leak');
    expect(vm.voidBadgeText).toBe('ガス抜け警戒');
  });

  it('uses continuous totalRotationAngleRad for per-revolution rate instead of floored completedRevolutions', () => {
    const msg = makeStatusMsg({
      totalRotationAngleRad: 1.8 * 2 * Math.PI,
      completedRevolutions: 1,
      fourWay: {
        ...makeStatusMsg().stats!.fourWay,
        netRightToLeftCount: 180,
      },
    });
    const vm = computeResultsDashboardViewModel(msg);
    // 180 / 1.8 = 100.0 particle/rev (not 180.0 particle/rev)
    expect(vm.perRevText).toBe('100.0 particle/rev');
    expect(vm.revMetaText).toContain('1.80 rev');
  });

  it('formats < 1 revolution clearly with partial revolution progress', () => {
    const msg = makeStatusMsg({
      totalRotationAngleRad: 0.45 * 2 * Math.PI,
      completedRevolutions: 0,
    });
    const vm = computeResultsDashboardViewModel(msg);
    expect(vm.perRevText).toBe('1回転未満 (0.45 rev)');

    const zeroRevMsg = makeStatusMsg({
      totalRotationAngleRad: 0,
      completedRevolutions: 0,
    });
    expect(computeResultsDashboardViewModel(zeroRevMsg).perRevText).toBe('1回転未満');
  });

  it('distinguishes healthy seal vs gas leak and carry-back warning', () => {
    const healthyVm = computeResultsDashboardViewModel(makeStatusMsg());
    expect(healthyVm.sealStatus).toBe('sealed');
    expect(healthyVm.voidBadgeText).toBe('シール健全');
    expect(healthyVm.hasCarryBack).toBe(true);
    expect(healthyVm.carryBackText).toBe('6個 (9.00 g)');

    const noCarryBackMsg = makeStatusMsg({
      fourWay: {
        ...makeStatusMsg().stats!.fourWay,
        carryBackCount: 0,
        carryBackMassKg: 0,
      },
    });
    const noCarryVm = computeResultsDashboardViewModel(noCarryBackMsg);
    expect(noCarryVm.hasCarryBack).toBe(false);
    expect(noCarryVm.carryBackText).toBe('0個 (0.0000 kg)');
  });

  it('prefixes footer metadata with [沈降中] during settling phase', () => {
    const settlingMsg = makeStatusMsg({ phase: 'settling' });
    const vm = computeResultsDashboardViewModel(settlingMsg);
    expect(vm.revMetaText.startsWith('[沈降中] ')).toBe(true);
  });

  it('enables 2-chamber direct mode when mechanism is unset and both chambers exist', () => {
    const twoChamberMsg = makeStatusMsg({
      zones: [
        makeZone({ id: 'z-r', role: 'right-chamber', insideCount: 500 }),
        makeZone({ id: 'z-l', role: 'left-chamber', insideCount: 200 }),
      ],
    });
    const vm = computeResultsDashboardViewModel(twoChamberMsg);
    expect(vm.isTwoChamberMode).toBe(true);
    expect(vm.missingRoles).toEqual(['機構']);

    const threeChamberVm = computeResultsDashboardViewModel(makeStatusMsg());
    expect(threeChamberVm.isTwoChamberMode).toBe(false);
  });

  it('distinguishes stale stats from unconfigured roles when configuredZones already includes mechanism', () => {
    const staleMsg = makeStatusMsg({
      zones: [
        makeZone({ id: 'z-r', role: 'right-chamber', insideCount: 500 }),
        makeZone({ id: 'z-l', role: 'left-chamber', insideCount: 200 }),
      ],
    });
    const configuredZones: RegionZone3D[] = [
      {
        id: 'z-r',
        label: 'Right',
        role: 'right-chamber',
        x: 0,
        y: 0,
        z: 0.2,
        halfX: 0.2,
        halfY: 0.2,
        halfZ: 0.2,
        colorHex: 0x38bdf8,
        enabled: true,
        insideCount: 0,
        enteredCount: 0,
        exitedCount: 0,
        entryRate: 0,
        exitRate: 0,
      },
      {
        id: 'z-m',
        label: 'Seal',
        role: 'mechanism',
        x: 0,
        y: 0,
        z: 0,
        halfX: 0.2,
        halfY: 0.2,
        halfZ: 0.1,
        colorHex: 0xf59e0b,
        enabled: true,
        insideCount: 0,
        enteredCount: 0,
        exitedCount: 0,
        entryRate: 0,
        exitRate: 0,
      },
      {
        id: 'z-l',
        label: 'Left',
        role: 'left-chamber',
        x: 0,
        y: 0,
        z: -0.2,
        halfX: 0.2,
        halfY: 0.2,
        halfZ: 0.2,
        colorHex: 0x34d399,
        enabled: true,
        insideCount: 0,
        enteredCount: 0,
        exitedCount: 0,
        entryRate: 0,
        exitRate: 0,
      },
    ];
    const vm = computeResultsDashboardViewModel(staleMsg, configuredZones);
    expect(vm.roleWarningText).toContain('機構');
    expect(vm.roleWarningText).toContain('設定済み');
    expect(vm.roleWarningText).toContain('C++20 計算開始');
  });
});
