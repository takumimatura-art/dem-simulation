import {
  BoundaryShape3D,
  DEFAULT_SELF_SEAL_THRESHOLD,
  DomainBounds3D,
  MeasurementGate3D,
  PresetDefinition,
  PresetId,
  RegionZone3D,
  SimParams,
  SpawnPoint3D,
  ZONE_PALETTE_HEX,
  ZoneRole,
  cloneInteractionMatrix,
  cloneParticleTypes,
} from '../types/sim';

export function resolveZoneRole(
  zone: Pick<RegionZone3D, 'id' | 'label' | 'role'>
): ZoneRole {
  if (zone.role) return zone.role;
  const t = `${zone.id} ${zone.label}`.toLowerCase();
  if (/right|右室|供給|第1室|c1|zone #1/.test(t)) return 'right-chamber';
  if (/mech|seal|throat|機構|自己シール|連通|スロート/.test(t)) return 'mechanism';
  if (/left|左室|排出|第2室|c2|tray|受け皿|zone #2/.test(t)) return 'left-chamber';
  return 'custom';
}

export const PRESETS: Record<PresetId, PresetDefinition> = {
  hopper: {
    id: 'hopper',
    name: '3D Conical Hopper',
    description:
      '3D conical funnel discharging dense & light spheres onto a square catch tray with natural 3D angle of repose.',
    bounds: { minX: -5.5, maxX: 5.5, minY: -4.8, maxY: 6.0, minZ: -5.5, maxZ: 5.5 },
    boundaries: [
      {
        kind: 'cone',
        centerX: 0,
        centerZ: 0,
        yBottom: 0.4,
        yTop: 5.0,
        rBottom: 0.85,
        rTop: 3.4,
      },
      // Lower catch tray floor
      {
        kind: 'quad',
        center: { x: 0, y: -3.8, z: 0 },
        uAxis: { x: 1, y: 0, z: 0 },
        vAxis: { x: 0, y: 0, z: 1 },
        normal: { x: 0, y: 1, z: 0 },
        halfU: 4.4,
        halfV: 4.4,
        visible: true,
      },
      // Retaining wall -X
      {
        kind: 'quad',
        center: { x: -4.4, y: -2.7, z: 0 },
        uAxis: { x: 0, y: 0, z: 1 },
        vAxis: { x: 0, y: 1, z: 0 },
        normal: { x: 1, y: 0, z: 0 },
        halfU: 4.4,
        halfV: 1.1,
        visible: true,
      },
      // Retaining wall +X
      {
        kind: 'quad',
        center: { x: 4.4, y: -2.7, z: 0 },
        uAxis: { x: 0, y: 0, z: 1 },
        vAxis: { x: 0, y: 1, z: 0 },
        normal: { x: -1, y: 0, z: 0 },
        halfU: 4.4,
        halfV: 1.1,
        visible: true,
      },
      // Retaining wall -Z
      {
        kind: 'quad',
        center: { x: 0, y: -2.7, z: -4.4 },
        uAxis: { x: 1, y: 0, z: 0 },
        vAxis: { x: 0, y: 1, z: 0 },
        normal: { x: 0, y: 0, z: 1 },
        halfU: 4.4,
        halfV: 1.1,
        visible: true,
      },
      // Retaining wall +Z
      {
        kind: 'quad',
        center: { x: 0, y: -2.7, z: 4.4 },
        uAxis: { x: 1, y: 0, z: 0 },
        vAxis: { x: 0, y: 1, z: 0 },
        normal: { x: 0, y: 0, z: -1 },
        halfU: 4.4,
        halfV: 1.1,
        visible: true,
      },
    ],
    hasRotatingDrum: false,
    defaultDrumSpeed: 0,
    spawner: {
      enabled: true,
      x: 0,
      y: 4.6,
      z: 0,
      radius: 1.9,
      defaultRate: 180,
    },
    initialFill: {
      shape: 'box',
      minX: -1.4,
      maxX: 1.4,
      minY: 2.3,
      maxY: 4.4,
      minZ: -1.4,
      maxZ: 1.4,
      count: 420,
    },
    measurementGate: {
      axis: 'y',
      value: 0.25,
      minA: -1.1,
      maxA: 1.1,
      minB: -1.1,
      maxB: 1.1,
      label: 'Hopper Outlet',
    },
    defaultZones: [
      {
        id: 'zone-hopper',
        label: 'ホッパー内',
        role: 'right-chamber',
        x: 0,
        y: 2.7,
        z: 0,
        halfX: 3.5,
        halfY: 2.3,
        halfZ: 3.5,
        colorHex: ZONE_PALETTE_HEX[0],
        enabled: true,
      },
      {
        id: 'zone-tray',
        label: '受け皿',
        role: 'left-chamber',
        x: 0,
        y: -2.7,
        z: 0,
        halfX: 4.4,
        halfY: 1.1,
        halfZ: 4.4,
        colorHex: ZONE_PALETTE_HEX[1],
        enabled: true,
      },
    ],
  },

  'two-chamber': {
    id: 'two-chamber',
    name: '3D Two-Chamber Partition',
    description:
      'Acrylic 3D stepped channel with a central underflow plate: particles build head pressure on the left and flow beneath into the right chamber.',
    bounds: { minX: -6.0, maxX: 6.0, minY: -5.0, maxY: 5.5, minZ: -3.0, maxZ: 3.0 },
    boundaries: [
      // Left floor: y = -3.6, x in [-5.2, 0.3]
      {
        kind: 'quad',
        center: { x: -2.45, y: -3.6, z: 0 },
        uAxis: { x: 1, y: 0, z: 0 },
        vAxis: { x: 0, y: 0, z: 1 },
        normal: { x: 0, y: 1, z: 0 },
        halfU: 2.75,
        halfV: 2.0,
        visible: true,
      },
      // Step drop wall: x = 0.3, y in [-4.2, -3.6]
      {
        kind: 'quad',
        center: { x: 0.3, y: -3.9, z: 0 },
        uAxis: { x: 0, y: 1, z: 0 },
        vAxis: { x: 0, y: 0, z: 1 },
        normal: { x: 1, y: 0, z: 0 },
        halfU: 0.3,
        halfV: 2.0,
        visible: true,
      },
      // Right floor: y = -4.2, x in [0.3, 5.2]
      {
        kind: 'quad',
        center: { x: 2.75, y: -4.2, z: 0 },
        uAxis: { x: 1, y: 0, z: 0 },
        vAxis: { x: 0, y: 0, z: 1 },
        normal: { x: 0, y: 1, z: 0 },
        halfU: 2.45,
        halfV: 2.0,
        visible: true,
      },
      // Left outer wall: x = -5.2, y in [-3.6, 4.4]
      {
        kind: 'quad',
        center: { x: -5.2, y: 0.4, z: 0 },
        uAxis: { x: 0, y: 0, z: 1 },
        vAxis: { x: 0, y: 1, z: 0 },
        normal: { x: 1, y: 0, z: 0 },
        halfU: 2.0,
        halfV: 4.0,
        visible: true,
      },
      // Right outer wall: x = 5.2, y in [-4.2, 3.0]
      {
        kind: 'quad',
        center: { x: 5.2, y: -0.6, z: 0 },
        uAxis: { x: 0, y: 0, z: 1 },
        vAxis: { x: 0, y: 1, z: 0 },
        normal: { x: -1, y: 0, z: 0 },
        halfU: 2.0,
        halfV: 3.6,
        visible: true,
      },
      // Back transparent glass wall: z = -2.0
      {
        kind: 'quad',
        center: { x: 0, y: 0.1, z: -2.0 },
        uAxis: { x: 1, y: 0, z: 0 },
        vAxis: { x: 0, y: 1, z: 0 },
        normal: { x: 0, y: 0, z: 1 },
        halfU: 5.2,
        halfV: 4.3,
        visible: true,
      },
      // Front transparent glass wall: z = 2.0
      {
        kind: 'quad',
        center: { x: 0, y: 0.1, z: 2.0 },
        uAxis: { x: 1, y: 0, z: 0 },
        vAxis: { x: 0, y: 1, z: 0 },
        normal: { x: 0, y: 0, z: -1 },
        halfU: 5.2,
        halfV: 4.3,
        visible: true,
      },
      // Central partition plate: x = -0.2, y in [-2.45, 4.2]
      {
        kind: 'quad',
        center: { x: -0.2, y: 0.875, z: 0 },
        uAxis: { x: 0, y: 0, z: 1 },
        vAxis: { x: 0, y: 1, z: 0 },
        normal: { x: -1, y: 0, z: 0 },
        halfU: 2.0,
        halfV: 3.325,
        visible: true,
      },
    ],
    hasRotatingDrum: false,
    defaultDrumSpeed: 0,
    spawner: {
      enabled: true,
      x: -2.7,
      y: 4.0,
      z: 0,
      radius: 1.3,
      defaultRate: 170,
    },
    initialFill: {
      shape: 'box',
      minX: -4.8,
      maxX: -0.6,
      minY: -3.4,
      maxY: 0.4,
      minZ: -1.7,
      maxZ: 1.7,
      count: 550,
    },
    measurementGate: {
      axis: 'x',
      value: -0.2,
      minA: -3.6,
      maxA: -2.45,
      minB: -2.0,
      maxB: 2.0,
      label: 'Underflow Gate',
    },
    defaultZones: [
      {
        id: 'zone-left',
        label: '左室 (供給側)',
        role: 'right-chamber',
        x: -2.7,
        y: 0.4,
        z: 0,
        halfX: 2.5,
        halfY: 4.0,
        halfZ: 2.0,
        colorHex: ZONE_PALETTE_HEX[0],
        enabled: true,
      },
      {
        id: 'zone-right',
        label: '右室 (排出側)',
        role: 'left-chamber',
        x: 2.5,
        y: -0.6,
        z: 0,
        halfX: 2.7,
        halfY: 3.6,
        halfZ: 2.0,
        colorHex: ZONE_PALETTE_HEX[1],
        enabled: true,
      },
    ],
  },

  'rotating-drum': {
    id: 'rotating-drum',
    name: '3D Rotating Drum',
    description:
      'Rotating 3D horizontal cylinder exhibiting cascading avalanches and radial/axial segregation between Type A and Type B spheres.',
    bounds: { minX: -4.8, maxX: 4.8, minY: -4.8, maxY: 4.8, minZ: -2.8, maxZ: 2.8 },
    boundaries: [
      {
        kind: 'cylinder',
        center: { x: 0, y: 0, z: 0 },
        radius: 3.8,
        halfLength: 1.9,
        closedCaps: true,
        rotating: true,
      },
    ],
    hasRotatingDrum: true,
    drumCenter: { x: 0, y: 0, z: 0 },
    drumRadius: 3.8,
    drumHalfLength: 1.9,
    defaultDrumSpeed: 1.4,
    spawner: {
      enabled: false,
      x: 0,
      y: 2.2,
      z: 0,
      radius: 1.2,
      defaultRate: 120,
    },
    initialFill: {
      shape: 'cylinder',
      minX: -3.3,
      maxX: 3.3,
      minY: -3.3,
      maxY: 0.5,
      minZ: -1.65,
      maxZ: 1.65,
      center: { x: 0, y: 0, z: 0 },
      radius: 3.4,
      halfLength: 1.65,
      count: 1400,
    },
    measurementGate: {
      axis: 'x',
      value: 0,
      minA: -3.8,
      maxA: 0,
      minB: -1.9,
      maxB: 1.9,
      label: 'Drum Centerline',
    },
    defaultZones: [
      {
        id: 'zone-drum-l',
        label: 'ドラム左半',
        role: 'right-chamber',
        x: -1.9,
        y: 0,
        z: 0,
        halfX: 1.9,
        halfY: 3.8,
        halfZ: 1.9,
        colorHex: ZONE_PALETTE_HEX[0],
        enabled: true,
      },
      {
        id: 'zone-drum-r',
        label: 'ドラム右半',
        role: 'left-chamber',
        x: 1.9,
        y: 0,
        z: 0,
        halfX: 1.9,
        halfY: 3.8,
        halfZ: 1.9,
        colorHex: ZONE_PALETTE_HEX[1],
        enabled: true,
      },
    ],
  },

  'rotary-kiln': {
    id: 'rotary-kiln',
    name: '3D Two-Chamber Rotary Kiln',
    description:
      'Two-chamber horizontal rotary gasification cylinder with a central self-sealing underflow partition and rotating lifter flights.',
    bounds: { minX: -4.8, maxX: 4.8, minY: -4.8, maxY: 4.8, minZ: -3.8, maxZ: 3.8 },
    boundaries: [
      {
        kind: 'cylinder',
        center: { x: 0, y: 0, z: 0 },
        radius: 3.6,
        halfLength: 3.2,
        closedCaps: true,
        rotating: true,
      },
      // Central self-sealing partition baffle at z = 0 leaving lower throat opening y in [-3.6, -1.45]
      {
        kind: 'quad',
        center: { x: 0, y: 1.05, z: 0 },
        uAxis: { x: 1, y: 0, z: 0 },
        vAxis: { x: 0, y: 1, z: 0 },
        normal: { x: 0, y: 0, z: 1 },
        halfU: 3.35,
        halfV: 2.5,
        rotating: false,
        visible: true,
      },
      // 4 internal rotating lifter flights along cylinder wall
      {
        kind: 'quad',
        center: { x: 3.15, y: 0, z: 0 },
        uAxis: { x: 1, y: 0, z: 0 },
        vAxis: { x: 0, y: 0, z: 1 },
        normal: { x: 0, y: 1, z: 0 },
        halfU: 0.42,
        halfV: 3.1,
        rotating: true,
        visible: true,
      },
      {
        kind: 'quad',
        center: { x: -3.15, y: 0, z: 0 },
        uAxis: { x: 1, y: 0, z: 0 },
        vAxis: { x: 0, y: 0, z: 1 },
        normal: { x: 0, y: -1, z: 0 },
        halfU: 0.42,
        halfV: 3.1,
        rotating: true,
        visible: true,
      },
      {
        kind: 'quad',
        center: { x: 0, y: 3.15, z: 0 },
        uAxis: { x: 0, y: 1, z: 0 },
        vAxis: { x: 0, y: 0, z: 1 },
        normal: { x: -1, y: 0, z: 0 },
        halfU: 0.42,
        halfV: 3.1,
        rotating: true,
        visible: true,
      },
      {
        kind: 'quad',
        center: { x: 0, y: -3.15, z: 0 },
        uAxis: { x: 0, y: 1, z: 0 },
        vAxis: { x: 0, y: 0, z: 1 },
        normal: { x: 1, y: 0, z: 0 },
        halfU: 0.42,
        halfV: 3.1,
        rotating: true,
        visible: true,
      },
    ],
    hasRotatingDrum: true,
    drumCenter: { x: 0, y: 0, z: 0 },
    drumRadius: 3.6,
    drumHalfLength: 3.2,
    defaultDrumSpeed: 1.2,
    spawner: {
      enabled: true,
      x: -0.6,
      y: 1.6,
      z: -1.8,
      radius: 0.95,
      defaultRate: 120,
    },
    initialFill: {
      shape: 'cylinder',
      minX: -3.1,
      maxX: 3.1,
      minY: -3.2,
      maxY: 0.2,
      minZ: -3.0,
      maxZ: -0.25,
      center: { x: 0, y: 0, z: -1.6 },
      radius: 3.15,
      halfLength: 1.35,
      count: 750,
    },
    measurementGate: {
      axis: 'z',
      value: 0,
      minA: -2.8,
      maxA: 2.8,
      minB: -3.6,
      maxB: -1.45,
      label: 'Self-Seal Throat',
    },
    defaultZones: [
      {
        id: 'zone-kiln-c1',
        label: '第1室 (熱分解・供給側)',
        role: 'right-chamber',
        x: 0,
        y: -1.4,
        z: -1.7,
        halfX: 3.2,
        halfY: 2.1,
        halfZ: 1.4,
        colorHex: ZONE_PALETTE_HEX[0],
        enabled: true,
        selfSealThreshold: 0.3,
      },
      {
        id: 'zone-kiln-seal',
        label: '連通スロート (自己シール部)',
        role: 'mechanism',
        x: 0,
        y: -2.5,
        z: 0,
        halfX: 2.2,
        halfY: 1.05,
        halfZ: 0.45,
        colorHex: ZONE_PALETTE_HEX[2],
        enabled: true,
        selfSealThreshold: 0.35,
      },
      {
        id: 'zone-kiln-c2',
        label: '第2室 (燃焼・排出側)',
        role: 'left-chamber',
        x: 0,
        y: -1.4,
        z: 1.7,
        halfX: 3.2,
        halfY: 2.1,
        halfZ: 1.4,
        colorHex: ZONE_PALETTE_HEX[1],
        enabled: true,
        selfSealThreshold: 0.25,
      },
    ],
  },

  'custom-3mf': {
    id: 'custom-3mf',
    name: 'Custom .3MF Mesh',
    description:
      'Imported 3D triangle mesh (.3mf) boundary geometry with catch floor.',
    bounds: { minX: -5.5, maxX: 5.5, minY: -4.5, maxY: 6.0, minZ: -5.5, maxZ: 5.5 },
    boundaries: [
      {
        kind: 'quad',
        center: { x: 0, y: -3.2, z: 0 },
        uAxis: { x: 1, y: 0, z: 0 },
        vAxis: { x: 0, y: 0, z: 1 },
        normal: { x: 0, y: 1, z: 0 },
        halfU: 4.5,
        halfV: 4.5,
        visible: true,
      },
    ],
    hasRotatingDrum: false,
    defaultDrumSpeed: 0,
    spawner: {
      enabled: true,
      x: 0,
      y: 3.5,
      z: 0,
      radius: 1.0,
      defaultRate: 150,
    },
    measurementGate: {
      axis: 'y',
      value: -0.15,
      minA: -2.0,
      maxA: 2.0,
      minB: -2.0,
      maxB: 2.0,
      label: 'Mesh Outlet',
    },
    defaultZones: [
      {
        id: 'zone-mesh',
        label: 'メッシュ領域',
        role: 'custom',
        x: 0,
        y: 1.0,
        z: 0,
        halfX: 2.5,
        halfY: 2.5,
        halfZ: 2.5,
        colorHex: ZONE_PALETTE_HEX[0],
        enabled: true,
      },
    ],
  },
};

export function computeCustomMeshMeasurementGate(
  meshBounds: DomainBounds3D,
  meshMotionMode: SimParams['meshMotionMode'] = 'none'
): MeasurementGate3D {
  const cx = (meshBounds.minX + meshBounds.maxX) * 0.5;
  const cz = (meshBounds.minZ + meshBounds.maxZ) * 0.5;
  const maxSpan = Math.max(
    0.01,
    meshBounds.maxX - meshBounds.minX,
    meshBounds.maxY - meshBounds.minY,
    meshBounds.maxZ - meshBounds.minZ
  );
  const scaleRef = Math.min(1.0, Math.max(0.005, maxSpan / 7.2));

  if (meshMotionMode === 'rotate-z') {
    return {
      axis: 'z',
      value: Math.abs(cz) < 1e-4 ? 0 : Number(cz.toFixed(4)),
      minA: meshBounds.minX,
      maxA: meshBounds.maxX,
      minB: meshBounds.minY,
      maxB: meshBounds.maxY,
      label: 'Center Partition (Z=0)',
    };
  }

  if (meshMotionMode === 'rotate-x') {
    return {
      axis: 'x',
      value: Math.abs(cx) < 1e-4 ? 0 : Number(cx.toFixed(4)),
      minA: meshBounds.minY,
      maxA: meshBounds.maxY,
      minB: meshBounds.minZ,
      maxB: meshBounds.maxZ,
      label: 'Center Partition (X=0)',
    };
  }

  return {
    axis: 'y',
    value: meshBounds.minY - 0.15 * scaleRef,
    minA: meshBounds.minX,
    maxA: meshBounds.maxX,
    minB: meshBounds.minZ,
    maxB: meshBounds.maxZ,
    label: 'Mesh Outlet',
  };
}

export function createCustomMeshPreset(
  name: string,
  triangles: Float32Array,
  triangleCount: number,
  meshBounds: DomainBounds3D,
  addFloor: boolean,
  spawnerLocation: 'above' | 'center' = 'above',
  meshMotionMode: SimParams['meshMotionMode'] = 'none',
  parts?: readonly {
    id: string;
    name: string;
    triangles: Float32Array;
    triangleCount: number;
    role: 'rotating' | 'stationary';
    materialId?: number;
  }[]
): PresetDefinition {
  const rawSpanX = Math.max(1e-4, meshBounds.maxX - meshBounds.minX);
  const rawSpanY = Math.max(1e-4, meshBounds.maxY - meshBounds.minY);
  const rawSpanZ = Math.max(1e-4, meshBounds.maxZ - meshBounds.minZ);
  const maxSpan = Math.max(rawSpanX, rawSpanY, rawSpanZ);
  const scaleRef = Math.min(1.0, Math.max(0.005, maxSpan / 7.2));

  const spanX = Math.max(0.1 * scaleRef, rawSpanX);
  const spanY = Math.max(0.1 * scaleRef, rawSpanY);
  const spanZ = Math.max(0.1 * scaleRef, rawSpanZ);
  const cx = (meshBounds.minX + meshBounds.maxX) * 0.5;
  const cy = (meshBounds.minY + meshBounds.maxY) * 0.5;
  const cz = (meshBounds.minZ + meshBounds.maxZ) * 0.5;

  const boundaries: BoundaryShape3D[] =
    parts && parts.length > 0
      ? parts.map((p) => ({
          kind: 'mesh' as const,
          triangles: p.triangles,
          triangleCount: p.triangleCount,
          name: p.name,
          partId: p.id,
          isStationary: p.role === 'stationary',
          materialId: p.materialId ?? 0,
        }))
      : [
          {
            kind: 'mesh',
            triangles,
            triangleCount,
            name,
            isStationary: false,
          },
        ];

  if (addFloor) {
    boundaries.push({
      kind: 'quad',
      center: { x: cx, y: meshBounds.minY - 1.4 * scaleRef, z: cz },
      uAxis: { x: 1, y: 0, z: 0 },
      vAxis: { x: 0, y: 0, z: 1 },
      normal: { x: 0, y: 1, z: 0 },
      halfU: Math.max(4.5 * scaleRef, spanX * 0.75),
      halfV: Math.max(4.5 * scaleRef, spanZ * 0.75),
      visible: true,
    });
  }

  const spawner =
    spawnerLocation === 'center'
      ? {
          enabled: true,
          x: cx,
          y: cy,
          z: cz,
          radius: Math.min(
            1.2 * scaleRef,
            Math.max(0.35 * scaleRef, Math.min(spanX, spanY, spanZ) * 0.22)
          ),
          defaultRate: 150,
        }
      : {
          enabled: true,
          x: cx,
          y: meshBounds.maxY + 1.1 * scaleRef,
          z: cz,
          radius: Math.min(
            1.6 * scaleRef,
            Math.max(0.5 * scaleRef, Math.min(spanX, spanZ) * 0.25)
          ),
          defaultRate: 150,
        };

  return {
    id: 'custom-3mf',
    name: name || 'Custom .3MF Mesh',
    description: `Imported 3D mesh (${triangleCount.toLocaleString()} triangles) particle flow simulation.`,
    bounds: {
      minX: meshBounds.minX - 2.5 * scaleRef,
      maxX: meshBounds.maxX + 2.5 * scaleRef,
      minY: addFloor
        ? meshBounds.minY - 2.2 * scaleRef
        : meshBounds.minY - 2.5 * scaleRef,
      maxY: meshBounds.maxY + 3.2 * scaleRef,
      minZ: meshBounds.minZ - 2.5 * scaleRef,
      maxZ: meshBounds.maxZ + 2.5 * scaleRef,
    },
    boundaries,
    hasRotatingDrum: false,
    defaultDrumSpeed: 0,
    spawner,
    measurementGate: computeCustomMeshMeasurementGate(meshBounds, meshMotionMode),
    defaultZones: [
      {
        id: 'zone-mesh',
        label: 'メッシュ領域',
        role: 'custom',
        x: cx,
        y: cy,
        z: cz,
        halfX: Math.max(0.25 * scaleRef, spanX * 0.5),
        halfY: Math.max(0.25 * scaleRef, spanY * 0.5),
        halfZ: Math.max(0.25 * scaleRef, spanZ * 0.5),
        colorHex: ZONE_PALETTE_HEX[0],
        enabled: true,
      },
    ],
  };
}

export function shouldAutoOptimizeRotaryProject(
  params: SimParams,
  zones: readonly RegionZone3D[],
  meshBounds: DomainBounds3D
): boolean {
  if (params.presetId !== 'custom-3mf' || params.meshMotionMode !== 'rotate-z') {
    return false;
  }
  const spanY = Math.max(0.2, meshBounds.maxY - meshBounds.minY);
  const centerZone = zones.find((z) => Math.abs(z.z) < 0.35);
  if (!centerZone) {
    return false;
  }
  return centerZone.halfY >= 3.5 || centerZone.halfY > spanY * 0.55;
}

export function optimizeRotaryReactorSetup(input: {
  meshBounds: DomainBounds3D;
  params: SimParams;
  zones: readonly RegionZone3D[];
  spawnPoints: readonly SpawnPoint3D[];
}): {
  params: SimParams;
  zones: RegionZone3D[];
  spawnPoints: SpawnPoint3D[];
  measurementGate: MeasurementGate3D;
} {
  const { meshBounds } = input;
  const rawSpanX = Math.max(1e-4, meshBounds.maxX - meshBounds.minX);
  const rawSpanY = Math.max(1e-4, meshBounds.maxY - meshBounds.minY);
  const rawSpanZ = Math.max(1e-4, meshBounds.maxZ - meshBounds.minZ);
  const maxSpan = Math.max(rawSpanX, rawSpanY, rawSpanZ);
  const scaleRef = Math.min(1.0, Math.max(0.005, maxSpan / 7.2));
  const cx = (meshBounds.minX + meshBounds.maxX) * 0.5;
  const cy = (meshBounds.minY + meshBounds.maxY) * 0.5;
  const cz = (meshBounds.minZ + meshBounds.maxZ) * 0.5;

  const spanX = Math.max(1.0 * scaleRef, rawSpanX);
  const spanY = Math.max(1.0 * scaleRef, rawSpanY);
  const spanZ = Math.max(2.0 * scaleRef, rawSpanZ);

  const nextParams: SimParams = {
    ...input.params,
    meshMotionMode:
      input.params.meshMotionMode === 'none'
        ? 'rotate-z'
        : input.params.meshMotionMode,
    meshMotionSpeed:
      Math.abs(input.params.meshMotionSpeed) < 1e-3
        ? 1.4
        : input.params.meshMotionSpeed,
    typeBRatio: 0.25,
    particleTypes: cloneParticleTypes(input.params.particleTypes),
    interactionMatrix: cloneInteractionMatrix(input.params.interactionMatrix),
  };

  const baseTypeA = nextParams.particleTypes[0];
  baseTypeA.enabled = true;
  baseTypeA.label = 'Type A (主粒子 / Cyan)';
  baseTypeA.ratio = 75;

  const tracerTypeB = nextParams.particleTypes[1];
  tracerTypeB.enabled = true;
  tracerTypeB.label = 'Type B (同一物性トレーサー / Orange)';
  tracerTypeB.ratio = 25;
  tracerTypeB.baseRadius = baseTypeA.baseRadius;
  tracerTypeB.density = baseTypeA.density;
  tracerTypeB.stiffnessScale = baseTypeA.stiffnessScale;
  tracerTypeB.psdMode = baseTypeA.psdMode;
  tracerTypeB.psdSpread = baseTypeA.psdSpread;
  tracerTypeB.psdSigma = baseTypeA.psdSigma;
  tracerTypeB.colorHex = 0xf97316;

  const pairKeys = Object.keys(
    nextParams.interactionMatrix.pairs
  ) as (keyof typeof nextParams.interactionMatrix.pairs)[];
  for (let i = 0; i < pairKeys.length; i++) {
    const key = pairKeys[i];
    if (nextParams.interactionMatrix.pairs[key].rollingFriction <= 0) {
      nextParams.interactionMatrix.pairs[key].rollingFriction = 0.02;
    }
  }

  const chamberHalfX = Number(Math.max(1.2 * scaleRef, Math.min(3.0 * scaleRef, spanX * 0.45)).toFixed(4));
  const chamberHalfY = Number(Math.max(1.2 * scaleRef, Math.min(3.0 * scaleRef, spanY * 0.45)).toFixed(4));
  const sealHalfZ = Number(Math.max(0.45 * scaleRef, Math.min(0.75 * scaleRef, spanZ * 0.1)).toFixed(4));
  const chamberHalfZ = Number(
    Math.max(0.9 * scaleRef, Math.min(1.6 * scaleRef, (spanZ * 0.5 - sealHalfZ) * 0.52)).toFixed(4)
  );
  const chamberCenterZ = Number((sealHalfZ + chamberHalfZ).toFixed(4));

  const sealHalfX = Number(Math.max(0.85 * scaleRef, Math.min(1.35 * scaleRef, spanX * 0.28)).toFixed(4));
  const sealHalfY = Number(Math.max(0.75 * scaleRef, Math.min(1.1 * scaleRef, spanY * 0.23)).toFixed(4));
  const sealCenterY = Number(
    Math.max(meshBounds.minY + sealHalfY, cy - sealHalfY * 0.65).toFixed(4)
  );

  const z1Old = input.zones[0];
  const z2Old = input.zones[1];
  const z3Old = input.zones[2];

  const chamberRadius = Number(Math.max(chamberHalfX, chamberHalfY).toFixed(4));
  const sealRadius = Number(
    Math.max(0.85 * scaleRef, Math.min(1.2 * scaleRef, Math.min(sealHalfX, sealHalfY))).toFixed(4)
  );
  const nextZones: RegionZone3D[] = [
    {
      id: z1Old?.id ?? 'zone-ui-mwloc41c-1',
      label: 'Zone #1 (第1室 +Z・供給側)',
      role: 'right-chamber',
      shape: 'cylinder',
      axis: 'z',
      radius: chamberRadius,
      halfLength: chamberHalfZ,
      x: Number(cx.toFixed(4)),
      y: Number(cy.toFixed(4)),
      z: Number((cz + chamberCenterZ).toFixed(4)),
      halfX: chamberRadius,
      halfY: chamberRadius,
      halfZ: chamberHalfZ,
      colorHex: z1Old?.colorHex ?? ZONE_PALETTE_HEX[0],
      enabled: true,
      insideCount: 0,
      enteredCount: 0,
      exitedCount: 0,
      entryRate: 0,
      exitRate: 0,
      selfSealThreshold: 0.25,
    },
    {
      id: z2Old?.id ?? 'zone-ui-mwlocjq5-2',
      label: 'Zone #2 (第2室 -Z・排出側)',
      role: 'left-chamber',
      shape: 'cylinder',
      axis: 'z',
      radius: chamberRadius,
      halfLength: chamberHalfZ,
      x: Number(cx.toFixed(4)),
      y: Number(cy.toFixed(4)),
      z: Number((cz - chamberCenterZ).toFixed(4)),
      halfX: chamberRadius,
      halfY: chamberRadius,
      halfZ: chamberHalfZ,
      colorHex: z2Old?.colorHex ?? ZONE_PALETTE_HEX[1],
      enabled: true,
      insideCount: 0,
      enteredCount: 0,
      exitedCount: 0,
      entryRate: 0,
      exitRate: 0,
      selfSealThreshold: 0.25,
    },
    {
      id: z3Old?.id ?? 'zone-ui-mwlod0rl-3',
      label: 'Zone #3 (中央自己シール部 Z=0)',
      role: 'mechanism',
      shape: 'cylinder',
      axis: 'z',
      radius: sealRadius,
      halfLength: sealHalfZ,
      x: Number(cx.toFixed(4)),
      y: sealCenterY,
      z: Number(cz.toFixed(4)),
      halfX: sealRadius,
      halfY: sealRadius,
      halfZ: sealHalfZ,
      colorHex: z3Old?.colorHex ?? ZONE_PALETTE_HEX[2],
      enabled: true,
      insideCount: 0,
      enteredCount: 0,
      exitedCount: 0,
      entryRate: 0,
      exitRate: 0,
      selfSealThreshold: 0.35,
    },
  ];

  const defaultSpawnRadius = Number(
    Math.max(0.005, Math.min(0.65 * scaleRef, Math.min(rawSpanX, rawSpanY) * 0.22)).toFixed(4)
  );
  const spawnOffsetZ = Number(Math.min(rawSpanZ * 0.35, chamberCenterZ).toFixed(4));

  const nextSpawnPoints: SpawnPoint3D[] =
    input.spawnPoints.length >= 2
      ? input.spawnPoints.map((sp, idx) => ({
          ...sp,
          name:
            idx === 0
              ? 'Spawn #1 (+Z 供給・層状トレーサー)'
              : 'Spawn #2 (-Z 初期充填)',
          spawnOrder: idx === 0 ? 'layered' : (sp.spawnOrder ?? 'random'),
          emitted: 0,
        }))
      : [
          {
            id: 'sp-ui-mwoc6x82-1',
            name: 'Spawn #1 (+Z 供給・層状トレーサー)',
            x: Number(cx.toFixed(4)),
            y: Number(cy.toFixed(4)),
            z: Number((cz + spawnOffsetZ).toFixed(4)),
            radius: defaultSpawnRadius,
            quantity: 2000,
            emitted: 0,
            rate: 500,
            useGlobalRate: false,
            enabled: true,
            spawnOrder: 'layered',
            initialVelocity: [0, -0.8, 0],
            spreadAngle: 15,
          },
          {
            id: 'sp-ui-mwoc7bcu-2',
            name: 'Spawn #2 (-Z 初期充填)',
            x: Number(cx.toFixed(4)),
            y: Number(cy.toFixed(4)),
            z: Number((cz - spawnOffsetZ).toFixed(4)),
            radius: defaultSpawnRadius,
            quantity: 2000,
            emitted: 0,
            rate: 500,
            useGlobalRate: false,
            enabled: true,
            spawnOrder: 'random',
            initialVelocity: [0, -0.8, 0],
            spreadAngle: 15,
          },
        ];

  const measurementGate = computeCustomMeshMeasurementGate(
    meshBounds,
    nextParams.meshMotionMode
  );

  return {
    params: nextParams,
    zones: nextZones,
    spawnPoints: nextSpawnPoints,
    measurementGate,
  };
}

export const PRESET_LIST: PresetDefinition[] = [
  PRESETS.hopper,
  PRESETS['two-chamber'],
  PRESETS['rotating-drum'],
  PRESETS['rotary-kiln'],
];

export function getPreset(id: PresetId): PresetDefinition {
  return PRESETS[id];
}

export function createInitialSpawnPointsForPreset(preset: PresetDefinition): SpawnPoint3D[] {
  if (!preset.spawner.enabled) {
    return [];
  }
  return [
    {
      id: 'default',
      name: 'Spout #1',
      x: preset.spawner.x,
      y: preset.spawner.y,
      z: preset.spawner.z,
      radius: preset.spawner.radius,
      quantity: 0,
      emitted: 0,
      rate: preset.spawner.defaultRate,
      useGlobalRate: true,
      enabled: true,
    },
  ];
}

/** Default zone geometry proportional to the active domain bounds, so a
 * 0.18 m SI model does not get legacy 7.2-unit zone sizes (half 1.5/1.2). */
export function defaultZoneGeometryForBounds(
  bounds: DomainBounds3D,
  index = 0
): { x: number; y: number; z: number; halfX: number; halfY: number; halfZ: number } {
  const spanX = Math.max(1e-4, bounds.maxX - bounds.minX);
  const spanY = Math.max(1e-4, bounds.maxY - bounds.minY);
  const spanZ = Math.max(1e-4, bounds.maxZ - bounds.minZ);
  const cx = (bounds.minX + bounds.maxX) * 0.5;
  const cy = (bounds.minY + bounds.maxY) * 0.5;
  const cz = (bounds.minZ + bounds.maxZ) * 0.5;
  const offsetX = index === 0 ? 0 : ((index % 3) - 1) * spanX * 0.19;
  const round = (v: number) => Number(v.toFixed(6));
  return {
    x: round(cx + offsetX),
    y: round(cy),
    z: round(cz),
    halfX: round(spanX * 0.21),
    halfY: round(spanY * 0.17),
    halfZ: round(spanZ * 0.21),
  };
}

/** If particle radii are legacy-scale relative to a newly loaded mesh
 * (primary diameter > 1/5 of the mesh max span), scale all radii down so
 * the primary diameter is maxSpan/30 (0.18 m model -> phi6 mm). Radii that
 * already fit are left untouched. Returns null when no change is needed. */
export function fitParticleRadiiToMeshSpan(
  types: SimParams['particleTypes'],
  maxSpan: number
): SimParams['particleTypes'] | null {
  if (!Number.isFinite(maxSpan) || maxSpan <= 0) return null;
  const primary = types.find((t) => t.enabled) ?? types[0];
  if (!primary || primary.baseRadius * 2 <= maxSpan / 5) return null;
  const factor = maxSpan / 30 / (primary.baseRadius * 2);
  const next = cloneParticleTypes(types);
  for (const t of next) {
    t.baseRadius = Math.max(0.0005, Math.min(0.45, Number((t.baseRadius * factor).toFixed(6))));
  }
  return next;
}

export function createInitialZonesForPreset(preset: PresetDefinition): RegionZone3D[] {
  const templates = preset.defaultZones ?? [];
  return templates.map((zt) => ({
    ...zt,
    insideCount: 0,
    enteredCount: 0,
    exitedCount: 0,
    entryRate: 0,
    exitRate: 0,
    packingFraction: 0,
    porosity: 1,
    selfSealThreshold: zt.selfSealThreshold ?? DEFAULT_SELF_SEAL_THRESHOLD,
    isSelfSealed: false,
    insideMass: 0,
    entryMassRate: 0,
    exitMassRate: 0,
    insideTypeCounts: [0, 0, 0],
    ergunResistanceFactor: 0,
    ergunPressureDropPa: 0,
    laceyMixingIndex: 0,
    tracerFraction: 0,
  }));
}
