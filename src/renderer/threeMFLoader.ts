import * as THREE from 'three';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import type {
  CustomMeshPartInfo,
  CustomMeshPartRole,
  DomainBounds3D,
  ExtraCustomMeshPart,
  MeshScaleMode,
  MeshUnitConversion,
} from '../types/sim';

export interface ParsedMeshPart extends CustomMeshPartInfo {
  triangles: Float32Array;
}

export interface Parsed3MFResult {
  triangles: Float32Array;
  triangleCount: number;
  bounds: DomainBounds3D;
  rawBounds: DomainBounds3D;
  appliedScaleFactor: number;
  resolvedUnitConversion: MeshUnitConversion;
  scaleMode: MeshScaleMode;
  /** Alias of mmPerSimUnit: physical mm per 1.0 internal unit (1000 = SI) */
  mmPerUnit: number;
  /** Physical millimeters represented by 1.0 internal simulation unit */
  mmPerSimUnit: number;
  /** Physical meters represented by 1.0 internal simulation unit (mmPerSimUnit / 1000) */
  metersPerSimUnit: number;
  /** Physical reference maximum span of the CAD model in [mm] (before userScale) */
  referenceMaxMm: number;
  parts: ParsedMeshPart[];
  name: string;
}

export interface Parse3MFOptions {
  name?: string;
  zUpToYUp?: boolean;
  scale?: number;
  targetMaxSpan?: number; // default 7.2
  scaleMode?: MeshScaleMode; // default 'real-mm' (SI); explicit targetMaxSpan implies legacy 'auto'
  unitConversion?: MeshUnitConversion;
  /** Physical mm per 1.0 internal unit; used to derive unitConversion when omitted */
  mmPerUnit?: number;
  /** Restore pre-schema files with legacy defaults (auto / 100mm-per-unit / raw-1to1) */
  legacyUnitFallback?: boolean;
  preserveOrigin?: boolean;
  referenceMaxMm?: number;
  partRoles?: Record<string, CustomMeshPartRole>;
  /** Per-part wall material index keyed by part ID (or part name) */
  partMaterials?: Record<string, number>;
  /** Default wall material index for primary parts */
  materialId?: number;
  extraParts?: readonly ExtraCustomMeshPart[];
}

interface NormalizedOptions {
  name: string;
  zUpToYUp: boolean;
  userScale: number;
  targetMaxSpan: number;
  scaleMode: MeshScaleMode;
  unitConversion?: MeshUnitConversion;
  /** Explicit positive mmPerUnit wins over unitConversion (preset/display) */
  mmPerUnit?: number;
  legacyUnitFallback: boolean;
  preserveOrigin: boolean;
  referenceMaxMm?: number;
  partRoles: Record<string, CustomMeshPartRole>;
  partMaterials: Record<string, number>;
  materialId: number;
  extraParts: readonly ExtraCustomMeshPart[];
}

interface RawBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

interface RawPartChunk {
  id: string;
  name: string;
  buffer: GrowableFloatBuffer;
  bounds: RawBounds;
  defaultRole: CustomMeshPartRole;
  defaultMaterialId?: number;
}

const DEFAULT_TARGET_MAX_SPAN = 7.2;
const MIN_CROSS_LEN_SQ = 1e-12;
const MAX_AUTO_SPLIT_COMPONENTS = 12;

class GrowableFloatBuffer {
  public data: Float32Array;
  public length = 0;

  constructor(initialCapacity = 1024 * 9) {
    this.data = new Float32Array(initialCapacity);
  }

  public pushTriangle(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number
  ): void {
    const needed = this.length + 9;
    if (needed > this.data.length) {
      let nextCap = this.data.length * 2;
      while (nextCap < needed) {
        nextCap *= 2;
      }
      const next = new Float32Array(nextCap);
      next.set(this.data.subarray(0, this.length));
      this.data = next;
    }

    let p = this.length;
    this.data[p++] = ax;
    this.data[p++] = ay;
    this.data[p++] = az;
    this.data[p++] = bx;
    this.data[p++] = by;
    this.data[p++] = bz;
    this.data[p++] = cx;
    this.data[p++] = cy;
    this.data[p++] = cz;
    this.length = p;
  }
}

function createEmptyRawBounds(): RawBounds {
  return {
    minX: Infinity,
    maxX: -Infinity,
    minY: Infinity,
    maxY: -Infinity,
    minZ: Infinity,
    maxZ: -Infinity,
  };
}

function expandRawBounds(target: RawBounds, src: RawBounds): void {
  if (src.minX < target.minX) target.minX = src.minX;
  if (src.maxX > target.maxX) target.maxX = src.maxX;
  if (src.minY < target.minY) target.minY = src.minY;
  if (src.maxY > target.maxY) target.maxY = src.maxY;
  if (src.minZ < target.minZ) target.minZ = src.minZ;
  if (src.maxZ > target.maxZ) target.maxZ = src.maxZ;
}

function inferDefaultRoleFromName(partName: string, fallback: CustomMeshPartRole = 'rotating'): CustomMeshPartRole {
  const lower = partName.toLowerCase();
  if (
    lower.includes('static') ||
    lower.includes('stationary') ||
    lower.includes('stator') ||
    lower.includes('fixed') ||
    lower.includes('casing') ||
    lower.includes('hood') ||
    lower.includes('frame') ||
    lower.includes('baffle') ||
    lower.includes('静止') ||
    lower.includes('固定')
  ) {
    return 'stationary';
  }
  return fallback;
}

function validateParseOptions(
  buffer: ArrayBuffer,
  options: Parse3MFOptions | undefined,
  defaultName: string,
  formatLabel: string
): NormalizedOptions {
  const name = options?.name?.trim() || defaultName;
  const zUpToYUp = options?.zUpToYUp ?? true;
  const userScale = options?.scale ?? 1.0;
  const targetMaxSpan = options?.targetMaxSpan ?? DEFAULT_TARGET_MAX_SPAN;
  const legacyUnitFallback = Boolean(options?.legacyUnitFallback);
  // New CAD loads default to SI real size (real-mm + 1000mm=1m). An explicit
  // targetMaxSpan without a scaleMode keeps the legacy auto-fit API semantics,
  // and legacyUnitFallback restores pre-schema saved files at their old scale.
  const scaleMode: MeshScaleMode =
    options?.scaleMode === 'real-mm' || options?.scaleMode === 'auto'
      ? options.scaleMode
      : legacyUnitFallback || options?.targetMaxSpan !== undefined
        ? 'auto'
        : 'real-mm';
  const mmPerUnit =
    options?.mmPerUnit !== undefined &&
    Number.isFinite(options.mmPerUnit) &&
    options.mmPerUnit > 0
      ? Number(options.mmPerUnit)
      : undefined;
  // Precedence (shared with project_loader.py): an explicit positive
  // mmPerUnit is authoritative; unitConversion is a preset/display label
  // and only fills in when mmPerUnit is absent.
  const unitConversion =
    mmPerUnit === 100
      ? '100mm-per-unit'
      : mmPerUnit === 1
        ? 'raw-1to1'
        : mmPerUnit === 1000
          ? '1000mm-per-m'
          : (options?.unitConversion ??
            (scaleMode === 'real-mm' && !legacyUnitFallback
              ? '1000mm-per-m'
              : undefined));
  const preserveOrigin =
    options?.preserveOrigin !== undefined
      ? Boolean(options.preserveOrigin)
      : scaleMode === 'real-mm';
  const referenceMaxMm =
    options?.referenceMaxMm !== undefined &&
    Number.isFinite(options.referenceMaxMm) &&
    options.referenceMaxMm > 0
      ? Number(options.referenceMaxMm)
      : undefined;
  const partRoles = options?.partRoles ?? {};
  const partMaterials = options?.partMaterials ?? {};
  const materialId =
    options?.materialId !== undefined && Number.isFinite(options.materialId)
      ? Math.max(0, Math.round(options.materialId))
      : 0;
  const extraParts = options?.extraParts ?? [];

  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength === 0) {
    throw new Error(`Invalid or empty ${formatLabel} buffer for "${name}".`);
  }
  if (!Number.isFinite(userScale) || userScale <= 0) {
    throw new Error(`Invalid mesh scale (${userScale}) for "${name}".`);
  }
  if (!Number.isFinite(targetMaxSpan) || targetMaxSpan <= 0) {
    throw new Error(`Invalid targetMaxSpan (${targetMaxSpan}) for "${name}".`);
  }

  return {
    name,
    zUpToYUp,
    userScale,
    targetMaxSpan,
    scaleMode,
    unitConversion,
    mmPerUnit,
    legacyUnitFallback,
    preserveOrigin,
    referenceMaxMm,
    partRoles,
    partMaterials,
    materialId,
    extraParts,
  };
}

function disposeParsedGroup(group: THREE.Object3D): void {
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      for (let i = 0; i < mat.length; i++) {
        mat[i].dispose();
      }
    } else if (mat) {
      mat.dispose();
    }
  });
}

function appendGeometryTriangles(
  geom: THREE.BufferGeometry,
  matrixWorld: THREE.Matrix4 | null,
  zUpToYUp: boolean,
  rawBuffer: GrowableFloatBuffer,
  rawBounds: RawBounds,
  vA: THREE.Vector3,
  vB: THREE.Vector3,
  vC: THREE.Vector3
): void {
  const posAttr = geom.getAttribute('position');
  if (!posAttr || posAttr.count < 3) {
    return;
  }

  const index = geom.getIndex();
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(posAttr.count / 3);
  const flipWinding = matrixWorld !== null && matrixWorld.determinant() < 0;

  for (let t = 0; t < triCount; t++) {
    const base = t * 3;
    const i0 = index ? index.getX(base) : base;
    const i1 = index ? index.getX(base + 1) : base + 1;
    const i2 = index ? index.getX(base + 2) : base + 2;

    vA.fromBufferAttribute(posAttr, i0);
    vB.fromBufferAttribute(posAttr, i1);
    vC.fromBufferAttribute(posAttr, i2);

    if (matrixWorld !== null) {
      vA.applyMatrix4(matrixWorld);
      vB.applyMatrix4(matrixWorld);
      vC.applyMatrix4(matrixWorld);
    }

    if (flipWinding) {
      const tx = vB.x;
      const ty = vB.y;
      const tz = vB.z;
      vB.copy(vC);
      vC.set(tx, ty, tz);
    }

    if (zUpToYUp) {
      // Rotate -90 deg around X: (x, y, z) -> (x, z, -y)
      const ay = vA.y;
      vA.y = vA.z;
      vA.z = -ay;

      const by = vB.y;
      vB.y = vB.z;
      vB.z = -by;

      const cy = vC.y;
      vC.y = vC.z;
      vC.z = -cy;
    }

    if (
      !Number.isFinite(vA.x) || !Number.isFinite(vA.y) || !Number.isFinite(vA.z) ||
      !Number.isFinite(vB.x) || !Number.isFinite(vB.y) || !Number.isFinite(vB.z) ||
      !Number.isFinite(vC.x) || !Number.isFinite(vC.y) || !Number.isFinite(vC.z)
    ) {
      continue;
    }

    rawBuffer.pushTriangle(
      vA.x, vA.y, vA.z,
      vB.x, vB.y, vB.z,
      vC.x, vC.y, vC.z
    );

    rawBounds.minX = Math.min(rawBounds.minX, vA.x, vB.x, vC.x);
    rawBounds.maxX = Math.max(rawBounds.maxX, vA.x, vB.x, vC.x);
    rawBounds.minY = Math.min(rawBounds.minY, vA.y, vB.y, vC.y);
    rawBounds.maxY = Math.max(rawBounds.maxY, vA.y, vB.y, vC.y);
    rawBounds.minZ = Math.min(rawBounds.minZ, vA.z, vB.z, vC.z);
    rawBounds.maxZ = Math.max(rawBounds.maxZ, vA.z, vB.z, vC.z);
  }
}

/**
 * Splits a single raw triangle buffer into connected triangle components (disconnected solid bodies)
 * when the mesh contains 2..MAX_AUTO_SPLIT_COMPONENTS independent shells.
 */
function splitDisconnectedComponents(
  chunk: RawPartChunk
): RawPartChunk[] {
  const triCount = chunk.buffer.length / 9;
  if (triCount < 8 || triCount > 120000) {
    return [chunk];
  }

  const b = chunk.bounds;
  const maxSpan = Math.max(
    1e-6,
    b.maxX - b.minX,
    b.maxY - b.minY,
    b.maxZ - b.minZ
  );
  const invTol = 1e5 / maxSpan;

  const parent = new Int32Array(triCount);
  for (let i = 0; i < triCount; i++) {
    parent[i] = i;
  }

  const find = (x: number): number => {
    let root = x;
    while (parent[root] !== root) {
      root = parent[root];
    }
    let cur = x;
    while (cur !== root) {
      const nxt = parent[cur];
      parent[cur] = root;
      cur = nxt;
    }
    return root;
  };

  const union = (a: number, bIdx: number): void => {
    const ra = find(a);
    const rb = find(bIdx);
    if (ra !== rb) {
      if (ra < rb) parent[rb] = ra;
      else parent[ra] = rb;
    }
  };

  const vertexOwner = new Map<string, number>();
  const raw = chunk.buffer.data;
  for (let t = 0; t < triCount; t++) {
    const base = t * 9;
    for (let v = 0; v < 3; v++) {
      const vx = Math.round((raw[base + v * 3] - b.minX) * invTol);
      const vy = Math.round((raw[base + v * 3 + 1] - b.minY) * invTol);
      const vz = Math.round((raw[base + v * 3 + 2] - b.minZ) * invTol);
      const key = `${vx},${vy},${vz}`;
      const prevTri = vertexOwner.get(key);
      if (prevTri !== undefined) {
        union(t, prevTri);
      } else {
        vertexOwner.set(key, t);
      }
    }
  }

  const compTris = new Map<number, number[]>();
  for (let t = 0; t < triCount; t++) {
    const r = find(t);
    let list = compTris.get(r);
    if (!list) {
      list = [];
      compTris.set(r, list);
    }
    list.push(t);
  }

  if (compTris.size <= 1 || compTris.size > MAX_AUTO_SPLIT_COMPONENTS) {
    return [chunk];
  }

  const sortedGroups = Array.from(compTris.values()).sort(
    (a, bList) => bList.length - a.length
  );
  // Ignore split if second-largest component is just a tiny 1-2 triangle artifact
  if (sortedGroups[1].length < 4) {
    return [chunk];
  }

  const out: RawPartChunk[] = [];
  for (let idx = 0; idx < sortedGroups.length; idx++) {
    const triIndices = sortedGroups[idx];
    const subBuf = new GrowableFloatBuffer(triIndices.length * 9);
    const subBounds = createEmptyRawBounds();
    for (let k = 0; k < triIndices.length; k++) {
      const s = triIndices[k] * 9;
      const ax = raw[s];
      const ay = raw[s + 1];
      const az = raw[s + 2];
      const bx = raw[s + 3];
      const by = raw[s + 4];
      const bz = raw[s + 5];
      const cx = raw[s + 6];
      const cy = raw[s + 7];
      const cz = raw[s + 8];
      subBuf.pushTriangle(ax, ay, az, bx, by, bz, cx, cy, cz);
      subBounds.minX = Math.min(subBounds.minX, ax, bx, cx);
      subBounds.maxX = Math.max(subBounds.maxX, ax, bx, cx);
      subBounds.minY = Math.min(subBounds.minY, ay, by, cy);
      subBounds.maxY = Math.max(subBounds.maxY, ay, by, cy);
      subBounds.minZ = Math.min(subBounds.minZ, az, bz, cz);
      subBounds.maxZ = Math.max(subBounds.maxZ, az, bz, cz);
    }
    out.push({
      id: `part-${idx + 1}`,
      name: `${chunk.name} - Part #${idx + 1}`,
      buffer: subBuf,
      bounds: subBounds,
      defaultRole: chunk.defaultRole,
      defaultMaterialId: chunk.defaultMaterialId,
    });
  }

  return out;
}

function extractRawChunksFromSingleBuffer(
  buffer: ArrayBuffer,
  name: string,
  zUpToYUp: boolean,
  defaultRole: CustomMeshPartRole,
  idPrefix: string
): RawPartChunk[] {
  const lower = name.trim().toLowerCase();
  const is3mf =
    lower.endsWith('.3mf') ||
    (!lower.endsWith('.stl') &&
      buffer.byteLength >= 2 &&
      new Uint8Array(buffer, 0, 2)[0] === 0x50 &&
      new Uint8Array(buffer, 0, 2)[1] === 0x4b);

  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();

  if (is3mf) {
    const loader = new ThreeMFLoader();
    let group: THREE.Group;
    try {
      group = loader.parse(buffer);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to parse .3mf archive "${name}": ${msg}`);
    }

    const chunks: RawPartChunk[] = [];
    try {
      group.updateMatrixWorld(true);
      let meshIdx = 0;
      group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry) {
          return;
        }
        const partBuf = new GrowableFloatBuffer();
        const partBounds = createEmptyRawBounds();
        appendGeometryTriangles(
          mesh.geometry,
          mesh.matrixWorld,
          zUpToYUp,
          partBuf,
          partBounds,
          vA,
          vB,
          vC
        );
        if (partBuf.length >= 9) {
          meshIdx++;
          const meshLabel =
            mesh.name?.trim() ||
            (mesh.parent && mesh.parent !== group && mesh.parent.name?.trim()) ||
            `${name} #${meshIdx}`;
          chunks.push({
            id: `${idPrefix}-${meshIdx}`,
            name: meshLabel,
            buffer: partBuf,
            bounds: partBounds,
            defaultRole: inferDefaultRoleFromName(meshLabel, defaultRole),
          });
        }
      });
    } finally {
      disposeParsedGroup(group);
    }

    if (chunks.length === 1) {
      return splitDisconnectedComponents(chunks[0]);
    }
    return chunks;
  }

  // STL parsing
  const loader = new STLLoader();
  let geometry: THREE.BufferGeometry;
  try {
    geometry = loader.parse(buffer);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to parse .stl file "${name}": ${msg}`);
  }

  const rawBuf = new GrowableFloatBuffer();
  const rawBounds = createEmptyRawBounds();
  try {
    appendGeometryTriangles(
      geometry,
      null,
      zUpToYUp,
      rawBuf,
      rawBounds,
      vA,
      vB,
      vC
    );
  } finally {
    geometry.dispose();
  }

  if (rawBuf.length < 9) {
    return [];
  }

  const singleChunk: RawPartChunk = {
    id: `${idPrefix}-1`,
    name,
    buffer: rawBuf,
    bounds: rawBounds,
    defaultRole: inferDefaultRoleFromName(name, defaultRole),
  };
  return splitDisconnectedComponents(singleChunk);
}

function resolveUnitScaleFactor(
  scaleMode: MeshScaleMode,
  unitConversion: MeshUnitConversion | undefined,
  maxDim: number,
  targetMaxSpan: number,
  userScale: number,
  legacyUnitFallback = false,
  mmPerUnit?: number
): { uniformScale: number; resolvedUnitConversion: MeshUnitConversion } {
  if (scaleMode !== 'real-mm') {
    return {
      uniformScale: (targetMaxSpan / maxDim) * userScale,
      resolvedUnitConversion: unitConversion ?? '100mm-per-unit',
    };
  }

  // In 'real-mm' mode, preserve exact physical scale without 7.2 / maxDim normalization
  const resolved: MeshUnitConversion =
    unitConversion ??
    (legacyUnitFallback
      ? maxDim >= 25
        ? '100mm-per-unit'
        : 'raw-1to1'
      : '1000mm-per-m');

  // Explicit positive mmPerUnit wins over the unitConversion preset.
  if (mmPerUnit !== undefined && Number.isFinite(mmPerUnit) && mmPerUnit > 0) {
    return {
      uniformScale: (1.0 / mmPerUnit) * userScale,
      resolvedUnitConversion: resolved,
    };
  }
  let baseUnitFactor = 1.0;
  if (resolved === '100mm-per-unit') {
    baseUnitFactor = 0.01;
  } else if (resolved === '1000mm-per-m') {
    baseUnitFactor = 0.001;
  } else {
    baseUnitFactor = 1.0;
  }

  return {
    uniformScale: baseUnitFactor * userScale,
    resolvedUnitConversion: resolved,
  };
}

function finalizeMultiPartMeshResult(
  rawChunks: readonly RawPartChunk[],
  primaryBounds: RawBounds,
  combinedRawBounds: RawBounds,
  options: NormalizedOptions,
  formatLabel: string
): Parsed3MFResult {
  let totalRawTris = 0;
  for (let i = 0; i < rawChunks.length; i++) {
    totalRawTris += rawChunks[i].buffer.length / 9;
  }
  if (totalRawTris === 0) {
    throw new Error(`No valid triangles found in ${formatLabel} "${options.name}".`);
  }

  const refBounds =
    Number.isFinite(primaryBounds.minX) && primaryBounds.maxX > primaryBounds.minX
      ? primaryBounds
      : combinedRawBounds;

  const spanX = refBounds.maxX - refBounds.minX;
  const spanY = refBounds.maxY - refBounds.minY;
  const spanZ = refBounds.maxZ - refBounds.minZ;
  const maxDim = Math.max(spanX, spanY, spanZ);

  if (maxDim <= 1e-9 || !Number.isFinite(maxDim)) {
    throw new Error(`Mesh in ${formatLabel} "${options.name}" has zero spatial extent.`);
  }

  // When preserveOrigin is enabled, keep CAD origin (0,0,0) so rotor and stator parts remain coaxial
  const cx = options.preserveOrigin ? 0 : (refBounds.minX + refBounds.maxX) * 0.5;
  const cy = options.preserveOrigin ? 0 : (refBounds.minY + refBounds.maxY) * 0.5;
  const cz = options.preserveOrigin ? 0 : (refBounds.minZ + refBounds.maxZ) * 0.5;

  const { uniformScale, resolvedUnitConversion } = resolveUnitScaleFactor(
    options.scaleMode,
    options.unitConversion,
    maxDim,
    options.targetMaxSpan,
    options.userScale,
    options.legacyUnitFallback,
    options.mmPerUnit
  );

  const combinedFiltered = new Float32Array(totalRawTris * 9);
  let combinedValidCount = 0;
  let globalMinX = Infinity;
  let globalMaxX = -Infinity;
  let globalMinY = Infinity;
  let globalMaxY = -Infinity;
  let globalMinZ = Infinity;
  let globalMaxZ = -Infinity;

  const parsedParts: ParsedMeshPart[] = [];

  for (let cIdx = 0; cIdx < rawChunks.length; cIdx++) {
    const chunk = rawChunks[cIdx];
    const raw = chunk.buffer.data;
    const rawTriCount = chunk.buffer.length / 9;
    const partFiltered = new Float32Array(rawTriCount * 9);
    let partValid = 0;

    let pMinX = Infinity;
    let pMaxX = -Infinity;
    let pMinY = Infinity;
    let pMaxY = -Infinity;
    let pMinZ = Infinity;
    let pMaxZ = -Infinity;
    let pMaxRxSq = 0;
    let pMaxRySq = 0;
    let pMaxRzSq = 0;

    for (let t = 0; t < rawTriCount; t++) {
      const s = t * 9;
      const ax = (raw[s] - cx) * uniformScale;
      const ay = (raw[s + 1] - cy) * uniformScale;
      const az = (raw[s + 2] - cz) * uniformScale;
      const bx = (raw[s + 3] - cx) * uniformScale;
      const by = (raw[s + 4] - cy) * uniformScale;
      const bz = (raw[s + 5] - cz) * uniformScale;
      const ccx = (raw[s + 6] - cx) * uniformScale;
      const ccy = (raw[s + 7] - cy) * uniformScale;
      const ccz = (raw[s + 8] - cz) * uniformScale;

      const abx = bx - ax;
      const aby = by - ay;
      const abz = bz - az;
      const acx = ccx - ax;
      const acy = ccy - ay;
      const acz = ccz - az;

      const nx = aby * acz - abz * acy;
      const ny = abz * acx - abx * acz;
      const nz = abx * acy - aby * acx;
      const crossLenSq = nx * nx + ny * ny + nz * nz;

      if (crossLenSq < MIN_CROSS_LEN_SQ) {
        continue;
      }

      const pd = partValid * 9;
      partFiltered[pd] = ax;
      partFiltered[pd + 1] = ay;
      partFiltered[pd + 2] = az;
      partFiltered[pd + 3] = bx;
      partFiltered[pd + 4] = by;
      partFiltered[pd + 5] = bz;
      partFiltered[pd + 6] = ccx;
      partFiltered[pd + 7] = ccy;
      partFiltered[pd + 8] = ccz;
      partValid++;

      const gd = combinedValidCount * 9;
      combinedFiltered[gd] = ax;
      combinedFiltered[gd + 1] = ay;
      combinedFiltered[gd + 2] = az;
      combinedFiltered[gd + 3] = bx;
      combinedFiltered[gd + 4] = by;
      combinedFiltered[gd + 5] = bz;
      combinedFiltered[gd + 6] = ccx;
      combinedFiltered[gd + 7] = ccy;
      combinedFiltered[gd + 8] = ccz;
      combinedValidCount++;

      pMinX = Math.min(pMinX, ax, bx, ccx);
      pMaxX = Math.max(pMaxX, ax, bx, ccx);
      pMinY = Math.min(pMinY, ay, by, ccy);
      pMaxY = Math.max(pMaxY, ay, by, ccy);
      pMinZ = Math.min(pMinZ, az, bz, ccz);
      pMaxZ = Math.max(pMaxZ, az, bz, ccz);

      pMaxRxSq = Math.max(
        pMaxRxSq,
        ay * ay + az * az,
        by * by + bz * bz,
        ccy * ccy + ccz * ccz
      );
      pMaxRySq = Math.max(
        pMaxRySq,
        ax * ax + az * az,
        bx * bx + bz * bz,
        ccx * ccx + ccz * ccz
      );
      pMaxRzSq = Math.max(
        pMaxRzSq,
        ax * ax + ay * ay,
        bx * bx + by * by,
        ccx * ccx + ccy * ccy
      );
    }

    if (partValid > 0) {
      globalMinX = Math.min(globalMinX, pMinX);
      globalMaxX = Math.max(globalMaxX, pMaxX);
      globalMinY = Math.min(globalMinY, pMinY);
      globalMaxY = Math.max(globalMaxY, pMaxY);
      globalMinZ = Math.min(globalMinZ, pMinZ);
      globalMaxZ = Math.max(globalMaxZ, pMaxZ);

      const role: CustomMeshPartRole =
        options.partRoles[chunk.id] ?? chunk.defaultRole;
      const materialId = Math.max(
        0,
        Math.round(
          options.partMaterials[chunk.id] ??
            options.partMaterials[chunk.name] ??
            chunk.defaultMaterialId ??
            options.materialId
        )
      );
      parsedParts.push({
        id: chunk.id,
        name: chunk.name,
        triangles:
          partValid === rawTriCount
            ? partFiltered
            : partFiltered.slice(0, partValid * 9),
        triangleCount: partValid,
        rawBounds: { ...chunk.bounds },
        bounds: {
          minX: pMinX,
          maxX: pMaxX,
          minY: pMinY,
          maxY: pMaxY,
          minZ: pMinZ,
          maxZ: pMaxZ,
        },
        rotRadiusX: Math.sqrt(pMaxRxSq),
        rotRadiusY: Math.sqrt(pMaxRySq),
        rotRadiusZ: Math.sqrt(pMaxRzSq),
        role,
        materialId,
      });
    }
  }

  if (combinedValidCount === 0) {
    throw new Error(
      `No non-degenerate triangles found in ${formatLabel} "${options.name}".`
    );
  }

  const triangles =
    combinedValidCount === totalRawTris
      ? combinedFiltered
      : combinedFiltered.slice(0, combinedValidCount * 9);

  const rawCombinedMax = Math.max(
    1e-9,
    combinedRawBounds.maxX - combinedRawBounds.minX,
    combinedRawBounds.maxY - combinedRawBounds.minY,
    combinedRawBounds.maxZ - combinedRawBounds.minZ
  );
  const cadMmPerRawUnit =
    rawCombinedMax >= 10
      ? 1
      : resolvedUnitConversion === '1000mm-per-m'
        ? 1000
        : resolvedUnitConversion === 'raw-1to1'
          ? 1
          : 100;
  const resolvedReferenceMaxMm =
    options.referenceMaxMm !== undefined && options.referenceMaxMm > 0
      ? options.referenceMaxMm
      : Number((rawCombinedMax * cadMmPerRawUnit).toFixed(3));
  const baseUnitFactor = uniformScale / Math.max(1e-9, options.userScale);
  const baseSimMax = Math.max(1e-9, rawCombinedMax * baseUnitFactor);
  const mmPerSimUnit = resolvedReferenceMaxMm / baseSimMax;
  const metersPerSimUnit = mmPerSimUnit / 1000;

  return {
    triangles,
    triangleCount: combinedValidCount,
    bounds: {
      minX: globalMinX,
      maxX: globalMaxX,
      minY: globalMinY,
      maxY: globalMaxY,
      minZ: globalMinZ,
      maxZ: globalMaxZ,
    },
    rawBounds: {
      minX: combinedRawBounds.minX,
      maxX: combinedRawBounds.maxX,
      minY: combinedRawBounds.minY,
      maxY: combinedRawBounds.maxY,
      minZ: combinedRawBounds.minZ,
      maxZ: combinedRawBounds.maxZ,
    },
    appliedScaleFactor: uniformScale,
    resolvedUnitConversion,
    scaleMode: options.scaleMode,
    mmPerUnit: mmPerSimUnit,
    mmPerSimUnit,
    metersPerSimUnit,
    referenceMaxMm: resolvedReferenceMaxMm,
    parts: parsedParts,
    name: options.name,
  };
}

function appendExtraPartChunks(
  allChunks: RawPartChunk[],
  combinedBounds: RawBounds,
  options: NormalizedOptions
): void {
  for (let i = 0; i < options.extraParts.length; i++) {
    const ep = options.extraParts[i];
    if (!(ep.rawBuffer instanceof ArrayBuffer) || ep.rawBuffer.byteLength === 0) {
      continue;
    }
    const subChunks = extractRawChunksFromSingleBuffer(
      ep.rawBuffer,
      ep.name || `Extra Part #${i + 1}`,
      options.zUpToYUp,
      ep.role ?? 'stationary',
      ep.id || `extra-${i + 1}`
    );
    for (let j = 0; j < subChunks.length; j++) {
      const sc = subChunks[j];
      if (subChunks.length === 1 && ep.id) {
        sc.id = ep.id;
        sc.name = ep.name || sc.name;
      }
      sc.defaultRole = ep.role ?? 'stationary';
      if (ep.materialId !== undefined) {
        sc.defaultMaterialId = ep.materialId;
      }
      allChunks.push(sc);
      expandRawBounds(combinedBounds, sc.bounds);
    }
  }
}

/**
 * Parses a `.3mf` archive ArrayBuffer into a centered or real-mm scaled flat triangle buffer
 * and multi-part list ready for both DEM triangle-mesh collision and Three.js rendering.
 */
export function parse3MFBuffer(
  buffer: ArrayBuffer,
  options?: Parse3MFOptions
): Parsed3MFResult {
  const formatLabel = '.3mf archive';
  const norm = validateParseOptions(
    buffer,
    options,
    'Custom 3MF Mesh',
    formatLabel
  );

  const primaryChunks = extractRawChunksFromSingleBuffer(
    buffer,
    norm.name,
    norm.zUpToYUp,
    'rotating',
    'part'
  );
  const primaryBounds = createEmptyRawBounds();
  const combinedBounds = createEmptyRawBounds();
  for (let i = 0; i < primaryChunks.length; i++) {
    expandRawBounds(primaryBounds, primaryChunks[i].bounds);
    expandRawBounds(combinedBounds, primaryChunks[i].bounds);
  }

  const allChunks = [...primaryChunks];
  appendExtraPartChunks(allChunks, combinedBounds, norm);

  return finalizeMultiPartMeshResult(
    allChunks,
    primaryBounds,
    combinedBounds,
    norm,
    formatLabel
  );
}

/**
 * Parses a Binary or ASCII `.stl` ArrayBuffer into a centered or real-mm scaled flat triangle
 * buffer and multi-part list ready for both DEM triangle-mesh collision and Three.js rendering.
 */
export function parseSTLBuffer(
  buffer: ArrayBuffer,
  options?: Parse3MFOptions
): Parsed3MFResult {
  const formatLabel = '.stl file';
  const norm = validateParseOptions(
    buffer,
    options,
    'Custom STL Mesh',
    formatLabel
  );

  const primaryChunks = extractRawChunksFromSingleBuffer(
    buffer,
    norm.name,
    norm.zUpToYUp,
    'rotating',
    'part'
  );
  const primaryBounds = createEmptyRawBounds();
  const combinedBounds = createEmptyRawBounds();
  for (let i = 0; i < primaryChunks.length; i++) {
    expandRawBounds(primaryBounds, primaryChunks[i].bounds);
    expandRawBounds(combinedBounds, primaryChunks[i].bounds);
  }

  const allChunks = [...primaryChunks];
  appendExtraPartChunks(allChunks, combinedBounds, norm);

  return finalizeMultiPartMeshResult(
    allChunks,
    primaryBounds,
    combinedBounds,
    norm,
    formatLabel
  );
}

/**
 * Parses either a `.3mf` or `.stl` (Binary/ASCII) mesh ArrayBuffer, routing by filename extension
 * when provided or falling back to ZIP magic header (`PK`) inspection.
 */
export function parseMeshBuffer(
  buffer: ArrayBuffer,
  options?: Parse3MFOptions
): Parsed3MFResult {
  const lowerName = options?.name?.trim().toLowerCase() ?? '';
  if (lowerName.endsWith('.stl')) {
    return parseSTLBuffer(buffer, options);
  }
  if (lowerName.endsWith('.3mf')) {
    return parse3MFBuffer(buffer, options);
  }

  if (buffer instanceof ArrayBuffer && buffer.byteLength >= 2) {
    const header = new Uint8Array(buffer, 0, 2);
    if (header[0] === 0x50 && header[1] === 0x4b) {
      return parse3MFBuffer(buffer, options);
    }
  }

  return parseSTLBuffer(buffer, options);
}
