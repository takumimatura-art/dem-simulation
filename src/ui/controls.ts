import {
  ClippingAxis,
  ClippingConfig,
  ColorMode,
  CppContactModel,
  CppEngineConfig,
  CppExportKind,
  CppRollingModel,
  CppStatusMessage,
  CustomMeshPartInfo,
  CustomMeshPartRole,
  DEFAULT_CPP_CONFIG,
  DEFAULT_SELF_SEAL_THRESHOLD,
  DomainBounds3D,
  InteractionPairKey,
  LengthUnit,
  MAX_PARTICLE_RADIUS,
  MIN_PARTICLE_RADIUS,
  MaterialPresetId,
  MeshMotionMode,
  MeshScaleMode,
  MeshUnitConversion,
  PARTICLE_TYPE_A,
  PARTICLE_TYPE_B,
  PARTICLE_TYPE_C,
  PairInteraction,
  ParticleDistributionType,
  ParticleType,
  PresetDefinition,
  PresetId,
  RegionZone3D,
  SimParams,
  SpawnOrderMode,
  SpawnPoint3D,
  ToolMode,
  WallMaterialConfig,
  ZONE_PALETTE_HEX,
  ZoneCylinderAxis,
  ZoneRole,
  ZoneShapeMode,
  cloneInteractionMatrix,
  cloneParticleTypes,
  cloneWallMaterials,
  createDefaultWallMaterial,
  createMaterialPresetMatrix,
} from '../types/sim';
import { defaultZoneGeometryForBounds, resolveZoneRole } from '../physics/presets';
import {
  LENGTH_UNIT_OPTIONS,
  formatLength,
  formatLengthCompact,
  formatLengthValue,
  fromDisplayLength,
  getLengthDecimals,
  scaleLengthStep,
  toDisplayLength,
} from './lengthUnit';
import {
  type PublicationExportFormat,
  type PublicationFigureKind,
} from './publicationExporter';
import { WORKFLOW_STEPS, type WorkflowStepId } from './topBar';
import {
  RADIUS_SLIDER_MAX_T,
  computeBatchFillCapacityEstimate,
  createAdvancedDisclosure,
  createHintItem,
  createLegendChip,
  createMeshToggle,
  createSpawnNumField,
  formatSpawnProgress,
  iconSvg,
  radiusToSliderPos,
  sliderPosToRadius,
  zoneColorHexToCss,
  type SegmentedOption,
} from './controlsHelpers';
import {
  createProjectExportSection,
  createResultsDashboard,
  updateResultsDashboard,
  type ResultsDashboardEls,
} from './controlsStepResults';

export interface CustomMeshInfo {
  name: string;
  triangleCount: number;
  zUpToYUp: boolean;
  scale: number;
  addFloor: boolean;
  spawnerLocation: 'above' | 'center';
  scaleMode?: MeshScaleMode;
  unitConversion?: MeshUnitConversion;
  mmPerUnit?: number;
  legacyUnitFallback?: boolean;
  preserveOrigin?: boolean;
  mmPerSimUnit?: number;
  metersPerSimUnit?: number;
  referenceMaxMm?: number;
  rawBounds?: DomainBounds3D;
  bounds?: DomainBounds3D;
  parts?: CustomMeshPartInfo[];
}

export interface ControlPanelCallbacks {
  onParamsChange: (params: SimParams) => void;
  onPresetChange: (presetId: PresetId) => void;
  onColorModeChange: (mode: ColorMode) => void;
  onLoad3MFFile: (file: File) => void;
  onCustomMeshConfigChange: (patch: {
    zUpToYUp?: boolean;
    scale?: number;
    addFloor?: boolean;
    spawnerLocation?: 'above' | 'center';
    scaleMode?: MeshScaleMode;
    unitConversion?: MeshUnitConversion;
    preserveOrigin?: boolean;
    referenceMaxMm?: number;
    partRoles?: Record<string, CustomMeshPartRole>;
    partMaterials?: Record<string, number>;
  }) => void;
  onAddExtraMeshPart?: (file: File, role: CustomMeshPartRole) => void;
  onRemoveExtraMeshPart?: (partId: string) => void;
  onOptimizeRotaryExperiment?: () => void;
  onSpawnPointsChange: (points: SpawnPoint3D[]) => void;
  onSelectSpawnPoint: (id: string | null) => void;
  onDefaultPlaceQuantityChange?: (qty: number) => void;
  onZonesChange: (zones: RegionZone3D[]) => void;
  onSelectZone: (id: string | null) => void;
  onResetZoneCounts?: () => void;
  onSaveProject: () => void;
  onLoadProjectFile: (file: File) => void;
  onClippingChange?: (config: ClippingConfig) => void;
  onCppConfigChange?: (config: CppEngineConfig, siDensityKgM3: number) => void;
  onCppStartRun?: () => void;
  onCppStopRun?: () => void;
  onCppPauseResume?: () => void;
  onCppExport?: (kind: CppExportKind) => void;
  onExportPublicationFigure?: (kind: PublicationFigureKind, format: PublicationExportFormat) => void;
  onCapturePublicationPng?: (transparent: boolean) => void;
  onStepChange?: (step: WorkflowStepId) => void;
}

type WorkbenchTabId = WorkflowStepId;



const TOOL_MODE_HINT_LABELS: Record<ToolMode, string> = {
  camera: 'カメラ回転',
  'place-spawner': '供給口配置',
  'place-zone': '計測ゾーン配置',
};

const PRESET_OPTIONS: readonly SegmentedOption<Exclude<PresetId, 'custom-3mf' | 'two-chamber'>>[] = [
  { id: 'rotary-kiln', label: '3D 2室ロータリー炉' },
  { id: 'rotating-drum', label: '3D 回転ドラム' },
  { id: 'hopper', label: '3D 円錐ホッパー' },
];

const MESH_MOTION_OPTIONS: readonly SegmentedOption<MeshMotionMode>[] = [
  { id: 'none', label: '静止' },
  { id: 'rotate-z', label: 'Z回転 (ドラム)' },
  { id: 'rotate-y', label: 'Y回転 (水平)' },
  { id: 'rotate-x', label: 'X回転' },
];

const SPAWNER_LOCATION_OPTIONS: readonly SegmentedOption<'above' | 'center'>[] = [
  { id: 'above', label: '上部' },
  { id: 'center', label: '内部中心' },
];

const COLOR_MODE_OPTIONS: readonly SegmentedOption<ColorMode>[] = [
  { id: 'type', label: '粒子タイプ別' },
  { id: 'velocity', label: '速度ヒートマップ' },
  { id: 'force', label: '接触力・圧力' },
  { id: 'zone', label: '境界ラベル別' },
  { id: 'residenceAge', label: '滞留年齢 (RTD)' },
  { id: 'roundTrip', label: '往復・Carry-back' },
];

const CLIPPING_AXIS_OPTIONS: readonly SegmentedOption<ClippingAxis>[] = [
  { id: 'off', label: 'OFF' },
  { id: 'x', label: 'X軸' },
  { id: 'y', label: 'Y軸' },
  { id: 'z', label: 'Z軸' },
];

const PSD_MODE_OPTIONS: readonly SegmentedOption<ParticleDistributionType>[] = [
  { id: 'fixed', label: '単分散' },
  { id: 'uniform', label: '一様分布' },
  { id: 'normal', label: '正規分布' },
];

const MATERIAL_PRESET_OPTIONS: readonly {
  id: MaterialPresetId;
  label: string;
  tooltip: string;
}[] = [
  { id: 'beads', label: '標準ビーズ', tooltip: '低摩擦・低転がり・高反発' },
  { id: 'dry-sand', label: '乾燥砂', tooltip: '中〜高摩擦・転がり抵抗あり・安息角大' },
  { id: 'wet-cohesive', label: '湿潤微粉', tooltip: '高付着力・ブリッジング/閉塞再現' },
  { id: 'smooth-acrylic', label: '滑らか壁面', tooltip: '粒子間高摩擦 + 対壁面のみ低摩擦' },
];

const INTERACTION_PAIR_OPTIONS: readonly {
  key: InteractionPairKey;
  label: string;
}[] = [
  { key: 'aa', label: 'A–A' },
  { key: 'bb', label: 'B–B' },
  { key: 'cc', label: 'C–C' },
  { key: 'ab', label: 'A–B' },
  { key: 'ac', label: 'A–C' },
  { key: 'bc', label: 'B–C' },
  { key: 'aWall', label: 'A–Wall' },
  { key: 'bWall', label: 'B–Wall' },
  { key: 'cWall', label: 'C–Wall' },
];

const ALL_PAIR_KEYS: readonly InteractionPairKey[] = INTERACTION_PAIR_OPTIONS.map(
  (o) => o.key
);

interface SpawnPointCardRef {
  id: string;
  cardEl: HTMLDivElement;
  progressEl: HTMLSpanElement;
  rateInputEl: HTMLInputElement;
  globalRateInputEl: HTMLInputElement;
}

interface ZoneCardRef {
  id: string;
  cardEl: HTMLDivElement;
  sealBadgeEl: HTMLSpanElement;
  insideEl: HTMLSpanElement;
  pctEl: HTMLSpanElement;
  barFillEl: HTMLDivElement;
  packingEl: HTMLDivElement;
  rtdMeanEl: HTMLSpanElement;
  rtdDetailEl: HTMLSpanElement;
}

function formatZonePackingSummary(zone: RegionZone3D): string {
  const phi = (zone.packingFraction ?? 0) * 100;
  const eps = (zone.porosity ?? 1 - (zone.packingFraction ?? 0)) * 100;
  const thresh = (zone.selfSealThreshold ?? DEFAULT_SELF_SEAL_THRESHOLD) * 100;
  const massKg = zone.insideMass ?? 0;
  const inM = zone.entryMassRate ?? 0;
  const outM = zone.exitMassRate ?? 0;
  const ergunPa = zone.ergunPressureDropPa ?? 0;
  const ergunPart =
    ergunPa > 0.01
      ? ` · ΔP:${ergunPa >= 100 ? Math.round(ergunPa) : ergunPa.toFixed(1)}Pa`
      : '';
  let mixPart = '';
  if (zone.insideTypeCounts && zone.insideCount > 0) {
    const [cA, cB, cC] = zone.insideTypeCounts;
    const pA = Math.round((cA / zone.insideCount) * 100);
    const pB = Math.round((cB / zone.insideCount) * 100);
    const lacey =
      zone.laceyMixingIndex !== undefined && zone.laceyMixingIndex > 0.001
        ? ` (M=${zone.laceyMixingIndex.toFixed(2)})`
        : '';
    mixPart =
      cC > 0
        ? ` · A:${pA}%/B:${pB}%/C:${Math.max(0, 100 - pA - pB)}%${lacey}`
        : ` · A:${pA}%/B:${pB}%${lacey}`;
  }
  return `φ: ${phi.toFixed(1)}% · ε: ${eps.toFixed(1)}% (閾値 ${thresh.toFixed(0)}%) · ${massKg.toFixed(2)}kg (+${inM.toFixed(2)}/-${outM.toFixed(2)}kg/s)${ergunPart}${mixPart}`;
}

function formatRtdSec(value: number, count: number): string {
  return count > 0 ? `${value.toFixed(2)}s` : '--';
}

function formatRtdZoneSummary(zone: RegionZone3D): {
  meanLine: string;
  detailLine: string;
} {
  const rtd = zone.rtd;
  if (!rtd) {
    return {
      meanLine: '平均滞在 t̄: -- (A: -- / B: -- / C: --)',
      detailLine: 'σθ²: -- · N_out: 0 · Age: --',
    };
  }
  const tMean = formatRtdSec(rtd.total.meanRtd, rtd.total.sampleCount);
  const aMean = formatRtdSec(rtd.typeA.meanRtd, rtd.typeA.sampleCount);
  const bMean = formatRtdSec(rtd.typeB.meanRtd, rtd.typeB.sampleCount);
  const cMean = formatRtdSec(rtd.typeC.meanRtd, rtd.typeC.sampleCount);
  const typeSummary =
    rtd.typeC.sampleCount > 0
      ? `A: ${aMean} / B: ${bMean} / C: ${cMean}`
      : `A: ${aMean} / B: ${bMean}`;
  const dimVar =
    rtd.total.sampleCount > 0 ? rtd.total.dimensionlessVariance.toFixed(3) : '--';
  const activeMean =
    zone.insideCount > 0 || rtd.activeMeanAge > 0
      ? `${rtd.activeMeanAge.toFixed(2)}s (max ${rtd.activeMaxAge.toFixed(1)}s)`
      : '--';

  return {
    meanLine: `t̄: ${tMean} (${typeSummary})`,
    detailLine: `σθ²: ${dimVar} · N_out: ${rtd.total.sampleCount} · Age: ${activeMean}`,
  };
}



/**
 * Right-side floating control panel for tool modes, playback/camera, presets, .3MF import & motion, color modes, and 3D DEM parameters.
 */
export class ControlPanel {
  private readonly panelEl: HTMLElement;
  private readonly openFabEl: HTMLButtonElement;
  private readonly leftDragHintEl: HTMLSpanElement;
  private readonly legendRowEl: HTMLDivElement;
  private activeTab: WorkbenchTabId = 'model';
  private readonly tabPanes = new Map<WorkbenchTabId, HTMLDivElement>();
  private stepTitleEl!: HTMLDivElement;
  private stepHintEl!: HTMLParagraphElement;
  private modelGuideEl!: HTMLDivElement;
  private validationCardEl!: HTMLDivElement;
  private runStateGuideEl!: HTMLDivElement;
  private quickRpmInputEl!: HTMLInputElement;
  private quickInitialAngleInputEl!: HTMLInputElement;
  private quickTargetTimeInputEl!: HTMLInputElement;
  private quickGravityInputEl!: HTMLInputElement;
  private quickRotSummaryEl!: HTMLDivElement;
  private projectFileInputEl!: HTMLInputElement;
  private resultsFourWayEls: ResultsDashboardEls | undefined;
  private lastCppStatusMsg: CppStatusMessage | null = null;
  private readonly presetButtons = new Map<PresetId, HTMLButtonElement>();
  private readonly colorButtons = new Map<ColorMode, HTMLButtonElement>();
  private readonly meshMotionButtons = new Map<MeshMotionMode, HTMLButtonElement>();
  private readonly meshScaleModeButtons = new Map<MeshScaleMode, HTMLButtonElement>();
  private readonly meshUnitButtons = new Map<MeshUnitConversion, HTMLButtonElement>();
  private readonly spawnerLocButtons = new Map<'above' | 'center', HTMLButtonElement>();
  private readonly lengthUnitButtonSets: Map<LengthUnit, HTMLButtonElement>[] = [];
  private lengthUnit: LengthUnit = 'm';
  private readonly callbacks: ControlPanelCallbacks;

  // .3MF UI refs
  private readonly customMeshCardEl: HTMLDivElement;
  private readonly customMeshBadgeBtn: HTMLButtonElement;
  private readonly customMeshNameEl: HTMLSpanElement;
  private readonly customMeshMetaEl: HTMLSpanElement;
  private readonly zUpToggleInput: HTMLInputElement;
  private readonly addFloorToggleInput: HTMLInputElement;
  private readonly preserveOriginToggleInput: HTMLInputElement;
  private readonly meshAutoScaleBtnEl: HTMLButtonElement;
  private readonly realScaleSubPanelEl: HTMLDivElement;
  private meshReferenceMaxMmInputEl!: HTMLInputElement;
  private readonly meshDimensionsInfoEl: HTMLDivElement;
  private readonly meshUnitWarningEl: HTMLDivElement;
  private readonly meshPartsListEl: HTMLDivElement;
  private readonly meshScaleInput: HTMLInputElement;
  private readonly meshScaleValueEl: HTMLSpanElement;
  private readonly motionSpeedRowEl: HTMLDivElement;
  private readonly motionSpeedLabelEl: HTMLLabelElement;
  private readonly motionSpeedInput: HTMLInputElement;
  private readonly motionSpeedValueEl: HTMLSpanElement;
  private readonly meshFroudeReadoutEl: HTMLDivElement;
  private currentMeshInfo: CustomMeshInfo | null = null;
  private readonly errorBannerEl: HTMLDivElement;
  private readonly errorTextEl: HTMLSpanElement;

  // Spawn Points UI refs
  private readonly spawnPointsCountEl: HTMLSpanElement;
  private readonly spawnPointsListEl: HTMLDivElement;
  private spawnPointCardRefs: SpawnPointCardRef[] = [];
  private spawnPoints: SpawnPoint3D[] = [];
  private selectedSpawnPointId: string | null = null;
  private defaultPlaceQuantity = 200;
  private spawnPointSeq = 1;

  // Zones UI refs
  private readonly zonesCountEl: HTMLSpanElement;
  private readonly zonesListEl: HTMLDivElement;
  private zoneCardRefs: ZoneCardRef[] = [];
  private zones: RegionZone3D[] = [];
  private selectedZoneId: string | null = null;
  private zoneSeq = 1;
  private lastTotalParticles = 0;

  // C++20 / OpenMP Engine Dock & Research Controls
  private cppConfig: CppEngineConfig = { ...DEFAULT_CPP_CONFIG };
  private siDensityKgM3 = 1150;
  private cppDockCardEl!: HTMLDivElement;
  private cppHealthPillEl!: HTMLSpanElement;
  private cppRunBtnEl!: HTMLButtonElement;
  private cppPauseBtnEl!: HTMLButtonElement;
  private cppStopBtnEl!: HTMLButtonElement;
  private cppTargetTimeDockInputEl!: HTMLInputElement;
  private cppProgressFillEl!: HTMLDivElement;
  private cppMetricsLineEl!: HTMLDivElement;
  private cppNoticeEl!: HTMLDivElement;
  private cppContactButtons = new Map<CppContactModel, HTMLButtonElement>();
  private cppRollingButtons = new Map<CppRollingModel, HTMLButtonElement>();
  private cppSiDensityInputEl!: HTMLInputElement;
  private cppYoungsMpaInputEl!: HTMLInputElement;
  private cppPoissonInputEl!: HTMLInputElement;
  private cppDtUsInputEl!: HTMLInputElement;
  private cppTargetSecInputEl!: HTMLInputElement;
  private cppThreadsInputEl!: HTMLInputElement;
  private cppMaxRenderInputEl!: HTMLInputElement;
  private cppExpModeButtons = new Map<import('../types/sim').CppExperimentMode, HTMLButtonElement>();
  private cppBatchSubPanelEl: HTMLDivElement | null = null;
  private cppExpDescEl: HTMLParagraphElement | null = null;
  private cppBatchOnlyEls: HTMLElement[] = [];
  private cppBatchCapacityHintEl: HTMLDivElement | null = null;
  private cppBatchRightCountInputEl: HTMLInputElement | null = null;
  private cppBatchLeftCountInputEl: HTMLInputElement | null = null;
  private cppBatchRightTypeSelectEl: HTMLSelectElement | null = null;
  private cppBatchLeftTypeSelectEl: HTMLSelectElement | null = null;
  private cppBatchMassInputEl: HTMLInputElement | null = null;
  private cppBatchSettleToggleEl: HTMLInputElement | null = null;
  private cppMaxSettleInputEl: HTMLInputElement | null = null;
  private cppSettleVelInputEl: HTMLInputElement | null = null;

  // RTD Age Legend refs
  private readonly rtdLegendEl: HTMLDivElement;
  private readonly rtdLegendMaxEl: HTMLSpanElement;

  // Cross-Section Clipping UI refs
  private readonly clippingAxisButtons = new Map<ClippingAxis, HTMLButtonElement>();
  private readonly clipPosRowEl: HTMLDivElement;
  private readonly clipPosInputEl: HTMLInputElement;
  private readonly clipPosValueEl: HTMLSpanElement;
  private readonly clipFlipInputEl: HTMLInputElement;
  private readonly clipGuideInputEl: HTMLInputElement;
  private clippingConfig: ClippingConfig = {
    axis: 'off',
    position: 0,
    flip: false,
    showGuide: true,
  };
  private clippingBounds: DomainBounds3D = {
    minX: -6,
    maxX: 6,
    minY: -5,
    maxY: 6,
    minZ: -6,
    maxZ: 6,
  };

  // Particle Types (A/B/C) & PSD UI refs
  private selectedTypeTab: ParticleType = PARTICLE_TYPE_A;
  private syncAllTypeRadii = true;
  private syncAllTypeRadiiInputEl!: HTMLInputElement;
  private readonly typeTabButtons = new Map<ParticleType, HTMLButtonElement>();
  private readonly typeTabDots = new Map<ParticleType, HTMLSpanElement>();
  private readonly typeEnabledInputEl: HTMLInputElement;
  private readonly typeColorInputEl: HTMLInputElement;
  private readonly typeRatioInputEl: HTMLInputElement;
  private readonly typeRatioValueEl: HTMLSpanElement;
  private readonly typeRadiusInputEl: HTMLInputElement;
  private readonly typeRadiusNumInputEl: HTMLInputElement;
  private readonly typeRadiusValueEl: HTMLSpanElement;
  private readonly typeDensityInputEl: HTMLInputElement;
  private readonly typeDensityValueEl: HTMLSpanElement;
  private readonly psdModeButtons = new Map<ParticleDistributionType, HTMLButtonElement>();
  private readonly psdSpreadRowEl: HTMLDivElement;
  private readonly psdSpreadLabelEl: HTMLLabelElement;
  private readonly psdSpreadInputEl: HTMLInputElement;
  private readonly psdSpreadValueEl: HTMLSpanElement;

  // Interaction Matrix UI refs
  private selectedPairKey: InteractionPairKey = 'aa';
  private readonly matrixSyncAllInputEl: HTMLInputElement;
  private readonly matrixStatusPillEl: HTMLSpanElement;
  private readonly pairButtons = new Map<InteractionPairKey, HTMLButtonElement>();
  private readonly pairGridEl: HTMLDivElement;
  private readonly pairRestitutionInputEl: HTMLInputElement;
  private readonly pairRestitutionValueEl: HTMLSpanElement;
  private readonly pairSlidingInputEl: HTMLInputElement;
  private readonly pairSlidingValueEl: HTMLSpanElement;
  private readonly pairRollingInputEl: HTMLInputElement;
  private readonly pairRollingValueEl: HTMLSpanElement;
  private readonly pairCohesionInputEl: HTMLInputElement;
  private readonly pairCohesionValueEl: HTMLSpanElement;
  private readonly pairRollingStiffnessInputEl: HTMLInputElement;
  private readonly pairRollingStiffnessValueEl: HTMLSpanElement;
  private readonly pairRollingDampingInputEl: HTMLInputElement;
  private readonly pairRollingDampingValueEl: HTMLSpanElement;
  private readonly wallMaterialsListEl: HTMLDivElement;
  private wallMaterialsSignature = '';

  private readonly bodyEl: HTMLDivElement;
  private params: SimParams;
  private colorMode: ColorMode;
  private toolMode: ToolMode;

  constructor(
    container: HTMLElement,
    initialParams: SimParams,
    initialColorMode: ColorMode,
    initialToolMode: ToolMode,
    callbacks: ControlPanelCallbacks,
    presets?: readonly PresetDefinition[]
  ) {
    this.params = {
      ...initialParams,
      particleTypes: cloneParticleTypes(initialParams.particleTypes),
      interactionMatrix: cloneInteractionMatrix(initialParams.interactionMatrix),
    };
    this.lengthUnit = initialParams.lengthUnit ?? 'm';
    this.colorMode = initialColorMode;
    this.toolMode = initialToolMode;
    this.callbacks = callbacks;

    this.openFabEl = this.createOpenFab();
    this.panelEl = document.createElement('aside');
    this.panelEl.className = 'control-panel glass-panel';
    this.panelEl.setAttribute('aria-label', 'Simulation Controls');

    const { headerEl, leftDragHintEl } = this.createHeader();
    this.leftDragHintEl = leftDragHintEl;

    const legendRowEl = document.createElement('div');
    legendRowEl.className = 'legend-row legend-row--panel';
    this.legendRowEl = legendRowEl;

    const dockEl = document.createElement('div');
    dockEl.className = 'panel-dock';

    const bodyEl = document.createElement('div');
    bodyEl.className = 'panel-body';
    this.bodyEl = bodyEl;

    const projectRefs = createProjectExportSection(this.callbacks);
    this.projectFileInputEl = projectRefs.projectFileInputEl;

    const presetDescriptions = new Map<PresetId, string>();
    if (presets) {
      for (const preset of presets) {
        presetDescriptions.set(preset.id, preset.description);
      }
    }

    const presetRefs = this.createPresetSection(presetDescriptions);
    this.customMeshCardEl = presetRefs.customMeshCardEl;
    this.customMeshBadgeBtn = presetRefs.customMeshBadgeBtn;
    this.customMeshNameEl = presetRefs.customMeshNameEl;
    this.customMeshMetaEl = presetRefs.customMeshMetaEl;
    this.zUpToggleInput = presetRefs.zUpToggleInput;
    this.addFloorToggleInput = presetRefs.addFloorToggleInput;
    this.preserveOriginToggleInput = presetRefs.preserveOriginToggleInput;
    this.meshAutoScaleBtnEl = presetRefs.meshAutoScaleBtnEl;
    this.realScaleSubPanelEl = presetRefs.realScaleSubPanelEl;
    this.meshDimensionsInfoEl = presetRefs.meshDimensionsInfoEl;
    this.meshUnitWarningEl = presetRefs.meshUnitWarningEl;
    this.meshPartsListEl = presetRefs.meshPartsListEl;
    this.meshScaleInput = presetRefs.meshScaleInput;
    this.meshScaleValueEl = presetRefs.meshScaleValueEl;
    this.motionSpeedRowEl = presetRefs.motionSpeedRowEl;
    this.motionSpeedLabelEl = presetRefs.motionSpeedLabelEl;
    this.motionSpeedInput = presetRefs.motionSpeedInput;
    this.motionSpeedValueEl = presetRefs.motionSpeedValueEl;
    this.meshFroudeReadoutEl = presetRefs.meshFroudeReadoutEl;
    this.errorBannerEl = presetRefs.errorBannerEl;
    this.errorTextEl = presetRefs.errorTextEl;

    const spawnPointsRefs = this.createSpawnPointsSection();
    this.spawnPointsCountEl = spawnPointsRefs.countEl;
    this.spawnPointsListEl = spawnPointsRefs.listEl;

    const zonesRefs = this.createZonesSection();
    this.zonesCountEl = zonesRefs.countEl;
    this.zonesListEl = zonesRefs.listEl;

    const colorSection = this.createSegmentedSection(
      '着色モード · Color Mode',
      COLOR_MODE_OPTIONS,
      this.colorButtons,
      (mode) => {
        this.setColorMode(mode);
        this.callbacks.onColorModeChange(mode);
      },
      undefined,
      2
    );

    const rtdLegendEl = document.createElement('div');
    rtdLegendEl.className = 'rtd-age-legend is-hidden';
    const rtdLegendBar = document.createElement('div');
    rtdLegendBar.className = 'rtd-age-legend-bar';
    const rtdLegendLabels = document.createElement('div');
    rtdLegendLabels.className = 'rtd-age-legend-labels mono-num';
    const rtdMinEl = document.createElement('span');
    rtdMinEl.textContent = '0.0s (進入直後)';
    const rtdLegendMaxEl = document.createElement('span');
    rtdLegendMaxEl.textContent = `>= ${this.params.rtdAgeScaleMax.toFixed(1)}s (長期滞留)`;
    rtdLegendLabels.append(rtdMinEl, rtdLegendMaxEl);
    rtdLegendEl.append(rtdLegendBar, rtdLegendLabels);
    colorSection.append(rtdLegendEl);
    this.rtdLegendEl = rtdLegendEl;
    this.rtdLegendMaxEl = rtdLegendMaxEl;

    const clippingRefs = this.createClippingSection();
    this.clipPosRowEl = clippingRefs.posRowEl;
    this.clipPosInputEl = clippingRefs.posInputEl;
    this.clipPosValueEl = clippingRefs.posValueEl;
    this.clipFlipInputEl = clippingRefs.flipInputEl;
    this.clipGuideInputEl = clippingRefs.guideInputEl;

    const typesRefs = this.createParticleTypesSection();
    this.typeEnabledInputEl = typesRefs.enabledInputEl;
    this.typeColorInputEl = typesRefs.colorInputEl;
    this.typeRatioInputEl = typesRefs.ratioInputEl;
    this.typeRatioValueEl = typesRefs.ratioValueEl;
    this.typeRadiusInputEl = typesRefs.radiusInputEl;
    this.typeRadiusNumInputEl = typesRefs.radiusNumInputEl;
    this.typeRadiusValueEl = typesRefs.radiusValueEl;
    this.typeDensityInputEl = typesRefs.densityInputEl;
    this.typeDensityValueEl = typesRefs.densityValueEl;
    this.psdSpreadRowEl = typesRefs.psdSpreadRowEl;
    this.psdSpreadLabelEl = typesRefs.psdSpreadLabelEl;
    this.psdSpreadInputEl = typesRefs.psdSpreadInputEl;
    this.psdSpreadValueEl = typesRefs.psdSpreadValueEl;

    const matrixRefs = this.createInteractionMatrixSection();
    this.matrixSyncAllInputEl = matrixRefs.syncAllInputEl;
    this.matrixStatusPillEl = matrixRefs.statusPillEl;
    this.pairGridEl = matrixRefs.pairGridEl;
    this.pairRestitutionInputEl = matrixRefs.restitutionInputEl;
    this.pairRestitutionValueEl = matrixRefs.restitutionValueEl;
    this.pairSlidingInputEl = matrixRefs.slidingInputEl;
    this.pairSlidingValueEl = matrixRefs.slidingValueEl;
    this.pairRollingInputEl = matrixRefs.rollingInputEl;
    this.pairRollingValueEl = matrixRefs.rollingValueEl;
    this.pairCohesionInputEl = matrixRefs.cohesionInputEl;
    this.pairCohesionValueEl = matrixRefs.cohesionValueEl;
    this.pairRollingStiffnessInputEl = matrixRefs.rollingStiffnessInputEl;
    this.pairRollingStiffnessValueEl = matrixRefs.rollingStiffnessValueEl;
    this.pairRollingDampingInputEl = matrixRefs.rollingDampingInputEl;
    this.pairRollingDampingValueEl = matrixRefs.rollingDampingValueEl;
    this.wallMaterialsListEl = matrixRefs.wallMaterialsListEl;
    this.renderWallMaterialsList();

    const cppResearchSection = this.createCppResearchSection();
    const shortcutsSection = this.createShortcutsGuideSection();
    const engineDockSection = this.createEngineDockSection();
    const step1ModelGuide = this.createModelGuideCard();
    const step2BatchCard = this.createBatchExperimentCard();
    const step2DensityQuick = this.createQuickDensityCard();
    const step3QuickConditions = this.createQuickConditionsCard();
    const step4RunGuide = this.createRunStateGuideCard();
    const step5ResultsDashboard = this.createResultsDashboardSectionProxy();

    // Create the 5 guided workflow panes
    for (const step of WORKFLOW_STEPS) {
      const paneEl = document.createElement('div');
      paneEl.className = 'panel-tab-pane';
      paneEl.dataset.stepPane = step.id;
      this.tabPanes.set(step.id, paneEl);
      bodyEl.append(paneEl);
    }

    // STEP 1: Model Prep (CAD + Presets + Measurement Zones)
    this.tabPanes
      .get('model')!
      .append(
        step1ModelGuide,
        presetRefs.section,
        zonesRefs.section,
        this.createStepNavFooter(null, { id: 'particles', label: '次へ: STEP 2 粒子設定 →' })
      );

    // STEP 2: Particle Settings (Experiment Mode + Density + Types + Spawn Points)
    this.tabPanes
      .get('particles')!
      .append(
        this.legendRowEl,
        step2BatchCard,
        step2DensityQuick,
        typesRefs.section,
        spawnPointsRefs.section,
        this.createStepNavFooter(
          { id: 'model', label: '← STEP 1' },
          { id: 'conditions', label: '次へ: STEP 3 解析条件 →' }
        )
      );

    // STEP 3: Analysis Conditions (Quick RPM/Gravity/Time + Validation + C++ Solver + Contact Model)
    this.tabPanes
      .get('conditions')!
      .append(
        step3QuickConditions,
        this.validationCardEl,
        cppResearchSection,
        matrixRefs.section,
        this.createStepNavFooter(
          { id: 'particles', label: '← STEP 2' },
          { id: 'run', label: '次へ: STEP 4 解析実行 →' }
        )
      );

    // STEP 4: Run Simulation (Status guide + C++ Run/Progress + Color Mode + Collapsible 3D Visual Controls)
    const visualExtraWrap = document.createElement('div');
    visualExtraWrap.className = 'disclosure-stack';
    visualExtraWrap.append(clippingRefs.section);
    const visualExtraDetails = createAdvancedDisclosure(
      '断面クリッピング表示',
      visualExtraWrap
    );
    this.tabPanes
      .get('run')!
      .append(
        step4RunGuide,
        engineDockSection,
        colorSection,
        visualExtraDetails,
        this.createStepNavFooter(
          { id: 'conditions', label: '← STEP 3' },
          { id: 'results', label: '次へ: STEP 5 結果確認 →' }
        )
      );

    // STEP 5: Results & Exports (4-Way Transport Diagram + CSV/VTP/PNG + Shortcuts)
    const shortcutsDetails = createAdvancedDisclosure(
      'キーボードショートカット・マウス操作一覧',
      shortcutsSection
    );
    this.tabPanes
      .get('results')!
      .append(
        step5ResultsDashboard,
        projectRefs.section,
        shortcutsDetails,
        this.createStepNavFooter({ id: 'run', label: '← STEP 4 に戻って再解析' }, null)
      );

    const stepBanner = document.createElement('div');
    stepBanner.className = 'step-context-banner';
    const stepBannerTop = document.createElement('div');
    stepBannerTop.className = 'step-banner-top';
    this.stepTitleEl = document.createElement('div');
    this.stepTitleEl.className = 'step-banner-title';
    const compactUnitPill = this.createLengthUnitPill(true);
    stepBannerTop.append(this.stepTitleEl, compactUnitPill);

    this.stepHintEl = document.createElement('p');
    this.stepHintEl.className = 'step-banner-hint';
    stepBanner.append(stepBannerTop, this.stepHintEl);

    dockEl.append(stepBanner, this.errorBannerEl);

    this.panelEl.append(headerEl, dockEl, bodyEl);
    container.append(this.openFabEl, this.panelEl);

    this.setActiveTab('model');
    this.setToolMode(this.toolMode);
    this.updateActiveButtons(this.presetButtons, this.params.presetId);
    this.setColorMode(this.colorMode);
    this.refreshAllLengthDisplays();
    this.syncInteractionMatrixControls();
    this.syncHeaderLegendChips();
    this.syncQuickConditionControls();
    this.refreshValidationWarnings();
    this.setCollapsed(window.innerWidth <= 900);
  }

  public triggerLoadProjectPicker(): void {
    this.projectFileInputEl?.click();
  }

  public setToolMode(mode: ToolMode): void {
    this.toolMode = mode;
    this.leftDragHintEl.textContent = TOOL_MODE_HINT_LABELS[mode];
  }

  public setActiveTab(tab: WorkbenchTabId, emit = false): void {
    this.activeTab = tab;
    const def = WORKFLOW_STEPS.find((s) => s.id === tab) ?? WORKFLOW_STEPS[0];
    if (this.stepTitleEl) this.stepTitleEl.textContent = def.title;
    if (this.stepHintEl) this.stepHintEl.textContent = def.hint;
    for (const [id, pane] of this.tabPanes.entries()) {
      pane.classList.toggle('is-hidden', id !== this.activeTab);
    }
    this.bodyEl.scrollTop = 0;
    if (emit) {
      this.callbacks.onStepChange?.(tab);
    }
  }

  public setParams(nextParams: SimParams): void {
    this.params = {
      ...nextParams,
      particleTypes: cloneParticleTypes(nextParams.particleTypes),
      interactionMatrix: cloneInteractionMatrix(nextParams.interactionMatrix),
    };
    if (nextParams.lengthUnit) {
      this.lengthUnit = nextParams.lengthUnit;
    }
    if (nextParams.cpp) {
      this.cppConfig = { ...DEFAULT_CPP_CONFIG, ...nextParams.cpp };
    }
    this.updateActiveButtons(this.presetButtons, this.params.presetId);
    this.rtdLegendMaxEl.textContent = `>= ${this.params.rtdAgeScaleMax.toFixed(1)}s (長期滞留)`;
    this.refreshAllLengthDisplays();
    this.syncInteractionMatrixControls();
    if (
      JSON.stringify(this.params.interactionMatrix.wallMaterials ?? []) !==
        this.wallMaterialsSignature &&
      !this.wallMaterialsListEl.contains(document.activeElement)
    ) {
      this.renderWallMaterialsList();
    }
    this.syncCppControls();
    this.syncQuickConditionControls();
    this.refreshValidationWarnings();
    this.syncHeaderLegendChips();
  }

  public getCppConfig(): CppEngineConfig {
    return { ...this.cppConfig };
  }

  public getSiDensityKgM3(): number {
    return this.siDensityKgM3;
  }

  public setCppServerHealth(reachable: boolean, openmpThreads = 0): void {
    if (!this.cppHealthPillEl) return;
    if (reachable) {
      this.cppHealthPillEl.textContent = `C++ サーバー接続可 (${openmpThreads} threads)`;
      this.cppHealthPillEl.className = 'cpp-health-pill is-online mono-num';
    } else {
      this.cppHealthPillEl.textContent = 'C++ サーバー未起動 (npm run cpp:server)';
      this.cppHealthPillEl.className = 'cpp-health-pill is-offline mono-num';
    }
  }

  public setCppStatus(msg: CppStatusMessage | null, serverReachable = true): void {
    if (!this.cppDockCardEl) return;
    this.lastCppStatusMsg = msg;
    this.updateRunStateGuide(msg, serverReachable);
    updateResultsDashboard(this.resultsFourWayEls, msg, this.zones);
    if (!msg) {
      this.cppProgressFillEl.style.width = '0%';
      this.cppMetricsLineEl.textContent = serverReachable
        ? '待機中: 条件を設定して「C++ 解析開始」を押してください'
        : 'サーバー未起動: `npm run cpp:server` でローカル橋渡しサーバーを起動してください';
      this.cppNoticeEl.className = 'cpp-notice-banner is-hidden';
      this.cppRunBtnEl.disabled = false;
      this.cppPauseBtnEl.disabled = true;
      this.cppStopBtnEl.disabled = true;
      return;
    }

    const pct = Math.max(0, Math.min(100, msg.progress * 100));
    this.cppProgressFillEl.style.width = `${pct.toFixed(1)}%`;

    const isRunning = msg.status === 'running' || msg.status === 'paused';
    this.cppRunBtnEl.disabled = isRunning;
    this.cppPauseBtnEl.disabled = !isRunning;
    this.cppPauseBtnEl.textContent = msg.status === 'paused' ? '再開' : '一時停止';
    this.cppStopBtnEl.disabled = !isRunning;

    const rpmVal = msg.stats?.rpm ?? msg.currentRpm ?? 0;
    const periodVal = msg.stats?.rotationPeriodSec ?? (rpmVal > 1e-4 ? 60 / rpmVal : 0);
    this.cppMetricsLineEl.textContent =
      `${pct.toFixed(0)}% · 経過 ${msg.wallElapsedSec.toFixed(1)}s · ` +
      `t=${msg.simTime.toFixed(2)}/${msg.targetTimeSec.toFixed(2)}s · ` +
      `N=${msg.particleCount.toLocaleString()} · ${rpmVal.toFixed(1)}rpm (T=${periodVal > 0 ? periodVal.toFixed(2) : '--'}s)`;

    if (msg.status === 'error') {
      this.cppNoticeEl.className = 'cpp-notice-banner is-error';
      this.cppNoticeEl.textContent = `C++ 計算エラー: ${msg.error || '不明なエラー'}`;
    } else if (msg.status === 'completed') {
      const fw = msg.stats?.fourWay;
      const netTxt = fw
        ? `純輸送 右→左 ${fw.netRightToLeftCount}個 (${fw.netRightToLeftMassKg.toFixed(4)}kg) · 逆流 ${fw.carryBackCount}個`
        : '完了';
      this.cppNoticeEl.className = 'cpp-notice-banner is-done';
      this.cppNoticeEl.textContent = `解析完了 (${msg.wallElapsedSec.toFixed(2)}s): ${netTxt}`;
    } else if (msg.status === 'stopped') {
      this.cppNoticeEl.className = 'cpp-notice-banner is-stopped';
      this.cppNoticeEl.textContent = `安全停止しました (t=${msg.simTime.toFixed(2)}s までの結果を保持)`;
    } else if (msg.status === 'paused') {
      this.cppNoticeEl.className = 'cpp-notice-banner is-stopped';
      this.cppNoticeEl.textContent = `一時停止中 (t=${msg.simTime.toFixed(2)}s)`;
    } else {
      this.cppNoticeEl.className = 'cpp-notice-banner is-hidden';
    }
  }

  public setLengthUnit(unit: LengthUnit, emit = true): void {
    if (this.lengthUnit === unit) return;
    this.lengthUnit = unit;
    this.params = { ...this.params, lengthUnit: unit };
    this.refreshAllLengthDisplays();
    if (emit) {
      this.emitCurrentParams();
    }
  }

  private getEffectiveMetersPerSimUnit(): number {
    if (
      this.params.presetId === 'custom-3mf' &&
      this.currentMeshInfo?.metersPerSimUnit &&
      Number.isFinite(this.currentMeshInfo.metersPerSimUnit) &&
      this.currentMeshInfo.metersPerSimUnit > 0
    ) {
      return this.currentMeshInfo.metersPerSimUnit;
    }
    return 1.0;
  }

  private getPrimaryParticleRadiusMeters(): number {
    for (const cfg of this.params.particleTypes) {
      if (cfg.enabled) return cfg.baseRadius;
    }
    return this.params.particleTypes[PARTICLE_TYPE_A].baseRadius;
  }

  private refreshLengthUnitButtons(): void {
    for (const btnMap of this.lengthUnitButtonSets) {
      this.updateActiveButtons(btnMap, this.lengthUnit);
    }
  }

  private refreshAllLengthDisplays(): void {
    this.refreshLengthUnitButtons();
    const scale = this.getEffectiveMetersPerSimUnit();
    if (this.meshAutoScaleBtnEl) {
      this.meshAutoScaleBtnEl.textContent = `自動正規化 (${formatLengthCompact(7.2, this.lengthUnit, false, scale)})`;
    }
    if (this.currentMeshInfo) {
      this.renderCustomMeshDimensionsAndParts(this.currentMeshInfo);
    }
    this.syncMeshMotionControls();
    this.syncParticleTypeControls();
    this.syncClippingControls();

    const prevSpawnScroll = this.spawnPointsListEl.scrollTop;
    const prevBodyScroll = this.bodyEl.scrollTop;
    this.renderSpawnPointsList();
    this.renderZonesList();
    this.spawnPointsListEl.scrollTop = prevSpawnScroll;
    this.bodyEl.scrollTop = prevBodyScroll;
  }

  private createLengthUnitPill(compact = true): HTMLDivElement {
    const group = document.createElement('div');
    group.className = compact
      ? 'segmented-group segmented-group--3 length-unit-pill'
      : 'segmented-group segmented-group--3 length-unit-group';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', '長さ・サイズ単位切替 (m / cm / mm)');
    const btnMap = new Map<LengthUnit, HTMLButtonElement>();
    for (const opt of LENGTH_UNIT_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = compact ? 'segmented-btn length-unit-pill-btn' : 'segmented-btn length-unit-btn';
      btn.textContent = opt.label;
      btn.title = `サイズ・座標・寸法の表示/入力単位を ${opt.label} に切り替え`;
      btn.addEventListener('click', () => this.setLengthUnit(opt.id));
      btnMap.set(opt.id, btn);
      group.append(btn);
    }
    this.lengthUnitButtonSets.push(btnMap);
    this.updateActiveButtons(btnMap, this.lengthUnit);
    return group;
  }

  private createLengthNumField(
    labelBase: string,
    metersValue: number,
    options: {
      minMeters?: number;
      maxMeters?: number;
      stepMeters?: number;
      fine?: boolean;
      title?: string;
    },
    onCommitMeters: (meters: number) => void
  ): { wrapEl: HTMLLabelElement; inputEl: HTMLInputElement } {
    const fine = Boolean(options.fine);
    const unit = this.lengthUnit;
    const scale = this.getEffectiveMetersPerSimUnit();
    const minDisplay =
      options.minMeters !== undefined
        ? toDisplayLength(options.minMeters, unit, fine, scale)
        : undefined;
    const maxDisplay =
      options.maxMeters !== undefined
        ? toDisplayLength(options.maxMeters, unit, fine, scale)
        : undefined;
    const stepDisplay =
      options.stepMeters !== undefined
        ? scaleLengthStep(options.stepMeters, unit, scale)
        : undefined;
    const decimals = getLengthDecimals(unit, fine, scale);

    return createSpawnNumField(
      `${labelBase} [${unit}]`,
      toDisplayLength(metersValue, unit, fine, scale),
      {
        min: minDisplay,
        max: maxDisplay,
        step: stepDisplay,
        decimals,
        title: options.title
          ? `${options.title} (${formatLength(metersValue, 'm', fine, scale)} / 単位: ${unit})`
          : `${labelBase} (${unit})`,
      },
      (displayVal) => {
        onCommitMeters(fromDisplayLength(displayVal, unit, this.getEffectiveMetersPerSimUnit()));
      }
    );
  }

  public setColorMode(mode: ColorMode): void {
    this.colorMode = mode;
    this.updateActiveButtons(this.colorButtons, mode);
    this.rtdLegendEl.classList.toggle('is-hidden', mode !== 'residenceAge');
  }

  public setClippingConfig(
    config: ClippingConfig,
    bounds?: DomainBounds3D
  ): void {
    this.clippingConfig = { ...config };
    if (bounds) {
      this.clippingBounds = { ...bounds };
    }
    this.syncClippingControls();
  }

  public setClippingBounds(bounds: DomainBounds3D): void {
    this.clippingBounds = { ...bounds };
    this.syncClippingControls();
  }

  public setCustomMeshInfo(info: CustomMeshInfo | null): void {
    this.currentMeshInfo = info;
    if (this.modelGuideEl) {
      this.modelGuideEl.classList.toggle('is-hidden', Boolean(info));
    }
    if (!info) {
      this.customMeshCardEl.classList.add('is-hidden');
      this.presetButtons.delete('custom-3mf');
      this.customMeshBadgeBtn.classList.remove('is-active');
      this.customMeshBadgeBtn.setAttribute('aria-pressed', 'false');
      this.refreshAllLengthDisplays();
      this.refreshValidationWarnings();
      return;
    }

    this.presetButtons.set('custom-3mf', this.customMeshBadgeBtn);
    this.customMeshCardEl.classList.remove('is-hidden');
    this.customMeshNameEl.textContent = info.name;
    this.customMeshMetaEl.textContent = `${info.triangleCount.toLocaleString()} tris`;
    this.refreshValidationWarnings();
    this.zUpToggleInput.checked = info.zUpToYUp;
    this.addFloorToggleInput.checked = info.addFloor;
    const scaleMode: MeshScaleMode =
      info.scaleMode ?? (info.legacyUnitFallback ? 'auto' : 'real-mm');
    const unitConv: MeshUnitConversion =
      info.unitConversion ??
      (scaleMode === 'real-mm' && !info.legacyUnitFallback
        ? '1000mm-per-m'
        : '100mm-per-unit');
    this.preserveOriginToggleInput.checked = Boolean(info.preserveOrigin);
    if (this.meshReferenceMaxMmInputEl && info.referenceMaxMm && document.activeElement !== this.meshReferenceMaxMmInputEl) {
      this.meshReferenceMaxMmInputEl.value = String(Number(info.referenceMaxMm.toFixed(1)));
    }
    this.updateActiveButtons(this.meshScaleModeButtons, scaleMode);
    this.updateActiveButtons(this.meshUnitButtons, unitConv);
    this.realScaleSubPanelEl.classList.toggle('is-hidden', scaleMode !== 'real-mm');
    this.meshScaleInput.value = info.scale.toFixed(2);
    this.meshScaleValueEl.textContent = `${info.scale.toFixed(2)}x`;
    this.updateActiveButtons(this.spawnerLocButtons, info.spawnerLocation);
    this.updateActiveButtons(this.presetButtons, this.params.presetId);
    this.refreshAllLengthDisplays();
  }

  public setError(message: string | null): void {
    if (!message) {
      this.errorBannerEl.classList.add('is-hidden');
      this.errorTextEl.textContent = '';
      return;
    }
    this.errorTextEl.textContent = message;
    this.errorBannerEl.classList.remove('is-hidden');
  }

  private getActiveDomainBounds(): DomainBounds3D {
    if (this.params.presetId === 'custom-3mf' && this.currentMeshInfo?.bounds) {
      return this.currentMeshInfo.bounds;
    }
    return this.clippingBounds;
  }

  private getActiveScaleRef(): number {
    const b = this.getActiveDomainBounds();
    const maxSpan = Math.max(
      1e-4,
      b.maxX - b.minX,
      b.maxY - b.minY,
      b.maxZ - b.minZ
    );
    return Math.min(1.0, Math.max(0.005, maxSpan / 7.2));
  }

  public getDefaultSpawnTemplate(): { quantity: number; radius: number; rate: number } {
    const scaleRef = this.getActiveScaleRef();
    const scaledRadius = Math.max(0.005, Math.min(3.0, Number((0.65 * scaleRef).toFixed(4))));
    return {
      quantity: this.defaultPlaceQuantity,
      radius: scaledRadius,
      rate: this.params.inflowRate > 0 ? Math.round(this.params.inflowRate) : 180,
    };
  }

  public setSpawnPoints(points: readonly SpawnPoint3D[], selectedId?: string | null): void {
    this.spawnPoints = points.map((p) => ({
      ...p,
      ...(p.initialVelocity
        ? {
            initialVelocity: [
              p.initialVelocity[0],
              p.initialVelocity[1],
              p.initialVelocity[2],
            ] as [number, number, number],
          }
        : {}),
    }));
    if (selectedId !== undefined) {
      this.selectedSpawnPointId = selectedId;
    } else if (
      this.selectedSpawnPointId &&
      !this.spawnPoints.some((p) => p.id === this.selectedSpawnPointId)
    ) {
      this.selectedSpawnPointId = null;
    }
    this.renderSpawnPointsList();
  }

  public updateSpawnPointProgress(points: readonly SpawnPoint3D[]): void {
    const byId = new Map<string, SpawnPoint3D>();
    for (const p of points) {
      byId.set(p.id, p);
    }
    for (let i = 0; i < this.spawnPoints.length; i++) {
      const local = this.spawnPoints[i];
      const live = byId.get(local.id);
      if (live) {
        local.emitted = live.emitted;
      }
      const ref = this.spawnPointCardRefs[i];
      if (ref && ref.id === local.id) {
        const nextText = formatSpawnProgress(local);
        if (ref.progressEl.textContent !== nextText) {
          ref.progressEl.textContent = nextText;
        }
        const isComplete = local.quantity > 0 && local.emitted >= local.quantity;
        ref.progressEl.classList.toggle('is-complete', isComplete);
      }
    }
  }

  public setZones(zones: readonly RegionZone3D[], selectedZoneId?: string | null): void {
    this.zones = zones.map((z) => ({ ...z }));
    if (selectedZoneId !== undefined) {
      this.selectedZoneId = selectedZoneId;
    } else if (
      this.selectedZoneId &&
      !this.zones.some((z) => z.id === this.selectedZoneId)
    ) {
      this.selectedZoneId = null;
    }
    this.renderZonesList();
    if (this.lastCppStatusMsg) {
      updateResultsDashboard(this.resultsFourWayEls, this.lastCppStatusMsg, this.zones);
    }
  }

  public updateZoneStats(zones: readonly RegionZone3D[], totalParticles = 0): void {
    this.lastTotalParticles = totalParticles;
    const byId = new Map<string, RegionZone3D>();
    for (const z of zones) {
      byId.set(z.id, z);
    }
    for (let i = 0; i < this.zones.length; i++) {
      const local = this.zones[i];
      const live = byId.get(local.id);
      if (live) {
        local.insideCount = live.insideCount;
        local.packingFraction = live.packingFraction;
        local.porosity = live.porosity;
        local.isSelfSealed = live.isSelfSealed;
        local.insideMass = live.insideMass;
        local.entryMassRate = live.entryMassRate;
        local.exitMassRate = live.exitMassRate;
        local.insideTypeCounts = live.insideTypeCounts;
        if (live.selfSealThreshold !== undefined) {
          local.selfSealThreshold = live.selfSealThreshold;
        }
        local.rtd = live.rtd;
      }
      const ref = this.zoneCardRefs[i];
      if (ref && ref.id === local.id) {
        const isSealed = Boolean(local.isSelfSealed);
        const nextSealText = isSealed ? 'SEALED' : 'OPEN';
        if (ref.sealBadgeEl.textContent !== nextSealText) {
          ref.sealBadgeEl.textContent = nextSealText;
        }
        ref.sealBadgeEl.classList.toggle('seal-badge--sealed', isSealed);
        ref.sealBadgeEl.classList.toggle('seal-badge--open', !isSealed);

        const pct = totalParticles > 0 ? (local.insideCount / totalParticles) * 100 : 0;
        const clampedPct = Math.min(100, Math.max(0, pct));
        const insideText = `現在: ${local.insideCount.toLocaleString()} 個`;
        if (ref.insideEl.textContent !== insideText) {
          ref.insideEl.textContent = insideText;
        }
        const pctText = `割合 ${pct.toFixed(1)}%`;
        if (ref.pctEl.textContent !== pctText) {
          ref.pctEl.textContent = pctText;
        }
        ref.barFillEl.style.width = `${clampedPct.toFixed(1)}%`;

        const packingText = formatZonePackingSummary(local);
        if (ref.packingEl.textContent !== packingText) {
          ref.packingEl.textContent = packingText;
        }

        const rtdText = formatRtdZoneSummary(local);
        if (ref.rtdMeanEl.textContent !== rtdText.meanLine) {
          ref.rtdMeanEl.textContent = rtdText.meanLine;
        }
        if (ref.rtdDetailEl.textContent !== rtdText.detailLine) {
          ref.rtdDetailEl.textContent = rtdText.detailLine;
        }
      }
    }
  }

  public setCollapsed(collapsed: boolean): void {
    this.panelEl.classList.toggle('is-collapsed', collapsed);
    this.openFabEl.classList.toggle('is-hidden', !collapsed);
  }

  public dispose(): void {
    this.openFabEl.remove();
    this.panelEl.remove();
  }

  private computeCustomMeshRotRadius(): number {
    const info = this.currentMeshInfo;
    const mode = this.params.meshMotionMode;
    const rotParts =
      info?.parts?.filter((p) => p.role === 'rotating') ?? [];
    if (rotParts.length > 0) {
      let exactMaxR = 0;
      for (const p of rotParts) {
        const axisR =
          mode === 'rotate-x'
            ? p.rotRadiusX
            : mode === 'rotate-y'
              ? p.rotRadiusY
              : p.rotRadiusZ;
        if (axisR !== undefined && axisR > exactMaxR) {
          exactMaxR = axisR;
        }
      }
      if (exactMaxR > 1e-4) {
        return Math.max(0.05, exactMaxR);
      }
    }
    let b = info?.bounds;
    if (rotParts.length > 0) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const p of rotParts) {
        minX = Math.min(minX, p.bounds.minX);
        maxX = Math.max(maxX, p.bounds.maxX);
        minY = Math.min(minY, p.bounds.minY);
        maxY = Math.max(maxY, p.bounds.maxY);
        minZ = Math.min(minZ, p.bounds.minZ);
        maxZ = Math.max(maxZ, p.bounds.maxZ);
      }
      b = { minX, maxX, minY, maxY, minZ, maxZ };
    }
    if (!b) return 2.4;
    const rx = Math.max(Math.abs(b.minX), Math.abs(b.maxX));
    const ry = Math.max(Math.abs(b.minY), Math.abs(b.maxY));
    const rz = Math.max(Math.abs(b.minZ), Math.abs(b.maxZ));
    if (mode === 'rotate-x') return Math.max(0.05, Math.max(ry, rz));
    if (mode === 'rotate-y') return Math.max(0.05, Math.max(rx, rz));
    return Math.max(0.05, Math.max(rx, ry));
  }

  private formatFroudeReadout(omega: number, radiusSim: number, metersPerSimUnit = 1): string {
    const g = Math.max(1e-4, this.params.gravity);
    const absW = Math.abs(omega);
    const rpm = (absW * 60) / (2 * Math.PI);
    const fr = (absW * absW * radiusSim) / g;
    const critPct = Math.sqrt(Math.max(0, fr)) * 100;
    let regime = '静止';
    if (absW > 1e-4) {
      if (fr < 1e-4) regime = 'スランピング (Slumping)';
      else if (fr < 0.01) regime = '転動 (Rolling)';
      else if (fr < 0.3) regime = 'カスケード (Cascading)';
      else if (fr < 1.0) regime = 'カタラクティング (Cataracting)';
      else regime = '遠心固着 (Centrifuging)';
    }
    const periodText = rpm > 1e-4 ? ` · T=${(60 / rpm).toFixed(2)}s` : '';
    return `フルード数 Fr = ${fr.toFixed(4)} · ${rpm.toFixed(1)} rpm${periodText} (臨界比 ${critPct.toFixed(1)}%, R=${formatLengthCompact(radiusSim, this.lengthUnit, false, metersPerSimUnit)}) [${regime}]`;
  }

  private updateFroudeReadouts(): void {
    const scale = this.getEffectiveMetersPerSimUnit();
    if (this.meshFroudeReadoutEl) {
      const mode = this.params.meshMotionMode;
      if (mode === 'rotate-x' || mode === 'rotate-y' || mode === 'rotate-z') {
        const r = this.computeCustomMeshRotRadius();
        this.meshFroudeReadoutEl.textContent = this.formatFroudeReadout(
          this.params.meshMotionSpeed,
          r,
          scale
        );
      } else {
        this.meshFroudeReadoutEl.textContent = 'フルード数 Fr = 0.0000 · 0.0 rpm [静止]';
      }
    }
  }

  private renderCustomMeshDimensionsAndParts(info: CustomMeshInfo): void {
    if (info.rawBounds && info.bounds) {
      const scale = info.metersPerSimUnit && info.metersPerSimUnit > 0 ? info.metersPerSimUnit : 1;
      const bw = Math.max(0, info.bounds.maxX - info.bounds.minX);
      const bh = Math.max(0, info.bounds.maxY - info.bounds.minY);
      const bd = Math.max(0, info.bounds.maxZ - info.bounds.minZ);
      const sw = formatLengthValue(bw, this.lengthUnit, false, scale);
      const sh = formatLengthValue(bh, this.lengthUnit, false, scale);
      const sd = formatLengthValue(bd, this.lengthUnit, false, scale);
      const mmW = formatLengthValue(bw, 'mm', false, scale);
      const mmH = formatLengthValue(bh, 'mm', false, scale);
      const mmD = formatLengthValue(bd, 'mm', false, scale);
      const effDiameterSim = this.getPrimaryParticleRadiusMeters() * 2;
      const maxModelSpanSim = Math.max(1e-6, bw, bh, bd);
      const ratioLD = maxModelSpanSim / Math.max(1e-6, effDiameterSim);
      const effDText = formatLengthCompact(effDiameterSim, this.lengthUnit, true, scale);
      const effDmm = formatLengthValue(effDiameterSim, 'mm', true, scale);
      const mmPerUnit = info.mmPerUnit ?? info.mmPerSimUnit ?? scale * 1000;
      this.meshDimensionsInfoEl.textContent = `物理寸法: ${mmW}×${mmH}×${mmD} mm (${(bw * scale).toFixed(3)}×${(bh * scale).toFixed(3)}×${(bd * scale).toFixed(3)} m) · 内部寸法: ${bw.toFixed(3)}×${bh.toFixed(3)}×${bd.toFixed(3)} 単位 (${sw}×${sh}×${sd} ${this.lengthUnit}) · 実効粒径 φ${effDmm} mm (φ${effDText}, モデル/粒径比 L/d = ${ratioLD.toFixed(1)}倍) · ${info.scaleMode ?? 'real-mm'} / ${info.unitConversion ?? '-'} / ${mmPerUnit.toFixed(mmPerUnit >= 100 ? 0 : 2)} mm/単位`;
      const isSi =
        (info.scaleMode ?? 'real-mm') === 'real-mm' &&
        Math.abs(mmPerUnit - 1000) < 1e-6;
      const warnings: string[] = [];
      if (info.legacyUnitFallback) {
        warnings.push(
          '旧形式ファイルのため旧スケールで読み込みました。実寸で再計算する場合は real-mm (1000mm=1m) に切り替えてください。'
        );
      }
      if (!isSi) {
        warnings.push(
          '非実寸スケールです。重力・フルード数が実機と一致しません（可視化・デモ用途向け）。実機比較には real-mm + 1000mm=1m を使ってください。'
        );
      }
      this.meshUnitWarningEl.textContent = warnings.join(' ');
      this.meshUnitWarningEl.classList.toggle('is-hidden', warnings.length === 0);
    } else {
      this.meshDimensionsInfoEl.textContent = '';
      this.meshUnitWarningEl.textContent = '';
      this.meshUnitWarningEl.classList.add('is-hidden');
    }

    this.meshPartsListEl.replaceChildren();
    const parts = info.parts ?? [];
    for (const part of parts) {
      const row = document.createElement('div');
      row.className = 'spawn-order-row';
      row.style.marginTop = '4px';
      row.style.gap = '6px';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'mono-num';
      nameSpan.style.fontSize = '11px';
      nameSpan.style.flex = '1';
      nameSpan.style.overflow = 'hidden';
      nameSpan.style.textOverflow = 'ellipsis';
      nameSpan.style.whiteSpace = 'nowrap';
      nameSpan.title = `${part.name} (${part.triangleCount.toLocaleString()} tris)`;
      nameSpan.textContent = `${part.name} (${part.triangleCount.toLocaleString()})`;

      const roleBtn = document.createElement('button');
      roleBtn.type = 'button';
      const isStat = part.role === 'stationary';
      roleBtn.className = `spawn-mini-btn ${isStat ? '' : 'is-active'}`;
      roleBtn.style.minWidth = '84px';
      roleBtn.style.borderColor = isStat ? '#fbbf24' : '#38bdf8';
      roleBtn.style.color = isStat ? '#fcd34d' : '#7dd3fc';
      roleBtn.textContent = isStat ? '静止パーツ' : '回転パーツ';
      roleBtn.title = 'クリックして回転駆動パーツ / 静止固定パーツを切り替え';
      roleBtn.addEventListener('click', () => {
        const nextRoles: Record<string, CustomMeshPartRole> = {};
        for (const p of parts) {
          nextRoles[p.id] =
            p.id === part.id
              ? p.role === 'stationary'
                ? 'rotating'
                : 'stationary'
              : p.role;
        }
        this.callbacks.onCustomMeshConfigChange({ partRoles: nextRoles });
      });

      // Wall material assignment (materialId = index into wallMaterials)
      const wallMaterials = this.params.interactionMatrix.wallMaterials ?? [];
      const currentMaterialId = Math.max(0, Math.round(part.materialId ?? 0));
      const materialSelect = document.createElement('select');
      materialSelect.className = 'spawn-num-input mono-num';
      materialSelect.style.width = '118px';
      materialSelect.style.flex = 'none';
      materialSelect.title =
        '壁材 (materialId): STEP 3「壁材別 物性」の番号をこのパーツへ割り当て';
      materialSelect.setAttribute('aria-label', `${part.name} の壁材`);
      if (wallMaterials.length === 0) {
        const opt = document.createElement('option');
        opt.value = String(currentMaterialId);
        opt.textContent =
          currentMaterialId === 0
            ? '壁材 #0 (共通)'
            : `壁材 #${currentMaterialId} (未定義)`;
        materialSelect.append(opt);
        if (currentMaterialId > 0) {
          // Allow fixing an undefined assignment back to the shared wall pair
          const zeroOpt = document.createElement('option');
          zeroOpt.value = '0';
          zeroOpt.textContent = '壁材 #0 (共通)';
          materialSelect.append(zeroOpt);
        } else {
          // No wall materials defined yet: assignment is meaningless
          materialSelect.disabled = true;
          materialSelect.title =
            '壁材 (materialId): STEP 3 で壁材を追加すると割り当てできます';
        }
      } else {
        wallMaterials.forEach((wm, idx) => {
          const opt = document.createElement('option');
          opt.value = String(idx);
          opt.textContent = `#${idx} ${wm.label}`;
          materialSelect.append(opt);
        });
        if (currentMaterialId >= wallMaterials.length) {
          const opt = document.createElement('option');
          opt.value = String(currentMaterialId);
          opt.textContent = `#${currentMaterialId} (未定義)`;
          materialSelect.append(opt);
        }
      }
      materialSelect.value = String(currentMaterialId);
      materialSelect.addEventListener('change', () => {
        const nextMaterials: Record<string, number> = {};
        for (const q of parts) {
          nextMaterials[q.id] =
            q.id === part.id
              ? Math.max(0, Math.round(Number(materialSelect.value) || 0))
              : Math.max(0, Math.round(q.materialId ?? 0));
        }
        this.callbacks.onCustomMeshConfigChange({
          partMaterials: nextMaterials,
        });
      });

      row.append(nameSpan, materialSelect, roleBtn);

      if (part.id.startsWith('extra-')) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'spawn-mini-btn spawn-mini-btn--delete';
        delBtn.textContent = '×';
        delBtn.title = '追加したパーツを削除';
        delBtn.addEventListener('click', () => {
          this.callbacks.onRemoveExtraMeshPart?.(part.id);
        });
        row.append(delBtn);
      }

      this.meshPartsListEl.append(row);
    }
  }

  private syncMeshMotionControls(): void {
    const mode = this.params.meshMotionMode;
    this.updateActiveButtons(this.meshMotionButtons, mode);

    const isNone = mode === 'none';
    const rpm = Math.max(-120, Math.min(120, (this.params.meshMotionSpeed * 60) / (2 * Math.PI)));
    this.motionSpeedLabelEl.textContent = '回転数 [rpm]';
    this.motionSpeedInput.min = '-120';
    this.motionSpeedInput.max = '120';
    this.motionSpeedInput.step = '0.5';
    this.motionSpeedInput.disabled = isNone;
    this.motionSpeedInput.value = rpm.toFixed(1);
    this.motionSpeedValueEl.textContent = isNone
      ? '静止'
      : `${rpm >= 0 ? '+' : ''}${rpm.toFixed(1)} rpm`;
    this.motionSpeedRowEl.classList.toggle('is-disabled', isNone);
    this.updateFroudeReadouts();
  }

  private createOpenFab(): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'control-toggle-fab glass-panel is-hidden';
    btn.innerHTML = `${iconSvg('sliders')}<span>Controls</span>`;
    btn.addEventListener('click', () => this.setCollapsed(false));
    return btn;
  }

  private createHeader(): {
    headerEl: HTMLElement;
    leftDragHintEl: HTMLSpanElement;
  } {
    const headerEl = document.createElement('header');
    headerEl.className = 'panel-header';

    const topRow = document.createElement('div');
    topRow.className = 'panel-header-top';

    const titleWrap = document.createElement('div');
    const title = document.createElement('h1');
    title.className = 'panel-title';
    title.textContent = 'DEM Powder Flow 3D';

    const subtitleRow = document.createElement('div');
    subtitleRow.className = 'panel-subtitle-row';

    const subtitle = document.createElement('span');
    subtitle.className = 'panel-subtitle';
    subtitle.textContent = '3D DEM Workbench';

    const dragChip = document.createElement('span');
    dragChip.className = 'panel-drag-chip';
    const dragKey = document.createElement('span');
    dragKey.className = 'hint-key';
    dragKey.textContent = '左ドラッグ';
    const dragActionEl = document.createElement('span');
    dragActionEl.className = 'hint-action';
    dragActionEl.textContent = TOOL_MODE_HINT_LABELS[this.toolMode];
    dragChip.append(dragKey, dragActionEl);

    subtitleRow.append(subtitle, dragChip);
    titleWrap.append(title, subtitleRow);

    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'panel-collapse-btn';
    collapseBtn.title = 'パネルを折りたたむ';
    collapseBtn.setAttribute('aria-label', 'Collapse control panel');
    collapseBtn.innerHTML = iconSvg('chevron-right');
    collapseBtn.addEventListener('click', () => this.setCollapsed(true));

    topRow.append(titleWrap, collapseBtn);
    headerEl.append(topRow);
    return { headerEl, leftDragHintEl: dragActionEl };
  }

  private createShortcutsGuideSection(): HTMLElement {
    const section = document.createElement('section');
    section.className = 'panel-section';

    const label = document.createElement('div');
    label.className = 'section-label';
    label.textContent = '操作ガイド · Mouse & Keys';

    const hintsGrid = document.createElement('div');
    hintsGrid.className = 'hints-grid';

    hintsGrid.append(
      createHintItem('左ドラッグ', '視点回転 (カメラ) / 配置').itemEl,
      createHintItem('右ドラッグ', '視点パン (平行移動)').itemEl,
      createHintItem('ホイール', 'ズーム拡大 / 縮小').itemEl,
      createHintItem('Keys 1–3', '操作ツール切替').itemEl,
      createHintItem('Space', '再生 / 一時停止').itemEl
    );

    section.append(label, hintsGrid);
    return section;
  }

  private syncHeaderLegendChips(): void {
    this.legendRowEl.replaceChildren();
    for (const t of this.params.particleTypes) {
      if (!t.enabled) continue;
      const chip = createLegendChip(t.label, '', zoneColorHexToCss(t.colorHex));
      this.legendRowEl.append(chip);
    }
  }

  private createPresetSection(tooltips: ReadonlyMap<PresetId, string>): {
    section: HTMLElement;
    customMeshCardEl: HTMLDivElement;
    customMeshBadgeBtn: HTMLButtonElement;
    customMeshNameEl: HTMLSpanElement;
    customMeshMetaEl: HTMLSpanElement;
    zUpToggleInput: HTMLInputElement;
    addFloorToggleInput: HTMLInputElement;
    preserveOriginToggleInput: HTMLInputElement;
    meshAutoScaleBtnEl: HTMLButtonElement;
    realScaleSubPanelEl: HTMLDivElement;
    meshDimensionsInfoEl: HTMLDivElement;
    meshUnitWarningEl: HTMLDivElement;
    meshPartsListEl: HTMLDivElement;
    meshScaleInput: HTMLInputElement;
    meshScaleValueEl: HTMLSpanElement;
    motionSpeedRowEl: HTMLDivElement;
    motionSpeedLabelEl: HTMLLabelElement;
    motionSpeedInput: HTMLInputElement;
    motionSpeedValueEl: HTMLSpanElement;
    meshFroudeReadoutEl: HTMLDivElement;
    errorBannerEl: HTMLDivElement;
    errorTextEl: HTMLSpanElement;
  } {
    const section = document.createElement('section');
    section.className = 'panel-section';

    const label = document.createElement('div');
    label.className = 'section-label';
    label.textContent = 'プリセット · Preset';

    const group = document.createElement('div');
    group.className = 'segmented-group segmented-group--2';

    for (const option of PRESET_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn';
      btn.textContent = option.label;
      const tip = tooltips.get(option.id);
      if (tip) {
        btn.title = tip;
      }
      btn.addEventListener('click', () => {
        this.params.presetId = option.id;
        this.updateActiveButtons(this.presetButtons, option.id);
        this.callbacks.onPresetChange(option.id);
      });
      this.presetButtons.set(option.id, btn);
      group.append(btn);
    }

    // Hidden file input & Import .3MF / .STL button + drop hint
    const fileInputEl = document.createElement('input');
    fileInputEl.type = 'file';
    fileInputEl.accept = '.3mf,.stl';
    fileInputEl.className = 'sr-only-input';
    fileInputEl.setAttribute('aria-label', 'Import .3MF or .STL 3D mesh file');
    fileInputEl.addEventListener('change', () => {
      const file = fileInputEl.files?.[0];
      fileInputEl.value = '';
      if (file) {
        this.callbacks.onLoad3MFFile(file);
      }
    });

    const importRow = document.createElement('div');
    importRow.className = 'import-3mf-row';

    const importBtn = document.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'tool-btn import-3mf-btn';
    importBtn.title = 'Import .3MF / .STL 3D mesh as DEM boundary';
    importBtn.innerHTML = `${iconSvg('upload')}<span>.3MF / .STL ファイル読み込み</span>`;
    importBtn.addEventListener('click', () => fileInputEl.click());

    const dropHint = document.createElement('span');
    dropHint.className = 'import-3mf-hint';
    dropHint.textContent = 'または画面に .3MF / .STL / .JSON をドロップ';

    importRow.append(fileInputEl, importBtn, dropHint);

    // Error banner (hidden by default)
    const errorBannerEl = document.createElement('div');
    errorBannerEl.className = 'panel-error-banner is-hidden';
    errorBannerEl.setAttribute('role', 'alert');

    const errorTextEl = document.createElement('span');
    errorTextEl.className = 'panel-error-text';

    const errorDismissBtn = document.createElement('button');
    errorDismissBtn.type = 'button';
    errorDismissBtn.className = 'panel-error-dismiss';
    errorDismissBtn.setAttribute('aria-label', 'Dismiss error');
    errorDismissBtn.innerHTML = iconSvg('close');
    errorDismissBtn.addEventListener('click', () => this.setError(null));

    errorBannerEl.append(errorTextEl, errorDismissBtn);

    // Custom .3MF status & options card (hidden until a .3MF is loaded)
    const customMeshCardEl = document.createElement('div');
    customMeshCardEl.className = 'custom-mesh-card is-hidden';

    const customMeshBadgeBtn = document.createElement('button');
    customMeshBadgeBtn.type = 'button';
    customMeshBadgeBtn.className = 'custom-mesh-badge-btn';
    customMeshBadgeBtn.title = 'クリックして読み込み済み .3MF / .STL モデルに切り替え';
    customMeshBadgeBtn.addEventListener('click', () => {
      this.params.presetId = 'custom-3mf';
      this.updateActiveButtons(this.presetButtons, 'custom-3mf');
      this.callbacks.onPresetChange('custom-3mf');
    });

    const badgeLeft = document.createElement('span');
    badgeLeft.className = 'custom-mesh-badge-left';
    badgeLeft.innerHTML = iconSvg('mesh');

    const customMeshNameEl = document.createElement('span');
    customMeshNameEl.className = 'custom-mesh-name';
    customMeshNameEl.textContent = '--';
    badgeLeft.append(customMeshNameEl);

    const customMeshMetaEl = document.createElement('span');
    customMeshMetaEl.className = 'custom-mesh-meta mono-num';
    customMeshMetaEl.textContent = '0 tris';

    customMeshBadgeBtn.append(badgeLeft, customMeshMetaEl);

    // Orientation / floor toggles
    const togglesRow = document.createElement('div');
    togglesRow.className = 'custom-mesh-toggles';

    const zUpToggle = createMeshToggle('Z-up → Y-up 変換', true, (checked) => {
      this.callbacks.onCustomMeshConfigChange({ zUpToYUp: checked });
    });
    const addFloorToggle = createMeshToggle('受け皿床を追加', true, (checked) => {
      this.callbacks.onCustomMeshConfigChange({ addFloor: checked });
    });

    togglesRow.append(zUpToggle.labelEl, addFloorToggle.labelEl);

    // Scale Mode selector: Auto Fit vs Real-Size (mm) Preservation Mode
    const scaleModeHeader = document.createElement('div');
    scaleModeHeader.className = 'section-header-row';
    scaleModeHeader.style.marginTop = '4px';

    const scaleModeSubLabel = document.createElement('div');
    scaleModeSubLabel.className = 'custom-mesh-sublabel';
    scaleModeSubLabel.style.marginTop = '0';
    scaleModeSubLabel.textContent = 'スケールモード · Scale Mode';

    scaleModeHeader.append(scaleModeSubLabel, this.createLengthUnitPill(true));

    const scaleModeGroup = document.createElement('div');
    scaleModeGroup.className = 'segmented-group segmented-group--2';
    const scaleModeOptions: readonly { id: MeshScaleMode; label: string; title: string }[] = [
      {
        id: 'auto',
        label: `自動正規化 (${formatLengthCompact(7.2, this.lengthUnit)})`,
        title: '最大辺を 7.2m に自動フィットして中心配置',
      },
      {
        id: 'real-mm',
        label: '実寸 (mm) スケール維持',
        title: 'CAD実寸比率とアセンブリ原点を維持 (複数パーツの相対位置・実寸mmを保持)',
      },
    ];
    let meshAutoScaleBtnEl!: HTMLButtonElement;
    for (const opt of scaleModeOptions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn';
      btn.textContent = opt.label;
      btn.title = opt.title;
      if (opt.id === 'auto') {
        meshAutoScaleBtnEl = btn;
      }
      btn.addEventListener('click', () => {
        this.updateActiveButtons(this.meshScaleModeButtons, opt.id);
        realScaleSubPanelEl.classList.toggle('is-hidden', opt.id !== 'real-mm');
        this.callbacks.onCustomMeshConfigChange({
          scaleMode: opt.id,
          ...(opt.id === 'real-mm' ? { preserveOrigin: preserveOriginToggle.inputEl.checked } : {}),
        });
      });
      this.meshScaleModeButtons.set(opt.id, btn);
      scaleModeGroup.append(btn);
    }

    // Real-mm unit conversion & CAD origin preservation sub-panel
    const realScaleSubPanelEl = document.createElement('div');
    realScaleSubPanelEl.className = 'is-hidden';
    realScaleSubPanelEl.style.marginTop = '6px';

    const unitGroup = document.createElement('div');
    unitGroup.className = 'segmented-group segmented-group--3';
    const unitOptions: readonly { id: MeshUnitConversion; label: string; title: string }[] = [
      {
        id: '100mm-per-unit',
        label: '100mm=1単位',
        title: 'mm単位CADデータを ×0.01 でシミュ空間へ換算 (例: 480mm → 4.8m)',
      },
      {
        id: '1000mm-per-m',
        label: '1000mm=1m',
        title: 'SI実寸メートル換算 (×0.001)',
      },
      {
        id: 'raw-1to1',
        label: 'CAD値 1:1',
        title: 'CAD頂点座標の数値をそのまま1:1で使用',
      },
    ];
    for (const opt of unitOptions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn';
      btn.textContent = opt.label;
      btn.title = opt.title;
      btn.addEventListener('click', () => {
        this.updateActiveButtons(this.meshUnitButtons, opt.id);
        this.callbacks.onCustomMeshConfigChange({ unitConversion: opt.id });
      });
      this.meshUnitButtons.set(opt.id, btn);
      unitGroup.append(btn);
    }

    const originRow = document.createElement('div');
    originRow.className = 'custom-mesh-toggles custom-mesh-toggles--single';
    originRow.style.marginTop = '4px';
    const preserveOriginToggle = createMeshToggle(
      'CAD原点 (0,0,0) を維持 (回転/静止パーツ位置合わせ)',
      true,
      (checked) => {
        this.callbacks.onCustomMeshConfigChange({ preserveOrigin: checked });
      }
    );
    originRow.append(preserveOriginToggle.labelEl);
    realScaleSubPanelEl.append(unitGroup, originRow);

    // Direct referenceMaxMm calibration row so user can always match real model mm to particle mm
    const refMmRow = document.createElement('div');
    refMmRow.className = 'spawn-default-qty-row';
    refMmRow.style.marginTop = '6px';
    const refMmLabel = document.createElement('label');
    refMmLabel.className = 'spawn-default-qty-label';
    refMmLabel.htmlFor = 'sim-custom-mesh-ref-mm';
    refMmLabel.textContent = 'モデル実寸 最大長 [mm]';
    refMmLabel.title = 'モデルの最大辺の実寸(mm)を指定すると、粒子サイズ(mm)とモデルの比率が実寸通りに自動整合します';
    const refMmInput = document.createElement('input');
    refMmInput.id = 'sim-custom-mesh-ref-mm';
    refMmInput.type = 'number';
    refMmInput.className = 'spawn-num-input spawn-default-qty-input mono-num';
    refMmInput.min = '5';
    refMmInput.max = '50000';
    refMmInput.step = '5';
    refMmInput.value = '720';
    refMmInput.addEventListener('change', () => {
      const parsed = Number(refMmInput.value);
      if (Number.isFinite(parsed) && parsed > 1) {
        this.callbacks.onCustomMeshConfigChange({ referenceMaxMm: parsed });
      }
    });
    this.meshReferenceMaxMmInputEl = refMmInput;
    refMmRow.append(refMmLabel, refMmInput);

    const meshDimensionsInfoEl = document.createElement('div');
    meshDimensionsInfoEl.className = 'mono-num';
    meshDimensionsInfoEl.style.fontSize = '11px';
    meshDimensionsInfoEl.style.color = '#94a3b8';
    meshDimensionsInfoEl.style.marginTop = '4px';

    const meshUnitWarningEl = document.createElement('div');
    meshUnitWarningEl.className = 'validation-banner is-hidden';
    meshUnitWarningEl.style.marginTop = '6px';

    // Mesh scale slider
    const scaleRow = document.createElement('div');
    scaleRow.className = 'slider-row custom-mesh-scale-row';

    const scaleHeader = document.createElement('div');
    scaleHeader.className = 'slider-header';

    const scaleLabel = document.createElement('label');
    scaleLabel.className = 'slider-label';
    scaleLabel.htmlFor = 'sim-custom-mesh-scale';
    scaleLabel.textContent = 'メッシュ倍率';

    const scaleEn = document.createElement('span');
    scaleEn.className = 'slider-label-en';
    scaleEn.textContent = 'Mesh Scale';
    scaleLabel.append(scaleEn);

    const meshScaleValueEl = document.createElement('span');
    meshScaleValueEl.className = 'slider-value mono-num';
    meshScaleValueEl.textContent = '1.00x';

    const meshScaleInput = document.createElement('input');
    meshScaleInput.id = 'sim-custom-mesh-scale';
    meshScaleInput.type = 'range';
    meshScaleInput.className = 'slider-input';
    meshScaleInput.min = '0.4';
    meshScaleInput.max = '2.0';
    meshScaleInput.step = '0.05';
    meshScaleInput.value = '1.00';
    meshScaleInput.addEventListener('input', () => {
      const nextScale = Number(meshScaleInput.value);
      meshScaleValueEl.textContent = `${nextScale.toFixed(2)}x`;
      this.callbacks.onCustomMeshConfigChange({ scale: nextScale });
    });

    scaleHeader.append(scaleLabel, meshScaleValueEl);
    scaleRow.append(scaleHeader, meshScaleInput);

    // Multi-Part Rotor / Stator separation section
    const partsSubLabel = document.createElement('div');
    partsSubLabel.className = 'custom-mesh-sublabel';
    partsSubLabel.textContent =
      'パーツ構成 (回転 / 静止分離 · 壁材割当) · Rotor & Stator Parts';

    const meshPartsListEl = document.createElement('div');
    meshPartsListEl.style.display = 'flex';
    meshPartsListEl.style.flexDirection = 'column';
    meshPartsListEl.style.gap = '2px';

    const extraPartToolbar = document.createElement('div');
    extraPartToolbar.className = 'project-toolbar';
    extraPartToolbar.style.marginTop = '4px';

    const addStaticFileInput = document.createElement('input');
    addStaticFileInput.type = 'file';
    addStaticFileInput.accept = '.3mf,.stl';
    addStaticFileInput.className = 'is-hidden';
    addStaticFileInput.addEventListener('change', () => {
      const file = addStaticFileInput.files?.[0];
      if (file) {
        this.callbacks.onAddExtraMeshPart?.(file, 'stationary');
        addStaticFileInput.value = '';
      }
    });

    const addRotFileInput = document.createElement('input');
    addRotFileInput.type = 'file';
    addRotFileInput.accept = '.3mf,.stl';
    addRotFileInput.className = 'is-hidden';
    addRotFileInput.addEventListener('change', () => {
      const file = addRotFileInput.files?.[0];
      if (file) {
        this.callbacks.onAddExtraMeshPart?.(file, 'rotating');
        addRotFileInput.value = '';
      }
    });

    const addStaticPartBtn = document.createElement('button');
    addStaticPartBtn.type = 'button';
    addStaticPartBtn.className = 'tool-btn';
    addStaticPartBtn.title = '静止固定パーツ (.3mf / .stl) を同一座標系で追加読み込み';
    addStaticPartBtn.textContent = '+ 静止パーツ追加';
    addStaticPartBtn.addEventListener('click', () => addStaticFileInput.click());

    const addRotPartBtn = document.createElement('button');
    addRotPartBtn.type = 'button';
    addRotPartBtn.className = 'tool-btn';
    addRotPartBtn.title = '回転駆動パーツ (.3mf / .stl) を同一座標系で追加読み込み';
    addRotPartBtn.textContent = '+ 回転パーツ追加';
    addRotPartBtn.addEventListener('click', () => addRotFileInput.click());

    extraPartToolbar.append(addStaticPartBtn, addRotPartBtn, addStaticFileInput, addRotFileInput);

    // Spawner location + Fill 300 grains button
    const spawnerSubLabel = document.createElement('div');
    spawnerSubLabel.className = 'custom-mesh-sublabel';
    spawnerSubLabel.textContent = '流入口位置 · Spawner';

    const spawnerActionRow = document.createElement('div');
    spawnerActionRow.className = 'custom-mesh-spawner-row';

    const spawnerLocGroup = document.createElement('div');
    spawnerLocGroup.className = 'segmented-group segmented-group--2';

    for (const option of SPAWNER_LOCATION_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn';
      btn.textContent = option.label;
      btn.addEventListener('click', () => {
        this.updateActiveButtons(this.spawnerLocButtons, option.id);
        this.callbacks.onCustomMeshConfigChange({ spawnerLocation: option.id });
      });
      this.spawnerLocButtons.set(option.id, btn);
      spawnerLocGroup.append(btn);
    }

    spawnerActionRow.append(spawnerLocGroup);

    // Mesh rigid-body motion selector
    const motionSubLabel = document.createElement('div');
    motionSubLabel.className = 'custom-mesh-sublabel';
    motionSubLabel.textContent = 'メッシュの動き · Motion';

    const motionGrid = document.createElement('div');
    motionGrid.className = 'segmented-group mesh-motion-grid';

    for (const option of MESH_MOTION_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn mesh-motion-btn';
      btn.textContent = option.label;
      btn.addEventListener('click', () => {
        const nextMode = option.id;
        let nextSpeed = this.params.meshMotionSpeed;
        if (nextMode !== 'none') {
          const maxOmega = (120 * 2 * Math.PI) / 60;
          nextSpeed = Math.max(-maxOmega, Math.min(maxOmega, nextSpeed));
        }
        this.params = {
          ...this.params,
          meshMotionMode: nextMode,
          meshMotionSpeed: nextSpeed,
        };
        this.syncMeshMotionControls();
        this.syncQuickConditionControls();
        this.refreshValidationWarnings();
        this.callbacks.onParamsChange({ ...this.params });
      });
      this.meshMotionButtons.set(option.id, btn);
      motionGrid.append(btn);
    }

    // Motion speed slider
    const motionSpeedRowEl = document.createElement('div');
    motionSpeedRowEl.className = 'slider-row custom-mesh-scale-row';

    const motionSpeedHeader = document.createElement('div');
    motionSpeedHeader.className = 'slider-header';

    const motionSpeedLabelEl = document.createElement('label');
    motionSpeedLabelEl.className = 'slider-label';
    motionSpeedLabelEl.htmlFor = 'sim-mesh-motion-speed';
    motionSpeedLabelEl.textContent = '回転数 [rpm]';

    const motionSpeedValueEl = document.createElement('span');
    motionSpeedValueEl.className = 'slider-value mono-num';
    motionSpeedValueEl.textContent = '0.0 rpm';

    const motionSpeedInput = document.createElement('input');
    motionSpeedInput.id = 'sim-mesh-motion-speed';
    motionSpeedInput.type = 'range';
    motionSpeedInput.className = 'slider-input';
    motionSpeedInput.min = '-120';
    motionSpeedInput.max = '120';
    motionSpeedInput.step = '0.5';
    motionSpeedInput.value = ((this.params.meshMotionSpeed * 60) / (2 * Math.PI)).toFixed(1);
    motionSpeedInput.addEventListener('input', () => {
      const nextRpm = Number(motionSpeedInput.value);
      const nextOmega = (nextRpm * 2 * Math.PI) / 60;
      this.params = { ...this.params, meshMotionSpeed: nextOmega };
      motionSpeedValueEl.textContent = `${nextRpm >= 0 ? '+' : ''}${nextRpm.toFixed(1)} rpm`;
      this.updateFroudeReadouts();
      this.syncQuickConditionControls();
      this.refreshValidationWarnings();
      this.callbacks.onParamsChange({ ...this.params });
    });

    const meshFroudeReadoutEl = document.createElement('div');
    meshFroudeReadoutEl.className = 'mono-num';
    meshFroudeReadoutEl.style.fontSize = '11px';
    meshFroudeReadoutEl.style.color = '#38bdf8';
    meshFroudeReadoutEl.style.marginTop = '4px';
    meshFroudeReadoutEl.textContent = 'フルード数 Fr = 0.0000 · 0.0 rpm [静止]';

    motionSpeedHeader.append(motionSpeedLabelEl, motionSpeedValueEl);
    motionSpeedRowEl.append(motionSpeedHeader, motionSpeedInput, meshFroudeReadoutEl);

    const optimizeRotaryBtn = document.createElement('button');
    optimizeRotaryBtn.type = 'button';
    optimizeRotaryBtn.className = 'tool-btn project-btn project-btn--save';
    optimizeRotaryBtn.style.marginTop = '8px';
    optimizeRotaryBtn.style.width = '100%';
    optimizeRotaryBtn.title =
      'Z=0中央断面ゲート・Zone#3自己シール領域・同一物性トレーサー粒子(Type B)を自動最適化';
    optimizeRotaryBtn.innerHTML = `${iconSvg('sliders')}<span>2室回転実験に最適化 (Z=0・Zone#3・トレーサー)</span>`;
    optimizeRotaryBtn.addEventListener('click', () => {
      this.callbacks.onOptimizeRotaryExperiment?.();
    });

    customMeshCardEl.append(
      customMeshBadgeBtn,
      togglesRow,
      scaleModeHeader,
      scaleModeGroup,
      realScaleSubPanelEl,
      refMmRow,
      meshDimensionsInfoEl,
      meshUnitWarningEl,
      scaleRow,
      partsSubLabel,
      meshPartsListEl,
      extraPartToolbar,
      spawnerSubLabel,
      spawnerActionRow,
      motionSubLabel,
      motionGrid,
      motionSpeedRowEl,
      optimizeRotaryBtn
    );

    section.append(label, group, importRow, customMeshCardEl);
    return {
      section,
      customMeshCardEl,
      customMeshBadgeBtn,
      customMeshNameEl,
      customMeshMetaEl,
      zUpToggleInput: zUpToggle.inputEl,
      addFloorToggleInput: addFloorToggle.inputEl,
      preserveOriginToggleInput: preserveOriginToggle.inputEl,
      meshAutoScaleBtnEl,
      realScaleSubPanelEl,
      meshDimensionsInfoEl,
      meshUnitWarningEl,
      meshPartsListEl,
      meshScaleInput,
      meshScaleValueEl,
      motionSpeedRowEl,
      motionSpeedLabelEl,
      motionSpeedInput,
      motionSpeedValueEl,
      meshFroudeReadoutEl,
      errorBannerEl,
      errorTextEl,
    };
  }

  private createSpawnPointsSection(): {
    section: HTMLElement;
    countEl: HTMLSpanElement;
    listEl: HTMLDivElement;
  } {
    const section = document.createElement('section');
    section.className = 'panel-section';

    const headerRow = document.createElement('div');
    headerRow.className = 'section-header-row';

    const label = document.createElement('div');
    label.className = 'section-label';
    label.textContent = '粒子発生点 · Spawn Points';

    const countWrap = document.createElement('div');
    countWrap.className = 'section-header-right';

    const countEl = document.createElement('span');
    countEl.className = 'section-shortcut-hint mono-num';
    countEl.textContent = '0 点';

    countWrap.append(this.createLengthUnitPill(true), countEl);
    headerRow.append(label, countWrap);

    // Toolbar: + 発生点追加 & 全点再発生
    const actionsRow = document.createElement('div');
    actionsRow.className = 'spawn-toolbar-row';

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'tool-btn spawn-add-btn';
    addBtn.title = '発生点を追加';
    addBtn.textContent = '+ 発生点追加';
    addBtn.addEventListener('click', () => {
      const tpl = this.getDefaultSpawnTemplate();
      const bounds = this.getActiveDomainBounds();
      const spanX = Math.max(1e-4, bounds.maxX - bounds.minX);
      const spanY = Math.max(1e-4, bounds.maxY - bounds.minY);
      const cx = (bounds.minX + bounds.maxX) * 0.5;
      const cz = (bounds.minZ + bounds.maxZ) * 0.5;
      const defaultY =
        this.params.presetId === 'custom-3mf' && this.currentMeshInfo?.bounds
          ? bounds.maxY + 0.15 * spanY
          : Math.min(bounds.maxY - 0.1 * spanY, bounds.minY + 0.8 * spanY);
      const idx = this.spawnPoints.length;
      const stepX = Math.max(tpl.radius * 1.4, spanX * 0.12);
      const offsetX = idx === 0 ? cx : cx + ((idx % 3) - 1) * stepX;
      const newPoint: SpawnPoint3D = {
        id: `sp-ui-${Date.now().toString(36)}-${this.spawnPointSeq++}`,
        name: `Spawn #${idx + 1}`,
        x: Number(offsetX.toFixed(4)),
        y: Number(defaultY.toFixed(4)),
        z: Number(cz.toFixed(4)),
        radius: tpl.radius,
        quantity: tpl.quantity,
        emitted: 0,
        rate: tpl.rate,
        useGlobalRate: false,
        enabled: true,
      };
      this.spawnPoints.push(newPoint);
      this.selectedSpawnPointId = newPoint.id;
      this.renderSpawnPointsList();
      this.callbacks.onSelectSpawnPoint(newPoint.id);
      this.emitSpawnPointsChange();
    });

    const resetAllBtn = document.createElement('button');
    resetAllBtn.type = 'button';
    resetAllBtn.className = 'tool-btn';
    resetAllBtn.title = 'すべての発生点の発生済みカウントを0にリセット';
    resetAllBtn.textContent = '全点再発生';
    resetAllBtn.addEventListener('click', () => {
      for (const p of this.spawnPoints) {
        p.emitted = 0;
      }
      this.updateSpawnPointProgress(this.spawnPoints);
      this.emitSpawnPointsChange();
    });

    actionsRow.append(addBtn, resetAllBtn);

    // Quick default quantity input row
    const qtyRow = document.createElement('div');
    qtyRow.className = 'spawn-default-qty-row';

    const qtyLabel = document.createElement('label');
    qtyLabel.className = 'spawn-default-qty-label';
    qtyLabel.htmlFor = 'sim-default-place-qty';
    qtyLabel.textContent = '配置時の既定数量';

    const qtyHint = document.createElement('span');
    qtyHint.className = 'spawn-default-qty-hint';
    qtyHint.textContent = '(0 = 無制限)';
    qtyLabel.append(qtyHint);

    const qtyInput = document.createElement('input');
    qtyInput.id = 'sim-default-place-qty';
    qtyInput.type = 'number';
    qtyInput.className = 'spawn-num-input spawn-default-qty-input mono-num';
    qtyInput.min = '0';
    qtyInput.max = '4500';
    qtyInput.step = '10';
    qtyInput.value = String(this.defaultPlaceQuantity);
    qtyInput.addEventListener('change', () => {
      const parsed = Math.round(Number(qtyInput.value));
      const clamped = Number.isFinite(parsed) ? Math.max(0, Math.min(4500, parsed)) : 200;
      this.defaultPlaceQuantity = clamped;
      qtyInput.value = String(clamped);
      this.callbacks.onDefaultPlaceQuantityChange?.(clamped);
    });
    qtyInput.addEventListener('input', () => {
      const parsed = Math.round(Number(qtyInput.value));
      if (Number.isFinite(parsed) && parsed >= 0) {
        const clamped = Math.min(4500, parsed);
        this.defaultPlaceQuantity = clamped;
        this.callbacks.onDefaultPlaceQuantityChange?.(clamped);
      }
    });

    qtyRow.append(qtyLabel, qtyInput);

    // Scrollable cards container
    const listEl = document.createElement('div');
    listEl.className = 'spawn-points-list';

    section.append(headerRow, actionsRow, qtyRow, listEl);
    return { section, countEl, listEl };
  }

  private renderSpawnPointsList(): void {
    this.spawnPointsCountEl.textContent = `${this.spawnPoints.length} 点`;
    this.spawnPointsListEl.replaceChildren();
    this.spawnPointCardRefs = [];

    if (this.spawnPoints.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'spawn-points-empty';
      emptyEl.textContent = '発生点なし（+ 発生点追加 または [4] でクリック配置）';
      this.spawnPointsListEl.append(emptyEl);
      return;
    }

    for (const point of this.spawnPoints) {
      const { cardEl, ref } = this.createSpawnPointCard(point);
      this.spawnPointCardRefs.push(ref);
      this.spawnPointsListEl.append(cardEl);
    }
  }

  private createSpawnPointCard(point: SpawnPoint3D): {
    cardEl: HTMLDivElement;
    ref: SpawnPointCardRef;
  } {
    const cardEl = document.createElement('div');
    cardEl.className = 'spawn-point-card';
    if (point.id === this.selectedSpawnPointId) {
      cardEl.classList.add('is-selected');
    }
    if (!point.enabled) {
      cardEl.classList.add('is-disabled');
    }

    // Header row
    const headerRow = document.createElement('div');
    headerRow.className = 'spawn-card-header';

    const selectBtn = document.createElement('button');
    selectBtn.type = 'button';
    selectBtn.className = 'spawn-card-select-btn';
    selectBtn.title = 'クリックして3Dビュー上で選択強調';
    selectBtn.textContent = point.name || 'Spawn';
    selectBtn.addEventListener('click', () => {
      const nextSelected = this.selectedSpawnPointId === point.id ? null : point.id;
      this.selectedSpawnPointId = nextSelected;
      this.updateSpawnCardSelection();
      this.callbacks.onSelectSpawnPoint(nextSelected);
    });

    const enabledToggle = document.createElement('input');
    enabledToggle.type = 'checkbox';
    enabledToggle.className = 'mesh-toggle-checkbox spawn-card-enable';
    enabledToggle.checked = point.enabled;
    enabledToggle.title = '有効 / 無効';
    enabledToggle.setAttribute('aria-label', `${point.name} enabled`);
    enabledToggle.addEventListener('change', () => {
      point.enabled = enabledToggle.checked;
      cardEl.classList.toggle('is-disabled', !point.enabled);
      this.emitSpawnPointsChange();
    });

    const progressEl = document.createElement('span');
    progressEl.className = 'spawn-card-progress mono-num';
    progressEl.textContent = formatSpawnProgress(point);
    if (point.quantity > 0 && point.emitted >= point.quantity) {
      progressEl.classList.add('is-complete');
    }

    const actionsGroup = document.createElement('div');
    actionsGroup.className = 'spawn-card-actions';

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'spawn-mini-btn';
    resetBtn.title = '発生済みカウントを0にリセット';
    resetBtn.textContent = '再';
    resetBtn.addEventListener('click', () => {
      point.emitted = 0;
      progressEl.textContent = formatSpawnProgress(point);
      progressEl.classList.remove('is-complete');
      this.emitSpawnPointsChange();
    });

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'spawn-mini-btn spawn-mini-btn--delete';
    deleteBtn.title = 'この発生点を削除';
    deleteBtn.setAttribute('aria-label', `Delete ${point.name}`);
    deleteBtn.textContent = '×';
    deleteBtn.addEventListener('click', () => {
      this.spawnPoints = this.spawnPoints.filter((p) => p.id !== point.id);
      if (this.selectedSpawnPointId === point.id) {
        this.selectedSpawnPointId = this.spawnPoints[0]?.id ?? null;
        this.callbacks.onSelectSpawnPoint(this.selectedSpawnPointId);
      }
      this.renderSpawnPointsList();
      this.emitSpawnPointsChange();
    });

    actionsGroup.append(resetBtn, deleteBtn);
    headerRow.append(enabledToggle, selectBtn, progressEl, actionsGroup);

    // 2-row compact numeric fields grid
    const fieldsGrid = document.createElement('div');
    fieldsGrid.className = 'spawn-fields-grid';

    const scaleRef = this.getActiveScaleRef();
    const fineCoords = scaleRef < 0.25;
    const posStepMeters = Math.max(0.001, Number((0.2 * scaleRef).toFixed(4)));
    const radiusStepMeters = Math.max(0.001, Number((0.05 * scaleRef).toFixed(4)));

    const xField = this.createLengthNumField('X', point.x, { stepMeters: posStepMeters, fine: fineCoords }, (val) => {
      point.x = val;
      this.emitSpawnPointsChange();
    });
    const yField = this.createLengthNumField('Y', point.y, { stepMeters: posStepMeters, fine: fineCoords }, (val) => {
      point.y = val;
      this.emitSpawnPointsChange();
    });
    const zField = this.createLengthNumField('Z', point.z, { stepMeters: posStepMeters, fine: fineCoords }, (val) => {
      point.z = val;
      this.emitSpawnPointsChange();
    });

    const radiusField = this.createLengthNumField(
      '半径',
      point.radius,
      { minMeters: 0.002, maxMeters: 3.0, stepMeters: radiusStepMeters, fine: true },
      (val) => {
        point.radius = Math.max(0.002, Math.min(3.0, val));
        this.emitSpawnPointsChange();
      }
    );

    const qtyField = createSpawnNumField(
      '数量',
      point.quantity,
      { min: 0, max: 4500, step: 10, integer: true, title: '0 = 連続 (無制限)' },
      (val) => {
        point.quantity = Math.max(0, Math.min(4500, Math.round(val)));
        progressEl.textContent = formatSpawnProgress(point);
        progressEl.classList.toggle('is-complete', point.quantity > 0 && point.emitted >= point.quantity);
        this.emitSpawnPointsChange();
      }
    );

    const globalRateInputEl = document.createElement('input');
    globalRateInputEl.type = 'checkbox';
    globalRateInputEl.className = 'mesh-toggle-checkbox';
    globalRateInputEl.checked = Boolean(point.useGlobalRate);

    const rateField = createSpawnNumField(
      'レート/s',
      point.rate,
      { min: 0, max: 500, step: 10, integer: true },
      (val) => {
        point.rate = Math.max(0, Math.min(500, Math.round(val)));
        if (point.useGlobalRate) {
          point.useGlobalRate = false;
          globalRateInputEl.checked = false;
          rateField.inputEl.classList.remove('is-dimmed');
        }
        this.emitSpawnPointsChange();
      }
    );
    if (point.useGlobalRate) {
      rateField.inputEl.classList.add('is-dimmed');
    }

    fieldsGrid.append(
      xField.wrapEl,
      yField.wrapEl,
      zField.wrapEl,
      radiusField.wrapEl,
      qtyField.wrapEl,
      rateField.wrapEl
    );

    // Footer: 全体レート連動 + 投入順序 (Random / Layered) + 初速度 [vx, vy, vz] & 拡散角
    const vel = point.initialVelocity ?? [0, -0.8, 0];
    if (!point.initialVelocity) {
      point.initialVelocity = [vel[0], vel[1], vel[2]];
    }
    const spreadDeg = point.spreadAngle ?? 15;
    if (point.spreadAngle === undefined) {
      point.spreadAngle = spreadDeg;
    }

    const typeRow = document.createElement('div');
    typeRow.className = 'spawn-order-row';
    const typeLabel = document.createElement('span');
    typeLabel.className = 'spawn-order-label';
    typeLabel.textContent = '粒子種別';

    const typeGroup = document.createElement('div');
    typeGroup.className = 'segmented-group segmented-group--4 spawn-order-group';
    const typeOptions: readonly { value: -1 | ParticleType; label: string }[] = [
      { value: -1, label: '混合' },
      { value: PARTICLE_TYPE_A, label: 'Type A' },
      { value: PARTICLE_TYPE_B, label: 'Type B' },
      { value: PARTICLE_TYPE_C, label: 'Type C' },
    ];
    const typeBtns = new Map<-1 | ParticleType, HTMLButtonElement>();

    const orderRow = document.createElement('div');
    orderRow.className = 'spawn-order-row';
    const orderLabel = document.createElement('span');
    orderLabel.className = 'spawn-order-label';
    orderLabel.textContent = '投入順序';

    const syncTypeBtns = (selected: -1 | ParticleType): void => {
      for (const [val, btn] of typeBtns.entries()) {
        btn.classList.toggle('is-active', val === selected);
      }
      orderRow.classList.toggle('is-hidden', selected >= 0);
    };

    for (const opt of typeOptions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        point.particleType = opt.value;
        syncTypeBtns(opt.value);
        this.emitSpawnPointsChange();
      });
      typeBtns.set(opt.value, btn);
      typeGroup.append(btn);
    }
    syncTypeBtns(point.particleType ?? -1);
    typeRow.append(typeLabel, typeGroup);

    const orderGroup = document.createElement('div');
    orderGroup.className = 'segmented-group segmented-group--2 spawn-order-group';
    const randBtn = document.createElement('button');
    randBtn.type = 'button';
    randBtn.className = 'segmented-btn';
    randBtn.textContent = 'ランダム';
    const layerBtn = document.createElement('button');
    layerBtn.type = 'button';
    layerBtn.className = 'segmented-btn';
    layerBtn.textContent = '層状 (A→B→C)';
    const syncOrderBtns = (mode: SpawnOrderMode): void => {
      randBtn.classList.toggle('is-active', mode !== 'layered');
      layerBtn.classList.toggle('is-active', mode === 'layered');
    };
    syncOrderBtns(point.spawnOrder ?? 'random');
    randBtn.addEventListener('click', () => {
      point.spawnOrder = 'random';
      syncOrderBtns('random');
      this.emitSpawnPointsChange();
    });
    layerBtn.addEventListener('click', () => {
      point.spawnOrder = 'layered';
      syncOrderBtns('layered');
      this.emitSpawnPointsChange();
    });
    orderGroup.append(randBtn, layerBtn);
    orderRow.append(orderLabel, orderGroup);

    const velGrid = document.createElement('div');
    velGrid.className = 'spawn-vel-grid';
    const vxField = createSpawnNumField('VX', point.initialVelocity[0], { step: 0.2 }, (val) => {
      point.initialVelocity![0] = val;
      this.emitSpawnPointsChange();
    });
    const vyField = createSpawnNumField('VY', point.initialVelocity[1], { step: 0.2 }, (val) => {
      point.initialVelocity![1] = val;
      this.emitSpawnPointsChange();
    });
    const vzField = createSpawnNumField('VZ', point.initialVelocity[2], { step: 0.2 }, (val) => {
      point.initialVelocity![2] = val;
      this.emitSpawnPointsChange();
    });
    const angField = createSpawnNumField(
      '拡散°',
      point.spreadAngle,
      { min: 0, max: 60, step: 5, integer: true },
      (val) => {
        point.spreadAngle = Math.max(0, Math.min(60, val));
        this.emitSpawnPointsChange();
      }
    );
    velGrid.append(vxField.wrapEl, vyField.wrapEl, vzField.wrapEl, angField.wrapEl);

    const footerRow = document.createElement('div');
    footerRow.className = 'spawn-card-footer';

    const globalRateLabel = document.createElement('label');
    globalRateLabel.className = 'spawn-global-rate-toggle';
    globalRateInputEl.addEventListener('change', () => {
      point.useGlobalRate = globalRateInputEl.checked;
      rateField.inputEl.classList.toggle('is-dimmed', point.useGlobalRate);
      this.emitSpawnPointsChange();
    });
    const globalRateText = document.createElement('span');
    globalRateText.textContent = '全体レート連動 (Inflow Rate)';
    globalRateLabel.append(globalRateInputEl, globalRateText);
    footerRow.append(globalRateLabel);

    const detailsBody = document.createElement('div');
    detailsBody.className = 'card-details-body';
    detailsBody.append(fieldsGrid, typeRow, orderRow, velGrid, footerRow);
    cardEl.append(headerRow, detailsBody);

    return {
      cardEl,
      ref: {
        id: point.id,
        cardEl,
        progressEl,
        rateInputEl: rateField.inputEl,
        globalRateInputEl,
      },
    };
  }

  private updateSpawnCardSelection(): void {
    for (const ref of this.spawnPointCardRefs) {
      ref.cardEl.classList.toggle('is-selected', ref.id === this.selectedSpawnPointId);
    }
  }

  private emitSpawnPointsChange(): void {
    this.callbacks.onSpawnPointsChange(
      this.spawnPoints.map((p) => ({
        ...p,
        ...(p.initialVelocity
          ? {
              initialVelocity: [
                p.initialVelocity[0],
                p.initialVelocity[1],
                p.initialVelocity[2],
              ] as [number, number, number],
            }
          : {}),
      }))
    );
  }

  private createZonesSection(): {
    section: HTMLElement;
    countEl: HTMLSpanElement;
    listEl: HTMLDivElement;
  } {
    const section = document.createElement('section');
    section.className = 'panel-section';

    const headerRow = document.createElement('div');
    headerRow.className = 'section-header-row';

    const label = document.createElement('div');
    label.className = 'section-label';
    label.textContent = '計測境界・ラベリング · Zones';

    const countWrap = document.createElement('div');
    countWrap.className = 'section-header-right';

    const countEl = document.createElement('span');
    countEl.className = 'section-shortcut-hint mono-num';
    countEl.textContent = '0 境界';

    countWrap.append(this.createLengthUnitPill(true), countEl);
    headerRow.append(label, countWrap);

    const actionsRow = document.createElement('div');
    actionsRow.className = 'zone-toolbar-row';

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'tool-btn zone-add-btn';
    addBtn.title = '計測境界を追加';
    addBtn.textContent = '+ 境界追加';
    addBtn.addEventListener('click', () => {
      const idx = this.zones.length;
      const colorHex = ZONE_PALETTE_HEX[idx % ZONE_PALETTE_HEX.length];
      const zoneGeom = defaultZoneGeometryForBounds(
        this.getActiveDomainBounds(),
        idx
      );
      const newZone: RegionZone3D = {
        id: `zone-ui-${Date.now().toString(36)}-${this.zoneSeq++}`,
        label: `Zone #${idx + 1}`,
        x: zoneGeom.x,
        y: zoneGeom.y,
        z: zoneGeom.z,
        halfX: zoneGeom.halfX,
        halfY: zoneGeom.halfY,
        halfZ: zoneGeom.halfZ,
        colorHex,
        enabled: true,
        insideCount: 0,
        enteredCount: 0,
        exitedCount: 0,
        entryRate: 0,
        exitRate: 0,
        packingFraction: 0,
        porosity: 1,
        selfSealThreshold: DEFAULT_SELF_SEAL_THRESHOLD,
        isSelfSealed: false,
      };
      this.zones.push(newZone);
      this.selectedZoneId = newZone.id;
      this.renderZonesList();
      this.callbacks.onSelectZone(newZone.id);
      this.emitZonesChange();
    });

    actionsRow.append(addBtn);

    const listEl = document.createElement('div');
    listEl.className = 'spawn-points-list';

    section.append(headerRow, actionsRow, listEl);
    return { section, countEl, listEl };
  }

  private renderZonesList(): void {
    this.zonesCountEl.textContent = `${this.zones.length} 境界`;
    this.zonesListEl.replaceChildren();
    this.zoneCardRefs = [];

    if (this.zones.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'spawn-points-empty';
      emptyEl.textContent = '境界なし（+ 境界追加 または [5] でクリック配置）';
      this.zonesListEl.append(emptyEl);
      return;
    }

    for (const zone of this.zones) {
      const { cardEl, ref } = this.createZoneCard(zone);
      this.zoneCardRefs.push(ref);
      this.zonesListEl.append(cardEl);
    }
  }

  private createZoneCard(zone: RegionZone3D): {
    cardEl: HTMLDivElement;
    ref: ZoneCardRef;
  } {
    const cardEl = document.createElement('div');
    cardEl.className = 'zone-card';
    if (zone.id === this.selectedZoneId) {
      cardEl.classList.add('is-selected');
    }
    if (!zone.enabled) {
      cardEl.classList.add('is-disabled');
    }

    // Header row: swatch dot + editable label + ON/OFF + 3D select + delete
    const headerRow = document.createElement('div');
    headerRow.className = 'zone-card-header';

    const colorDot = document.createElement('span');
    colorDot.className = 'zone-color-dot';
    colorDot.style.backgroundColor = zoneColorHexToCss(zone.colorHex);

    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.className = 'zone-label-input';
    labelInput.value = zone.label;
    labelInput.placeholder = '境界ラベル';
    labelInput.setAttribute('aria-label', 'Zone label');
    labelInput.addEventListener('input', () => {
      zone.label = labelInput.value;
      this.emitZonesChange();
    });
    labelInput.addEventListener('change', () => {
      const trimmed = labelInput.value.trim();
      zone.label = trimmed || 'Zone';
      labelInput.value = zone.label;
      this.emitZonesChange();
    });

    const enabledToggle = document.createElement('input');
    enabledToggle.type = 'checkbox';
    enabledToggle.className = 'mesh-toggle-checkbox';
    enabledToggle.checked = zone.enabled;
    enabledToggle.title = '有効 / 無効';
    enabledToggle.setAttribute('aria-label', `${zone.label} enabled`);
    enabledToggle.addEventListener('change', () => {
      zone.enabled = enabledToggle.checked;
      cardEl.classList.toggle('is-disabled', !zone.enabled);
      this.emitZonesChange();
    });

    const selectBtn = document.createElement('button');
    selectBtn.type = 'button';
    selectBtn.className = 'spawn-mini-btn zone-select-btn';
    selectBtn.title = 'クリックして3Dビュー上でこの境界を強調表示';
    selectBtn.textContent = '3D';
    selectBtn.addEventListener('click', () => {
      const nextSelected = this.selectedZoneId === zone.id ? null : zone.id;
      this.selectedZoneId = nextSelected;
      this.updateZoneCardSelection();
      this.callbacks.onSelectZone(nextSelected);
    });

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'spawn-mini-btn spawn-mini-btn--delete';
    deleteBtn.title = 'この境界を削除';
    deleteBtn.setAttribute('aria-label', `Delete ${zone.label}`);
    deleteBtn.textContent = '×';
    deleteBtn.addEventListener('click', () => {
      this.zones = this.zones.filter((z) => z.id !== zone.id);
      if (this.selectedZoneId === zone.id) {
        this.selectedZoneId = this.zones[0]?.id ?? null;
        this.callbacks.onSelectZone(this.selectedZoneId);
      }
      this.renderZonesList();
      this.emitZonesChange();
    });

    const sealBadgeEl = document.createElement('span');
    const isSealed = Boolean(zone.isSelfSealed);
    sealBadgeEl.className = `seal-badge ${isSealed ? 'seal-badge--sealed' : 'seal-badge--open'}`;
    sealBadgeEl.textContent = isSealed ? 'SEALED' : 'OPEN';
    sealBadgeEl.title = '自己シール判定ステータス (充填率 φ ≧ シール閾値 で SEALED)';

    headerRow.append(colorDot, labelInput, sealBadgeEl, enabledToggle, selectBtn, deleteBtn);

    // Live telemetry bar (current inside count + percentage share + colored proportion bar)
    const cssColor = zoneColorHexToCss(zone.colorHex);
    const pct =
      this.lastTotalParticles > 0 ? (zone.insideCount / this.lastTotalParticles) * 100 : 0;
    const clampedPct = Math.min(100, Math.max(0, pct));

    const telemetryBar = document.createElement('div');
    telemetryBar.className = 'zone-telemetry-bar mono-num';

    const telemetryRow = document.createElement('div');
    telemetryRow.className = 'zone-telemetry-row';

    const insideEl = document.createElement('span');
    insideEl.className = 'zone-telemetry-inside';
    insideEl.textContent = `現在: ${zone.insideCount.toLocaleString()} 個`;

    const pctEl = document.createElement('span');
    pctEl.className = 'zone-telemetry-pct';
    pctEl.textContent = `割合 ${pct.toFixed(1)}%`;

    telemetryRow.append(insideEl, pctEl);

    const barTrackEl = document.createElement('div');
    barTrackEl.className = 'zone-bar-track';

    const barFillEl = document.createElement('div');
    barFillEl.className = 'zone-bar-fill';
    barFillEl.style.backgroundColor = cssColor;
    barFillEl.style.width = `${clampedPct.toFixed(1)}%`;
    barTrackEl.append(barFillEl);

    const packingEl = document.createElement('div');
    packingEl.className = 'zone-packing-line mono-num';
    packingEl.textContent = formatZonePackingSummary(zone);

    telemetryBar.append(telemetryRow, barTrackEl, packingEl);

    const rtdSummaryEl = document.createElement('div');
    rtdSummaryEl.className = 'zone-rtd-summary mono-num';
    const rtdText = formatRtdZoneSummary(zone);
    const rtdMeanEl = document.createElement('div');
    rtdMeanEl.className = 'zone-rtd-mean';
    rtdMeanEl.textContent = rtdText.meanLine;
    const rtdDetailEl = document.createElement('div');
    rtdDetailEl.className = 'zone-rtd-detail';
    rtdDetailEl.textContent = rtdText.detailLine;
    rtdSummaryEl.append(rtdMeanEl, rtdDetailEl);

    // Zone semantic role selector for 4-way self-sealing transport tracking
    const roleRow = document.createElement('div');
    roleRow.className = 'spawn-order-row';
    const roleLabel = document.createElement('span');
    roleLabel.className = 'spawn-order-label';
    roleLabel.textContent = '解析役割';
    const roleGroup = document.createElement('div');
    roleGroup.className = 'segmented-group segmented-group--2 spawn-order-group';
    const roleBtns = new Map<ZoneRole, HTMLButtonElement>();
    const roleOpts: readonly { id: ZoneRole; label: string }[] = [
      { id: 'right-chamber', label: '右室 (供給)' },
      { id: 'mechanism', label: '機構 (シール)' },
      { id: 'left-chamber', label: '左室 (排出)' },
      { id: 'custom', label: 'その他' },
    ];
    const syncRoleButtons = (): void => {
      const activeRole = resolveZoneRole(zone);
      for (const [rid, rb] of roleBtns.entries()) {
        const active = rid === activeRole;
        rb.classList.toggle('is-active', active);
        rb.setAttribute('aria-pressed', String(active));
      }
    };
    for (const ro of roleOpts) {
      const rBtn = document.createElement('button');
      rBtn.type = 'button';
      rBtn.className = 'segmented-btn';
      rBtn.textContent = ro.label;
      rBtn.addEventListener('click', () => {
        zone.role = ro.id;
        syncRoleButtons();
        this.emitZonesChange();
      });
      roleBtns.set(ro.id, rBtn);
      roleGroup.append(rBtn);
    }
    syncRoleButtons();
    roleRow.append(roleLabel, roleGroup);

    // Shape selector row: Box (直方体) vs Cylinder (円筒) + Cylinder Axis (Z/X/Y)
    const shapeRow = document.createElement('div');
    shapeRow.className = 'spawn-order-row';
    const shapeLabel = document.createElement('span');
    shapeLabel.className = 'spawn-order-label';
    shapeLabel.textContent = '形状';

    const shapeGroup = document.createElement('div');
    shapeGroup.className = 'segmented-group segmented-group--2 spawn-order-group';
    const boxBtn = document.createElement('button');
    boxBtn.type = 'button';
    boxBtn.className = 'segmented-btn';
    boxBtn.textContent = '直方体 (Box)';
    const cylBtn = document.createElement('button');
    cylBtn.type = 'button';
    cylBtn.className = 'segmented-btn';
    cylBtn.textContent = '円筒 (Cylinder)';
    shapeGroup.append(boxBtn, cylBtn);
    shapeRow.append(shapeLabel, shapeGroup);

    const cylAxisRow = document.createElement('div');
    cylAxisRow.className = 'spawn-order-row';
    const cylAxisLabel = document.createElement('span');
    cylAxisLabel.className = 'spawn-order-label';
    cylAxisLabel.textContent = '円筒軸';
    const cylAxisGroup = document.createElement('div');
    cylAxisGroup.className = 'segmented-group segmented-group--3 spawn-order-group';
    const axisBtns = new Map<ZoneCylinderAxis, HTMLButtonElement>();
    for (const ax of ['z', 'x', 'y'] as const) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn';
      btn.textContent = ax.toUpperCase() + '軸';
      btn.addEventListener('click', () => {
        zone.axis = ax;
        syncShapeControls();
        this.emitZonesChange();
      });
      axisBtns.set(ax, btn);
      cylAxisGroup.append(btn);
    }
    cylAxisRow.append(cylAxisLabel, cylAxisGroup);

    // Compact 2-row numeric inputs (X, Y, Z / Box: HX, HY, HZ or Cylinder: R, L/2)
    const fieldsGrid = document.createElement('div');
    fieldsGrid.className = 'spawn-fields-grid';

    const xField = this.createLengthNumField('X', zone.x, { stepMeters: 0.2 }, (val) => {
      zone.x = val;
      this.emitZonesChange();
    });
    const yField = this.createLengthNumField('Y', zone.y, { stepMeters: 0.2 }, (val) => {
      zone.y = val;
      this.emitZonesChange();
    });
    const zField = this.createLengthNumField('Z', zone.z, { stepMeters: 0.2 }, (val) => {
      zone.z = val;
      this.emitZonesChange();
    });

    const hxField = this.createLengthNumField('HX', zone.halfX, { minMeters: 0.005, stepMeters: 0.2 }, (val) => {
      zone.halfX = Math.max(0.005, val);
      this.emitZonesChange();
    });
    const hyField = this.createLengthNumField('HY', zone.halfY, { minMeters: 0.005, stepMeters: 0.2 }, (val) => {
      zone.halfY = Math.max(0.005, val);
      this.emitZonesChange();
    });
    const hzField = this.createLengthNumField('HZ', zone.halfZ, { minMeters: 0.005, stepMeters: 0.2 }, (val) => {
      zone.halfZ = Math.max(0.005, val);
      this.emitZonesChange();
    });

    const initRadius = zone.radius ?? Math.max(zone.halfX, zone.halfY);
    const initHalfLen = zone.halfLength ?? zone.halfZ;
    const cylRadiusField = this.createLengthNumField(
      '半径 R',
      initRadius,
      { minMeters: 0.005, stepMeters: 0.1, title: '円筒領域の半径' },
      (val) => {
        const r = Math.max(0.005, val);
        zone.radius = r;
        const ax = zone.axis ?? 'z';
        if (ax === 'z') {
          zone.halfX = r;
          zone.halfY = r;
        } else if (ax === 'x') {
          zone.halfY = r;
          zone.halfZ = r;
        } else {
          zone.halfX = r;
          zone.halfZ = r;
        }
        this.emitZonesChange();
      }
    );
    const cylHalfLenField = this.createLengthNumField(
      '半長 L/2',
      initHalfLen,
      { minMeters: 0.005, stepMeters: 0.1, title: '円筒軸方向の半長 (全長 = 2 × L/2)' },
      (val) => {
        const hl = Math.max(0.005, val);
        zone.halfLength = hl;
        const ax = zone.axis ?? 'z';
        if (ax === 'z') {
          zone.halfZ = hl;
        } else if (ax === 'x') {
          zone.halfX = hl;
        } else {
          zone.halfY = hl;
        }
        this.emitZonesChange();
      }
    );

    const syncShapeControls = (): void => {
      const mode: ZoneShapeMode = zone.shape === 'cylinder' ? 'cylinder' : 'box';
      const isCyl = mode === 'cylinder';
      boxBtn.classList.toggle('is-active', !isCyl);
      cylBtn.classList.toggle('is-active', isCyl);
      cylAxisRow.classList.toggle('is-hidden', !isCyl);
      const ax: ZoneCylinderAxis = zone.axis ?? 'z';
      for (const [k, btn] of axisBtns.entries()) {
        btn.classList.toggle('is-active', k === ax);
      }
      hxField.wrapEl.classList.toggle('is-hidden', isCyl);
      hyField.wrapEl.classList.toggle('is-hidden', isCyl);
      hzField.wrapEl.classList.toggle('is-hidden', isCyl);
      cylRadiusField.wrapEl.classList.toggle('is-hidden', !isCyl);
      cylHalfLenField.wrapEl.classList.toggle('is-hidden', !isCyl);
    };

    boxBtn.addEventListener('click', () => {
      zone.shape = 'box';
      syncShapeControls();
      this.emitZonesChange();
    });
    cylBtn.addEventListener('click', () => {
      zone.shape = 'cylinder';
      zone.axis = zone.axis ?? 'z';
      if (zone.radius === undefined) {
        zone.radius =
          zone.axis === 'x'
            ? Math.max(zone.halfY, zone.halfZ)
            : zone.axis === 'y'
              ? Math.max(zone.halfX, zone.halfZ)
              : Math.max(zone.halfX, zone.halfY);
        cylRadiusField.inputEl.value = String(
          toDisplayLength(zone.radius, this.lengthUnit, false, this.getEffectiveMetersPerSimUnit())
        );
      }
      if (zone.halfLength === undefined) {
        zone.halfLength =
          zone.axis === 'x'
            ? zone.halfX
            : zone.axis === 'y'
              ? zone.halfY
              : zone.halfZ;
        cylHalfLenField.inputEl.value = String(
          toDisplayLength(zone.halfLength, this.lengthUnit, false, this.getEffectiveMetersPerSimUnit())
        );
      }
      syncShapeControls();
      this.emitZonesChange();
    });

    syncShapeControls();

    fieldsGrid.append(
      xField.wrapEl,
      yField.wrapEl,
      zField.wrapEl,
      hxField.wrapEl,
      hyField.wrapEl,
      hzField.wrapEl,
      cylRadiusField.wrapEl,
      cylHalfLenField.wrapEl
    );

    const sealConfigRow = document.createElement('div');
    sealConfigRow.className = 'zone-seal-config-row';
    const initialSealPct = Math.round(
      (zone.selfSealThreshold ?? DEFAULT_SELF_SEAL_THRESHOLD) * 100
    );
    const sealThreshField = createSpawnNumField(
      'シール閾値%',
      initialSealPct,
      { min: 1, max: 95, step: 1, integer: true },
      (val) => {
        const clampedPctVal = Math.min(95, Math.max(1, Math.round(val)));
        zone.selfSealThreshold = clampedPctVal / 100;
        packingEl.textContent = formatZonePackingSummary(zone);
        this.emitZonesChange();
      }
    );
    sealConfigRow.append(sealThreshField.wrapEl);

    const detailsBody = document.createElement('div');
    detailsBody.className = 'card-details-body';
    detailsBody.append(roleRow, shapeRow, cylAxisRow, fieldsGrid, sealConfigRow);

    cardEl.append(
      headerRow,
      telemetryBar,
      rtdSummaryEl,
      detailsBody
    );

    return {
      cardEl,
      ref: {
        id: zone.id,
        cardEl,
        sealBadgeEl,
        insideEl,
        pctEl,
        barFillEl,
        packingEl,
        rtdMeanEl,
        rtdDetailEl,
      },
    };
  }

  private updateZoneCardSelection(): void {
    for (const ref of this.zoneCardRefs) {
      ref.cardEl.classList.toggle('is-selected', ref.id === this.selectedZoneId);
    }
  }

  private emitZonesChange(): void {
    this.callbacks.onZonesChange(this.zones.map((z) => ({ ...z })));
    if (this.lastCppStatusMsg) {
      updateResultsDashboard(this.resultsFourWayEls, this.lastCppStatusMsg, this.zones);
    }
  }

  private createClippingSection(): {
    section: HTMLElement;
    posRowEl: HTMLDivElement;
    posInputEl: HTMLInputElement;
    posValueEl: HTMLSpanElement;
    flipInputEl: HTMLInputElement;
    guideInputEl: HTMLInputElement;
  } {
    const section = document.createElement('section');
    section.className = 'panel-section';

    const headerRow = document.createElement('div');
    headerRow.className = 'section-header-row';

    const label = document.createElement('div');
    label.className = 'section-label';
    label.textContent = '断面クリッピング · Cross-Section';

    headerRow.append(label, this.createLengthUnitPill(true));

    const axisGroup = document.createElement('div');
    axisGroup.className = 'segmented-group segmented-group--4';
    for (const opt of CLIPPING_AXIS_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        if (this.clippingConfig.axis === opt.id) return;
        this.clippingConfig = {
          ...this.clippingConfig,
          axis: opt.id,
          position: this.defaultClipPosition(opt.id),
        };
        this.syncClippingControls();
        this.callbacks.onClippingChange?.({ ...this.clippingConfig });
      });
      this.clippingAxisButtons.set(opt.id, btn);
      axisGroup.append(btn);
    }

    const posRowEl = document.createElement('div');
    posRowEl.className = 'slider-row clipping-pos-row';

    const posHeader = document.createElement('div');
    posHeader.className = 'slider-header';
    const posLabel = document.createElement('label');
    posLabel.className = 'slider-label';
    posLabel.htmlFor = 'sim-clip-position';
    posLabel.textContent = 'スライス位置';
    const posValueEl = document.createElement('span');
    posValueEl.className = 'slider-value mono-num';
    posValueEl.textContent = formatLength(0, this.lengthUnit, false, this.getEffectiveMetersPerSimUnit());
    posHeader.append(posLabel, posValueEl);

    const posInputEl = document.createElement('input');
    posInputEl.id = 'sim-clip-position';
    posInputEl.type = 'range';
    posInputEl.className = 'slider-input';
    posInputEl.step = '0.05';
    posInputEl.addEventListener('input', () => {
      this.clippingConfig = {
        ...this.clippingConfig,
        position: Number(posInputEl.value),
      };
      posValueEl.textContent = formatLength(
        this.clippingConfig.position,
        this.lengthUnit,
        false,
        this.getEffectiveMetersPerSimUnit()
      );
      this.callbacks.onClippingChange?.({ ...this.clippingConfig });
    });

    posRowEl.append(posHeader, posInputEl);

    const togglesRow = document.createElement('div');
    togglesRow.className = 'clipping-toggles-row';

    const flipLabel = document.createElement('label');
    flipLabel.className = 'mesh-toggle-label';
    const flipInputEl = document.createElement('input');
    flipInputEl.type = 'checkbox';
    flipInputEl.className = 'mesh-toggle-checkbox';
    flipInputEl.addEventListener('change', () => {
      this.clippingConfig = {
        ...this.clippingConfig,
        flip: flipInputEl.checked,
      };
      this.callbacks.onClippingChange?.({ ...this.clippingConfig });
    });
    const flipSpan = document.createElement('span');
    flipSpan.textContent = '向き反転 (Flip)';
    flipLabel.append(flipInputEl, flipSpan);

    const guideLabel = document.createElement('label');
    guideLabel.className = 'mesh-toggle-label';
    const guideInputEl = document.createElement('input');
    guideInputEl.type = 'checkbox';
    guideInputEl.className = 'mesh-toggle-checkbox';
    guideInputEl.checked = true;
    guideInputEl.addEventListener('change', () => {
      this.clippingConfig = {
        ...this.clippingConfig,
        showGuide: guideInputEl.checked,
      };
      this.callbacks.onClippingChange?.({ ...this.clippingConfig });
    });
    const guideSpan = document.createElement('span');
    guideSpan.textContent = 'ガイド枠表示';
    guideLabel.append(guideInputEl, guideSpan);

    togglesRow.append(flipLabel, guideLabel);
    section.append(headerRow, axisGroup, posRowEl, togglesRow);

    return {
      section,
      posRowEl,
      posInputEl,
      posValueEl,
      flipInputEl,
      guideInputEl,
    };
  }

  private defaultClipPosition(axis: ClippingAxis): number {
    if (axis === 'x') {
      return Number(((this.clippingBounds.minX + this.clippingBounds.maxX) * 0.5).toFixed(2));
    }
    if (axis === 'y') {
      return Number(((this.clippingBounds.minY + this.clippingBounds.maxY) * 0.5).toFixed(2));
    }
    if (axis === 'z') {
      return Number(((this.clippingBounds.minZ + this.clippingBounds.maxZ) * 0.5).toFixed(2));
    }
    return 0;
  }

  private syncClippingControls(): void {
    const axis = this.clippingConfig.axis;
    this.updateActiveButtons(this.clippingAxisButtons, axis);

    const isOff = axis === 'off';
    let min = -5;
    let max = 5;
    if (axis === 'x') {
      min = this.clippingBounds.minX;
      max = this.clippingBounds.maxX;
    } else if (axis === 'y') {
      min = this.clippingBounds.minY;
      max = this.clippingBounds.maxY;
    } else if (axis === 'z') {
      min = this.clippingBounds.minZ;
      max = this.clippingBounds.maxZ;
    }
    const clampedPos = Math.min(max, Math.max(min, this.clippingConfig.position));
    this.clippingConfig = { ...this.clippingConfig, position: clampedPos };

    this.clipPosInputEl.min = min.toFixed(2);
    this.clipPosInputEl.max = max.toFixed(2);
    this.clipPosInputEl.value = clampedPos.toFixed(2);
    this.clipPosInputEl.disabled = isOff;
    this.clipPosRowEl.classList.toggle('is-disabled', isOff);
    this.clipPosValueEl.textContent = isOff
      ? 'OFF'
      : formatLength(clampedPos, this.lengthUnit, false, this.getEffectiveMetersPerSimUnit());
    this.clipFlipInputEl.checked = this.clippingConfig.flip;
    this.clipFlipInputEl.disabled = isOff;
    this.clipGuideInputEl.checked = this.clippingConfig.showGuide;
    this.clipGuideInputEl.disabled = isOff;
  }

  private emitCurrentParams(): void {
    this.callbacks.onParamsChange({
      ...this.params,
      particleTypes: cloneParticleTypes(this.params.particleTypes),
      interactionMatrix: cloneInteractionMatrix(this.params.interactionMatrix),
    });
  }

  private createParticleTypesSection(): {
    section: HTMLElement;
    enabledInputEl: HTMLInputElement;
    colorInputEl: HTMLInputElement;
    ratioInputEl: HTMLInputElement;
    ratioValueEl: HTMLSpanElement;
    radiusInputEl: HTMLInputElement;
    radiusNumInputEl: HTMLInputElement;
    radiusValueEl: HTMLSpanElement;
    densityInputEl: HTMLInputElement;
    densityValueEl: HTMLSpanElement;
    psdSpreadRowEl: HTMLDivElement;
    psdSpreadLabelEl: HTMLLabelElement;
    psdSpreadInputEl: HTMLInputElement;
    psdSpreadValueEl: HTMLSpanElement;
  } {
    const section = document.createElement('section');
    section.className = 'panel-section';

    const headerRow = document.createElement('div');
    headerRow.className = 'section-header-row';

    const label = document.createElement('div');
    label.className = 'section-label';
    label.textContent = '粒子物性・粒度分布 · Particle Types (A / B / C)';

    headerRow.append(label, this.createLengthUnitPill(true));

    const tabsRow = document.createElement('div');
    tabsRow.className = 'segmented-group segmented-group--3';
    const tabDefs: readonly { type: ParticleType; label: string }[] = [
      { type: PARTICLE_TYPE_A, label: 'Type A' },
      { type: PARTICLE_TYPE_B, label: 'Type B' },
      { type: PARTICLE_TYPE_C, label: 'Type C' },
    ];
    for (const def of tabDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn type-tab-btn';
      const dot = document.createElement('span');
      dot.className = 'type-tab-dot';
      const txt = document.createElement('span');
      txt.textContent = def.label;
      btn.append(dot, txt);
      btn.addEventListener('click', () => {
        this.selectedTypeTab = def.type;
        this.syncParticleTypeControls();
      });
      this.typeTabButtons.set(def.type, btn);
      this.typeTabDots.set(def.type, dot);
      tabsRow.append(btn);
    }

    const cardEl = document.createElement('div');
    cardEl.className = 'type-config-card';

    const topRow = document.createElement('div');
    topRow.className = 'type-config-top-row';

    const enabledLabel = document.createElement('label');
    enabledLabel.className = 'mesh-toggle-label';
    const enabledInputEl = document.createElement('input');
    enabledInputEl.type = 'checkbox';
    enabledInputEl.className = 'mesh-toggle-checkbox';
    enabledInputEl.addEventListener('change', () => {
      const nextTypes = cloneParticleTypes(this.params.particleTypes);
      nextTypes[this.selectedTypeTab].enabled = enabledInputEl.checked;
      // Guarantee at least Type A remains enabled if user disables all
      if (!nextTypes.some((t) => t.enabled)) {
        nextTypes[PARTICLE_TYPE_A].enabled = true;
      }
      this.params = { ...this.params, particleTypes: nextTypes };
      this.syncRatioFromTypes();
      this.syncParticleTypeControls();
      this.syncHeaderLegendChips();
      this.emitCurrentParams();
    });
    const enabledSpan = document.createElement('span');
    enabledSpan.textContent = 'この粒子種を有効化';
    enabledLabel.append(enabledInputEl, enabledSpan);

    const colorWrap = document.createElement('label');
    colorWrap.className = 'type-color-picker-wrap';
    const colorText = document.createElement('span');
    colorText.textContent = '識別色';
    const colorInputEl = document.createElement('input');
    colorInputEl.type = 'color';
    colorInputEl.className = 'type-color-input';
    colorInputEl.addEventListener('input', () => {
      const hex = Number.parseInt(colorInputEl.value.slice(1), 16);
      if (!Number.isFinite(hex)) return;
      const nextTypes = cloneParticleTypes(this.params.particleTypes);
      nextTypes[this.selectedTypeTab].colorHex = hex & 0xffffff;
      this.params = { ...this.params, particleTypes: nextTypes };
      this.syncParticleTypeControls();
      this.syncHeaderLegendChips();
      this.emitCurrentParams();
    });
    colorWrap.append(colorText, colorInputEl);

    topRow.append(enabledLabel, colorWrap);

    const makeTypeSlider = (
      titleJa: string,
      min: string,
      max: string,
      step: string,
      onInput: (val: number) => void
    ): {
      rowEl: HTMLDivElement;
      labelEl: HTMLLabelElement;
      inputEl: HTMLInputElement;
      valueEl: HTMLSpanElement;
    } => {
      const rowEl = document.createElement('div');
      rowEl.className = 'slider-row slider-row--compact';
      const header = document.createElement('div');
      header.className = 'slider-header';
      const labelEl = document.createElement('label');
      labelEl.className = 'slider-label';
      labelEl.textContent = titleJa;
      const valueEl = document.createElement('span');
      valueEl.className = 'slider-value mono-num';
      header.append(labelEl, valueEl);
      const inputEl = document.createElement('input');
      inputEl.type = 'range';
      inputEl.className = 'slider-input';
      inputEl.min = min;
      inputEl.max = max;
      inputEl.step = step;
      inputEl.addEventListener('input', () => onInput(Number(inputEl.value)));
      rowEl.append(header, inputEl);
      return { rowEl, labelEl, inputEl, valueEl };
    };

    const ratioCtrl = makeTypeSlider('混合比ウェイト', '0', '100', '1', (val) => {
      const nextTypes = cloneParticleTypes(this.params.particleTypes);
      nextTypes[this.selectedTypeTab].ratio = val;
      this.params = { ...this.params, particleTypes: nextTypes };
      this.syncRatioFromTypes();
      this.syncParticleTypeControls();
      this.emitCurrentParams();
    });

    const applyNewBaseRadius = (nextRadiusSim: number): void => {
      const clamped = Math.max(
        MIN_PARTICLE_RADIUS,
        Math.min(MAX_PARTICLE_RADIUS, nextRadiusSim)
      );
      const nextTypes = cloneParticleTypes(this.params.particleTypes);
      if (this.syncAllTypeRadii) {
        for (const t of nextTypes) {
          t.baseRadius = clamped;
        }
      } else {
        nextTypes[this.selectedTypeTab].baseRadius = clamped;
      }
      this.params = { ...this.params, particleTypes: nextTypes };
      this.syncParticleTypeControls();
      if (this.currentMeshInfo) {
        this.renderCustomMeshDimensionsAndParts(this.currentMeshInfo);
      }
      this.emitCurrentParams();
    };

    const radiusCtrl = makeTypeSlider(
      '基本半径 r₀',
      '0',
      String(RADIUS_SLIDER_MAX_T),
      '1',
      (sliderPos) => {
        applyNewBaseRadius(sliderPosToRadius(sliderPos));
      }
    );

    const radiusNumInputEl = document.createElement('input');
    radiusNumInputEl.id = 'sim-type-radius-num';
    radiusNumInputEl.type = 'number';
    radiusNumInputEl.className = 'spawn-num-input type-radius-num-input mono-num';
    radiusNumInputEl.setAttribute('aria-label', '基本半径 r₀ 数値入力');
    const commitTypeRadiusNum = (clampToBounds: boolean): void => {
      const raw = Number(radiusNumInputEl.value);
      if (!Number.isFinite(raw)) {
        if (clampToBounds) {
          this.syncParticleTypeControls();
        }
        return;
      }
      const scale = this.getEffectiveMetersPerSimUnit();
      const simRadius = fromDisplayLength(raw, this.lengthUnit, scale);
      if (!clampToBounds && simRadius < MIN_PARTICLE_RADIUS) {
        return;
      }
      applyNewBaseRadius(simRadius);
    };
    radiusNumInputEl.addEventListener('change', () => commitTypeRadiusNum(true));
    radiusNumInputEl.addEventListener('input', () => commitTypeRadiusNum(false));

    const radiusHeader = radiusCtrl.rowEl.querySelector('.slider-header');
    if (radiusHeader) {
      const rightWrap = document.createElement('div');
      rightWrap.className = 'type-radius-right';
      rightWrap.append(radiusNumInputEl, radiusCtrl.valueEl);
      radiusHeader.append(rightWrap);
    }

    // Sync all particle types radius toggle + quick physical diameter (mm) presets
    const radiusToolsRow = document.createElement('div');
    radiusToolsRow.className = 'spawn-order-row';
    radiusToolsRow.style.marginTop = '4px';
    radiusToolsRow.style.flexWrap = 'wrap';
    radiusToolsRow.style.gap = '4px';

    const syncRadiiToggle = createMeshToggle(
      '全粒子種(A/B/C)の粒径を同期',
      this.syncAllTypeRadii,
      (checked) => {
        this.syncAllTypeRadii = checked;
        if (checked) {
          applyNewBaseRadius(this.params.particleTypes[this.selectedTypeTab].baseRadius);
        }
      }
    );
    this.syncAllTypeRadiiInputEl = syncRadiiToggle.inputEl;

    const quickDiamGroup = document.createElement('div');
    quickDiamGroup.style.display = 'flex';
    quickDiamGroup.style.gap = '3px';
    quickDiamGroup.style.marginLeft = 'auto';
    for (const diamMm of [2, 5, 10, 20]) {
      const qBtn = document.createElement('button');
      qBtn.type = 'button';
      qBtn.className = 'spawn-mini-btn mono-num';
      qBtn.textContent = `φ${diamMm}mm`;
      qBtn.title = `実寸直径 φ${diamMm}mm (半径 r₀=${(diamMm * 0.5).toFixed(1)}mm) に設定`;
      qBtn.addEventListener('click', () => {
        const scale = this.getEffectiveMetersPerSimUnit();
        const targetRadiusSim = fromDisplayLength(diamMm * 0.5, 'mm', scale);
        applyNewBaseRadius(targetRadiusSim);
      });
      quickDiamGroup.append(qBtn);
    }
    radiusToolsRow.append(syncRadiiToggle.labelEl, quickDiamGroup);
    radiusCtrl.rowEl.append(radiusToolsRow);

    const densityCtrl = makeTypeSlider('粒子密度 ρ [kg/m³]', '50', '8000', '10', (val) => {
      const nextTypes = cloneParticleTypes(this.params.particleTypes);
      nextTypes[this.selectedTypeTab].density = val;
      if (this.selectedTypeTab === 0) {
        this.siDensityKgM3 = val;
        if (this.cppSiDensityInputEl) this.cppSiDensityInputEl.value = String(val);
      }
      this.params = { ...this.params, particleTypes: nextTypes };
      this.syncParticleTypeControls();
      this.emitCurrentParams();
    });

    const psdLabel = document.createElement('div');
    psdLabel.className = 'custom-mesh-sublabel';
    psdLabel.textContent = '粒度分布 · PSD';

    const psdGroup = document.createElement('div');
    psdGroup.className = 'segmented-group segmented-group--3';
    for (const opt of PSD_MODE_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        const nextTypes = cloneParticleTypes(this.params.particleTypes);
        nextTypes[this.selectedTypeTab].psdMode = opt.id;
        this.params = { ...this.params, particleTypes: nextTypes };
        this.syncParticleTypeControls();
        this.emitCurrentParams();
      });
      this.psdModeButtons.set(opt.id, btn);
      psdGroup.append(btn);
    }

    const psdSpreadCtrl = makeTypeSlider('分布幅 / 標準偏差', '0.02', '0.60', '0.01', (val) => {
      const nextTypes = cloneParticleTypes(this.params.particleTypes);
      const cur = nextTypes[this.selectedTypeTab];
      if (cur.psdMode === 'normal') {
        cur.psdSigma = Math.min(0.4, Math.max(0.02, val));
      } else {
        cur.psdSpread = Math.min(0.6, Math.max(0.0, val));
      }
      this.params = { ...this.params, particleTypes: nextTypes };
      this.syncParticleTypeControls();
      this.emitCurrentParams();
    });

    cardEl.append(
      topRow,
      ratioCtrl.rowEl,
      radiusCtrl.rowEl,
      densityCtrl.rowEl,
      psdLabel,
      psdGroup,
      psdSpreadCtrl.rowEl
    );

    section.append(headerRow, tabsRow, cardEl);
    return {
      section,
      enabledInputEl,
      colorInputEl,
      ratioInputEl: ratioCtrl.inputEl,
      ratioValueEl: ratioCtrl.valueEl,
      radiusInputEl: radiusCtrl.inputEl,
      radiusNumInputEl,
      radiusValueEl: radiusCtrl.valueEl,
      densityInputEl: densityCtrl.inputEl,
      densityValueEl: densityCtrl.valueEl,
      psdSpreadRowEl: psdSpreadCtrl.rowEl,
      psdSpreadLabelEl: psdSpreadCtrl.labelEl,
      psdSpreadInputEl: psdSpreadCtrl.inputEl,
      psdSpreadValueEl: psdSpreadCtrl.valueEl,
    };
  }

  private syncRatioFromTypes(): void {
    const [a, b, c] = this.params.particleTypes;
    const wA = a.enabled ? Math.max(0, a.ratio) : 0;
    const wB = b.enabled ? Math.max(0, b.ratio) : 0;
    const sumAB = wA + wB;
    if (!c.enabled && sumAB > 1e-6) {
      this.params.typeBRatio = wB / sumAB;
    }
  }

  private syncParticleTypeControls(): void {
    for (const [t, btn] of this.typeTabButtons.entries()) {
      const cfg = this.params.particleTypes[t];
      btn.classList.toggle('is-active', t === this.selectedTypeTab);
      btn.classList.toggle('is-type-disabled', !cfg.enabled);
      btn.setAttribute('aria-pressed', String(t === this.selectedTypeTab));
      const dot = this.typeTabDots.get(t);
      if (dot) {
        dot.style.backgroundColor = zoneColorHexToCss(cfg.colorHex);
      }
    }

    const cfg = this.params.particleTypes[this.selectedTypeTab];
    let totalEnabledWeight = 0;
    for (const t of this.params.particleTypes) {
      if (t.enabled) totalEnabledWeight += Math.max(0, t.ratio);
    }
    const pct =
      cfg.enabled && totalEnabledWeight > 1e-6
        ? (Math.max(0, cfg.ratio) / totalEnabledWeight) * 100
        : 0;

    this.typeEnabledInputEl.checked = cfg.enabled;
    this.typeColorInputEl.value = zoneColorHexToCss(cfg.colorHex);
    this.typeRatioInputEl.value = String(Math.round(cfg.ratio));
    this.typeRatioValueEl.textContent = `${Math.round(cfg.ratio)} (${pct.toFixed(0)}%)`;

    const scale = this.getEffectiveMetersPerSimUnit();
    if (this.syncAllTypeRadiiInputEl) {
      this.syncAllTypeRadiiInputEl.checked = this.syncAllTypeRadii;
    }
    this.typeRadiusInputEl.value = String(radiusToSliderPos(cfg.baseRadius));
    this.typeRadiusNumInputEl.min = String(
      toDisplayLength(MIN_PARTICLE_RADIUS, this.lengthUnit, true, scale)
    );
    this.typeRadiusNumInputEl.max = String(
      toDisplayLength(MAX_PARTICLE_RADIUS, this.lengthUnit, true, scale)
    );
    this.typeRadiusNumInputEl.step = String(scaleLengthStep(0.0005, this.lengthUnit, scale));
    if (document.activeElement !== this.typeRadiusNumInputEl) {
      this.typeRadiusNumInputEl.value = String(
        toDisplayLength(cfg.baseRadius, this.lengthUnit, true, scale)
      );
    }
    this.typeRadiusValueEl.textContent = `${this.lengthUnit} (φ${formatLengthCompact(cfg.baseRadius * 2, this.lengthUnit, true, scale)})`;

    this.typeDensityInputEl.value = String(Math.round(cfg.density));
    this.typeDensityValueEl.textContent = `${Math.round(cfg.density)} kg/m³`;

    for (const [mode, btn] of this.psdModeButtons.entries()) {
      const active = mode === cfg.psdMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }

    const isFixed = cfg.psdMode === 'fixed';
    this.psdSpreadRowEl.classList.toggle('is-hidden', isFixed);
    if (!isFixed) {
      if (cfg.psdMode === 'normal') {
        this.psdSpreadLabelEl.textContent = '標準偏差 σ (vs r₀, 0.4–2.0x)';
        this.psdSpreadInputEl.min = '0.02';
        this.psdSpreadInputEl.max = '0.40';
        this.psdSpreadInputEl.value = cfg.psdSigma.toFixed(2);
        this.psdSpreadValueEl.textContent = `σ = ${(cfg.psdSigma * 100).toFixed(0)}%`;
      } else {
        this.psdSpreadLabelEl.textContent = '一様分布幅 ±Spread';
        this.psdSpreadInputEl.min = '0.00';
        this.psdSpreadInputEl.max = '0.60';
        this.psdSpreadInputEl.value = cfg.psdSpread.toFixed(2);
        this.psdSpreadValueEl.textContent = `±${(cfg.psdSpread * 100).toFixed(0)}%`;
      }
    }
  }

  private createInteractionMatrixSection(): {
    section: HTMLElement;
    syncAllInputEl: HTMLInputElement;
    statusPillEl: HTMLSpanElement;
    pairGridEl: HTMLDivElement;
    restitutionInputEl: HTMLInputElement;
    restitutionValueEl: HTMLSpanElement;
    slidingInputEl: HTMLInputElement;
    slidingValueEl: HTMLSpanElement;
    rollingInputEl: HTMLInputElement;
    rollingValueEl: HTMLSpanElement;
    cohesionInputEl: HTMLInputElement;
    cohesionValueEl: HTMLSpanElement;
    rollingStiffnessInputEl: HTMLInputElement;
    rollingStiffnessValueEl: HTMLSpanElement;
    rollingDampingInputEl: HTMLInputElement;
    rollingDampingValueEl: HTMLSpanElement;
    wallMaterialsListEl: HTMLDivElement;
  } {
    const section = document.createElement('section');
    section.className = 'panel-section';

    const headerRow = document.createElement('div');
    headerRow.className = 'section-header-row';
    const label = document.createElement('div');
    label.className = 'section-label';
    label.textContent = '相互作用マトリクス · Interaction Matrix';

    const syncLabel = document.createElement('label');
    syncLabel.className = 'mesh-toggle-label matrix-sync-toggle';
    const syncAllInputEl = document.createElement('input');
    syncAllInputEl.type = 'checkbox';
    syncAllInputEl.className = 'mesh-toggle-checkbox';
    syncAllInputEl.addEventListener('change', () => {
      const nextMatrix = cloneInteractionMatrix(this.params.interactionMatrix);
      nextMatrix.syncAll = syncAllInputEl.checked;
      if (nextMatrix.syncAll) {
        const ref = nextMatrix.pairs[this.selectedPairKey];
        for (const key of ALL_PAIR_KEYS) {
          nextMatrix.pairs[key] = { ...ref };
        }
        this.params.restitution = ref.restitution;
        this.params.friction = ref.slidingFriction;
      }
      this.params = { ...this.params, interactionMatrix: nextMatrix };
      this.syncInteractionMatrixControls();
      this.emitCurrentParams();
    });
    const syncText = document.createElement('span');
    syncText.textContent = '全ペア同期';
    syncLabel.append(syncAllInputEl, syncText);
    headerRow.append(label, syncLabel);

    // Material preset buttons
    const presetRow = document.createElement('div');
    presetRow.className = 'matrix-presets-row';
    for (const opt of MATERIAL_PRESET_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tool-btn matrix-preset-btn';
      btn.title = opt.tooltip;
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        const nextMatrix = createMaterialPresetMatrix(opt.id);
        const keptWallMaterials = cloneWallMaterials(
          this.params.interactionMatrix.wallMaterials
        );
        if (keptWallMaterials) {
          nextMatrix.wallMaterials = keptWallMaterials;
        }
        this.params = {
          ...this.params,
          restitution: nextMatrix.pairs.aa.restitution,
          friction: nextMatrix.pairs.aa.slidingFriction,
          interactionMatrix: nextMatrix,
        };
        this.syncInteractionMatrixControls();
        this.emitCurrentParams();
      });
      presetRow.append(btn);
    }

    // Simplified primary pair selector (Particle-Particle A-A & Particle-Wall A-Wall) + collapsible multi-species pairs
    const pairGridEl = document.createElement('div');
    pairGridEl.className = 'segmented-group segmented-group--2 matrix-pair-grid';

    const extraPairsWrap = document.createElement('div');
    extraPairsWrap.className = 'matrix-extra-pairs is-hidden';
    const extraPairsGrid = document.createElement('div');
    extraPairsGrid.className = 'segmented-group segmented-group--3 matrix-pair-grid';
    extraPairsWrap.append(extraPairsGrid);

    const basicLabels: Partial<Record<InteractionPairKey, string>> = {
      aa: '粒子–粒子 (A–A)',
      aWall: '粒子–壁面 (A–Wall)',
    };

    for (const opt of INTERACTION_PAIR_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn matrix-pair-btn';
      btn.textContent = basicLabels[opt.key] ?? opt.label;
      btn.addEventListener('click', () => {
        this.selectedPairKey = opt.key;
        this.syncInteractionMatrixControls();
      });
      this.pairButtons.set(opt.key, btn);
      if (opt.key === 'aa' || opt.key === 'aWall') {
        pairGridEl.append(btn);
      } else {
        extraPairsGrid.append(btn);
      }
    }

    const toggleExtraPairsBtn = document.createElement('button');
    toggleExtraPairsBtn.type = 'button';
    toggleExtraPairsBtn.className = 'spawn-mini-btn matrix-extra-toggle';
    toggleExtraPairsBtn.textContent = '異種粒子ペア (全9ペア) を展開';
    toggleExtraPairsBtn.addEventListener('click', () => {
      const hidden = extraPairsWrap.classList.toggle('is-hidden');
      toggleExtraPairsBtn.textContent = hidden
        ? '異種粒子ペア (全9ペア) を展開'
        : '異種粒子ペアを閉じる';
    });

    const cardEl = document.createElement('div');
    cardEl.className = 'type-config-card';

    const statusPillEl = document.createElement('span');
    statusPillEl.className = 'matrix-status-pill';
    statusPillEl.textContent = '全9ペア一括適用中';

    const updatePairField = (
      field: keyof PairInteraction,
      val: number
    ): void => {
      const nextMatrix = cloneInteractionMatrix(this.params.interactionMatrix);
      if (nextMatrix.syncAll) {
        for (const key of ALL_PAIR_KEYS) {
          nextMatrix.pairs[key][field] = val;
        }
      } else {
        nextMatrix.pairs[this.selectedPairKey][field] = val;
      }
      this.params = { ...this.params, interactionMatrix: nextMatrix };
      if (nextMatrix.syncAll) {
        if (field === 'restitution') this.params.restitution = val;
        if (field === 'slidingFriction') this.params.friction = val;
      }
      this.syncInteractionMatrixControls();
      this.emitCurrentParams();
    };

    const makeMatSlider = (
      titleJa: string,
      min: string,
      max: string,
      step: string,
      onInput: (val: number) => void
    ): {
      rowEl: HTMLDivElement;
      inputEl: HTMLInputElement;
      valueEl: HTMLSpanElement;
    } => {
      const rowEl = document.createElement('div');
      rowEl.className = 'slider-row slider-row--compact';
      const header = document.createElement('div');
      header.className = 'slider-header';
      const labelEl = document.createElement('label');
      labelEl.className = 'slider-label';
      labelEl.textContent = titleJa;
      const valueEl = document.createElement('span');
      valueEl.className = 'slider-value mono-num';
      header.append(labelEl, valueEl);
      const inputEl = document.createElement('input');
      inputEl.type = 'range';
      inputEl.className = 'slider-input';
      inputEl.min = min;
      inputEl.max = max;
      inputEl.step = step;
      inputEl.addEventListener('input', () => onInput(Number(inputEl.value)));
      rowEl.append(header, inputEl);
      return { rowEl, inputEl, valueEl };
    };

    const eCtrl = makeMatSlider('反発係数 e', '0.05', '0.95', '0.01', (v) =>
      updatePairField('restitution', v)
    );
    const muSCtrl = makeMatSlider('滑り摩擦 μs', '0.00', '1.00', '0.01', (v) =>
      updatePairField('slidingFriction', v)
    );
    const muRCtrl = makeMatSlider('転がり摩擦 μr', '0.00', '0.50', '0.01', (v) =>
      updatePairField('rollingFriction', v)
    );
    const cohCtrl = makeMatSlider('付着力 c (凝集)', '0.00', '5.00', '0.05', (v) =>
      updatePairField('cohesion', v)
    );
    const alphaRCtrl = makeMatSlider(
      'Type C 転がり剛性比 αr',
      '0.00',
      '5.00',
      '0.05',
      (v) => updatePairField('rollingStiffnessRatio', v)
    );
    const etaRCtrl = makeMatSlider(
      'Type C 転がり減衰比 ηr',
      '0.00',
      '1.00',
      '0.01',
      (v) => updatePairField('rollingDampingRatio', v)
    );

    cardEl.append(
      statusPillEl,
      eCtrl.rowEl,
      muSCtrl.rowEl,
      muRCtrl.rowEl,
      alphaRCtrl.rowEl,
      etaRCtrl.rowEl,
      cohCtrl.rowEl
    );

    // Wall-material-specific contact table (wallMaterials)
    const wallHeaderRow = document.createElement('div');
    wallHeaderRow.className = 'section-header-row';
    wallHeaderRow.style.marginTop = '10px';
    const wallLabel = document.createElement('div');
    wallLabel.className = 'section-label';
    wallLabel.textContent = '壁材別 物性 · Wall Materials';
    const addWallBtn = document.createElement('button');
    addWallBtn.type = 'button';
    addWallBtn.className = 'spawn-mini-btn';
    addWallBtn.textContent = '+ 壁材を追加';
    addWallBtn.title =
      '外筒・スクリュー等、部品ごとに摩擦・反発・弾性率を分ける壁材を追加';
    addWallBtn.addEventListener('click', () => {
      const materials =
        cloneWallMaterials(this.params.interactionMatrix.wallMaterials) ?? [];
      if (materials.length >= 16) {
        return;
      }
      materials.push(
        createDefaultWallMaterial(
          materials.length,
          this.params.interactionMatrix.pairs.aWall,
          this.cppConfig.wallYoungsModulusPa,
          this.cppConfig.wallPoissonRatio
        )
      );
      const nextMatrix = cloneInteractionMatrix(this.params.interactionMatrix);
      nextMatrix.wallMaterials = materials;
      this.params = { ...this.params, interactionMatrix: nextMatrix };
      this.renderWallMaterialsList();
      if (this.currentMeshInfo) {
        // Enable/refresh materialId dropdowns in STEP 1 part rows
        this.renderCustomMeshDimensionsAndParts(this.currentMeshInfo);
      }
      this.refreshValidationWarnings();
      this.emitCurrentParams();
    });
    wallHeaderRow.append(wallLabel, addWallBtn);

    const wallHelp = document.createElement('p');
    wallHelp.className = 'field-help-text';
    wallHelp.textContent =
      '未設定の場合は上の A–Wall 等の共通壁物性を使います。追加した壁材は STEP 1 のパーツ行で部品ごとに割り当てます (materialId = ここの番号)。';

    const wallMaterialsListEl = document.createElement('div');
    wallMaterialsListEl.style.display = 'flex';
    wallMaterialsListEl.style.flexDirection = 'column';
    wallMaterialsListEl.style.gap = '6px';

    section.append(
      headerRow,
      presetRow,
      pairGridEl,
      toggleExtraPairsBtn,
      extraPairsWrap,
      cardEl,
      wallHeaderRow,
      wallHelp,
      wallMaterialsListEl
    );

    return {
      section,
      syncAllInputEl,
      statusPillEl,
      pairGridEl,
      restitutionInputEl: eCtrl.inputEl,
      restitutionValueEl: eCtrl.valueEl,
      slidingInputEl: muSCtrl.inputEl,
      slidingValueEl: muSCtrl.valueEl,
      rollingInputEl: muRCtrl.inputEl,
      rollingValueEl: muRCtrl.valueEl,
      cohesionInputEl: cohCtrl.inputEl,
      cohesionValueEl: cohCtrl.valueEl,
      rollingStiffnessInputEl: alphaRCtrl.inputEl,
      rollingStiffnessValueEl: alphaRCtrl.valueEl,
      rollingDampingInputEl: etaRCtrl.inputEl,
      rollingDampingValueEl: etaRCtrl.valueEl,
      wallMaterialsListEl,
    };
  }

  private updateWallMaterial(
    index: number,
    patch: Partial<WallMaterialConfig>
  ): void {
    const materials =
      cloneWallMaterials(this.params.interactionMatrix.wallMaterials) ?? [];
    if (!materials[index]) {
      return;
    }
    materials[index] = { ...materials[index], ...patch };
    const nextMatrix = cloneInteractionMatrix(this.params.interactionMatrix);
    nextMatrix.wallMaterials = materials;
    this.params = { ...this.params, interactionMatrix: nextMatrix };
    this.wallMaterialsSignature = JSON.stringify(materials);
    if (this.currentMeshInfo) {
      // Refresh materialId select labels in STEP 1 part rows
      this.renderCustomMeshDimensionsAndParts(this.currentMeshInfo);
    }
    this.refreshValidationWarnings();
    this.emitCurrentParams();
  }

  private renderWallMaterialsList(): void {
    const materials = this.params.interactionMatrix.wallMaterials ?? [];
    this.wallMaterialsSignature = JSON.stringify(materials);
    this.wallMaterialsListEl.replaceChildren();
    if (materials.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'field-help-text';
      empty.textContent = '壁材は未設定です (全壁面で共通物性)。';
      this.wallMaterialsListEl.append(empty);
      return;
    }
    materials.forEach((wm, index) => {
      const card = document.createElement('div');
      card.className = 'type-config-card';
      card.style.marginTop = '0';

      const topRow = document.createElement('div');
      topRow.style.display = 'flex';
      topRow.style.gap = '6px';
      topRow.style.alignItems = 'center';
      const idBadge = document.createElement('span');
      idBadge.className = 'mono-num';
      idBadge.style.fontSize = '11px';
      idBadge.style.flex = 'none';
      idBadge.textContent = `#${index}`;
      const labelInput = document.createElement('input');
      labelInput.type = 'text';
      labelInput.className = 'spawn-num-input';
      labelInput.style.flex = '1';
      labelInput.value = wm.label;
      labelInput.placeholder = '壁材名 (例: アクリル外筒)';
      labelInput.setAttribute('aria-label', `壁材 #${index} の名前`);
      labelInput.addEventListener('input', () => {
        this.updateWallMaterial(index, { label: labelInput.value });
      });
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'spawn-mini-btn spawn-mini-btn--delete';
      delBtn.textContent = '×';
      delBtn.title = 'この壁材を削除 (以降の番号が繰り上がります)';
      delBtn.addEventListener('click', () => {
        const next =
          cloneWallMaterials(this.params.interactionMatrix.wallMaterials) ??
          [];
        next.splice(index, 1);
        const nextMatrix = cloneInteractionMatrix(
          this.params.interactionMatrix
        );
        if (next.length > 0) {
          nextMatrix.wallMaterials = next;
        } else {
          delete nextMatrix.wallMaterials;
        }
        this.params = { ...this.params, interactionMatrix: nextMatrix };
        this.renderWallMaterialsList();
        this.refreshValidationWarnings();
        this.emitCurrentParams();
        // Remap part materialId assignments: deleted k -> 0, id > k -> id - 1
        const parts = this.currentMeshInfo?.parts ?? [];
        if (parts.length > 0) {
          const nextMaterials: Record<string, number> = {};
          for (const part of parts) {
            const id = Math.max(0, Math.round(part.materialId ?? 0));
            nextMaterials[part.id] =
              id === index ? 0 : id > index ? id - 1 : id;
          }
          this.callbacks.onCustomMeshConfigChange({
            partMaterials: nextMaterials,
          });
        }
      });
      topRow.append(idBadge, labelInput, delBtn);

      const grid = document.createElement('div');
      grid.className = 'spawn-fields-grid';
      // Compact one-card-per-material layout (name + mu_s/mu_r/e/E/nu + Type C ratios)
      grid.style.gridTemplateColumns = 'repeat(4, minmax(0, 1fr))';
      const numField = (
        label: string,
        value: number,
        opts: { min: number; max: number; step: number; decimals?: number },
        apply: (v: number) => Partial<WallMaterialConfig>
      ): HTMLLabelElement =>
        createSpawnNumField(label, value, opts, (v) => {
          this.updateWallMaterial(index, apply(v));
        }).wrapEl;
      grid.append(
        numField('滑り摩擦 μs', wm.slidingFriction, { min: 0, max: 2, step: 0.01 }, (v) => ({ slidingFriction: v })),
        numField('反発係数 e', wm.restitution, { min: 0.05, max: 0.98, step: 0.01 }, (v) => ({ restitution: v })),
        numField('転がり摩擦 μr', wm.rollingFriction, { min: 0, max: 1, step: 0.01 }, (v) => ({ rollingFriction: v })),
        numField('転がり剛性比 αr', wm.rollingStiffnessRatio, { min: 0, max: 10, step: 0.05 }, (v) => ({ rollingStiffnessRatio: v })),
        numField('転がり減衰比 ηr', wm.rollingDampingRatio, { min: 0, max: 2, step: 0.01 }, (v) => ({ rollingDampingRatio: v })),
        numField('付着力 c', wm.cohesion, { min: 0, max: 10, step: 0.05 }, (v) => ({ cohesion: v })),
        numField('ヤング率 E [MPa]', wm.youngsModulusPa / 1e6, { min: 1, max: 250000, step: 10, decimals: 1 }, (v) => ({ youngsModulusPa: Math.max(1e6, v * 1e6) })),
        numField('ポアソン比 ν', wm.poissonRatio, { min: 0.05, max: 0.49, step: 0.01 }, (v) => ({ poissonRatio: v }))
      );

      card.append(topRow, grid);
      if (wm.pairs && Object.keys(wm.pairs).length > 0) {
        const note = document.createElement('p');
        note.className = 'field-help-text';
        note.textContent =
          '粒子種別 pairs (aWall/bWall/cWall) が保存されています。上の値は共通ベースで、種別上書きは保持されます。';
        card.append(note);
      }
      this.wallMaterialsListEl.append(card);
    });
  }

  private syncInteractionMatrixControls(): void {
    const matrix = this.params.interactionMatrix;
    this.matrixSyncAllInputEl.checked = matrix.syncAll;
    this.pairGridEl.classList.toggle('is-synced-all', matrix.syncAll);

    const activeOpt = INTERACTION_PAIR_OPTIONS.find(
      (o) => o.key === this.selectedPairKey
    );
    this.matrixStatusPillEl.textContent = matrix.syncAll
      ? '全9ペア一括同期中 (Sync All)'
      : `個別ペア編集中: ${activeOpt?.label ?? this.selectedPairKey}`;
    this.matrixStatusPillEl.classList.toggle('is-per-pair', !matrix.syncAll);

    for (const [key, btn] of this.pairButtons.entries()) {
      const active = key === this.selectedPairKey;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }

    const activePair = matrix.pairs[this.selectedPairKey];
    this.pairRestitutionInputEl.value = activePair.restitution.toFixed(2);
    this.pairRestitutionValueEl.textContent = activePair.restitution.toFixed(2);

    this.pairSlidingInputEl.value = activePair.slidingFriction.toFixed(2);
    this.pairSlidingValueEl.textContent = activePair.slidingFriction.toFixed(2);

    this.pairRollingInputEl.value = activePair.rollingFriction.toFixed(2);
    this.pairRollingValueEl.textContent = activePair.rollingFriction.toFixed(2);

    this.pairCohesionInputEl.value = activePair.cohesion.toFixed(2);
    this.pairCohesionValueEl.textContent = activePair.cohesion.toFixed(2);

    this.pairRollingStiffnessInputEl.value =
      activePair.rollingStiffnessRatio.toFixed(2);
    this.pairRollingStiffnessValueEl.textContent =
      activePair.rollingStiffnessRatio.toFixed(2);

    this.pairRollingDampingInputEl.value =
      activePair.rollingDampingRatio.toFixed(2);
    this.pairRollingDampingValueEl.textContent =
      activePair.rollingDampingRatio.toFixed(2);
  }

  private createSegmentedSection<T extends string>(
    title: string,
    options: readonly SegmentedOption<T>[],
    buttonMap: Map<T, HTMLButtonElement>,
    onSelect: (id: T) => void,
    tooltips?: ReadonlyMap<T, string>,
    columns: 2 | 3 = 3
  ): HTMLElement {
    const section = document.createElement('section');
    section.className = 'panel-section';

    const label = document.createElement('div');
    label.className = 'section-label';
    label.textContent = title;

    const group = document.createElement('div');
    group.className = `segmented-group segmented-group--${columns}`;

    for (const option of options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn';
      btn.textContent = option.label;
      const tip = tooltips?.get(option.id);
      if (tip) {
        btn.title = tip;
      }
      btn.addEventListener('click', () => onSelect(option.id));
      buttonMap.set(option.id, btn);
      group.append(btn);
    }

    section.append(label, group);
    return section;
  }

  private updateActiveButtons<T extends string>(
    buttonMap: Map<T, HTMLButtonElement>,
    activeId: T
  ): void {
    for (const [id, btn] of buttonMap.entries()) {
      const active = id === activeId;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  private createEngineDockSection(): HTMLElement {
    const section = document.createElement('section');
    section.className = 'panel-section cpp-engine-section';

    const topRow = document.createElement('div');
    topRow.className = 'section-header-row';
    const title = document.createElement('div');
    title.className = 'section-label';
    title.textContent = '計算エンジン · C++20 / OpenMP';
    this.cppHealthPillEl = document.createElement('span');
    this.cppHealthPillEl.className = 'cpp-health-pill is-offline mono-num';
    this.cppHealthPillEl.textContent = 'C++ サーバー確認中...';
    topRow.append(title, this.cppHealthPillEl);

    const cppDock = document.createElement('div');
    cppDock.className = 'cpp-dock-card';
    this.cppDockCardEl = cppDock;

    const btnRow = document.createElement('div');
    btnRow.className = 'cpp-action-grid';

    const runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'tool-btn tool-btn--primary';
    runBtn.innerHTML = `${iconSvg('play')}<span>計算開始</span>`;
    runBtn.addEventListener('click', () => this.callbacks.onCppStartRun?.());
    this.cppRunBtnEl = runBtn;

    const pauseBtn = document.createElement('button');
    pauseBtn.type = 'button';
    pauseBtn.className = 'tool-btn';
    pauseBtn.disabled = true;
    pauseBtn.textContent = '一時停止';
    pauseBtn.addEventListener('click', () => this.callbacks.onCppPauseResume?.());
    this.cppPauseBtnEl = pauseBtn;

    const stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'tool-btn cpp-stop-btn';
    stopBtn.disabled = true;
    stopBtn.textContent = '安全停止';
    stopBtn.addEventListener('click', () => this.callbacks.onCppStopRun?.());
    this.cppStopBtnEl = stopBtn;

    btnRow.append(runBtn, pauseBtn, stopBtn);

    const quickRow = document.createElement('div');
    quickRow.className = 'cpp-quick-row';

    const tWrap = document.createElement('label');
    tWrap.className = 'cpp-inline-field mono-num';
    tWrap.textContent = '解析時間(s)';
    const tInput = document.createElement('input');
    tInput.type = 'number';
    tInput.min = '0.05';
    tInput.max = '600';
    tInput.step = '0.5';
    tInput.value = String(this.cppConfig.targetTimeSec);
    tInput.className = 'spawn-num-input';
    tInput.addEventListener('change', () => {
      const v = Math.max(0.05, Number(tInput.value) || 3.0);
      this.cppConfig.targetTimeSec = v;
      if (this.cppTargetSecInputEl) this.cppTargetSecInputEl.value = String(v);
      this.emitCppConfigChange();
    });
    this.cppTargetTimeDockInputEl = tInput;
    tWrap.append(tInput);

    const vtpField = createSpawnNumField(
      '時系列VTP間隔 [s]',
      this.cppConfig.vtpIntervalSec ?? 0,
      { min: 0, max: 60, step: 0.05, decimals: 2, title: '0 = 最終フレームのみ。>0 で ParaView 用 .pvd + 連番 VTP を自動保存' },
      (v) => {
        this.cppConfig.vtpIntervalSec = Math.max(0, v);
        this.emitCppConfigChange();
      }
    );
    quickRow.append(tWrap, vtpField.wrapEl);

    const progTrack = document.createElement('div');
    progTrack.className = 'cpp-progress-track';
    const progFill = document.createElement('div');
    progFill.className = 'cpp-progress-fill';
    progTrack.append(progFill);
    this.cppProgressFillEl = progFill;

    const metricsLine = document.createElement('div');
    metricsLine.className = 'cpp-metrics-line mono-num';
    metricsLine.textContent = '待機中: 計算開始を押すと C++20 エンジンで実行します';
    this.cppMetricsLineEl = metricsLine;

    const notice = document.createElement('div');
    notice.className = 'cpp-notice-banner is-hidden';
    this.cppNoticeEl = notice;

    cppDock.append(btnRow, quickRow, progTrack, metricsLine, notice);
    section.append(topRow, cppDock);
    return section;
  }

  private createCppResearchSection(): HTMLElement {
    const section = document.createElement('section');
    section.className = 'panel-section';

    const header = document.createElement('div');
    header.className = 'section-label';
    header.textContent = 'C++20 接触モデル・SI物性・数値積分';

    const card = document.createElement('div');
    card.className = 'type-config-card';

    // Contact model selector
    const cmGroup = document.createElement('div');
    cmGroup.className = 'segmented-group segmented-group--2';
    for (const opt of [
      { id: 'hertz-mindlin' as const, label: 'Hertz-Mindlin (非線形)' },
      { id: 'linear' as const, label: 'Linear (線形バネ)' },
    ]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        this.cppConfig.contactModel = opt.id;
        this.syncCppControls();
        this.emitCppConfigChange();
      });
      this.cppContactButtons.set(opt.id, btn);
      cmGroup.append(btn);
    }

    // Rolling model selector
    const rmGroup = document.createElement('div');
    rmGroup.className = 'segmented-group segmented-group--2';
    for (const opt of [
      { id: 'type-c' as const, label: 'Type C 転がり抵抗' },
      { id: 'coulomb' as const, label: 'Coulomb 簡易転がり' },
    ]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-btn';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        this.cppConfig.rollingModel = opt.id;
        this.syncCppControls();
        this.emitCppConfigChange();
      });
      this.cppRollingButtons.set(opt.id, btn);
      rmGroup.append(btn);
    }

    const grid = document.createElement('div');
    grid.className = 'spawn-fields-grid sweep-fields-grid';

    const eField = createSpawnNumField('ヤング率 E [MPa]', this.cppConfig.youngsModulusPa / 1e6, { min: 0.05, max: 250000, step: 0.5 }, (v) => {
      this.cppConfig.youngsModulusPa = Math.max(1e4, v * 1e6);
      this.emitCppConfigChange();
    });
    this.cppYoungsMpaInputEl = eField.inputEl;

    const nuField = createSpawnNumField('ポアソン比 ν', this.cppConfig.poissonRatio, { min: 0.05, max: 0.49, step: 0.01 }, (v) => {
      this.cppConfig.poissonRatio = Math.min(0.49, Math.max(0.05, v));
      this.emitCppConfigChange();
    });
    this.cppPoissonInputEl = nuField.inputEl;

    const dtField = createSpawnNumField('時間刻み dt [μs]', Math.round(this.cppConfig.fixedDtSub * 1e6), { min: 1, max: 5000, step: 5, integer: true }, (v) => {
      this.cppConfig.fixedDtSub = Math.max(1e-6, v * 1e-6);
      this.emitCppConfigChange();
    });
    this.cppDtUsInputEl = dtField.inputEl;

    const tgtField = createSpawnNumField('解析時間 [s]', this.cppConfig.targetTimeSec, { min: 0.05, max: 600, step: 0.5 }, (v) => {
      this.cppConfig.targetTimeSec = Math.max(0.05, v);
      if (this.cppTargetTimeDockInputEl) this.cppTargetTimeDockInputEl.value = String(this.cppConfig.targetTimeSec);
      this.emitCppConfigChange();
    });
    this.cppTargetSecInputEl = tgtField.inputEl;

    const thrField = createSpawnNumField('OpenMP Thread (0=自動)', this.cppConfig.numThreads, { min: 0, max: 128, step: 1, integer: true }, (v) => {
      this.cppConfig.numThreads = Math.max(0, Math.round(v));
      this.emitCppConfigChange();
    });
    this.cppThreadsInputEl = thrField.inputEl;

    const capField = createSpawnNumField('最大描画粒子数', this.cppConfig.maxRenderParticles, { min: 500, max: 50000, step: 1000, integer: true }, (v) => {
      this.cppConfig.maxRenderParticles = Math.max(500, Math.round(v));
      this.emitCppConfigChange();
    });
    this.cppMaxRenderInputEl = capField.inputEl;

    grid.append(eField.wrapEl, nuField.wrapEl, dtField.wrapEl, thrField.wrapEl, capField.wrapEl);
    const advNumericDetails = createAdvancedDisclosure(
      '詳細数値設定（ヤング率 E · ポアソン比 ν · dt · OpenMP · 描画上限）',
      grid
    );
    card.append(cmGroup, rmGroup, tgtField.wrapEl, advNumericDetails);
    section.append(header, card);
    this.syncCppControls();
    return section;
  }

  private syncCppControls(): void {
    for (const [k, btn] of this.cppContactButtons.entries()) {
      const a = k === this.cppConfig.contactModel;
      btn.classList.toggle('is-active', a);
      btn.setAttribute('aria-pressed', String(a));
    }
    for (const [k, btn] of this.cppRollingButtons.entries()) {
      const a = k === this.cppConfig.rollingModel;
      btn.classList.toggle('is-active', a);
      btn.setAttribute('aria-pressed', String(a));
    }
    if (this.cppYoungsMpaInputEl && document.activeElement !== this.cppYoungsMpaInputEl) {
      this.cppYoungsMpaInputEl.value = String(this.cppConfig.youngsModulusPa / 1e6);
    }
    if (this.cppPoissonInputEl && document.activeElement !== this.cppPoissonInputEl) {
      this.cppPoissonInputEl.value = String(this.cppConfig.poissonRatio);
    }
    if (this.cppDtUsInputEl && document.activeElement !== this.cppDtUsInputEl) {
      this.cppDtUsInputEl.value = String(Math.round(this.cppConfig.fixedDtSub * 1e6));
    }
    if (this.cppTargetSecInputEl && document.activeElement !== this.cppTargetSecInputEl) {
      this.cppTargetSecInputEl.value = String(this.cppConfig.targetTimeSec);
    }
    if (this.cppTargetTimeDockInputEl && document.activeElement !== this.cppTargetTimeDockInputEl) {
      this.cppTargetTimeDockInputEl.value = String(this.cppConfig.targetTimeSec);
    }
    if (this.cppThreadsInputEl && document.activeElement !== this.cppThreadsInputEl) {
      this.cppThreadsInputEl.value = String(this.cppConfig.numThreads);
    }
    if (this.cppMaxRenderInputEl && document.activeElement !== this.cppMaxRenderInputEl) {
      this.cppMaxRenderInputEl.value = String(this.cppConfig.maxRenderParticles);
    }
    const expMode = this.cppConfig.experimentMode ?? 'continuous';
    for (const [k, btn] of this.cppExpModeButtons.entries()) {
      const a = k === expMode;
      btn.classList.toggle('is-active', a);
      btn.setAttribute('aria-pressed', String(a));
    }
    if (this.cppBatchSubPanelEl) {
      this.cppBatchSubPanelEl.classList.toggle('is-hidden', expMode === 'continuous');
    }
    for (const el of this.cppBatchOnlyEls) {
      el.classList.toggle('is-hidden', expMode !== 'batch-settle');
    }
    if (this.cppExpDescEl) {
      this.cppExpDescEl.textContent =
        expMode === 'spawn-then-rotate'
          ? '下の粒子発生点（目標粒子数 > 0）からすべて充填されるまで回転を停止（ω=0）し、充填完了・静置後に t=0 から回転を開始します。（最大静置時間 0 s で充填完了直後に即回転）'
          : '回転前に右室・左室へ指定数量（および粒子種）を一括充填・自然沈降させ、t=0 から純粋な回転輸送を計測します。RPM比較時は静置完了状態を全RPMで再利用します。';
    }
    const rightCnt = this.cppConfig.batchRightCount ?? this.cppConfig.batchFillCount ?? 4000;
    const leftCnt = this.cppConfig.batchLeftCount ?? 0;
    if (this.cppBatchRightCountInputEl && document.activeElement !== this.cppBatchRightCountInputEl) {
      this.cppBatchRightCountInputEl.value = String(rightCnt);
    }
    if (this.cppBatchLeftCountInputEl && document.activeElement !== this.cppBatchLeftCountInputEl) {
      this.cppBatchLeftCountInputEl.value = String(leftCnt);
    }
    if (this.cppBatchRightTypeSelectEl) {
      this.cppBatchRightTypeSelectEl.value = String(this.cppConfig.batchRightParticleType ?? -1);
    }
    if (this.cppBatchLeftTypeSelectEl) {
      this.cppBatchLeftTypeSelectEl.value = String(this.cppConfig.batchLeftParticleType ?? -1);
    }
    if (this.cppBatchMassInputEl && document.activeElement !== this.cppBatchMassInputEl) {
      this.cppBatchMassInputEl.value = String(this.cppConfig.batchTargetMassKg ?? 0);
    }
    if (this.cppBatchSettleToggleEl) {
      this.cppBatchSettleToggleEl.checked = this.cppConfig.settling?.enabled ?? true;
    }
    if (this.cppMaxSettleInputEl && document.activeElement !== this.cppMaxSettleInputEl) {
      this.cppMaxSettleInputEl.value = String(this.cppConfig.settling?.maxSettlingTimeSec ?? 1.5);
    }
    if (this.cppSettleVelInputEl && document.activeElement !== this.cppSettleVelInputEl) {
      this.cppSettleVelInputEl.value = String(this.cppConfig.settling?.velocityThresholdMS ?? 0.015);
    }
  }

  private emitCppConfigChange(): void {
    this.params = { ...this.params, cpp: { ...this.cppConfig } };
    this.syncQuickConditionControls();
    this.refreshValidationWarnings();
    this.callbacks.onCppConfigChange?.({ ...this.cppConfig }, this.siDensityKgM3);
    this.emitCurrentParams();
  }

  private createStepNavFooter(
    prev: { id: WorkflowStepId; label: string } | null,
    next: { id: WorkflowStepId; label: string } | null
  ): HTMLDivElement {
    const row = document.createElement('div');
    row.className = 'step-nav-footer';
    if (prev) {
      const pBtn = document.createElement('button');
      pBtn.type = 'button';
      pBtn.className = 'tool-btn step-nav-btn';
      pBtn.textContent = prev.label;
      pBtn.addEventListener('click', () => this.setActiveTab(prev.id, true));
      row.append(pBtn);
    }
    if (next) {
      const nBtn = document.createElement('button');
      nBtn.type = 'button';
      nBtn.className = 'tool-btn tool-btn--primary step-nav-btn step-nav-btn--next';
      nBtn.textContent = next.label;
      nBtn.addEventListener('click', () => this.setActiveTab(next.id, true));
      row.append(nBtn);
    }
    return row;
  }

  private createModelGuideCard(): HTMLDivElement {
    const card = document.createElement('div');
    card.className = 'guide-callout-card';
    card.innerHTML =
      '<strong>装置モデルの準備</strong>' +
      '<p>手元の <code>.stl</code> / <code>.3mf</code> を 3D 画面へドラッグ＆ドロップするか、下の標準プリセット（例: <strong>3D 2室ロータリー炉</strong>）を選んで開始できます。</p>';
    this.modelGuideEl = card;
    return card;
  }

  private createBatchExperimentCard(): HTMLElement {
    const section = document.createElement('section');
    section.className = 'panel-section';

    const label = document.createElement('div');
    label.className = 'section-label';
    label.textContent = '実験モード · Experiment Protocol (C++)';

    const card = document.createElement('div');
    card.className = 'type-config-card';

    const seg = document.createElement('div');
    seg.className = 'segmented-group segmented-group--3';
    for (const opt of [
      { id: 'continuous', label: '連続供給 (同時回転)' },
      { id: 'spawn-then-rotate', label: '充填完了後に回転' },
      { id: 'batch-settle', label: '一括バッチ＋沈降' },
    ] as const) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `segmented-btn ${(this.cppConfig.experimentMode ?? 'continuous') === opt.id ? 'is-active' : ''}`;
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        this.cppConfig.experimentMode = opt.id;
        this.syncCppControls();
        this.emitCppConfigChange();
      });
      this.cppExpModeButtons.set(opt.id, btn);
      seg.append(btn);
    }

    const expMode = this.cppConfig.experimentMode ?? 'continuous';
    const sub = document.createElement('div');
    sub.className = `batch-config-sub ${expMode === 'continuous' ? 'is-hidden' : ''}`;
    sub.style.marginTop = '8px';
    this.cppBatchSubPanelEl = sub;

    const desc = document.createElement('p');
    desc.className = 'field-help-text';
    desc.textContent =
      expMode === 'spawn-then-rotate'
        ? '下の粒子発生点（目標粒子数 > 0）からすべて充填されるまで回転を停止（ω=0）し、充填完了・静置後に t=0 から回転を開始します。（最大静置時間 0 s で充填完了直後に即回転）'
        : '回転前に右室・左室へ指定数量（および粒子種）を一括充填・自然沈降させ、t=0 から純粋な回転輸送を計測します。RPM比較時は静置完了状態を全RPMで再利用します。';
    this.cppExpDescEl = desc;

    const grid = document.createElement('div');
    grid.className = 'spawn-fields-grid';

    const initRightCnt = this.cppConfig.batchRightCount ?? this.cppConfig.batchFillCount ?? 4000;
    const initLeftCnt = this.cppConfig.batchLeftCount ?? 0;

    const rightCntField = createSpawnNumField('右室 充填数 [個]', initRightCnt, { min: 0, max: 100000, step: 100, integer: true }, (v) => {
      const nextRight = Math.max(0, Math.round(v));
      this.cppConfig.batchRightCount = nextRight;
      this.cppConfig.batchFillCount = nextRight + (this.cppConfig.batchLeftCount ?? 0);
      this.emitCppConfigChange();
    });
    this.cppBatchRightCountInputEl = rightCntField.inputEl;

    const leftCntField = createSpawnNumField('左室 充填数 [個]', initLeftCnt, { min: 0, max: 100000, step: 100, integer: true }, (v) => {
      const nextLeft = Math.max(0, Math.round(v));
      this.cppConfig.batchLeftCount = nextLeft;
      this.cppConfig.batchFillCount = (this.cppConfig.batchRightCount ?? 0) + nextLeft;
      this.emitCppConfigChange();
    });
    this.cppBatchLeftCountInputEl = leftCntField.inputEl;

    const createChamberTypeField = (
      labelText: string,
      initialVal: -1 | ParticleType,
      onChange: (val: -1 | ParticleType) => void
    ): { wrapEl: HTMLLabelElement; selectEl: HTMLSelectElement } => {
      const wrapEl = document.createElement('label');
      wrapEl.className = 'spawn-num-field';
      const lbl = document.createElement('span');
      lbl.className = 'spawn-field-label';
      lbl.textContent = labelText;
      const selectEl = document.createElement('select');
      selectEl.className = 'spawn-num-input';
      for (const optSpec of [
        { val: -1, text: '全体配合' },
        { val: 0, text: 'Type A' },
        { val: 1, text: 'Type B' },
        { val: 2, text: 'Type C' },
      ] as const) {
        const opt = document.createElement('option');
        opt.value = String(optSpec.val);
        opt.textContent = optSpec.text;
        selectEl.append(opt);
      }
      selectEl.value = String(initialVal);
      selectEl.addEventListener('change', () => {
        const parsed = Number(selectEl.value);
        onChange(parsed === 0 || parsed === 1 || parsed === 2 ? parsed : -1);
      });
      wrapEl.append(lbl, selectEl);
      return { wrapEl, selectEl };
    };

    const rightTypeField = createChamberTypeField(
      '右室 粒子種',
      this.cppConfig.batchRightParticleType ?? -1,
      (val) => {
        this.cppConfig.batchRightParticleType = val;
        this.emitCppConfigChange();
      }
    );
    this.cppBatchRightTypeSelectEl = rightTypeField.selectEl;

    const leftTypeField = createChamberTypeField(
      '左室 粒子種',
      this.cppConfig.batchLeftParticleType ?? -1,
      (val) => {
        this.cppConfig.batchLeftParticleType = val;
        this.emitCppConfigChange();
      }
    );
    this.cppBatchLeftTypeSelectEl = leftTypeField.selectEl;

    const massField = createSpawnNumField('目標質量 [kg] (0=個数)', this.cppConfig.batchTargetMassKg ?? 0, { min: 0, max: 50, step: 0.05 }, (v) => {
      this.cppConfig.batchTargetMassKg = Math.max(0, v);
      this.emitCppConfigChange();
    });
    this.cppBatchMassInputEl = massField.inputEl;

    const maxSettleField = createSpawnNumField('最大静置時間 [s]', this.cppConfig.settling?.maxSettlingTimeSec ?? 1.5, { min: 0, max: 15, step: 0.1 }, (v) => {
      this.cppConfig.settling = {
        enabled: this.cppConfig.settling?.enabled ?? true,
        ...(this.cppConfig.settling?.waitForSpawners !== undefined
          ? { waitForSpawners: this.cppConfig.settling.waitForSpawners }
          : {}),
        maxSettlingTimeSec: Math.max(0, v),
        velocityThresholdMS: this.cppConfig.settling?.velocityThresholdMS ?? 0.015,
        rampUpTimeSec: this.cppConfig.settling?.rampUpTimeSec ?? 0.05,
      };
      this.emitCppConfigChange();
    });
    this.cppMaxSettleInputEl = maxSettleField.inputEl;

    const velField = createSpawnNumField('収束速度 v_rms [m/s]', this.cppConfig.settling?.velocityThresholdMS ?? 0.015, { min: 0.001, max: 0.2, step: 0.005 }, (v) => {
      this.cppConfig.settling = {
        enabled: this.cppConfig.settling?.enabled ?? true,
        ...(this.cppConfig.settling?.waitForSpawners !== undefined
          ? { waitForSpawners: this.cppConfig.settling.waitForSpawners }
          : {}),
        maxSettlingTimeSec: this.cppConfig.settling?.maxSettlingTimeSec ?? 1.5,
        velocityThresholdMS: Math.max(0.001, v),
        rampUpTimeSec: this.cppConfig.settling?.rampUpTimeSec ?? 0.05,
      };
      this.emitCppConfigChange();
    });
    this.cppSettleVelInputEl = velField.inputEl;

    grid.append(
      rightCntField.wrapEl,
      leftCntField.wrapEl,
      rightTypeField.wrapEl,
      leftTypeField.wrapEl,
      massField.wrapEl,
      maxSettleField.wrapEl,
      velField.wrapEl
    );

    const settleCheckRow = document.createElement('label');
    settleCheckRow.className = 'toggle-row';
    settleCheckRow.style.marginTop = '6px';
    const settleCb = document.createElement('input');
    settleCb.type = 'checkbox';
    settleCb.checked = this.cppConfig.settling?.enabled ?? true;
    settleCb.addEventListener('change', () => {
      this.cppConfig.settling = {
        enabled: settleCb.checked,
        ...(this.cppConfig.settling?.waitForSpawners !== undefined
          ? { waitForSpawners: this.cppConfig.settling.waitForSpawners }
          : {}),
        maxSettlingTimeSec: this.cppConfig.settling?.maxSettlingTimeSec ?? 1.5,
        velocityThresholdMS: this.cppConfig.settling?.velocityThresholdMS ?? 0.015,
        rampUpTimeSec: this.cppConfig.settling?.rampUpTimeSec ?? 0.05,
      };
      this.emitCppConfigChange();
    });
    this.cppBatchSettleToggleEl = settleCb;
    const settleText = document.createElement('span');
    settleText.textContent = '回転開始前に静置沈降（ω=0）を実行し t=0 統計をゼロリセットする';
    settleCheckRow.append(settleCb, settleText);

    const capHint = document.createElement('div');
    capHint.className = 'field-help-text mono-num';
    capHint.style.marginTop = '6px';
    this.cppBatchCapacityHintEl = capHint;

    this.cppBatchOnlyEls = [
      rightCntField.wrapEl,
      leftCntField.wrapEl,
      rightTypeField.wrapEl,
      leftTypeField.wrapEl,
      massField.wrapEl,
      settleCheckRow,
      capHint,
    ];
    for (const el of this.cppBatchOnlyEls) {
      el.classList.toggle('is-hidden', expMode !== 'batch-settle');
    }

    sub.append(desc, grid, settleCheckRow, capHint);
    card.append(seg, sub);
    section.append(label, card);
    return section;
  }

  private createQuickDensityCard(): HTMLElement {
    const section = document.createElement('section');
    section.className = 'panel-section';

    const label = document.createElement('div');
    label.className = 'section-label';
    label.textContent = '実粒子密度 (SI) · Material Density';

    const card = document.createElement('div');
    card.className = 'type-config-card';

    const desc = document.createElement('p');
    desc.className = 'field-help-text';
    desc.textContent = 'C++20 研究計算で使用する粒子の真密度 [kg/m³] です。質量輸送量と接触力に直結します。';

    const rhoField = createSpawnNumField(
      '粒子密度 ρ_SI [kg/m³]',
      this.siDensityKgM3,
      { min: 50, max: 20000, step: 10 },
      (v) => {
        this.siDensityKgM3 = Math.max(50, v);
        const nextTypes = cloneParticleTypes(this.params.particleTypes);
        nextTypes[0].density = this.siDensityKgM3;
        this.params = { ...this.params, particleTypes: nextTypes };
        this.syncParticleTypeControls();
        this.emitCppConfigChange();
      }
    );
    this.cppSiDensityInputEl = rhoField.inputEl;

    const presets = document.createElement('div');
    presets.className = 'quick-chip-row';
    for (const mat of [
      { label: '木質ペレット (1150)', rho: 1150 },
      { label: '木質チップ (650)', rho: 650 },
      { label: 'ガラスビーズ (2500)', rho: 2500 },
      { label: '鋼球 (7850)', rho: 7850 },
    ]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'spawn-mini-btn mono-num';
      b.textContent = mat.label;
      b.addEventListener('click', () => {
        this.siDensityKgM3 = mat.rho;
        this.cppSiDensityInputEl.value = String(mat.rho);
        const nextTypes = cloneParticleTypes(this.params.particleTypes);
        nextTypes[0].density = mat.rho;
        this.params = { ...this.params, particleTypes: nextTypes };
        this.syncParticleTypeControls();
        this.emitCppConfigChange();
      });
      presets.append(b);
    }

    card.append(desc, rhoField.wrapEl, presets);
    section.append(label, card);
    return section;
  }

  private createQuickConditionsCard(): HTMLElement {
    const section = document.createElement('section');
    section.className = 'panel-section';

    const label = document.createElement('div');
    label.className = 'section-label';
    label.textContent = '基本解析条件 · Core Parameters';

    const card = document.createElement('div');
    card.className = 'type-config-card';

    const desc = document.createElement('p');
    desc.className = 'field-help-text';
    desc.textContent =
      '研究で最も頻繁に変更する回転数・重力・解析時間・開始角をここで一括設定できます。';

    const grid = document.createElement('div');
    grid.className = 'spawn-fields-grid sweep-fields-grid';

    const curOmega =
      this.params.presetId === 'custom-3mf'
        ? this.params.meshMotionSpeed
        : this.params.drumSpeed;
    const initRpm = (curOmega * 60) / (2 * Math.PI);

    const rpmField = createSpawnNumField('回転数 [rpm]', initRpm, { min: -120, max: 120, step: 1 }, (rpm) => {
      const omega = (rpm * 2 * Math.PI) / 60;
      if (this.params.presetId === 'custom-3mf') {
        const mode = this.params.meshMotionMode === 'none' && Math.abs(rpm) > 0 ? 'rotate-z' : this.params.meshMotionMode;
        this.params = { ...this.params, meshMotionMode: mode, meshMotionSpeed: omega };
        this.syncMeshMotionControls();
      } else {
        this.params = { ...this.params, drumSpeed: omega };
      }
      this.updateFroudeReadouts();
      this.syncQuickConditionControls();
      this.refreshValidationWarnings();
      this.emitCurrentParams();
    });
    this.quickRpmInputEl = rpmField.inputEl;

    const timeField = createSpawnNumField('解析時間 [s]', this.cppConfig.targetTimeSec, { min: 0.05, max: 600, step: 0.5 }, (v) => {
      this.cppConfig.targetTimeSec = Math.max(0.05, v);
      this.syncCppControls();
      this.emitCppConfigChange();
    });
    this.quickTargetTimeInputEl = timeField.inputEl;

    const gravField = createSpawnNumField('重力 g [m/s²]', this.params.gravity, { min: 0, max: 30, step: 0.01 }, (v) => {
      this.params = { ...this.params, gravity: Math.max(0, v) };
      this.updateFroudeReadouts();
      this.refreshValidationWarnings();
      this.emitCurrentParams();
    });
    this.quickGravityInputEl = gravField.inputEl;

    const gravPresetBtn = document.createElement('button');
    gravPresetBtn.type = 'button';
    gravPresetBtn.className = 'spawn-mini-btn mono-num';
    gravPresetBtn.style.alignSelf = 'end';
    gravPresetBtn.style.height = '28px';
    gravPresetBtn.textContent = '標準重力 9.81';
    gravPresetBtn.addEventListener('click', () => {
      this.params = { ...this.params, gravity: 9.81 };
      this.quickGravityInputEl.value = '9.81';
      this.updateFroudeReadouts();
      this.refreshValidationWarnings();
      this.emitCurrentParams();
    });

    const initialAngleField = createSpawnNumField(
      '開始角 θ0 [deg]',
      this.params.initialRotationAngleDeg ?? 0,
      {
        min: -360,
        max: 360,
        step: 1,
        decimals: 1,
        title:
          '回転メッシュ/ドラムの初期回転角 initialRotationAngleDeg (0 = 基準姿勢)',
      },
      (deg) => {
        this.params = {
          ...this.params,
          initialRotationAngleDeg: Math.max(-360, Math.min(360, deg)),
        };
        this.emitCurrentParams();
      }
    );
    this.quickInitialAngleInputEl = initialAngleField.inputEl;

    grid.append(
      rpmField.wrapEl,
      timeField.wrapEl,
      gravField.wrapEl,
      gravPresetBtn,
      initialAngleField.wrapEl
    );

    const rotSummary = document.createElement('div');
    rotSummary.className = 'field-help-text mono-num';
    rotSummary.style.color = 'var(--accent-cyan)';
    this.quickRotSummaryEl = rotSummary;

    card.append(desc, grid, rotSummary);
    section.append(label, card);

    this.validationCardEl = document.createElement('div');
    this.validationCardEl.className = 'validation-banner is-hidden';

    return section;
  }

  private syncQuickConditionControls(): void {
    const omega =
      this.params.presetId === 'custom-3mf'
        ? this.params.meshMotionSpeed
        : this.params.drumSpeed;
    const rpm = (omega * 60) / (2 * Math.PI);
    if (this.quickRpmInputEl && document.activeElement !== this.quickRpmInputEl) {
      this.quickRpmInputEl.value = Number(rpm.toFixed(1)).toString();
    }
    if (this.quickTargetTimeInputEl && document.activeElement !== this.quickTargetTimeInputEl) {
      this.quickTargetTimeInputEl.value = String(this.cppConfig.targetTimeSec);
    }
    if (this.quickGravityInputEl && document.activeElement !== this.quickGravityInputEl) {
      this.quickGravityInputEl.value = Number(this.params.gravity.toFixed(2)).toString();
    }
    if (
      this.quickInitialAngleInputEl &&
      document.activeElement !== this.quickInitialAngleInputEl
    ) {
      this.quickInitialAngleInputEl.value = Number(
        (this.params.initialRotationAngleDeg ?? 0).toFixed(1)
      ).toString();
    }
    if (this.quickRotSummaryEl) {
      const absRpm = Math.abs(rpm);
      const period = absRpm > 1e-4 ? `${(60 / absRpm).toFixed(2)} s` : '--';
      const revsEst = absRpm > 1e-4 ? ((absRpm / 60) * this.cppConfig.targetTimeSec).toFixed(2) : '0.00';
      this.quickRotSummaryEl.textContent = `回転数 ${rpm.toFixed(1)} rpm · 回転周期 T = ${period} · 予測回転数 ≈ ${revsEst} rev`;
    }
  }

  private refreshValidationWarnings(): void {
    const baseRadius = this.getPrimaryParticleRadiusMeters();
    const estRight = computeBatchFillCapacityEstimate(
      this.zones,
      'right-chamber',
      baseRadius,
      0.62,
      this.siDensityKgM3
    );
    const estLeft = computeBatchFillCapacityEstimate(
      this.zones,
      'left-chamber',
      baseRadius,
      0.62,
      this.siDensityKgM3
    );
    const wantRight = this.cppConfig.batchRightCount ?? this.cppConfig.batchFillCount ?? 0;
    const wantLeft = this.cppConfig.batchLeftCount ?? 0;

    if (this.cppBatchCapacityHintEl) {
      const parts: string[] = [];
      let anyOverflow = false;
      if (estRight.maxCount > 0) {
        const ov = wantRight > estRight.maxCount ? ` (超過:${wantRight.toLocaleString()})` : '';
        if (wantRight > estRight.maxCount) anyOverflow = true;
        parts.push(`右室上限≈${estRight.maxCount.toLocaleString()}個/${estRight.maxMassKg.toFixed(2)}kg${ov}`);
      } else if (wantRight > 0) {
        parts.push('右室ゾーン未設定');
      }
      if (estLeft.maxCount > 0) {
        const ov = wantLeft > estLeft.maxCount ? ` (超過:${wantLeft.toLocaleString()})` : '';
        if (wantLeft > estLeft.maxCount) anyOverflow = true;
        parts.push(`左室上限≈${estLeft.maxCount.toLocaleString()}個/${estLeft.maxMassKg.toFixed(2)}kg${ov}`);
      } else if (wantLeft > 0) {
        parts.push('左室ゾーン未設定');
      }
      this.cppBatchCapacityHintEl.textContent =
        parts.length > 0
          ? `充填上限目安 (φ=0.62): ${parts.join(' · ')}`
          : 'STEP 1 で右室・左室ゾーンを設定してください';
      this.cppBatchCapacityHintEl.style.color = anyOverflow ? '#f87171' : '';
    }

    if (!this.validationCardEl) return;
    const warnings: string[] = [];

    if (Math.abs(this.params.gravity - 9.81) > 0.2 && this.params.gravity > 0) {
      warnings.push(`重力 g=${this.params.gravity.toFixed(2)} m/s² です。実機比較には標準重力 9.81 m/s² を推奨します。`);
    }
    if (this.cppConfig.fixedDtSub > 2e-4) {
      warnings.push(`時間刻み dt=${Math.round(this.cppConfig.fixedDtSub * 1e6)} μs が大きめです。粒子貫通が出る場合は 20–50 μs に下げてください。`);
    }
    if (this.currentMeshInfo?.legacyUnitFallback) {
      warnings.push(
        '旧形式ファイルのため旧スケールで読み込まれています。実寸で再計算する場合は STEP 1 で real-mm (1000mm=1m) に切り替えてください。'
      );
    } else if (this.currentMeshInfo) {
      const mmPerUnit =
        this.currentMeshInfo.mmPerUnit ??
        this.currentMeshInfo.mmPerSimUnit ??
        (this.currentMeshInfo.metersPerSimUnit
          ? this.currentMeshInfo.metersPerSimUnit * 1000
          : undefined);
      const isSi =
        (this.currentMeshInfo.scaleMode ?? 'real-mm') === 'real-mm' &&
        mmPerUnit !== undefined &&
        Math.abs(mmPerUnit - 1000) < 1e-6;
      if (!isSi) {
        warnings.push(
          '非実寸スケールです。重力・フルード数が実機と一致しません。実機比較には real-mm + 1000mm=1m を使ってください。'
        );
      }
    }
    if (this.params.presetId === 'custom-3mf' && !this.currentMeshInfo) {
      warnings.push('CAD モデルが未読込です。STEP 1 で .stl または .3mf ファイルを読み込んでください。');
    }
    const wallMaterialCount =
      this.params.interactionMatrix.wallMaterials?.length ?? 0;
    const undefinedMaterialParts = (this.currentMeshInfo?.parts ?? []).filter(
      (part) => (part.materialId ?? 0) >= Math.max(1, wallMaterialCount) &&
        (part.materialId ?? 0) > 0
    );
    if (undefinedMaterialParts.length > 0) {
      warnings.push(
        `壁材が未定義のパーツがあります (${undefinedMaterialParts
          .map((part) => `${part.name}: #${part.materialId ?? 0}`)
          .join(', ')})。STEP 3 で壁材を追加するか、STEP 1 で割り当て直してください。`
      );
    }
    const omega =
      this.params.presetId === 'custom-3mf' ? this.params.meshMotionSpeed : this.params.drumSpeed;
    if (
      (this.params.presetId === 'rotary-kiln' || this.params.presetId === 'rotating-drum') &&
      Math.abs(omega) < 1e-4
    ) {
      warnings.push('回転数が 0 rpm のため、回転による粒子輸送が発生しません。');
    }
    if (this.cppConfig.experimentMode === 'batch-settle') {
      if (wantRight > 0 && estRight.maxCount > 0 && wantRight > estRight.maxCount) {
        warnings.push(
          `右室充填数 ${wantRight.toLocaleString()} 個は理論上限 (${estRight.effectiveLabel} → 約 ${estRight.maxCount.toLocaleString()} 個) を超えています。`
        );
      } else if (wantRight > 0 && estRight.maxCount === 0 && this.zones.length > 0) {
        warnings.push('一括充填の対象ゾーン (右室) が STEP 1 で未設定です。');
      }
      if (wantLeft > 0 && estLeft.maxCount > 0 && wantLeft > estLeft.maxCount) {
        warnings.push(
          `左室充填数 ${wantLeft.toLocaleString()} 個は理論上限 (${estLeft.effectiveLabel} → 約 ${estLeft.maxCount.toLocaleString()} 個) を超えています。`
        );
      } else if (wantLeft > 0 && estLeft.maxCount === 0 && this.zones.length > 0) {
        warnings.push('一括充填の対象ゾーン (左室) が STEP 1 で未設定です。');
      }
    } else if (this.cppConfig.experimentMode === 'spawn-then-rotate') {
      const hasFiniteSpawner = this.spawnPoints.some(
        (sp) => sp.enabled && sp.quantity > 0
      );
      if (!hasFiniteSpawner) {
        warnings.push('「充填完了後に回転」モードでは、STEP 2 で有効な粒子発生点に有限の目標粒子数 (> 0) を設定してください。');
      }
    }
    if (this.zones.length > 0) {
      const roles = new Set(this.zones.map((z) => resolveZoneRole(z)));
      if (!roles.has('right-chamber') && !roles.has('mechanism') && !roles.has('left-chamber')) {
        warnings.push('4経路輸送を評価するには、STEP 1 で「右室・機構・左室」の計測境界を設定してください。');
      }
    }

    if (warnings.length === 0) {
      this.validationCardEl.className = 'validation-banner is-ok';
      this.validationCardEl.innerHTML = '<strong>設定チェック OK</strong><span>主要パラメータに大きな矛盾はありません。STEP 4 で解析を開始できます。</span>';
    } else {
      this.validationCardEl.className = 'validation-banner is-warn';
      this.validationCardEl.innerHTML =
        `<strong>設定の確認ポイント (${warnings.length})</strong><ul>` +
        warnings.map((w) => `<li>${w}</li>`).join('') +
        '</ul>';
    }
  }

  private createResultsDashboardSectionProxy(): HTMLElement {
    const { section, els } = createResultsDashboard();
    this.resultsFourWayEls = els;
    return section;
  }

  private createRunStateGuideCard(): HTMLDivElement {
    const card = document.createElement('div');
    card.className = 'run-state-guide is-idle';
    card.innerHTML =
      '<div class="rsg-title">解析準備完了</div>' +
      '<div class="rsg-desc">「計算開始」または「RPM比較」を押すと、C++20 / OpenMP による高精度 DEM 計算が始まります。</div>';
    this.runStateGuideEl = card;
    return card;
  }

  private updateRunStateGuide(msg: CppStatusMessage | null, serverReachable = true): void {
    if (!this.runStateGuideEl) return;
    if (!serverReachable) {
      this.runStateGuideEl.className = 'run-state-guide is-error';
      this.runStateGuideEl.innerHTML =
        '<div class="rsg-title">C++20 計算サーバーが起動していません</div>' +
        '<div class="rsg-desc">ターミナルで <code>npm run cpp:server</code> を起動すると自動接続されます。</div>';
      return;
    }
    if (!msg || msg.status === 'idle') {
      this.runStateGuideEl.className = 'run-state-guide is-idle';
      this.runStateGuideEl.innerHTML =
        '<div class="rsg-title">C++20 / OpenMP 計算待機中</div>' +
        '<div class="rsg-desc">「計算開始」で単一条件解析、「RPM比較」で複数回転数の一括比較を実行します。</div>';
    } else if (msg.status === 'running') {
      this.runStateGuideEl.className = 'run-state-guide is-running';
      this.runStateGuideEl.innerHTML =
        '<div class="rsg-title">C++20 エンジンで計算実行中...</div>' +
        '<div class="rsg-desc">3D 画面の視点回転や着色切替はそのまま操作できます。途中終了したい場合は「安全停止」を押してください。</div>';
    } else if (msg.status === 'paused') {
      this.runStateGuideEl.className = 'run-state-guide is-warn';
      this.runStateGuideEl.innerHTML =
        '<div class="rsg-title">計算を一時停止中</div>' +
        '<div class="rsg-desc">現在の粒子状態を 3D で観察できます。「再開」で継続、「安全停止」でここまでの結果を確定できます。</div>';
    } else if (msg.status === 'completed' || msg.status === 'stopped') {
      this.runStateGuideEl.className = 'run-state-guide is-done';
      this.runStateGuideEl.innerHTML =
        `<div class="rsg-title">${msg.status === 'completed' ? '解析が完了しました' : '安全停止しました'}</div>` +
        '<div class="rsg-desc">下の「STEP 5 結果確認 →」へ進むと、4経路輸送ダイアグラム・RPM比較・CSV/VTP 出力を確認できます。</div>';
    } else if (msg.status === 'error') {
      this.runStateGuideEl.className = 'run-state-guide is-error';
      this.runStateGuideEl.innerHTML =
        '<div class="rsg-title">計算エラーが発生しました</div>' +
        `<div class="rsg-desc">${msg.error || 'パラメータや CAD モデルを確認してください。'}</div>`;
    }
  }

}
