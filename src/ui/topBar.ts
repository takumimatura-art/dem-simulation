import type { CppRunState } from '../types/sim';

export type WorkflowStepId = 'model' | 'particles' | 'conditions' | 'run' | 'results';

export interface WorkflowStepDef {
  readonly id: WorkflowStepId;
  readonly num: number;
  readonly shortLabel: string;
  readonly title: string;
  readonly hint: string;
}

export const WORKFLOW_STEPS: readonly WorkflowStepDef[] = [
  {
    id: 'model',
    num: 1,
    shortLabel: 'モデル',
    title: 'STEP 1 · モデル準備',
    hint: 'CAD (.stl / .3mf) または標準装置を選択し、回転部品・静止部品と計測領域を設定します。',
  },
  {
    id: 'particles',
    num: 2,
    shortLabel: '粒子',
    title: 'STEP 2 · 粒子設定',
    hint: '粒子径・密度・種類・発生位置を設定します。研究でよく使う項目を上部にまとめています。',
  },
  {
    id: 'conditions',
    num: 3,
    shortLabel: '解析条件',
    title: 'STEP 3 · 解析条件',
    hint: '回転速度・重力・解析時間・接触モデルを設定します。専門的な数値設定は「詳細設定」内にあります。',
  },
  {
    id: 'run',
    num: 4,
    shortLabel: '実行',
    title: 'STEP 4 · 解析実行',
    hint: 'C++20/OpenMP またはブラウザプレビューで計算を実行し、進捗と 3D 挙動を確認します。',
  },
  {
    id: 'results',
    num: 5,
    shortLabel: '結果',
    title: 'STEP 5 · 結果確認・出力',
    hint: '自己シール 4 経路の輸送量・逆流・回転数比較を確認し、CSV / ParaView VTP / 図表を保存します。',
  },
];

export type UiTheme = 'dark' | 'light';

export interface TopCommandBarCallbacks {
  onSelectStep: (step: WorkflowStepId) => void;
  onProjectNameChange: (name: string) => void;
  onSaveProject: () => void;
  onLoadProjectClick: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onCheckCppHealth?: () => void;
  onPrimaryAction: () => void;
  onToggleTheme: () => void;
  onOpenGuide: () => void;
}

/**
 * Top 52px scientific workstation command bar:
 * Project Name + Save/Load + Undo/Redo | 5-Step Guided Stepper | Engine Pill + Primary Run/Stop CTA + Theme + Guide.
 */
export class TopCommandBar {
  private readonly rootEl: HTMLElement;
  private readonly projectNameInputEl: HTMLInputElement;
  private readonly undoBtnEl: HTMLButtonElement;
  private readonly redoBtnEl: HTMLButtonElement;
  private readonly stepButtons = new Map<WorkflowStepId, HTMLButtonElement>();
  private readonly engineBtnEl: HTMLButtonElement;
  private readonly engineDotEl: HTMLSpanElement;
  private readonly engineLabelEl: HTMLSpanElement;
  private readonly primaryBtnEl: HTMLButtonElement;
  private readonly themeBtnEl: HTMLButtonElement;

  private activeStep: WorkflowStepId = 'model';
  private cppReachable = false;
  private cppThreads = 0;
  private cppRunState: CppRunState = 'idle';

  constructor(container: HTMLElement, callbacks: TopCommandBarCallbacks) {
    this.rootEl = document.createElement('header');
    this.rootEl.className = 'top-command-bar';
    this.rootEl.setAttribute('aria-label', 'Workspace Command Bar');

    // Left group: Brand + editable project title + Save/Load + Undo/Redo
    const leftGroup = document.createElement('div');
    leftGroup.className = 'top-bar-group top-bar-group--left';

    const brandEl = document.createElement('div');
    brandEl.className = 'top-bar-brand';
    brandEl.innerHTML =
      '<span class="brand-glyph" aria-hidden="true"></span><span class="brand-name">DEM Lab</span>';

    const projectNameInput = document.createElement('input');
    projectNameInput.type = 'text';
    projectNameInput.className = 'top-project-input';
    projectNameInput.value = '自己シール輸送解析';
    projectNameInput.title = 'プロジェクト名を編集';
    projectNameInput.setAttribute('aria-label', 'Project name');
    projectNameInput.addEventListener('change', () => {
      const trimmed = projectNameInput.value.trim() || '無題プロジェクト';
      projectNameInput.value = trimmed;
      callbacks.onProjectNameChange(trimmed);
    });
    this.projectNameInputEl = projectNameInput;

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'top-icon-btn';
    saveBtn.title = 'プロジェクトを保存 (.demsim.json)';
    saveBtn.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 2.5h8.2l2.3 2.3v8.7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z"/><path d="M5 2.5v3.2h5.2V2.5"/><rect x="4.6" y="9" width="6.8" height="4.5" rx="0.5"/></svg><span>保存</span>';
    saveBtn.addEventListener('click', () => callbacks.onSaveProject());

    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.className = 'top-icon-btn';
    loadBtn.title = '保存済みプロジェクトを開く (.demsim.json)';
    loadBtn.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 4.2a1 1 0 0 1 1-1h3.2l1.3 1.5H13a1 1 0 0 1 1 1v6.6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4.2z"/></svg><span>開く</span>';
    loadBtn.addEventListener('click', () => callbacks.onLoadProjectClick());

    const divider = document.createElement('span');
    divider.className = 'top-bar-divider';

    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'top-icon-btn top-icon-btn--square';
    undoBtn.title = '元に戻す (Ctrl/Cmd + Z)';
    undoBtn.setAttribute('aria-label', 'Undo');
    undoBtn.disabled = true;
    undoBtn.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6.5H10a3.5 3.5 0 1 1 0 7H7.5"/><path d="M6.5 4L3.8 6.5 6.5 9"/></svg>';
    undoBtn.addEventListener('click', () => callbacks.onUndo());
    this.undoBtnEl = undoBtn;

    const redoBtn = document.createElement('button');
    redoBtn.type = 'button';
    redoBtn.className = 'top-icon-btn top-icon-btn--square';
    redoBtn.title = 'やり直す (Ctrl/Cmd + Shift + Z)';
    redoBtn.setAttribute('aria-label', 'Redo');
    redoBtn.disabled = true;
    redoBtn.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 6.5H6a3.5 3.5 0 1 0 0 7h2.5"/><path d="M9.5 4l2.7 2.5L9.5 9"/></svg>';
    redoBtn.addEventListener('click', () => callbacks.onRedo());
    this.redoBtnEl = redoBtn;

    leftGroup.append(brandEl, projectNameInput, saveBtn, loadBtn, divider, undoBtn, redoBtn);

    // Center group: 5-Step Workflow Stepper
    const stepperNav = document.createElement('nav');
    stepperNav.className = 'workflow-stepper';
    stepperNav.setAttribute('aria-label', '5-Step DEM Analysis Workflow');

    for (const step of WORKFLOW_STEPS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `stepper-btn ${step.id === this.activeStep ? 'is-active' : ''}`;
      btn.title = step.hint;
      btn.dataset.stepId = step.id;
      btn.innerHTML = `<span class="stepper-num mono-num">${step.num}</span><span class="stepper-label">${step.shortLabel}</span>`;
      btn.addEventListener('click', () => {
        this.setActiveStep(step.id);
        callbacks.onSelectStep(step.id);
      });
      this.stepButtons.set(step.id, btn);
      stepperNav.append(btn);
    }

    // Right group: Engine toggle pill + Primary Run/Stop button + Theme + Help Guide
    const rightGroup = document.createElement('div');
    rightGroup.className = 'top-bar-group top-bar-group--right';

    const engineBtn = document.createElement('button');
    engineBtn.type = 'button';
    engineBtn.className = 'top-engine-pill is-cpp';
    engineBtn.title = 'C++20 / OpenMP 計算サーバー接続確認 (STEP 4)';
    const dotEl = document.createElement('span');
    dotEl.className = 'engine-status-dot is-offline';
    const engineLabelEl = document.createElement('span');
    engineLabelEl.className = 'mono-num';
    engineLabelEl.textContent = 'C++20 (確認中)';
    engineBtn.append(dotEl, engineLabelEl);
    engineBtn.addEventListener('click', () => {
      callbacks.onCheckCppHealth?.();
    });
    this.engineBtnEl = engineBtn;
    this.engineDotEl = dotEl;
    this.engineLabelEl = engineLabelEl;

    const primaryBtn = document.createElement('button');
    primaryBtn.type = 'button';
    primaryBtn.className = 'top-primary-cta';
    primaryBtn.addEventListener('click', () => callbacks.onPrimaryAction());
    this.primaryBtnEl = primaryBtn;

    const themeBtn = document.createElement('button');
    themeBtn.type = 'button';
    themeBtn.className = 'top-icon-btn top-icon-btn--square';
    themeBtn.title = 'ダーク / ライトテーマ切替';
    themeBtn.setAttribute('aria-label', 'Toggle theme');
    themeBtn.addEventListener('click', () => callbacks.onToggleTheme());
    this.themeBtnEl = themeBtn;

    const guideBtn = document.createElement('button');
    guideBtn.type = 'button';
    guideBtn.className = 'top-icon-btn top-icon-btn--square';
    guideBtn.title = 'クイックスタートガイド・操作手順を表示';
    guideBtn.setAttribute('aria-label', 'Open quick start guide');
    guideBtn.innerHTML = '<span class="mono-num" style="font-weight:700;font-size:13px;">?</span>';
    guideBtn.addEventListener('click', () => callbacks.onOpenGuide());

    rightGroup.append(engineBtn, primaryBtn, themeBtn, guideBtn);

    this.rootEl.append(leftGroup, stepperNav, rightGroup);
    container.append(this.rootEl);

    this.syncEngineAndPrimaryBtn();
    this.setTheme('dark');
  }

  public setActiveStep(step: WorkflowStepId): void {
    this.activeStep = step;
    const activeNum = WORKFLOW_STEPS.find((s) => s.id === step)?.num ?? 1;
    for (const def of WORKFLOW_STEPS) {
      const btn = this.stepButtons.get(def.id);
      if (!btn) continue;
      btn.classList.toggle('is-active', def.id === step);
      btn.classList.toggle('is-completed', def.num < activeNum);
      btn.setAttribute('aria-current', def.id === step ? 'step' : 'false');
    }
  }

  public setProjectName(name: string): void {
    if (document.activeElement !== this.projectNameInputEl) {
      this.projectNameInputEl.value = name;
    }
  }

  public setUndoRedoState(canUndo: boolean, canRedo: boolean): void {
    this.undoBtnEl.disabled = !canUndo;
    this.redoBtnEl.disabled = !canRedo;
  }

  public setCppHealth(reachable: boolean, threads: number): void {
    this.cppReachable = reachable;
    this.cppThreads = threads;
    this.syncEngineAndPrimaryBtn();
  }

  public setCppRunState(state: CppRunState): void {
    this.cppRunState = state;
    this.syncEngineAndPrimaryBtn();
  }

  public setTheme(theme: UiTheme): void {
    this.themeBtnEl.innerHTML =
      theme === 'dark'
        ? '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="3.2"/><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1"/></svg>'
        : '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M12.8 9.6A5.2 5.2 0 0 1 6.4 3.2a5.5 5.5 0 1 0 6.4 6.4z"/></svg>';
    this.themeBtnEl.title =
      theme === 'dark' ? 'ライトテーマへ切替 (論文図表向け)' : 'ダークテーマへ切替';
  }

  private syncEngineAndPrimaryBtn(): void {
    this.engineBtnEl.classList.add('is-cpp');
    this.engineDotEl.className = `engine-status-dot ${
      this.cppReachable ? 'is-online' : 'is-offline'
    }`;
    this.engineLabelEl.textContent = this.cppReachable
      ? `C++20 (${this.cppThreads}T)`
      : 'C++20 (未接続)';

    const isRunning = this.cppRunState === 'running' || this.cppRunState === 'paused';
    this.primaryBtnEl.classList.toggle('is-stop', isRunning);
    this.primaryBtnEl.innerHTML = isRunning
      ? '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><rect x="3.5" y="3.5" width="9" height="9" rx="1.4"/></svg><span>安全停止</span>'
      : '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M4 2.8v10.4L13 8 4 2.8z"/></svg><span>C++ 解析開始</span>';
  }

  public dispose(): void {
    this.rootEl.remove();
  }
}
