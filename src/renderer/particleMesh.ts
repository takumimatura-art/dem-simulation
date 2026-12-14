import * as THREE from 'three';
import {
  MAX_PARTICLES,
  ZONE_PALETTE_HEX,
  type ColorMode,
  type ColorbarConfig,
  type ParticleTypeConfig,
  type RegionZone3D,
} from '../types/sim';
import {
  COLORMAP_LUT_MAX_INDEX,
  CONTINUOUS_MODE_META,
  createDefaultColorbarConfig,
  getColormapLinearLut,
  hexToLinearRgb,
  normalizeScalarValue,
} from './colormaps';

export function measureCompactScalarRange(
  renderedCount: number,
  view: DataView,
  mode: 'velocity' | 'force' | 'residenceAge'
): { min: number; max: number; p99: number } {
  const HEADER_BYTES = 16;
  const STRIDE_BYTES = 36;
  const maxAvailable = Math.max(0, Math.floor((view.byteLength - HEADER_BYTES) / STRIDE_BYTES));
  const count = Math.max(0, Math.min(renderedCount, maxAvailable));
  if (count === 0) {
    return { min: 0, max: 0, p99: 0 };
  }
  const fieldOffset = mode === 'velocity' ? 16 : mode === 'force' ? 20 : 24;
  const vals = new Float32Array(count);
  let valid = 0;
  for (let i = 0; i < count; i++) {
    const v = view.getFloat32(HEADER_BYTES + i * STRIDE_BYTES + fieldOffset, true);
    if (Number.isFinite(v)) {
      vals[valid++] = v;
    }
  }
  if (valid === 0) {
    return { min: 0, max: 0, p99: 0 };
  }
  const slice = vals.subarray(0, valid);
  slice.sort();
  const p99Idx = Math.min(valid - 1, Math.floor((valid - 1) * 0.99));
  return {
    min: slice[0],
    max: slice[valid - 1],
    p99: slice[p99Idx],
  };
}

/**
 * Single-draw-call InstancedMesh renderer for full-3D C++ DEM particles.
 */
export class ParticleMesh {
  private readonly scene: THREE.Scene;
  private readonly maxParticles: number;
  private readonly geometry: THREE.SphereGeometry;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly mesh: THREE.InstancedMesh;
  private matrixArray: Float32Array;
  private colorArray: Float32Array;
  private matrixAttr: THREE.InstancedBufferAttribute;
  private colorAttr: THREE.InstancedBufferAttribute;
  private readonly tmpRgb: [number, number, number] = [1, 1, 1];

  constructor(scene: THREE.Scene, maxParticles = MAX_PARTICLES) {
    this.scene = scene;
    this.maxParticles = maxParticles;

    this.geometry = new THREE.SphereGeometry(1, 16, 12);
    this.material = new THREE.MeshStandardMaterial({
      roughness: 0.38,
      metalness: 0.12,
    });

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, maxParticles);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;

    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.matrixAttr = this.mesh.instanceMatrix;
    this.matrixArray = this.mesh.instanceMatrix.array as Float32Array;

    this.colorArray = new Float32Array(maxParticles * 3).fill(1);
    const colorAttr = new THREE.InstancedBufferAttribute(this.colorArray, 3);
    colorAttr.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = colorAttr;
    this.colorAttr = colorAttr;

    this.scene.add(this.mesh);
  }

  public clear(): void {
    this.mesh.count = 0;
    this.matrixAttr.clearUpdateRanges();
    this.colorAttr.clearUpdateRanges();
    this.matrixAttr.needsUpdate = true;
    this.colorAttr.needsUpdate = true;
  }

  public setClippingPlanes(planes: THREE.Plane[] | null): void {
    this.material.clippingPlanes = planes;
    this.material.needsUpdate = true;
  }

  /**
   * Unpacks a compact binary frame (`CDEM` header + 36B/particle) streamed from the C++ server.
   */
  public updateFromCompactFrame(
    renderedCount: number,
    view: DataView,
    colorMode: ColorMode,
    zones: readonly RegionZone3D[],
    colorbarConfig: ColorbarConfig | undefined,
    particleTypes: readonly ParticleTypeConfig[] | undefined,
    rtdAgeScaleMax: number,
    nextView: DataView | null = null,
    alpha = 0
  ): void {
    const count = Math.max(0, Math.min(renderedCount, this.maxParticles));
    this.mesh.count = count;
    if (count === 0) {
      this.matrixAttr.clearUpdateRanges();
      this.colorAttr.clearUpdateRanges();
      this.matrixAttr.needsUpdate = true;
      this.colorAttr.needsUpdate = true;
      return;
    }

    const cb = colorbarConfig ?? createDefaultColorbarConfig();
    const lut = getColormapLinearLut(cb.colormap);
    const velRange = cb.ranges.velocity ?? {
      min: CONTINUOUS_MODE_META.velocity.defaultMin,
      max: CONTINUOUS_MODE_META.velocity.defaultMax,
      locked: false,
    };
    const forceRange = cb.ranges.force ?? {
      min: CONTINUOUS_MODE_META.force.defaultMin,
      max: CONTINUOUS_MODE_META.force.defaultMax,
      locked: false,
    };
    const ageRange = cb.ranges.residenceAge ?? {
      min: CONTINUOUS_MODE_META.residenceAge.defaultMin,
      max: rtdAgeScaleMax,
      locked: false,
    };

    const typeColors: [number, number, number][] = [0, 1, 2].map((i) => {
      const hex = particleTypes?.[i]?.colorHex ?? (i === 0 ? 0x4cc9f0 : i === 1 ? 0xf77f00 : 0xa3e635);
      const out: [number, number, number] = [1, 1, 1];
      return hexToLinearRgb(hex, out);
    });
    const carryBackColor = hexToLinearRgb(0xef4444, [1, 0.1, 0.1]);
    const roundTripColor = hexToLinearRgb(0xf59e0b, [1, 0.5, 0.05]);
    const oneWayColor = hexToLinearRgb(0x38bdf8, [0.1, 0.5, 0.9]);
    const outsideZoneColor: [number, number, number] = [0.22, 0.25, 0.3];

    const HEADER_BYTES = 16;
    const STRIDE_BYTES = 36;
    const mat = this.matrixArray;
    const col = this.colorArray;
    const canInterpolate =
      nextView !== null &&
      alpha > 1e-4 &&
      alpha < 1 - 1e-4 &&
      nextView.byteLength >= HEADER_BYTES + count * STRIDE_BYTES;

    for (let i = 0; i < count; i++) {
      const off = HEADER_BYTES + i * STRIDE_BYTES;
      let x = view.getFloat32(off, true);
      let y = view.getFloat32(off + 4, true);
      let z = view.getFloat32(off + 8, true);
      const r = view.getFloat32(off + 12, true);
      if (canInterpolate) {
        const x1 = nextView.getFloat32(off, true);
        const y1 = nextView.getFloat32(off + 4, true);
        const z1 = nextView.getFloat32(off + 8, true);
        const dx = x1 - x;
        const dy = y1 - y;
        const dz = z1 - z;
        const maxJump = Math.max(0.04, r * 12);
        if (dx * dx + dy * dy + dz * dz <= maxJump * maxJump) {
          x += dx * alpha;
          y += dy * alpha;
          z += dz * alpha;
        }
      }
      const speed = view.getFloat32(off + 16, true);
      const force = view.getFloat32(off + 20, true);
      const age = view.getFloat32(off + 24, true);
      const packedFlags = view.getUint32(off + 28, true);
      const zoneId = view.getInt32(off + 32, true);

      const mOff = i * 16;
      mat[mOff] = r;
      mat[mOff + 1] = 0;
      mat[mOff + 2] = 0;
      mat[mOff + 3] = 0;
      mat[mOff + 4] = 0;
      mat[mOff + 5] = r;
      mat[mOff + 6] = 0;
      mat[mOff + 7] = 0;
      mat[mOff + 8] = 0;
      mat[mOff + 9] = 0;
      mat[mOff + 10] = r;
      mat[mOff + 11] = 0;
      mat[mOff + 12] = x;
      mat[mOff + 13] = y;
      mat[mOff + 14] = z;
      mat[mOff + 15] = 1;

      const cOff = i * 3;
      if (colorMode === 'velocity' || colorMode === 'force' || colorMode === 'residenceAge') {
        const range =
          colorMode === 'velocity'
            ? velRange
            : colorMode === 'force'
            ? forceRange
            : ageRange;
        const val =
          colorMode === 'velocity' ? speed : colorMode === 'force' ? force : age;
        const t = normalizeScalarValue(val, range.min, range.max, cb.scaleMode);
        const lutIdx = Math.min(COLORMAP_LUT_MAX_INDEX, Math.max(0, Math.round(t * COLORMAP_LUT_MAX_INDEX))) * 3;
        col[cOff] = lut[lutIdx];
        col[cOff + 1] = lut[lutIdx + 1];
        col[cOff + 2] = lut[lutIdx + 2];
      } else if (colorMode === 'zone') {
        if (zoneId >= 0 && zoneId < zones.length) {
          hexToLinearRgb(zones[zoneId].colorHex ?? ZONE_PALETTE_HEX[zoneId % ZONE_PALETTE_HEX.length], this.tmpRgb);
          col[cOff] = this.tmpRgb[0];
          col[cOff + 1] = this.tmpRgb[1];
          col[cOff + 2] = this.tmpRgb[2];
        } else {
          col[cOff] = outsideZoneColor[0];
          col[cOff + 1] = outsideZoneColor[1];
          col[cOff + 2] = outsideZoneColor[2];
        }
      } else if (colorMode === 'roundTrip') {
        const isRoundTrip = (packedFlags & 0x100) !== 0;
        const isCarryBack = (packedFlags & 0x200) !== 0;
        const rgb = isCarryBack ? carryBackColor : isRoundTrip ? roundTripColor : oneWayColor;
        col[cOff] = rgb[0];
        col[cOff + 1] = rgb[1];
        col[cOff + 2] = rgb[2];
      } else {
        const pType = Math.min(2, packedFlags & 0xff);
        const rgb = typeColors[pType];
        col[cOff] = rgb[0];
        col[cOff + 1] = rgb[1];
        col[cOff + 2] = rgb[2];
      }
    }

    this.matrixAttr.clearUpdateRanges();
    this.colorAttr.clearUpdateRanges();
    this.matrixAttr.addUpdateRange(0, count * 16);
    this.colorAttr.addUpdateRange(0, count * 3);
    this.matrixAttr.needsUpdate = true;
    this.colorAttr.needsUpdate = true;
  }

  /**
   * Removes the InstancedMesh from the scene and disposes GPU resources.
   */
  public dispose(): void {
    this.scene.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
    this.mesh.dispose();
  }
}
