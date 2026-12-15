import { describe, it, expect } from 'vitest';
import { buildCppProjectPayload } from '../src/physics/cppClient';
import { getPreset } from '../src/physics/presets';
import {
  DEFAULT_CPP_CONFIG,
  DEFAULT_SIM_PARAMS,
  cloneParticleTypes,
} from '../src/types/sim';

describe('buildCppProjectPayload', () => {
  it('passes pt.density directly as SI kg/m^3 without legacy < 50 scaling', () => {
    const types = cloneParticleTypes(DEFAULT_SIM_PARAMS.particleTypes);
    types[0].density = 25; // Would previously have been multiplied by 1000
    types[1].density = 1150;
    types[2].density = 42;

    const payload = buildCppProjectPayload({
      params: { ...DEFAULT_SIM_PARAMS, particleTypes: types },
      cppConfig: { ...DEFAULT_CPP_CONFIG },
      spawnPoints: [],
      zones: [],
      preset: getPreset('hopper'),
    });

    const project = payload.project as {
      params: { particleTypes: Array<{ density: number }> };
    };
    expect(project.params.particleTypes[0].density).toBe(25);
    expect(project.params.particleTypes[1].density).toBe(1150);
    expect(project.params.particleTypes[2].density).toBe(42);
  });

  it('passes exact cpp.youngsModulusPa without multiplying by legacy pt.stiffnessScale', () => {
    const types = cloneParticleTypes(DEFAULT_SIM_PARAMS.particleTypes);
    types[0].stiffnessScale = 3.5;
    types[1].stiffnessScale = 0.25;
    types[2].stiffnessScale = 5.0;

    const payload = buildCppProjectPayload({
      params: { ...DEFAULT_SIM_PARAMS, particleTypes: types },
      cppConfig: { ...DEFAULT_CPP_CONFIG, youngsModulusPa: 2.5e7, poissonRatio: 0.28 },
      spawnPoints: [],
      zones: [],
      preset: getPreset('hopper'),
    });

    const project = payload.project as {
      params: {
        particleTypes: Array<{ youngsModulusPa: number; poissonRatio: number }>;
      };
    };
    for (const pt of project.params.particleTypes) {
      expect(pt.youngsModulusPa).toBe(2.5e7);
      expect(pt.poissonRatio).toBe(0.28);
    }
  });

  it('serializes explicit resolved zone roles so zone-mesh stays custom instead of falling back by index', () => {
    const preset = getPreset('custom-3mf');
    const payload = buildCppProjectPayload({
      params: { ...DEFAULT_SIM_PARAMS, presetId: 'custom-3mf' },
      cppConfig: { ...DEFAULT_CPP_CONFIG },
      spawnPoints: [],
      zones: [
        {
          id: 'zone-mesh',
          label: 'メッシュ領域',
          x: 0,
          y: 0,
          z: 0,
          halfX: 0.5,
          halfY: 0.5,
          halfZ: 0.5,
          colorHex: 0x38bdf8,
          enabled: true,
          insideCount: 0,
          enteredCount: 0,
          exitedCount: 0,
          entryRate: 0,
          exitRate: 0,
        },
        {
          id: 'z2',
          label: 'Zone #2',
          role: 'left-chamber',
          x: 0,
          y: 0,
          z: -0.5,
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
      ],
      preset,
    });

    const project = payload.project as {
      zones: Array<{ id: string; role?: string }>;
    };
    expect(project.zones[0].role).toBe('custom');
    expect(project.zones[1].role).toBe('left-chamber');
    expect(preset.defaultZones?.[0].role).toBe('custom');
  });

  it('configures settling with waitForSpawners=true and keeps nozzles enabled for spawn-then-rotate mode', () => {
    const payload = buildCppProjectPayload({
      params: DEFAULT_SIM_PARAMS,
      cppConfig: {
        ...DEFAULT_CPP_CONFIG,
        experimentMode: 'spawn-then-rotate',
        settling: {
          enabled: false,
          maxSettlingTimeSec: 0,
          velocityThresholdMS: 0.02,
          rampUpTimeSec: 0.05,
        },
      },
      spawnPoints: [
        {
          id: 'sp-1',
          name: 'Inlet',
          x: 0,
          y: 0.2,
          z: 0.3,
          radius: 0.05,
          quantity: 500,
          emitted: 0,
          rate: 250,
          enabled: true,
        },
      ],
      zones: [],
      preset: getPreset('hopper'),
    });

    const project = payload.project as {
      params: { cpp: { settling: { enabled: boolean; waitForSpawners?: boolean; maxSettlingTimeSec: number } } };
      spawnPoints: Array<{ enabled: boolean }>;
      initialFill?: unknown;
    };
    expect(project.initialFill).toBeUndefined();
    expect(project.spawnPoints[0].enabled).toBe(true);
    expect(project.params.cpp.settling.enabled).toBe(true);
    expect(project.params.cpp.settling.waitForSpawners).toBe(true);
    expect(project.params.cpp.settling.maxSettlingTimeSec).toBe(0);
  });

  it('serializes dual-chamber batch counts and particle types into initialFill in batch-settle mode', () => {
    const payload = buildCppProjectPayload({
      params: DEFAULT_SIM_PARAMS,
      cppConfig: {
        ...DEFAULT_CPP_CONFIG,
        experimentMode: 'batch-settle',
        batchRightCount: 1200,
        batchLeftCount: 800,
        batchRightParticleType: 0,
        batchLeftParticleType: 1,
        batchTargetMassKg: 0,
      },
      spawnPoints: [],
      zones: [],
      preset: getPreset('hopper'),
    });

    const project = payload.project as {
      initialFill?: {
        enabled: boolean;
        count: number;
        rightCount?: number;
        leftCount?: number;
        rightParticleType?: number;
        leftParticleType?: number;
      };
    };
    expect(project.initialFill?.enabled).toBe(true);
    expect(project.initialFill?.count).toBe(2000);
    expect(project.initialFill?.rightCount).toBe(1200);
    expect(project.initialFill?.leftCount).toBe(800);
    expect(project.initialFill?.rightParticleType).toBe(0);
    expect(project.initialFill?.leftParticleType).toBe(1);
  });
  it('passes wallMaterials, initialRotationAngleDeg and mesh part materialId to the C++ payload', () => {
    const basePreset = getPreset('hopper');
    const preset = {
      ...basePreset,
      boundaries: [
        {
          kind: 'mesh' as const,
          triangles: new Float32Array([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0]),
          triangleCount: 1,
          name: 'ScrewBlade',
          partId: 'part-2',
          isStationary: false,
          materialId: 1,
        },
      ],
    };
    const payload = buildCppProjectPayload({
      params: {
        ...DEFAULT_SIM_PARAMS,
        presetId: 'custom-3mf',
        initialRotationAngleDeg: 90,
        interactionMatrix: {
          ...DEFAULT_SIM_PARAMS.interactionMatrix,
          wallMaterials: [
            {
              label: 'AcrylicOuter',
              youngsModulusPa: 3.0e9,
              poissonRatio: 0.37,
              restitution: 0.7,
              slidingFriction: 0.22,
              rollingFriction: 0.01,
              rollingStiffnessRatio: 1.0,
              rollingDampingRatio: 0.3,
              cohesion: 0,
            },
            {
              label: 'PLAScrew',
              youngsModulusPa: 2.4e9,
              poissonRatio: 0.35,
              restitution: 0.55,
              slidingFriction: 0.42,
              rollingFriction: 0.03,
              rollingStiffnessRatio: 1.5,
              rollingDampingRatio: 0.4,
              cohesion: 0,
            },
          ],
        },
      },
      cppConfig: { ...DEFAULT_CPP_CONFIG },
      spawnPoints: [],
      zones: [],
      preset,
    });
    const project = payload.project as {
      params: {
        initialRotationAngleDeg: number;
        cpp: { initialRotationAngleDeg: number };
        interactionMatrix: { wallMaterials: Array<{ label: string }> };
      };
      meshParts: Array<{ name: string; materialId: number }>;
    };
    expect(project.params.initialRotationAngleDeg).toBe(90);
    expect(project.params.cpp.initialRotationAngleDeg).toBe(90);
    expect(project.params.interactionMatrix.wallMaterials.map((w) => w.label)).toEqual([
      'AcrylicOuter',
      'PLAScrew',
    ]);
    expect(project.meshParts).toHaveLength(1);
    expect(project.meshParts[0].materialId).toBe(1);
  });

  it('sends scaleMode and mmPerUnit on the raw-CAD fallback path', () => {
    const payload = buildCppProjectPayload({
      params: { ...DEFAULT_SIM_PARAMS, presetId: 'custom-3mf' },
      cppConfig: { ...DEFAULT_CPP_CONFIG },
      spawnPoints: [],
      zones: [],
      preset: getPreset('hopper'), // no mesh boundaries -> raw CAD fallback
      customMeshSaved: {
        name: 'reactor.stl',
        zUpToYUp: true,
        scale: 1,
        addFloor: true,
        spawnerLocation: 'above',
        rawBuffer: new Uint8Array([1, 2, 3]).buffer,
        scaleMode: 'real-mm',
        unitConversion: '1000mm-per-m',
        mmPerUnit: 1000,
        unitSchemaVersion: 2,
        preserveOrigin: true,
        referenceMaxMm: 180,
      },
    });
    const project = payload.project as {
      customMesh: Record<string, unknown>;
      meshParts?: unknown;
    };
    expect(project.meshParts).toBeUndefined();
    expect(project.customMesh.scaleMode).toBe('real-mm');
    expect(project.customMesh.unitConversion).toBe('1000mm-per-m');
    expect(project.customMesh.mmPerUnit).toBe(1000);
    expect(project.customMesh.unitSchemaVersion).toBe(2);
    expect(project.customMesh.preserveOrigin).toBe(true);
    expect(project.customMesh.referenceMaxMm).toBe(180);
    expect(typeof project.customMesh.dataBase64).toBe('string');
  });
});
