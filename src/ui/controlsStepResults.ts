import type { CppExportKind, CppStatusMessage, CppZoneStats, RegionZone3D, ZoneRole } from '../types/sim';
import { resolveZoneRole } from '../physics/presets';
import { iconSvg } from './controlsHelpers';
import type { PublicationExportFormat, PublicationFigureKind } from './publicationExporter';

export interface ProjectExportCallbacks {
  onSaveProject: () => void;
  onLoadProjectFile: (file: File) => void;
  onCppExport?: (kind: CppExportKind) => void;
  onExportPublicationFigure?: (kind: PublicationFigureKind, format: PublicationExportFormat) => void;
  onCapturePublicationPng?: (transparent: boolean) => void;
}

export interface ResultsDashboardEls {
  emptyEl: HTMLDivElement;
  contentEl: HTMLDivElement;
  roleWarnEl: HTMLDivElement;
  rightNodeMeta: HTMLElement;
  mechNodeMeta: HTMLElement;
  leftNodeMeta: HTMLElement;
  flowGridEl: HTMLElement;
  directFlowEl: HTMLElement;
  directFwdCount: HTMLElement;
  directFwdMass: HTMLElement;
  directBwdCount: HTMLElement;
  directBwdMass: HTMLElement;
  r2mCount: HTMLElement;
  r2mMass: HTMLElement;
  m2lCount: HTMLElement;
  m2lMass: HTMLElement;
  l2mCount: HTMLElement;
  l2mMass: HTMLElement;
  m2rCount: HTMLElement;
  m2rMass: HTMLElement;
  netVal: HTMLElement;
  perRevVal: HTMLElement;
  carryBackCard: HTMLElement;
  carryBackVal: HTMLElement;
  roundTripVal: HTMLElement;
  voidCard: HTMLElement;
  voidVal: HTMLElement;
  voidBadge: HTMLElement;
  revMeta: HTMLElement;
}

export interface ResultsDashboardViewModel {
  missingRoles: string[];
  roleWarningText: string;
  isTwoChamberMode: boolean;
  leftNodeText: string;
  mechNodeText: string;
  rightNodeText: string;
  r2mCountText: string;
  r2mMassText: string;
  m2lCountText: string;
  m2lMassText: string;
  l2mCountText: string;
  l2mMassText: string;
  m2rCountText: string;
  m2rMassText: string;
  netText: string;
  perRevText: string;
  carryBackText: string;
  hasCarryBack: boolean;
  roundTripText: string;
  voidText: string;
  voidBadgeText: string;
  sealStatus: 'sealed' | 'leak' | 'none';
  revMetaText: string;
}

export function formatCompactMass(kg: number, kgDecimals = 3): string {
  if (!Number.isFinite(kg)) return '0 g';
  const absKg = Math.abs(kg);
  if (absKg > 0 && absKg < 0.01) {
    return `${(kg * 1000).toFixed(2)} g`;
  }
  return `${kg.toFixed(kgDecimals)} kg`;
}

function summarizeRoleZones(zones: readonly CppZoneStats[]): {
  count: number;
  insideCount: number;
  insideMassKg: number;
  packingFraction: number;
  minLocalPackingFraction?: number;
  voidChannelAreaRatio?: number;
  hasGasLeakChannel: boolean;
} {
  let insideCount = 0;
  let insideMassKg = 0;
  let weightedPhiSum = 0;
  let weightSum = 0;
  let simplePhiSum = 0;
  let minLocalPhi: number | undefined;
  let maxVoidRatio: number | undefined;
  let hasGasLeakChannel = false;

  for (const z of zones) {
    insideCount += z.insideCount;
    insideMassKg += z.insideMassKg;
    const volWeight = z.effectiveVolumeM3 ?? z.geometricVolumeM3 ?? 1;
    if (Number.isFinite(volWeight) && volWeight > 0) {
      weightedPhiSum += z.packingFraction * volWeight;
      weightSum += volWeight;
    }
    simplePhiSum += z.packingFraction;
    if (z.minLocalPackingFraction !== undefined && Number.isFinite(z.minLocalPackingFraction)) {
      minLocalPhi =
        minLocalPhi === undefined ? z.minLocalPackingFraction : Math.min(minLocalPhi, z.minLocalPackingFraction);
    }
    if (z.voidChannelAreaRatio !== undefined && Number.isFinite(z.voidChannelAreaRatio)) {
      maxVoidRatio =
        maxVoidRatio === undefined ? z.voidChannelAreaRatio : Math.max(maxVoidRatio, z.voidChannelAreaRatio);
    }
    if (z.hasGasLeakChannel) {
      hasGasLeakChannel = true;
    }
  }

  const packingFraction =
    zones.length === 0 ? 0 : weightSum > 0 ? weightedPhiSum / weightSum : simplePhiSum / zones.length;

  return {
    count: zones.length,
    insideCount,
    insideMassKg,
    packingFraction,
    minLocalPackingFraction: minLocalPhi,
    voidChannelAreaRatio: maxVoidRatio,
    hasGasLeakChannel,
  };
}

const ROLE_DISPLAY_LABEL: Record<Exclude<ZoneRole, 'custom'>, string> = {
  'right-chamber': '右室',
  mechanism: '機構',
  'left-chamber': '左室',
};

export function computeResultsDashboardViewModel(
  msg: CppStatusMessage,
  configuredZones?: readonly RegionZone3D[]
): ResultsDashboardViewModel {
  const s = msg.stats!;
  const fw = s.fourWay;

  const rightZones = s.zones.filter((z) => z.role === 'right-chamber');
  const mechZones = s.zones.filter((z) => z.role === 'mechanism');
  const leftZones = s.zones.filter((z) => z.role === 'left-chamber');

  const right = summarizeRoleZones(rightZones);
  const mech = summarizeRoleZones(mechZones);
  const left = summarizeRoleZones(leftZones);

  const missingRoleIds: Exclude<ZoneRole, 'custom'>[] = [];
  if (right.count === 0) missingRoleIds.push('right-chamber');
  if (mech.count === 0) missingRoleIds.push('mechanism');
  if (left.count === 0) missingRoleIds.push('left-chamber');

  const missingRoles = missingRoleIds.map((id) => ROLE_DISPLAY_LABEL[id]);
  let roleWarningText = '';
  if (missingRoleIds.length > 0) {
    if (configuredZones && configuredZones.length > 0) {
      const configuredRoles = new Set(
        configuredZones.filter((z) => z.enabled).map((z) => resolveZoneRole(z))
      );
      const pendingLabels = missingRoleIds
        .filter((id) => configuredRoles.has(id))
        .map((id) => ROLE_DISPLAY_LABEL[id]);
      const unconfiguredLabels = missingRoleIds
        .filter((id) => !configuredRoles.has(id))
        .map((id) => ROLE_DISPLAY_LABEL[id]);
      if (unconfiguredLabels.length === 0 && pendingLabels.length > 0) {
        roleWarningText = `計測ロール（${pendingLabels.join('・')}）は設定済みです。反映するには STEP 4 で再度「C++20 計算開始」を実行してください。`;
      } else if (pendingLabels.length > 0) {
        roleWarningText = `STEP 1 で未設定の計測ロール（${unconfiguredLabels.join('・')}）を設定してください（${pendingLabels.join('・')}は設定済み・再計算で反映）。`;
      } else {
        roleWarningText = `STEP 1 で未設定の計測ロール（${unconfiguredLabels.join('・')}）を設定すると 4 経路輸送が正確に計測されます。`;
      }
    } else {
      roleWarningText = `STEP 1 で未設定の計測ロール（${missingRoles.join('・')}）を設定すると 4 経路輸送が正確に計測されます。`;
    }
  }

  const totalRevs = Math.abs(s.totalRotationAngleRad) / (2 * Math.PI);
  let perRevText = '1回転未満';
  if (totalRevs >= 1) {
    const perRevParticles = fw.netRightToLeftCount / totalRevs;
    perRevText = `${perRevParticles.toFixed(1)} particle/rev`;
  } else if (totalRevs >= 0.01) {
    perRevText = `1回転未満 (${totalRevs.toFixed(2)} rev)`;
  }

  let voidText = '--';
  let voidBadgeText = '--';
  let sealStatus: 'sealed' | 'leak' | 'none' = 'none';
  if (mech.count > 0 && mech.minLocalPackingFraction !== undefined) {
    const voidRatio = mech.voidChannelAreaRatio ?? 0;
    voidText = `${(mech.minLocalPackingFraction * 100).toFixed(1)}% / ${(voidRatio * 100).toFixed(0)}%`;
    sealStatus = mech.hasGasLeakChannel ? 'leak' : 'sealed';
    voidBadgeText = mech.hasGasLeakChannel ? 'ガス抜け警戒' : 'シール健全';
  }

  const pStr = s.rotationPeriodSec > 0 ? `${s.rotationPeriodSec.toFixed(2)}s` : '--';
  const phasePrefix = s.phase === 'settling' ? '[沈降中] ' : '';

  return {
    missingRoles,
    roleWarningText,
    isTwoChamberMode: mech.count === 0 && right.count > 0 && left.count > 0,
    leftNodeText: left.count > 0 ? `${left.insideCount.toLocaleString()}個` : '未設定',
    mechNodeText: mech.count > 0 ? `φ=${(mech.packingFraction * 100).toFixed(0)}%` : '未設定',
    rightNodeText: right.count > 0 ? `${right.insideCount.toLocaleString()}個` : '未設定',
    r2mCountText: `${fw.rightToMechCount.toLocaleString()}個`,
    r2mMassText: formatCompactMass(fw.rightToMechMassKg, 3),
    m2lCountText: `${fw.mechToLeftCount.toLocaleString()}個`,
    m2lMassText: formatCompactMass(fw.mechToLeftMassKg, 3),
    l2mCountText: `${fw.leftToMechCount.toLocaleString()}個`,
    l2mMassText: formatCompactMass(fw.leftToMechMassKg, 3),
    m2rCountText: `${fw.mechToRightCount.toLocaleString()}個`,
    m2rMassText: formatCompactMass(fw.mechToRightMassKg, 3),
    netText: `${fw.netRightToLeftCount.toLocaleString()}個 / ${formatCompactMass(fw.netRightToLeftMassKg, 4)}`,
    perRevText,
    carryBackText: `${fw.carryBackCount.toLocaleString()}個 (${formatCompactMass(fw.carryBackMassKg, 4)})`,
    hasCarryBack: fw.carryBackCount > 0,
    roundTripText: `${fw.roundTripParticles.toLocaleString()}個 (${fw.totalRoundTripEvents.toLocaleString()}回)`,
    voidText,
    voidBadgeText,
    sealStatus,
    revMetaText: `${phasePrefix}回転数: ${s.rpm.toFixed(1)} rpm (周期 ${pStr}) · ${totalRevs.toFixed(2)} rev · t=${s.simTime.toFixed(2)}s`,
  };
}

export function createProjectExportSection(cb: ProjectExportCallbacks): {
section: HTMLElement;
projectFileInputEl: HTMLInputElement;
} {
  const section = document.createElement('section');
  section.className = 'panel-section';

  const label = document.createElement('div');
  label.className = 'section-label';
  label.textContent = 'プロジェクト保存・研究データ出力 · Project & Export';

  const projectFileInput = document.createElement('input');
  projectFileInput.type = 'file';
  projectFileInput.accept = '.json,.demsim.json';
  projectFileInput.className = 'sr-only-input';
  projectFileInput.setAttribute('aria-label', 'Load .demsim.json project file');
  projectFileInput.addEventListener('change', () => {
    const file = projectFileInput.files?.[0];
    projectFileInput.value = '';
    if (file) {
      cb.onLoadProjectFile(file);
    }
  });

  const row = document.createElement('div');
  row.className = 'project-toolbar';

  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'tool-btn project-btn project-btn--save';
  saveBtn.title = 'シミュレーション設定・発生点・境界・メッシュ・視点を .demsim.json として保存';
  saveBtn.innerHTML = `${iconSvg('save')}<span>設定を保存</span>`;
  saveBtn.addEventListener('click', () => cb.onSaveProject());

  const loadBtn = document.createElement('button');
  loadBtn.type = 'button';
  loadBtn.className = 'tool-btn project-btn project-btn--load';
  loadBtn.title = '保存した .demsim.json ファイルを読み込み';
  loadBtn.innerHTML = `${iconSvg('folder')}<span>保存ファイル読込</span>`;
  loadBtn.addEventListener('click', () => projectFileInput.click());

  row.append(projectFileInput, saveBtn, loadBtn);

  // C++20 / OpenMP Dedicated Export Toolbar (Consolidated Research Outputs)
  const cppExportLabel = document.createElement('div');
  cppExportLabel.className = 'section-label';
  cppExportLabel.style.marginTop = '8px';
  cppExportLabel.textContent = 'C++20 計算結果・ParaView エクスポート';

  const cppExportGrid = document.createElement('div');
  cppExportGrid.className = 'cpp-export-grid';
  const cppExports: readonly {
    kind: CppExportKind;
    label: string;
  }[] = [
    { kind: 'history', label: '時系列・4経路 CSV' },
    { kind: 'zone_types', label: '境界別・粒子Type推移 CSV' },
    { kind: 'revolutions', label: '回転別サマリー CSV' },
    { kind: 'vtk-particles', label: 'ParaView 粒子 VTP' },
    { kind: 'vtk-mesh', label: 'ParaView 形状 VTP' },
  { kind: 'pvd-bundle', label: 'ParaView 時系列 PVD (.zip)' },
  { kind: 'manifest', label: '再現性マニフェスト JSON' },
  ];
  for (const item of cppExports) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tool-btn project-btn project-btn--csv';
    btn.innerHTML = `${iconSvg('csv')}<span>${item.label}</span>`;
    btn.addEventListener('click', () => cb.onCppExport?.(item.kind));
    cppExportGrid.append(btn);
  }

  const pubSection = document.createElement('div');
  pubSection.className = 'pub-export-section';
  const pubHeader = document.createElement('div');
  pubHeader.className = 'pub-export-header';
  pubHeader.textContent = '論文・学会用図表出力 (白背景 2400×1500)';

  const pubRows = document.createElement('div');
  pubRows.className = 'pub-export-rows';
  const pubSpecs: readonly { kind: PublicationFigureKind; label: string }[] = [
    { kind: 'four-way', label: '4経路輸送推移' },
    { kind: 'chamber-mass', label: '各室質量推移' },
    { kind: 'packing', label: 'シール部充填率 φ' },
  ];
  for (const spec of pubSpecs) {
    const rowEl = document.createElement('div');
    rowEl.className = 'pub-export-row';
    const labelEl = document.createElement('span');
    labelEl.className = 'pub-export-row-label';
    labelEl.textContent = spec.label;

    const pngBtn = document.createElement('button');
    pngBtn.type = 'button';
    pngBtn.className = 'pub-export-mini-btn';
    pngBtn.textContent = 'PNG';
    pngBtn.addEventListener('click', () =>
      cb.onExportPublicationFigure?.(spec.kind, 'png')
    );

    const svgBtn = document.createElement('button');
    svgBtn.type = 'button';
    svgBtn.className = 'pub-export-mini-btn';
    svgBtn.textContent = 'SVG';
    svgBtn.addEventListener('click', () =>
      cb.onExportPublicationFigure?.(spec.kind, 'svg')
    );

    rowEl.append(labelEl, pngBtn, svgBtn);
    pubRows.append(rowEl);
  }

  const pub3dRow = document.createElement('div');
  pub3dRow.className = 'pub-export-3d-row';

  const white3dBtn = document.createElement('button');
  white3dBtn.type = 'button';
  white3dBtn.className = 'tool-btn project-btn';
  white3dBtn.textContent = '3D白背景PNG';
  white3dBtn.addEventListener('click', () =>
    cb.onCapturePublicationPng?.(false)
  );

  const alpha3dBtn = document.createElement('button');
  alpha3dBtn.type = 'button';
  alpha3dBtn.className = 'tool-btn project-btn';
  alpha3dBtn.textContent = '3D透過PNG';
  alpha3dBtn.addEventListener('click', () =>
    cb.onCapturePublicationPng?.(true)
  );

  pub3dRow.append(white3dBtn, alpha3dBtn);
  pubSection.append(pubHeader, pubRows, pub3dRow);

  const cppExportGroupEl = document.createElement('div');
  cppExportGroupEl.className = 'cpp-export-group';
  cppExportGroupEl.append(cppExportLabel, cppExportGrid, pubSection);

  section.append(label, row, cppExportGroupEl);
  return { section, projectFileInputEl: projectFileInput };
}

export function createResultsDashboard(): {
section: HTMLElement;
els: ResultsDashboardEls;
} {
  const section = document.createElement('section');
  section.className = 'panel-section';

  const label = document.createElement('div');
  label.className = 'section-label';
  label.textContent = '自己シール 4 経路輸送サマリー · 4-Way Analysis';

  const card = document.createElement('div');
  card.className = 'results-dashboard-card';

  const emptyEl = document.createElement('div');
  emptyEl.className = 'results-empty-state';
  emptyEl.innerHTML =
    '<strong>まだ C++20 解析結果がありません</strong>' +
    '<p>STEP 4 で「研究用 C++20 / OpenMP」を実行すると、右室⇄機構⇄左室の 4 経路輸送量・逆流・1回転あたり輸送量・RPM比較がここに表示されます。</p>';

  const contentEl = document.createElement('div');
  contentEl.className = 'results-content is-hidden';

  const roleWarnEl = document.createElement('div');
  roleWarnEl.className = 'field-help-text is-hidden';
  roleWarnEl.style.color = '#fbbf24';
  roleWarnEl.textContent = 'STEP 1 で計測ゾーンの役割（右室・機構・左室）を設定すると 4 経路輸送が計測されます。';

  // 4-way visual schematic flow (2-tier layout matching physical left-to-right orientation)
  const diagram = document.createElement('div');
  diagram.className = 'fourway-schematic';
  diagram.innerHTML = `
    <div class="fw-chambers">
      <div class="fw-node fw-node--left">
        <span class="fw-node-title">左室</span>
        <span class="fw-node-role">排出側</span>
        <small class="mono-num" data-fw-node="left">--</small>
      </div>
      <div class="fw-node fw-node--mech">
        <span class="fw-node-title">機構</span>
        <span class="fw-node-role">自己シール</span>
        <small class="mono-num" data-fw-node="mech">--</small>
      </div>
      <div class="fw-node fw-node--right">
        <span class="fw-node-title">右室</span>
        <span class="fw-node-role">供給側</span>
        <small class="mono-num" data-fw-node="right">--</small>
      </div>
    </div>
    <div class="fw-flow-grid">
      <div class="fw-flow-group">
        <div class="fw-flow-group-title">左室 ⇄ 機構</div>
        <div class="fw-arrow fw-arrow--fwd">
          <span class="fw-arrow-dir">← 機→左 (右→左)</span>
          <div class="fw-arrow-vals mono-num"><strong data-fw="m2l-count">0個</strong><small data-fw="m2l-mass">0.000 kg</small></div>
        </div>
        <div class="fw-arrow fw-arrow--bwd">
          <span class="fw-arrow-dir">→ 左→機 (左→右)</span>
          <div class="fw-arrow-vals mono-num"><strong data-fw="l2m-count">0個</strong><small data-fw="l2m-mass">0.000 kg</small></div>
        </div>
      </div>
      <div class="fw-flow-group">
        <div class="fw-flow-group-title">機構 ⇄ 右室</div>
        <div class="fw-arrow fw-arrow--fwd">
          <span class="fw-arrow-dir">← 右→機 (右→左)</span>
          <div class="fw-arrow-vals mono-num"><strong data-fw="r2m-count">0個</strong><small data-fw="r2m-mass">0.000 kg</small></div>
        </div>
        <div class="fw-arrow fw-arrow--bwd">
          <span class="fw-arrow-dir">→ 機→右 (左→右)</span>
          <div class="fw-arrow-vals mono-num"><strong data-fw="m2r-count">0個</strong><small data-fw="m2r-mass">0.000 kg</small></div>
        </div>
      </div>
    </div>
    <div class="fw-flow-group fw-direct-flow is-hidden">
      <div class="fw-flow-group-title">左室 ⇄ 右室 (直通 · 機構ロール未設定)</div>
      <div class="fw-direct-row">
        <div class="fw-arrow fw-arrow--fwd">
          <span class="fw-arrow-dir">← 右室→左室</span>
          <div class="fw-arrow-vals mono-num"><strong data-fw="direct-fwd-count">0個</strong><small data-fw="direct-fwd-mass">0.000 kg</small></div>
        </div>
        <div class="fw-arrow fw-arrow--bwd">
          <span class="fw-arrow-dir">→ 左室→右室</span>
          <div class="fw-arrow-vals mono-num"><strong data-fw="direct-bwd-count">0個</strong><small data-fw="direct-bwd-mass">0.000 kg</small></div>
        </div>
      </div>
    </div>
  `;

  const kpiGrid = document.createElement('div');
  kpiGrid.className = 'results-kpi-grid mono-num';
  kpiGrid.innerHTML = `
    <div class="rkpi-card rkpi-card--net"><span>正味輸送量 (右→左)</span><strong data-kpi="net">--</strong></div>
    <div class="rkpi-card"><span>1回転あたり輸送量</span><strong data-kpi="perRev">--</strong></div>
    <div class="rkpi-card" data-kpi-card="carryBack" title="右室から機構へ入った後、右室へ戻った粒子 (右→機→右)"><span title="右室から機構へ入った後、右室へ戻った粒子 (右→機→右)">持ち帰り (Carry-back)</span><strong data-kpi="carryBack">--</strong></div>
    <div class="rkpi-card"><span>往復重複粒子</span><strong data-kpi="roundTrip">--</strong></div>
    <div class="rkpi-card rkpi-card--full" data-kpi-card="void"><span>局所最小φ / 空隙チャネル率</span><div class="rkpi-void-row"><strong data-kpi="void">--</strong><em data-kpi="voidBadge" class="seal-badge seal-badge--open">--</em></div></div>
  `;

  const revMeta = document.createElement('div');
  revMeta.className = 'field-help-text mono-num';
  revMeta.textContent = '回転数: -- rpm · 周期: -- s';

  contentEl.append(roleWarnEl, diagram, kpiGrid, revMeta);
  card.append(emptyEl, contentEl);
  section.append(label, card);

  const els: ResultsDashboardEls = {
    emptyEl,
    contentEl,
    roleWarnEl,
    rightNodeMeta: diagram.querySelector('[data-fw-node="right"]') as HTMLElement,
    mechNodeMeta: diagram.querySelector('[data-fw-node="mech"]') as HTMLElement,
    leftNodeMeta: diagram.querySelector('[data-fw-node="left"]') as HTMLElement,
    flowGridEl: diagram.querySelector('.fw-flow-grid') as HTMLElement,
    directFlowEl: diagram.querySelector('.fw-direct-flow') as HTMLElement,
    directFwdCount: diagram.querySelector('[data-fw="direct-fwd-count"]') as HTMLElement,
    directFwdMass: diagram.querySelector('[data-fw="direct-fwd-mass"]') as HTMLElement,
    directBwdCount: diagram.querySelector('[data-fw="direct-bwd-count"]') as HTMLElement,
    directBwdMass: diagram.querySelector('[data-fw="direct-bwd-mass"]') as HTMLElement,
    r2mCount: diagram.querySelector('[data-fw="r2m-count"]') as HTMLElement,
    r2mMass: diagram.querySelector('[data-fw="r2m-mass"]') as HTMLElement,
    m2lCount: diagram.querySelector('[data-fw="m2l-count"]') as HTMLElement,
    m2lMass: diagram.querySelector('[data-fw="m2l-mass"]') as HTMLElement,
    l2mCount: diagram.querySelector('[data-fw="l2m-count"]') as HTMLElement,
    l2mMass: diagram.querySelector('[data-fw="l2m-mass"]') as HTMLElement,
    m2rCount: diagram.querySelector('[data-fw="m2r-count"]') as HTMLElement,
    m2rMass: diagram.querySelector('[data-fw="m2r-mass"]') as HTMLElement,
    netVal: kpiGrid.querySelector('[data-kpi="net"]') as HTMLElement,
    perRevVal: kpiGrid.querySelector('[data-kpi="perRev"]') as HTMLElement,
    carryBackCard: kpiGrid.querySelector('[data-kpi-card="carryBack"]') as HTMLElement,
    carryBackVal: kpiGrid.querySelector('[data-kpi="carryBack"]') as HTMLElement,
    roundTripVal: kpiGrid.querySelector('[data-kpi="roundTrip"]') as HTMLElement,
    voidCard: kpiGrid.querySelector('[data-kpi-card="void"]') as HTMLElement,
    voidVal: kpiGrid.querySelector('[data-kpi="void"]') as HTMLElement,
    voidBadge: kpiGrid.querySelector('[data-kpi="voidBadge"]') as HTMLElement,
    revMeta,
  };

  return { section, els };
}

export function updateResultsDashboard(
  els: ResultsDashboardEls | undefined,
  msg: CppStatusMessage | null,
  configuredZones?: readonly RegionZone3D[]
): void {
  if (!els) return;
  if (!msg || !msg.stats) {
    els.emptyEl.classList.remove('is-hidden');
    els.contentEl.classList.add('is-hidden');
    return;
  }
  els.emptyEl.classList.add('is-hidden');
  els.contentEl.classList.remove('is-hidden');

  const vm = computeResultsDashboardViewModel(msg, configuredZones);

  els.leftNodeMeta.textContent = vm.leftNodeText;
  els.mechNodeMeta.textContent = vm.mechNodeText;
  els.rightNodeMeta.textContent = vm.rightNodeText;

  if (vm.roleWarningText) {
    els.roleWarnEl.textContent = vm.roleWarningText;
    els.roleWarnEl.classList.remove('is-hidden');
  } else {
    els.roleWarnEl.classList.add('is-hidden');
  }

  els.flowGridEl.classList.toggle('is-hidden', vm.isTwoChamberMode);
  els.directFlowEl.classList.toggle('is-hidden', !vm.isTwoChamberMode);
  els.directFwdCount.textContent = vm.m2lCountText;
  els.directFwdMass.textContent = vm.m2lMassText;
  els.directBwdCount.textContent = vm.l2mCountText;
  els.directBwdMass.textContent = vm.l2mMassText;

  els.r2mCount.textContent = vm.r2mCountText;
  els.r2mMass.textContent = vm.r2mMassText;
  els.m2lCount.textContent = vm.m2lCountText;
  els.m2lMass.textContent = vm.m2lMassText;
  els.l2mCount.textContent = vm.l2mCountText;
  els.l2mMass.textContent = vm.l2mMassText;
  els.m2rCount.textContent = vm.m2rCountText;
  els.m2rMass.textContent = vm.m2rMassText;

  els.netVal.textContent = vm.netText;
  els.perRevVal.textContent = vm.perRevText;
  els.carryBackVal.textContent = vm.carryBackText;
  els.carryBackCard.className = vm.hasCarryBack ? 'rkpi-card rkpi-card--warn' : 'rkpi-card';
  els.roundTripVal.textContent = vm.roundTripText;

  els.voidVal.textContent = vm.voidText;
  els.voidBadge.textContent = vm.voidBadgeText;
  if (vm.sealStatus === 'sealed') {
    els.voidBadge.className = 'seal-badge seal-badge--sealed';
    els.voidCard.className = 'rkpi-card rkpi-card--net rkpi-card--full';
  } else if (vm.sealStatus === 'leak') {
    els.voidBadge.className = 'seal-badge seal-badge--warn';
    els.voidCard.className = 'rkpi-card rkpi-card--danger rkpi-card--full';
  } else {
    els.voidBadge.className = 'seal-badge seal-badge--open';
    els.voidCard.className = 'rkpi-card rkpi-card--full';
  }

  els.revMeta.textContent = vm.revMetaText;
}
