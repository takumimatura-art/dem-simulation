import { describe, expect, it } from 'vitest';
import { CppReplayBuffer } from '../src/ui/replayBar';
import type { CppStatsSnapshot } from '../src/types/sim';

function makeDummyStats(simTime: number, rpm = 10): CppStatsSnapshot {
  return {
    particleCount: 100,
    simTime,
    phase: 'active',
    totalRotationAngleRad: simTime * ((rpm * 2 * Math.PI) / 60),
    completedRevolutions: (simTime * rpm) / 60,
    rpm,
    rotationPeriodSec: 60 / Math.max(1, rpm),
    froudeNumber: 0.05,
    wallForceMag: 1.2,
    wallTorqueAxis: 0.3,
    wallPowerW: 0.4,
    spawnedTotalCount: 100,
    spawnedTotalMassKg: 0.5,
    gate: {
      forwardCount: 10,
      backwardCount: 1,
      totalCrossed: 9,
      forwardMassKg: 0.05,
      backwardMassKg: 0.005,
      netMassKg: 0.045,
      forwardMassRateKgS: 0.01,
      backwardMassRateKgS: 0.001,
      netMassRateKgS: 0.009,
      backflowRatio: 0.1,
    },
    fourWay: {
      rightToMechCount: 12,
      mechToLeftCount: 8,
      leftToMechCount: 1,
      mechToRightCount: 2,
      netRightToLeftCount: 7,
      rightToMechMassKg: 0.06,
      mechToLeftMassKg: 0.04,
      leftToMechMassKg: 0.005,
      mechToRightMassKg: 0.01,
      netRightToLeftMassKg: 0.035,
      rightToMechRateCountPerS: 2,
      mechToLeftRateCountPerS: 1.5,
      leftToMechRateCountPerS: 0.2,
      mechToRightRateCountPerS: 0.3,
      netRateCountPerS: 1.2,
      rightToMechRateMassKgS: 0.01,
      mechToLeftRateMassKgS: 0.0075,
      leftToMechRateMassKgS: 0.001,
      mechToRightRateMassKgS: 0.0015,
      netRateMassKgS: 0.006,
      roundTripParticles: 1,
      totalRoundTripEvents: 1,
      carryBackCount: 2,
      carryBackMassKg: 0.01,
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
      rotZ: simTime,
      angle: simTime,
    },
    zones: [],
  };
}

describe('CppReplayBuffer', () => {
  it('stores frames in order and supports random access & clear', () => {
    const buf = new CppReplayBuffer(10, 10 * 1024 * 1024);
    for (let i = 0; i < 4; i++) {
      buf.push({
        simTime: i * 0.25,
        rotationAngleRad: i * 0.1,
        completedRevolutions: i * 0.05,
        totalParticles: 100,
        renderedParticles: 100,
        meshTransform: { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: i * 0.1 },
        stats: makeDummyStats(i * 0.25),
        compactBuffer: new ArrayBuffer(128),
      });
    }

    expect(buf.getCount()).toBe(4);
    expect(buf.getLatestIndex()).toBe(3);
    expect(buf.getLastSimTime()).toBeCloseTo(0.75);
    expect(buf.getFrame(2)?.simTime).toBeCloseTo(0.5);
    expect(buf.getFrame(99)).toBeNull();

    buf.clear();
    expect(buf.getCount()).toBe(0);
    expect(buf.getTotalBytes()).toBe(0);
  });

  it('decimates older frames cleanly while preserving t=0 and latest frame when maxFrames is reached', () => {
    const buf = new CppReplayBuffer(6, 10 * 1024 * 1024);
    for (let i = 0; i < 10; i++) {
      buf.push({
        simTime: i * 0.1,
        rotationAngleRad: 0,
        completedRevolutions: 0,
        totalParticles: 100,
        renderedParticles: 100,
        meshTransform: { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0 },
        stats: makeDummyStats(i * 0.1),
        compactBuffer: new ArrayBuffer(64),
      });
    }

    expect(buf.getCount()).toBeLessThanOrEqual(6);
    expect(buf.getFrame(0)?.simTime).toBeCloseTo(0);
    expect(buf.getFrame(buf.getLatestIndex())?.simTime).toBeCloseTo(0.9);
    expect(buf.getTotalBytes()).toBe(buf.getCount() * 64);
  });

  it('maintains uniform temporal coverage across long 60s runs without dropping middle frames', () => {
    const buf = new CppReplayBuffer(300, 256 * 1024 * 1024);
    const dt = 1 / 60;
    for (let i = 0; i <= 3600; i++) {
      const t = i * dt;
      buf.push({
        simTime: t,
        rotationAngleRad: 0,
        completedRevolutions: 0,
        totalParticles: 100,
        renderedParticles: 100,
        meshTransform: { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0 },
        stats: makeDummyStats(t),
        compactBuffer: new ArrayBuffer(64),
      });
    }

    const count = buf.getCount();
    expect(count).toBeLessThanOrEqual(300);
    expect(count).toBeGreaterThanOrEqual(150);
    expect(buf.getFrame(0)?.simTime).toBeCloseTo(0);
    expect(buf.getFrame(buf.getLatestIndex())?.simTime).toBeCloseTo(60);

    let maxGap = 0;
    for (let i = 0; i < count - 1; i++) {
      const f0 = buf.getFrame(i)!;
      const f1 = buf.getFrame(i + 1)!;
      maxGap = Math.max(maxGap, f1.simTime - f0.simTime);
    }
    expect(maxGap).toBeLessThan(0.5);
  });

  it('maintains uniform temporal spacing when constrained by maxBytes budget', () => {
    const maxBytes = 2 * 1024 * 1024;
    const frameBytes = 16 * 1024;
    const buf = new CppReplayBuffer(1200, maxBytes);
    const dt = 1 / 60;
    for (let i = 0; i < 1000; i++) {
      const t = i * dt;
      buf.push({
        simTime: t,
        rotationAngleRad: 0,
        completedRevolutions: 0,
        totalParticles: 100,
        renderedParticles: 100,
        meshTransform: { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0 },
        stats: makeDummyStats(t),
        compactBuffer: new ArrayBuffer(frameBytes),
      });
    }

    const count = buf.getCount();
    expect(buf.getTotalBytes()).toBeLessThanOrEqual(maxBytes);
    expect(buf.getFrame(0)?.simTime).toBeCloseTo(0);
    expect(buf.getFrame(buf.getLatestIndex())?.simTime).toBeCloseTo(999 * dt);

    let maxGap = 0;
    for (let i = 0; i < count - 1; i++) {
      const f0 = buf.getFrame(i)!;
      const f1 = buf.getFrame(i + 1)!;
      maxGap = Math.max(maxGap, f1.simTime - f0.simTime);
    }
    expect(maxGap).toBeLessThan(0.5);
  });
});
