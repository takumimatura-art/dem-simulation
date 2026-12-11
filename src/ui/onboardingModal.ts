const STORAGE_KEY_DISMISSED = 'dem_lab_onboarding_dismissed_v2';

export interface OnboardingModalCallbacks {
  onSelectStep: (step: 'model' | 'particles' | 'conditions' | 'run' | 'results') => void;
}

/**
 * Clean first-run Quick Start guide modal explaining the 5-step DEM research workflow.
 */
export class OnboardingModal {
  private readonly backdropEl: HTMLDivElement;

  constructor(container: HTMLElement, callbacks: OnboardingModalCallbacks) {
    this.backdropEl = document.createElement('div');
    this.backdropEl.className = 'onboarding-backdrop is-hidden';
    this.backdropEl.setAttribute('role', 'dialog');
    this.backdropEl.setAttribute('aria-modal', 'true');
    this.backdropEl.setAttribute('aria-label', 'DEM 解析クイックスタートガイド');

    const dialog = document.createElement('div');
    dialog.className = 'onboarding-dialog glass-panel';

    const header = document.createElement('div');
    header.className = 'onboarding-header';
    header.innerHTML = `
      <div>
        <div class="onboarding-eyebrow">SELF-SEALING PARTICLE TRANSFER · DEM LAB</div>
        <h2 class="onboarding-title">5ステップで始める自己シール型粒子移動機構 DEM 解析</h2>
      </div>
    `;
    const closeX = document.createElement('button');
    closeX.type = 'button';
    closeX.className = 'panel-collapse-btn';
    closeX.textContent = '×';
    closeX.setAttribute('aria-label', '閉じる');
    closeX.addEventListener('click', () => this.close(false));
    header.append(closeX);

    const grid = document.createElement('div');
    grid.className = 'onboarding-steps-grid';
    const steps: readonly {
      id: 'model' | 'particles' | 'conditions' | 'run' | 'results';
      num: string;
      title: string;
      desc: string;
    }[] = [
      {
        id: 'model',
        num: 'STEP 1',
        title: 'モデル準備',
        desc: 'STL / 3MF の CAD ファイルをドロップ、または標準装置を選択し、回転部品・静止部品と右室/機構/左室の計測領域を確認します。',
      },
      {
        id: 'particles',
        num: 'STEP 2',
        title: '粒子設定',
        desc: '粒径 (mm)・実粒子密度 ρ (kg/m³)・供給口と個数を設定します。木質ペレット (1150 kg/m³) などのプリセットも利用できます。',
      },
      {
        id: 'conditions',
        num: 'STEP 3',
        title: '解析条件',
        desc: '回転数 (rpm)・重力 9.81 m/s²・解析時間・Hertz-Mindlin 接触モデルを設定します。詳細設定は折りたたまれています。',
      },
      {
        id: 'run',
        num: 'STEP 4',
        title: '解析実行',
        desc: '上部の「C++ 解析開始」または STEP 4 から C++20/OpenMP 計算を開始します。進捗と 3D 挙動をリアルタイムで確認できます。',
      },
      {
        id: 'results',
        num: 'STEP 5',
        title: '結果確認・出力',
        desc: '右室⇄機構⇄左室の 4 経路輸送量・正味輸送・逆流 (Carry-back)・RPM 比較を確認し、CSV や ParaView VTP で出力します。',
      },
    ];

    for (const s of steps) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'onboarding-step-card';
      card.innerHTML = `
        <span class="onboarding-step-num mono-num">${s.num}</span>
        <strong class="onboarding-step-title">${s.title}</strong>
        <p class="onboarding-step-desc">${s.desc}</p>
      `;
      card.addEventListener('click', () => {
        callbacks.onSelectStep(s.id);
        this.close(true);
      });
      grid.append(card);
    }

    const tips = document.createElement('div');
    tips.className = 'onboarding-tips';
    tips.innerHTML =
      '<span><strong>ショートカット:</strong> <kbd>1–3</kbd> 3Dツール切替 · <kbd>⌘/Ctrl+Z</kbd> 元に戻す</span>' +
      '<span><strong>C++20 計算:</strong> ターミナルで <code>npm run cpp:server</code> 起動後に上部のエンジンを <strong>C++20</strong> へ切替</span>';

    const footer = document.createElement('div');
    footer.className = 'onboarding-footer';

    const dontShowLabel = document.createElement('label');
    dontShowLabel.className = 'onboarding-checkbox';
    const dontShowInput = document.createElement('input');
    dontShowInput.type = 'checkbox';
    dontShowInput.checked = true;
    dontShowLabel.append(dontShowInput, document.createTextNode('次回から自動で表示しない'));

    const startBtn = document.createElement('button');
    startBtn.type = 'button';
    startBtn.className = 'top-primary-cta';
    startBtn.textContent = 'STEP 1（モデル準備）から始める';
    startBtn.addEventListener('click', () => {
      callbacks.onSelectStep('model');
      this.close(dontShowInput.checked);
    });

    footer.append(dontShowLabel, startBtn);
    dialog.append(header, grid, tips, footer);
    this.backdropEl.append(dialog);
    this.backdropEl.addEventListener('click', (e) => {
      if (e.target === this.backdropEl) {
        this.close(dontShowInput.checked);
      }
    });

    container.append(this.backdropEl);
  }

  public shouldAutoOpen(): boolean {
    try {
      return window.localStorage.getItem(STORAGE_KEY_DISMISSED) !== '1';
    } catch {
      return false;
    }
  }

  public open(): void {
    this.backdropEl.classList.remove('is-hidden');
  }

  public close(persistDismiss: boolean): void {
    this.backdropEl.classList.add('is-hidden');
    if (persistDismiss) {
      try {
        window.localStorage.setItem(STORAGE_KEY_DISMISSED, '1');
      } catch {
        // Ignore storage restrictions
      }
    }
  }

  public dispose(): void {
    this.backdropEl.remove();
  }
}
