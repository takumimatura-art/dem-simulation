import {
  ClippingAxis,
  ClippingConfig,
  ColorMode,
  ColorbarConfig,
  ColormapId,
  CustomMeshConfig,
  DEFAULT_CPP_CONFIG,
  DEFAULT_ROLLING_DAMPING_RATIO,
  DEFAULT_ROLLING_STIFFNESS_RATIO,
  DEFAULT_SIM_PARAMS,
  ExtraCustomMeshPart,
  InteractionMatrixConfig,
  InteractionPairKey,
  LengthUnit,
  MAX_PARTICLE_RADIUS,
  MIN_PARTICLE_RADIUS,
  MeshMotionMode,
  PARTICLE_TYPE_A,
  PARTICLE_TYPE_B,
  PARTICLE_TYPE_C,
  PairInteraction,
  ParticleDistributionType,
  ParticleType,
  ParticleTypeConfig,
  PresetId,
  RegionZone3D,
  SavedCameraPose,
  SavedCustomMeshData,
  SavedProjectData,
  ScaleMode,
  SimParams,
  SpawnOrderMode,
  SpawnPoint3D,
  Vec3,
  WallMaterialConfig,
  ZoneRole,
  ZONE_PALETTE_HEX,
  cloneInteractionMatrix,
  cloneParticleTypes,
  createDefaultParticleTypes,
  createUniformInteractionMatrix,
} from '../types/sim';
import { createDefaultColorbarConfig } from '../renderer/colormaps';

const BASE64_CHUNK_SIZE = 0x8000;

const VALID_PRESET_IDS: ReadonlySet<PresetId> = new Set([
  'hopper',
  'two-chamber',
  'rotating-drum',
  'rotary-kiln',
  'custom-3mf',
]);

const VALID_COLOR_MODES: ReadonlySet<ColorMode> = new Set([
  'type',
  'velocity',
  'force',
  'zone',
  'residenceAge',
  'roundTrip',
]);

const VALID_MESH_MOTIONS: ReadonlySet<MeshMotionMode> = new Set([
  'none',
  'rotate-z',
  'rotate-y',
  'rotate-x',
]);

const VALID_PSD_MODES: ReadonlySet<ParticleDistributionType> = new Set([
  'fixed',
  'uniform',
  'normal',
]);

const INTERACTION_PAIR_KEYS: readonly InteractionPairKey[] = [
  'aa',
  'bb',
  'cc',
  'ab',
  'ac',
  'bc',
  'aWall',
  'bWall',
  'cWall',
];

interface NodeBufferLike {
  from(data: ArrayBuffer | string, encoding?: string): {
    toString(encoding: string): string;
    buffer: ArrayBuffer;
    byteOffset: number;
    byteLength: number;
  };
}

function getNodeBuffer(): NodeBufferLike | undefined {
  return (globalThis as unknown as { Buffer?: NodeBufferLike }).Buffer;
}

/**
 * Encodes an ArrayBuffer into Base64 using 32 KiB chunks to avoid call-stack overflow.
 */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (typeof btoa === 'function') {
    const chunks: string[] = [];
    for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_SIZE) {
      const end = Math.min(offset + BASE64_CHUNK_SIZE, bytes.length);
      let chunk = '';
      for (let i = offset; i < end; i++) {
        chunk += String.fromCharCode(bytes[i]);
      }
      chunks.push(chunk);
    }
    return btoa(chunks.join(''));
  }

  const NodeBuffer = getNodeBuffer();
  if (NodeBuffer) {
    return NodeBuffer.from(buffer).toString('base64');
  }

  throw new Error('Base64 encoding is not supported in this environment.');
}

/**
 * Decodes a Base64 string into an ArrayBuffer using chunked byte conversion.
 */
export function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const normalized = base64.replace(/\s+/g, '');
  if (normalized.length === 0) {
    return new ArrayBuffer(0);
  }

  if (typeof atob === 'function') {
    let binary: string;
    try {
      binary = atob(normalized);
    } catch {
      throw new Error('メッシュの Base64 データが破損しています (Invalid Base64 data).');
    }
    const len = binary.length;
    const out = new Uint8Array(len);
    for (let start = 0; start < len; start += BASE64_CHUNK_SIZE) {
      const end = Math.min(start + BASE64_CHUNK_SIZE, len);
      for (let i = start; i < end; i++) {
        out[i] = binary.charCodeAt(i);
      }
    }
    return out.buffer;
  }

  const NodeBuffer = getNodeBuffer();
  if (NodeBuffer) {
    const buf = NodeBuffer.from(normalized, 'base64');
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }

  throw new Error('Base64 decoding is not supported in this environment.');
}

export interface SerializeProjectInput {
  params: SimParams;
  colorMode: ColorMode;
  spawnPoints: readonly SpawnPoint3D[];
  zones: readonly RegionZone3D[];
  customMesh: CustomMeshConfig | null;
  camera?: SavedCameraPose;
  clipping?: ClippingConfig;
  colorbar?: ColorbarConfig;
}

/**
 * Serializes all simulation parameters, custom mesh binary, spawn points, zones, and camera pose to formatted JSON.
 */
export function serializeProject(input: SerializeProjectInput): string {
  const cleanSpawnPoints: SpawnPoint3D[] = input.spawnPoints.map((p) => ({
    id: p.id,
    name: p.name,
    x: p.x,
    y: p.y,
    z: p.z,
    radius: p.radius,
    quantity: p.quantity,
    emitted: 0,
    rate: p.rate,
    useGlobalRate: Boolean(p.useGlobalRate),
    enabled: p.enabled,
    ...(p.particleType !== undefined && p.particleType >= 0 ? { particleType: p.particleType } : {}),
    ...(p.spawnOrder ? { spawnOrder: p.spawnOrder } : {}),
    ...(p.initialVelocity
      ? {
          initialVelocity: [
            p.initialVelocity[0],
            p.initialVelocity[1],
            p.initialVelocity[2],
          ] as [number, number, number],
        }
      : {}),
    ...(p.spreadAngle !== undefined ? { spreadAngle: p.spreadAngle } : {}),
  }));

  const cleanZones: RegionZone3D[] = input.zones.map((z) => ({
    id: z.id,
    label: z.label,
    ...(z.role ? { role: z.role } : {}),
    ...(z.shape ? { shape: z.shape } : {}),
    ...(z.axis ? { axis: z.axis } : {}),
    ...(z.radius !== undefined ? { radius: z.radius } : {}),
    ...(z.halfLength !== undefined ? { halfLength: z.halfLength } : {}),
    x: z.x,
    y: z.y,
    z: z.z,
    halfX: z.halfX,
    halfY: z.halfY,
    halfZ: z.halfZ,
    colorHex: z.colorHex,
    enabled: z.enabled,
    insideCount: 0,
    enteredCount: 0,
    exitedCount: 0,
    entryRate: 0,
    exitRate: 0,
    ...(z.selfSealThreshold !== undefined
      ? { selfSealThreshold: z.selfSealThreshold }
      : {}),
    ...(z.effectiveVolumeM3 !== undefined &&
    Number.isFinite(z.effectiveVolumeM3) &&
    z.effectiveVolumeM3 > 0
      ? { effectiveVolumeM3: z.effectiveVolumeM3 }
      : {}),
  }));

  const savedCustomMesh: SavedCustomMeshData | null = input.customMesh
    ? {
        name: input.customMesh.name,
        zUpToYUp: input.customMesh.zUpToYUp,
        scale: input.customMesh.scale,
        addFloor: input.customMesh.addFloor,
        spawnerLocation: input.customMesh.spawnerLocation,
        dataBase64: arrayBufferToBase64(input.customMesh.rawBuffer),
        // Unit metadata is always explicit (schema v2) so a saved file can
        // never be silently reinterpreted at a different scale on reload.
        scaleMode:
          input.customMesh.scaleMode ??
          (input.customMesh.legacyUnitFallback ? 'auto' : 'real-mm'),
        // mmPerUnit (when explicit positive) is authoritative; keep the
        // unitConversion label consistent with it.
        unitConversion:
          input.customMesh.mmPerUnit === 100
            ? '100mm-per-unit'
            : input.customMesh.mmPerUnit === 1
              ? 'raw-1to1'
              : input.customMesh.mmPerUnit === 1000
                ? '1000mm-per-m'
                : (input.customMesh.unitConversion ??
                  (input.customMesh.legacyUnitFallback ||
                  (input.customMesh.scaleMode ?? 'real-mm') === 'auto'
                    ? '100mm-per-unit'
                    : '1000mm-per-m')),
        mmPerUnit:
          input.customMesh.mmPerUnit !== undefined &&
          Number.isFinite(input.customMesh.mmPerUnit) &&
          input.customMesh.mmPerUnit > 0
            ? Number(input.customMesh.mmPerUnit)
            : input.customMesh.unitConversion === '100mm-per-unit'
              ? 100
              : input.customMesh.unitConversion === 'raw-1to1'
                ? 1
                : 1000,
        unitSchemaVersion: 2,
        // Preserve legacy restoration across save/reload until the user
        // explicitly changes scale (which clears the flag in main.ts).
        ...(input.customMesh.legacyUnitFallback
          ? { legacyUnitFallback: true }
          : {}),
        ...(input.customMesh.preserveOrigin !== undefined
          ? { preserveOrigin: Boolean(input.customMesh.preserveOrigin) }
          : {}),
        ...(input.customMesh.referenceMaxMm !== undefined &&
        Number.isFinite(input.customMesh.referenceMaxMm) &&
        input.customMesh.referenceMaxMm > 0
          ? { referenceMaxMm: Number(input.customMesh.referenceMaxMm) }
          : {}),
        ...(input.customMesh.partRoles
          ? { partRoles: { ...input.customMesh.partRoles } }
          : {}),
        ...(input.customMesh.partMaterials &&
        Object.keys(input.customMesh.partMaterials).length > 0
          ? { partMaterials: { ...input.customMesh.partMaterials } }
          : {}),
        ...(input.customMesh.materialId !== undefined
          ? { materialId: Math.max(0, Math.round(input.customMesh.materialId)) }
          : {}),
        ...(input.customMesh.extraParts && input.customMesh.extraParts.length > 0
          ? {
              extraParts: input.customMesh.extraParts.map((ep) => {
                const materialId =
                  input.customMesh?.partMaterials?.[ep.id] ?? ep.materialId;
                return {
                  id: ep.id,
                  name: ep.name,
                  role: ep.role,
                  dataBase64: arrayBufferToBase64(ep.rawBuffer),
                  ...(materialId !== undefined
                    ? { materialId: Math.max(0, Math.round(materialId)) }
                    : {}),
                };
              }),
            }
          : {}),
      }
    : null;

  const projectData: SavedProjectData = {
    format: 'dem-particle-sim-project',
    version: 1,
    savedAt: new Date().toISOString(),
    params: {
      ...input.params,
      particleTypes: cloneParticleTypes(input.params.particleTypes),
      interactionMatrix: cloneInteractionMatrix(input.params.interactionMatrix),
      ...(input.params.cpp
        ? {
            cpp: {
              ...input.params.cpp,
              ...(input.params.initialRotationAngleDeg !== undefined
                ? { initialRotationAngleDeg: input.params.initialRotationAngleDeg }
                : {}),
            },
          }
        : {}),
    },
    colorMode: input.colorMode,
    spawnPoints: cleanSpawnPoints,
    zones: cleanZones,
    customMesh: savedCustomMesh,
    ...(input.camera
      ? {
          camera: {
            position: { ...input.camera.position },
            target: { ...input.camera.target },
          },
        }
      : {}),
    ...(input.clipping ? { clipping: { ...input.clipping } } : {}),
    ...(input.colorbar
      ? {
          colorbar: {
            colormap: input.colorbar.colormap,
            scaleMode: input.colorbar.scaleMode,
            ranges: {
              velocity: { ...input.colorbar.ranges.velocity },
              force: { ...input.colorbar.ranges.force },
              residenceAge: { ...input.colorbar.ranges.residenceAge },
            },
          },
        }
      : {}),
  };

  return JSON.stringify(projectData, null, 2);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readFinite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function parseVec3(value: unknown): Vec3 | null {
  if (!isRecord(value)) {
    return null;
  }
  const { x, y, z } = value;
  if (
    typeof x === 'number' &&
    Number.isFinite(x) &&
    typeof y === 'number' &&
    Number.isFinite(y) &&
    typeof z === 'number' &&
    Number.isFinite(z)
  ) {
    return { x, y, z };
  }
  return null;
}

function sanitizeParticleTypes(
  rawTypes: unknown,
  legacyTypeBRatio: number
): [ParticleTypeConfig, ParticleTypeConfig, ParticleTypeConfig] {
  const defaults = createDefaultParticleTypes();
  if (!Array.isArray(rawTypes) || rawTypes.length === 0) {
    const bClamped = Math.min(1, Math.max(0, legacyTypeBRatio));
    defaults[0].ratio = Math.round((1 - bClamped) * 100);
    defaults[1].ratio = Math.round(bClamped * 100);
    defaults[2].enabled = false;
    return defaults;
  }

  const typeIds = [PARTICLE_TYPE_A, PARTICLE_TYPE_B, PARTICLE_TYPE_C] as const;
  const out: [ParticleTypeConfig, ParticleTypeConfig, ParticleTypeConfig] = [
    { ...defaults[0] },
    { ...defaults[1] },
    { ...defaults[2] },
  ];

  for (let i = 0; i < 3; i++) {
    const item = rawTypes[i];
    const def = defaults[i];
    if (!isRecord(item)) {
      out[i] = { ...def, type: typeIds[i] };
      continue;
    }
    const psdMode =
      typeof item.psdMode === 'string' &&
      VALID_PSD_MODES.has(item.psdMode as ParticleDistributionType)
        ? (item.psdMode as ParticleDistributionType)
        : def.psdMode;
    out[i] = {
      type: typeIds[i],
      label:
        typeof item.label === 'string' && item.label.trim().length > 0
          ? item.label
          : def.label,
      enabled: item.enabled !== undefined ? Boolean(item.enabled) : def.enabled,
      ratio: Math.max(0, Math.min(1000, readFinite(item.ratio, def.ratio))),
      baseRadius: Math.max(
        MIN_PARTICLE_RADIUS,
        Math.min(MAX_PARTICLE_RADIUS, readFinite(item.baseRadius, def.baseRadius))
      ),
      density: (() => {
        const rawD = readFinite(item.density, def.density);
        const migratedD = rawD > 0 && rawD < 50 ? rawD * 1000 : rawD;
        return Math.max(10.0, Math.min(25000.0, migratedD));
      })(),
      stiffnessScale: Math.max(
        0.1,
        Math.min(5.0, readFinite(item.stiffnessScale, def.stiffnessScale))
      ),
      colorHex:
        typeof item.colorHex === 'number' && Number.isFinite(item.colorHex)
          ? Math.trunc(item.colorHex) & 0xffffff
          : def.colorHex,
      psdMode,
      psdSpread: Math.max(
        0.0,
        Math.min(0.8, readFinite(item.psdSpread, def.psdSpread))
      ),
      psdSigma: Math.max(
        0.005,
        Math.min(0.5, readFinite(item.psdSigma, def.psdSigma))
      ),
    };
  }
  return out;
}

function sanitizePairInteraction(
  raw: unknown,
  fallback: PairInteraction
): PairInteraction {
  if (!isRecord(raw)) {
    return { ...fallback };
  }
  return {
    restitution: Math.max(
      0.05,
      Math.min(0.98, readFinite(raw.restitution, fallback.restitution))
    ),
    slidingFriction: Math.max(
      0.0,
      Math.min(2.0, readFinite(raw.slidingFriction, fallback.slidingFriction))
    ),
    rollingFriction: Math.max(
      0.0,
      Math.min(1.0, readFinite(raw.rollingFriction, fallback.rollingFriction))
    ),
    rollingStiffnessRatio: Math.max(
      0.0,
      Math.min(
        10.0,
        readFinite(raw.rollingStiffnessRatio, fallback.rollingStiffnessRatio)
      )
    ),
    rollingDampingRatio: Math.max(
      0.0,
      Math.min(
        2.0,
        readFinite(raw.rollingDampingRatio, fallback.rollingDampingRatio)
      )
    ),
    cohesion: Math.max(
      0.0,
      Math.min(10.0, readFinite(raw.cohesion, fallback.cohesion))
    ),
  };
}

const MAX_WALL_MATERIALS = 16;

function sanitizeWallMaterials(
  rawList: unknown,
  fallbackPair: PairInteraction,
  wallYoungsModulusPa: number,
  wallPoissonRatio: number
): WallMaterialConfig[] | undefined {
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return undefined;
  }
  const out: WallMaterialConfig[] = [];
  for (let i = 0; i < Math.min(rawList.length, MAX_WALL_MATERIALS); i++) {
    const item = rawList[i];
    if (!isRecord(item)) {
      continue;
    }
    const base = sanitizePairInteraction(item, fallbackPair);
    const rawPairs = isRecord(item.pairs) ? item.pairs : null;
    const pairs: NonNullable<WallMaterialConfig['pairs']> = {};
    if (rawPairs) {
      for (const key of ['aWall', 'bWall', 'cWall'] as const) {
        if (isRecord(rawPairs[key])) {
          // project_loader.py merges the per-type entry over the flat base fields
          pairs[key] = sanitizePairInteraction(
            { ...item, ...(rawPairs[key] as Record<string, unknown>) },
            base
          );
        }
      }
    }
    out.push({
      label:
        typeof item.label === 'string' && item.label.trim().length > 0
          ? item.label
          : `Wall Material #${out.length}`,
      youngsModulusPa: Math.max(
        1e3,
        Math.min(1e12, readFinite(item.youngsModulusPa, wallYoungsModulusPa))
      ),
      poissonRatio: Math.min(
        0.49,
        Math.max(0.05, readFinite(item.poissonRatio, wallPoissonRatio))
      ),
      ...base,
      ...(Object.keys(pairs).length > 0 ? { pairs } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeInteractionMatrix(
  rawMatrix: unknown,
  legacyRestitution: number,
  legacyFriction: number,
  globalRollingStiffnessRatio = DEFAULT_ROLLING_STIFFNESS_RATIO,
  globalRollingDampingRatio = DEFAULT_ROLLING_DAMPING_RATIO,
  rawWallMaterialsFallback?: unknown,
  wallYoungsModulusPa = DEFAULT_CPP_CONFIG.wallYoungsModulusPa,
  wallPoissonRatio = DEFAULT_CPP_CONFIG.wallPoissonRatio
): InteractionMatrixConfig {
  const fallbackMatrix = createUniformInteractionMatrix(
    Math.max(0.05, Math.min(0.98, legacyRestitution)),
    Math.max(0.0, Math.min(2.0, legacyFriction)),
    0.0,
    0.0,
    true,
    Math.max(0.0, Math.min(10.0, globalRollingStiffnessRatio)),
    Math.max(0.0, Math.min(2.0, globalRollingDampingRatio))
  );
  const wallMaterials = sanitizeWallMaterials(
    isRecord(rawMatrix) && rawMatrix.wallMaterials !== undefined
      ? rawMatrix.wallMaterials
      : rawWallMaterialsFallback,
    fallbackMatrix.pairs.aWall,
    wallYoungsModulusPa,
    wallPoissonRatio
  );
  if (!isRecord(rawMatrix) || !isRecord(rawMatrix.pairs)) {
    return {
      ...fallbackMatrix,
      ...(wallMaterials ? { wallMaterials } : {}),
    };
  }

  const out = cloneInteractionMatrix(fallbackMatrix);
  out.syncAll =
    rawMatrix.syncAll !== undefined ? Boolean(rawMatrix.syncAll) : true;
  for (const key of INTERACTION_PAIR_KEYS) {
    out.pairs[key] = sanitizePairInteraction(
      rawMatrix.pairs[key],
      fallbackMatrix.pairs[key]
    );
  }
  if (wallMaterials) {
    out.wallMaterials = wallMaterials;
  }
  return out;
}

function sanitizeParams(rawParams: unknown): SimParams {
  const base: SimParams = {
    ...DEFAULT_SIM_PARAMS,
    particleTypes: createDefaultParticleTypes(),
    interactionMatrix: createUniformInteractionMatrix(),
  };
  if (!isRecord(rawParams)) {
    return base;
  }

  const presetId = rawParams.presetId;
  if (typeof presetId === 'string' && VALID_PRESET_IDS.has(presetId as PresetId)) {
    base.presetId = presetId as PresetId;
  }

  const motionMode = rawParams.meshMotionMode;
  if (
    typeof motionMode === 'string' &&
    VALID_MESH_MOTIONS.has(motionMode as MeshMotionMode)
  ) {
    base.meshMotionMode = motionMode as MeshMotionMode;
  }

  base.gravity = readFinite(rawParams.gravity, base.gravity);
  base.restitution = readFinite(rawParams.restitution, base.restitution);
  base.friction = readFinite(rawParams.friction, base.friction);
  base.typeBRatio = readFinite(rawParams.typeBRatio, base.typeBRatio);
  base.inflowRate = readFinite(rawParams.inflowRate, base.inflowRate);
  base.drumSpeed = readFinite(rawParams.drumSpeed, base.drumSpeed);
  base.substeps = Math.max(1, Math.round(readFinite(rawParams.substeps, base.substeps)));
  base.airDrag = readFinite(rawParams.airDrag, base.airDrag);
  base.meshMotionSpeed = readFinite(rawParams.meshMotionSpeed, base.meshMotionSpeed);
  base.rtdAgeScaleMax = Math.max(
    0.5,
    readFinite(rawParams.rtdAgeScaleMax, base.rtdAgeScaleMax)
  );
  base.particleTypes = sanitizeParticleTypes(
    rawParams.particleTypes,
    base.typeBRatio
  );
  // New keys (wallMaterials / Type C rolling ratios / initial angle) may live
  // under params.* or params.cpp.* in hand-written projects; project_loader.py
  // reads both, so lift them into the canonical params locations here.
  const rawCpp = isRecord(rawParams.cpp) ? rawParams.cpp : null;
  const globalRollingStiffnessRatio = readFinite(
    rawParams.rollingStiffnessRatio,
    readFinite(
      rawCpp?.rollingStiffnessRatio,
      DEFAULT_ROLLING_STIFFNESS_RATIO
    )
  );
  const globalRollingDampingRatio = readFinite(
    rawParams.rollingDampingRatio,
    readFinite(rawCpp?.rollingDampingRatio, DEFAULT_ROLLING_DAMPING_RATIO)
  );
  base.interactionMatrix = sanitizeInteractionMatrix(
    rawParams.interactionMatrix,
    base.restitution,
    base.friction,
    globalRollingStiffnessRatio,
    globalRollingDampingRatio,
    rawCpp?.wallMaterials,
    Math.max(
      1e3,
      readFinite(
        rawCpp?.wallYoungsModulusPa,
        DEFAULT_CPP_CONFIG.wallYoungsModulusPa
      )
    ),
    Math.min(
      0.49,
      Math.max(
        0.05,
        readFinite(rawCpp?.wallPoissonRatio, DEFAULT_CPP_CONFIG.wallPoissonRatio)
      )
    )
  );
  const rawInitialAngle =
    typeof rawCpp?.initialRotationAngleDeg === 'number' &&
    Number.isFinite(rawCpp.initialRotationAngleDeg)
      ? rawCpp.initialRotationAngleDeg
      : typeof rawParams.initialRotationAngleDeg === 'number' &&
          Number.isFinite(rawParams.initialRotationAngleDeg)
        ? rawParams.initialRotationAngleDeg
        : undefined;
  if (rawInitialAngle !== undefined) {
    base.initialRotationAngleDeg = Math.max(
      -3600,
      Math.min(3600, rawInitialAngle)
    );
  }
  if (
    rawParams.lengthUnit === 'm' ||
    rawParams.lengthUnit === 'cm' ||
    rawParams.lengthUnit === 'mm'
  ) {
    base.lengthUnit = rawParams.lengthUnit as LengthUnit;
  }
  if (isRecord(rawParams.cpp)) {
    const c = rawParams.cpp;
    base.cpp = {
      contactModel: c.contactModel === 'linear' ? 'linear' : DEFAULT_CPP_CONFIG.contactModel,
      rollingModel: c.rollingModel === 'coulomb' ? 'coulomb' : DEFAULT_CPP_CONFIG.rollingModel,
      youngsModulusPa: Math.max(1e3, readFinite(c.youngsModulusPa, DEFAULT_CPP_CONFIG.youngsModulusPa)),
      poissonRatio: Math.min(0.49, Math.max(0.05, readFinite(c.poissonRatio, DEFAULT_CPP_CONFIG.poissonRatio))),
      wallYoungsModulusPa: Math.max(1e3, readFinite(c.wallYoungsModulusPa, DEFAULT_CPP_CONFIG.wallYoungsModulusPa)),
      wallPoissonRatio: Math.min(0.49, Math.max(0.05, readFinite(c.wallPoissonRatio, DEFAULT_CPP_CONFIG.wallPoissonRatio))),
      fixedDtSub: Math.min(1e-2, Math.max(1e-7, readFinite(c.fixedDtSub, DEFAULT_CPP_CONFIG.fixedDtSub))),
      rayleighFraction: Math.min(0.8, Math.max(0.02, readFinite(c.rayleighFraction, DEFAULT_CPP_CONFIG.rayleighFraction))),
      maxSubsteps: Math.max(50, Math.round(readFinite(c.maxSubsteps, DEFAULT_CPP_CONFIG.maxSubsteps))),
      enableOpenMP: c.enableOpenMP !== undefined ? Boolean(c.enableOpenMP) : DEFAULT_CPP_CONFIG.enableOpenMP,
      numThreads: Math.max(0, Math.round(readFinite(c.numThreads, DEFAULT_CPP_CONFIG.numThreads))),
      targetTimeSec: Math.max(0.05, readFinite(c.targetTimeSec, DEFAULT_CPP_CONFIG.targetTimeSec)),
      progressHz: Math.min(30, Math.max(1, Math.round(readFinite(c.progressHz, DEFAULT_CPP_CONFIG.progressHz)))),
      maxRenderParticles: Math.max(100, Math.round(readFinite(c.maxRenderParticles, DEFAULT_CPP_CONFIG.maxRenderParticles))),
      experimentMode:
        c.experimentMode === 'batch-settle'
          ? 'batch-settle'
          : c.experimentMode === 'spawn-then-rotate'
            ? 'spawn-then-rotate'
            : 'continuous',
      batchFillCount: Math.max(0, Math.round(readFinite(c.batchFillCount, DEFAULT_CPP_CONFIG.batchFillCount ?? 4000))),
      batchRightCount: (() => {
        if (typeof c.batchRightCount === 'number' && Number.isFinite(c.batchRightCount)) {
          return Math.max(0, Math.round(c.batchRightCount));
        }
        const legacyCnt = Math.max(0, Math.round(readFinite(c.batchFillCount, DEFAULT_CPP_CONFIG.batchFillCount ?? 4000)));
        return c.batchTargetZone === 'left-chamber' ? 0 : legacyCnt;
      })(),
      batchLeftCount: (() => {
        if (typeof c.batchLeftCount === 'number' && Number.isFinite(c.batchLeftCount)) {
          return Math.max(0, Math.round(c.batchLeftCount));
        }
        const legacyCnt = Math.max(0, Math.round(readFinite(c.batchFillCount, DEFAULT_CPP_CONFIG.batchFillCount ?? 4000)));
        return c.batchTargetZone === 'left-chamber' ? legacyCnt : 0;
      })(),
      batchRightParticleType:
        c.batchRightParticleType === 0 || c.batchRightParticleType === 1 || c.batchRightParticleType === 2
          ? c.batchRightParticleType
          : -1,
      batchLeftParticleType:
        c.batchLeftParticleType === 0 || c.batchLeftParticleType === 1 || c.batchLeftParticleType === 2
          ? c.batchLeftParticleType
          : -1,
      batchTargetMassKg: Math.max(0, readFinite(c.batchTargetMassKg, DEFAULT_CPP_CONFIG.batchTargetMassKg ?? 0)),
      batchTargetZone: c.batchTargetZone === 'left-chamber' ? 'left-chamber' : 'right-chamber',
      ...(base.initialRotationAngleDeg !== undefined
        ? { initialRotationAngleDeg: base.initialRotationAngleDeg }
        : {}),
      settling: isRecord(c.settling)
        ? {
            enabled: c.settling.enabled !== undefined ? Boolean(c.settling.enabled) : true,
            ...(typeof c.settling.waitForSpawners === 'boolean'
              ? { waitForSpawners: c.settling.waitForSpawners }
              : {}),
            maxSettlingTimeSec: Math.max(0, readFinite(c.settling.maxSettlingTimeSec, 1.5)),
            velocityThresholdMS: Math.max(0.001, readFinite(c.settling.velocityThresholdMS, 0.015)),
            rampUpTimeSec: Math.max(0, readFinite(c.settling.rampUpTimeSec, 0.05)),
          }
        : DEFAULT_CPP_CONFIG.settling,
    };
  }

  return base;
}

function sanitizeSpawnPoints(rawList: unknown): SpawnPoint3D[] {
  if (!Array.isArray(rawList)) {
    return [];
  }
  const result: SpawnPoint3D[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (!isRecord(item)) {
      continue;
    }
    const id =
      typeof item.id === 'string' && item.id.trim().length > 0
        ? item.id
        : `sp-loaded-${i + 1}`;
    const name =
      typeof item.name === 'string' && item.name.trim().length > 0
        ? item.name
        : `Spawn #${i + 1}`;
    const rawPt = item.particleType;
    const particleType =
      rawPt === 0 || rawPt === 1 || rawPt === 2 ? (rawPt as ParticleType) : undefined;
    const spawnOrder: SpawnOrderMode =
      item.spawnOrder === 'layered' ? 'layered' : 'random';
    const rawVel = item.initialVelocity;
    const initialVelocity: [number, number, number] =
      Array.isArray(rawVel) && rawVel.length >= 3
        ? [
            readFinite(rawVel[0], 0),
            readFinite(rawVel[1], -0.8),
            readFinite(rawVel[2], 0),
          ]
        : [0, -0.8, 0];
    const spreadAngle = Math.max(
      0,
      Math.min(60, readFinite(item.spreadAngle, 15))
    );

    result.push({
      id,
      name,
      x: readFinite(item.x, 0),
      y: readFinite(item.y, 3.5),
      z: readFinite(item.z, 0),
      radius: Math.max(0.001, readFinite(item.radius, 0.65)),
      quantity: Math.max(0, Math.round(readFinite(item.quantity, 0))),
      emitted: 0,
      rate: Math.max(0, readFinite(item.rate, 180)),
      useGlobalRate: Boolean(item.useGlobalRate),
      enabled: item.enabled !== undefined ? Boolean(item.enabled) : true,
      ...(particleType !== undefined ? { particleType } : {}),
      ...(item.spawnOrder !== undefined ? { spawnOrder } : {}),
      ...(item.initialVelocity !== undefined ? { initialVelocity } : {}),
      ...(item.spreadAngle !== undefined ? { spreadAngle } : {}),
    });
  }
  return result;
}

function sanitizeZones(rawList: unknown): RegionZone3D[] {
  if (!Array.isArray(rawList)) {
    return [];
  }
  const result: RegionZone3D[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (!isRecord(item)) {
      continue;
    }
    const id =
      typeof item.id === 'string' && item.id.trim().length > 0
        ? item.id
        : `zone-loaded-${i + 1}`;
    const label =
      typeof item.label === 'string' && item.label.trim().length > 0
        ? item.label
        : `Zone #${i + 1}`;
    const fallbackColor = ZONE_PALETTE_HEX[i % ZONE_PALETTE_HEX.length];
    const colorHex =
      typeof item.colorHex === 'number' && Number.isFinite(item.colorHex)
        ? Math.trunc(item.colorHex) & 0xffffff
        : fallbackColor;

    const shape = item.shape === 'cylinder' ? 'cylinder' : item.shape === 'box' ? 'box' : undefined;
    const role: ZoneRole | undefined =
      item.role === 'right-chamber' ||
      item.role === 'mechanism' ||
      item.role === 'left-chamber' ||
      item.role === 'custom'
        ? item.role
        : undefined;
    const axis =
      item.axis === 'x' || item.axis === 'y' || item.axis === 'z'
        ? item.axis
        : undefined;
    const halfX = Math.max(0.001, readFinite(item.halfX, 1.5));
    const halfY = Math.max(0.001, readFinite(item.halfY, 1.2));
    const halfZ = Math.max(0.001, readFinite(item.halfZ, 1.5));
    const radius =
      item.radius !== undefined
        ? Math.max(0.001, readFinite(item.radius, Math.max(halfX, halfY)))
        : undefined;
    const halfLength =
      item.halfLength !== undefined
        ? Math.max(0.001, readFinite(item.halfLength, halfZ))
        : undefined;

    result.push({
      id,
      label,
      ...(role ? { role } : {}),
      ...(shape ? { shape } : {}),
      ...(axis ? { axis } : {}),
      ...(radius !== undefined ? { radius } : {}),
      ...(halfLength !== undefined ? { halfLength } : {}),
      x: readFinite(item.x, 0),
      y: readFinite(item.y, 0),
      z: readFinite(item.z, 0),
      halfX,
      halfY,
      halfZ,
      colorHex,
      enabled: item.enabled !== undefined ? Boolean(item.enabled) : true,
      insideCount: 0,
      enteredCount: 0,
      exitedCount: 0,
      entryRate: 0,
      exitRate: 0,
      ...(item.selfSealThreshold !== undefined
        ? {
            selfSealThreshold: Math.min(
              0.95,
              Math.max(0.01, readFinite(item.selfSealThreshold, 0.35))
            ),
          }
        : {}),
      ...(typeof item.effectiveVolumeM3 === 'number' &&
      Number.isFinite(item.effectiveVolumeM3) &&
      item.effectiveVolumeM3 > 0
        ? { effectiveVolumeM3: item.effectiveVolumeM3 }
        : {}),
    });
  }
  return result;
}

function parseSavedCustomMesh(
  rawMesh: unknown
): { customMesh: SavedCustomMeshData; customMeshBuffer: ArrayBuffer } | null {
  if (rawMesh === null || rawMesh === undefined) {
    return null;
  }
  if (!isRecord(rawMesh)) {
    throw new Error('保存ファイル内のカスタムメッシュ情報が不正です (Invalid customMesh object).');
  }
  if (typeof rawMesh.name !== 'string' || rawMesh.name.trim().length === 0) {
    throw new Error('保存ファイル内のカスタムメッシュ名が不正です (Missing customMesh.name).');
  }
  if (typeof rawMesh.dataBase64 !== 'string' || rawMesh.dataBase64.trim().length === 0) {
    throw new Error('保存ファイル内のメッシュバイナリが空です (Missing customMesh.dataBase64).');
  }

  const buffer = base64ToArrayBuffer(rawMesh.dataBase64);
  if (buffer.byteLength === 0) {
    throw new Error('保存ファイル内のメッシュバイナリが空です (Empty mesh buffer).');
  }

  const spawnerLocation =
    rawMesh.spawnerLocation === 'center' ? 'center' : 'above';
  const scaleRaw = readFinite(rawMesh.scale, 1.0);
  const scale = Math.max(0.1, Math.min(10.0, scaleRaw));
  const hasUnitSchema =
    typeof rawMesh.unitSchemaVersion === 'number' &&
    rawMesh.unitSchemaVersion >= 2;
  // Pre-schema files (no explicit scaleMode) keep their legacy scale; they
  // must not be silently migrated to the new SI default on load.
  const legacyUnitFallback =
    rawMesh.legacyUnitFallback === true ||
    (!hasUnitSchema && rawMesh.scaleMode === undefined) ||
    (!hasUnitSchema &&
      rawMesh.scaleMode === 'real-mm' &&
      rawMesh.unitConversion === undefined &&
      rawMesh.mmPerUnit === undefined);
  const scaleMode =
    rawMesh.scaleMode === 'real-mm'
      ? ('real-mm' as const)
      : rawMesh.scaleMode === 'auto'
        ? ('auto' as const)
        : ('auto' as const);
  const unitConversion =
    rawMesh.unitConversion === '100mm-per-unit' ||
    rawMesh.unitConversion === '1000mm-per-m' ||
    rawMesh.unitConversion === 'raw-1to1'
      ? rawMesh.unitConversion
      : undefined;
  const preserveOrigin =
    rawMesh.preserveOrigin !== undefined
      ? Boolean(rawMesh.preserveOrigin)
      : undefined;
  const mmPerUnit =
    typeof rawMesh.mmPerUnit === 'number' &&
    Number.isFinite(rawMesh.mmPerUnit) &&
    rawMesh.mmPerUnit > 0
      ? Number(rawMesh.mmPerUnit)
      : undefined;
  const unitSchemaVersion =
    typeof rawMesh.unitSchemaVersion === 'number' &&
    Number.isFinite(rawMesh.unitSchemaVersion)
      ? Math.round(rawMesh.unitSchemaVersion)
      : undefined;
  const referenceMaxMm =
    typeof rawMesh.referenceMaxMm === 'number' &&
    Number.isFinite(rawMesh.referenceMaxMm) &&
    rawMesh.referenceMaxMm > 0
      ? Number(rawMesh.referenceMaxMm)
      : undefined;

  let partRoles: Record<string, 'rotating' | 'stationary'> | undefined;
  if (isRecord(rawMesh.partRoles)) {
    partRoles = {};
    for (const [k, v] of Object.entries(rawMesh.partRoles)) {
      if (v === 'rotating' || v === 'stationary') {
        partRoles[k] = v;
      }
    }
  }

  let partMaterials: Record<string, number> | undefined;
  if (isRecord(rawMesh.partMaterials)) {
    partMaterials = {};
    for (const [k, v] of Object.entries(rawMesh.partMaterials)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        partMaterials[k] = Math.max(0, Math.min(999, Math.round(v)));
      }
    }
    if (Object.keys(partMaterials).length === 0) {
      partMaterials = undefined;
    }
  }
  const materialId =
    typeof rawMesh.materialId === 'number' &&
    Number.isFinite(rawMesh.materialId)
      ? Math.max(0, Math.min(999, Math.round(rawMesh.materialId)))
      : undefined;

  const extraParts: {
    id: string;
    name: string;
    dataBase64: string;
    role: 'rotating' | 'stationary';
    materialId?: number;
  }[] = [];
  if (Array.isArray(rawMesh.extraParts)) {
    for (let i = 0; i < rawMesh.extraParts.length; i++) {
      const ep = rawMesh.extraParts[i];
      if (
        isRecord(ep) &&
        typeof ep.dataBase64 === 'string' &&
        ep.dataBase64.trim().length > 0
      ) {
        extraParts.push({
          id:
            typeof ep.id === 'string' && ep.id.trim().length > 0
              ? ep.id
              : `extra-${i + 1}`,
          name:
            typeof ep.name === 'string' && ep.name.trim().length > 0
              ? ep.name
              : `Extra Part #${i + 1}`,
          dataBase64: ep.dataBase64,
          role: ep.role === 'rotating' ? 'rotating' : 'stationary',
          ...(typeof ep.materialId === 'number' &&
          Number.isFinite(ep.materialId)
            ? {
                materialId: Math.max(
                  0,
                  Math.min(999, Math.round(ep.materialId))
                ),
              }
            : {}),
        });
      }
    }
  }

  return {
    customMesh: {
      name: rawMesh.name,
      zUpToYUp: rawMesh.zUpToYUp !== undefined ? Boolean(rawMesh.zUpToYUp) : true,
      scale,
      addFloor: rawMesh.addFloor !== undefined ? Boolean(rawMesh.addFloor) : true,
      spawnerLocation,
      dataBase64: rawMesh.dataBase64,
      scaleMode,
      ...(unitConversion ? { unitConversion } : {}),
      ...(mmPerUnit !== undefined ? { mmPerUnit } : {}),
      ...(unitSchemaVersion !== undefined ? { unitSchemaVersion } : {}),
      ...(legacyUnitFallback ? { legacyUnitFallback: true } : {}),
      ...(preserveOrigin !== undefined ? { preserveOrigin } : {}),
      ...(referenceMaxMm !== undefined ? { referenceMaxMm } : {}),
      ...(partRoles ? { partRoles } : {}),
      ...(partMaterials ? { partMaterials } : {}),
      ...(materialId !== undefined ? { materialId } : {}),
      ...(extraParts.length > 0 ? { extraParts } : {}),
    },
    customMeshBuffer: buffer,
  };
}

function sanitizeClipping(raw: unknown): ClippingConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const axis: ClippingAxis =
    raw.axis === 'x' || raw.axis === 'y' || raw.axis === 'z' ? raw.axis : 'off';
  return {
    axis,
    position: readFinite(raw.position, 0),
    flip: Boolean(raw.flip),
    showGuide: raw.showGuide !== undefined ? Boolean(raw.showGuide) : true,
  };
}

function sanitizeColorbar(raw: unknown): ColorbarConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const def = createDefaultColorbarConfig();
  const colormap: ColormapId =
    raw.colormap === 'jet' || raw.colormap === 'viridis' || raw.colormap === 'turbo'
      ? raw.colormap
      : def.colormap;
  const scaleMode: ScaleMode = raw.scaleMode === 'log' ? 'log' : 'linear';
  const rawRanges = isRecord(raw.ranges) ? raw.ranges : {};

  const parseRange = (
    key: 'velocity' | 'force' | 'residenceAge'
  ): { min: number; max: number; locked: boolean } => {
    const r = isRecord(rawRanges[key]) ? rawRanges[key] : null;
    const base = def.ranges[key];
    if (!r) return { ...base };
    const min = readFinite(r.min, base.min);
    const maxRaw = readFinite(r.max, base.max);
    const max = maxRaw > min + 1e-6 ? maxRaw : min + 1;
    return {
      min,
      max,
      locked: Boolean(r.locked),
    };
  };

  return {
    colormap,
    scaleMode,
    ranges: {
      velocity: parseRange('velocity'),
      force: parseRange('force'),
      residenceAge: parseRange('residenceAge'),
    },
  };
}

/**
 * Parses and validates a `.demsim.json` project file string.
 */
export function parseProjectJson(jsonText: string): {
  data: SavedProjectData;
  customMeshBuffer: ArrayBuffer | null;
  extraMeshParts: ExtraCustomMeshPart[];
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('JSON の構文が不正です (Invalid JSON syntax).');
  }

  if (!isRecord(parsed)) {
    throw new Error('プロジェクトファイルのルート構造が不正です (Invalid project root).');
  }
  if (parsed.format !== 'dem-particle-sim-project') {
    throw new Error(
      'DEM シミュレータの保存ファイル (.demsim.json) ではありません (Unsupported project format).'
    );
  }
  if (parsed.version !== 1) {
    throw new Error(
      `未対応のプロジェクトバージョンです (Unsupported version: ${String(parsed.version)}).`
    );
  }

  const params = sanitizeParams(parsed.params);
  const colorMode: ColorMode =
    typeof parsed.colorMode === 'string' &&
    VALID_COLOR_MODES.has(parsed.colorMode as ColorMode)
      ? (parsed.colorMode as ColorMode)
      : 'type';

  const spawnPoints = sanitizeSpawnPoints(parsed.spawnPoints);
  const zones = sanitizeZones(parsed.zones);

  const parsedMesh = parseSavedCustomMesh(parsed.customMesh);
  if (params.presetId === 'custom-3mf' && !parsedMesh) {
    params.presetId = 'hopper';
  }

  let camera: SavedCameraPose | undefined;
  if (isRecord(parsed.camera)) {
    const position = parseVec3(parsed.camera.position);
    const target = parseVec3(parsed.camera.target);
    if (position && target) {
      camera = { position, target };
    }
  }

  const savedAt =
    typeof parsed.savedAt === 'string' && parsed.savedAt.length > 0
      ? parsed.savedAt
      : new Date().toISOString();

  const clipping = sanitizeClipping(parsed.clipping);
  const colorbar = sanitizeColorbar(parsed.colorbar);

  const extraMeshParts: ExtraCustomMeshPart[] = [];
  if (parsedMesh?.customMesh.extraParts) {
    for (const ep of parsedMesh.customMesh.extraParts) {
      const epBuf = base64ToArrayBuffer(ep.dataBase64);
      if (epBuf.byteLength > 0) {
        extraMeshParts.push({
          id: ep.id,
          name: ep.name,
          rawBuffer: epBuf,
          role: ep.role,
          ...(ep.materialId !== undefined
            ? { materialId: ep.materialId }
            : {}),
        });
      }
    }
  }

  const data: SavedProjectData = {
    format: 'dem-particle-sim-project',
    version: 1,
    savedAt,
    params,
    colorMode,
    spawnPoints,
    zones,
    customMesh: parsedMesh ? parsedMesh.customMesh : null,
    ...(camera ? { camera } : {}),
    ...(clipping ? { clipping } : {}),
    ...(colorbar ? { colorbar } : {}),
  };

  return {
    data,
    customMeshBuffer: parsedMesh ? parsedMesh.customMeshBuffer : null,
    extraMeshParts,
  };
}
