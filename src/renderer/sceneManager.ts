import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { DomainBounds3D, SavedCameraPose, ToolMode, Vec3 } from '../types/sim';

interface CameraPose {
  posX: number;
  posY: number;
  posZ: number;
  targetX: number;
  targetY: number;
  targetZ: number;
}

const DEFAULT_FOV = 42;
const RESET_DURATION_MS = 320;
const OBLIQUE_DIR_X = 0.55;
const OBLIQUE_DIR_Y = 0.32;
const OBLIQUE_DIR_Z = 1.15;
const OBLIQUE_DIR_LEN = Math.hypot(OBLIQUE_DIR_X, OBLIQUE_DIR_Y, OBLIQUE_DIR_Z);

const DEFAULT_CAMERA_POSE: CameraPose = {
  posX: (OBLIQUE_DIR_X / OBLIQUE_DIR_LEN) * 20,
  posY: (OBLIQUE_DIR_Y / OBLIQUE_DIR_LEN) * 20,
  posZ: (OBLIQUE_DIR_Z / OBLIQUE_DIR_LEN) * 20,
  targetX: 0,
  targetY: 0,
  targetZ: 0,
};

const DEFAULT_FRONT_POSE: CameraPose = {
  posX: 0,
  posY: 0,
  posZ: 18,
  targetX: 0,
  targetY: 0,
  targetZ: 0,
};

/**
 * Manages the Three.js Scene, PerspectiveCamera, WebGLRenderer, lighting, and OrbitControls.
 * Defaults to a flattering oblique 3D perspective with support for ToolMode switching,
 * smooth front-view / oblique reset animations, and view-plane raycasting from any 3D angle.
 */
export class SceneManager {
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly renderer: THREE.WebGLRenderer;
  public readonly controls: OrbitControls;

  private readonly container: HTMLElement;
  private readonly resizeObserver: ResizeObserver | null = null;
  private readonly targetPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  private readonly planeNormal = new THREE.Vector3(0, 0, 1);
  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly hitPoint = new THREE.Vector3();

  private currentBounds: DomainBounds3D | null = null;
  private toolMode: ToolMode = 'camera';
  private coordinateGroup = new THREE.Group();
  private showCoordinates = true;
  private coordDisposables: { dispose(): void }[] = [];

  // Smooth camera transition state
  private animActive = false;
  private animStartTime = 0;
  private animFrom: CameraPose = { ...DEFAULT_CAMERA_POSE };
  private animTo: CameraPose = { ...DEFAULT_CAMERA_POSE };

  private readonly handleResizeBound: () => void;
  private readonly handleControlsStartBound: () => void;

  constructor(container: HTMLElement) {
    this.container = container;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b0f19);
    this.scene.fog = new THREE.Fog(0x0b0f19, 45, 130);

    const { width, height } = this.measureContainer();
    const aspect = width / height;

    this.camera = new THREE.PerspectiveCamera(DEFAULT_FOV, aspect, 0.002, 240);
    this.camera.position.set(
      DEFAULT_CAMERA_POSE.posX,
      DEFAULT_CAMERA_POSE.posY,
      DEFAULT_CAMERA_POSE.posZ
    );
    this.camera.lookAt(0, 0, 0);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.renderer.localClippingEnabled = true;

    const canvas = this.renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    this.container.appendChild(canvas);

    this.setupLighting();
    this.scene.add(this.coordinateGroup);
    this.rebuildCoordinateHelpers(null);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = true;
    this.controls.enableZoom = true;
    this.controls.minDistance = 0.01;
    this.controls.maxDistance = 100;
    this.applyMouseButtonMapping();
    this.controls.target.set(0, 0, 0);
    this.controls.update();

    this.handleControlsStartBound = () => {
      this.animActive = false;
    };
    this.controls.addEventListener('start', this.handleControlsStartBound);

    this.handleResizeBound = () => this.resize();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(this.handleResizeBound);
      this.resizeObserver.observe(this.container);
    }
    window.addEventListener('resize', this.handleResizeBound);
  }

  private setupLighting(): void {
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.95);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.85);
    keyLight.position.set(6, 12, 14);
    this.scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xe2e8f0, 0.5);
    fillLight.position.set(-8, 4, 10);
    this.scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0x60a5fa, 0.9);
    rimLight.position.set(-8, -5, -12);
    this.scene.add(rimLight);
  }

  private measureContainer(): { width: number; height: number } {
    const width = Math.max(1, this.container.clientWidth || window.innerWidth || 800);
    const height = Math.max(1, this.container.clientHeight || window.innerHeight || 600);
    return { width, height };
  }

  private applyMouseButtonMapping(): void {
    if (this.toolMode === 'camera') {
      this.controls.mouseButtons = {
        LEFT: THREE.MOUSE.ROTATE,
        MIDDLE: THREE.MOUSE.DOLLY,
        RIGHT: THREE.MOUSE.PAN,
      };
    } else {
      // Free left-drag for cursor tools (spawn/airflow/place-spawner/place-zone) while preserving right-rotate & middle-pan
      this.controls.mouseButtons = {
        LEFT: null as unknown as THREE.MOUSE,
        MIDDLE: THREE.MOUSE.PAN,
        RIGHT: THREE.MOUSE.ROTATE,
      };
    }
  }

  private resize(): void {
    const { width, height } = this.measureContainer();
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
  }

  private computePoseForBounds(
    bounds: DomainBounds3D,
    view: 'oblique' | 'front' | 'side' | 'top'
  ): CameraPose {
    const cx = (bounds.minX + bounds.maxX) * 0.5;
    const cy = (bounds.minY + bounds.maxY) * 0.5;
    const cz = (bounds.minZ + bounds.maxZ) * 0.5;

    const domainW = Math.max(1e-6, bounds.maxX - bounds.minX);
    const domainH = Math.max(1e-6, bounds.maxY - bounds.minY);
    const domainD = Math.max(1e-6, bounds.maxZ - bounds.minZ);
    const boundingRadius = 0.5 * Math.hypot(domainW, domainH, domainD);
    const minCameraDist = boundingRadius * 0.5;

    const vFovRad = THREE.MathUtils.degToRad(this.camera.fov);
    const tanHalfV = Math.tan(vFovRad * 0.5);
    const aspect = Math.max(0.1, this.camera.aspect);
    const tanHalfH = tanHalfV * aspect;

    if (view === 'front') {
      const padding = 1.18;
      const distV = (domainH * padding) / (2 * tanHalfV);
      const distH = (domainW * padding) / (2 * tanHalfH);
      const dist = Math.max(distV, distH, minCameraDist) + domainD * 0.5;

      return {
        posX: cx,
        posY: cy,
        posZ: cz + dist,
        targetX: cx,
        targetY: cy,
        targetZ: cz,
      };
    }

    if (view === 'side') {
      const padding = 1.18;
      const distV = (domainH * padding) / (2 * tanHalfV);
      const distH = (domainD * padding) / (2 * tanHalfH);
      const dist = Math.max(distV, distH, minCameraDist) + domainW * 0.5;

      return {
        posX: cx + dist,
        posY: cy,
        posZ: cz,
        targetX: cx,
        targetY: cy,
        targetZ: cz,
      };
    }

    if (view === 'top') {
      const padding = 1.18;
      const distV = (domainD * padding) / (2 * tanHalfV);
      const distH = (domainW * padding) / (2 * tanHalfH);
      const dist = Math.max(distV, distH, minCameraDist) + domainH * 0.5;

      return {
        posX: cx,
        posY: cy + dist,
        posZ: cz + 0.001,
        targetX: cx,
        targetY: cy,
        targetZ: cz,
      };
    }

    const sinHalfMin = Math.sin(Math.atan(Math.min(tanHalfV, tanHalfH)));
    const dist = Math.max((boundingRadius * 1.16) / Math.max(0.1, sinHalfMin), minCameraDist);
    const scale = dist / OBLIQUE_DIR_LEN;

    return {
      posX: cx + OBLIQUE_DIR_X * scale,
      posY: cy + OBLIQUE_DIR_Y * scale,
      posZ: cz + OBLIQUE_DIR_Z * scale,
      targetX: cx,
      targetY: cy,
      targetZ: cz,
    };
  }

  private animateToPose(targetPose: CameraPose): void {
    this.animFrom = {
      posX: this.camera.position.x,
      posY: this.camera.position.y,
      posZ: this.camera.position.z,
      targetX: this.controls.target.x,
      targetY: this.controls.target.y,
      targetZ: this.controls.target.z,
    };
    this.animTo = { ...targetPose };
    this.animStartTime = performance.now();
    this.animActive = true;
  }

  /**
   * Enables or disables all OrbitControls pointer interactions.
   */
  public setControlsEnabled(enabled: boolean): void {
    this.controls.enabled = enabled;
  }

  /**
   * Configures OrbitControls mouse button bindings for the active interaction tool.
   */
  public setToolMode(mode: ToolMode): void {
    this.toolMode = mode;
    this.applyMouseButtonMapping();
  }

  /**
   * Raycasts screen client coordinates onto the plane passing through `controls.target`
   * perpendicular to the camera-to-target view axis.
   */
  public screenToWorldOnTargetPlane(clientX: number, clientY: number): Vec3 | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return null;
    }

    this.ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(this.ndc, this.camera);

    this.planeNormal.subVectors(this.camera.position, this.controls.target);
    if (this.planeNormal.lengthSq() < 1e-10) {
      this.planeNormal.set(0, 0, 1);
    } else {
      this.planeNormal.normalize();
    }
    this.targetPlane.setFromNormalAndCoplanarPoint(this.planeNormal, this.controls.target);

    const hit = this.raycaster.ray.intersectPlane(this.targetPlane, this.hitPoint);
    if (!hit) {
      return null;
    }
    return { x: hit.x, y: hit.y, z: hit.z };
  }

  /**
   * Immediately frames the camera in an oblique 3D pose fitting the given 3D domain bounds.
   */
  public fitBounds(bounds: DomainBounds3D): void {
    this.currentBounds = { ...bounds };
    this.rebuildCoordinateHelpers(bounds);
    this.animActive = false;

    const pose = this.computePoseForBounds(bounds, 'oblique');
    // Keep clipping planes, fog and zoom limits proportional to the model so
    // SI-scale models (e.g. 0.18 m) are neither tiny nor clipped, and legacy
    // auto-fit models (7.2 units) keep working.
    const dist = Math.max(
      1e-4,
      Math.hypot(
        pose.posX - pose.targetX,
        pose.posY - pose.targetY,
        pose.posZ - pose.targetZ
      )
    );
    this.camera.near = Math.max(1e-5, dist / 200);
    this.camera.far = Math.max(dist * 50, dist + 10);
    this.camera.updateProjectionMatrix();
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.near = dist * 2.5;
      this.scene.fog.far = dist * 8;
    }
    this.controls.minDistance = Math.max(1e-4, dist / 100);
    this.controls.maxDistance = Math.max(100, dist * 20);
    this.camera.position.set(pose.posX, pose.posY, pose.posZ);
    this.controls.target.set(pose.targetX, pose.targetY, pose.targetZ);
    this.camera.lookAt(pose.targetX, pose.targetY, pose.targetZ);
    this.controls.update();
  }

  /**
   * Captures the current 3D camera position and OrbitControls target for project serialization.
   */
  public getCameraPose(): SavedCameraPose {
    return {
      position: {
        x: this.camera.position.x,
        y: this.camera.position.y,
        z: this.camera.position.z,
      },
      target: {
        x: this.controls.target.x,
        y: this.controls.target.y,
        z: this.controls.target.z,
      },
    };
  }

  /**
   * Immediately restores a previously saved 3D camera position and OrbitControls target.
   */
  public setCameraPose(pose: SavedCameraPose): void {
    this.animActive = false;
    this.camera.position.set(pose.position.x, pose.position.y, pose.position.z);
    this.controls.target.set(pose.target.x, pose.target.y, pose.target.z);
    this.controls.update();
  }

  /**
   * Smoothly animates back to the 3D oblique pose for the current domain bounds.
   */
  public resetCamera(): void {
    const targetPose = this.currentBounds
      ? this.computePoseForBounds(this.currentBounds, 'oblique')
      : DEFAULT_CAMERA_POSE;
    this.animateToPose(targetPose);
  }

  /**
   * Smoothly animates to the front 2D-aligned view `(cx, cy, cz + dist)` for the current bounds.
   */
  public setFrontView(): void {
    this.setViewPreset('front');
  }

  /**
   * Smoothly animates to an isometric, front (+Z), side (+X), or top (+Y) orthographic-aligned view.
   */
  public setViewPreset(view: 'iso' | 'front' | 'side' | 'top'): void {
    const mapped = view === 'iso' ? 'oblique' : view;
    const fallback: CameraPose =
      view === 'front'
        ? DEFAULT_FRONT_POSE
        : view === 'side'
          ? { posX: 18, posY: 0, posZ: 0, targetX: 0, targetY: 0, targetZ: 0 }
          : view === 'top'
            ? { posX: 0, posY: 18, posZ: 0.001, targetX: 0, targetY: 0, targetZ: 0 }
            : DEFAULT_CAMERA_POSE;
    const targetPose = this.currentBounds
      ? this.computePoseForBounds(this.currentBounds, mapped)
      : fallback;
    this.animateToPose(targetPose);
  }

  /**
   * Updates the 3D scene canvas backdrop & fog to match dark or light UI theme.
   */
  public setTheme(theme: 'dark' | 'light'): void {
    const bgHex = theme === 'light' ? 0xeef2f7 : 0x0b0f19;
    this.scene.background = new THREE.Color(bgHex);
    this.scene.fog = new THREE.Fog(bgHex, 45, 130);
  }

  /**
   * Advances camera animations / OrbitControls damping and renders the scene.
   */
  public render(): void {
    if (this.animActive) {
      const elapsed = performance.now() - this.animStartTime;
      const rawT = Math.min(1, elapsed / RESET_DURATION_MS);
      // Cubic ease-out
      const t = 1 - Math.pow(1 - rawT, 3);

      this.camera.position.set(
        THREE.MathUtils.lerp(this.animFrom.posX, this.animTo.posX, t),
        THREE.MathUtils.lerp(this.animFrom.posY, this.animTo.posY, t),
        THREE.MathUtils.lerp(this.animFrom.posZ, this.animTo.posZ, t)
      );
      this.controls.target.set(
        THREE.MathUtils.lerp(this.animFrom.targetX, this.animTo.targetX, t),
        THREE.MathUtils.lerp(this.animFrom.targetY, this.animTo.targetY, t),
        THREE.MathUtils.lerp(this.animFrom.targetZ, this.animTo.targetZ, t)
      );

      if (rawT >= 1) {
        this.animActive = false;
      }
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * Releases WebGL resources, event listeners, and DOM elements.
   */
/**
   * Renders the current 3D scene immediately and returns a high-resolution PNG Data URL
   * suitable for academic papers and presentation figures.
   */
  public captureScreenshotDataUrl(): string {
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL("image/png");
  }

  /**
   * Renders a publication-ready screenshot on either pure white (#ffffff)
   * or a transparent background without disturbing the live viewport theme.
   */
  public capturePublicationScreenshotDataUrl(transparent = false): string {
    const prevBg = this.scene.background;
    const prevFog = this.scene.fog;
    const prevClearAlpha = this.renderer.getClearAlpha();
    try {
      this.scene.fog = null;
      this.scene.background = transparent ? null : new THREE.Color(0xffffff);
      this.renderer.setClearAlpha(transparent ? 0 : 1);
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      return this.renderer.domElement.toDataURL('image/png');
    } finally {
      this.scene.background = prevBg;
      this.scene.fog = prevFog;
      this.renderer.setClearAlpha(prevClearAlpha);
      this.renderer.render(this.scene, this.camera);
    }
  }

  public setShowCoordinates(visible: boolean): void {
    this.showCoordinates = visible;
    this.coordinateGroup.visible = visible;
  }

  public getShowCoordinates(): boolean {
    return this.showCoordinates;
  }

  private clearCoordinateHelpers(): void {
    this.coordinateGroup.clear();
    for (const d of this.coordDisposables) {
      d.dispose();
    }
    this.coordDisposables = [];
  }

  private createAxisLabelSprite(
    text: string,
    colorHex: string,
    worldScale: number
  ): THREE.Sprite {
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 96;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, 96, 96);
      ctx.fillStyle = 'rgba(11, 15, 25, 0.72)';
      ctx.beginPath();
      ctx.arc(48, 48, 30, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = colorHex;
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.fillStyle = colorHex;
      ctx.font = '700 44px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 48, 50);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(material);
    sprite.scale.set(worldScale, worldScale, 1);
    sprite.renderOrder = 10;
    this.coordDisposables.push(texture, material);
    return sprite;
  }

  private rebuildCoordinateHelpers(bounds: DomainBounds3D | null): void {
    this.clearCoordinateHelpers();

    const spanX = bounds ? Math.max(1e-6, bounds.maxX - bounds.minX) : 8;
    const spanY = bounds ? Math.max(1e-6, bounds.maxY - bounds.minY) : 8;
    const spanZ = bounds ? Math.max(1e-6, bounds.maxZ - bounds.minZ) : 8;
    const maxSpan = Math.max(spanX, spanY, spanZ);

    const axisLen = maxSpan * 0.42;
    const axes = new THREE.AxesHelper(axisLen);
    const axesMat = axes.material as THREE.Material;
    axesMat.depthTest = true;
    axesMat.transparent = true;
    axesMat.opacity = 0.9;
    this.coordDisposables.push(axes.geometry, axesMat);
    this.coordinateGroup.add(axes);

    const gridSize = maxSpan * 1.4;
    const grid = new THREE.GridHelper(gridSize, 12, 0x38bdf8, 0x334155);
    const gridMats = Array.isArray(grid.material) ? grid.material : [grid.material];
    for (const m of gridMats) {
      m.transparent = true;
      m.opacity = 0.16;
      m.depthWrite = false;
      this.coordDisposables.push(m);
    }
    this.coordDisposables.push(grid.geometry);
    this.coordinateGroup.add(grid);

    const labelScale = axisLen * 0.16;
    const labelOffset = axisLen + labelScale * 0.55;
    const xLabel = this.createAxisLabelSprite('X', '#f87171', labelScale);
    xLabel.position.set(labelOffset, 0, 0);
    const yLabel = this.createAxisLabelSprite('Y', '#4ade80', labelScale);
    yLabel.position.set(0, labelOffset, 0);
    const zLabel = this.createAxisLabelSprite('Z', '#38bdf8', labelScale);
    zLabel.position.set(0, 0, labelOffset);

    this.coordinateGroup.add(xLabel, yLabel, zLabel);
    this.coordinateGroup.visible = this.showCoordinates;
  }

  public dispose(): void {
    this.clearCoordinateHelpers();
    this.resizeObserver?.disconnect();
    window.removeEventListener('resize', this.handleResizeBound);
    this.controls.removeEventListener('start', this.handleControlsStartBound);
    this.controls.dispose();
    this.renderer.dispose();

    const canvas = this.renderer.domElement;
    if (canvas.parentElement === this.container) {
      this.container.removeChild(canvas);
    }
  }
}
