# dem_cpp — High-Precision Research DEM Engine (C++20 / OpenMP / Eigen / pybind11)

C++20 / IEEE-754 `double` 精度の 3D DEM 計算コアおよび Python (`pybind11`) バインディングです。既存の Web アプリを保持したまま、`project.json`（`.stl` / `.3mf` 含む）および直接 STL 読み込みで高精度・並列バッチ解析を実行できます。

## 特徴
- **数値型・時間積分**: 全粒子状態・接触計算を `double`（64-bit）化し、Rayleigh 臨界時間刻み基準または任意固定 $\Delta t_{\text{sub}}$（`fixed_dt_sub`）での $\Delta t$ 収束性検証に対応。
- **接触モデル**: `HertzMindlin`（ヤング率 $E$・ポアソン比 $\nu$・反発係数 $e$ ベース）と `Linear` を切替可能。転がり摩擦は **Ai et al. (2011) Type C 弾塑性ばね・ダッシュポット**を実装。
- **履歴保持と並列化**: 永続粒子 ID (`int64_t`) キーの接触履歴テーブルにより領域外削除時も接線・転がり履歴を維持。OpenMP スレッドローカル加算＋決定的順序リダクション対応。
- **CAD & 4経路研究計測**:
  - バイナリ / ASCII `.stl` 直接読込 + 回転／静止デュアル BVH
  - 右室 (`RightChamber`)・機構 (`Mechanism`)・左室 (`LeftChamber`) 間の **4 経路遷移**（右→機、機→左、左→機、機→右）、**往復粒子／持ち帰り（carry-back）識別**、**1 回転（$2\pi$）ごとの輸送量集計**
  - VTK XML PolyData (`.vtp`) 出力（ParaView 可視化）および CSV 出力

## ビルドとテスト（Linux / macOS）

```bash
# カスタムの venv / conda 環境を使う場合は -DPython3_EXECUTABLE=$(which python3) を指定
cmake -S dem_cpp -B dem_cpp/build -DCMAKE_BUILD_TYPE=Release
cmake --build dem_cpp/build -j8

# GoogleTest 物理検証スイート
./dem_cpp/build/dem_tests

# pytest (pybind11 / NumPy / project.json / VTK 連携)
python3 -m pytest dem_cpp/tests/test_python_bindings.py -v
```

## Python からの利用例

```python
import sys
sys.path.insert(0, "dem_cpp/build")
sys.path.insert(0, "dem_cpp/python")

import dem_sim
from project_loader import load_project_json
from run_study import run_with_history, export_rows_csv, export_revolutions_csv

preset, params = load_project_json("my_project.json", density_override_kg_m3=1150.0)
params.fixed_dt_sub = 2.0e-5
solver = dem_sim.DEMSolver(preset, params)

rows = run_with_history(solver, params, total_time_s=5.0, sample_dt_s=0.05, vtk_dir="out_vtk")
export_rows_csv(rows, "history.csv")
export_revolutions_csv(solver.get_revolution_records(), "revolutions.csv")
```

## 実寸 (mm) STL ファイルでの実験条件実行・回転数スイープ

```bash
python3 dem_cpp/examples/run_stl_study.py \
  --rotating-stl rotor.stl \
  --stationary-stl housing.stl \
  --stl-unit mm \
  --radius-mm 3.5 \
  --density 1150 \
  --sweep-rpm 5 10 15 20 \
  --time 5.0
```
詳細は [run_stl_study.py](examples/run_stl_study.py) 先頭の `StudyConfig` を参照してください。
