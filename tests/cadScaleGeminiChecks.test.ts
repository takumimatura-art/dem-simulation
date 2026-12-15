// @ts-expect-error node types not installed; vitest runs in node
import { readFileSync, existsSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { parseMeshBuffer } from '../src/renderer/threeMFLoader';
import {
  defaultZoneGeometryForBounds,
  fitParticleRadiiToMeshSpan,
} from '../src/physics/presets';
import { DEFAULT_SIM_PARAMS, createDefaultParticleTypes } from '../src/types/sim';
import { arrayBufferToBase64, parseProjectJson, serializeProject } from '../src/ui/projectSerializer';

function boxStl(sx = 180, sy = 120, sz = 120): ArrayBuffer {
  const v: [number, number, number][] = [
    [0, 0, 0], [sx, 0, 0], [sx, sy, 0], [0, sy, 0],
    [0, 0, sz], [sx, 0, sz], [sx, sy, sz], [0, sy, sz],
  ];
  const idx = [
    [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 4, 7], [0, 7, 3],
    [1, 2, 6], [1, 6, 5], [0, 1, 5], [0, 5, 4], [3, 7, 6], [3, 6, 2],
  ];
  const buf = new ArrayBuffer(84 + idx.length * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, idx.length, true);
  idx.forEach((tri, i) => {
    const base = 84 + i * 50;
    tri.forEach((vi, j) => {
      dv.setFloat32(base + 12 + j * 12, v[vi][0], true);
      dv.setFloat32(base + 16 + j * 12, v[vi][1], true);
      dv.setFloat32(base + 20 + j * 12, v[vi][2], true);
    });
  });
  return buf;
}

describe('Gemini CAD-scale checks', () => {
  it('mmPerUnit wins over contradictory unitConversion (TS side)', () => {
    const res = parseMeshBuffer(boxStl(), {
      name: 'box.stl', zUpToYUp: false, scaleMode: 'real-mm',
      unitConversion: '100mm-per-unit', mmPerUnit: 1000, preserveOrigin: true,
    });
    expect(res.bounds.maxX - res.bounds.minX).toBeCloseTo(0.18, 6);
    expect(res.resolvedUnitConversion).toBe('1000mm-per-m');
    // Non-preset mmPerUnit also wins: 180mm / 500 = 0.36
    const res2 = parseMeshBuffer(boxStl(), {
      name: 'box.stl', zUpToYUp: false, scaleMode: 'real-mm',
      unitConversion: '1000mm-per-m', mmPerUnit: 500, preserveOrigin: true,
    });
    expect(res2.bounds.maxX - res2.bounds.minX).toBeCloseTo(0.36, 6);
    expect(res2.mmPerUnit).toBeCloseTo(500, 4);
  });

  it('0.18m model: zone geometry and particle radii are model-proportional', () => {
    const bounds = { minX: 0, maxX: 0.18, minY: 0, maxY: 0.12, minZ: 0, maxZ: 0.12 };
    const g = defaultZoneGeometryForBounds(bounds, 0);
    expect(g.halfX).toBeCloseTo(0.18 * 0.21, 6);
    expect(g.x).toBeCloseTo(0.09, 6);
    expect(g.y).toBeCloseTo(0.06, 6);
    const fitted = fitParticleRadiiToMeshSpan(createDefaultParticleTypes(), 0.18);
    expect(fitted).not.toBeNull();
    expect(fitted![0].baseRadius).toBeCloseTo(0.003, 6); // phi6mm
    // Already-fitting radii are untouched
    const ok = createDefaultParticleTypes();
    ok[0].baseRadius = 0.003;
    expect(fitParticleRadiiToMeshSpan(ok, 0.18)).toBeNull();
  });

  it('legacy file round-trip keeps legacy flag and old scale explicitly', () => {
    const legacyJson = JSON.stringify({
      format: 'dem-particle-sim-project', version: 1,
      params: { presetId: 'custom-3mf' },
      customMesh: {
        name: 'old.stl',
        dataBase64: arrayBufferToBase64(boxStl()),
      },
    });
    const first = parseProjectJson(legacyJson);
    expect(first.data.customMesh!.legacyUnitFallback).toBe(true);
    const saved = serializeProject({
      params: { ...DEFAULT_SIM_PARAMS, presetId: 'custom-3mf' },
      colorMode: 'velocity', spawnPoints: [], zones: [],
      customMesh: {
        name: 'old.stl', rawBuffer: first.customMeshBuffer!,
        zUpToYUp: false, scale: 1, addFloor: false, spawnerLocation: 'above',
        scaleMode: first.data.customMesh!.scaleMode,
        unitConversion: first.data.customMesh!.unitConversion,
        mmPerUnit: 100, legacyUnitFallback: true,
      },
    });
    const savedObj = JSON.parse(saved);
    expect(savedObj.customMesh.scaleMode).toBe('auto');
    expect(savedObj.customMesh.legacyUnitFallback).toBe(true);
    expect(savedObj.customMesh.unitSchemaVersion).toBe(2);
    const second = parseProjectJson(saved);
    expect(second.data.customMesh!.legacyUnitFallback).toBe(true);
    expect(second.data.customMesh!.scaleMode).toBe('auto');
    const parsed = parseMeshBuffer(second.customMeshBuffer!, {
      name: 'old.stl', zUpToYUp: false,
      scaleMode: second.data.customMesh!.scaleMode,
      unitConversion: second.data.customMesh!.unitConversion,
      mmPerUnit: second.data.customMesh!.mmPerUnit,
      legacyUnitFallback: second.data.customMesh!.legacyUnitFallback,
    });
    expect(parsed.bounds.maxX - parsed.bounds.minX).toBeCloseTo(7.2, 5);
  });

  it('pre2_optimized.demsim.json restores at 4.8x4.8x7.2 and round-trips', () => {
    const path = 'pre2_optimized.demsim.json';
    if (!existsSync(path)) return; // fixture not in every checkout
    const text = readFileSync(path, 'utf-8');
    const first = parseProjectJson(text);
    expect(first.data.customMesh!.legacyUnitFallback).toBe(true);
    const opts = {
      name: first.data.customMesh!.name,
      zUpToYUp: first.data.customMesh!.zUpToYUp,
      scaleMode: first.data.customMesh!.scaleMode,
      unitConversion: first.data.customMesh!.unitConversion,
      mmPerUnit: first.data.customMesh!.mmPerUnit,
      legacyUnitFallback: first.data.customMesh!.legacyUnitFallback,
    } as const;
    const p1 = parseMeshBuffer(first.customMeshBuffer!, opts);
    const span1 = [
      p1.bounds.maxX - p1.bounds.minX,
      p1.bounds.maxY - p1.bounds.minY,
      p1.bounds.maxZ - p1.bounds.minZ,
    ].sort((a, b) => a - b);
    expect(span1[0]).toBeCloseTo(4.8, 3);
    expect(span1[1]).toBeCloseTo(4.8, 3);
    expect(span1[2]).toBeCloseTo(7.2, 3);
    const saved = serializeProject({
      params: first.data.params, colorMode: 'velocity',
      spawnPoints: first.data.spawnPoints, zones: first.data.zones,
      customMesh: {
        name: first.data.customMesh!.name, rawBuffer: first.customMeshBuffer!,
        zUpToYUp: first.data.customMesh!.zUpToYUp, scale: first.data.customMesh!.scale,
        addFloor: first.data.customMesh!.addFloor,
        spawnerLocation: first.data.customMesh!.spawnerLocation,
        scaleMode: first.data.customMesh!.scaleMode,
        unitConversion: p1.resolvedUnitConversion,
        mmPerUnit: p1.mmPerSimUnit, legacyUnitFallback: true,
      },
    });
    const second = parseProjectJson(saved);
    expect(second.data.customMesh!.legacyUnitFallback).toBe(true);
    const p2 = parseMeshBuffer(second.customMeshBuffer!, {
      ...opts,
      scaleMode: second.data.customMesh!.scaleMode,
      unitConversion: second.data.customMesh!.unitConversion,
      mmPerUnit: second.data.customMesh!.mmPerUnit,
      legacyUnitFallback: second.data.customMesh!.legacyUnitFallback,
    });
    const span2 = [
      p2.bounds.maxX - p2.bounds.minX,
      p2.bounds.maxY - p2.bounds.minY,
      p2.bounds.maxZ - p2.bounds.minZ,
    ].sort((a, b) => a - b);
    expect(span2).toEqual(span1.map((v) => expect.closeTo(v, 5)));
  });
});
