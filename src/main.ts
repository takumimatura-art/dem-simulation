/// <reference types="vite/client" />
import './style.css';
import * as THREE from 'three';
import {
  ClippingConfig,
  ColorMode,
  ColorbarConfig,
  CppHistoryRow,
  CppReplayFrame,
  CppStatsSnapshot,
  CppStatusMessage,
  CustomMeshConfig,
  DEFAULT_CPP_CONFIG,
  DEFAULT_SIM_PARAMS,
  DomainBounds3D,
  InteractionState,
  MAX_PARTICLES,
  MeshTransformState,
  PresetDefinition,
  PresetId,
  RegionZone3D,
  SimParams,
  SimStats,
  SpawnPoint3D,
  ToolMode,
  ZONE_PALETTE_HEX,
  cloneInteractionMatrix,
  cloneParticleTypes,
} from './types/sim';
import {
  PRESET_LIST,
  computeCustomMeshMeasurementGate,
  createCustomMeshPreset,
  createInitialSpawnPointsForPreset,
  createInitialZonesForPreset,
  defaultZoneGeometryForBounds,
  fitParticleRadiiToMeshSpan,
  getPreset,
  optimizeRotaryReactorSetup,
} from './physics/presets';
import {
  CppBackendClient,
  buildCppProjectPayload,
} from './physics/cppClient';
import {
  createDefaultColorbarConfig,
  isContinuousColorMode,
} from './renderer/colormaps';
import { SceneManager } from './renderer/sceneManager';
import {
  ParticleMesh,
  measureCompactScalarRange,
} from './renderer/particleMesh';
import { BoundaryMesh } from './renderer/boundaryMesh';
import { parseMeshBuffer } from './renderer/threeMFLoader';
import { ColorbarOverlay } from './ui/colorbar';
import { ControlPanel } from './ui/controls';
import { WorkbenchHistoryStack } from './ui/historyStack';
import { OnboardingModal } from './ui/onboardingModal';
import { TopCommandBar, type UiTheme } from './ui/topBar';
import { ViewportOverlay } from './ui/viewportOverlay';
import { CppReplayBuffer, ReplayBar } from './ui/replayBar';
import { exportPublicationFigure } from './ui/publicationExporter';
import { SimHUD } from './ui/hud';
import { parseProjectJson, serializeProject } from './ui/projectSerializer';

const SPAWN_GUIDE_RADIUS = 0.65;
const FPS_EMA_ALPHA = 0.1;

function isTextInputElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (target.isContentEditable) {
    return true;
  }
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
    return true;
  }
  if (target instanceof HTMLInputElement) {
    return target.type !== 'range' && target.type !== 'checkbox' && target.type !== 'radio';
  }
  return false;
}

function hasFilePayload(e: DragEvent): boolean {
  const types = e.dataTransfer?.types;
  return Boolean(types && Array.from(types).includes('Files'));
}

function createInitialStats(params: SimParams): SimStats {
  return {
    particleCount: 0,
    maxParticles: MAX_PARTICLES,
    fps: 60,
    stepTimeMs: 0,
    dt: 1 / 60,
    substeps: params.substeps,
    maxOverlapRatio: 0,
    stability: 'stable',
    totalCrossed: 0,
    flowRate: 0,
    simTime: 0,
  };
}

function createDropzoneOverlay(): HTMLDivElement {
  const overlay = document.createElement('div');
  overlay.className = 'dropzone-overlay';
  overlay.setAttribute('aria-hidden', 'true');

  const card = document.createElement('div');
  card.className = 'dropzone-card glass-panel';

  const icon = document.createElement('div');
  icon.className = 'dropzone-icon';
  icon.innerHTML =
    '<svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>';

  const title = document.createElement('div');
  title.className = 'dropzone-title';
  title.textContent = '.3MF / .STL / .JSON をドロップして読み込み';

  const sub = document.createElement('div');
  sub.className = 'dropzone-sub';
  sub.textContent =
    '3Dメッシュ境界 (.3mf / .stl) または 保存プロジェクト (.demsim.json) を読み込みます';

  card.append(icon, title, sub);
  overlay.append(card);
  return overlay;
}

function bootstrap(): void {
  const appRoot = document.getElementById('app') ?? document.body;

  const viewportEl = document.createElement('div');
  viewportEl.className = 'sim-viewport';
  appRoot.append(viewportEl);

  const dropzoneEl = createDropzoneOverlay();

  const sceneManager = new SceneManager(viewportEl);
  viewportEl.append(dropzoneEl);

  const particleMesh = new ParticleMesh(sceneManager.scene, MAX_PARTICLES);
  const boundaryMesh = new BoundaryMesh(sceneManager.scene);

  let params: SimParams = {
    ...DEFAULT_SIM_PARAMS,
    particleTypes: cloneParticleTypes(DEFAULT_SIM_PARAMS.particleTypes),
    interactionMatrix: cloneInteractionMatrix(DEFAULT_SIM_PARAMS.interactionMatrix),
  };
  let colorMode: ColorMode = 'type';
  let toolMode: ToolMode = 'camera';
  let currentPreset: PresetDefinition = getPreset('hopper');
  let customMeshConfig: CustomMeshConfig | null = null;
  let customPreset: PresetDefinition | null = null;
  let customMeshBounds: DomainBounds3D | null = null;
  let selectedSpawnPointId: string | null = null;
  let placedSpawnSeq = 1;
  let selectedZoneId: string | null = null;
  let placedZoneSeq = 1;
  let smoothedFps = 60;

  // Worker-synchronized state cache for UI, HUD, BoundaryMesh & serializers
  let latestStats: SimStats = createInitialStats(params);
  let latestOutsideCount = 0;
  let latestDrumAngle = 0;
  let latestMeshTransform: MeshTransformState = {
    x: 0,
    y: 0,
    z: 0,
    rx: 0,
    ry: 0,
    rz: 0,
  };
  let latestSpawnPoints: SpawnPoint3D[] = [];
  let latestZones: RegionZone3D[] = [];

  const initialRotationRad = (): number =>
    ((params.initialRotationAngleDeg ?? 0) * Math.PI) / 180;

  // Reflect initialRotationAngleDeg in the Three.js preview posture.
  // Custom mesh: meshTransform rot_* already include the initial angle on the
  // C++ side (mesh_transform_.angle), so mirror that here. Preset drum:
  // totalRotationAngleRad is 0-based, so the display angle adds the initial.
  const applyInitialAnglePreview = (): void => {
    const rad = initialRotationRad();
    if (params.presetId === 'custom-3mf') {
      latestMeshTransform = {
        x: 0,
        y: 0,
        z: 0,
        rx: params.meshMotionMode === 'rotate-x' ? rad : 0,
        ry: params.meshMotionMode === 'rotate-y' ? rad : 0,
        rz: params.meshMotionMode === 'rotate-z' ? rad : 0,
      };
      boundaryMesh.updateMeshTransform(latestMeshTransform);
    } else {
      latestDrumAngle = rad;
      boundaryMesh.updateDrumAngle(latestDrumAngle);
    }
  };

  const interaction: InteractionState = {
    active: false,
    mode: 'spawn',
    x: 0,
    y: 0,
    z: 0,
    radius: SPAWN_GUIDE_RADIUS,
  };

  sceneManager.setToolMode('camera');
  viewportEl.dataset.toolMode = toolMode;

  const hud = new SimHUD(appRoot);

  let clippingConfig: ClippingConfig = {
    axis: 'off',
    position: 0,
    flip: false,
    showGuide: true,
  };
  let colorbarConfig: ColorbarConfig = createDefaultColorbarConfig();
  const clipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
  const clipPlanes: THREE.Plane[] = [clipPlane];

  const applyClippingToRenderer = (): void => {
    if (clippingConfig.axis === 'off') {
      particleMesh.setClippingPlanes(null);
      boundaryMesh.setClippingPlanes(null);
    } else {
      const sign = clippingConfig.flip ? 1 : -1;
      if (clippingConfig.axis === 'x') {
        clipPlane.normal.set(sign, 0, 0);
      } else if (clippingConfig.axis === 'y') {
        clipPlane.normal.set(0, sign, 0);
      } else {
        clipPlane.normal.set(0, 0, sign);
      }
      clipPlane.constant = -sign * clippingConfig.position;
      particleMesh.setClippingPlanes(clipPlanes);
      boundaryMesh.setClippingPlanes(clipPlanes);
    }
    boundaryMesh.updateClippingGuide(clippingConfig, currentPreset.bounds);
  };

  let controlPanel!: ControlPanel;
  let colorbarOverlay!: ColorbarOverlay;
  let topBar!: TopCommandBar;
  let viewportOverlay!: ViewportOverlay;
  let onboardingModal!: OnboardingModal;
  let historyStack!: WorkbenchHistoryStack;
  let currentTheme: UiTheme = 'dark';
  let suppressHistoryPush = false;

  const syncUndoRedoButtons = (): void => {
    if (!topBar || !historyStack) return;
    topBar.setUndoRedoState(historyStack.canUndo(), historyStack.canRedo());
  };

  const pushHistoryState = (coalesceMs = 450): void => {
    if (suppressHistoryPush || !historyStack) return;
    historyStack.push(
      {
        params,
        spawnPoints: latestSpawnPoints,
        zones: latestZones,
      },
      coalesceMs
    );
    syncUndoRedoButtons();
  };

  const applyTheme = (theme: UiTheme): void => {
    currentTheme = theme;
    document.documentElement.dataset.theme = theme;
    sceneManager.setTheme(theme);
    topBar?.setTheme(theme);
    try {
      window.localStorage.setItem('dem_lab_theme', theme);
    } catch {
      // Ignore storage errors
    }
  };

  let cppReachable = false;
  let lastCppStatus: CppStatusMessage | null = null;
  let lastCppFrameView: DataView | null = null;
  let lastCppRenderedCount = 0;
  const cppReplayBuffer = new CppReplayBuffer(1200, 256 * 1024 * 1024);
  let activeCppJobId: string | null = null;
  let pendingCppFrame: { total: number; rendered: number; buffer: ArrayBuffer } | null = null;
  let lastCppHistory: CppHistoryRow[] = [];
  let lastCppPackingSeries: Array<{
    simTimeSec: number;
    packingFraction: number;
    minLocalPackingFraction?: number;
    phase?: string;
  }> = [];
  let replayBar: ReplayBar | null = null;
  let lastReplayDomSyncMs = 0;

  const renderLastCppFrame = (): void => {
    if (!lastCppFrameView) return;
    particleMesh.updateFromCompactFrame(
      lastCppRenderedCount,
      lastCppFrameView,
      colorMode,
      latestZones,
      colorbarConfig,
      params.particleTypes,
      params.rtdAgeScaleMax
    );
  };

  const applyCppTelemetryStatsOnly = (s: CppStatsSnapshot): void => {
    latestStats = {
      ...latestStats,
      particleCount: s.particleCount,
      maxParticles: Math.max(MAX_PARTICLES, s.particleCount),
      typeCounts: undefined,
      gateCrossedByType: undefined,
      simTime: s.simTime,
      dt: s.diagnostics.dtSubUsed,
      substeps: s.diagnostics.lastSubsteps,
      maxOverlapRatio: s.diagnostics.maxOverlapRatio,
      stability: s.diagnostics.stability,
      froudeNumber: s.froudeNumber,
      totalForwardCrossed: s.gate.forwardCount,
      totalBackwardCrossed: s.gate.backwardCount,
      totalCrossed: s.gate.totalCrossed,
      totalCrossedMass: s.gate.netMassKg,
      gateForwardMassFlowRate: s.gate.forwardMassRateKgS,
      gateBackwardMassFlowRate: s.gate.backwardMassRateKgS,
      gateNetMassFlowRate: s.gate.netMassRateKgS,
      gateMassFlowRate: s.gate.netMassRateKgS,
      gateBackflowRatio: s.gate.backflowRatio,
      flowRate: s.fourWay.netRateCountPerS,
      wallLoad: {
        forceMag: s.wallForceMag,
        forceX: 0,
        forceY: 0,
        forceZ: 0,
        torqueAxis: s.wallTorqueAxis,
        torqueX: 0,
        torqueY: 0,
        torqueZ: 0,
        powerW: s.wallPowerW,
        emaForceN: s.wallForceMag,
        emaTorqueNm: s.wallTorqueAxis,
        emaPowerW: s.wallPowerW,
        hasActiveDrive: s.rpm > 1e-4,
      },
    };
    latestDrumAngle = s.totalRotationAngleRad + initialRotationRad();
    latestMeshTransform = {
      x: s.meshTransform.posX,
      y: s.meshTransform.posY,
      z: s.meshTransform.posZ,
      rx: s.meshTransform.rotX,
      ry: s.meshTransform.rotY,
      rz: s.meshTransform.rotZ,
    };
    if (s.zones.length > 0 && latestZones.length > 0) {
      let insideSum = 0;
      latestZones = latestZones.map((lz) => {
        const match = s.zones.find((cz) => cz.id === lz.id);
        if (!match) return lz;
        insideSum += match.insideCount;
        return {
          ...lz,
          role: lz.role ?? match.role,
          insideCount: match.insideCount,
          insideMass: match.insideMassKg,
          insideTypeCounts: match.insideTypeCounts,
          packingFraction: match.packingFraction,
          porosity: match.porosity,
          isSelfSealed: match.isSelfSealed,
          minLocalPackingFraction: match.minLocalPackingFraction,
          voidChannelAreaRatio: match.voidChannelAreaRatio,
          hasGasLeakChannel: match.hasGasLeakChannel,
          effectiveVolumeM3: match.effectiveVolumeM3,
          enteredCount: match.enteredCount,
          exitedCount: match.exitedCount,
          ergunPressureDropPa: match.ergunPressureDropPa,
        };
      });
      latestOutsideCount = Math.max(0, s.particleCount - insideSum);
      controlPanel?.updateZoneStats(latestZones, s.particleCount);
      colorbarOverlay?.updateZones(latestZones);
    }
    boundaryMesh.updateZones(latestZones, selectedZoneId);
    boundaryMesh.updateDrumAngle(latestDrumAngle);
    boundaryMesh.updateMeshTransform(latestMeshTransform);
  };

  const applyReplayFrame = (frame: CppReplayFrame): void => {
    lastCppRenderedCount = frame.renderedParticles;
    lastCppFrameView = new DataView(frame.compactBuffer);
    if (!replayBar?.isPlaying()) {
      renderLastCppFrame();
    }

    const nowMs = performance.now();
    if (replayBar?.isPlaying() && nowMs - lastReplayDomSyncMs < 100) {
      return;
    }
    lastReplayDomSyncMs = nowMs;

    applyCppTelemetryStatsOnly(frame.stats);

    const replayStatusMsg: CppStatusMessage = {
      type: 'status',
      status: lastCppStatus?.status ?? 'completed',
      mode: lastCppStatus?.mode ?? 'single',
      jobId: lastCppStatus?.jobId ?? 'replay',
      progress: lastCppStatus?.progress ?? 1,
      wallElapsedSec: lastCppStatus?.wallElapsedSec ?? 0,
      simTime: frame.simTime,
      targetTimeSec: lastCppStatus?.targetTimeSec ?? frame.simTime,
      particleCount: frame.totalParticles,
      currentRpm: frame.stats.rpm,
      error: lastCppStatus?.error ?? null,
      stats: frame.stats,
      historyCount: lastCppHistory.length,
      revolutionsCount: lastCppStatus?.revolutionsCount ?? 0,
    };
    hud.setCppTelemetry(replayStatusMsg);
    controlPanel.setCppStatus(replayStatusMsg, cppReachable);
  };

  const applyInterpolatedReplayFrame = (
    frameA: CppReplayFrame,
    frameB: CppReplayFrame,
    alpha: number
  ): void => {
    const viewA = new DataView(frameA.compactBuffer);
    const viewB =
      frameA.renderedParticles === frameB.renderedParticles
        ? new DataView(frameB.compactBuffer)
        : null;
    lastCppRenderedCount = frameA.renderedParticles;
    lastCppFrameView = viewA;

    particleMesh.updateFromCompactFrame(
      frameA.renderedParticles,
      viewA,
      colorMode,
      latestZones,
      colorbarConfig,
      params.particleTypes,
      params.rtdAgeScaleMax,
      viewB,
      alpha
    );

    const lerp = (a: number, b: number): number => a + (b - a) * alpha;
    latestDrumAngle = lerp(frameA.rotationAngleRad, frameB.rotationAngleRad);
    latestMeshTransform = {
      x: lerp(frameA.meshTransform.x, frameB.meshTransform.x),
      y: lerp(frameA.meshTransform.y, frameB.meshTransform.y),
      z: lerp(frameA.meshTransform.z, frameB.meshTransform.z),
      rx: lerp(frameA.meshTransform.rx, frameB.meshTransform.rx),
      ry: lerp(frameA.meshTransform.ry, frameB.meshTransform.ry),
      rz: lerp(frameA.meshTransform.rz, frameB.meshTransform.rz),
    };
    boundaryMesh.updateDrumAngle(latestDrumAngle);
    boundaryMesh.updateMeshTransform(latestMeshTransform);
  };

  const syncReplayBarVisibility = (msg: CppStatusMessage | null): void => {
    if (!replayBar) return;
    const canShow =
      msg !== null &&
      (msg.status === 'completed' || msg.status === 'stopped' || msg.status === 'paused') &&
      cppReplayBuffer.getCount() >= 2;
    if (canShow) {
      replayBar.syncFromBuffer(cppReplayBuffer);
      replayBar.setVisible(true);
    } else {
      replayBar.setVisible(false);
    }
  };

  const applyCppStatusSnapshot = (msg: CppStatusMessage): void => {
    const isNewJob = Boolean(msg.jobId && msg.jobId !== activeCppJobId);
    if (isNewJob) {
      activeCppJobId = msg.jobId;
      cppReplayBuffer.clear();
      pendingCppFrame = null;
      lastCppHistory = [];
      lastCppPackingSeries = [];
      replayBar?.stopPlayback();
      replayBar?.setVisible(false);
    }

    if (msg.history) {
      lastCppHistory = msg.history;
    } else if (msg.latestHistoryRow) {
      const lastT =
        lastCppHistory.length > 0
          ? lastCppHistory[lastCppHistory.length - 1].simTimeSec
          : -1;
      if (msg.latestHistoryRow.simTimeSec < lastT - 1e-6) {
        lastCppHistory = [msg.latestHistoryRow];
      } else if (msg.latestHistoryRow.simTimeSec > lastT + 1e-6) {
        lastCppHistory.push(msg.latestHistoryRow);
      }
    }

    if (msg.stats) {
      const sealZone =
        msg.stats.zones.find((z) => z.role === 'mechanism') ?? msg.stats.zones[0];
      if (sealZone) {
        const prevT =
          lastCppPackingSeries.length > 0
            ? lastCppPackingSeries[lastCppPackingSeries.length - 1].simTimeSec
            : -1;
        if (msg.stats.simTime < prevT - 1e-6) {
          lastCppPackingSeries = [
            {
              simTimeSec: msg.stats.simTime,
              packingFraction: sealZone.packingFraction,
              minLocalPackingFraction: sealZone.minLocalPackingFraction,
              phase: msg.stats.phase,
            },
          ];
        } else if (msg.stats.simTime > prevT + 1e-6) {
          lastCppPackingSeries.push({
            simTimeSec: msg.stats.simTime,
            packingFraction: sealZone.packingFraction,
            minLocalPackingFraction: sealZone.minLocalPackingFraction,
            phase: msg.stats.phase,
          });
        }
      }

      if (
        pendingCppFrame &&
        (cppReplayBuffer.getCount() === 0 ||
          msg.stats.simTime > cppReplayBuffer.getLastSimTime() + 1e-6)
      ) {
        const mt = msg.stats.meshTransform;
        cppReplayBuffer.push({
          simTime: msg.stats.simTime,
          // Display angle incl. initialRotationAngleDeg; meshTransform rot_*
          // below already include it via mesh_transform_.angle on the C++ side
          rotationAngleRad:
            msg.stats.totalRotationAngleRad + initialRotationRad(),
          completedRevolutions: msg.stats.completedRevolutions,
          totalParticles: msg.stats.particleCount,
          renderedParticles: pendingCppFrame.rendered,
          meshTransform: {
            x: mt.posX,
            y: mt.posY,
            z: mt.posZ,
            rx: mt.rotX,
            ry: mt.rotY,
            rz: mt.rotZ,
          },
          stats: msg.stats,
          compactBuffer: pendingCppFrame.buffer,
        });
        pendingCppFrame = null;
      }
    }

    lastCppStatus = msg;
    controlPanel?.setCppStatus(msg, cppReachable);
    topBar?.setCppRunState(msg.status);
    hud.setCppTelemetry(msg);
    syncReplayBarVisibility(msg);
    if (!msg.stats) return;
    applyCppTelemetryStatsOnly(msg.stats);
  };

  const cppClient = new CppBackendClient({
    onStatus: (msg) => applyCppStatusSnapshot(msg),
    onFrame: (total, rendered, view) => {
      lastCppRenderedCount = rendered;
      lastCppFrameView = view;
      const frameCopy = new Uint8Array(view.byteLength);
      frameCopy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
      pendingCppFrame = {
        total,
        rendered,
        buffer: frameCopy.buffer,
      };
      renderLastCppFrame();
    },
    onConnectionChange: (connected) => {
      if (connected) cppReachable = true;
    },
    onError: (errMsg) => {
      controlPanel?.setError(`C++ Engine Error: ${errMsg}`);
    },
  });

  const buildActiveCppPayload = (): Record<string, unknown> =>
    buildCppProjectPayload({
      params,
      cppConfig: controlPanel.getCppConfig() ?? DEFAULT_CPP_CONFIG,
      spawnPoints: latestSpawnPoints,
      zones: latestZones,
      preset: currentPreset,
      siDensityOverrideKgM3: controlPanel.getSiDensityKgM3(),
      customMeshSaved: customMeshConfig
        ? {
            name: customMeshConfig.name,
            zUpToYUp: customMeshConfig.zUpToYUp,
            scale: customMeshConfig.scale,
            addFloor: customMeshConfig.addFloor,
            spawnerLocation: customMeshConfig.spawnerLocation,
            rawBuffer: customMeshConfig.rawBuffer,
            scaleMode: customMeshConfig.scaleMode,
            unitConversion: customMeshConfig.unitConversion,
            mmPerUnit: customMeshConfig.mmPerUnit,
            unitSchemaVersion: customMeshConfig.unitSchemaVersion,
            legacyUnitFallback: customMeshConfig.legacyUnitFallback,
            preserveOrigin: customMeshConfig.preserveOrigin,
            referenceMaxMm: customMeshConfig.referenceMaxMm,
            partRoles: customMeshConfig.partRoles,
            partMaterials: customMeshConfig.partMaterials,
            materialId: customMeshConfig.materialId,
          }
        : null,
    });

  const refreshCppHealth = async (): Promise<void> => {
    const h = await cppClient.checkHealth();
    cppReachable = Boolean(h?.ok);
    const threads = h?.openmpThreads ?? 0;
    controlPanel?.setCppServerHealth(cppReachable, threads);
    topBar?.setCppHealth(cppReachable, threads);
    if (cppReachable) {
      cppClient.connectWebSocket();
      controlPanel?.setCppStatus(lastCppStatus, true);
    } else {
      controlPanel?.setCppStatus(lastCppStatus, false);
    }
  };

  const applyPresetToSimulation = (
    preset: PresetDefinition,
    syncPresetDefaults: boolean,
    fitCamera: boolean,
    preserveCustomSetup = false
  ): void => {
    currentPreset = preset;
    if (syncPresetDefaults) {
      params = {
        ...params,
        presetId: preset.id,
        drumSpeed: preset.defaultDrumSpeed,
        inflowRate: preset.spawner.enabled ? preset.spawner.defaultRate : 0,
      };
    } else {
      params = { ...params, presetId: preset.id };
    }

    lastCppFrameView = null;
    lastCppRenderedCount = 0;
    particleMesh.clear();
    boundaryMesh.setPreset(preset);
    controlPanel.setClippingBounds(preset.bounds);
    interaction.radius = controlPanel.getDefaultSpawnTemplate().radius;
    applyClippingToRenderer();

    if (!preserveCustomSetup) {
      latestSpawnPoints = createInitialSpawnPointsForPreset(preset);
      latestZones = createInitialZonesForPreset(preset);
      selectedSpawnPointId = latestSpawnPoints[0]?.id ?? null;
      selectedZoneId = latestZones[0]?.id ?? null;
      controlPanel.setSpawnPoints(latestSpawnPoints, selectedSpawnPointId);
      controlPanel.setZones(latestZones, selectedZoneId);
      boundaryMesh.updateSpawnPoints(latestSpawnPoints, selectedSpawnPointId);
      boundaryMesh.updateZones(latestZones, selectedZoneId);
      colorbarOverlay.updateZones(latestZones);
    }

    if (fitCamera) {
      sceneManager.fitBounds(preset.bounds);
    }
    // setPreset() resets group rotations to 0; restore the initial posture
    applyInitialAnglePreview();
  };

  const loadScenario = (
    presetId: Exclude<PresetId, 'custom-3mf'>,
    syncPresetDefaults: boolean
  ): void => {
    const preset = getPreset(presetId);
    applyPresetToSimulation(preset, syncPresetDefaults, true);
  };

  const rebuildCustomPreset = (
    config: CustomMeshConfig
  ): {
    preset: PresetDefinition;
    triangleCount: number;
    meshBounds: DomainBounds3D;
    rawBounds: DomainBounds3D;
    resolvedUnitConversion: NonNullable<CustomMeshConfig['unitConversion']>;
    mmPerSimUnit: number;
    metersPerSimUnit: number;
    referenceMaxMm: number;
    parts: import('./types/sim').CustomMeshPartInfo[];
  } => {
    const parsed = parseMeshBuffer(config.rawBuffer, {
      name: config.name,
      zUpToYUp: config.zUpToYUp,
      scale: config.scale,
      scaleMode:
        config.scaleMode ?? (config.legacyUnitFallback ? 'auto' : 'real-mm'),
      unitConversion: config.unitConversion,
      mmPerUnit: config.mmPerUnit,
      legacyUnitFallback: config.legacyUnitFallback,
      preserveOrigin:
        config.preserveOrigin ??
        ((config.scaleMode ??
          (config.legacyUnitFallback ? 'auto' : 'real-mm')) === 'real-mm'),
      referenceMaxMm: config.referenceMaxMm,
      partRoles: config.partRoles,
      partMaterials: config.partMaterials,
      materialId: config.materialId,
      extraParts: config.extraParts,
    });
    if (parsed.triangleCount <= 0) {
      throw new Error(
        '有効な三角形メッシュが .3MF / .STL 内に見つかりませんでした。'
      );
    }
    const preset = createCustomMeshPreset(
      parsed.name,
      parsed.triangles,
      parsed.triangleCount,
      parsed.bounds,
      config.addFloor,
      config.spawnerLocation,
      params.meshMotionMode,
      parsed.parts
    );
    return {
      preset,
      triangleCount: parsed.triangleCount,
      meshBounds: parsed.bounds,
      rawBounds: parsed.rawBounds,
      resolvedUnitConversion: parsed.resolvedUnitConversion,
      mmPerSimUnit: parsed.mmPerSimUnit,
      metersPerSimUnit: parsed.metersPerSimUnit,
      referenceMaxMm: parsed.referenceMaxMm,
      parts: parsed.parts.map((p) => ({
        id: p.id,
        name: p.name,
        triangleCount: p.triangleCount,
        role: p.role,
        rawBounds: p.rawBounds,
        bounds: p.bounds,
        rotRadiusX: p.rotRadiusX,
        rotRadiusY: p.rotRadiusY,
        rotRadiusZ: p.rotRadiusZ,
        materialId: p.materialId ?? 0,
      })),
    };
  };

  let currentCustomMetersPerSimUnit = 1.0;

  const syncControlPanelCustomMeshInfo = (
    cfg: CustomMeshConfig,
    rebuilt: ReturnType<typeof rebuildCustomPreset>
  ): void => {
    currentCustomMetersPerSimUnit = rebuilt.metersPerSimUnit;
    controlPanel.setCustomMeshInfo({
      name: cfg.name,
      triangleCount: rebuilt.triangleCount,
      zUpToYUp: cfg.zUpToYUp,
      scale: cfg.scale,
      addFloor: cfg.addFloor,
      spawnerLocation: cfg.spawnerLocation,
      scaleMode: cfg.scaleMode ?? (cfg.legacyUnitFallback ? 'auto' : 'real-mm'),
      unitConversion: cfg.unitConversion ?? rebuilt.resolvedUnitConversion,
      mmPerUnit: rebuilt.mmPerSimUnit,
      legacyUnitFallback: cfg.legacyUnitFallback,
      preserveOrigin:
        cfg.preserveOrigin ??
        ((cfg.scaleMode ?? (cfg.legacyUnitFallback ? 'auto' : 'real-mm')) ===
          'real-mm'),
      mmPerSimUnit: rebuilt.mmPerSimUnit,
      metersPerSimUnit: rebuilt.metersPerSimUnit,
      referenceMaxMm: cfg.referenceMaxMm ?? rebuilt.referenceMaxMm,
      rawBounds: rebuilt.rawBounds,
      bounds: rebuilt.meshBounds,
      parts: rebuilt.parts,
    });
  };

  const handleLoad3MFFile = async (file: File): Promise<void> => {
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.3mf') && !lower.endsWith('.stl')) {
      controlPanel.setError(
        '拡張子が .3mf または .stl のファイルを選択またはドロップしてください。'
      );
      return;
    }

    try {
      const rawBuffer = await file.arrayBuffer();
      // New CAD loads default to SI real size: real-mm + 1000mm=1m, so the
      // internal dimensions match the CAD dimensions in meters.
      const nextConfig: CustomMeshConfig = {
        name: file.name,
        rawBuffer,
        zUpToYUp: true,
        scale: 1.0,
        addFloor: true,
        spawnerLocation: 'above',
        scaleMode: 'real-mm',
        unitConversion: '1000mm-per-m',
        mmPerUnit: 1000,
        unitSchemaVersion: 2,
        preserveOrigin: true,
      };
      const rebuilt = rebuildCustomPreset(nextConfig);
      nextConfig.unitConversion = rebuilt.resolvedUnitConversion;
      nextConfig.mmPerUnit = rebuilt.mmPerSimUnit;
      customMeshConfig = nextConfig;
      customPreset = rebuilt.preset;
      customMeshBounds = rebuilt.meshBounds;

      // SI-scale models (e.g. 0.18 m) must not keep legacy particle radii
      // (default phi190 mm) that dwarf the apparatus.
      const meshMaxSpan = Math.max(
        rebuilt.meshBounds.maxX - rebuilt.meshBounds.minX,
        rebuilt.meshBounds.maxY - rebuilt.meshBounds.minY,
        rebuilt.meshBounds.maxZ - rebuilt.meshBounds.minZ
      );
      const fittedTypes = fitParticleRadiiToMeshSpan(
        params.particleTypes,
        meshMaxSpan
      );
      if (fittedTypes) {
        params = { ...params, particleTypes: fittedTypes };
      }

      controlPanel.setError(null);
      applyPresetToSimulation(rebuilt.preset, true, true);
      controlPanel.setParams(params);
      syncControlPanelCustomMeshInfo(nextConfig, rebuilt);
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : '.3MF / .STL ファイルの解析に失敗しました。有効な 3D メッシュか確認してください。';
      controlPanel.setError(msg);
    }
  };

  const handleCustomMeshConfigChange = (patch: {
    zUpToYUp?: boolean;
    scale?: number;
    addFloor?: boolean;
    spawnerLocation?: 'above' | 'center';
    scaleMode?: CustomMeshConfig['scaleMode'];
    unitConversion?: CustomMeshConfig['unitConversion'];
    preserveOrigin?: boolean;
    referenceMaxMm?: number;
    partRoles?: CustomMeshConfig['partRoles'];
    partMaterials?: CustomMeshConfig['partMaterials'];
  }): void => {
    if (!customMeshConfig) {
      return;
    }

    const prevMetersPerSimUnit = currentCustomMetersPerSimUnit;
    const nextConfig: CustomMeshConfig = {
      ...customMeshConfig,
      ...patch,
      // An explicit scale change ends legacy restoration; the new scale is
      // recorded explicitly from here on.
      ...(patch.scaleMode !== undefined || patch.unitConversion !== undefined
        ? { legacyUnitFallback: false, unitSchemaVersion: 2 }
        : {}),
    };

    try {
      const rebuilt = rebuildCustomPreset(nextConfig);
      const nextMetersPerSimUnit = rebuilt.metersPerSimUnit;

      // When switching scaleMode or unitConversion (without changing referenceMaxMm),
      // rescale particle baseRadius in internal simulation units so the physical mm diameter
      // and 3D model-to-particle ratio remain invariant.
      if (
        (patch.scaleMode !== undefined || patch.unitConversion !== undefined) &&
        patch.referenceMaxMm === undefined &&
        prevMetersPerSimUnit > 1e-9 &&
        nextMetersPerSimUnit > 1e-9 &&
        Math.abs(prevMetersPerSimUnit - nextMetersPerSimUnit) > 1e-7
      ) {
        const simUnitRatio = prevMetersPerSimUnit / nextMetersPerSimUnit;
        const nextTypes = cloneParticleTypes(params.particleTypes);
        for (let i = 0; i < nextTypes.length; i++) {
          const scaledR = nextTypes[i].baseRadius * simUnitRatio;
          nextTypes[i].baseRadius = Math.max(
            0.0005,
            Math.min(0.45, Number(scaledR.toFixed(6)))
          );
        }
        params = { ...params, particleTypes: nextTypes };
      }

      nextConfig.unitConversion =
        nextConfig.unitConversion ?? rebuilt.resolvedUnitConversion;
      nextConfig.mmPerUnit = rebuilt.mmPerSimUnit;
      customMeshConfig = nextConfig;
      customPreset = rebuilt.preset;
      customMeshBounds = rebuilt.meshBounds;

      controlPanel.setError(null);
      const shouldFitCamera =
        patch.zUpToYUp !== undefined ||
        patch.scaleMode !== undefined ||
        patch.unitConversion !== undefined;
      syncControlPanelCustomMeshInfo(nextConfig, rebuilt);
      applyPresetToSimulation(rebuilt.preset, false, shouldFitCamera);
      controlPanel.setParams(params);
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'カスタムメッシュの再構築に失敗しました。';
      controlPanel.setError(msg);
    }
  };

  const handleAddExtraMeshPart = async (
    file: File,
    role: 'rotating' | 'stationary'
  ): Promise<void> => {
    if (!customMeshConfig) {
      return;
    }
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.3mf') && !lower.endsWith('.stl')) {
      controlPanel.setError(
        '追加パーツには .3mf または .stl ファイルを選択してください。'
      );
      return;
    }
    try {
      const rawBuffer = await file.arrayBuffer();
      const existingExtras = customMeshConfig.extraParts ?? [];
      const newPartId = `extra-${Date.now().toString(36)}-${existingExtras.length + 1}`;
      const nextConfig: CustomMeshConfig = {
        ...customMeshConfig,
        // Default to real-mm & preserveOrigin when assembling multiple CAD part files so their coordinates align
        scaleMode: customMeshConfig.scaleMode ?? 'real-mm',
        unitConversion: customMeshConfig.unitConversion ?? '1000mm-per-m',
        mmPerUnit: customMeshConfig.mmPerUnit ?? 1000,
        unitSchemaVersion: customMeshConfig.unitSchemaVersion ?? 2,
        preserveOrigin: customMeshConfig.preserveOrigin ?? true,
        extraParts: [
          ...existingExtras,
          {
            id: newPartId,
            name: file.name,
            rawBuffer,
            role,
          },
        ],
      };
      const rebuilt = rebuildCustomPreset(nextConfig);
      customMeshConfig = nextConfig;
      customPreset = rebuilt.preset;
      customMeshBounds = rebuilt.meshBounds;
      controlPanel.setError(null);
      applyPresetToSimulation(rebuilt.preset, false, false);
      controlPanel.setParams(params);
      syncControlPanelCustomMeshInfo(nextConfig, rebuilt);
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : '追加パーツ (.3MF / .STL) の読み込みに失敗しました。';
      controlPanel.setError(msg);
    }
  };

  const handleRemoveExtraMeshPart = (partId: string): void => {
    if (!customMeshConfig || !customMeshConfig.extraParts) {
      return;
    }
    const nextConfig: CustomMeshConfig = {
      ...customMeshConfig,
      extraParts: customMeshConfig.extraParts.filter((ep) => ep.id !== partId),
    };
    try {
      const rebuilt = rebuildCustomPreset(nextConfig);
      customMeshConfig = nextConfig;
      customPreset = rebuilt.preset;
      customMeshBounds = rebuilt.meshBounds;
      controlPanel.setError(null);
      applyPresetToSimulation(rebuilt.preset, false, false);
      controlPanel.setParams(params);
      syncControlPanelCustomMeshInfo(nextConfig, rebuilt);
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'パーツ削除後の再構築に失敗しました。';
      controlPanel.setError(msg);
    }
  };

  const handleSaveProject = (): void => {
    try {
      const jsonText = serializeProject({
        params,
        colorMode,
        spawnPoints: latestSpawnPoints,
        zones: latestZones,
        customMesh: customMeshConfig,
        camera: sceneManager.getCameraPose(),
        clipping: clippingConfig,
        colorbar: colorbarConfig,
      });
      const blob = new Blob([jsonText], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const timestamp = new Date()
        .toISOString()
        .replace(/[:.]/g, '-')
        .slice(0, 19);
      const link = document.createElement('a');
      link.href = url;
      link.download = `dem-sim-${params.presetId}-${timestamp}.demsim.json`;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      controlPanel.setError(null);
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'プロジェクトの保存に失敗しました。';
      controlPanel.setError(msg);
    }
  };

  const handleLoadProjectFile = async (file: File): Promise<void> => {
    if (!file.name.toLowerCase().endsWith('.json')) {
      controlPanel.setError(
        '拡張子が .json または .demsim.json のファイルを選択してください。'
      );
      return;
    }

    try {
      const text = await file.text();
      const { data, customMeshBuffer, extraMeshParts } = parseProjectJson(text);

      params = { ...data.params };
      colorMode = data.colorMode;

      if (data.customMesh && customMeshBuffer) {
        const nextConfig: CustomMeshConfig = {
          name: data.customMesh.name,
          rawBuffer: customMeshBuffer,
          zUpToYUp: data.customMesh.zUpToYUp,
          scale: data.customMesh.scale,
          addFloor: data.customMesh.addFloor,
          spawnerLocation: data.customMesh.spawnerLocation,
          scaleMode: data.customMesh.scaleMode,
          unitConversion: data.customMesh.unitConversion,
          mmPerUnit: data.customMesh.mmPerUnit,
          unitSchemaVersion: data.customMesh.unitSchemaVersion,
          legacyUnitFallback: data.customMesh.legacyUnitFallback,
          preserveOrigin: data.customMesh.preserveOrigin,
          referenceMaxMm: data.customMesh.referenceMaxMm,
          partRoles: data.customMesh.partRoles,
          partMaterials: data.customMesh.partMaterials,
          materialId: data.customMesh.materialId,
          extraParts: extraMeshParts,
        };
        const rebuilt = rebuildCustomPreset(nextConfig);
        nextConfig.mmPerUnit = nextConfig.mmPerUnit ?? rebuilt.mmPerSimUnit;
        customMeshConfig = nextConfig;
        customPreset = rebuilt.preset;
        customMeshBounds = rebuilt.meshBounds;

        syncControlPanelCustomMeshInfo(nextConfig, rebuilt);

        const targetPreset =
          params.presetId === 'custom-3mf' ? rebuilt.preset : getPreset(params.presetId);
        applyPresetToSimulation(targetPreset, false, false, true);
      } else {
        customMeshConfig = null;
        customPreset = null;
        customMeshBounds = null;
        controlPanel.setCustomMeshInfo(null);

        const safePresetId =
          params.presetId === 'custom-3mf' ? 'hopper' : params.presetId;
        params = { ...params, presetId: safePresetId };
        applyPresetToSimulation(getPreset(safePresetId), false, false, true);
      }

      latestSpawnPoints = data.spawnPoints.map((p) => ({ ...p }));
      latestZones = data.zones.map((z) => ({ ...z }));
      selectedSpawnPointId = latestSpawnPoints[0]?.id ?? null;
      selectedZoneId = latestZones[0]?.id ?? null;

      if (data.clipping) {
        clippingConfig = { ...data.clipping };
        controlPanel.setClippingConfig(clippingConfig, currentPreset.bounds);
        applyClippingToRenderer();
      }
      if (data.colorbar) {
        colorbarConfig = {
          colormap: data.colorbar.colormap,
          scaleMode: data.colorbar.scaleMode,
          ranges: {
            velocity: { ...data.colorbar.ranges.velocity },
            force: { ...data.colorbar.ranges.force },
            residenceAge: { ...data.colorbar.ranges.residenceAge },
          },
        };
        params = {
          ...params,
          rtdAgeScaleMax: colorbarConfig.ranges.residenceAge.max,
        };
      }

      controlPanel.setError(null);
      controlPanel.setParams(params);
      applyInitialAnglePreview();
      controlPanel.setColorMode(colorMode);
      colorbarOverlay.setState(
        colorMode,
        colorbarConfig,
        latestZones,
        params.particleTypes
      );
      renderLastCppFrame();
      controlPanel.setSpawnPoints(latestSpawnPoints, selectedSpawnPointId);
      controlPanel.setZones(latestZones, selectedZoneId);
      boundaryMesh.updateSpawnPoints(latestSpawnPoints, selectedSpawnPointId);
      boundaryMesh.updateZones(latestZones, selectedZoneId);

      if (data.camera) {
        sceneManager.setCameraPose(data.camera);
      } else {
        sceneManager.fitBounds(currentPreset.bounds);
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : '保存ファイルの読み込みに失敗しました。';
      controlPanel.setError(msg);
    }
  };

  const setToolMode = (nextMode: ToolMode): void => {
    toolMode = nextMode;
    sceneManager.setToolMode(nextMode);
    controlPanel.setToolMode(nextMode);
    viewportOverlay?.setToolMode(nextMode);
    viewportEl.dataset.toolMode = nextMode;
    interaction.active = false;
  };

  const startCppRunAction = (): void => {
    void (async () => {
      controlPanel.setError(null);
      const health = await cppClient.checkHealth();
      cppReachable = Boolean(health?.ok);
      const threads = health?.openmpThreads ?? 0;
      controlPanel.setCppServerHealth(cppReachable, threads);
      topBar?.setCppHealth(cppReachable, threads);
      if (!cppReachable) {
        const msg = 'C++ サーバーに接続できません。ターミナルで `npm run cpp:server` を起動してください。';
        controlPanel.setError(msg);
        controlPanel.setCppStatus(null, false);
        return;
      }
      try {
        const status = await cppClient.startRun(buildActiveCppPayload());
        applyCppStatusSnapshot(status);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'C++ 計算開始に失敗しました。';
        controlPanel.setError(msg);
      }
    })();
  };

  const stopCppRunAction = (): void => {
    void (async () => {
      try {
        const stopped = await cppClient.stopRun();
        applyCppStatusSnapshot(stopped);
      } catch (err) {
        controlPanel.setError(err instanceof Error ? err.message : '安全停止に失敗しました。');
      }
    })();
  };

  const applyHistorySnapshot = (snap: {
    params: SimParams;
    spawnPoints: SpawnPoint3D[];
    zones: RegionZone3D[];
  }): void => {
    suppressHistoryPush = true;
    try {
      params = {
        ...snap.params,
        particleTypes: cloneParticleTypes(snap.params.particleTypes),
        interactionMatrix: cloneInteractionMatrix(snap.params.interactionMatrix),
        ...(snap.params.cpp ? { cpp: { ...snap.params.cpp } } : {}),
      };
      latestSpawnPoints = snap.spawnPoints.map((p) => ({ ...p }));
      latestZones = snap.zones.map((z) => ({ ...z }));
      controlPanel.setParams(params);
      applyInitialAnglePreview();
      controlPanel.setSpawnPoints(latestSpawnPoints, selectedSpawnPointId);
      controlPanel.setZones(latestZones, selectedZoneId);
      boundaryMesh.updateSpawnPoints(latestSpawnPoints, selectedSpawnPointId);
      boundaryMesh.updateZones(latestZones, selectedZoneId);
      colorbarOverlay.updateZones(latestZones);
    } finally {
      suppressHistoryPush = false;
      syncUndoRedoButtons();
    }
  };

  const handleUndo = (): void => {
    const prev = historyStack?.undo();
    if (prev) applyHistorySnapshot(prev);
  };

  const handleRedo = (): void => {
    const next = historyStack?.redo();
    if (next) applyHistorySnapshot(next);
  };

  controlPanel = new ControlPanel(
    appRoot,
    params,
    colorMode,
    toolMode,
    {
      onParamsChange: (nextParams) => {
        const meshMotionModeChanged =
          nextParams.meshMotionMode !== params.meshMotionMode;
        const initialAngleChanged =
          (nextParams.initialRotationAngleDeg ?? 0) !==
          (params.initialRotationAngleDeg ?? 0);
        const ageScaleChanged =
          nextParams.rtdAgeScaleMax !== params.rtdAgeScaleMax;
        const typeColorsOrEnabledChanged = nextParams.particleTypes.some(
          (t, i) =>
            t.colorHex !== params.particleTypes[i]?.colorHex ||
            t.enabled !== params.particleTypes[i]?.enabled ||
            t.label !== params.particleTypes[i]?.label
        );
        params = nextParams;
        if (initialAngleChanged || meshMotionModeChanged) {
          applyInitialAnglePreview();
        }
        if (meshMotionModeChanged && customPreset && customMeshBounds) {
          const nextGate = computeCustomMeshMeasurementGate(
            customMeshBounds,
            params.meshMotionMode
          );
          customPreset.measurementGate = nextGate;
          if (currentPreset.id === 'custom-3mf') {
            currentPreset.measurementGate = nextGate;
            boundaryMesh.setPreset(currentPreset);
            applyClippingToRenderer();
          }
        }
        if (typeColorsOrEnabledChanged) {
          colorbarOverlay.updateParticleTypes(params.particleTypes);
          if (colorMode === 'type') {
            renderLastCppFrame();
          }
        }
        if (ageScaleChanged) {
          colorbarConfig.ranges.residenceAge.max = params.rtdAgeScaleMax;
          colorbarOverlay.setState(
            colorMode,
            colorbarConfig,
            latestZones,
            params.particleTypes
          );
          if (colorMode === 'residenceAge') {
            renderLastCppFrame();
          }
        }
        pushHistoryState(450);
      },
      onPresetChange: (presetId) => {
        controlPanel.setError(null);
        if (presetId === 'custom-3mf') {
          if (!customPreset) {
            controlPanel.setParams(params);
            return;
          }
          applyPresetToSimulation(customPreset, true, true);
          controlPanel.setParams(params);
          return;
        }
        loadScenario(presetId, true);
        controlPanel.setParams(params);
      },
      onColorModeChange: (mode) => {
        colorMode = mode;
        colorbarOverlay.setState(
          colorMode,
          colorbarConfig,
          latestZones,
          params.particleTypes
        );
        renderLastCppFrame();
      },
      onClippingChange: (nextClipping) => {
        clippingConfig = { ...nextClipping };
        applyClippingToRenderer();
      },
      onLoad3MFFile: (file) => {
        void handleLoad3MFFile(file);
      },
      onCustomMeshConfigChange: (patch) => {
        handleCustomMeshConfigChange(patch);
      },
      onAddExtraMeshPart: (file, role) => {
        void handleAddExtraMeshPart(file, role);
      },
      onRemoveExtraMeshPart: (partId) => {
        handleRemoveExtraMeshPart(partId);
      },
      onOptimizeRotaryExperiment: () => {
        const bounds = customMeshBounds ?? currentPreset.bounds;
        const optimized = optimizeRotaryReactorSetup({
          meshBounds: bounds,
          params,
          zones: latestZones,
          spawnPoints: latestSpawnPoints,
        });
        params = optimized.params;
        latestZones = optimized.zones;
        latestSpawnPoints = optimized.spawnPoints;
        selectedSpawnPointId = latestSpawnPoints[0]?.id ?? null;
        selectedZoneId = latestZones[0]?.id ?? null;
        if (customPreset) {
          customPreset.measurementGate = optimized.measurementGate;
        }
        if (currentPreset.id === 'custom-3mf') {
          currentPreset.measurementGate = optimized.measurementGate;
          boundaryMesh.setPreset(currentPreset);
          applyClippingToRenderer();
        }
        controlPanel.setParams(params);
        controlPanel.setSpawnPoints(latestSpawnPoints, selectedSpawnPointId);
        controlPanel.setZones(latestZones, selectedZoneId);
        boundaryMesh.updateSpawnPoints(latestSpawnPoints, selectedSpawnPointId);
        boundaryMesh.updateZones(latestZones, selectedZoneId);
        colorbarOverlay.setState(
          colorMode,
          colorbarConfig,
          latestZones,
          params.particleTypes
        );
      },
      onSpawnPointsChange: (points) => {
        latestSpawnPoints = points.map((p) => ({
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
        if (
          selectedSpawnPointId &&
          !latestSpawnPoints.some((p) => p.id === selectedSpawnPointId)
        ) {
          selectedSpawnPointId = latestSpawnPoints[0]?.id ?? null;
        }
        boundaryMesh.updateSpawnPoints(latestSpawnPoints, selectedSpawnPointId);
        pushHistoryState(350);
      },
      onSelectSpawnPoint: (id) => {
        selectedSpawnPointId = id;
        boundaryMesh.updateSpawnPoints(latestSpawnPoints, selectedSpawnPointId);
        const found = id ? latestSpawnPoints.find((p) => p.id === id) : null;
        if (found) viewportOverlay?.inspectSpawnPoint(found);
        else viewportOverlay?.hideInspector();
      },
      onZonesChange: (zones) => {
        latestZones = zones.map((z) => ({ ...z }));
        if (
          selectedZoneId &&
          !latestZones.some((z) => z.id === selectedZoneId)
        ) {
          selectedZoneId = latestZones[0]?.id ?? null;
        }
        boundaryMesh.updateZones(latestZones, selectedZoneId);
        colorbarOverlay.updateZones(latestZones);
        if (selectedZoneId) {
          const z = latestZones.find((item) => item.id === selectedZoneId);
          if (z) viewportOverlay?.inspectZone(z);
        }
        pushHistoryState(350);
      },
      onSelectZone: (id) => {
        selectedZoneId = id;
        boundaryMesh.updateZones(latestZones, selectedZoneId);
        const found = id ? latestZones.find((z) => z.id === selectedZoneId) : null;
        if (found) viewportOverlay?.inspectZone(found);
        else viewportOverlay?.hideInspector();
      },
      onSaveProject: () => {
        handleSaveProject();
      },
      onLoadProjectFile: (file) => {
        void handleLoadProjectFile(file);
      },
      onStepChange: (step) => {
        topBar?.setActiveStep(step);
      },
      onCppConfigChange: (cppCfg) => {
        params = { ...params, cpp: cppCfg };
        pushHistoryState(450);
      },
      onCppStartRun: () => {
        startCppRunAction();
      },
      onCppPauseResume: () => {
        void (async () => {
          try {
            const next =
              lastCppStatus?.status === 'paused'
                ? await cppClient.resumeRun()
                : await cppClient.pauseRun();
            applyCppStatusSnapshot(next);
          } catch (err) {
            controlPanel.setError(err instanceof Error ? err.message : '一時停止操作に失敗しました。');
          }
        })();
      },
      onCppStopRun: () => {
        stopCppRunAction();
      },
      onCppExport: (kind) => {
        cppClient.downloadExport(kind);
      },
      onExportPublicationFigure: (kind, format) => {
        void (async () => {
          try {
            controlPanel.setError(null);
            const timestamp = new Date()
              .toISOString()
              .replace(/[:.]/g, '-')
              .slice(0, 19);
            await exportPublicationFigure(
              kind,
              format,
              {
                history: lastCppHistory,
                packingSeries: lastCppPackingSeries,
                selfSealThreshold: latestZones.find((z) => z.role === 'mechanism')?.selfSealThreshold,
                settlingDurationSec: params.cpp?.settling?.enabled
                  ? params.cpp.settling.maxSettlingTimeSec
                  : undefined,
                titleNote: `${params.presetId} · ${Math.round(
                  lastCppStatus?.currentRpm ??
                    (Math.abs(params.meshMotionSpeed || params.drumSpeed || 0) * 60) / (2 * Math.PI)
                )} rpm`,
              },
              `dem-pub-${kind}-${params.presetId}-${timestamp}`
            );
          } catch (err) {
            controlPanel.setError(
              err instanceof Error && err.message
                ? err.message
                : '論文用図表のエクスポートに失敗しました。'
            );
          }
        })();
      },
      onCapturePublicationPng: (transparent) => {
        try {
          controlPanel.setError(null);
          const dataUrl = sceneManager.capturePublicationScreenshotDataUrl(transparent);
          const timestamp = new Date()
            .toISOString()
            .replace(/[:.]/g, '-')
            .slice(0, 19);
          const link = document.createElement('a');
          link.href = dataUrl;
          const bgTag = transparent ? 'transparent' : 'white';
          link.download = `dem-pub-3d-${bgTag}-${params.presetId}-t${latestStats.simTime.toFixed(2)}s-${timestamp}.png`;
          document.body.append(link);
          link.click();
          link.remove();
        } catch (err) {
          controlPanel.setError(
            err instanceof Error && err.message
              ? err.message
              : '論文用 3D スクリーンショットの保存に失敗しました。'
          );
        }
      },
    },
    PRESET_LIST
  );

  topBar = new TopCommandBar(appRoot, {
    onSelectStep: (step) => {
      controlPanel.setCollapsed(false);
      controlPanel.setActiveTab(step, false);
    },
    onProjectNameChange: (name) => {
      document.title = `${name} — DEM Lab`;
    },
    onSaveProject: () => handleSaveProject(),
    onLoadProjectClick: () => controlPanel.triggerLoadProjectPicker(),
    onUndo: () => handleUndo(),
    onRedo: () => handleRedo(),
    onCheckCppHealth: () => {
      void refreshCppHealth();
      controlPanel.setCollapsed(false);
      controlPanel.setActiveTab('run', true);
    },
    onPrimaryAction: () => {
      const isRunning = lastCppStatus?.status === 'running' || lastCppStatus?.status === 'paused';
      if (isRunning) {
        stopCppRunAction();
      } else {
        controlPanel.setCollapsed(false);
        controlPanel.setActiveTab('run', true);
        startCppRunAction();
      }
    },
    onToggleTheme: () => applyTheme(currentTheme === 'dark' ? 'light' : 'dark'),
    onOpenGuide: () => onboardingModal.open(),
  });

  viewportOverlay = new ViewportOverlay(appRoot, toolMode, {
    onToolModeChange: (mode) => setToolMode(mode),
    onCameraViewPreset: (view) => sceneManager.setViewPreset(view),
    onToggleCoordinates: (visible) => {
      sceneManager.setShowCoordinates(visible);
    },
    onCloseInspector: () => {
      selectedZoneId = null;
      selectedSpawnPointId = null;
      boundaryMesh.updateZones(latestZones, null);
      boundaryMesh.updateSpawnPoints(latestSpawnPoints, null);
    },
    onUpdateZoneRole: (zoneId, role) => {
      latestZones = latestZones.map((z) => (z.id === zoneId ? { ...z, role } : z));
      controlPanel.setZones(latestZones, selectedZoneId);
      boundaryMesh.updateZones(latestZones, selectedZoneId);
      colorbarOverlay.updateZones(latestZones);
      const updated = latestZones.find((z) => z.id === zoneId);
      if (updated) viewportOverlay.inspectZone(updated);
      pushHistoryState(200);
    },
    onJumpToStep: (step) => {
      controlPanel.setCollapsed(false);
      controlPanel.setActiveTab(step, true);
    },
  });

  replayBar = new ReplayBar(viewportEl, {
    onSeekFrame: (_index, frame) => {
      applyReplayFrame(frame);
    },
    onInterpolateFrame: (frameA, frameB, alpha) => {
      applyInterpolatedReplayFrame(frameA, frameB, alpha);
    },
  });
  syncReplayBarVisibility(lastCppStatus);

  onboardingModal = new OnboardingModal(appRoot, {
    onSelectStep: (step) => {
      controlPanel.setCollapsed(false);
      controlPanel.setActiveTab(step, true);
    },
  });

  historyStack = new WorkbenchHistoryStack({
    params,
    spawnPoints: latestSpawnPoints,
    zones: latestZones,
  });
  syncUndoRedoButtons();

  try {
    const savedTheme = window.localStorage.getItem('dem_lab_theme');
    if (savedTheme === 'light' || savedTheme === 'dark') {
      applyTheme(savedTheme);
    }
  } catch {
    // Ignore storage restrictions
  }

  colorbarOverlay = new ColorbarOverlay(
    appRoot,
    colorMode,
    colorbarConfig,
    {
      onConfigChange: (nextConfig) => {
        colorbarConfig = nextConfig;
        if (
          colorMode === 'residenceAge' &&
          colorbarConfig.ranges.residenceAge.max !== params.rtdAgeScaleMax
        ) {
          params = {
            ...params,
            rtdAgeScaleMax: colorbarConfig.ranges.residenceAge.max,
          };
          controlPanel.setParams(params);
        }
        renderLastCppFrame();
      },
      onAutoFit: () => {
        if (!isContinuousColorMode(colorMode)) return;
        if (!lastCppFrameView || lastCppRenderedCount <= 0) return;
        const targetMode = colorMode;
        const measured = measureCompactScalarRange(
          lastCppRenderedCount,
          lastCppFrameView,
          targetMode
        );
        const minVal = Number(measured.min.toFixed(3));
        const maxRaw = measured.p99 > measured.min + 1e-4 ? measured.p99 : measured.min + 0.5;
        const maxVal = Number(maxRaw.toFixed(3));
        colorbarConfig.ranges[targetMode] = {
          min: minVal,
          max: maxVal,
          locked: true,
        };
        if (targetMode === 'residenceAge') {
          params = { ...params, rtdAgeScaleMax: maxVal };
          controlPanel.setParams(params);
        }
        colorbarOverlay.setState(
          colorMode,
          colorbarConfig,
          latestZones,
          params.particleTypes
        );
        renderLastCppFrame();
      },
    }
  );

  // Initialize default scenario ('hopper')
  applyPresetToSimulation(getPreset('hopper'), true, true);
  controlPanel.setParams(params);
  colorbarOverlay.setState(
    colorMode,
    colorbarConfig,
    latestZones,
    params.particleTypes
  );

  // Drag & drop .3MF / .STL / .JSON handling on viewportEl
  let dragDepth = 0;

  const hideDropzone = (): void => {
    dragDepth = 0;
    dropzoneEl.classList.remove('is-visible');
  };

  const handleViewportDragEnter = (e: DragEvent): void => {
    if (!hasFilePayload(e)) {
      return;
    }
    e.preventDefault();
    dragDepth += 1;
    dropzoneEl.classList.add('is-visible');
  };

  const handleViewportDragOver = (e: DragEvent): void => {
    if (!hasFilePayload(e)) {
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
    dropzoneEl.classList.add('is-visible');
  };

  const handleViewportDragLeave = (e: DragEvent): void => {
    if (!hasFilePayload(e)) {
      return;
    }
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      dropzoneEl.classList.remove('is-visible');
    }
  };

  const handleViewportDrop = (e: DragEvent): void => {
    if (!hasFilePayload(e)) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    hideDropzone();
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      if (file.name.toLowerCase().endsWith('.json')) {
        void handleLoadProjectFile(file);
      } else {
        void handleLoad3MFFile(file);
      }
    }
  };

  const handleWindowDragPrevent = (e: DragEvent): void => {
    if (hasFilePayload(e)) {
      e.preventDefault();
    }
  };

  viewportEl.addEventListener('dragenter', handleViewportDragEnter);
  viewportEl.addEventListener('dragover', handleViewportDragOver);
  viewportEl.addEventListener('dragleave', handleViewportDragLeave);
  viewportEl.addEventListener('drop', handleViewportDrop);
  window.addEventListener('dragover', handleWindowDragPrevent);
  window.addEventListener('drop', handleWindowDragPrevent);

  // Pointer interaction wiring (placement clicks only; camera orbits via OrbitControls)
  const canvasEl = sceneManager.renderer.domElement;

  const handlePointerDown = (e: PointerEvent): void => {
    interaction.active = false;
    if (toolMode === 'camera' || e.button !== 0) {
      return;
    }
    if (toolMode === 'place-spawner') {
      const hit = sceneManager.screenToWorldOnTargetPlane(
        e.clientX,
        e.clientY
      );
      if (!hit) {
        return;
      }
      const tpl = controlPanel.getDefaultSpawnTemplate();
      interaction.radius = tpl.radius;
      const newPoint: SpawnPoint3D = {
        id: `sp-place-${Date.now().toString(36)}-${placedSpawnSeq++}`,
        name: `Spawn #${latestSpawnPoints.length + 1}`,
        x: Number(hit.x.toFixed(4)),
        y: Number(hit.y.toFixed(4)),
        z: Number(hit.z.toFixed(4)),
        radius: tpl.radius,
        quantity: tpl.quantity,
        emitted: 0,
        rate: tpl.rate,
        useGlobalRate: false,
        enabled: true,
      };
      latestSpawnPoints = [...latestSpawnPoints, newPoint];
      selectedSpawnPointId = newPoint.id;
      controlPanel.setSpawnPoints(latestSpawnPoints, selectedSpawnPointId);
      boundaryMesh.updateSpawnPoints(latestSpawnPoints, selectedSpawnPointId);
      return;
    }
    if (toolMode === 'place-zone') {
      const hit = sceneManager.screenToWorldOnTargetPlane(
        e.clientX,
        e.clientY
      );
      if (!hit) {
        return;
      }
      const colorHex =
        ZONE_PALETTE_HEX[latestZones.length % ZONE_PALETTE_HEX.length];
      const zoneGeom = defaultZoneGeometryForBounds(
        customMeshBounds ?? currentPreset.bounds,
        latestZones.length
      );
      const newZone: RegionZone3D = {
        id: `zone-place-${Date.now().toString(36)}-${placedZoneSeq++}`,
        label: `Zone #${latestZones.length + 1}`,
        x: Number(hit.x.toFixed(6)),
        y: Number(hit.y.toFixed(6)),
        z: Number(hit.z.toFixed(6)),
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
      };
      latestZones = [...latestZones, newZone];
      selectedZoneId = newZone.id;
      controlPanel.setZones(latestZones, selectedZoneId);
      boundaryMesh.updateZones(latestZones, selectedZoneId);
      colorbarOverlay.updateZones(latestZones);
      return;
    }
  };

  const handlePointerEnd = (): void => {
    interaction.active = false;
  };

  const handleKeyDown = (e: KeyboardEvent): void => {
    if ((e.metaKey || e.ctrlKey) && !isTextInputElement(e.target)) {
      const lower = e.key.toLowerCase();
      if (lower === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (lower === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
    }

    if (e.metaKey || e.ctrlKey || e.altKey || isTextInputElement(e.target)) {
      return;
    }

    if (e.key === '1') {
      setToolMode('camera');
    } else if (e.key === '2') {
      setToolMode('place-spawner');
    } else if (e.key === '3') {
      setToolMode('place-zone');
    }
  };

  canvasEl.addEventListener('pointerdown', handlePointerDown);
  canvasEl.addEventListener('pointercancel', handlePointerEnd);
  canvasEl.addEventListener('pointerleave', handlePointerEnd);
  window.addEventListener('keydown', handleKeyDown);
  window.addEventListener('blur', handlePointerEnd);

  // Main 60fps 3D render loop
  let lastTime = performance.now();
  let rafId = 0;

  const animate = (now: number): void => {
    rafId = requestAnimationFrame(animate);

    const rawDt = Math.max(0, (now - lastTime) / 1000);
    lastTime = now;

    if (rawDt > 0.0001 && rawDt < 1.0) {
      const instantFps = 1 / rawDt;
      smoothedFps = smoothedFps * (1 - FPS_EMA_ALPHA) + instantFps * FPS_EMA_ALPHA;
    }

    boundaryMesh.updateInteractionGuide(interaction);
    sceneManager.render();

    const displayStats: SimStats = {
      ...latestStats,
      fps: smoothedFps,
    };

    hud.update(
      displayStats,
      currentPreset.measurementGate.label,
      interaction,
      toolMode,
      latestZones,
      latestOutsideCount
    );
  };

  rafId = requestAnimationFrame(animate);
  void refreshCppHealth();
  if (onboardingModal.shouldAutoOpen()) {
    onboardingModal.open();
  }

  const cleanup = (): void => {
    cancelAnimationFrame(rafId);
    viewportEl.removeEventListener('dragenter', handleViewportDragEnter);
    viewportEl.removeEventListener('dragover', handleViewportDragOver);
    viewportEl.removeEventListener('dragleave', handleViewportDragLeave);
    viewportEl.removeEventListener('drop', handleViewportDrop);
    window.removeEventListener('dragover', handleWindowDragPrevent);
    window.removeEventListener('drop', handleWindowDragPrevent);
    canvasEl.removeEventListener('pointerdown', handlePointerDown);
    canvasEl.removeEventListener('pointercancel', handlePointerEnd);
    canvasEl.removeEventListener('pointerleave', handlePointerEnd);
    window.removeEventListener('keydown', handleKeyDown);
    window.removeEventListener('blur', handlePointerEnd);
    cppClient.dispose();
    topBar.dispose();
    viewportOverlay.dispose();
    replayBar?.dispose();
    onboardingModal.dispose();
    colorbarOverlay.dispose();
    controlPanel.dispose();
    hud.dispose();
    particleMesh.dispose();
    boundaryMesh.dispose();
    sceneManager.dispose();
  };

  window.addEventListener('beforeunload', cleanup, { once: true });
}

bootstrap();
