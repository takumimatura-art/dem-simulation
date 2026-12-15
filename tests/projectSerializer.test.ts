import { describe, it, expect } from 'vitest';
import {
  ClippingConfig,
  ColorbarConfig,
  DEFAULT_SIM_PARAMS,
  RegionZone3D,
  SavedCameraPose,
  SimParams,
  SpawnPoint3D,
  ZONE_PALETTE_HEX,
} from '../src/types/sim';
import { createDefaultColorbarConfig } from '../src/renderer/colormaps';
import {
  arrayBufferToBase64,
  base64ToArrayBuffer,
  parseProjectJson,
  serializeProject,
} from '../src/ui/projectSerializer';

describe('Project Serializer (.demsim.json) Verification Suite', () => {
  describe('Built-in Preset Project Round-Trip', () => {
    it('serializes and parses params, colorMode, spawnPoints, zones, camera, and null customMesh cleanly', () => {
      const params: SimParams = {
        ...DEFAULT_SIM_PARAMS,
        presetId: 'two-chamber',
        gravity: 9.8,
        restitution: 0.45,
        friction: 0.62,
        typeBRatio: 0.28,
        inflowRate: 210,
        drumSpeed: 0.5,
        substeps: 10,
        airDrag: 0.08,
        meshMotionMode: 'none',
        meshMotionSpeed: 1.4,
      };

      const spawnPoints: SpawnPoint3D[] = [
        {
          id: 'sp-1',
          name: 'Left Inlet',
          x: -2.5,
          y: 3.8,
          z: 0.2,
          radius: 0.6,
          quantity: 50,
          emitted: 37, // Non-zero runtime count must reset to 0
          rate: 140,
          useGlobalRate: false,
          enabled: true,
        },
        {
          id: 'sp-2',
          name: 'Right Inlet',
          x: 1.8,
          y: 4.2,
          z: -0.4,
          radius: 0.75,
          quantity: 0,
          emitted: 120,
          rate: 180,
          useGlobalRate: true,
          enabled: false,
        },
      ];

      const zones: RegionZone3D[] = [
        {
          id: 'zone-1',
          label: 'Upper Chamber',
          x: -2.2,
          y: 0.5,
          z: 0.0,
          halfX: 1.8,
          halfY: 1.2,
          halfZ: 1.5,
          colorHex: ZONE_PALETTE_HEX[0],
          enabled: true,
          insideCount: 19,
          enteredCount: 44,
          exitedCount: 25,
          entryRate: 12.5,
          exitRate: 8.2,
        },
        {
          id: 'zone-2',
          label: 'Outlet Tray',
          x: 2.5,
          y: -2.5,
          z: 0.0,
          halfX: 2.0,
          halfY: 0.8,
          halfZ: 1.6,
          colorHex: ZONE_PALETTE_HEX[2],
          enabled: false,
          insideCount: 5,
          enteredCount: 11,
          exitedCount: 6,
          entryRate: 3.0,
          exitRate: 1.5,
        },
      ];

      const camera: SavedCameraPose = {
        position: { x: 6.5, y: 4.2, z: 11.8 },
        target: { x: 0.2, y: -0.5, z: 0.1 },
      };

      const jsonText = serializeProject({
        params,
        colorMode: 'zone',
        spawnPoints,
        zones,
        customMesh: null,
        camera,
      });

      const { data, customMeshBuffer } = parseProjectJson(jsonText);

      expect(data.format).toBe('dem-particle-sim-project');
      expect(data.version).toBe(1);
      expect(typeof data.savedAt).toBe('string');
      expect(data.savedAt.length).toBeGreaterThan(0);

      expect(data.params).toEqual(params);
      expect(data.colorMode).toBe('zone');
      expect(data.customMesh).toBeNull();
      expect(customMeshBuffer).toBeNull();
      expect(data.camera).toEqual(camera);

      // Runtime counters must be zeroed on save/load
      expect(data.spawnPoints).toEqual([
        { ...spawnPoints[0], emitted: 0 },
        { ...spawnPoints[1], emitted: 0 },
      ]);
      expect(data.zones).toEqual([
        {
          ...zones[0],
          insideCount: 0,
          enteredCount: 0,
          exitedCount: 0,
          entryRate: 0,
          exitRate: 0,
        },
        {
          ...zones[1],
          insideCount: 0,
          enteredCount: 0,
          exitedCount: 0,
          entryRate: 0,
          exitRate: 0,
        },
      ]);
    });
  });

  describe('Custom Mesh Binary (.3mf / .stl) Base64 Round-Trip', () => {
    it('encodes and decodes >100KB binary ArrayBuffer byte-for-byte without stack overflow', () => {
      // 131,109 bytes (>100KB, crosses multiple 32KiB chunks, non-multiple of 3)
      const byteLength = 128 * 1024 + 37;
      const rawBytes = new Uint8Array(byteLength);
      rawBytes[0] = 0x50; // 'P'
      rawBytes[1] = 0x4b; // 'K'
      for (let i = 2; i < byteLength; i++) {
        rawBytes[i] = (i * 131 + 17) & 0xff;
      }

      // Direct Base64 helper round-trip
      const b64 = arrayBufferToBase64(rawBytes.buffer);
      expect(b64.length).toBeGreaterThan(100_000);
      const decodedBytes = new Uint8Array(base64ToArrayBuffer(b64));
      expect(decodedBytes).toEqual(rawBytes);

      // Full project serialization round-trip with CustomMeshConfig
      const params: SimParams = {
        ...DEFAULT_SIM_PARAMS,
        presetId: 'custom-3mf',
        meshMotionMode: 'rotate-z',
        meshMotionSpeed: 2.2,
      };

      const jsonText = serializeProject({
        params,
        colorMode: 'velocity',
        spawnPoints: [],
        zones: [],
        customMesh: {
          name: 'large-hopper.3mf',
          rawBuffer: rawBytes.buffer,
          zUpToYUp: false,
          scale: 1.75,
          addFloor: false,
          spawnerLocation: 'center',
        },
      });

      const { data, customMeshBuffer } = parseProjectJson(jsonText);

      expect(data.params.presetId).toBe('custom-3mf');
      expect(data.params.meshMotionMode).toBe('rotate-z');
      expect(data.params.meshMotionSpeed).toBeCloseTo(2.2, 6);
      expect(data.customMesh).not.toBeNull();
      expect(data.customMesh!.name).toBe('large-hopper.3mf');
      expect(data.customMesh!.zUpToYUp).toBe(false);
      expect(data.customMesh!.scale).toBeCloseTo(1.75, 6);
      expect(data.customMesh!.addFloor).toBe(false);
      expect(data.customMesh!.spawnerLocation).toBe('center');

      expect(customMeshBuffer).not.toBeNull();
      const restoredBytes = new Uint8Array(customMeshBuffer!);
      expect(restoredBytes.byteLength).toBe(byteLength);
      expect(restoredBytes).toEqual(rawBytes);
      // Unit metadata is always written explicitly (schema v2).
      expect(data.customMesh!.scaleMode).toBe('real-mm');
      expect(data.customMesh!.unitConversion).toBe('1000mm-per-m');
      expect(data.customMesh!.mmPerUnit).toBe(1000);
      expect(data.customMesh!.unitSchemaVersion).toBe(2);
      expect(data.customMesh!.legacyUnitFallback).toBeUndefined();
    });

    it('restores pre-schema files at legacy scale instead of migrating to SI', () => {
      const legacyJson = JSON.stringify({
        format: 'dem-particle-sim-project',
        version: 1,
        params: { presetId: 'custom-3mf' },
        customMesh: {
          name: 'old.stl',
          dataBase64: arrayBufferToBase64(new Uint8Array([1, 2, 3]).buffer),
        },
      });
      const { data } = parseProjectJson(legacyJson);
      expect(data.customMesh!.scaleMode).toBe('auto');
      expect(data.customMesh!.legacyUnitFallback).toBe(true);

      const legacyRealMm = JSON.stringify({
        format: 'dem-particle-sim-project',
        version: 1,
        params: { presetId: 'custom-3mf' },
        customMesh: {
          name: 'old2.stl',
          dataBase64: arrayBufferToBase64(new Uint8Array([1, 2, 3]).buffer),
          scaleMode: 'real-mm',
        },
      });
      const parsed2 = parseProjectJson(legacyRealMm);
      expect(parsed2.data.customMesh!.scaleMode).toBe('real-mm');
      expect(parsed2.data.customMesh!.legacyUnitFallback).toBe(true);
    });
  });

  describe('Validation, Error Handling & Forward-Compatible Partial Params', () => {
    it('throws descriptive errors for malformed JSON, invalid root, wrong format, or unsupported version', () => {
      expect(() => parseProjectJson('{ bad json')).toThrow(/Invalid JSON syntax/);
      expect(() => parseProjectJson('[]')).toThrow(/Invalid project root/);
      expect(() => parseProjectJson('"hello"')).toThrow(/Invalid project root/);

      expect(() =>
        parseProjectJson(JSON.stringify({ format: 'wrong-app', version: 1 }))
      ).toThrow(/Unsupported project format/);

      expect(() =>
        parseProjectJson(
          JSON.stringify({ format: 'dem-particle-sim-project', version: 99 })
        )
      ).toThrow(/Unsupported version: 99/);
    });

    it('throws descriptive errors for invalid customMesh metadata or corrupt Base64', () => {
      const base = {
        format: 'dem-particle-sim-project',
        version: 1,
        params: {},
        colorMode: 'type',
        spawnPoints: [],
        zones: [],
      };

      expect(() =>
        parseProjectJson(JSON.stringify({ ...base, customMesh: 'bad' }))
      ).toThrow(/Invalid customMesh object/);

      expect(() =>
        parseProjectJson(
          JSON.stringify({
            ...base,
            customMesh: { name: '', dataBase64: 'AQID' },
          })
        )
      ).toThrow(/Missing customMesh\.name/);

      expect(() =>
        parseProjectJson(
          JSON.stringify({
            ...base,
            customMesh: { name: 'mesh.stl', dataBase64: '' },
          })
        )
      ).toThrow(/Missing customMesh\.dataBase64/);

      expect(() =>
        parseProjectJson(
          JSON.stringify({
            ...base,
            customMesh: { name: 'mesh.stl', dataBase64: '@@@not-valid-base64!!!' },
          })
        )
      ).toThrow(/Invalid Base64 data/);

      expect(() => base64ToArrayBuffer('@@@not-valid-base64!!!')).toThrow(
        /Invalid Base64 data/
      );
    });

    it('merges partial params safely with DEFAULT_SIM_PARAMS and sanitizes invalid params/colorMode', () => {
      const partialJson = JSON.stringify({
        format: 'dem-particle-sim-project',
        version: 1,
        params: {
          presetId: 'rotating-drum',
          friction: 0.72,
          // Invalid/non-finite fields should fall back to DEFAULT_SIM_PARAMS
          gravity: 'bad-string',
          restitution: null,
          meshMotionMode: 'unknown-mode',
          substeps: 0, // clamped to >= 1
        },
        colorMode: 'nonexistent-color-mode',
        spawnPoints: [],
        zones: [],
        customMesh: null,
      });

      const { data, customMeshBuffer } = parseProjectJson(partialJson);
      expect(customMeshBuffer).toBeNull();
      expect(data.colorMode).toBe('type');
      expect(data.params.presetId).toBe('rotating-drum');
      expect(data.params.friction).toBeCloseTo(0.72, 6);
      expect(data.params.gravity).toBe(DEFAULT_SIM_PARAMS.gravity);
      expect(data.params.restitution).toBe(DEFAULT_SIM_PARAMS.restitution);
      expect(data.params.meshMotionMode).toBe(DEFAULT_SIM_PARAMS.meshMotionMode);
      expect(data.params.substeps).toBe(1);
      expect(data.params.airDrag).toBe(DEFAULT_SIM_PARAMS.airDrag);

      // Legacy pruned fields (airflowStrength, particleScale, vibrate-y) are ignored / coerced safely
      const legacyJson = JSON.stringify({
        format: 'dem-particle-sim-project',
        version: 1,
        params: {
          presetId: 'rotary-kiln',
          meshMotionMode: 'vibrate-y',
          particleScale: 1.5,
          airflowStrength: 35.0,
        },
        customMesh: null,
      });
      const legacyRes = parseProjectJson(legacyJson);
      expect(legacyRes.data.params.presetId).toBe('rotary-kiln');
      expect(legacyRes.data.params.meshMotionMode).toBe('none');

      // Missing params entirely falls back to DEFAULT_SIM_PARAMS
      const missingParamsJson = JSON.stringify({
        format: 'dem-particle-sim-project',
        version: 1,
        customMesh: null,
      });
      const missingRes = parseProjectJson(missingParamsJson);
      expect(missingRes.data.params).toEqual(DEFAULT_SIM_PARAMS);
      expect(missingRes.data.colorMode).toBe('type');
      expect(missingRes.data.spawnPoints).toEqual([]);
      expect(missingRes.data.zones).toEqual([]);

      // presetId 'custom-3mf' with null customMesh safely falls back to 'hopper'
      const missingMeshForCustomPreset = JSON.stringify({
        format: 'dem-particle-sim-project',
        version: 1,
        params: { presetId: 'custom-3mf' },
        customMesh: null,
      });
      expect(parseProjectJson(missingMeshForCustomPreset).data.params.presetId).toBe(
        'hopper'
      );
    });
  });

  describe('Clipping and Colorbar Settings Round-Trip & Sanitization', () => {
    it('round-trips clipping and colorbar settings accurately and sanitizes invalid values', () => {
      const clipping: ClippingConfig = {
        axis: 'z',
        position: -1.25,
        flip: true,
        showGuide: false,
      };
      const colorbar: ColorbarConfig = {
        colormap: 'viridis',
        scaleMode: 'log',
        ranges: {
          ...createDefaultColorbarConfig().ranges,
          velocity: { min: 0.25, max: 14.5, locked: true },
          force: { min: 0.5, max: 120, locked: false },
        },
      };

      const jsonText = serializeProject({
        params: { ...DEFAULT_SIM_PARAMS, presetId: 'rotating-drum' },
        colorMode: 'velocity',
        spawnPoints: [],
        zones: [],
        customMesh: null,
        clipping,
        colorbar,
      });

      const parsed = parseProjectJson(jsonText);
      expect(parsed.data.clipping).toEqual(clipping);
      expect(parsed.data.colorbar).toEqual(colorbar);

      // Invalid clipping axis / colorbar values fall back cleanly
      const invalidSettingsJson = JSON.stringify({
        format: 'dem-particle-sim-project',
        version: 1,
        params: { presetId: 'hopper' },
        customMesh: null,
        clipping: {
          axis: 'w',
          position: 'NaN',
          flip: 1,
          showGuide: 0,
        },
        colorbar: {
          colormap: 'rainbow',
          scaleMode: 'exponential',
          ranges: {
            velocity: { min: 10, max: 5, locked: 'yes' },
          },
        },
      });

      const sanitized = parseProjectJson(invalidSettingsJson);
      expect(sanitized.data.clipping).toEqual({
        axis: 'off',
        position: 0,
        flip: true,
        showGuide: false,
      });
      expect(sanitized.data.colorbar?.colormap).toBe('turbo');
      expect(sanitized.data.colorbar?.scaleMode).toBe('linear');
      expect(sanitized.data.colorbar?.ranges.velocity.locked).toBe(true);
      expect(sanitized.data.colorbar?.ranges.velocity.max).toBeGreaterThan(
        sanitized.data.colorbar?.ranges.velocity.min ?? 0
      );
    });
  });

  describe('Type A/B/C, PSD, Interaction Matrix & Layered Spawn Migration', () => {
    it('round-trips Type A/B/C specs, PSD, non-synced InteractionMatrix, and SpawnPoint initialVelocity/spawnOrder', () => {
      const customParams: SimParams = {
        ...DEFAULT_SIM_PARAMS,
        particleTypes: [
          {
            ...DEFAULT_SIM_PARAMS.particleTypes[0],
            baseRadius: 0.08,
            density: 5.5,
            stiffnessScale: 1.8,
            colorHex: 0x00ffff,
            psdMode: 'normal',
            psdSigma: 0.2,
          },
          {
            ...DEFAULT_SIM_PARAMS.particleTypes[1],
            baseRadius: 0.18,
            psdMode: 'uniform',
            psdSpread: 0.35,
          },
          {
            ...DEFAULT_SIM_PARAMS.particleTypes[2],
            enabled: true,
            ratio: 30,
            colorHex: 0x22c55e,
          },
        ],
        interactionMatrix: {
          syncAll: false,
          pairs: {
            ...DEFAULT_SIM_PARAMS.interactionMatrix.pairs,
            aa: { restitution: 0.6, slidingFriction: 0.8, rollingFriction: 0.12, rollingStiffnessRatio: 2.5, rollingDampingRatio: 0.45, cohesion: 1.5 },
            aWall: { restitution: 0.3, slidingFriction: 0.1, rollingFriction: 0.01, rollingStiffnessRatio: 1.8, rollingDampingRatio: 0.35, cohesion: 0.0 },
          },
        },
      };

      const layeredSp: SpawnPoint3D = {
        id: 'sp-layered',
        name: 'Nozzle 1',
        x: 0,
        y: 3.5,
        z: 0,
        radius: 0.7,
        quantity: 120,
        emitted: 0,
        rate: 150,
        useGlobalRate: false,
        enabled: true,
        spawnOrder: 'layered',
        initialVelocity: [1.5, -2.0, 0.25],
        spreadAngle: 8,
      };

      const jsonText = serializeProject({
        params: customParams,
        colorMode: 'type',
        spawnPoints: [layeredSp],
        zones: [],
        customMesh: null,
      });

      const parsed = parseProjectJson(jsonText);
      expect(parsed.data.params.particleTypes[0].psdMode).toBe('normal');
      expect(parsed.data.params.particleTypes[0].colorHex).toBe(0x00ffff);
      expect(parsed.data.params.particleTypes[2].enabled).toBe(true);
      expect(parsed.data.params.interactionMatrix.syncAll).toBe(false);
      expect(parsed.data.params.interactionMatrix.pairs.aa.cohesion).toBeCloseTo(1.5, 6);
      expect(parsed.data.params.interactionMatrix.pairs.aWall.slidingFriction).toBeCloseTo(0.1, 6);
      expect(parsed.data.spawnPoints[0].spawnOrder).toBe('layered');
      expect(parsed.data.spawnPoints[0].initialVelocity).toEqual([1.5, -2.0, 0.25]);
      expect(parsed.data.spawnPoints[0].spreadAngle).toBe(8);
    });

    it('migrates legacy .demsim.json without particleTypes or interactionMatrix cleanly', () => {
      const legacyJson = JSON.stringify({
        format: 'dem-particle-sim-project',
        version: 1,
        params: {
          presetId: 'hopper',
          restitution: 0.65,
          friction: 0.72,
          typeBRatio: 0.4,
        },
        spawnPoints: [
          {
            id: 'sp-old',
            name: 'Legacy Spout',
            x: 0,
            y: 3.2,
            z: 0,
            radius: 0.6,
            quantity: 50,
            emitted: 12,
            rate: 100,
            enabled: true,
          },
        ],
        zones: [],
        customMesh: null,
      });

      const { data } = parseProjectJson(legacyJson);
      expect(data.params.particleTypes).toHaveLength(3);
      expect(data.params.particleTypes[0].ratio).toBe(60);
      expect(data.params.particleTypes[1].ratio).toBe(40);
      expect(data.params.particleTypes[2].enabled).toBe(false);
      expect(data.params.interactionMatrix.syncAll).toBe(true);
      expect(data.params.interactionMatrix.pairs.aa.restitution).toBeCloseTo(0.65, 6);
      expect(data.params.interactionMatrix.pairs.aWall.slidingFriction).toBeCloseTo(0.72, 6);
      expect(data.spawnPoints[0].emitted).toBe(0);
      expect(data.spawnPoints[0].spawnOrder).toBeUndefined();
    });

    it('serializes and clamps zone selfSealThreshold in .demsim.json round-trip', () => {
      const json = serializeProject({
        params: { ...DEFAULT_SIM_PARAMS },
        colorMode: 'zone',
        spawnPoints: [],
        zones: [
          {
            id: 'z-seal',
            label: 'Seal Throat',
            x: 0,
            y: 0,
            z: 0,
            halfX: 1,
            halfY: 1,
            halfZ: 1,
            colorHex: 0x38bdf8,
            enabled: true,
            insideCount: 42,
            enteredCount: 50,
            exitedCount: 8,
            entryRate: 3,
            exitRate: 1,
            selfSealThreshold: 0.42,
          },
        ],
        customMesh: null,
        camera: {
          position: { x: 0, y: 5, z: 10 },
          target: { x: 0, y: 0, z: 0 },
        },
      });

      const { data } = parseProjectJson(json);
      expect(data.zones).toHaveLength(1);
      expect(data.zones[0].selfSealThreshold).toBeCloseTo(0.42, 6);
    });

    it('migrates legacy dimensionless density (< 50) to SI kg/m^3 on load', () => {
      const legacyDensityJson = JSON.stringify({
        format: 'dem-particle-sim-project',
        version: 1,
        params: {
          presetId: 'hopper',
          particleTypes: [
            { type: 0, label: 'Type A', enabled: true, ratio: 100, baseRadius: 0.004, density: 1.15 },
            { type: 1, label: 'Type B', enabled: false, ratio: 0, baseRadius: 0.004, density: 2.5 },
            { type: 2, label: 'Type C', enabled: false, ratio: 0, baseRadius: 0.002, density: 1150 },
          ],
        },
        spawnPoints: [],
        zones: [],
      });
      const { data } = parseProjectJson(legacyDensityJson);
      expect(data.params.particleTypes[0].density).toBeCloseTo(1150, 4);
      expect(data.params.particleTypes[1].density).toBeCloseTo(2500, 4);
      expect(data.params.particleTypes[2].density).toBeCloseTo(1150, 4);
    });

    it('round-trips per-spawner particleType while omitting unspecified defaults', () => {
      const json = serializeProject({
        params: DEFAULT_SIM_PARAMS,
        colorMode: 'type',
        spawnPoints: [
          { id: 'sp-a', name: 'Inlet A', x: -0.1, y: 0.2, z: 0, radius: 0.02, quantity: 0, emitted: 0, rate: 100, enabled: true, particleType: 0 },
          { id: 'sp-b', name: 'Inlet B', x: 0.1, y: 0.2, z: 0, radius: 0.02, quantity: 0, emitted: 0, rate: 100, enabled: true, particleType: 1 },
          { id: 'sp-mix', name: 'Inlet Mix', x: 0, y: 0.2, z: 0, radius: 0.02, quantity: 0, emitted: 0, rate: 100, enabled: true, particleType: -1 },
        ],
        zones: [],
        customMesh: null,
      });
      const { data } = parseProjectJson(json);
      expect(data.spawnPoints[0].particleType).toBe(0);
      expect(data.spawnPoints[1].particleType).toBe(1);
      expect(data.spawnPoints[2].particleType).toBeUndefined();
    });

    it('preserves mm-scale (< 0.05 m) spawn point radius, zone dimensions, and effectiveVolumeM3 on round-trip', () => {
      const json = serializeProject({
        params: DEFAULT_SIM_PARAMS,
        colorMode: 'type',
        spawnPoints: [
          {
            id: 'sp-mm',
            name: 'Small Inlet',
            x: 0.01,
            y: 0.02,
            z: -0.015,
            radius: 0.005,
            quantity: 0,
            emitted: 0,
            rate: 100,
            enabled: true,
          },
        ],
        zones: [
          {
            id: 'z-box-mm',
            label: 'Small Box Zone',
            role: 'mechanism',
            shape: 'box',
            x: 0,
            y: 0,
            z: 0,
            halfX: 0.012,
            halfY: 0.008,
            halfZ: 0.015,
            colorHex: ZONE_PALETTE_HEX[0],
            enabled: true,
            insideCount: 0,
            enteredCount: 0,
            exitedCount: 0,
            entryRate: 0,
            exitRate: 0,
            effectiveVolumeM3: 4.5e-6,
          },
          {
            id: 'z-cyl-mm',
            label: 'Small Cyl Zone',
            role: 'right-chamber',
            shape: 'cylinder',
            axis: 'z',
            radius: 0.018,
            halfLength: 0.01,
            x: 0,
            y: 0,
            z: 0.025,
            halfX: 0.018,
            halfY: 0.018,
            halfZ: 0.01,
            colorHex: ZONE_PALETTE_HEX[1],
            enabled: true,
            insideCount: 0,
            enteredCount: 0,
            exitedCount: 0,
            entryRate: 0,
            exitRate: 0,
          },
        ],
        customMesh: null,
      });

      const { data } = parseProjectJson(json);
      expect(data.spawnPoints[0].radius).toBeCloseTo(0.005, 8);
      expect(data.zones[0].halfX).toBeCloseTo(0.012, 8);
      expect(data.zones[0].halfY).toBeCloseTo(0.008, 8);
      expect(data.zones[0].halfZ).toBeCloseTo(0.015, 8);
      expect(data.zones[0].effectiveVolumeM3).toBeCloseTo(4.5e-6, 12);
      expect(data.zones[1].radius).toBeCloseTo(0.018, 8);
      expect(data.zones[1].halfLength).toBeCloseTo(0.01, 8);
      expect(data.zones[1].halfX).toBeCloseTo(0.018, 8);
      expect(data.zones[1].halfZ).toBeCloseTo(0.01, 8);
    });

    it('round-trips spawn-then-rotate experimentMode and zero maxSettlingTimeSec', () => {
      const params: SimParams = {
        ...DEFAULT_SIM_PARAMS,
        cpp: {
          ...DEFAULT_SIM_PARAMS.cpp!,
          experimentMode: 'spawn-then-rotate',
          settling: {
            enabled: true,
            waitForSpawners: true,
            maxSettlingTimeSec: 0,
            velocityThresholdMS: 0.015,
            rampUpTimeSec: 0.05,
          },
        },
      };
      const json = serializeProject({
        params,
        colorMode: 'type',
        spawnPoints: [],
        zones: [],
        customMesh: null,
      });
      const { data } = parseProjectJson(json);
      expect(data.params.cpp?.experimentMode).toBe('spawn-then-rotate');
      expect(data.params.cpp?.settling?.waitForSpawners).toBe(true);
      expect(data.params.cpp?.settling?.maxSettlingTimeSec).toBe(0);
    });

    it('round-trips dual-chamber batchRightCount, batchLeftCount, and particle types', () => {
      const params: SimParams = {
        ...DEFAULT_SIM_PARAMS,
        cpp: {
          ...DEFAULT_SIM_PARAMS.cpp!,
          experimentMode: 'batch-settle',
          batchFillCount: 1500,
          batchRightCount: 900,
          batchLeftCount: 600,
          batchRightParticleType: 0,
          batchLeftParticleType: 1,
        },
      };
      const json = serializeProject({
        params,
        colorMode: 'type',
        spawnPoints: [],
        zones: [],
        customMesh: null,
      });
      const { data } = parseProjectJson(json);
      expect(data.params.cpp?.batchRightCount).toBe(900);
      expect(data.params.cpp?.batchLeftCount).toBe(600);
      expect(data.params.cpp?.batchRightParticleType).toBe(0);
      expect(data.params.cpp?.batchLeftParticleType).toBe(1);
    });
  });
  describe('Wall Materials, materialId, Initial Angle & Type C Rolling Ratios', () => {
    it('round-trips wallMaterials, per-pair alpha_r/eta_r, initialRotationAngleDeg and partMaterials', () => {
      const params: SimParams = {
        ...DEFAULT_SIM_PARAMS,
        presetId: 'custom-3mf',
        meshMotionMode: 'rotate-z',
        initialRotationAngleDeg: 90,
        interactionMatrix: {
          syncAll: false,
          pairs: {
            ...DEFAULT_SIM_PARAMS.interactionMatrix.pairs,
            aa: {
              restitution: 0.6,
              slidingFriction: 0.25,
              rollingFriction: 0.02,
              rollingStiffnessRatio: 2.5,
              rollingDampingRatio: 0.45,
              cohesion: 0,
            },
          },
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
              pairs: {
                bWall: {
                  restitution: 0.5,
                  slidingFriction: 0.5,
                  rollingFriction: 0.04,
                  rollingStiffnessRatio: 1.2,
                  rollingDampingRatio: 0.25,
                  cohesion: 0,
                },
              },
            },
          ],
        },
      };
      const json = serializeProject({
        params,
        colorMode: 'type',
        spawnPoints: [],
        zones: [],
        customMesh: {
          name: 'drum.3mf',
          rawBuffer: new Uint8Array([1, 2, 3, 4]).buffer,
          zUpToYUp: true,
          scale: 1,
          addFloor: false,
          spawnerLocation: 'center',
          partRoles: { 'part-1': 'stationary', 'part-2': 'rotating' },
          partMaterials: { 'part-1': 0, 'part-2': 1, 'extra-1': 1 },
          extraParts: [
            {
              id: 'extra-1',
              name: 'blade.stl',
              rawBuffer: new Uint8Array([5, 6, 7]).buffer,
              role: 'rotating',
              materialId: 1,
            },
          ],
        },
      });
      const raw = JSON.parse(json) as {
        params: {
          initialRotationAngleDeg: number;
          interactionMatrix: { wallMaterials: unknown[] };
        };
        customMesh: {
          partMaterials: Record<string, number>;
          extraParts: Array<{ materialId?: number }>;
        };
      };
      expect(raw.params.initialRotationAngleDeg).toBe(90);
      expect(raw.params.interactionMatrix.wallMaterials).toHaveLength(2);
      expect(raw.customMesh.partMaterials).toEqual({
        'part-1': 0,
        'part-2': 1,
        'extra-1': 1,
      });
      expect(raw.customMesh.extraParts[0].materialId).toBe(1);

      const { data, extraMeshParts } = parseProjectJson(json);
      expect(data.params.initialRotationAngleDeg).toBe(90);
      expect(data.params.interactionMatrix.pairs.aa.rollingStiffnessRatio).toBeCloseTo(2.5, 6);
      expect(data.params.interactionMatrix.pairs.aa.rollingDampingRatio).toBeCloseTo(0.45, 6);
      const wallMaterials = data.params.interactionMatrix.wallMaterials!;
      expect(wallMaterials).toHaveLength(2);
      expect(wallMaterials[0].label).toBe('AcrylicOuter');
      expect(wallMaterials[0].youngsModulusPa).toBeCloseTo(3.0e9, 0);
      expect(wallMaterials[1].slidingFriction).toBeCloseTo(0.42, 6);
      expect(wallMaterials[1].rollingStiffnessRatio).toBeCloseTo(1.5, 6);
      expect(wallMaterials[1].pairs?.bWall?.slidingFriction).toBeCloseTo(0.5, 6);
      expect(data.customMesh?.partMaterials).toEqual({
        'part-1': 0,
        'part-2': 1,
        'extra-1': 1,
      });
      expect(extraMeshParts[0].materialId).toBe(1);
    });

    it('loads legacy projects without the new keys with loader defaults', () => {
      const legacyJson = JSON.stringify({
        format: 'dem-particle-sim-project',
        version: 1,
        params: {
          presetId: 'hopper',
          restitution: 0.65,
          friction: 0.72,
          interactionMatrix: {
            syncAll: true,
            pairs: {
              aa: { restitution: 0.6, slidingFriction: 0.8, rollingFriction: 0.12, cohesion: 0 },
            },
          },
        },
        spawnPoints: [],
        zones: [],
        customMesh: null,
      });
      const { data } = parseProjectJson(legacyJson);
      expect(data.params.initialRotationAngleDeg).toBeUndefined();
      expect(data.params.interactionMatrix.wallMaterials).toBeUndefined();
      expect(data.params.interactionMatrix.pairs.aa.rollingStiffnessRatio).toBeCloseTo(1.0, 6);
      expect(data.params.interactionMatrix.pairs.aa.rollingDampingRatio).toBeCloseTo(0.3, 6);
    });

    it('lifts cpp.wallMaterials / cpp.initialRotationAngleDeg and global rolling ratios', () => {
      const json = JSON.stringify({
        format: 'dem-particle-sim-project',
        version: 1,
        params: {
          presetId: 'hopper',
          rollingStiffnessRatio: 1.6,
          rollingDampingRatio: 0.42,
          cpp: {
            initialRotationAngleDeg: -45,
            wallMaterials: [
              { label: 'Steel', slidingFriction: 0.3, restitution: 0.6, rollingFriction: 0.02 },
            ],
          },
        },
        spawnPoints: [],
        zones: [],
        customMesh: null,
      });
      const { data } = parseProjectJson(json);
      expect(data.params.initialRotationAngleDeg).toBe(-45);
      expect(data.params.cpp?.initialRotationAngleDeg).toBe(-45);
      expect(data.params.interactionMatrix.pairs.aa.rollingStiffnessRatio).toBeCloseTo(1.6, 6);
      expect(data.params.interactionMatrix.pairs.aWall.rollingDampingRatio).toBeCloseTo(0.42, 6);
      expect(data.params.interactionMatrix.wallMaterials?.[0].label).toBe('Steel');
      expect(data.params.interactionMatrix.wallMaterials?.[0].slidingFriction).toBeCloseTo(0.3, 6);
    });
  });
});
