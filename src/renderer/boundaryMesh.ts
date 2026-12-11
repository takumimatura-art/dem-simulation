import * as THREE from 'three';
import type {
  ClippingConfig,
  ConeWall3D,
  CylinderWall3D,
  DomainBounds3D,
  InteractionState,
  MeasurementGate3D,
  MeshTransformState,
  MeshWall3D,
  PresetDefinition,
  QuadWall3D,
  RegionZone3D,
  SpatialFieldMode,
  SpatialFieldSnapshot,
  SpawnerConfig3D,
  SpawnPoint3D,
} from '../types/sim';
const MAX_VOXEL_CELLS = 10 * 10 * 8;

const SPAWN_GUIDE_HEX = 0x38bdf8;
const MEASUREMENT_HEX = 0x34d399;

const SPAWNER_SELECTED_HEX = 0xfbbf24;
const SPAWNER_DISABLED_HEX = 0x64748b;
const SPAWNER_FINISHED_HEX = 0x34d399;
const SPAWNER_ACTIVE_HEX = 0x38bdf8;

interface Disposable {
  dispose(): void;
}

interface SpawnPointMarker {
  group: THREE.Group;
  ring: THREE.LineLoop;
  arrows: THREE.LineSegments;
  beacon: THREE.Mesh;
  lineMat: THREE.LineBasicMaterial;
  beaconMat: THREE.MeshBasicMaterial;
}

interface ZoneMarker {
  group: THREE.Group;
  boxFillMesh: THREE.Mesh;
  boxEdges: THREE.LineSegments;
  cylFillMesh: THREE.Mesh;
  cylEdges: THREE.LineSegments;
  fillMat: THREE.MeshBasicMaterial;
  edgeMat: THREE.LineBasicMaterial;
}

function createCircleLoopGeometry(
  radius: number,
  segments: number,
  plane: 'xy' | 'xz',
  offset = 0
): THREE.BufferGeometry {
  const positions = new Float32Array(segments * 3);
  for (let i = 0; i < segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    const c = Math.cos(theta) * radius;
    const s = Math.sin(theta) * radius;
    const base = i * 3;
    if (plane === 'xy') {
      positions[base] = c;
      positions[base + 1] = s;
      positions[base + 2] = offset;
    } else {
      positions[base] = c;
      positions[base + 1] = offset;
      positions[base + 2] = s;
    }
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return geom;
}

/**
 * Builds 3D arrow LineSegments along Y with orthogonal XY and ZY arrowhead fins
 * so arrows remain legible from every 3D camera azimuth.
 */
function create3DArrowSegments(
  offsets: readonly (readonly [number, number, number])[],
  yStart: number,
  yEnd: number,
  headSize: number
): THREE.BufferGeometry {
  const floatsPerArrow = 5 * 2 * 3;
  const positions = new Float32Array(offsets.length * floatsPerArrow);
  const dir = yEnd >= yStart ? 1 : -1;
  const headY = yEnd - dir * headSize;

  for (let i = 0; i < offsets.length; i++) {
    const [ox, oy, oz] = offsets[i];
    const ys = oy + yStart;
    const ye = oy + yEnd;
    const hy = oy + headY;
    let p = i * floatsPerArrow;

    // Vertical shaft
    positions[p++] = ox; positions[p++] = ys; positions[p++] = oz;
    positions[p++] = ox; positions[p++] = ye; positions[p++] = oz;

    // XY arrowhead fins
    positions[p++] = ox - headSize; positions[p++] = hy; positions[p++] = oz;
    positions[p++] = ox; positions[p++] = ye; positions[p++] = oz;
    positions[p++] = ox + headSize; positions[p++] = hy; positions[p++] = oz;
    positions[p++] = ox; positions[p++] = ye; positions[p++] = oz;

    // ZY arrowhead fins
    positions[p++] = ox; positions[p++] = hy; positions[p++] = oz - headSize;
    positions[p++] = ox; positions[p++] = ye; positions[p++] = oz;
    positions[p++] = ox; positions[p++] = hy; positions[p++] = oz + headSize;
    positions[p++] = ox; positions[p++] = ye; positions[p++] = oz;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return geom;
}

/**
 * Renders Full-3D translucent glassmorphic container walls, conical hopper,
 * rotating cylindrical drum with axial ribs & radial spokes, 3D flux gate,
 * inflow spawner nozzle, and interactive 3D cursor guides.
 */
export class BoundaryMesh {
  private readonly scene: THREE.Scene;
  private readonly root = new THREE.Group();
  private readonly presetGroup = new THREE.Group();
  private readonly drumGroup = new THREE.Group();
  private readonly meshGroup = new THREE.Group();
  private readonly staticMeshGroup = new THREE.Group();
  private readonly spawnPointsGroup = new THREE.Group();
  private readonly zonesGroup = new THREE.Group();
  private readonly presetDisposables: Disposable[] = [];
  private readonly clippableMaterials: THREE.Material[] = [];
  private activeClippingPlanes: THREE.Plane[] | null = null;
  private staticSpawnerGroup: THREE.Group | null = null;

  // Reusable cross-section guide plane + border frame
  private readonly clipGuideGroup = new THREE.Group();
  private readonly clipGuidePlaneGeom: THREE.PlaneGeometry;
  private readonly clipGuidePlaneMat: THREE.MeshBasicMaterial;
  private readonly clipGuideEdgeGeom: THREE.EdgesGeometry;
  private readonly clipGuideEdgeMat: THREE.LineBasicMaterial;
  private readonly clipGuideMesh: THREE.Mesh;
  private readonly clipGuideEdges: THREE.LineSegments;

  // Reusable pooled spawn-point marker resources
  private readonly spawnRingGeom: THREE.BufferGeometry;
  private readonly spawnArrowsGeom: THREE.BufferGeometry;
  private readonly spawnBeaconGeom: THREE.SphereGeometry;
  private readonly spawnPointPool: SpawnPointMarker[] = [];

  // Reusable pooled 3D zone marker resources (Box & Cylinder)
  private readonly zoneBoxGeom: THREE.BoxGeometry;
  private readonly zoneEdgesGeom: THREE.EdgesGeometry;
  private readonly zoneCylGeom: THREE.CylinderGeometry;
  private readonly zoneCylEdgesGeom: THREE.EdgesGeometry;
  private readonly zonePool: ZoneMarker[] = [];

  // Reusable scratch objects for quad orientation (used only in setPreset)
  private readonly scratchU = new THREE.Vector3();
  private readonly scratchV = new THREE.Vector3();
  private readonly scratchN = new THREE.Vector3();
  private readonly scratchCross = new THREE.Vector3();
  private readonly scratchBasis = new THREE.Matrix4();

  // Persistent 3D cursor placement guide
  private readonly guideGroup = new THREE.Group();
  private readonly spawnGuideGroup = new THREE.Group();
  private readonly guideDisposables: Disposable[] = [];

  // Zero-GC 3D spatial velocity vector field & local packing/dead-zone voxel overlay
  private readonly spatialFieldGroup = new THREE.Group();
  private readonly vectorPositions = new Float32Array(MAX_VOXEL_CELLS * 6 * 3);
  private readonly vectorColors = new Float32Array(MAX_VOXEL_CELLS * 6 * 3);
  private readonly vectorGeom: THREE.BufferGeometry;
  private readonly vectorMat: THREE.LineBasicMaterial;
  private readonly vectorLines: THREE.LineSegments;
  private readonly voxelBoxGeom: THREE.BoxGeometry;
  private readonly voxelBoxMat: THREE.MeshBasicMaterial;
  private readonly voxelInstancedMesh: THREE.InstancedMesh;
  private readonly voxelDummy = new THREE.Object3D();
  private readonly voxelColor = new THREE.Color();

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    this.root.add(this.presetGroup);
    this.drumGroup.visible = false;
    this.root.add(this.drumGroup);
    this.root.add(this.meshGroup);
    this.root.add(this.staticMeshGroup);

    this.spawnRingGeom = createCircleLoopGeometry(1, 32, 'xz', 0);
    const spawnerArrowOffsets: readonly [number, number, number][] = [
      [-0.45, 0, 0],
      [0.45, 0, 0],
      [0, 0, -0.45],
      [0, 0, 0.45],
    ];
    // Unit-radius normalized arrow & beacon geometries; uniformly scaled by pt.radius in updateSpawnPoints()
    this.spawnArrowsGeom = create3DArrowSegments(spawnerArrowOffsets, -0.1, -0.85, 0.16);
    this.spawnBeaconGeom = new THREE.SphereGeometry(0.12, 12, 8);
    this.root.add(this.spawnPointsGroup);

    this.zoneBoxGeom = new THREE.BoxGeometry(1, 1, 1);
    this.zoneEdgesGeom = new THREE.EdgesGeometry(this.zoneBoxGeom);
    this.zoneCylGeom = new THREE.CylinderGeometry(1, 1, 1, 36, 1, false);
    this.zoneCylEdgesGeom = new THREE.EdgesGeometry(this.zoneCylGeom, 12);
    this.root.add(this.zonesGroup);

    this.initInteractionGuides();
    this.guideGroup.visible = false;
    this.root.add(this.guideGroup);

    this.clipGuidePlaneGeom = new THREE.PlaneGeometry(1, 1);
    this.clipGuidePlaneMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.08,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.clipGuideMesh = new THREE.Mesh(
      this.clipGuidePlaneGeom,
      this.clipGuidePlaneMat
    );
    this.clipGuideEdgeGeom = new THREE.EdgesGeometry(this.clipGuidePlaneGeom);
    this.clipGuideEdgeMat = new THREE.LineBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.78,
    });
    this.clipGuideEdges = new THREE.LineSegments(
      this.clipGuideEdgeGeom,
      this.clipGuideEdgeMat
    );
    this.clipGuideGroup.add(this.clipGuideMesh, this.clipGuideEdges);
    this.clipGuideGroup.visible = false;
    this.root.add(this.clipGuideGroup);

    // Initialize preallocated 3D velocity vector arrows (6 vertices per arrow)
    this.vectorGeom = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.vectorPositions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const colAttr = new THREE.BufferAttribute(this.vectorColors, 3);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    this.vectorGeom.setAttribute('position', posAttr);
    this.vectorGeom.setAttribute('color', colAttr);
    this.vectorGeom.setDrawRange(0, 0);
    this.vectorMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
    });
    this.vectorLines = new THREE.LineSegments(this.vectorGeom, this.vectorMat);
    this.vectorLines.frustumCulled = false;
    this.vectorLines.visible = false;

    // Initialize preallocated 3D packing & dead-zone InstancedMesh cubes
    this.voxelBoxGeom = new THREE.BoxGeometry(1, 1, 1);
    this.voxelBoxMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    });
    this.voxelInstancedMesh = new THREE.InstancedMesh(
      this.voxelBoxGeom,
      this.voxelBoxMat,
      MAX_VOXEL_CELLS
    );
    this.voxelInstancedMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.voxelInstancedMesh.count = 0;
    this.voxelInstancedMesh.frustumCulled = false;
    this.voxelInstancedMesh.visible = false;
    for (let i = 0; i < MAX_VOXEL_CELLS; i++) {
      this.voxelInstancedMesh.setColorAt(i, this.voxelColor.setHex(0x38bdf8));
    }

    this.spatialFieldGroup.add(this.vectorLines, this.voxelInstancedMesh);
    this.root.add(this.spatialFieldGroup);

    this.scene.add(this.root);
  }

  private initInteractionGuides(): void {
    // 1. Spawn mode: translucent cyan 3D sphere shell + wireframe
    const sphereGeom = new THREE.SphereGeometry(1, 24, 16);
    const sphereMat = new THREE.MeshBasicMaterial({
      color: SPAWN_GUIDE_HEX,
      transparent: true,
      opacity: 0.12,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const sphereMesh = new THREE.Mesh(sphereGeom, sphereMat);
    this.spawnGuideGroup.add(sphereMesh);

    const wireSource = new THREE.SphereGeometry(1, 12, 8);
    const sphereWireGeom = new THREE.WireframeGeometry(wireSource);
    wireSource.dispose();
    const sphereWireMat = new THREE.LineBasicMaterial({
      color: SPAWN_GUIDE_HEX,
      transparent: true,
      opacity: 0.5,
    });
    const sphereWire = new THREE.LineSegments(sphereWireGeom, sphereWireMat);
    this.spawnGuideGroup.add(sphereWire);

    this.guideGroup.add(this.spawnGuideGroup);
    this.guideDisposables.push(sphereGeom, sphereMat, sphereWireGeom, sphereWireMat);
  }

  private trackDisposable<T extends Disposable>(item: T): T {
    this.presetDisposables.push(item);
    return item;
  }

  private trackClippableMaterial<T extends THREE.Material>(mat: T): T {
    this.presetDisposables.push(mat);
    this.clippableMaterials.push(mat);
    mat.clippingPlanes = this.activeClippingPlanes;
    return mat;
  }

  private clearPresetVisuals(): void {
    this.presetGroup.clear();
    this.staticSpawnerGroup = null;
    this.drumGroup.clear();
    this.drumGroup.visible = false;
    this.drumGroup.rotation.z = 0;
    this.meshGroup.clear();
    this.meshGroup.position.set(0, 0, 0);
    this.meshGroup.rotation.set(0, 0, 0);
    this.staticMeshGroup.clear();
    this.clippableMaterials.length = 0;

    for (let i = 0; i < this.presetDisposables.length; i++) {
      this.presetDisposables[i].dispose();
    }
    this.presetDisposables.length = 0;
  }

  private buildQuadWall(
    shape: QuadWall3D,
    floorMat: THREE.MeshStandardMaterial,
    floorEdgeMat: THREE.LineBasicMaterial,
    glassMat: THREE.MeshStandardMaterial,
    glassEdgeMat: THREE.LineBasicMaterial
  ): void {
    if (shape.visible === false) {
      return;
    }

    const width = Math.max(1e-4, shape.halfU * 2);
    const height = Math.max(1e-4, shape.halfV * 2);
    const isFloor = Math.abs(shape.normal.y) > 0.7;

    const planeGeom = this.trackDisposable(new THREE.PlaneGeometry(width, height));
    const edgesGeom = this.trackDisposable(new THREE.EdgesGeometry(planeGeom));

    this.scratchU.set(shape.uAxis.x, shape.uAxis.y, shape.uAxis.z).normalize();
    this.scratchV.set(shape.vAxis.x, shape.vAxis.y, shape.vAxis.z).normalize();
    this.scratchN.set(shape.normal.x, shape.normal.y, shape.normal.z).normalize();
    this.scratchCross.crossVectors(this.scratchU, this.scratchV);
    if (this.scratchCross.dot(this.scratchN) < 0) {
      this.scratchN.negate();
    }
    this.scratchBasis.makeBasis(this.scratchU, this.scratchV, this.scratchN);

    const panel = new THREE.Mesh(planeGeom, isFloor ? floorMat : glassMat);
    panel.quaternion.setFromRotationMatrix(this.scratchBasis);

    const edges = new THREE.LineSegments(edgesGeom, isFloor ? floorEdgeMat : glassEdgeMat);
    panel.add(edges);
    if (shape.rotating) {
      panel.position.set(
        shape.center.x - this.drumGroup.position.x,
        shape.center.y - this.drumGroup.position.y,
        shape.center.z - this.drumGroup.position.z
      );
      this.drumGroup.add(panel);
    } else {
      panel.position.set(shape.center.x, shape.center.y, shape.center.z);
      this.presetGroup.add(panel);
    }
  }

  private buildConeWall(shape: ConeWall3D): void {
    const height = Math.max(1e-4, shape.yTop - shape.yBottom);
    const centerY = (shape.yBottom + shape.yTop) * 0.5;

    const coneGeom = this.trackDisposable(
      new THREE.CylinderGeometry(shape.rTop, shape.rBottom, height, 48, 1, true)
    );
    const coneMat = this.trackClippableMaterial(
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        roughness: 0.22,
        metalness: 0.12,
        transparent: true,
        opacity: 0.16,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const coneMesh = new THREE.Mesh(coneGeom, coneMat);
    coneMesh.position.set(shape.centerX, centerY, shape.centerZ);
    this.presetGroup.add(coneMesh);

    const topRimGeom = this.trackDisposable(createCircleLoopGeometry(shape.rTop, 64, 'xz', 0));
    const topRimMat = this.trackClippableMaterial(
      new THREE.LineBasicMaterial({
        color: 0x94a3b8,
        transparent: true,
        opacity: 0.85,
      })
    );
    const topRim = new THREE.LineLoop(topRimGeom, topRimMat);
    topRim.position.set(shape.centerX, shape.yTop, shape.centerZ);
    this.presetGroup.add(topRim);

    const bottomRimGeom = this.trackDisposable(
      createCircleLoopGeometry(shape.rBottom, 64, 'xz', 0)
    );
    const bottomRimMat = this.trackClippableMaterial(
      new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.95,
      })
    );
    const bottomRim = new THREE.LineLoop(bottomRimGeom, bottomRimMat);
    bottomRim.position.set(shape.centerX, shape.yBottom, shape.centerZ);
    this.presetGroup.add(bottomRim);
  }

  private buildCylinderDrum(shape: CylinderWall3D): void {
    const r = shape.radius;
    const halfL = shape.halfLength;
    const length = Math.max(1e-4, halfL * 2);

    this.drumGroup.position.set(shape.center.x, shape.center.y, shape.center.z);
    this.drumGroup.rotation.z = 0;
    this.drumGroup.visible = true;

    // Translucent cylinder barrel aligned along Z
    const barrelGeom = this.trackDisposable(
      new THREE.CylinderGeometry(r, r, length, 48, 1, true)
    );
    barrelGeom.rotateX(Math.PI * 0.5);
    const barrelMat = this.trackClippableMaterial(
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        roughness: 0.2,
        metalness: 0.15,
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.drumGroup.add(new THREE.Mesh(barrelGeom, barrelMat));

    // Front & back circular cap rings
    const capRingGeom = this.trackDisposable(createCircleLoopGeometry(r, 64, 'xy', 0));
    const capRingMat = this.trackClippableMaterial(
      new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.88,
      })
    );
    const frontRing = new THREE.LineLoop(capRingGeom, capRingMat);
    frontRing.position.z = halfL;
    const backRing = new THREE.LineLoop(capRingGeom, capRingMat);
    backRing.position.z = -halfL;
    this.drumGroup.add(frontRing, backRing);

    // Subtle glass end-caps
    const endCapGeom = this.trackDisposable(new THREE.CircleGeometry(r, 48));
    const endCapMat = this.trackClippableMaterial(
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.08,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const frontCap = new THREE.Mesh(endCapGeom, endCapMat);
    frontCap.position.z = halfL;
    const backCap = new THREE.Mesh(endCapGeom, endCapMat);
    backCap.position.z = -halfL;
    this.drumGroup.add(frontCap, backCap);

    // 4 axial rib lines along the inside wall
    const ribRadius = r * 0.992;
    const ribPositions = new Float32Array(4 * 2 * 3);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const rx = Math.cos(a) * ribRadius;
      const ry = Math.sin(a) * ribRadius;
      const base = i * 6;
      ribPositions[base] = rx;
      ribPositions[base + 1] = ry;
      ribPositions[base + 2] = -halfL;
      ribPositions[base + 3] = rx;
      ribPositions[base + 4] = ry;
      ribPositions[base + 5] = halfL;
    }
    const ribGeom = this.trackDisposable(new THREE.BufferGeometry());
    ribGeom.setAttribute('position', new THREE.BufferAttribute(ribPositions, 3));
    const ribMat = this.trackClippableMaterial(
      new THREE.LineBasicMaterial({
        color: 0x22d3ee,
        transparent: true,
        opacity: 0.72,
      })
    );
    this.drumGroup.add(new THREE.LineSegments(ribGeom, ribMat));

    // 6 radial spoke lines on both front & back caps
    const innerR = r * 0.14;
    const outerR = r * 0.98;
    const spokePositions = new Float32Array(12 * 2 * 3);
    let p = 0;
    for (let capSign = -1; capSign <= 1; capSign += 2) {
      const zPos = capSign * halfL;
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const cosA = Math.cos(a);
        const sinA = Math.sin(a);
        spokePositions[p++] = cosA * innerR;
        spokePositions[p++] = sinA * innerR;
        spokePositions[p++] = zPos;
        spokePositions[p++] = cosA * outerR;
        spokePositions[p++] = sinA * outerR;
        spokePositions[p++] = zPos;
      }
    }
    const spokeGeom = this.trackDisposable(new THREE.BufferGeometry());
    spokeGeom.setAttribute('position', new THREE.BufferAttribute(spokePositions, 3));
    const spokeMat = this.trackClippableMaterial(
      new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.45,
      })
    );
    this.drumGroup.add(new THREE.LineSegments(spokeGeom, spokeMat));
  }

  private buildMeshWall(shape: MeshWall3D): void {
    if (shape.triangleCount <= 0 || shape.triangles.length < 9) {
      return;
    }

    const triLength = Math.min(shape.triangles.length, shape.triangleCount * 9);
    const positionData =
      triLength === shape.triangles.length
        ? shape.triangles
        : shape.triangles.subarray(0, triLength);

    const geom = this.trackDisposable(new THREE.BufferGeometry());
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positionData, 3));
    geom.computeVertexNormals();

    const isStationary = Boolean(shape.isStationary);
    const meshMat = this.trackClippableMaterial(
      new THREE.MeshStandardMaterial({
        color: isStationary ? 0xfbbf24 : 0x38bdf8,
        roughness: 0.28,
        metalness: 0.15,
        transparent: true,
        opacity: isStationary ? 0.2 : 0.24,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const mesh = new THREE.Mesh(geom, meshMat);

    const edgesGeom = this.trackDisposable(new THREE.EdgesGeometry(geom, 22));
    const edgesMat = this.trackClippableMaterial(
      new THREE.LineBasicMaterial({
        color: isStationary ? 0xfcd34d : 0x7dd3fc,
        transparent: true,
        opacity: isStationary ? 0.45 : 0.4,
      })
    );
    const edges = new THREE.LineSegments(edgesGeom, edgesMat);
    mesh.add(edges);

    if (isStationary) {
      this.staticMeshGroup.add(mesh);
    } else {
      this.meshGroup.add(mesh);
    }
  }

  private buildMeasurementGate(gate: MeasurementGate3D): void {
    const spanA = Math.max(1e-4, gate.maxA - gate.minA);
    const spanB = Math.max(1e-4, gate.maxB - gate.minB);
    const midA = (gate.minA + gate.maxA) * 0.5;
    const midB = (gate.minB + gate.maxB) * 0.5;

    const framePositions = new Float32Array(24);
    const planeGeom =
      gate.axis === 'y' || gate.axis === 'z'
        ? this.trackDisposable(new THREE.PlaneGeometry(spanA, spanB))
        : this.trackDisposable(new THREE.PlaneGeometry(spanB, spanA));
    const planeMat = this.trackDisposable(
      new THREE.MeshBasicMaterial({
        color: MEASUREMENT_HEX,
        transparent: true,
        opacity: 0.08,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const planeMesh = new THREE.Mesh(planeGeom, planeMat);

    if (gate.axis === 'y') {
      const y = gate.value;
      // 4 edges in XZ plane at y = gate.value
      const corners: readonly [number, number, number][] = [
        [gate.minA, y, gate.minB],
        [gate.maxA, y, gate.minB],
        [gate.maxA, y, gate.maxB],
        [gate.minA, y, gate.maxB],
      ];
      this.writeRectLoopSegments(framePositions, corners);
      planeMesh.rotation.x = -Math.PI * 0.5;
      planeMesh.position.set(midA, y, midB);
    } else if (gate.axis === 'z') {
      const z = gate.value;
      // 4 edges in XY plane at z = gate.value
      const corners: readonly [number, number, number][] = [
        [gate.minA, gate.minB, z],
        [gate.maxA, gate.minB, z],
        [gate.maxA, gate.maxB, z],
        [gate.minA, gate.maxB, z],
      ];
      this.writeRectLoopSegments(framePositions, corners);
      planeMesh.position.set(midA, midB, z);
    } else {
      const x = gate.value;
      // 4 edges in YZ plane at x = gate.value
      const corners: readonly [number, number, number][] = [
        [x, gate.minA, gate.minB],
        [x, gate.maxA, gate.minB],
        [x, gate.maxA, gate.maxB],
        [x, gate.minA, gate.maxB],
      ];
      this.writeRectLoopSegments(framePositions, corners);
      planeMesh.rotation.y = Math.PI * 0.5;
      planeMesh.position.set(x, midA, midB);
    }

    const frameGeom = this.trackDisposable(new THREE.BufferGeometry());
    frameGeom.setAttribute('position', new THREE.BufferAttribute(framePositions, 3));
    const frameMat = this.trackDisposable(
      new THREE.LineDashedMaterial({
        color: MEASUREMENT_HEX,
        dashSize: 0.2,
        gapSize: 0.12,
        transparent: true,
        opacity: 0.94,
      })
    );
    const frame = new THREE.LineSegments(frameGeom, frameMat);
    frame.computeLineDistances();

    this.presetGroup.add(planeMesh, frame);
  }

  private writeRectLoopSegments(
    out: Float32Array,
    corners: readonly [number, number, number][]
  ): void {
    let p = 0;
    for (let i = 0; i < 4; i++) {
      const a = corners[i];
      const b = corners[(i + 1) % 4];
      out[p++] = a[0]; out[p++] = a[1]; out[p++] = a[2];
      out[p++] = b[0]; out[p++] = b[1]; out[p++] = b[2];
    }
  }

  private buildSpawnerIndicator(spawner: SpawnerConfig3D): void {
    if (!spawner.enabled) {
      return;
    }

    const r = Math.max(0.002, spawner.radius);
    const innerR = r * 0.78;
    const spawnerGroup = new THREE.Group();
    spawnerGroup.position.set(spawner.x, spawner.y, spawner.z);

    const ringGeom = this.trackDisposable(new THREE.RingGeometry(innerR, r, 48));
    ringGeom.rotateX(-Math.PI * 0.5);
    const ringMat = this.trackDisposable(
      new THREE.MeshBasicMaterial({
        color: SPAWN_GUIDE_HEX,
        transparent: true,
        opacity: 0.38,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    spawnerGroup.add(new THREE.Mesh(ringGeom, ringMat));

    const discGeom = this.trackDisposable(new THREE.CircleGeometry(innerR, 48));
    discGeom.rotateX(-Math.PI * 0.5);
    const discMat = this.trackDisposable(
      new THREE.MeshBasicMaterial({
        color: SPAWN_GUIDE_HEX,
        transparent: true,
        opacity: 0.09,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    spawnerGroup.add(new THREE.Mesh(discGeom, discMat));

    const outlineGeom = this.trackDisposable(createCircleLoopGeometry(r, 48, 'xz', 0));
    const outlineMat = this.trackDisposable(
      new THREE.LineBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: 0.88,
      })
    );
    spawnerGroup.add(new THREE.LineLoop(outlineGeom, outlineMat));

    const spread = r * 0.48;
    const arrowOffsets: readonly [number, number, number][] = [
      [0, 0, 0],
      [-spread, 0, 0],
      [spread, 0, 0],
      [0, 0, -spread],
      [0, 0, spread],
    ];
    const arrowsGeom = this.trackDisposable(
      create3DArrowSegments(arrowOffsets, -0.1 * r, -0.85 * r, 0.16 * r)
    );
    const arrowsMat = this.trackDisposable(
      new THREE.LineBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: 0.88,
      })
    );
    spawnerGroup.add(new THREE.LineSegments(arrowsGeom, arrowsMat));

    this.staticSpawnerGroup = spawnerGroup;
    this.presetGroup.add(spawnerGroup);
  }

  private allocateSpawnPointMarker(): SpawnPointMarker {
    const group = new THREE.Group();
    const lineMat = new THREE.LineBasicMaterial({
      color: SPAWNER_ACTIVE_HEX,
      transparent: true,
      opacity: 0.9,
    });
    const beaconMat = new THREE.MeshBasicMaterial({
      color: SPAWNER_ACTIVE_HEX,
      transparent: true,
      opacity: 0.95,
    });

    const ring = new THREE.LineLoop(this.spawnRingGeom, lineMat);
    const arrows = new THREE.LineSegments(this.spawnArrowsGeom, lineMat);
    const beacon = new THREE.Mesh(this.spawnBeaconGeom, beaconMat);

    group.add(ring, arrows, beacon);
    this.spawnPointsGroup.add(group);

    return { group, ring, arrows, beacon, lineMat, beaconMat };
  }

  /**
   * Updates pooled 3D spawn-point nozzle rings, downward flow arrows, and center beacons
   * with zero per-frame allocations once pool capacity is reached.
   */
  public updateSpawnPoints(points: readonly SpawnPoint3D[], selectedId?: string | null): void {
    if (this.staticSpawnerGroup) {
      this.staticSpawnerGroup.visible = false;
    }

    while (this.spawnPointPool.length < points.length) {
      this.spawnPointPool.push(this.allocateSpawnPointMarker());
    }

    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      const marker = this.spawnPointPool[i];
      marker.group.visible = true;
      marker.group.position.set(pt.x, pt.y, pt.z);

      const ringScale = Math.max(0.002, pt.radius);
      marker.ring.scale.set(ringScale, ringScale, ringScale);
      marker.arrows.scale.set(ringScale, ringScale, ringScale);
      marker.beacon.scale.set(ringScale, ringScale, ringScale);

      let colorHex: number;
      if (pt.id === selectedId) {
        colorHex = SPAWNER_SELECTED_HEX;
      } else if (!pt.enabled) {
        colorHex = SPAWNER_DISABLED_HEX;
      } else if (pt.quantity > 0 && pt.emitted >= pt.quantity) {
        colorHex = SPAWNER_FINISHED_HEX;
      } else {
        colorHex = SPAWNER_ACTIVE_HEX;
      }

      marker.lineMat.color.setHex(colorHex);
      marker.beaconMat.color.setHex(colorHex);
      const isHighlighted = pt.enabled || pt.id === selectedId;
      marker.lineMat.opacity = isHighlighted ? 0.9 : 0.45;
      marker.beaconMat.opacity = isHighlighted ? 0.95 : 0.5;
    }

    for (let i = points.length; i < this.spawnPointPool.length; i++) {
      this.spawnPointPool[i].group.visible = false;
    }
  }

  private allocateZoneMarker(): ZoneMarker {
    const group = new THREE.Group();
    const fillMat = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.06,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const edgeMat = new THREE.LineBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.68,
    });

    const boxFillMesh = new THREE.Mesh(this.zoneBoxGeom, fillMat);
    const boxEdges = new THREE.LineSegments(this.zoneEdgesGeom, edgeMat);
    const cylFillMesh = new THREE.Mesh(this.zoneCylGeom, fillMat);
    const cylEdges = new THREE.LineSegments(this.zoneCylEdgesGeom, edgeMat);
    cylFillMesh.visible = false;
    cylEdges.visible = false;

    group.add(boxFillMesh, boxEdges, cylFillMesh, cylEdges);
    this.zonesGroup.add(group);

    return {
      group,
      boxFillMesh,
      boxEdges,
      cylFillMesh,
      cylEdges,
      fillMat,
      edgeMat,
    };
  }

  /**
   * Updates pooled 3D boundary zones (Box or Cylinder translucent fill + crisp wireframe edges)
   * with zero per-frame allocations once pool capacity is reached.
   */
  public updateZones(zones: readonly RegionZone3D[], selectedZoneId?: string | null): void {
    while (this.zonePool.length < zones.length) {
      this.zonePool.push(this.allocateZoneMarker());
    }

    for (let i = 0; i < zones.length; i++) {
      const zone = zones[i];
      const marker = this.zonePool[i];
      const isSelected = zone.id === selectedZoneId;

      if (!zone.enabled && !isSelected) {
        marker.group.visible = false;
        continue;
      }

      marker.group.visible = true;
      marker.group.position.set(zone.x, zone.y, zone.z);

      const isCyl = zone.shape === "cylinder";
      marker.boxFillMesh.visible = !isCyl;
      marker.boxEdges.visible = !isCyl;
      marker.cylFillMesh.visible = isCyl;
      marker.cylEdges.visible = isCyl;

      if (isCyl) {
        const axis = zone.axis ?? "z";
        const defaultR =
          axis === "x"
            ? Math.max(zone.halfY, zone.halfZ)
            : axis === "y"
              ? Math.max(zone.halfX, zone.halfZ)
              : Math.max(zone.halfX, zone.halfY);
        const defaultHL =
          axis === "x" ? zone.halfX : axis === "y" ? zone.halfY : zone.halfZ;
        const r = Math.max(0.04, zone.radius ?? defaultR);
        const len = Math.max(0.04, (zone.halfLength ?? defaultHL) * 2);

        // THREE.CylinderGeometry is aligned along local Y axis with radius=1, height=1
        if (axis === "x") {
          marker.group.rotation.set(0, 0, -Math.PI * 0.5);
        } else if (axis === "z") {
          marker.group.rotation.set(Math.PI * 0.5, 0, 0);
        } else {
          marker.group.rotation.set(0, 0, 0);
        }
        marker.group.scale.set(r, len, r);
      } else {
        marker.group.rotation.set(0, 0, 0);
        marker.group.scale.set(
          Math.max(0.04, zone.halfX * 2),
          Math.max(0.04, zone.halfY * 2),
          Math.max(0.04, zone.halfZ * 2)
        );
      }

      marker.fillMat.color.setHex(zone.colorHex);
      marker.edgeMat.color.setHex(zone.colorHex);

      if (!zone.enabled) {
        marker.edgeMat.opacity = 0.25;
        marker.fillMat.opacity = 0.02;
      } else if (isSelected) {
        marker.edgeMat.opacity = 0.96;
        marker.fillMat.opacity = 0.11;
      } else {
        marker.edgeMat.opacity = 0.68;
        marker.fillMat.opacity = 0.06;
      }
    }

    for (let i = zones.length; i < this.zonePool.length; i++) {
      this.zonePool[i].group.visible = false;
    }
  }

  /**
   * Rebuilds all 3D translucent boundaries, drum assembly, measurement gate, and spawner indicator
   * for the specified preset, cleanly disposing previous GPU resources.
   */
  public setPreset(preset: PresetDefinition): void {
    this.clearPresetVisuals();

    const floorMat = this.trackClippableMaterial(
      new THREE.MeshStandardMaterial({
        color: 0x334155,
        roughness: 0.65,
        metalness: 0.15,
        transparent: true,
        opacity: 0.42,
        side: THREE.DoubleSide,
      })
    );
    const floorEdgeMat = this.trackClippableMaterial(
      new THREE.LineBasicMaterial({
        color: 0x64748b,
        transparent: true,
        opacity: 0.72,
      })
    );
    const glassMat = this.trackClippableMaterial(
      new THREE.MeshStandardMaterial({
        color: 0x7dd3fc,
        roughness: 0.15,
        metalness: 0.1,
        transparent: true,
        opacity: 0.12,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const glassEdgeMat = this.trackClippableMaterial(
      new THREE.LineBasicMaterial({
        color: 0x94a3b8,
        transparent: true,
        opacity: 0.52,
      })
    );

    for (let i = 0; i < preset.boundaries.length; i++) {
      const shape = preset.boundaries[i];
      if (shape.kind === 'quad') {
        this.buildQuadWall(shape, floorMat, floorEdgeMat, glassMat, glassEdgeMat);
      } else if (shape.kind === 'cone') {
        this.buildConeWall(shape);
      } else if (shape.kind === 'cylinder') {
        this.buildCylinderDrum(shape);
      } else if (shape.kind === 'mesh') {
        this.buildMeshWall(shape);
      }
    }

    this.buildMeasurementGate(preset.measurementGate);
    this.buildSpawnerIndicator(preset.spawner);
  }

  /**
   * Updates rotating drum orientation around the Z axis with zero heap allocations.
   */
  public updateDrumAngle(angle: number): void {
    this.drumGroup.rotation.z = angle;
  }

  /**
   * Updates rigid-body position and Euler rotation for imported MeshWall3D meshes with zero allocations.
   */
  public updateMeshTransform(transform: MeshTransformState): void {
    this.meshGroup.position.set(transform.x, transform.y, transform.z);
    this.meshGroup.rotation.set(transform.rx, transform.ry, transform.rz);
  }

  /**
   * Updates the 3D cursor placement guide sphere.
   */
  public updateInteractionGuide(interaction: InteractionState): void {
    if (!interaction.active) {
      this.guideGroup.visible = false;
      return;
    }

    this.guideGroup.visible = true;
    this.guideGroup.position.set(interaction.x, interaction.y, interaction.z);
    this.spawnGuideGroup.visible = true;

    const scale = Math.max(0.002, interaction.radius);
    this.guideGroup.scale.set(scale, scale, scale);
  }

  /**
   * Removes all boundary meshes from the scene and disposes all GPU buffers and materials.
   */
  public setClippingPlanes(planes: THREE.Plane[] | null): void {
    this.activeClippingPlanes = planes;
    this.vectorMat.clippingPlanes = planes;
    this.vectorMat.needsUpdate = true;
    this.voxelBoxMat.clippingPlanes = planes;
    this.voxelBoxMat.needsUpdate = true;
    for (let i = 0; i < this.clippableMaterials.length; i++) {
      const mat = this.clippableMaterials[i];
      mat.clippingPlanes = planes;
      mat.needsUpdate = true;
    }
  }

  /**
   * Updates the 3D spatial velocity vector field, local packing / dead-zone voxel overlay,
   * 3D contact force chain stress network, or 3D particle streamline ribbons
   * with zero per-frame geometry allocations.
   */
  public updateSpatialField(
    field: SpatialFieldSnapshot | null | undefined,
    mode: SpatialFieldMode
  ): void {
    if (!field || mode === 'off') {
      this.vectorLines.visible = false;
      this.voxelInstancedMesh.visible = false;
      return;
    }

    const cells = field.cells;
    const nCells = Math.min(cells.length, MAX_VOXEL_CELLS);

    if (mode === 'velocityVectors') {
      if (nCells === 0) {
        this.vectorLines.visible = false;
        this.voxelInstancedMesh.visible = false;
        return;
      }
      this.voxelInstancedMesh.visible = false;
      this.vectorLines.visible = true;

      const maxSpd = Math.max(0.25, field.maxSpeed);
      const baseLen = Math.max(0.35, field.cellSize * 0.92);
      let vFloats = 0;

      for (let i = 0; i < nCells; i++) {
        const c = cells[i];
        const spd = c.speed;
        const norm = Math.min(1, spd / maxSpd);
        let dirX = 0;
        let dirY = 1;
        let dirZ = 0;
        if (spd > 1e-5) {
          const invS = 1 / spd;
          dirX = c.vx * invS;
          dirY = c.vy * invS;
          dirZ = c.vz * invS;
        }
        const len = baseLen * (0.28 + 0.72 * norm);
        const halfLen = len * 0.5;
        const x0 = c.cx - dirX * halfLen;
        const y0 = c.cy - dirY * halfLen;
        const z0 = c.cz - dirZ * halfLen;
        const x1 = c.cx + dirX * halfLen;
        const y1 = c.cy + dirY * halfLen;
        const z1 = c.cz + dirZ * halfLen;

        // Orthogonal basis for 3D arrowhead fins
        let px = -dirY;
        let py = dirX;
        let pz = 0;
        const pLen = Math.hypot(px, py, pz);
        if (pLen < 1e-4) {
          px = 1;
          py = 0;
          pz = 0;
        } else {
          px /= pLen;
          py /= pLen;
        }
        const headLen = len * 0.28;
        const headWing = len * 0.16;
        const hx = x1 - dirX * headLen;
        const hy = y1 - dirY * headLen;
        const hz = z1 - dirZ * headLen;

        // Color: rose-red for stagnant dead-zone, cyan -> emerald -> amber for active flow
        let rCol = 0.22;
        let gCol = 0.74;
        let bCol = 0.97;
        if (c.isDeadZone) {
          rCol = 0.96;
          gCol = 0.25;
          bCol = 0.37;
        } else if (norm < 0.5) {
          const t = norm * 2;
          rCol = 0.22 * (1 - t) + 0.2 * t;
          gCol = 0.74 * (1 - t) + 0.83 * t;
          bCol = 0.97 * (1 - t) + 0.6 * t;
        } else {
          const t = (norm - 0.5) * 2;
          rCol = 0.2 * (1 - t) + 0.98 * t;
          gCol = 0.83 * (1 - t) + 0.75 * t;
          bCol = 0.6 * (1 - t) + 0.14 * t;
        }

        const pos = this.vectorPositions;
        const col = this.vectorColors;
        // Segment 1: main shaft
        pos[vFloats] = x0; pos[vFloats + 1] = y0; pos[vFloats + 2] = z0;
        pos[vFloats + 3] = x1; pos[vFloats + 4] = y1; pos[vFloats + 5] = z1;
        // Segment 2: left arrowhead fin
        pos[vFloats + 6] = x1; pos[vFloats + 7] = y1; pos[vFloats + 8] = z1;
        pos[vFloats + 9] = hx + px * headWing;
        pos[vFloats + 10] = hy + py * headWing;
        pos[vFloats + 11] = hz + pz * headWing;
        // Segment 3: right arrowhead fin
        pos[vFloats + 12] = x1; pos[vFloats + 13] = y1; pos[vFloats + 14] = z1;
        pos[vFloats + 15] = hx - px * headWing;
        pos[vFloats + 16] = hy - py * headWing;
        pos[vFloats + 17] = hz - pz * headWing;

        for (let k = 0; k < 18; k += 3) {
          col[vFloats + k] = rCol;
          col[vFloats + k + 1] = gCol;
          col[vFloats + k + 2] = bCol;
        }
        vFloats += 18;
      }

      const posAttr = this.vectorGeom.getAttribute('position') as THREE.BufferAttribute;
      const colAttr = this.vectorGeom.getAttribute('color') as THREE.BufferAttribute;
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
      this.vectorGeom.setDrawRange(0, nCells * 6);
    } else if (mode === 'forceChains') {
      this.voxelInstancedMesh.visible = false;
      const chains = field.forceChains;
      const chainCount = Math.min(
        MAX_VOXEL_CELLS,
        chains ? Math.floor(chains.length / 7) : 0
      );
      if (!chains || chainCount === 0) {
        this.vectorLines.visible = false;
        return;
      }
      this.vectorLines.visible = true;
      const maxFn = Math.max(1e-3, field.maxContactForce ?? 1);
      let vFloats = 0;
      const pos = this.vectorPositions;
      const col = this.vectorColors;

      for (let i = 0; i < chainCount; i++) {
        const base = i * 7;
        const x0 = chains[base];
        const y0 = chains[base + 1];
        const z0 = chains[base + 2];
        const x1 = chains[base + 3];
        const y1 = chains[base + 4];
        const z1 = chains[base + 5];
        const fn = chains[base + 6];
        const norm = Math.min(1, fn / maxFn);

        const dx = x1 - x0;
        const dy = y1 - y0;
        // Orthogonal offset for 3-strut stress bundle proportional to normal force
        let ox = -dy;
        let oy = dx;
        let oz = 0;
        const oLen = Math.hypot(ox, oy, oz);
        if (oLen > 1e-5) {
          const spread = (0.012 + 0.032 * norm) / oLen;
          ox *= spread;
          oy *= spread;
        } else {
          ox = 0.015;
          oy = 0;
        }

        // Color gradient: cyan (light contact) -> amber (medium stress) -> vivid rose-white (arch peak stress)
        let rCol = 0.22;
        let gCol = 0.78;
        let bCol = 0.98;
        if (norm < 0.5) {
          const t = norm * 2;
          rCol = 0.22 * (1 - t) + 0.98 * t;
          gCol = 0.78 * (1 - t) + 0.75 * t;
          bCol = 0.98 * (1 - t) + 0.15 * t;
        } else {
          const t = (norm - 0.5) * 2;
          rCol = 0.98 * (1 - t) + 1.0 * t;
          gCol = 0.75 * (1 - t) + 0.25 * t;
          bCol = 0.15 * (1 - t) + 0.48 * t;
        }

        // Center strut
        pos[vFloats] = x0; pos[vFloats + 1] = y0; pos[vFloats + 2] = z0;
        pos[vFloats + 3] = x1; pos[vFloats + 4] = y1; pos[vFloats + 5] = z1;
        // Parallel stress strut +offset
        pos[vFloats + 6] = x0 + ox; pos[vFloats + 7] = y0 + oy; pos[vFloats + 8] = z0 + oz;
        pos[vFloats + 9] = x1 + ox; pos[vFloats + 10] = y1 + oy; pos[vFloats + 11] = z1 + oz;
        // Parallel stress strut -offset
        pos[vFloats + 12] = x0 - ox; pos[vFloats + 13] = y0 - oy; pos[vFloats + 14] = z0 - oz;
        pos[vFloats + 15] = x1 - ox; pos[vFloats + 16] = y1 - oy; pos[vFloats + 17] = z1 - oz;

        for (let k = 0; k < 18; k += 3) {
          col[vFloats + k] = rCol;
          col[vFloats + k + 1] = gCol;
          col[vFloats + k + 2] = bCol;
        }
        vFloats += 18;
      }

      const posAttr = this.vectorGeom.getAttribute('position') as THREE.BufferAttribute;
      const colAttr = this.vectorGeom.getAttribute('color') as THREE.BufferAttribute;
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
      this.vectorGeom.setDrawRange(0, chainCount * 6);
    } else if (mode === 'streamlines') {
      this.voxelInstancedMesh.visible = false;
      const lines = field.streamlines;
      const lineCount = Math.min(
        MAX_VOXEL_CELLS,
        lines ? Math.floor(lines.length / 7) : 0
      );
      if (!lines || lineCount === 0) {
        this.vectorLines.visible = false;
        return;
      }
      this.vectorLines.visible = true;
      const maxSpd = Math.max(0.25, field.maxSpeed);
      let vFloats = 0;
      const pos = this.vectorPositions;
      const col = this.vectorColors;

      for (let i = 0; i < lineCount; i++) {
        const base = i * 7;
        const px = lines[base];
        const py = lines[base + 1];
        const pz = lines[base + 2];
        const vx = lines[base + 3];
        const vy = lines[base + 4];
        const vz = lines[base + 5];
        const spd = lines[base + 6];
        const norm = Math.min(1, spd / maxSpd);

        // Build curved/segmented 3-segment trajectory ribbon along local velocity + gravity curvature
        const dtSeg = 0.045;
        const x0 = px - vx * dtSeg;
        const y0 = py - vy * dtSeg;
        const z0 = pz - vz * dtSeg;
        const x1 = px;
        const y1 = py;
        const z1 = pz;
        const x2 = px + vx * dtSeg;
        const y2 = py + (vy - 0.8 * dtSeg) * dtSeg;
        const z2 = pz + vz * dtSeg;

        let dirX = vx;
        let dirY = vy;
        let dirZ = vz;
        const invS = spd > 1e-5 ? 1 / spd : 0;
        dirX *= invS;
        dirY *= invS;
        dirZ *= invS;
        let wx = -dirY;
        let wy = dirX;
        const wLen = Math.hypot(wx, wy);
        if (wLen > 1e-4) {
          wx /= wLen;
          wy /= wLen;
        } else {
          wx = 1;
          wy = 0;
        }
        const wing = 0.055 + 0.045 * norm;
        const hx = x2 - dirX * wing * 1.4;
        const hy = y2 - dirY * wing * 1.4;
        const hz = z2 - dirZ * wing * 1.4;

        // Color gradient: tail cyan -> emerald -> bright amber tip
        const rCol = 0.18 + 0.78 * norm;
        const gCol = 0.82 - 0.1 * norm;
        const bCol = 0.96 * (1 - norm * 0.75);

        // Segment 1: upstream tail -> current position
        pos[vFloats] = x0; pos[vFloats + 1] = y0; pos[vFloats + 2] = z0;
        pos[vFloats + 3] = x1; pos[vFloats + 4] = y1; pos[vFloats + 5] = z1;
        // Segment 2: current position -> downstream tip
        pos[vFloats + 6] = x1; pos[vFloats + 7] = y1; pos[vFloats + 8] = z1;
        pos[vFloats + 9] = x2; pos[vFloats + 10] = y2; pos[vFloats + 11] = z2;
        // Segment 3: streamline arrowhead barb
        pos[vFloats + 12] = x2; pos[vFloats + 13] = y2; pos[vFloats + 14] = z2;
        pos[vFloats + 15] = hx + wx * wing;
        pos[vFloats + 16] = hy + wy * wing;
        pos[vFloats + 17] = hz;

        for (let k = 0; k < 18; k += 3) {
          col[vFloats + k] = rCol;
          col[vFloats + k + 1] = gCol;
          col[vFloats + k + 2] = bCol;
        }
        vFloats += 18;
      }

      const posAttr = this.vectorGeom.getAttribute('position') as THREE.BufferAttribute;
      const colAttr = this.vectorGeom.getAttribute('color') as THREE.BufferAttribute;
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
      this.vectorGeom.setDrawRange(0, lineCount * 6);
    } else {
      if (nCells === 0) {
        this.vectorLines.visible = false;
        this.voxelInstancedMesh.visible = false;
        return;
      }
      this.vectorLines.visible = false;
      this.voxelInstancedMesh.visible = true;

      const maxPhi = Math.max(0.25, field.maxPacking);
      for (let i = 0; i < nCells; i++) {
        const c = cells[i];
        const normPhi = Math.min(1, c.packingFraction / maxPhi);
        const scaleFactor = 0.42 + 0.48 * normPhi;
        this.voxelDummy.position.set(c.cx, c.cy, c.cz);
        this.voxelDummy.scale.set(
          field.dx * scaleFactor,
          field.dy * scaleFactor,
          field.dz * scaleFactor
        );
        this.voxelDummy.updateMatrix();
        this.voxelInstancedMesh.setMatrixAt(i, this.voxelDummy.matrix);

        if (c.isDeadZone) {
          // Stagnant dead-zone highlighted in vivid rose-red
          this.voxelColor.setRGB(0.96, 0.25, 0.37);
        } else {
          // Packing fraction gradient: cyan (low) -> emerald (medium) -> amber (dense)
          this.voxelColor.setRGB(
            0.15 + 0.8 * normPhi,
            0.78 - 0.12 * normPhi,
            0.85 * (1 - normPhi) + 0.2
          );
        }
        this.voxelInstancedMesh.setColorAt(i, this.voxelColor);
      }
      this.voxelInstancedMesh.count = nCells;
      this.voxelInstancedMesh.instanceMatrix.needsUpdate = true;
      if (this.voxelInstancedMesh.instanceColor) {
        this.voxelInstancedMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  public updateClippingGuide(
    config: ClippingConfig,
    bounds: DomainBounds3D
  ): void {
    if (config.axis === 'off' || !config.showGuide) {
      this.clipGuideGroup.visible = false;
      return;
    }

    this.clipGuideGroup.visible = true;
    const spanX = Math.max(1, bounds.maxX - bounds.minX);
    const spanY = Math.max(1, bounds.maxY - bounds.minY);
    const spanZ = Math.max(1, bounds.maxZ - bounds.minZ);
    const cx = (bounds.minX + bounds.maxX) * 0.5;
    const cy = (bounds.minY + bounds.maxY) * 0.5;
    const cz = (bounds.minZ + bounds.maxZ) * 0.5;

    if (config.axis === 'x') {
      this.clipGuideGroup.position.set(config.position, cy, cz);
      this.clipGuideGroup.rotation.set(0, Math.PI * 0.5, 0);
      this.clipGuideGroup.scale.set(spanZ, spanY, 1);
    } else if (config.axis === 'y') {
      this.clipGuideGroup.position.set(cx, config.position, cz);
      this.clipGuideGroup.rotation.set(Math.PI * 0.5, 0, 0);
      this.clipGuideGroup.scale.set(spanX, spanZ, 1);
    } else {
      this.clipGuideGroup.position.set(cx, cy, config.position);
      this.clipGuideGroup.rotation.set(0, 0, 0);
      this.clipGuideGroup.scale.set(spanX, spanY, 1);
    }
  }

  public dispose(): void {
    this.clearPresetVisuals();

    this.clipGuidePlaneGeom.dispose();
    this.clipGuidePlaneMat.dispose();
    this.clipGuideEdgeGeom.dispose();
    this.clipGuideEdgeMat.dispose();

    for (let i = 0; i < this.guideDisposables.length; i++) {
      this.guideDisposables[i].dispose();
    }
    this.guideDisposables.length = 0;

    this.spawnRingGeom.dispose();
    this.spawnArrowsGeom.dispose();
    this.spawnBeaconGeom.dispose();
    for (let i = 0; i < this.spawnPointPool.length; i++) {
      this.spawnPointPool[i].lineMat.dispose();
      this.spawnPointPool[i].beaconMat.dispose();
    }
    this.spawnPointPool.length = 0;
    this.spawnPointsGroup.clear();

    this.zoneBoxGeom.dispose();
    this.zoneEdgesGeom.dispose();
    this.zoneCylGeom.dispose();
    this.zoneCylEdgesGeom.dispose();
    for (let i = 0; i < this.zonePool.length; i++) {
      this.zonePool[i].fillMat.dispose();
      this.zonePool[i].edgeMat.dispose();
    }
    this.zonePool.length = 0;
    this.zonesGroup.clear();

    this.vectorGeom.dispose();
    this.vectorMat.dispose();
    this.voxelBoxGeom.dispose();
    this.voxelBoxMat.dispose();
    this.voxelInstancedMesh.dispose();

    this.scene.remove(this.root);
  }
}
