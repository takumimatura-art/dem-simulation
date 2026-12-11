import {
  RegionZone3D,
  SimParams,
  SpawnPoint3D,
  cloneInteractionMatrix,
  cloneParticleTypes,
} from '../types/sim';

export interface WorkbenchSnapshot {
  params: SimParams;
  spawnPoints: SpawnPoint3D[];
  zones: RegionZone3D[];
}

function cloneSnapshot(snap: WorkbenchSnapshot): WorkbenchSnapshot {
  return {
    params: {
      ...snap.params,
      particleTypes: cloneParticleTypes(snap.params.particleTypes),
      interactionMatrix: cloneInteractionMatrix(snap.params.interactionMatrix),
      ...(snap.params.cpp ? { cpp: { ...snap.params.cpp } } : {}),
    },
    spawnPoints: snap.spawnPoints.map((sp) => ({
      ...sp,
      ...(sp.initialVelocity
        ? {
            initialVelocity: [
              sp.initialVelocity[0],
              sp.initialVelocity[1],
              sp.initialVelocity[2],
            ] as [number, number, number],
          }
        : {}),
    })),
    zones: snap.zones.map((z) => ({ ...z })),
  };
}

/**
 * Bounded Undo / Redo snapshot stack for simulation parameters, spawn points, and zones.
 */
export class WorkbenchHistoryStack {
  private readonly maxEntries: number;
  private entries: WorkbenchSnapshot[] = [];
  private cursor = -1;
  private lastPushMs = 0;

  constructor(initial: WorkbenchSnapshot, maxEntries = 30) {
    this.maxEntries = Math.max(5, maxEntries);
    this.entries = [cloneSnapshot(initial)];
    this.cursor = 0;
  }

  public canUndo(): boolean {
    return this.cursor > 0;
  }

  public canRedo(): boolean {
    return this.cursor >= 0 && this.cursor < this.entries.length - 1;
  }

  /**
   * Pushes a new state; rapid slider drags within `coalesceMs` replace the latest entry cleanly.
   */
  public push(snap: WorkbenchSnapshot, coalesceMs = 450): void {
    const now = Date.now();
    const cloned = cloneSnapshot(snap);

    if (this.cursor < this.entries.length - 1) {
      this.entries = this.entries.slice(0, this.cursor + 1);
    }

    if (this.cursor > 0 && now - this.lastPushMs < coalesceMs) {
      this.entries[this.cursor] = cloned;
      this.lastPushMs = now;
      return;
    }

    this.entries.push(cloned);
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
    this.cursor = this.entries.length - 1;
    this.lastPushMs = now;
  }

  public reset(initial: WorkbenchSnapshot): void {
    this.entries = [cloneSnapshot(initial)];
    this.cursor = 0;
    this.lastPushMs = 0;
  }

  public undo(): WorkbenchSnapshot | null {
    if (!this.canUndo()) return null;
    this.cursor--;
    this.lastPushMs = 0;
    return cloneSnapshot(this.entries[this.cursor]);
  }

  public redo(): WorkbenchSnapshot | null {
    if (!this.canRedo()) return null;
    this.cursor++;
    this.lastPushMs = 0;
    return cloneSnapshot(this.entries[this.cursor]);
  }
}
