import type { RegionZone3D, SpawnPoint3D, ToolMode, ZoneRole } from '../types/sim';

export type CameraViewPreset = 'iso' | 'front' | 'side' | 'top';

export interface ViewportOverlayCallbacks {
  onToolModeChange: (mode: ToolMode) => void;
  onCameraViewPreset: (view: CameraViewPreset) => void;
  onToggleCoordinates: (visible: boolean) => void;
  onCloseInspector: () => void;
  onUpdateZoneRole?: (zoneId: string, role: ZoneRole) => void;
  onJumpToStep?: (step: 'model' | 'particles') => void;
}

const TOOL_BUTTONS: readonly { id: ToolMode; label: string; key: string; title: string }[] = [
  { id: 'camera', label: '視点', key: '1', title: 'カメラ操作 (1) · 左ドラッグ回転 / 右ドラッグ移動 / ホイール拡大' },
  { id: 'place-spawner', label: '供給口', key: '2', title: '供給口配置 (2) · クリックした位置に供給口を作成' },
  { id: 'place-zone', label: '計測ゾーン', key: '3', title: '計測ゾーン配置 (3) · クリックした位置に計測ゾーンを作成' },
];

const VIEW_BUTTONS: readonly { id: CameraViewPreset; label: string; title: string }[] = [
  { id: 'iso', label: '3D', title: '斜視 3D ビューへリセット' },
  { id: 'front', label: '正面', title: '正面 (+Z) ビュー' },
  { id: 'side', label: '側面', title: '側面 (+X) ビュー' },
  { id: 'top', label: '上面', title: '上面 (+Y) ビュー' },
];

const ROLE_LABELS: Record<ZoneRole, string> = {
  'right-chamber': '右室 (供給側)',
  mechanism: '機構 (自己シール部)',
  'left-chamber': '左室 (排出側)',
  custom: 'その他',
};

function resolveZoneRole(zone: RegionZone3D): ZoneRole {
  if (zone.role) return zone.role;
  const text = `${zone.id} ${zone.label}`.toLowerCase();
  if (/right|右室|供給|第1室|c1|zone #1/.test(text)) return 'right-chamber';
  if (/mech|seal|throat|機構|自己シール|連通|スロート/.test(text)) return 'mechanism';
  if (/left|左室|排出|第2室|c2|zone #2/.test(text)) return 'left-chamber';
  return 'custom';
}

/**
 * Clean floating 3D viewport toolbar (Tools + Camera Presets) and
 * contextual Right Object Inspector that only appears when a zone or spawn point is selected.
 */
export class ViewportOverlay {
  private readonly toolbarEl: HTMLDivElement;
  private readonly toolBtns = new Map<ToolMode, HTMLButtonElement>();
  private readonly coordsBtnEl: HTMLButtonElement;

  private readonly inspectorEl: HTMLElement;
  private readonly inspectorTitleEl: HTMLSpanElement;
  private readonly inspectorBadgeEl: HTMLSpanElement;
  private readonly inspectorBodyEl: HTMLDivElement;

  private showCoordinates = true;
  private readonly callbacks: ViewportOverlayCallbacks;

  constructor(container: HTMLElement, initialToolMode: ToolMode, callbacks: ViewportOverlayCallbacks) {
    this.callbacks = callbacks;

    // Floating compact 3D viewport toolbar (top-center)
    this.toolbarEl = document.createElement('div');
    this.toolbarEl.className = 'viewport-floating-bar glass-panel';
    this.toolbarEl.setAttribute('aria-label', '3D Viewport Tools & Camera');

    const toolGroup = document.createElement('div');
    toolGroup.className = 'vf-group';
    for (const t of TOOL_BUTTONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `vf-btn ${t.id === initialToolMode ? 'is-active' : ''}`;
      btn.title = t.title;
      btn.innerHTML = `<span>${t.label}</span><kbd class="vf-kbd">${t.key}</kbd>`;
      btn.addEventListener('click', () => {
        this.setToolMode(t.id);
        callbacks.onToolModeChange(t.id);
      });
      this.toolBtns.set(t.id, btn);
      toolGroup.append(btn);
    }

    const sep = document.createElement('span');
    sep.className = 'vf-sep';

    const viewGroup = document.createElement('div');
    viewGroup.className = 'vf-group';
    for (const v of VIEW_BUTTONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'vf-btn vf-btn--view';
      btn.title = v.title;
      btn.textContent = v.label;
      btn.addEventListener('click', () => callbacks.onCameraViewPreset(v.id));
      viewGroup.append(btn);
    }

    const coordsBtn = document.createElement('button');
    coordsBtn.type = 'button';
    coordsBtn.className = 'vf-btn vf-btn--view is-active';
    coordsBtn.title = '3D 座標軸・グリッド表示 ON / OFF';
    coordsBtn.textContent = '軸';
    coordsBtn.addEventListener('click', () => {
      this.setShowCoordinates(!this.showCoordinates);
      callbacks.onToggleCoordinates(this.showCoordinates);
    });
    this.coordsBtnEl = coordsBtn;
    viewGroup.append(coordsBtn);

    this.toolbarEl.append(toolGroup, sep, viewGroup);

    // Contextual right-side floating inspector (hidden unless an object is selected)
    this.inspectorEl = document.createElement('aside');
    this.inspectorEl.className = 'context-inspector glass-panel is-hidden';
    this.inspectorEl.setAttribute('aria-label', 'Selected Object Inspector');

    const inspHeader = document.createElement('div');
    inspHeader.className = 'ci-header';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'ci-title-wrap';
    this.inspectorBadgeEl = document.createElement('span');
    this.inspectorBadgeEl.className = 'ci-badge';
    this.inspectorTitleEl = document.createElement('span');
    this.inspectorTitleEl.className = 'ci-title';
    titleWrap.append(this.inspectorBadgeEl, this.inspectorTitleEl);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'hud-collapse-btn';
    closeBtn.title = '選択解除して詳細パネルを閉じる';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => {
      this.hideInspector();
      callbacks.onCloseInspector();
    });

    inspHeader.append(titleWrap, closeBtn);
    this.inspectorBodyEl = document.createElement('div');
    this.inspectorBodyEl.className = 'ci-body';

    this.inspectorEl.append(inspHeader, this.inspectorBodyEl);
    container.append(this.toolbarEl, this.inspectorEl);
  }

  public setToolMode(mode: ToolMode): void {
    for (const [id, btn] of this.toolBtns.entries()) {
      btn.classList.toggle('is-active', id === mode);
      btn.setAttribute('aria-pressed', String(id === mode));
    }
  }

  public setShowCoordinates(visible: boolean): void {
    this.showCoordinates = visible;
    this.coordsBtnEl.classList.toggle('is-active', visible);
    this.coordsBtnEl.setAttribute('aria-pressed', String(visible));
  }

  public hideInspector(): void {
    this.inspectorEl.classList.add('is-hidden');
  }

  public inspectZone(zone: RegionZone3D): void {
    this.inspectorEl.classList.remove('is-hidden');
    this.inspectorBadgeEl.textContent = '計測境界';
    this.inspectorBadgeEl.className = 'ci-badge ci-badge--zone';
    this.inspectorTitleEl.textContent = zone.label;

    const phiPct = ((zone.packingFraction ?? 0) * 100).toFixed(1);
    const sealState = zone.isSelfSealed ? 'SEALED (自己シール成立)' : 'OPEN (未シール)';
    const role: ZoneRole = resolveZoneRole(zone);

    this.inspectorBodyEl.replaceChildren();

    const kv = document.createElement('div');
    kv.className = 'ci-kv-grid mono-num';
    kv.innerHTML = `
      <div class="ci-kv"><span>座標 (X,Y,Z)</span><strong>${zone.x.toFixed(2)}, ${zone.y.toFixed(2)}, ${zone.z.toFixed(2)} m</strong></div>
      <div class="ci-kv"><span>形状 / 寸法</span><strong>${zone.shape === 'cylinder' ? `円筒 R=${(zone.radius ?? zone.halfX).toFixed(2)}m` : `箱 ${(zone.halfX * 2).toFixed(2)}×${(zone.halfY * 2).toFixed(2)}×${(zone.halfZ * 2).toFixed(2)}m`}</strong></div>
      <div class="ci-kv"><span>内部粒子数 / 質量</span><strong>${zone.insideCount} 個 · ${(zone.insideMass ?? 0).toFixed(3)} kg</strong></div>
      <div class="ci-kv"><span>充填率 φ / 判定</span><strong>${phiPct}% · ${sealState}</strong></div>
    `;

    const roleWrap = document.createElement('div');
    roleWrap.className = 'ci-role-wrap';
    const roleLbl = document.createElement('div');
    roleLbl.className = 'ci-sub-label';
    roleLbl.textContent = `4経路解析ロール (現在: ${ROLE_LABELS[role]})`;
    const roleBtns = document.createElement('div');
    roleBtns.className = 'segmented-group segmented-group--2';
    for (const rid of ['right-chamber', 'mechanism', 'left-chamber', 'custom'] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `segmented-btn ${rid === role ? 'is-active' : ''}`;
      b.textContent = ROLE_LABELS[rid];
      b.addEventListener('click', () => {
        this.callbacks.onUpdateZoneRole?.(zone.id, rid);
      });
      roleBtns.append(b);
    }
    roleWrap.append(roleLbl, roleBtns);

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'tool-btn ci-edit-link';
    editBtn.textContent = 'STEP 1 で詳細寸法を編集 →';
    editBtn.addEventListener('click', () => this.callbacks.onJumpToStep?.('model'));

    this.inspectorBodyEl.append(kv, roleWrap, editBtn);
  }

  public inspectSpawnPoint(sp: SpawnPoint3D): void {
    this.inspectorEl.classList.remove('is-hidden');
    this.inspectorBadgeEl.textContent = '粒子発生点';
    this.inspectorBadgeEl.className = 'ci-badge ci-badge--spawn';
    this.inspectorTitleEl.textContent = sp.name;

    this.inspectorBodyEl.replaceChildren();
    const kv = document.createElement('div');
    kv.className = 'ci-kv-grid mono-num';
    kv.innerHTML = `
      <div class="ci-kv"><span>座標 (X,Y,Z)</span><strong>${sp.x.toFixed(2)}, ${sp.y.toFixed(2)}, ${sp.z.toFixed(2)} m</strong></div>
      <div class="ci-kv"><span>発生半径 / レート</span><strong>r=${sp.radius.toFixed(2)} m · ${sp.rate.toFixed(0)} /s</strong></div>
      <div class="ci-kv"><span>目標個数 / 発生済</span><strong>${sp.quantity === 0 ? '連続供給' : `${sp.emitted} / ${sp.quantity} 個`}</strong></div>
      <div class="ci-kv"><span>ステータス</span><strong>${sp.enabled ? '有効 (ON)' : '無効 (OFF)'}</strong></div>
    `;

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'tool-btn ci-edit-link';
    editBtn.textContent = 'STEP 2 で供給条件を編集 →';
    editBtn.addEventListener('click', () => this.callbacks.onJumpToStep?.('particles'));

    this.inspectorBodyEl.append(kv, editBtn);
  }

  public dispose(): void {
    this.toolbarEl.remove();
    this.inspectorEl.remove();
  }
}
