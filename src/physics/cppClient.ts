import {
  ConeWall3D,
  CppEngineConfig,
  CppExportKind,
  CppStatusMessage,
  CylinderWall3D,
  DEFAULT_CPP_CONFIG,
  MeshWall3D,
  PresetDefinition,
  QuadWall3D,
  RegionZone3D,
  SavedCustomMeshData,
  SimParams,
  SpawnPoint3D,
} from '../types/sim';
import { resolveZoneRole } from './presets';

export interface CppHealthInfo {
  ok: boolean;
  engine: string;
  status: string;
  openmpThreads: number;
}

export interface CppClientCallbacks {
  onStatus: (msg: CppStatusMessage) => void;
  onFrame: (total: number, rendered: number, view: DataView) => void;
  onConnectionChange?: (connected: boolean) => void;
  onError?: (message: string) => void;
}

const COMPACT_FRAME_MAGIC = 0x4d454443; // "CDEM" LE

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Serializes current Web GUI setup into the payload consumed by `dem_cpp/server/app.py`.
 * Sends already-transformed `meshParts` for `custom-3mf` so CAD boundaries align 1:1 with Three.js.
 */
export function buildCppProjectPayload(input: {
  params: SimParams;
  cppConfig: CppEngineConfig;
  spawnPoints: readonly SpawnPoint3D[];
  zones: readonly RegionZone3D[];
  preset: PresetDefinition;
  siDensityOverrideKgM3?: number;
  customMeshSaved?: {
    name: string;
    zUpToYUp: boolean;
    scale: number;
    addFloor: boolean;
    spawnerLocation: 'above' | 'center';
    rawBuffer: ArrayBuffer;
    scaleMode?: 'auto' | 'real-mm';
    unitConversion?: '100mm-per-unit' | '1000mm-per-m' | 'raw-1to1';
    mmPerUnit?: number;
    unitSchemaVersion?: number;
    legacyUnitFallback?: boolean;
    preserveOrigin?: boolean;
    referenceMaxMm?: number;
    partRoles?: Record<string, 'rotating' | 'stationary'>;
    partMaterials?: Record<string, number>;
    materialId?: number;
  } | null;
}): Record<string, unknown> {
  const cpp = input.cppConfig ?? DEFAULT_CPP_CONFIG;
  const particleTypes = input.params.particleTypes.map((pt, idx) => {
    const rawDensity = Math.max(10, pt.density);
    const ratioVsA =
      input.params.particleTypes[0].density > 1e-6
        ? rawDensity / input.params.particleTypes[0].density
        : 1.0;
    const siDensity =
      input.siDensityOverrideKgM3 !== undefined
        ? idx === 0
          ? Math.max(10, input.siDensityOverrideKgM3)
          : Math.max(10, input.siDensityOverrideKgM3 * ratioVsA)
        : rawDensity;
    return {
      ...pt,
      density: siDensity,
      youngsModulusPa: cpp.youngsModulusPa,
      poissonRatio: cpp.poissonRatio,
    };
  });

  // Collect triangular mesh parts directly from active preset boundaries so C++ matches GUI scale/origin identically
  let meshParts:
    | { name: string; isStationary: boolean; materialId: number; vertices: number[] }[]
    | undefined;
  if (input.params.presetId === 'custom-3mf') {
    const partsMap = new Map<
      string,
      { name: string; isStationary: boolean; materialId: number; vertices: number[] }
    >();
    for (const b of input.preset.boundaries) {
      if (b.kind === 'mesh') {
        const mb = b as MeshWall3D;
        const arr = new Array<number>(mb.triangles.length);
        for (let i = 0; i < mb.triangles.length; i++) arr[i] = mb.triangles[i];
        const key = mb.partId || mb.name || `part-${partsMap.size + 1}`;
        partsMap.set(key, {
          name: mb.name || key,
          isStationary: Boolean(mb.isStationary),
          materialId: Math.max(0, Math.round(mb.materialId ?? 0)),
          vertices: arr,
        });
      }
    }
    if (partsMap.size > 0) {
      meshParts = Array.from(partsMap.values());
    }
  }

  // Unit metadata travels with both paths: the raw-CAD fallback needs it to
  // reproduce the GUI scale server-side (previously it silently fell back to
  // auto-fit), and the inline meshParts path needs it for run logging.
  const unitMeta: Partial<SavedCustomMeshData> = input.customMeshSaved
    ? {
        scaleMode: input.customMeshSaved.scaleMode ?? 'real-mm',
        // mmPerUnit is authoritative; label follows it when it is a preset.
        unitConversion:
          input.customMeshSaved.mmPerUnit === 100
            ? '100mm-per-unit'
            : input.customMeshSaved.mmPerUnit === 1
              ? 'raw-1to1'
              : input.customMeshSaved.mmPerUnit === 1000
                ? '1000mm-per-m'
                : (input.customMeshSaved.unitConversion ??
                  ((input.customMeshSaved.scaleMode ?? 'real-mm') === 'auto'
                    ? '100mm-per-unit'
                    : '1000mm-per-m')),
        mmPerUnit:
          input.customMeshSaved.mmPerUnit ??
          (input.customMeshSaved.unitConversion === '100mm-per-unit'
            ? 100
            : input.customMeshSaved.unitConversion === 'raw-1to1'
              ? 1
              : 1000),
        unitSchemaVersion: input.customMeshSaved.unitSchemaVersion ?? 2,
        ...(input.customMeshSaved.legacyUnitFallback
          ? { legacyUnitFallback: true }
          : {}),
        ...(input.customMeshSaved.preserveOrigin !== undefined
          ? { preserveOrigin: Boolean(input.customMeshSaved.preserveOrigin) }
          : {}),
        ...(input.customMeshSaved.referenceMaxMm !== undefined
          ? { referenceMaxMm: input.customMeshSaved.referenceMaxMm }
          : {}),
      }
    : {};
  let customMesh: Partial<SavedCustomMeshData> | null = null;
  if (input.customMeshSaved && !meshParts) {
    customMesh = {
      name: input.customMeshSaved.name,
      zUpToYUp: input.customMeshSaved.zUpToYUp,
      scale: input.customMeshSaved.scale,
      addFloor: input.customMeshSaved.addFloor,
      spawnerLocation: input.customMeshSaved.spawnerLocation,
      ...unitMeta,
      ...(input.customMeshSaved.partRoles
        ? { partRoles: { ...input.customMeshSaved.partRoles } }
        : {}),
      dataBase64: arrayBufferToBase64(input.customMeshSaved.rawBuffer),
      ...(input.customMeshSaved.partMaterials
        ? { partMaterials: { ...input.customMeshSaved.partMaterials } }
        : {}),
      ...(input.customMeshSaved.materialId !== undefined
        ? { materialId: input.customMeshSaved.materialId }
        : {}),
    };
  } else if (input.customMeshSaved) {
    customMesh = {
      name: input.customMeshSaved.name,
      addFloor: input.customMeshSaved.addFloor,
      ...unitMeta,
    };
  }

  let presetGeometry: Record<string, unknown> | undefined;
  if (input.params.presetId !== 'custom-3mf') {
    const quads: QuadWall3D[] = [];
    const cylinders: CylinderWall3D[] = [];
    const cones: ConeWall3D[] = [];
    for (const b of input.preset.boundaries) {
      if (b.kind === 'quad') quads.push(b);
      else if (b.kind === 'cylinder') cylinders.push(b);
      else if (b.kind === 'cone') cones.push(b);
    }
    presetGeometry = {
      name: input.preset.name,
      bounds: input.preset.bounds,
      quads,
      cylinders,
      cones,
      hasRotatingDrum: input.preset.hasRotatingDrum,
      drumCenter: input.preset.drumCenter ?? { x: 0, y: 0, z: 0 },
      drumRadius: input.preset.drumRadius ?? 0,
      drumHalfLength: input.preset.drumHalfLength ?? 0,
      defaultDrumSpeed: input.preset.defaultDrumSpeed,
      initialFill: input.preset.initialFill ?? null,
      measurementGate: input.preset.measurementGate,
    };
  }

  const isBatchSettle = cpp.experimentMode === 'batch-settle';
  const isSpawnThenRotate = cpp.experimentMode === 'spawn-then-rotate';
  const legacyCount = Math.max(0, Math.round(cpp.batchFillCount ?? 4000));
  const legacyTarget = cpp.batchTargetZone ?? 'right-chamber';
  const rightCount =
    cpp.batchRightCount !== undefined
      ? Math.max(0, Math.round(cpp.batchRightCount))
      : legacyTarget === 'right-chamber'
        ? legacyCount
        : 0;
  const leftCount =
    cpp.batchLeftCount !== undefined
      ? Math.max(0, Math.round(cpp.batchLeftCount))
      : legacyTarget === 'left-chamber'
        ? legacyCount
        : 0;
  const rightParticleType = cpp.batchRightParticleType ?? -1;
  const leftParticleType = cpp.batchLeftParticleType ?? -1;
  const targetMassKg = Math.max(0, cpp.batchTargetMassKg ?? 0);
  const useDualCounts = !(targetMassKg > 0 && leftCount === 0);
  const batchInitialFill = isBatchSettle
    ? {
        enabled: true,
        count: rightCount + leftCount,
        ...(useDualCounts
          ? {
              rightCount,
              leftCount,
              rightParticleType,
              leftParticleType,
            }
          : {
              targetMassKg,
              targetZone: legacyTarget,
            }),
        avoidMeshCollision: true,
      }
    : undefined;

  const effectiveCpp = {
    ...cpp,
    // project_loader.py checks cpp.initialRotationAngleDeg before params.*
    ...(input.params.initialRotationAngleDeg !== undefined
      ? { initialRotationAngleDeg: input.params.initialRotationAngleDeg }
      : {}),
    settling: isBatchSettle
      ? {
          enabled: cpp.settling?.enabled ?? true,
          waitForSpawners: false,
          maxSettlingTimeSec: cpp.settling?.maxSettlingTimeSec ?? 1.5,
          velocityThresholdMS: cpp.settling?.velocityThresholdMS ?? 0.015,
          rampUpTimeSec: cpp.settling?.rampUpTimeSec ?? 0.05,
        }
      : isSpawnThenRotate
        ? {
            enabled: true,
            waitForSpawners: true,
            maxSettlingTimeSec: cpp.settling?.maxSettlingTimeSec ?? 1.5,
            velocityThresholdMS: cpp.settling?.velocityThresholdMS ?? 0.015,
            rampUpTimeSec: cpp.settling?.rampUpTimeSec ?? 0.05,
          }
        : { enabled: false },
  };

  return {
    project: {
      params: {
        ...input.params,
        particleTypes,
        cpp: effectiveCpp,
      },
      spawnPoints: isBatchSettle
        ? input.spawnPoints.map((sp) => ({ ...sp, enabled: false }))
        : input.spawnPoints,
      zones: input.zones.map((z) => ({ ...z, role: resolveZoneRole(z) })),
      ...(batchInitialFill ? { initialFill: batchInitialFill } : {}),
      ...(meshParts ? { meshParts } : {}),
      ...(presetGeometry ? { presetGeometry } : {}),
      ...(customMesh ? { customMesh } : {}),
    },
    runConfig: {
      targetTimeSec: cpp.targetTimeSec,
      stepDtSec: 1 / 60,
      progressHz: cpp.progressHz,
      maxRenderParticles: cpp.maxRenderParticles,
      vtpIntervalSec: cpp.vtpIntervalSec ?? 0,
    },
  };
}

/**
 * REST + WebSocket client talking to the local Python aiohttp / C++20 OpenMP bridge.
 */
export class CppBackendClient {
  private readonly callbacks: CppClientCallbacks;
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private disposed = false;
  private wsConnected = false;

  constructor(callbacks: CppClientCallbacks) {
    this.callbacks = callbacks;
  }

  public isConnected(): boolean {
    return this.wsConnected;
  }

  public connectWebSocket(): void {
    if (this.disposed || typeof window === 'undefined' || typeof WebSocket === 'undefined') {
      return;
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/api/ws`;
    const ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.disposed) return;
      this.wsConnected = true;
      this.callbacks.onConnectionChange?.(true);
    });

    ws.addEventListener('message', (event) => {
      if (this.disposed) return;
      if (event.data instanceof ArrayBuffer) {
        if (event.data.byteLength < 16) return;
        const view = new DataView(event.data);
        const magic = view.getUint32(0, true);
        if (magic !== COMPACT_FRAME_MAGIC) return;
        const total = view.getUint32(4, true);
        const rendered = view.getUint32(8, true);
        this.callbacks.onFrame(total, rendered, view);
      } else if (typeof event.data === 'string') {
        try {
          const parsed = JSON.parse(event.data) as CppStatusMessage;
          if (parsed && parsed.type === 'status') {
            this.callbacks.onStatus(parsed);
          }
        } catch {
          // Ignore malformed control payload
        }
      }
    });

    ws.addEventListener('close', () => {
      this.wsConnected = false;
      this.callbacks.onConnectionChange?.(false);
      this.ws = null;
      if (!this.disposed) {
        this.scheduleReconnect();
      }
    });

    ws.addEventListener('error', () => {
      this.wsConnected = false;
      this.callbacks.onConnectionChange?.(false);
    });
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connectWebSocket();
    }, 3000);
  }

  public async checkHealth(): Promise<CppHealthInfo | null> {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (!res.ok) return null;
      return (await res.json()) as CppHealthInfo;
    } catch {
      return null;
    }
  }

  public async fetchStatus(): Promise<CppStatusMessage> {
    const res = await fetch('/api/status?series=1', { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: Failed to fetch C++ status`);
    }
    return (await res.json()) as CppStatusMessage;
  }

  public async startRun(payload: Record<string, unknown>): Promise<CppStatusMessage> {
    this.connectWebSocket();
    return this.postJson('/api/run', payload);
  }

  public async stopRun(): Promise<CppStatusMessage> {
    return this.postJson('/api/stop', {});
  }

  public async pauseRun(): Promise<CppStatusMessage> {
    return this.postJson('/api/pause', {});
  }

  public async resumeRun(): Promise<CppStatusMessage> {
    return this.postJson('/api/resume', {});
  }

  public downloadExport(kind: CppExportKind): void {
    let url: string;
    if (kind === 'vtk-particles') {
      url = '/api/export/vtk?kind=particles';
    } else if (kind === 'vtk-mesh') {
      url = '/api/export/vtk?kind=mesh';
    } else if (kind === 'manifest') {
      url = '/api/export/manifest.json';
    } else if (kind === 'pvd-bundle') {
      url = '/api/export/pvd?kind=bundle';
    } else {
      url = `/api/export/${kind}.csv`;
    }
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    document.body.append(a);
    a.click();
    a.remove();
  }

  private async postJson(path: string, body: Record<string, unknown>): Promise<CppStatusMessage> {
    let res: Response;
    try {
      res = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'C++ 計算サーバーに接続できません';
      this.callbacks.onError?.(msg);
      throw new Error(msg);
    }

    const data = (await res.json().catch(() => ({}))) as Partial<CppStatusMessage> & { error?: string };
    if (!res.ok) {
      const errMsg = data.error || `HTTP ${res.status} error`;
      this.callbacks.onError?.(errMsg);
      throw new Error(errMsg);
    }
    return data as CppStatusMessage;
  }

  public dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
