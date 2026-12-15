/**
 * Shared 3D simulation types, constants, and module contracts for the Full-3D DEM Powder Flow Simulator.
 * Coordinator-defined single source of truth across physics, renderer, ui, and tests.
 */

export const MAX_PARTICLES = 15000;

export const PARTICLE_TYPE_A = 0 as const;
export const PARTICLE_TYPE_B = 1 as const;
export const PARTICLE_TYPE_C = 2 as const;
export const PARTICLE_TYPE_COUNT = 3 as const;

export const MIN_PARTICLE_RADIUS = 0.0005; // 0.5 mm (diameter 1.0 mm)
export const MAX_PARTICLE_RADIUS = 0.45;   // 450 mm (diameter 900 mm)

export type ParticleType =
  | typeof PARTICLE_TYPE_A
  | typeof PARTICLE_TYPE_B
  | typeof PARTICLE_TYPE_C;

export type ParticleDistributionType = 'fixed' | 'uniform' | 'normal';

export interface ParticleTypeSpec {
  readonly type: ParticleType;
  readonly label: string;
  readonly radius: number;
  readonly density: number;
  readonly colorHex: number;
}

export interface ParticleTypeConfig {
  type: ParticleType;
  label: string;
  enabled: boolean;
  ratio: number;
  baseRadius: number;
  density: number;
  stiffnessScale: number;
  colorHex: number;
  psdMode: ParticleDistributionType;
  /** Half-width relative spread for uniform PSD: [r0*(1-spread), r0*(1+spread)] */
  psdSpread: number;
  /** Relative standard deviation (sigma / baseRadius) for box-muller normal PSD */
  psdSigma: number;
}

export type InteractionPairKey =
  | 'aa'
  | 'bb'
  | 'cc'
  | 'ab'
  | 'ac'
  | 'bc'
  | 'aWall'
  | 'bWall'
  | 'cWall';

export interface PairInteraction {
  restitution: number;
  slidingFriction: number;
  rollingFriction: number;
  /** Type C rolling stiffness ratio alpha_r (k_r = alpha_r * k_t * R*^2) */
  rollingStiffnessRatio: number;
  /** Type C rolling damping ratio eta_r */
  rollingDampingRatio: number;
  cohesion: number;
}

export const DEFAULT_ROLLING_STIFFNESS_RATIO = 1.0;
export const DEFAULT_ROLLING_DAMPING_RATIO = 0.3;

/**
 * Wall-material-specific contact properties (`interactionMatrix.wallMaterials[i]`).
 * Mesh parts reference an entry by index via `materialId` (see project_loader.py).
 * The flat fields are the base pair applied to every particle type; optional
 * `pairs` entries override individual particle types (aWall / bWall / cWall).
 */
export interface WallMaterialConfig {
  label: string;
  youngsModulusPa: number;
  poissonRatio: number;
  restitution: number;
  slidingFriction: number;
  rollingFriction: number;
  rollingStiffnessRatio: number;
  rollingDampingRatio: number;
  cohesion: number;
  pairs?: Partial<Record<'aWall' | 'bWall' | 'cWall', PairInteraction>>;
}

export interface InteractionMatrixConfig {
  syncAll: boolean;
  pairs: Record<InteractionPairKey, PairInteraction>;
  /** Optional per-wall-material contact table; absent = single shared wall pair */
  wallMaterials?: WallMaterialConfig[];
}

export function cloneWallMaterials(
  materials: readonly WallMaterialConfig[] | undefined
): WallMaterialConfig[] | undefined {
  if (!materials || materials.length === 0) {
    return undefined;
  }
  return materials.map((m) => ({
    ...m,
    ...(m.pairs
      ? {
          pairs: {
            ...(m.pairs.aWall ? { aWall: { ...m.pairs.aWall } } : {}),
            ...(m.pairs.bWall ? { bWall: { ...m.pairs.bWall } } : {}),
            ...(m.pairs.cWall ? { cWall: { ...m.pairs.cWall } } : {}),
          },
        }
      : {}),
  }));
}

export function createDefaultWallMaterial(
  index: number,
  basePair?: PairInteraction,
  wallYoungsModulusPa = 2e8,
  wallPoissonRatio = 0.3
): WallMaterialConfig {
  return {
    label: `Wall Material #${index}`,
    youngsModulusPa: wallYoungsModulusPa,
    poissonRatio: wallPoissonRatio,
    restitution: basePair?.restitution ?? 0.35,
    slidingFriction: basePair?.slidingFriction ?? 0.45,
    rollingFriction: basePair?.rollingFriction ?? 0.02,
    rollingStiffnessRatio:
      basePair?.rollingStiffnessRatio ?? DEFAULT_ROLLING_STIFFNESS_RATIO,
    rollingDampingRatio:
      basePair?.rollingDampingRatio ?? DEFAULT_ROLLING_DAMPING_RATIO,
    cohesion: basePair?.cohesion ?? 0.0,
  };
}

export type MaterialPresetId =
  | 'beads'
  | 'dry-sand'
  | 'wet-cohesive'
  | 'smooth-acrylic';

/**
 * Type A: Small diameter, high density
 * Type B: Large diameter, low density
 * Type C: Medium diameter, heavy (disabled by default until enabled)
 */
export const PARTICLE_SPECS: Record<ParticleType, ParticleTypeSpec> = {
  [PARTICLE_TYPE_A]: {
    type: PARTICLE_TYPE_A,
    label: 'Type A (主粒子)',
    radius: 0.095,
    density: 1150.0,
    colorHex: 0x38bdf8, // Cyan-blue
  },
  [PARTICLE_TYPE_B]: {
    type: PARTICLE_TYPE_B,
    label: 'Type B (トレーサー)',
    radius: 0.16,
    density: 1150.0,
    colorHex: 0xf97316, // Warm orange
  },
  [PARTICLE_TYPE_C]: {
    type: PARTICLE_TYPE_C,
    label: 'Type C (異種・微粉)',
    radius: 0.125,
    density: 1150.0,
    colorHex: 0x10b981, // Emerald green
  },
};

export function createDefaultParticleTypes(): [
  ParticleTypeConfig,
  ParticleTypeConfig,
  ParticleTypeConfig,
] {
  return [
    {
      type: PARTICLE_TYPE_A,
      label: PARTICLE_SPECS[PARTICLE_TYPE_A].label,
      enabled: true,
      ratio: 65,
      baseRadius: PARTICLE_SPECS[PARTICLE_TYPE_A].radius,
      density: PARTICLE_SPECS[PARTICLE_TYPE_A].density,
      stiffnessScale: 1.0,
      colorHex: PARTICLE_SPECS[PARTICLE_TYPE_A].colorHex,
      psdMode: 'fixed',
      psdSpread: 0.25,
      psdSigma: 0.15,
    },
    {
      type: PARTICLE_TYPE_B,
      label: PARTICLE_SPECS[PARTICLE_TYPE_B].label,
      enabled: true,
      ratio: 35,
      baseRadius: PARTICLE_SPECS[PARTICLE_TYPE_B].radius,
      density: PARTICLE_SPECS[PARTICLE_TYPE_B].density,
      stiffnessScale: 1.0,
      colorHex: PARTICLE_SPECS[PARTICLE_TYPE_B].colorHex,
      psdMode: 'fixed',
      psdSpread: 0.25,
      psdSigma: 0.15,
    },
    {
      type: PARTICLE_TYPE_C,
      label: PARTICLE_SPECS[PARTICLE_TYPE_C].label,
      enabled: false,
      ratio: 25,
      baseRadius: PARTICLE_SPECS[PARTICLE_TYPE_C].radius,
      density: PARTICLE_SPECS[PARTICLE_TYPE_C].density,
      stiffnessScale: 1.0,
      colorHex: PARTICLE_SPECS[PARTICLE_TYPE_C].colorHex,
      psdMode: 'fixed',
      psdSpread: 0.25,
      psdSigma: 0.15,
    },
  ];
}

export function cloneParticleTypes(
  types: readonly ParticleTypeConfig[]
): [ParticleTypeConfig, ParticleTypeConfig, ParticleTypeConfig] {
  const defaults = createDefaultParticleTypes();
  return [
    { ...(types[0] ?? defaults[0]), type: PARTICLE_TYPE_A },
    { ...(types[1] ?? defaults[1]), type: PARTICLE_TYPE_B },
    { ...(types[2] ?? defaults[2]), type: PARTICLE_TYPE_C },
  ];
}

export function createUniformInteractionMatrix(
  restitution = 0.35,
  slidingFriction = 0.45,
  rollingFriction = 0.0,
  cohesion = 0.0,
  syncAll = true,
  rollingStiffnessRatio = DEFAULT_ROLLING_STIFFNESS_RATIO,
  rollingDampingRatio = DEFAULT_ROLLING_DAMPING_RATIO
): InteractionMatrixConfig {
  const makePair = (): PairInteraction => ({
    restitution,
    slidingFriction,
    rollingFriction,
    rollingStiffnessRatio,
    rollingDampingRatio,
    cohesion,
  });
  return {
    syncAll,
    pairs: {
      aa: makePair(),
      bb: makePair(),
      cc: makePair(),
      ab: makePair(),
      ac: makePair(),
      bc: makePair(),
      aWall: makePair(),
      bWall: makePair(),
      cWall: makePair(),
    },
  };
}

export function createDefaultInteractionMatrix(): InteractionMatrixConfig {
  return createUniformInteractionMatrix(0.35, 0.45, 0.0, 0.0, true);
}

export function cloneInteractionMatrix(
  matrix: InteractionMatrixConfig
): InteractionMatrixConfig {
  const p = matrix.pairs;
  const wallMaterials = cloneWallMaterials(matrix.wallMaterials);
  return {
    syncAll: Boolean(matrix.syncAll),
    ...(wallMaterials ? { wallMaterials } : {}),
    pairs: {
      aa: { ...p.aa },
      bb: { ...p.bb },
      cc: { ...p.cc },
      ab: { ...p.ab },
      ac: { ...p.ac },
      bc: { ...p.bc },
      aWall: { ...p.aWall },
      bWall: { ...p.bWall },
      cWall: { ...p.cWall },
    },
  };
}

export function createMaterialPresetMatrix(
  presetId: MaterialPresetId
): InteractionMatrixConfig {
  switch (presetId) {
    case 'beads':
      return createUniformInteractionMatrix(0.75, 0.15, 0.01, 0.0, true);
    case 'dry-sand':
      return createUniformInteractionMatrix(0.2, 0.65, 0.14, 0.0, true);
    case 'wet-cohesive':
      return createUniformInteractionMatrix(0.12, 0.72, 0.22, 2.2, true);
    case 'smooth-acrylic': {
      const m = createUniformInteractionMatrix(0.35, 0.6, 0.08, 0.0, false);
      m.pairs.aWall = {
        restitution: 0.45,
        slidingFriction: 0.08,
        rollingFriction: 0.005,
        rollingStiffnessRatio: DEFAULT_ROLLING_STIFFNESS_RATIO,
        rollingDampingRatio: DEFAULT_ROLLING_DAMPING_RATIO,
        cohesion: 0.0,
      };
      m.pairs.bWall = {
        restitution: 0.45,
        slidingFriction: 0.08,
        rollingFriction: 0.005,
        rollingStiffnessRatio: DEFAULT_ROLLING_STIFFNESS_RATIO,
        rollingDampingRatio: DEFAULT_ROLLING_DAMPING_RATIO,
        cohesion: 0.0,
      };
      m.pairs.cWall = {
        restitution: 0.45,
        slidingFriction: 0.08,
        rollingFriction: 0.005,
        rollingStiffnessRatio: DEFAULT_ROLLING_STIFFNESS_RATIO,
        rollingDampingRatio: DEFAULT_ROLLING_DAMPING_RATIO,
        cohesion: 0.0,
      };
      return m;
    }
  }
}

export type PresetId =
  | 'hopper'
  | 'two-chamber'
  | 'rotating-drum'
  | 'rotary-kiln'
  | 'custom-3mf';

export type ColorMode =
  | 'type'
  | 'velocity'
  | 'force'
  | 'zone'
  | 'residenceAge'
  | 'roundTrip';

export type EngineBackend = 'cpp-openmp';

export type CppContactModel = 'hertz-mindlin' | 'linear';

export type CppRollingModel = 'type-c' | 'coulomb';

export type CppExperimentMode = 'continuous' | 'spawn-then-rotate' | 'batch-settle';

export interface CppSettlingConfig {
  enabled: boolean;
  waitForSpawners?: boolean;
  maxSettlingTimeSec: number;
  velocityThresholdMS: number;
  rampUpTimeSec: number;
}

export interface CppEngineConfig {
  contactModel: CppContactModel;
  rollingModel: CppRollingModel;
  youngsModulusPa: number;
  poissonRatio: number;
  wallYoungsModulusPa: number;
  wallPoissonRatio: number;
  fixedDtSub: number;
  rayleighFraction: number;
  maxSubsteps: number;
  enableOpenMP: boolean;
  numThreads: number;
  targetTimeSec: number;
  progressHz: number;
  maxRenderParticles: number;
  experimentMode?: CppExperimentMode;
  batchFillCount?: number;
  batchRightCount?: number;
  batchLeftCount?: number;
  batchRightParticleType?: -1 | ParticleType;
  batchLeftParticleType?: -1 | ParticleType;
  batchTargetMassKg?: number;
  batchTargetZone?: 'right-chamber' | 'left-chamber';
  settling?: CppSettlingConfig;
  /** Time-series VTP interval [s] (0 = final snapshot only) */
  vtpIntervalSec?: number;
  /** Mirror of SimParams.initialRotationAngleDeg (project_loader.py checks cpp first) */
  initialRotationAngleDeg?: number;
}

export type CppExportKind =
  | 'history'
  | 'zone_types'
  | 'revolutions'
  | 'particles'
  | 'vtk-particles'
  | 'vtk-mesh'
  | 'manifest'
  | 'pvd-bundle';

export interface CppFourWayStats {
  rightToMechCount: number;
  mechToLeftCount: number;
  leftToMechCount: number;
  mechToRightCount: number;
  rightToMechMassKg: number;
  mechToLeftMassKg: number;
  leftToMechMassKg: number;
  mechToRightMassKg: number;
  netRightToLeftCount: number;
  netRightToLeftMassKg: number;
  roundTripParticles: number;
  totalRoundTripEvents: number;
  carryBackCount: number;
  carryBackMassKg: number;
  rightToMechRateCountPerS: number;
  mechToLeftRateCountPerS: number;
  leftToMechRateCountPerS: number;
  mechToRightRateCountPerS: number;
  netRateCountPerS: number;
  rightToMechRateMassKgS: number;
  mechToLeftRateMassKgS: number;
  leftToMechRateMassKgS: number;
  mechToRightRateMassKgS: number;
  netRateMassKgS: number;
}

export interface CppRevolutionRecord {
  revIndex: number;
  simTimeStartSec: number;
  simTimeEndSec: number;
  periodSec: number;
  omegaRadS: number;
  rpm: number;
  froudeNumber: number;
  gateForwardCount: number;
  gateBackwardCount: number;
  gateNetCount: number;
  gateForwardMassKg: number;
  gateBackwardMassKg: number;
  gateNetMassKg: number;
  rightToMechCount: number;
  mechToLeftCount: number;
  leftToMechCount: number;
  mechToRightCount: number;
  rightToMechMassKg: number;
  mechToLeftMassKg: number;
  leftToMechMassKg: number;
  mechToRightMassKg: number;
  meanWallTorqueNm: number;
  meanWallPowerW: number;
  meanMechPackingFraction: number;
}

export interface CppHistoryRow {
  simTimeSec: number;
  phase?: 'settling' | 'active' | string;
  particleCount: number;
  rpm: number;
  completedRevolutions: number;
  rightChamberCount?: number;
  mechCount?: number;
  leftChamberCount?: number;
  rightChamberMassKg?: number;
  mechMassKg?: number;
  leftChamberMassKg?: number;
  mechMinLocalPhi?: number;
  mechVoidChannelRatio?: number;
  mechHasGasLeakChannel?: boolean;
  rightToMechCount: number;
  mechToLeftCount: number;
  leftToMechCount: number;
  mechToRightCount: number;
  netRightToLeftCount: number;
  rightToMechMassKg: number;
  mechToLeftMassKg: number;
  leftToMechMassKg: number;
  mechToRightMassKg: number;
  netRightToLeftMassKg: number;
  roundTripParticles: number;
  carryBackCount: number;
  carryBackMassKg: number;
  gateNetMassKg: number;
  gateNetMassRateKgS: number;
  gateBackflowRatio: number;
  wallTorqueAxisNm: number;
  wallPowerW: number;
  totalMechanicalEnergyJ: number;
  maxOverlapRatio: number;
}

export interface CppZoneStats {
  id: string;
  label: string;
  role: ZoneRole;
  insideCount: number;
  insideMassKg: number;
  insideTypeCounts?: [number, number, number];
  insideTypeMassKg?: [number, number, number];
  initialInsideCount?: number;
  initialInsideMassKg?: number;
  packingFraction: number;
  porosity: number;
  isSelfSealed: boolean;
  minLocalPackingFraction?: number;
  voidChannelAreaRatio?: number;
  hasGasLeakChannel?: boolean;
  enteredCount: number;
  exitedCount: number;
  enteredMassKg: number;
  exitedMassKg: number;
  meanRtdSec: number;
  activeMeanAgeSec: number;
  ergunPressureDropPa: number;
  geometricVolumeM3?: number;
  effectiveVolumeM3?: number;
}

export interface CppStatsSnapshot {
  particleCount: number;
  simTime: number;
  phase?: 'settling' | 'active';
  settlingDurationSec?: number;
  totalRotationAngleRad: number;
  completedRevolutions: number;
  rpm: number;
  rotationPeriodSec: number;
  froudeNumber: number;
  wallForceMag: number;
  wallTorqueAxis: number;
  wallPowerW: number;
  spawnedTotalCount: number;
  spawnedTotalMassKg: number;
  gate: {
    forwardCount: number;
    backwardCount: number;
    totalCrossed: number;
    forwardMassKg: number;
    backwardMassKg: number;
    netMassKg: number;
    forwardMassRateKgS: number;
    backwardMassRateKgS: number;
    netMassRateKgS: number;
    backflowRatio: number;
  };
  fourWay: CppFourWayStats;
  energy: {
    translationalKE: number;
    rotationalKE: number;
    potentialEnergy: number;
    totalMechanicalEnergy: number;
    cumulativeWallWork: number;
  };
  diagnostics: {
    dtSubUsed: number;
    rayleighDtMin: number;
    lastSubsteps: number;
    maxOverlapRatio: number;
    particlePairOverflows: number;
    wallPairOverflows: number;
    meshPairOverflows: number;
    knCapActivations: number;
    depenetrationEvents: number;
    stability: StabilityStatus;
  };
  meshTransform: {
    posX: number;
    posY: number;
    posZ: number;
    rotX: number;
    rotY: number;
    rotZ: number;
    angle: number;
  };
  zones: CppZoneStats[];
}

export interface CppReplayFrame {
  readonly frameIndex: number;
  readonly simTime: number;
  /** Drum display angle [rad] including initialRotationAngleDeg (not the 0-based total) */
  readonly rotationAngleRad: number;
  readonly completedRevolutions: number;
  readonly totalParticles: number;
  readonly renderedParticles: number;
  readonly meshTransform: MeshTransformState;
  readonly stats: CppStatsSnapshot;
  readonly compactBuffer: ArrayBuffer;
}

export type CppRunState = 'idle' | 'running' | 'paused' | 'completed' | 'stopped' | 'error';

export interface CppStatusMessage {
  type: 'status';
  status: CppRunState;
  mode: 'single';
  jobId: string;
  progress: number;
  wallElapsedSec: number;
  simTime: number;
  targetTimeSec: number;
  particleCount: number;
  currentRpm: number;
  error: string | null;
  stats: CppStatsSnapshot | null;
  historyCount: number;
  revolutionsCount: number;
  history?: CppHistoryRow[];
  latestHistoryRow?: CppHistoryRow;
  revolutions?: CppRevolutionRecord[];
}

export type ContinuousColorMode = 'velocity' | 'force' | 'residenceAge';

export type ColormapId = 'turbo' | 'jet' | 'viridis';

export type ScaleMode = 'linear' | 'log';

export interface ColorbarRange {
  min: number;
  max: number;
  locked: boolean;
}

export type ColorbarRanges = Record<ContinuousColorMode, ColorbarRange>;

export interface ColorbarConfig {
  colormap: ColormapId;
  scaleMode: ScaleMode;
  ranges: ColorbarRanges;
}

export type ClippingAxis = 'off' | 'x' | 'y' | 'z';

export interface ClippingConfig {
  axis: ClippingAxis;
  position: number;
  flip: boolean;
  showGuide: boolean;
}

export type SpatialFieldMode =
  | 'off'
  | 'velocityVectors'
  | 'packingVoxels'
  | 'forceChains'
  | 'streamlines';

export interface SpatialFieldCell {
  cx: number;
  cy: number;
  cz: number;
  vx: number;
  vy: number;
  vz: number;
  speed: number;
  packingFraction: number;
  count: number;
  isDeadZone: boolean;
}

export interface SpatialFieldSnapshot {
  readonly cellSize: number;
  readonly dx: number;
  readonly dy: number;
  readonly dz: number;
  readonly cells: SpatialFieldCell[];
  readonly maxSpeed: number;
  readonly maxPacking: number;
  readonly deadZoneCellCount: number;
  /** Flat array of particle-particle contact segments [x0, y0, z0, x1, y1, z1, fn] */
  readonly forceChains?: number[];
  readonly maxContactForce?: number;
  readonly forceChainCount?: number;
  /** Flat array of 3D particle streamline samples [x, y, z, vx, vy, vz, speed] */
  readonly streamlines?: number[];
}

export type ToolMode =
  | 'camera'
  | 'place-spawner'
  | 'place-zone';

export type InteractionMode = 'spawn';

export type StabilityStatus = 'stable' | 'warning' | 'unstable';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Bounded 3D rectangular wall panel.
 * Contact uses closest-point clamping onto [-halfU, halfU] x [-halfV, halfV].
 */
export interface QuadWall3D {
  readonly kind: 'quad';
  readonly center: Vec3;
  readonly uAxis: Vec3;
  readonly vAxis: Vec3;
  readonly normal: Vec3;
  readonly halfU: number;
  readonly halfV: number;
  readonly rotating?: boolean;
  readonly visible?: boolean;
}

/**
 * Z-aligned hollow 3D cylinder interior (for Rotating Drum).
 */
export interface CylinderWall3D {
  readonly kind: 'cylinder';
  readonly center: Vec3;
  readonly radius: number;
  readonly halfLength: number;
  readonly closedCaps: boolean;
  readonly rotating?: boolean;
}

/**
 * Y-aligned open truncated 3D cone frustum (for 3D Conical Hopper).
 */
export interface ConeWall3D {
  readonly kind: 'cone';
  readonly centerX: number;
  readonly centerZ: number;
  readonly yBottom: number;
  readonly yTop: number;
  readonly rBottom: number;
  readonly rTop: number;
}

export type MeshScaleMode = 'auto' | 'real-mm';
export type MeshUnitConversion = '100mm-per-unit' | '1000mm-per-m' | 'raw-1to1';
export type LengthUnit = 'm' | 'cm' | 'mm';
export type CustomMeshPartRole = 'rotating' | 'stationary';

export interface CustomMeshPartInfo {
  id: string;
  name: string;
  triangleCount: number;
  role: CustomMeshPartRole;
  /** Index into interactionMatrix.wallMaterials (0 = first / shared wall pair) */
  materialId?: number;
  rawBounds: DomainBounds3D;
  bounds: DomainBounds3D;
  rotRadiusX?: number;
  rotRadiusY?: number;
  rotRadiusZ?: number;
}

export interface ExtraCustomMeshPart {
  id: string;
  name: string;
  rawBuffer: ArrayBuffer;
  role: CustomMeshPartRole;
  /** Index into interactionMatrix.wallMaterials */
  materialId?: number;
}

export interface SavedExtraCustomMeshPart {
  id: string;
  name: string;
  dataBase64: string;
  role: CustomMeshPartRole;
  /** Index into interactionMatrix.wallMaterials */
  materialId?: number;
}

/**
 * Arbitrary 3D triangle mesh boundary (e.g., imported .3mf / .stl CAD/3D-print geometry).
 */
export interface MeshWall3D {
  readonly kind: 'mesh';
  /** Flat triangle vertex buffer: 9 floats per triangle (ax, ay, az, bx, by, bz, cx, cy, cz) */
  readonly triangles: Float32Array;
  readonly triangleCount: number;
  readonly name?: string;
  /** When true, this mesh remains fixed in world space while rotating parts move */
  readonly isStationary?: boolean;
  /** Optional part identifier for multi-part 3MF/STL assemblies */
  readonly partId?: string;
  /** Index into interactionMatrix.wallMaterials */
  readonly materialId?: number;
}

export type BoundaryShape3D = QuadWall3D | CylinderWall3D | ConeWall3D | MeshWall3D;

export interface CustomMeshConfig {
  name: string;
  rawBuffer: ArrayBuffer;
  zUpToYUp: boolean;
  scale: number;
  addFloor: boolean;
  spawnerLocation: 'above' | 'center';
  /** 'auto' (fit max span to 7.2) or 'real-mm' (preserve real CAD dimensions & assembly alignment) */
  scaleMode?: MeshScaleMode;
  /** Unit conversion when scaleMode === 'real-mm' */
  unitConversion?: MeshUnitConversion;
  /** Physical millimeters represented by 1.0 internal unit (1000 = SI meters) */
  mmPerUnit?: number;
  /** Unit metadata schema version; 2 = scaleMode/unitConversion/mmPerUnit always explicit */
  unitSchemaVersion?: number;
  /** True when restored from a pre-schema saved file using legacy scale defaults */
  legacyUnitFallback?: boolean;
  /** Preserve CAD origin (0,0,0) instead of recentering bounding box */
  preserveOrigin?: boolean;
  /** Optional physical reference maximum length [mm] for calibrating normalized CAD models */
  referenceMaxMm?: number;
  /** Per-part role overrides ('rotating' | 'stationary') keyed by part ID */
  partRoles?: Record<string, CustomMeshPartRole>;
  /** Per-part wall material index (into interactionMatrix.wallMaterials) keyed by part ID */
  partMaterials?: Record<string, number>;
  /** Default wall material index for primary mesh parts without a partMaterials entry */
  materialId?: number;
  /** Additional imported .3mf / .stl part files (e.g., stationary hood/partition or rotor) */
  extraParts?: ExtraCustomMeshPart[];
}

export interface SavedCustomMeshData {
  name: string;
  zUpToYUp: boolean;
  scale: number;
  addFloor: boolean;
  spawnerLocation: 'above' | 'center';
  dataBase64: string;
  scaleMode?: MeshScaleMode;
  unitConversion?: MeshUnitConversion;
  mmPerUnit?: number;
  unitSchemaVersion?: number;
  legacyUnitFallback?: boolean;
  preserveOrigin?: boolean;
  referenceMaxMm?: number;
  partRoles?: Record<string, CustomMeshPartRole>;
  /** Per-part wall material index (into interactionMatrix.wallMaterials) keyed by part ID */
  partMaterials?: Record<string, number>;
  /** Default wall material index for primary mesh parts without a partMaterials entry */
  materialId?: number;
  extraParts?: SavedExtraCustomMeshPart[];
}

export interface SavedCameraPose {
  position: Vec3;
  target: Vec3;
}

export interface SavedProjectData {
  format: 'dem-particle-sim-project';
  version: 1;
  savedAt: string;
  params: SimParams;
  colorMode: ColorMode;
  spawnPoints: SpawnPoint3D[];
  zones: RegionZone3D[];
  customMesh: SavedCustomMeshData | null;
  camera?: SavedCameraPose;
  clipping?: ClippingConfig;
  colorbar?: ColorbarConfig;
}

export interface RtdGroupStats {
  sampleCount: number;
  meanRtd: number;
  variance: number;
  dimensionlessVariance: number;
  minRtd: number;
  maxRtd: number;
}

export interface RtdZoneSummary {
  id: string;
  label: string;
  total: RtdGroupStats;
  typeA: RtdGroupStats;
  typeB: RtdGroupStats;
  typeC: RtdGroupStats;
  activeMeanAge: number;
  activeMaxAge: number;
  /** Coarsened 24-bin E(t) density preview [1/s] for live HUD histogram rendering */
  previewETotal?: number[];
  /** Coarsened 24-bin F(t) cumulative preview [0..1] for live HUD histogram rendering */
  previewFTotal?: number[];
  /** Maximum residence time [s] spanned by the 24 preview bins */
  previewMaxTime?: number;
}

export interface RtdHistogramDistribution {
  id: string;
  label: string;
  binWidth: number;
  binCount: number;
  countsTotal: number[];
  countsTypeA: number[];
  countsTypeB: number[];
  countsTypeC: number[];
  eTotal: number[];
  fTotal: number[];
  eTypeA: number[];
  fTypeA: number[];
  eTypeB: number[];
  fTypeB: number[];
  eTypeC: number[];
  fTypeC: number[];
  summary: RtdZoneSummary;
}

export interface ZoneTelemetrySample {
  id: string;
  label: string;
  insideCount: number;
  enteredCount: number;
  exitedCount: number;
  entryRate: number;
  exitRate: number;
  activeMeanAge?: number;
  cumMeanRtd?: number;
  packingFraction?: number;
  porosity?: number;
  isSelfSealed?: boolean;
  insideMassKg?: number;
  entryMassRateKgPerS?: number;
  exitMassRateKgPerS?: number;
  /** Normalized Ergun gas-seal resistance factor phi^2 / eps^3 [-] */
  ergunResistanceFactor?: number;
  /** Estimated Ergun gas pressure drop across zone length at superficial velocity u0=0.25 m/s [Pa] */
  ergunPressureDropPa?: number;
  /** Lacey mixing index M_Lacey in [0, 1] (or tracer homogeneity index) */
  laceyMixingIndex?: number;
  /** Tracer (Type B) particle fraction inside this zone in [0, 1] */
  tracerFraction?: number;
}

export interface ParticleSnapshotRecord {
  index: number;
  type: ParticleType;
  typeLabel: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  speed: number;
  wx: number;
  wy: number;
  wz: number;
  radius: number;
  mass: number;
  contactForce: number;
  zoneId: number;
  zoneLabel: string;
  birthTime: number;
  zoneEnterTime: number;
  residenceAge: number;
}

export interface TelemetrySample {
  simTime: number;
  totalParticles: number;
  gateLabel: string;
  gateFlowRate: number;
  gateTotalCrossed: number;
  outsideCount: number;
  wallForceN?: number;
  wallTorqueNm?: number;
  wallPowerW?: number;
  froudeNumber?: number;
  dynamicReposeAngleDeg?: number;
  gateMassFlowRate?: number;
  gateForwardMassFlowRate?: number;
  gateBackwardMassFlowRate?: number;
  gateNetMassFlowRate?: number;
  gateBackflowRatio?: number;
  gateTotalMassKg?: number;
  inflowRate?: number;
  inflowMassRate?: number;
  massBalanceDiff?: number;
  zones: ZoneTelemetrySample[];
}

export type MeshMotionMode =
  | 'none'
  | 'rotate-z'
  | 'rotate-y'
  | 'rotate-x';

export interface MeshTransformState {
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  rz: number;
}

export interface SpawnerConfig3D {
  enabled: boolean;
  x: number;
  y: number;
  z: number;
  radius: number;
  /** Default inflow rate in particles per second */
  defaultRate: number;
}

export type SpawnOrderMode = 'random' | 'layered';

export interface SpawnPoint3D {
  id: string;
  name: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  /** Target number of particles to emit (0 = continuous / unlimited) */
  quantity: number;
  /** Number of particles emitted so far */
  emitted: number;
  /** Emission rate in particles/sec */
  rate: number;
  /** When true, emission rate follows global SimParams.inflowRate */
  useGlobalRate?: boolean;
  enabled: boolean;
  /** Optional per-spawner particle type override (-1/undefined = global mix, 0 = A, 1 = B, 2 = C) */
  particleType?: -1 | ParticleType;
  /** Emission sequence order: random mix or layered A -> B -> C */
  spawnOrder?: SpawnOrderMode;
  /** Initial velocity vector [vx, vy, vz] in m/s */
  initialVelocity?: [number, number, number];
  /** Cone spread half-angle around initialVelocity in degrees [0..60] */
  spreadAngle?: number;
}

export interface InitialFillConfig3D {
  shape: 'box' | 'cylinder';
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  center?: Vec3;
  radius?: number;
  halfLength?: number;
  count: number;
}

/**
 * Axis-aligned rectangular measurement gate for 3D flux counting.
 * - axis === 'y': horizontal gate at y = value spanning x in [minA, maxA], z in [minB, maxB]
 * - axis === 'x': vertical gate at x = value spanning y in [minA, maxA], z in [minB, maxB]
 */
export interface MeasurementGate3D {
  axis: 'x' | 'y' | 'z';
  value: number;
  minA: number;
  maxA: number;
  minB: number;
  maxB: number;
  label: string;
}

export interface DomainBounds3D {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export const ZONE_PALETTE_HEX: readonly number[] = [
  0x34d399, // Emerald
  0xa78bfa, // Violet
  0xfbbf24, // Amber
  0xf472b6, // Pink
  0x22d3ee, // Cyan
  0xfb7185, // Rose
];

export const DEFAULT_SELF_SEAL_THRESHOLD = 0.35;

export type ZoneShapeMode = 'box' | 'cylinder';
export type ZoneCylinderAxis = 'x' | 'y' | 'z';
export type ZoneRole = 'custom' | 'right-chamber' | 'mechanism' | 'left-chamber';

export interface RegionZone3D {
  id: string;
  label: string;
  /** Semantic role for 4-way self-sealing transport evaluation */
  role?: ZoneRole;
  /** Zone geometry shape ('box' by default, or 'cylinder' for cylindrical chambers) */
  shape?: ZoneShapeMode;
  /** Cylinder longitudinal axis ('z' by default when shape === 'cylinder') */
  axis?: ZoneCylinderAxis;
  /** Cylinder radial extent [m] when shape === 'cylinder' */
  radius?: number;
  /** Cylinder axial half-length [m] when shape === 'cylinder' */
  halfLength?: number;
  x: number;
  y: number;
  z: number;
  halfX: number;
  halfY: number;
  halfZ: number;
  colorHex: number;
  enabled: boolean;
  /** Real-time count of particles currently inside this boundary */
  insideCount: number;
  /** Cumulative particles that crossed into this boundary */
  enteredCount: number;
  /** Cumulative particles that crossed out of this boundary */
  exitedCount: number;
  /** Smoothed entry crossing rate (particles/sec) */
  entryRate: number;
  /** Smoothed exit crossing rate (particles/sec) */
  exitRate: number;
  /** Real-time solid volume packing fraction phi = V_particles / V_zone in [0, 1] */
  packingFraction?: number;
  /** Real-time void fraction (porosity) epsilon = 1 - phi in [0, 1] */
  porosity?: number;
  /** Configurable packing fraction threshold for self-sealing judgment (default 0.35) */
  selfSealThreshold?: number;
  /** True when packingFraction >= selfSealThreshold */
  isSelfSealed?: boolean;
  /** Minimum local cross-section packing fraction across 4x4 grid */
  minLocalPackingFraction?: number;
  /** Fraction of cross-section sub-cells below phi=0.15 */
  voidChannelAreaRatio?: number;
  /** True when a localized void channel risks gas bypass */
  hasGasLeakChannel?: boolean;
  /** Calibrated effective fluid-accessible volume [m^3] */
  effectiveVolumeM3?: number;
  /** Total solid mass of particles currently inside this boundary [kg] */
  insideMass?: number;
  /** Smoothed mass entry crossing rate [kg/s] */
  entryMassRate?: number;
  /** Smoothed mass exit crossing rate [kg/s] */
  exitMassRate?: number;
  /** Real-time count of particles by type [TypeA, TypeB, TypeC] inside this boundary */
  insideTypeCounts?: [number, number, number];
  /** Normalized Ergun gas-seal resistance factor phi^2 / eps^3 [-] */
  ergunResistanceFactor?: number;
  /** Estimated Ergun gas pressure drop across zone length at reference superficial velocity u0=0.25 m/s [Pa] */
  ergunPressureDropPa?: number;
  /** Lacey mixing index M_Lacey in [0, 1] inside this boundary */
  laceyMixingIndex?: number;
  /** Tracer (Type B) particle fraction inside this boundary in [0, 1] */
  tracerFraction?: number;
  /** Online RTD statistics (populated by solver / RTD tracker) */
  rtd?: RtdZoneSummary;
}

export interface ZoneTemplate3D {
  id: string;
  label: string;
  role?: ZoneRole;
  shape?: ZoneShapeMode;
  axis?: ZoneCylinderAxis;
  radius?: number;
  halfLength?: number;
  x: number;
  y: number;
  z: number;
  halfX: number;
  halfY: number;
  halfZ: number;
  colorHex: number;
  enabled: boolean;
  selfSealThreshold?: number;
}

export interface PresetDefinition {
  id: PresetId;
  name: string;
  description: string;
  bounds: DomainBounds3D;
  boundaries: BoundaryShape3D[];
  hasRotatingDrum: boolean;
  drumCenter?: Vec3;
  drumRadius?: number;
  drumHalfLength?: number;
  defaultDrumSpeed: number;
  spawner: SpawnerConfig3D;
  initialFill?: InitialFillConfig3D;
  measurementGate: MeasurementGate3D;
  defaultZones?: ZoneTemplate3D[];
}

export interface SimParams {
  presetId: PresetId;
  gravity: number;
  restitution: number;
  friction: number;
  typeBRatio: number;
  inflowRate: number;
  drumSpeed: number;
  substeps: number;
  airDrag: number;
  meshMotionMode: MeshMotionMode;
  meshMotionSpeed: number;
  /** Initial rotation angle of the rotating mesh/drum [deg] (absent = 0) */
  initialRotationAngleDeg?: number;
  rtdAgeScaleMax: number;
  particleTypes: [ParticleTypeConfig, ParticleTypeConfig, ParticleTypeConfig];
  interactionMatrix: InteractionMatrixConfig;
  /** Preferred UI display/input length unit (physics always runs canonically in meters) */
  lengthUnit?: LengthUnit;
  /** Optional C++20/OpenMP solver configuration */
  cpp?: CppEngineConfig;
}

export const DEFAULT_CPP_CONFIG: CppEngineConfig = {
  contactModel: 'hertz-mindlin',
  rollingModel: 'type-c',
  youngsModulusPa: 5e6,
  poissonRatio: 0.3,
  wallYoungsModulusPa: 2e8,
  wallPoissonRatio: 0.3,
  fixedDtSub: 5e-5,
  rayleighFraction: 0.2,
  maxSubsteps: 1200,
  enableOpenMP: true,
  numThreads: 0,
  targetTimeSec: 3.0,
  progressHz: 15,
  maxRenderParticles: 15000,
  experimentMode: 'continuous',
  batchFillCount: 4000,
  batchRightCount: 4000,
  batchLeftCount: 0,
  batchRightParticleType: -1,
  batchLeftParticleType: -1,
  batchTargetMassKg: 0,
  batchTargetZone: 'right-chamber',
  settling: {
    enabled: true,
    maxSettlingTimeSec: 1.5,
    velocityThresholdMS: 0.015,
    rampUpTimeSec: 0.05,
  },
  vtpIntervalSec: 0,
};

export const DEFAULT_SIM_PARAMS: SimParams = {
  presetId: 'hopper',
  gravity: 9.80665,
  restitution: 0.35,
  friction: 0.45,
  typeBRatio: 0.35,
  inflowRate: 180,
  drumSpeed: 1.4,
  substeps: 8,
  airDrag: 0.04,
  meshMotionMode: 'none',
  meshMotionSpeed: 1.4,
  rtdAgeScaleMax: 10.0,
  particleTypes: createDefaultParticleTypes(),
  interactionMatrix: createDefaultInteractionMatrix(),
  lengthUnit: 'mm',
};

export interface InteractionState {
  active: boolean;
  mode: InteractionMode;
  x: number;
  y: number;
  z: number;
  radius: number;
}

/**
 * Structure-of-Arrays (SoA) 3D particle buffers for zero-GC 60fps simulation & InstancedMesh rendering.
 */
export interface ParticleBuffers {
  readonly capacity: number;
  count: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly z: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly vz: Float32Array;
  readonly wx: Float32Array;
  readonly wy: Float32Array;
  readonly wz: Float32Array;
  readonly qx: Float32Array;
  readonly qy: Float32Array;
  readonly qz: Float32Array;
  readonly qw: Float32Array;
  readonly radius: Float32Array;
  readonly mass: Float32Array;
  readonly invMass: Float32Array;
  readonly type: Uint8Array;
  /** Instantaneous sum of normal contact force magnitudes for pressure heatmap */
  readonly contactForce: Float32Array;
  /** Index of the active RegionZone3D containing this particle (-1 if outside all zones) */
  readonly zoneId: Int16Array;
  /** Simulation time [s] when this particle was spawned */
  readonly birthTime: Float32Array;
  /** Simulation time [s] when this particle entered its current RegionZone3D (-1 if outside or pre-reset residual) */
  readonly zoneEnterTime: Float32Array;
}

export interface WallLoadStats {
  /** Instantaneous wall reaction force magnitude [N] */
  forceMag: number;
  /** Instantaneous wall reaction force vector [N] */
  forceX: number;
  forceY: number;
  forceZ: number;
  /** Instantaneous torque along active rotation axis (or Z for drum) [N·m] */
  torqueAxis: number;
  /** Instantaneous 3D torque vector about rotation center [N·m] */
  torqueX: number;
  torqueY: number;
  torqueZ: number;
  /** Instantaneous mechanical power draw [W] */
  powerW: number;
  /** Exponential moving average (tau=0.2s) wall reaction force magnitude [N] */
  emaForceN: number;
  /** Exponential moving average (tau=0.2s) axis torque [N·m] */
  emaTorqueNm: number;
  /** Exponential moving average (tau=0.2s) mechanical power draw [W] */
  emaPowerW: number;
  /** True when the active boundary has rotary or vibratory drive motion */
  hasActiveDrive: boolean;
}

export interface SimStats {
  particleCount: number;
  maxParticles: number;
  fps: number;
  stepTimeMs: number;
  dt: number;
  substeps: number;
  maxOverlapRatio: number;
  stability: StabilityStatus;
  totalCrossed: number;
  flowRate: number;
  simTime: number;
  wallLoad?: WallLoadStats;
  typeCounts?: [number, number, number];
  /** Rotational Froude number Fr = omega^2 * R / g when rotary drive is active */
  froudeNumber?: number;
  /** Smoothed total mass flow rate across measurement gate [kg/s] (EMA tau=0.75s) */
  gateMassFlowRate?: number;
  /** Smoothed forward mass flow rate across measurement gate (Chamber 1 -> Chamber 2) [kg/s] */
  gateForwardMassFlowRate?: number;
  /** Smoothed backward (reverse) mass flow rate across measurement gate (Chamber 2 -> Chamber 1) [kg/s] */
  gateBackwardMassFlowRate?: number;
  /** Smoothed net forward mass flow rate (forward - backward) [kg/s] */
  gateNetMassFlowRate?: number;
  /** Reverse backflow ratio backward / (forward + backward) in [0, 1] */
  gateBackflowRatio?: number;
  /** Cumulative forward / backward particle crossings */
  totalForwardCrossed?: number;
  totalBackwardCrossed?: number;
  /** Cumulative mass of particles that crossed measurement gate [kg] */
  totalCrossedMass?: number;
  /** Cumulative particles that crossed measurement gate by type [TypeA, TypeB, TypeC] */
  gateCrossedByType?: [number, number, number];
  /** Smoothed actual supply/spawn particle rate [particles/s] (EMA tau=0.75s) */
  inflowParticleRate?: number;
  /** Smoothed actual supply/spawn mass rate [kg/s] (EMA tau=0.75s) */
  inflowMassRate?: number;
  /** Net mass balance rate: inflowMassRate - gateMassFlowRate [kg/s] */
  massBalanceDiff?: number;
  /** Transport balance ratio: gateMassFlowRate / inflowMassRate */
  transportBalanceRatio?: number;
  /** Real-time dynamic angle of repose / bed surface inclination angle [deg] */
  dynamicReposeAngleDeg?: number;
}

/**
 * Contract for 3D Spatial Hash Grid (`src/physics/spatialHash.ts`).
 */
export interface ISpatialHash {
  readonly cellSize: number;
  setCellSize(cellSize: number): void;
  clear(): void;
  insert(index: number, x: number, y: number, z: number): void;
  rebuild(x: Float32Array, y: Float32Array, z: Float32Array, count: number): void;
  /**
   * Visits all candidate neighbor indices within the 3x3x3 cells surrounding (x, y, z).
   */
  queryNeighbors(
    x: number,
    y: number,
    z: number,
    callback: (neighborIndex: number) => void
  ): void;
  /**
   * Visits each unique unordered pair (i, j) with i < j whose cells are within 3x3x3 neighborhood.
   */
  forEachCandidatePair(
    x: Float32Array,
    y: Float32Array,
    z: Float32Array,
    count: number,
    callback: (i: number, j: number) => void
  ): void;
}

/**
 * Contract for Full-3D Soft-Sphere DEM Solver (`src/physics/demSolver.ts`).
 */
export interface IDEMSolver {
  readonly buffers: ParticleBuffers;
  readonly boundaries: readonly BoundaryShape3D[];
  readonly preset: PresetDefinition;
  loadPreset(preset: PresetDefinition, params: SimParams): void;
  reset(params: SimParams): void;
  spawnParticle(
    x: number,
    y: number,
    z: number,
    type: ParticleType,
    vx?: number,
    vy?: number,
    vz?: number,
    radiusOverride?: number
  ): boolean;
  spawnCluster(
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    count: number,
    typeBRatio: number,
    params?: SimParams
  ): number;
  step(frameDt: number, params: SimParams, interaction: InteractionState): SimStats;
  setSpawnPoints(points: readonly SpawnPoint3D[]): void;
  getSpawnPoints(): readonly SpawnPoint3D[];
  burstSpawnPoint(id: string, typeBRatio: number, params?: SimParams): number;
  setZones(zones: readonly RegionZone3D[]): void;
  getZones(): readonly RegionZone3D[];
  resetZoneCounts(): void;
  resetRtd(): void;
  getRtdDistributions(): RtdHistogramDistribution[];
  getDrumAngle(): number;
  getMeshTransform(): MeshTransformState;
  getStats(): SimStats;
}
