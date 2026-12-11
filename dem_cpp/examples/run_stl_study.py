"""実寸（mm）STL ファイルを用いて自己シール型粒子移動機構を解析する研究用実行スクリプト。

【特徴】
1. 回転パーツ用 STL（ローター・ドラム等）と静止パーツ用 STL（隔壁・ホッパー・ケーシング等）を
   同一 CAD アセンブリ原点 (0, 0, 0) で重ねて実寸スケール (mm -> m) で読み込みます。
2. ヤング率 E・ポアソン比 ν・密度 ρ (kg/m³)・Hertz-Mindlin・Type C 転がり摩擦を使用し、
   Rayleigh 臨界時間刻みチェック付きで固定 Δt_sub 解析を実行します。
3. 右室→機構 / 機構→左室 / 左室→機構 / 機構→右室 の4経路輸送量・正味輸送量・往復粒子・
   1回転あたり輸送性能 CSV・時系列 CSV・ParaView 用 .vtp・サマリーグラフを自動出力します。
4. 単一条件実行だけでなく、`--sweep-rpm 5 10 15 20` のように回転数スイープ一括比較も可能です。

【使い方例】
  # 1) 回転STL + 静止STL を実寸(mm)で読み込み、10 rpm で 5 秒間計算
  python3 dem_cpp/examples/run_stl_study.py \\
    --rotating-stl path/to/rotor.stl \\
    --stationary-stl path/to/housing.stl \\
    --rpm 10 --time 5.0 --radius-mm 3.5 --density 1150

  # 2) 複数回転数 (5, 10, 15, 20 rpm) を自動スイープ比較
  python3 dem_cpp/examples/run_stl_study.py \\
    --rotating-stl path/to/rotor.stl \\
    --stationary-stl path/to/housing.stl \\
    --sweep-rpm 5 10 15 20 --time 5.0
"""

from __future__ import annotations

import argparse
import csv
import math
import os
import sys
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence, Tuple

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

plt.rcParams["font.sans-serif"] = [
    "Hiragino Sans",
    "Hiragino Kaku Gothic ProN",
    "AppleGothic",
    "Arial Unicode MS",
    "DejaVu Sans",
]
plt.rcParams["axes.unicode_minus"] = False

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
CPP_DIR = os.path.join(REPO_ROOT, "dem_cpp")
sys.path.insert(0, os.path.join(CPP_DIR, "build"))
sys.path.insert(0, os.path.join(CPP_DIR, "python"))

import dem_sim  # noqa: E402
from run_study import export_revolutions_csv, export_rows_csv  # noqa: E402


# ==============================================================================
# ▼ 研究条件デフォルト設定（ここを直接書き換えて実行することも可能です）
# ==============================================================================
@dataclass
class StudyConfig:
    # --- CAD (.stl) 設定 ---
    rotating_stls: List[str] = field(default_factory=list)
    stationary_stls: List[str] = field(default_factory=list)
    stl_unit: str = "mm"            # "mm" (x0.001), "cm" (x0.01), "m" (x1.0)
    z_up_to_y_up: bool = True       # CAD が Z-up の場合 True (Y-up へ変換)
    add_catch_floor: bool = False   # 下部に受け床クアッドを追加する場合 True
    motion_axis: str = "rotate-z"   # "rotate-z", "rotate-x", "rotate-y", "none"

    # --- 粒子物性・粒度（木質バイオマス / コールドモデル SI 単位）---
    particle_radius_mm: float = 4.0     # 基本半径 r0 [mm]（直径は 2*r0）
    density_kg_m3: float = 1150.0       # 粒子密度 [kg/m^3]
    youngs_modulus_pa: float = 1.0e7    # 有効ヤング率 E [Pa]
    poisson_ratio: float = 0.25         # ポアソン比 [-]
    psd_mode: str = "fixed"             # "fixed", "uniform", "normal"
    psd_spread: float = 0.15            # Uniform 時の変動幅 (±15%)
    psd_sigma: float = 0.10             # Normal 時の標準偏差比
    tracer_ratio_pct: float = 25.0      # Type B トレーサー混合率 [%]（同一物性・色別管理）

    # --- 接触相互作用パラメータ ---
    restitution: float = 0.25           # 反発係数 e [-]
    sliding_friction_pp: float = 0.55   # 粒子-粒子 すべり摩擦係数 μs
    sliding_friction_pw: float = 0.40   # 粒子-壁面 すべり摩擦係数 μs
    rolling_friction_pp: float = 0.12   # 粒子-粒子 転がり摩擦係数 μr
    rolling_friction_pw: float = 0.06   # 粒子-壁面 転がり摩擦係数 μr
    cohesion: float = 0.0               # 付着力係数 [N/m]
    wall_youngs_modulus_pa: float = 2.5e9  # 壁面ヤング率（アクリル ~2.5 GPa）
    wall_poisson_ratio: float = 0.35

    # --- 計算・時間刻み条件 ---
    gravity: float = 9.80665            # 重力加速度 [m/s^2]
    total_time_s: float = 5.0           # 解析時間 [s]
    sample_dt_s: float = 0.05           # CSV・グラフ記録間隔 [s]
    fixed_dt_sub_s: float = 0.0         # >0 なら固定 Δt_sub [s]。0 なら Rayleigh 臨界時間×0.15 を自動設定
    rayleigh_fraction: float = 0.15     # 自動 Δt 時の Rayleigh 時間係数
    seed: int = 20261207
    num_threads: int = 0                # 0 = OpenMP 自動スレッド数

    # --- 回転条件 ---
    rpm: float = 15.0                   # 単発実行時の回転数 [rpm]
    omega_rad_s: Optional[float] = None # 指定時は rpm より優先 [rad/s]
    sweep_rpms: List[float] = field(default_factory=list) # 空でなければ複数 rpm を一括比較

    # --- 供給・初期充填・ゾーン配置（None 時は STL 寸法から自動決定）---
    # 軸方向（"z" または "x"）に沿って 右室(+) ↔ 機構(0) ↔ 左室(-) を自動または明示配置
    feed_rate_per_s: float = 300.0      # 供給レート [particles/s]
    feed_quantity: int = 1500           # 供給上限個数（0 = 連続供給）
    initial_fill_count: int = 0         # 右室側への初期バッチ充填個数
    target_mass_kg: float = 0.0         # >0 なら目標質量 [kg] まで初期バッチ充填
    settle_before_rotate: bool = False  # True: 回転前に静置沈降フェーズを実行
    max_settling_time_s: float = 1.5
    settling_vel_thresh_m_s: float = 0.015
    ramp_up_time_s: float = 0.05
    spawner_pos_mm: Optional[Tuple[float, float, float]] = None
    spawner_radius_mm: Optional[float] = None

    # 各ゾーン中心と半幅 [mm]: (x, y, z, radius_mm, half_len_mm) を指定可能
    right_zone_mm: Optional[Tuple[float, float, float, float, float]] = None
    mech_zone_mm: Optional[Tuple[float, float, float, float, float]] = None
    left_zone_mm: Optional[Tuple[float, float, float, float, float]] = None
    self_seal_threshold: float = 0.35

    # --- 出力設定 ---
    out_dir: str = os.path.join(CPP_DIR, "output_stl_study")
    export_vtk: bool = True
    vtk_every_n_samples: int = 2        # 2 -> 0.1 s ごとに .vtp 書き出し


def _unit_scale(unit: str) -> float:
    return {"mm": 0.001, "cm": 0.01, "m": 1.0}[unit]


def _make_zone(
    zid: str,
    label: str,
    role: dem_sim.ZoneRole,
    axis: dem_sim.ZoneCylinderAxis,
    cx_m: float,
    cy_m: float,
    cz_m: float,
    rad_m: float,
    half_len_m: float,
    seal_thr: float,
) -> dem_sim.RegionZone3D:
    z = dem_sim.RegionZone3D()
    z.id = zid
    z.label = label
    z.role = role
    z.shape = dem_sim.ZoneShape.Cylinder
    z.axis = axis
    z.x = cx_m
    z.y = cy_m
    z.z = cz_m
    z.radius = max(1e-4, rad_m)
    z.half_length = max(1e-4, half_len_m)
    z.half_x = z.radius
    z.half_y = z.radius
    z.half_z = z.half_length
    z.self_seal_threshold = seal_thr
    z.enabled = True
    return z


def build_preset_and_params(
    cfg: StudyConfig,
    omega_rad_s: float,
) -> Tuple[dem_sim.PresetDefinition, dem_sim.SimParams, dem_sim.DomainBounds3D]:
    scale = _unit_scale(cfg.stl_unit)
    parts: List[dem_sim.MeshPart3D] = []

    for idx, path in enumerate(cfg.rotating_stls):
        part = dem_sim.load_stl(
            path,
            name=f"rotating_{idx + 1}",
            is_stationary=False,
            scale=scale,
            z_up_to_y_up=cfg.z_up_to_y_up,
        )
        parts.append(part)

    for idx, path in enumerate(cfg.stationary_stls):
        part = dem_sim.load_stl(
            path,
            name=f"stationary_{idx + 1}",
            is_stationary=True,
            scale=scale,
            z_up_to_y_up=cfg.z_up_to_y_up,
        )
        parts.append(part)

    if not parts:
        raise ValueError("At least one --rotating-stl or --stationary-stl file must be specified.")

    mesh_bounds = dem_sim.compute_mesh_bounds(parts)
    motion_mode = {
        "rotate-z": dem_sim.MeshMotionMode.RotateZ,
        "rotate-x": dem_sim.MeshMotionMode.RotateX,
        "rotate-y": dem_sim.MeshMotionMode.RotateY,
        "none": dem_sim.MeshMotionMode.Stationary,
    }[cfg.motion_axis]

    preset = dem_sim.make_custom_mesh_preset(
        "real_stl_study",
        parts,
        mesh_bounds,
        cfg.add_catch_floor,
        motion_mode,
    )

    # Determine axial direction & dimensions in meters
    cx = 0.5 * (mesh_bounds.min_x + mesh_bounds.max_x)
    cy = 0.5 * (mesh_bounds.min_y + mesh_bounds.max_y)
    cz = 0.5 * (mesh_bounds.min_z + mesh_bounds.max_z)
    sx = max(1e-3, mesh_bounds.max_x - mesh_bounds.min_x)
    sy = max(1e-3, mesh_bounds.max_y - mesh_bounds.min_y)
    sz = max(1e-3, mesh_bounds.max_z - mesh_bounds.min_z)

    axial_is_x = motion_mode == dem_sim.MeshMotionMode.RotateX
    cyl_axis = dem_sim.ZoneCylinderAxis.X if axial_is_x else dem_sim.ZoneCylinderAxis.Z
    radial_span = max(sy, sz) if axial_is_x else max(sx, sy)
    axial_span = sx if axial_is_x else sz

    default_rad = 0.46 * radial_span
    default_mech_hl = 0.10 * axial_span
    default_ch_hl = 0.22 * axial_span
    default_ch_offset = default_mech_hl + default_ch_hl

    def resolve_zone(
        override_mm: Optional[Tuple[float, float, float, float, float]],
        zid: str,
        label: str,
        role: dem_sim.ZoneRole,
        def_offset_axial: float,
        def_hl: float,
        seal_thr: float,
    ) -> dem_sim.RegionZone3D:
        if override_mm is not None:
            return _make_zone(
                zid,
                label,
                role,
                cyl_axis,
                override_mm[0] * 0.001,
                override_mm[1] * 0.001,
                override_mm[2] * 0.001,
                override_mm[3] * 0.001,
                override_mm[4] * 0.001,
                seal_thr,
            )
        zx = (cx + def_offset_axial) if axial_is_x else cx
        zz = cz if axial_is_x else (cz + def_offset_axial)
        return _make_zone(zid, label, role, cyl_axis, zx, cy, zz, default_rad, def_hl, seal_thr)

    preset.zones = [
        resolve_zone(
            cfg.right_zone_mm,
            "zone-right",
            "Right Chamber (+)",
            dem_sim.ZoneRole.RightChamber,
            +default_ch_offset,
            default_ch_hl,
            cfg.self_seal_threshold * 0.85,
        ),
        resolve_zone(
            cfg.mech_zone_mm,
            "zone-mech",
            "Mechanism (Center)",
            dem_sim.ZoneRole.Mechanism,
            0.0,
            default_mech_hl,
            cfg.self_seal_threshold,
        ),
        resolve_zone(
            cfg.left_zone_mm,
            "zone-left",
            "Left Chamber (-)",
            dem_sim.ZoneRole.LeftChamber,
            -default_ch_offset,
            default_ch_hl,
            cfg.self_seal_threshold * 0.85,
        ),
    ]

    # Spawner placement in Right Chamber (upper side so particles fall cleanly into chamber)
    sp = dem_sim.SpawnPoint3D()
    sp.id = "sp-right-feed"
    sp.label = "Right Chamber Feed"
    if cfg.spawner_pos_mm is not None:
        sp.x, sp.y, sp.z = (v * 0.001 for v in cfg.spawner_pos_mm)
    else:
        sp.x = (cx + default_ch_offset) if axial_is_x else cx
        sp.y = cy + 0.18 * sy
        sp.z = cz if axial_is_x else (cz + default_ch_offset)
    sp.radius = (
        cfg.spawner_radius_mm * 0.001
        if cfg.spawner_radius_mm is not None
        else max(0.005, 0.25 * default_rad)
    )
    sp.quantity = cfg.feed_quantity
    sp.rate = cfg.feed_rate_per_s
    sp.use_global_rate = False
    sp.enabled = cfg.feed_rate_per_s > 0
    sp.spawn_order = dem_sim.SpawnOrder.Layered if cfg.tracer_ratio_pct > 0 else dem_sim.SpawnOrder.Random
    sp.initial_velocity = dem_sim.Vec3(0.0, -0.25, 0.0)
    sp.spread_angle_deg = 12.0
    preset.spawn_points = [sp]

    # Optional initial batch fill inside Right Chamber
    if cfg.initial_fill_count > 0 or cfg.target_mass_kg > 0.0:
        fill = dem_sim.InitialFillConfig()
        fill.enabled = True
        fill.is_cylinder = not axial_is_x
        fill.target_zone = dem_sim.InitialFillTargetZone.RightChamber
        fill.count = cfg.initial_fill_count
        fill.target_mass_kg = cfg.target_mass_kg
        fill.avoid_mesh_collision = True
        if fill.is_cylinder:
            fill.center = dem_sim.Vec3(cx, cy - 0.1 * sy, cz + default_ch_offset)
            fill.radius = 0.75 * default_rad
            fill.half_length = 0.70 * default_ch_hl
        else:
            b = dem_sim.DomainBounds3D()
            b.min_x = cx + default_ch_offset - 0.7 * default_ch_hl
            b.max_x = cx + default_ch_offset + 0.7 * default_ch_hl
            b.min_y = mesh_bounds.min_y + 0.08 * sy
            b.max_y = cy
            b.min_z = cz - 0.65 * default_rad
            b.max_z = cz + 0.65 * default_rad
            fill.box = b
        preset.initial_fill = fill

    # Solver parameters
    params = dem_sim.SimParams()
    params.preset_id = dem_sim.PresetId.CustomMesh
    params.gravity = cfg.gravity
    params.contact_model = dem_sim.ContactModel.HertzMindlin
    params.rolling_model = dem_sim.RollingModel.TypeCElasticPlastic
    params.mesh_motion_mode = motion_mode
    params.mesh_motion_speed = omega_rad_s
    params.seed = cfg.seed
    params.enable_openmp = True
    params.num_threads = cfg.num_threads
    params.rayleigh_fraction = cfg.rayleigh_fraction
    params.settling.enabled = cfg.settle_before_rotate
    params.settling.max_settling_time_s = cfg.max_settling_time_s
    params.settling.velocity_threshold_m_s = cfg.settling_vel_thresh_m_s
    params.settling.ramp_up_time_s = cfg.ramp_up_time_s

    r_m = cfg.particle_radius_mm * 0.001
    psd_enum = {
        "fixed": dem_sim.ParticleDistType.Fixed,
        "uniform": dem_sim.ParticleDistType.Uniform,
        "normal": dem_sim.ParticleDistType.Normal,
    }[cfg.psd_mode]

    types = list(dem_sim.make_default_particle_types())
    has_tracer = cfg.tracer_ratio_pct > 0.0
    for idx in (0, 1):
        tc = types[idx]
        tc.enabled = (idx == 0) or has_tracer
        tc.ratio = (100.0 - cfg.tracer_ratio_pct) if idx == 0 else cfg.tracer_ratio_pct
        tc.base_radius = r_m
        tc.density = cfg.density_kg_m3
        tc.youngs_modulus = cfg.youngs_modulus_pa
        tc.poisson_ratio = cfg.poisson_ratio
        tc.psd_mode = psd_enum
        tc.psd_spread = cfg.psd_spread
        tc.psd_sigma = cfg.psd_sigma
        types[idx] = tc
    types[2].enabled = False
    params.particle_types = types

    im = dem_sim.make_default_interaction_matrix()
    im.wall_youngs_modulus = cfg.wall_youngs_modulus_pa
    im.wall_poisson_ratio = cfg.wall_poisson_ratio

    pp = dem_sim.PairInteraction()
    pp.restitution = cfg.restitution
    pp.sliding_friction = cfg.sliding_friction_pp
    pp.rolling_friction = cfg.rolling_friction_pp
    pp.cohesion = cfg.cohesion
    im.particle_pairs = [pp] * 9

    pw = dem_sim.PairInteraction()
    pw.restitution = cfg.restitution
    pw.sliding_friction = cfg.sliding_friction_pw
    pw.rolling_friction = cfg.rolling_friction_pw
    pw.cohesion = cfg.cohesion
    im.wall_pairs = [pw] * 3
    params.interaction_matrix = im

    # Rayleigh critical dt validation & generous max_substeps
    dt_rayleigh = dem_sim.rayleigh_critical_dt(
        r_m, cfg.density_kg_m3, cfg.youngs_modulus_pa, cfg.poisson_ratio
    )
    if cfg.fixed_dt_sub_s > 0.0:
        params.fixed_dt_sub = cfg.fixed_dt_sub_s
        if cfg.fixed_dt_sub_s > 0.25 * dt_rayleigh:
            print(
                f"[WARNING] fixed_dt_sub ({cfg.fixed_dt_sub_s:.3e} s) > 0.25 * dt_Rayleigh ({0.25 * dt_rayleigh:.3e} s). "
                "Consider lowering --dt for strict numerical stability."
            )
        effective_dt_sub = cfg.fixed_dt_sub_s
    else:
        params.fixed_dt_sub = 0.0
        effective_dt_sub = cfg.rayleigh_fraction * dt_rayleigh

    feed_step_dt = min(cfg.sample_dt_s, 0.005)
    params.max_substeps = max(2000, int(math.ceil(feed_step_dt / max(1e-8, effective_dt_sub))) + 100)

    return preset, params, mesh_bounds


def run_single_condition(
    cfg: StudyConfig,
    omega_rad_s: float,
    run_dir: str,
    settled_checkpoint: Optional[dem_sim.SolverStateCheckpoint] = None,
) -> Dict[str, object]:
    os.makedirs(run_dir, exist_ok=True)
    vtk_dir = os.path.join(run_dir, "vtk") if cfg.export_vtk else None
    if vtk_dir:
        os.makedirs(vtk_dir, exist_ok=True)

    preset, params, mesh_bounds = build_preset_and_params(cfg, omega_rad_s)
    rpm = abs(omega_rad_s) * 60.0 / (2.0 * math.pi)
    dt_rayleigh = dem_sim.rayleigh_critical_dt(
        cfg.particle_radius_mm * 0.001,
        cfg.density_kg_m3,
        cfg.youngs_modulus_pa,
        cfg.poisson_ratio,
    )

    print(
        f"\n--- Run: {rpm:.2f} rpm ({omega_rad_s:.4f} rad/s) | "
        f"STL bounds [mm]: X=[{mesh_bounds.min_x*1000:.1f}, {mesh_bounds.max_x*1000:.1f}] "
        f"Y=[{mesh_bounds.min_y*1000:.1f}, {mesh_bounds.max_y*1000:.1f}] "
        f"Z=[{mesh_bounds.min_z*1000:.1f}, {mesh_bounds.max_z*1000:.1f}] | "
        f"dt_R={dt_rayleigh:.3e}s ---"
    )

    solver = dem_sim.DEMSolver(preset, params)
    if settled_checkpoint is not None:
        solver.restore_checkpoint(settled_checkpoint, params)
        print(f"  Restored settled checkpoint (t_settle={solver.settling_duration_s():.3f}s, N={solver.get_stats().particle_count})")
    elif params.settling.enabled:
        while solver.phase() == dem_sim.SolverPhase.Settling:
            solver.step(min(cfg.sample_dt_s, 0.02), params)
        print(f"  Settling complete in {solver.settling_duration_s():.3f}s (N={solver.get_stats().particle_count})")
    rows: List[dict] = []

    n_samples = max(1, int(math.ceil(cfg.total_time_s / cfg.sample_dt_s)))
    feed_dt = min(cfg.sample_dt_s, 0.005)
    sub_calls = max(1, int(round(cfg.sample_dt_s / feed_dt)))
    inner_dt = cfg.sample_dt_s / sub_calls

    for s_idx in range(n_samples):
        st = None
        for _ in range(sub_calls):
            st = solver.step(inner_dt, params)
        assert st is not None
        em = solver.compute_energy_momentum()
        fw = st.four_way
        row = {
            "sim_time_s": st.sim_time,
            "particle_count": st.particle_count,
            "rot_angle_rad": st.total_rotation_angle_rad,
            "completed_revolutions": st.completed_revolutions,
            "froude_number": st.froude_number,
            "dt_sub_used_s": st.diagnostics.dt_sub_used,
            "max_overlap_ratio": st.diagnostics.max_overlap_ratio,
            "gate_fwd_count": st.gate_forward_count,
            "gate_bwd_count": st.gate_backward_count,
            "gate_net_mass_kg": st.gate_net_mass_kg,
            "right_to_mech_count": fw.right_to_mech_count,
            "mech_to_left_count": fw.mech_to_left_count,
            "left_to_mech_count": fw.left_to_mech_count,
            "mech_to_right_count": fw.mech_to_right_count,
            "right_to_mech_mass_kg": fw.right_to_mech_mass_kg,
            "mech_to_left_mass_kg": fw.mech_to_left_mass_kg,
            "left_to_mech_mass_kg": fw.left_to_mech_mass_kg,
            "mech_to_right_mass_kg": fw.mech_to_right_mass_kg,
            "net_right_to_left_count": fw.net_right_to_left_count,
            "net_right_to_left_mass_kg": fw.net_right_to_left_mass_kg,
            "round_trip_particles": fw.round_trip_particles,
            "carry_back_count": fw.carry_back_count,
            "carry_back_mass_kg": fw.carry_back_mass_kg,
            "wall_force_N": st.wall_force_mag,
            "wall_torque_axis_Nm": st.wall_torque_axis,
            "wall_power_W": st.wall_power_w,
            "total_mechanical_energy_J": em.total_mechanical_energy,
        }
        for z in st.zones:
            prefix = z.id.replace(" ", "_")
            row[f"{prefix}_inside_count"] = z.inside_count
            row[f"{prefix}_inside_mass_kg"] = z.inside_mass_kg
            row[f"{prefix}_packing_fraction"] = z.packing_fraction
            row[f"{prefix}_self_sealed"] = int(z.is_self_sealed)
            row[f"{prefix}_ergun_dp_Pa"] = z.ergun_pressure_drop_pa
        rows.append(row)

        if vtk_dir and (s_idx % max(1, cfg.vtk_every_n_samples) == 0):
            fid = s_idx // max(1, cfg.vtk_every_n_samples)
            solver.export_particles_vtp(os.path.join(vtk_dir, f"particles_{fid:05d}.vtp"))
            solver.export_mesh_vtp(os.path.join(vtk_dir, f"mesh_{fid:05d}.vtp"))

    history_csv = os.path.join(run_dir, "history.csv")
    rev_csv = os.path.join(run_dir, "revolutions.csv")
    export_rows_csv(rows, history_csv)
    revs = solver.get_revolution_records()
    export_revolutions_csv(revs, rev_csv)

    st_final = solver.get_stats()
    fw = st_final.four_way

    # Plot summary for this run
    t_vals = [r["sim_time_s"] for r in rows]
    fig, axes = plt.subplots(3, 1, figsize=(9, 8), sharex=True)
    axes[0].plot(t_vals, [r["right_to_mech_mass_kg"] for r in rows], label="Right -> Mech")
    axes[0].plot(t_vals, [r["mech_to_left_mass_kg"] for r in rows], label="Mech -> Left")
    axes[0].plot(t_vals, [r["left_to_mech_mass_kg"] for r in rows], label="Left -> Mech")
    axes[0].plot(t_vals, [r["mech_to_right_mass_kg"] for r in rows], label="Mech -> Right")
    axes[0].plot(t_vals, [r["net_right_to_left_mass_kg"] for r in rows], "--", color="black", label="Net (R->L)")
    axes[0].set_ylabel("Cumulative Mass [kg]")
    axes[0].set_title(f"Self-Sealing Transport ({rpm:.1f} rpm, r={cfg.particle_radius_mm:.1f} mm)")
    axes[0].legend(loc="upper left", ncol=3, fontsize=8)
    axes[0].grid(True, alpha=0.3)

    for z in st_final.zones:
        pcol = f"{z.id.replace(' ', '_')}_packing_fraction"
        axes[1].plot(t_vals, [r[pcol] for r in rows], label=z.label)
    axes[1].axhline(cfg.self_seal_threshold, color="red", linestyle=":", label=f"Seal threshold ({cfg.self_seal_threshold})")
    axes[1].set_ylabel("Packing Fraction phi [-]")
    axes[1].legend(loc="upper left", fontsize=8)
    axes[1].grid(True, alpha=0.3)

    axes[2].plot(t_vals, [r["wall_torque_axis_Nm"] for r in rows], color="tab:purple", label="Drive Torque [N*m]")
    axes[2].set_xlabel("Simulation Time [s]")
    axes[2].set_ylabel("Torque [N*m]")
    axes[2].legend(loc="upper left", fontsize=8)
    axes[2].grid(True, alpha=0.3)

    fig.tight_layout()
    plot_path = os.path.join(run_dir, "summary_plot.png")
    fig.savefig(plot_path, dpi=150)
    plt.close(fig)

    # 3-Chamber Mass Balance Plot
    fig_mb, ax_mb = plt.subplots(figsize=(8, 4.5))
    for z in st_final.zones:
        mcol = f"{z.id.replace(' ', '_')}_inside_mass_kg"
        ax_mb.plot(t_vals, [r.get(mcol, 0.0) * 1000.0 for r in rows], linewidth=1.8, label=z.label)
    ax_mb.set_xlabel("Active Rotation Time [s]")
    ax_mb.set_ylabel("Chamber Particle Mass [g]")
    ax_mb.set_title(f"3-Chamber Mass Balance ({rpm:.1f} rpm)")
    ax_mb.legend(loc="best", fontsize=9)
    ax_mb.grid(True, alpha=0.3)
    fig_mb.tight_layout()
    fig_mb.savefig(os.path.join(run_dir, "chamber_mass_balance.png"), dpi=150)
    plt.close(fig_mb)

    mean_mech_phi = (
        sum(r.get("zone-mech_packing_fraction", 0.0) for r in rows[len(rows) // 2 :])
        / max(1, len(rows) - len(rows) // 2)
    )
    mean_torque = (
        sum(r["wall_torque_axis_Nm"] for r in rows[len(rows) // 2 :])
        / max(1, len(rows) - len(rows) // 2)
    )
    revs_done = max(st_final.completed_revolutions, abs(st_final.total_rotation_angle_rad) / (2.0 * math.pi))
    net_mass_per_rev = fw.net_right_to_left_mass_kg / revs_done if revs_done > 1e-6 else 0.0

    print(
        f"  Completed t={st_final.sim_time:.2f}s | Particles={st_final.particle_count} | "
        f"MaxOvl={st_final.diagnostics.max_overlap_ratio*100:.2f}% | "
        f"R->M={fw.right_to_mech_count} ({fw.right_to_mech_mass_kg*1000:.1f}g), "
        f"M->L={fw.mech_to_left_count} ({fw.mech_to_left_mass_kg*1000:.1f}g), "
        f"L->M={fw.left_to_mech_count}, M->R={fw.mech_to_right_count} | "
        f"Net={fw.net_right_to_left_mass_kg*1000:.1f}g ({net_mass_per_rev*1000:.1f}g/rev), "
        f"CarryBack={fw.carry_back_count}, RoundTrip={fw.round_trip_particles}"
    )

    return {
        "rpm": rpm,
        "omega_rad_s": omega_rad_s,
        "froude_number": st_final.froude_number,
        "sim_time_s": st_final.sim_time,
        "revolutions": revs_done,
        "final_particles": st_final.particle_count,
        "max_overlap_ratio": st_final.diagnostics.max_overlap_ratio,
        "right_to_mech_count": fw.right_to_mech_count,
        "mech_to_left_count": fw.mech_to_left_count,
        "left_to_mech_count": fw.left_to_mech_count,
        "mech_to_right_count": fw.mech_to_right_count,
        "right_to_mech_mass_kg": fw.right_to_mech_mass_kg,
        "mech_to_left_mass_kg": fw.mech_to_left_mass_kg,
        "left_to_mech_mass_kg": fw.left_to_mech_mass_kg,
        "mech_to_right_mass_kg": fw.mech_to_right_mass_kg,
        "net_right_to_left_count": fw.net_right_to_left_count,
        "net_right_to_left_mass_kg": fw.net_right_to_left_mass_kg,
        "net_mass_per_rev_kg": net_mass_per_rev,
        "round_trip_particles": fw.round_trip_particles,
        "carry_back_count": fw.carry_back_count,
        "mean_mech_packing_fraction": mean_mech_phi,
        "mean_torque_Nm": mean_torque,
    }


def _parse_zone_tuple(text: str) -> Tuple[float, float, float, float, float]:
    vals = [float(v.strip()) for v in text.split(",")]
    if len(vals) != 5:
        raise argparse.ArgumentTypeError("Zone format must be 'x_mm,y_mm,z_mm,radius_mm,half_len_mm'")
    return (vals[0], vals[1], vals[2], vals[3], vals[4])


def _parse_vec3(text: str) -> Tuple[float, float, float]:
    vals = [float(v.strip()) for v in text.split(",")]
    if len(vals) != 3:
        raise argparse.ArgumentTypeError("Coordinate format must be 'x_mm,y_mm,z_mm'")
    return (vals[0], vals[1], vals[2])


def parse_args(argv: Optional[Sequence[str]] = None) -> StudyConfig:
    cfg = StudyConfig()
    parser = argparse.ArgumentParser(
        description="Real-scale (mm) STL self-sealing DEM simulation runner."
    )
    parser.add_argument("--rotating-stl", action="append", default=[], help="Rotating STL path (repeatable)")
    parser.add_argument("--stationary-stl", action="append", default=[], help="Stationary STL path (repeatable)")
    parser.add_argument("--stl-unit", choices=["mm", "cm", "m"], default=cfg.stl_unit)
    parser.add_argument("--no-z-up-to-y-up", action="store_true", help="Disable CAD Z-up -> Y-up transform")
    parser.add_argument("--add-floor", action="store_true", help="Add catch floor plane under STL bounds")
    parser.add_argument("--axis", choices=["rotate-z", "rotate-x", "rotate-y", "none"], default=cfg.motion_axis)

    parser.add_argument("--radius-mm", type=float, default=cfg.particle_radius_mm)
    parser.add_argument("--density", type=float, default=cfg.density_kg_m3)
    parser.add_argument("--youngs", type=float, default=cfg.youngs_modulus_pa)
    parser.add_argument("--mu-s", type=float, default=cfg.sliding_friction_pp)
    parser.add_argument("--mu-w", type=float, default=cfg.sliding_friction_pw)
    parser.add_argument("--mu-r", type=float, default=cfg.rolling_friction_pp)
    parser.add_argument("--restitution", type=float, default=cfg.restitution)
    parser.add_argument("--cohesion", type=float, default=cfg.cohesion)
    parser.add_argument("--gravity", type=float, default=cfg.gravity)

    parser.add_argument("--rpm", type=float, default=cfg.rpm)
    parser.add_argument("--omega", type=float, default=None, help="Override angular speed [rad/s]")
    parser.add_argument("--sweep-rpm", type=float, nargs="+", default=[], help="List of RPMs to compare")

    parser.add_argument("--time", type=float, default=cfg.total_time_s)
    parser.add_argument("--dt", type=float, default=cfg.fixed_dt_sub_s, help="Fixed dt_sub [s] (0=auto Rayleigh)")
    parser.add_argument("--feed-rate", type=float, default=cfg.feed_rate_per_s)
    parser.add_argument("--feed-qty", type=int, default=cfg.feed_quantity)
    parser.add_argument("--initial-fill", type=int, default=cfg.initial_fill_count)
    parser.add_argument("--target-mass-kg", type=float, default=cfg.target_mass_kg)
    parser.add_argument("--settle", action="store_true", help="Run settling phase (omega=0) before rotating")
    parser.add_argument("--max-settle-time", type=float, default=cfg.max_settling_time_s)
    parser.add_argument("--settle-vel", type=float, default=cfg.settling_vel_thresh_m_s)
    parser.add_argument("--spawner-mm", type=_parse_vec3, default=None, help="Spawner center 'x,y,z' in mm")
    parser.add_argument("--spawner-radius-mm", type=float, default=None)
    parser.add_argument("--right-zone-mm", type=_parse_zone_tuple, default=None)
    parser.add_argument("--mech-zone-mm", type=_parse_zone_tuple, default=None)
    parser.add_argument("--left-zone-mm", type=_parse_zone_tuple, default=None)

    parser.add_argument("--out", default=cfg.out_dir)
    parser.add_argument("--no-vtk", action="store_true")
    parser.add_argument("--threads", type=int, default=cfg.num_threads)

    args = parser.parse_args(argv)
    if args.rotating_stl:
        cfg.rotating_stls = args.rotating_stl
    if args.stationary_stl:
        cfg.stationary_stls = args.stationary_stl
    cfg.stl_unit = args.stl_unit
    cfg.z_up_to_y_up = not args.no_z_up_to_y_up
    cfg.add_catch_floor = args.add_floor
    cfg.motion_axis = args.axis

    cfg.particle_radius_mm = args.radius_mm
    cfg.density_kg_m3 = args.density
    cfg.youngs_modulus_pa = args.youngs
    cfg.sliding_friction_pp = args.mu_s
    cfg.sliding_friction_pw = args.mu_w
    cfg.rolling_friction_pp = args.mu_r
    cfg.restitution = args.restitution
    cfg.cohesion = args.cohesion
    cfg.gravity = args.gravity

    cfg.rpm = args.rpm
    cfg.omega_rad_s = args.omega
    cfg.sweep_rpms = list(args.sweep_rpm)
    cfg.total_time_s = args.time
    cfg.fixed_dt_sub_s = args.dt
    cfg.feed_rate_per_s = args.feed_rate
    cfg.feed_quantity = args.feed_qty
    cfg.initial_fill_count = args.initial_fill
    cfg.target_mass_kg = args.target_mass_kg
    cfg.settle_before_rotate = args.settle
    cfg.max_settling_time_s = args.max_settle_time
    cfg.settling_vel_thresh_m_s = args.settle_vel
    cfg.spawner_pos_mm = args.spawner_mm
    cfg.spawner_radius_mm = args.spawner_radius_mm
    cfg.right_zone_mm = args.right_zone_mm
    cfg.mech_zone_mm = args.mech_zone_mm
    cfg.left_zone_mm = args.left_zone_mm
    cfg.out_dir = args.out
    cfg.export_vtk = not args.no_vtk
    cfg.num_threads = args.threads
    return cfg


def main(argv: Optional[Sequence[str]] = None) -> None:
    cfg = parse_args(argv)
    os.makedirs(cfg.out_dir, exist_ok=True)

    if cfg.sweep_rpms:
        settled_ckpt = None
        if cfg.settle_before_rotate and (cfg.initial_fill_count > 0 or cfg.target_mass_kg > 0.0):
            base_preset, base_params, _ = build_preset_and_params(cfg, 0.0)
            base_solver = dem_sim.DEMSolver(base_preset, base_params)
            while base_solver.phase() == dem_sim.SolverPhase.Settling:
                base_solver.step(min(cfg.sample_dt_s, 0.02), base_params)
            settled_ckpt = base_solver.create_checkpoint()
            print(f"[Settling Shared Checkpoint Ready] t_settle={base_solver.settling_duration_s():.3f}s")

        sweep_rows: List[Dict[str, object]] = []
        for rpm in cfg.sweep_rpms:
            omega = rpm * 2.0 * math.pi / 60.0
            run_dir = os.path.join(cfg.out_dir, f"rpm_{rpm:g}")
            sweep_rows.append(run_single_condition(cfg, omega, run_dir, settled_checkpoint=settled_ckpt))

        sweep_csv = os.path.join(cfg.out_dir, "rpm_sweep_comparison.csv")
        with open(sweep_csv, "w", newline="", encoding="utf-8-sig") as f:
            writer = csv.DictWriter(f, fieldnames=list(sweep_rows[0].keys()))
            writer.writeheader()
            writer.writerows(sweep_rows)

        # Sweep comparison figure
        rpms = [r["rpm"] for r in sweep_rows]
        fig, (ax1, ax2) = plt.subplots(2, 1, figsize=(8, 6.5), sharex=True)
        ax1.plot(rpms, [r["net_mass_per_rev_kg"] * 1000.0 for r in sweep_rows], "o-", label="Net Mass / rev [g/rev]")
        ax1.plot(rpms, [r["mech_to_left_mass_kg"] * 1000.0 for r in sweep_rows], "s--", label="Total M->L [g]")
        ax1.set_ylabel("Transport Mass [g / g per rev]")
        ax1.set_title("RPM Sweep Comparison (Real-Scale STL)")
        ax1.legend()
        ax1.grid(True, alpha=0.3)

        ax2.plot(rpms, [r["mean_mech_packing_fraction"] for r in sweep_rows], "^-", color="tab:green", label="Mechanism Packing phi [-]")
        ax2.axhline(cfg.self_seal_threshold, color="red", linestyle=":", label="Self-seal threshold")
        ax2.set_xlabel("Rotational Speed [rpm]")
        ax2.set_ylabel("Packing Fraction phi [-]")
        ax2.legend()
        ax2.grid(True, alpha=0.3)
        fig.tight_layout()
        fig.savefig(os.path.join(cfg.out_dir, "rpm_sweep_plot.png"), dpi=150)
        plt.close(fig)
        print(f"\nSweep summary saved to: {sweep_csv}")
    else:
        omega = cfg.omega_rad_s if cfg.omega_rad_s is not None else (cfg.rpm * 2.0 * math.pi / 60.0)
        run_single_condition(cfg, omega, cfg.out_dir)


if __name__ == "__main__":
    main()
