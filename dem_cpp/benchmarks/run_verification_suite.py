#!/usr/bin/env python3
"""Quantitative Phase-1 Verification & Benchmark Suite for the C++20 DEM Solver.

Reference particle scale matches 5 mm plastic beads (R = 2.5 mm, rho = 1100 kg/m^3).
Generates 7 CSV benchmark datasets and a summary `verification_report.md`:
  01_normal_impact.csv
  02_oblique_impact.csv
  03_incline_and_rolling.csv
  04_timestep_convergence.csv
  05_rotating_mesh_verification.csv
  06_soft_sphere_sensitivity.csv
  07_two_sphere_collision.csv
"""

from __future__ import annotations

import argparse
import csv
import math
import os
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Sequence, Tuple

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
BUILD_DIR = REPO_ROOT / "dem_cpp" / "build"
if str(BUILD_DIR) not in sys.path:
    sys.path.insert(0, str(BUILD_DIR))

import dem_sim  # noqa: E402

BEAD_RADIUS = 0.0025  # 5 mm diameter -> 2.5 mm radius [m]
BEAD_DENSITY = 1100.0  # Plastic bead density [kg/m^3]
BEAD_E = 1.0e7  # Effective DEM Young's modulus [Pa]
BEAD_NU = 0.35
WALL_E = 2.0e9
WALL_NU = 0.35
GRAVITY = 9.80665


def effective_youngs(e1: float, nu1: float, e2: float, nu2: float) -> float:
    return 1.0 / ((1.0 - nu1 * nu1) / e1 + (1.0 - nu2 * nu2) / e2)


def make_base_params(
    youngs_modulus: float = BEAD_E,
    gravity: float = GRAVITY,
    restitution: float = 0.8,
    mu_s: float = 0.4,
    mu_r: float = 0.1,
    dt_sub: float = 0.0,
    rayleigh_fraction: float = 0.1,
) -> dem_sim.SimParams:
    p = dem_sim.SimParams()
    p.gravity = gravity
    p.air_drag = 0.0
    p.contact_model = dem_sim.ContactModel.HertzMindlin
    p.rolling_model = dem_sim.RollingModel.TypeCElasticPlastic
    p.fixed_dt_sub = dt_sub
    p.rayleigh_fraction = rayleigh_fraction
    p.max_substeps = 200000
    p.enable_kn_cap = False
    p.enable_depenetration = False
    p.enable_mesh_edge_dedup = True
    p.enable_openmp = False
    p.num_threads = 1
    p.seed = 20261211

    pt = p.particle_types[0]
    pt.enabled = True
    pt.base_radius = BEAD_RADIUS
    pt.density = BEAD_DENSITY
    pt.youngs_modulus = youngs_modulus
    pt.poisson_ratio = BEAD_NU
    pt.psd_mode = dem_sim.ParticleDistType.Fixed
    ptypes = list(p.particle_types)
    ptypes[0] = pt
    ptypes[1].enabled = False
    ptypes[2].enabled = False
    p.particle_types = ptypes

    im = dem_sim.InteractionMatrixConfig()
    im.wall_youngs_modulus = WALL_E
    im.wall_poisson_ratio = WALL_NU
    pp = list(im.particle_pairs)
    wp = list(im.wall_pairs)
    for idx in range(len(pp)):
        pp[idx].restitution = restitution
        pp[idx].sliding_friction = mu_s
        pp[idx].rolling_friction = mu_r
        pp[idx].rolling_stiffness_ratio = 1.0
        pp[idx].rolling_damping_ratio = 0.3
        pp[idx].cohesion = 0.0
    for idx in range(len(wp)):
        wp[idx].restitution = restitution
        wp[idx].sliding_friction = mu_s
        wp[idx].rolling_friction = mu_r
        wp[idx].rolling_stiffness_ratio = 1.0
        wp[idx].rolling_damping_ratio = 0.3
        wp[idx].cohesion = 0.0
    im.particle_pairs = pp
    im.wall_pairs = wp
    p.interaction_matrix = im
    return p


def make_flat_floor_preset(half_extent: float = 0.5) -> dem_sim.PresetDefinition:
    preset = dem_sim.PresetDefinition()
    preset.id = dem_sim.PresetId.CustomMesh
    preset.name = "FlatFloorBenchmark"
    b = dem_sim.DomainBounds3D()
    b.min_x, b.max_x = -half_extent, half_extent
    b.min_y, b.max_y = -0.1, 1.0
    b.min_z, b.max_z = -half_extent, half_extent
    preset.bounds = b

    q = dem_sim.QuadWall3D()
    q.center = dem_sim.Vec3(0.0, 0.0, 0.0)
    q.u_axis = dem_sim.Vec3(1.0, 0.0, 0.0)
    q.v_axis = dem_sim.Vec3(0.0, 0.0, 1.0)
    q.normal = dem_sim.Vec3(0.0, 1.0, 0.0)
    q.half_u = half_extent
    q.half_v = half_extent
    q.rotating = False
    preset.quads = [q]
    return preset


def write_csv(path: Path, rows: List[Dict[str, Any]]) -> None:
    if not rows:
        return
    with open(path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)


def run_benchmark_1_normal_impact() -> List[Dict[str, Any]]:
    """Verify restitution coefficient e and Hertz analytical contact duration / max overlap."""
    rows: List[Dict[str, Any]] = []
    v_in = 0.50
    e_star = effective_youngs(BEAD_E, BEAD_NU, WALL_E, WALL_NU)
    mass = (4.0 / 3.0) * math.pi * (BEAD_RADIUS ** 3) * BEAD_DENSITY
    delta_hertz = ((15.0 * mass * v_in * v_in) / (16.0 * e_star * math.sqrt(BEAD_RADIUS))) ** 0.4
    tc_hertz = 2.9432 * delta_hertz / v_in
    dt_sub = min(1.0e-6, tc_hertz / 120.0)

    preset = make_flat_floor_preset()
    for e_target in [0.2, 0.4, 0.6, 0.8, 0.95, 0.999]:
        params = make_base_params(
            gravity=0.0,
            restitution=e_target,
            mu_s=0.0,
            mu_r=0.0,
            dt_sub=dt_sub,
        )
        solver = dem_sim.DEMSolver(preset, params, 16)
        # Start just 5 um above contact surface y = R so impact happens immediately.
        solver.spawn_particle(0.0, BEAD_RADIUS + 5.0e-6, 0.0, 0, 0.0, -v_in, 0.0)

        max_overlap = 0.0
        contact_steps = 0
        was_in_contact = False
        max_steps = int(math.ceil(4.0 * tc_hertz / dt_sub)) + 50
        for _ in range(max_steps):
            solver.step_substeps(1, dt_sub, params)
            y = float(solver.get_positions()[0, 1])
            vy = float(solver.get_velocities()[0, 1])
            ov = BEAD_RADIUS - y
            if ov > 0.0:
                was_in_contact = True
                contact_steps += 1
                if ov > max_overlap:
                    max_overlap = ov
            elif was_in_contact and vy > 0.0:
                break

        v_out = float(solver.get_velocities()[0, 1])
        e_sim = v_out / v_in
        e_rel_err = abs(e_sim - e_target) / e_target
        tc_sim = contact_steps * dt_sub

        rows.append(
            {
                "e_target": e_target,
                "v_in_m_s": v_in,
                "v_out_m_s": round(v_out, 6),
                "e_sim": round(e_sim, 6),
                "e_rel_err": round(e_rel_err, 6),
                "delta_max_sim_mm": round(max_overlap * 1e3, 6),
                "delta_max_hertz_mm": round(delta_hertz * 1e3, 6),
                "tc_sim_us": round(tc_sim * 1e6, 3),
                "tc_hertz_us": round(tc_hertz * 1e6, 3),
            }
        )
    return rows


def run_benchmark_2_oblique_impact() -> List[Dict[str, Any]]:
    """Verify oblique impact tangential rebound and post-impact spin across incidence angles."""
    rows: List[Dict[str, Any]] = []
    v_n = 0.50
    e_val = 0.80
    mu_s = 0.40
    dt_sub = 1.0e-6
    preset = make_flat_floor_preset()
    omega_slide_theory = 2.5 * mu_s * (1.0 + e_val) * v_n / BEAD_RADIUS

    for theta_deg in [10.0, 20.0, 30.0, 45.0, 60.0, 75.0]:
        v_t_in = v_n * math.tan(math.radians(theta_deg))
        params = make_base_params(
            gravity=0.0,
            restitution=e_val,
            mu_s=mu_s,
            mu_r=0.0,
            dt_sub=dt_sub,
        )
        solver = dem_sim.DEMSolver(preset, params, 16)
        solver.spawn_particle(0.0, BEAD_RADIUS + 5.0e-6, 0.0, 0, v_t_in, -v_n, 0.0)

        entered = False
        for _ in range(1500):
            solver.step_substeps(1, dt_sub, params)
            y = float(solver.get_positions()[0, 1])
            vy = float(solver.get_velocities()[0, 1])
            if y < BEAD_RADIUS:
                entered = True
            elif entered and vy > 0.0:
                break

        vel = solver.get_velocities()[0]
        ang = solver.get_angular_velocities()[0]
        vx_out = float(vel[0])
        vy_out = float(vel[1])
        # Rolling along +X over floor at y=0 induces negative omega_z.
        spin_mag = abs(float(ang[2]))
        spin_ratio_slide = spin_mag / omega_slide_theory
        regime = "gross_sliding" if spin_ratio_slide >= 0.95 else "sticking_microslip"

        rows.append(
            {
                "theta_deg": theta_deg,
                "vx_in_m_s": round(v_t_in, 5),
                "vx_out_m_s": round(vx_out, 5),
                "vy_out_m_s": round(vy_out, 5),
                "omega_out_rad_s": round(spin_mag, 3),
                "omega_slide_theory_rad_s": round(omega_slide_theory, 3),
                "omega_to_slide_ratio": round(spin_ratio_slide, 4),
                "regime": regime,
            }
        )
    return rows


def run_benchmark_3_incline_and_rolling() -> List[Dict[str, Any]]:
    """Verify Coulomb sliding threshold on incline and Type C pure-rolling stopping distance."""
    rows: List[Dict[str, Any]] = []
    dt_sub = 2.0e-5
    preset = make_flat_floor_preset(half_extent=1.0)

    # Part A: Inclined plane sliding with high mu_r to isolate pure sliding friction
    mu_s = 0.40
    for theta_deg in [15.0, 20.0, 25.0, 30.0, 40.0]:
        rad = math.radians(theta_deg)
        gx = GRAVITY * math.sin(rad)
        gy = -GRAVITY * math.cos(rad)
        # Solver applies gravity strictly along -Y, so rotate quad wall by theta or measure equivalent?
        #Wait: DEMSolver applies (0, -params.gravity, 0). Instead of tilting gravity vector,
        # tilt the QuadWall3D plane by -theta around Z so normal = (sin(theta), cos(theta), 0)!
        p_inc = dem_sim.PresetDefinition()
        p_inc.id = dem_sim.PresetId.CustomMesh
        b = dem_sim.DomainBounds3D()
        b.min_x, b.max_x, b.min_y, b.max_y, b.min_z, b.max_z = -1.0, 2.0, -2.0, 1.0, -0.5, 0.5
        p_inc.bounds = b
        u = dem_sim.Vec3(math.cos(rad), -math.sin(rad), 0.0)
        n = dem_sim.Vec3(math.sin(rad), math.cos(rad), 0.0)
        q = dem_sim.QuadWall3D()
        q.center = dem_sim.Vec3(0.0, 0.0, 0.0)
        q.u_axis = u
        q.v_axis = dem_sim.Vec3(0.0, 0.0, 1.0)
        q.normal = n
        q.half_u = 1.5
        q.half_v = 0.4
        p_inc.quads = [q]

        params = make_base_params(gravity=GRAVITY, restitution=0.05, mu_s=mu_s, mu_r=2.0, dt_sub=dt_sub)
        solver = dem_sim.DEMSolver(p_inc, params, 16)
        # Settle particle onto plane for 0.1 s with zero initial velocity along u
        # Actually use tiny nudge only above critical? No, gravity naturally drives it along u.
        solver.spawn_particle(BEAD_RADIUS * n.x, BEAD_RADIUS * n.y, 0.0, 0, 0.0, 0.0, 0.0)
        solver.step_substeps(5000, dt_sub, params)  # 0.10 s settle
        pos0 = solver.get_positions()[0].copy()
        vel0 = solver.get_velocities()[0].copy()
        v_u0 = float(vel0[0] * u.x + vel0[1] * u.y)

        meas_s = 0.20
        solver.step_substeps(int(round(meas_s / dt_sub)), dt_sub, params)
        vel1 = solver.get_velocities()[0]
        v_u1 = float(vel1[0] * u.x + vel1[1] * u.y)
        a_sim = (v_u1 - v_u0) / meas_s
        a_theory = max(0.0, GRAVITY * (math.sin(rad) - mu_s * math.cos(rad)))

        rows.append(
            {
                "subtest": "incline_sliding",
                "param_label": f"theta={theta_deg:.0f}deg_mus={mu_s}",
                "sim_value": round(a_sim, 5),
                "theory_value": round(a_theory, 5),
                "abs_err": round(abs(a_sim - a_theory), 5),
                "rel_err_pct": round(100.0 * abs(a_sim - a_theory) / max(a_theory, 1e-6), 3) if a_theory > 0 else 0.0,
                "unit": "m/s^2",
            }
        )

    # Part B: Pure-rolling deceleration on flat plane under Type C rolling resistance
    v_x0 = 0.30
    w_z0 = -v_x0 / BEAD_RADIUS
    for mu_r in [0.05, 0.10, 0.20]:
        params = make_base_params(gravity=GRAVITY, restitution=0.05, mu_s=0.60, mu_r=mu_r, dt_sub=dt_sub)
        solver = dem_sim.DEMSolver(preset, params, 16)
        # Spawn slightly compressed at equilibrium gravity overlap ~ 1 um, zero vertical bounce
        solver.spawn_particle(0.0, BEAD_RADIUS - 1.0e-6, 0.0, 0, v_x0, 0.0, 0.0, 0.0, 0.0, w_z0)
        # Allow normal equilibrium briefly while resetting x tracking? Wait: rolling starts immediately.
        # Record x when vx drops <= 1e-4 m/s (or flips sign).
        stop_x = float(solver.get_positions()[0, 0])
        for _ in range(50000):  # up to 1.0 s
            solver.step_substeps(5, dt_sub, params)
            pos = solver.get_positions()[0]
            vx = float(solver.get_velocities()[0, 0])
            if vx <= 5.0e-4:
                stop_x = float(pos[0])
                break
            stop_x = float(pos[0])

        s_theory = (7.0 * v_x0 * v_x0) / (10.0 * mu_r * GRAVITY)
        rows.append(
            {
                "subtest": "type_c_rolling_stop",
                "param_label": f"mu_r={mu_r:.2f}_vx0={v_x0}",
                "sim_value": round(stop_x, 5),
                "theory_value": round(s_theory, 5),
                "abs_err": round(abs(stop_x - s_theory), 5),
                "rel_err_pct": round(100.0 * abs(stop_x - s_theory) / s_theory, 3),
                "unit": "m",
            }
        )
    return rows


def run_benchmark_4_timestep_convergence() -> List[Dict[str, Any]]:
    """Verify O(dt^2) convergence of Velocity Verlet across an elastic Hertz contact cycle."""
    dt_rayleigh = dem_sim.rayleigh_critical_dt(BEAD_RADIUS, BEAD_DENSITY, BEAD_E, BEAD_NU)
    preset = make_flat_floor_preset()
    t_total = 4.5e-4  # 450 us > full Hertz contact duration (~363 us)

    def run_for_fraction(frac: float) -> Tuple[float, float]:
        dt_sub = frac * dt_rayleigh
        steps = max(4, int(round(t_total / dt_sub)))
        exact_dt = t_total / steps
        params = make_base_params(
            gravity=0.0,
            restitution=0.999,
            mu_s=0.0,
            mu_r=0.0,
            dt_sub=exact_dt,
        )
        solver = dem_sim.DEMSolver(preset, params, 16)
        # Start exactly at contact plane y = R with downward velocity so no step-crossing jitter occurs.
        solver.spawn_particle(0.0, BEAD_RADIUS, 0.0, 0, 0.0, -0.50, 0.0)
        solver.step_substeps(steps, exact_dt, params)
        e1 = solver.compute_energy_momentum().total_mechanical_energy
        return exact_dt, e1

    dt_ref, e_ref = run_for_fraction(0.0025)
    fracs = [0.40, 0.20, 0.10, 0.05, 0.025]
    rows: List[Dict[str, Any]] = []
    prev_err = None
    for frac in fracs:
        dt_used, e_end = run_for_fraction(frac)
        err = abs(e_end - e_ref)
        order = math.log2(prev_err / err) if (prev_err is not None and err > 0) else float("nan")
        prev_err = err
        rows.append(
            {
                "dt_over_dt_rayleigh": frac,
                "dt_sub_us": round(dt_used * 1e6, 4),
                "dt_rayleigh_us": round(dt_rayleigh * 1e6, 4),
                "energy_err_vs_ref_j": f"{err:.3e}",
                "convergence_order_p": round(order, 3) if not math.isnan(order) else "",
                "ref_dt_us": round(dt_ref * 1e6, 4),
            }
        )
    return rows


def build_triangulated_closed_cylinder(
    radius: float,
    half_length: float,
    n_theta: int,
    flight_height: float = 0.006,
) -> dem_sim.MeshPart3D:
    """Builds a closed rotating cylinder mesh along Z with 4 internal lifter flights."""
    verts: List[float] = []
    dtheta = 2.0 * math.pi / n_theta
    z_pos = half_length
    z_neg = -half_length

    def add_tri(p0: Tuple[float, float, float], p1: Tuple[float, float, float], p2: Tuple[float, float, float]) -> None:
        verts.extend([p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]])

    c_pos = (0.0, 0.0, z_pos)
    c_neg = (0.0, 0.0, z_neg)
    for k in range(n_theta):
        a0 = k * dtheta
        a1 = ((k + 1) % n_theta) * dtheta
        x0, y0 = radius * math.cos(a0), radius * math.sin(a0)
        x1, y1 = radius * math.cos(a1), radius * math.sin(a1)
        p0_neg = (x0, y0, z_neg)
        p1_neg = (x1, y1, z_neg)
        p0_pos = (x0, y0, z_pos)
        p1_pos = (x1, y1, z_pos)
        add_tri(p0_neg, p0_pos, p1_pos)
        add_tri(p0_neg, p1_pos, p1_neg)
        add_tri(c_pos, p1_pos, p0_pos)
        add_tri(c_neg, p0_neg, p1_neg)

    # Add 4 radial lifter flights along +/-X and +/-Y (each quad has a shared diagonal edge + inner tip edge).
    if flight_height > 0.0:
        r_inner = radius - flight_height
        flight_specs = [
            ((radius, 0.0, z_neg), (r_inner, 0.0, z_neg), (r_inner, 0.0, z_pos), (radius, 0.0, z_pos)),
            ((-radius, 0.0, z_neg), (-r_inner, 0.0, z_neg), (-r_inner, 0.0, z_pos), (-radius, 0.0, z_pos)),
            ((0.0, radius, z_neg), (0.0, r_inner, z_neg), (0.0, r_inner, z_pos), (0.0, radius, z_pos)),
            ((0.0, -radius, z_neg), (0.0, -r_inner, z_neg), (0.0, -r_inner, z_pos), (0.0, -radius, z_pos)),
        ]
        for q0, q1, q2, q3 in flight_specs:
            add_tri(q0, q1, q2)
            add_tri(q0, q2, q3)

    mp = dem_sim.MeshPart3D()
    mp.name = f"cyl_ntheta_{n_theta}"
    mp.is_stationary = False
    mp.vertices = verts
    return mp


def measure_drum_case(
    use_mesh: bool,
    n_theta: int,
    enable_dedup: bool,
    youngs_modulus: float,
    rayleigh_frac: float,
    n_beads: int,
    settle_sec: float,
    active_sec: float,
) -> Dict[str, Any]:
    r_drum = 0.040
    half_len = 0.022
    rpm = 20.0
    omega = rpm * 2.0 * math.pi / 60.0
    dt_rayleigh = dem_sim.rayleigh_critical_dt(BEAD_RADIUS, BEAD_DENSITY, youngs_modulus, BEAD_NU)
    dt_sub = rayleigh_frac * dt_rayleigh

    preset = dem_sim.PresetDefinition()
    b = dem_sim.DomainBounds3D()
    b.min_x, b.max_x = -0.08, 0.08
    b.min_y, b.max_y = -0.08, 0.08
    b.min_z, b.max_z = -0.06, 0.06
    preset.bounds = b
    preset.has_rotating_drum = True
    preset.drum_center = dem_sim.Vec3(0.0, 0.0, 0.0)
    preset.drum_radius = r_drum
    preset.drum_half_length = half_len

    ic = dem_sim.InitialFillConfig()
    ic.enabled = True
    ic.is_cylinder = True
    ic.center = dem_sim.Vec3(0.0, -0.008, 0.0)
    ic.radius = r_drum - 2.0 * BEAD_RADIUS
    ic.half_length = half_len - 1.5 * BEAD_RADIUS
    ic.count = n_beads
    ic.right_count = n_beads
    ic.avoid_mesh_collision = True
    preset.initial_fill = ic

    if use_mesh:
        preset.id = dem_sim.PresetId.CustomMesh
        preset.mesh_parts = [build_triangulated_closed_cylinder(r_drum, half_len, n_theta)]
    else:
        preset.id = dem_sim.PresetId.RotatingDrum
        cw = dem_sim.CylinderWall3D()
        cw.center = dem_sim.Vec3(0.0, 0.0, 0.0)
        cw.radius = r_drum
        cw.half_length = half_len
        cw.closed_caps = True
        cw.rotating = True
        preset.cylinders = [cw]
        flight_h = 0.006
        r_mid = r_drum - 0.5 * flight_h
        quads = []
        for cx, cy, ux, uy, nx, ny in [
            (r_mid, 0.0, 1.0, 0.0, 0.0, 1.0),
            (-r_mid, 0.0, 1.0, 0.0, 0.0, -1.0),
            (0.0, r_mid, 0.0, 1.0, -1.0, 0.0),
            (0.0, -r_mid, 0.0, 1.0, 1.0, 0.0),
        ]:
            qw = dem_sim.QuadWall3D()
            qw.center = dem_sim.Vec3(cx, cy, 0.0)
            qw.u_axis = dem_sim.Vec3(ux, uy, 0.0)
            qw.v_axis = dem_sim.Vec3(0.0, 0.0, 1.0)
            qw.normal = dem_sim.Vec3(nx, ny, 0.0)
            qw.half_u = 0.5 * flight_h
            qw.half_v = half_len
            qw.rotating = True
            quads.append(qw)
        preset.quads = quads

    params = make_base_params(
        youngs_modulus=youngs_modulus,
        gravity=GRAVITY,
        restitution=0.45,
        mu_s=0.45,
        mu_r=0.05,
        dt_sub=dt_sub,
        rayleigh_fraction=rayleigh_frac,
    )
    params.enable_mesh_edge_dedup = enable_dedup
    params.settling.enabled = True
    params.settling.max_settling_time_s = settle_sec
    params.settling.velocity_threshold_m_s = 0.01
    if use_mesh:
        params.mesh_motion_mode = dem_sim.MeshMotionMode.RotateZ
        params.mesh_motion_speed = omega
        params.drum_speed = 0.0
    else:
        params.mesh_motion_mode = getattr(dem_sim.MeshMotionMode, "None")
        params.drum_speed = omega

    solver = dem_sim.DEMSolver(preset, params, max(512, n_beads * 2))
    frame_dt = 1.0 / 60.0
    for _ in range(int(math.ceil(settle_sec / frame_dt)) + 5):
        solver.step(frame_dt, params)
        if solver.phase() == dem_sim.SolverPhase.Active:
            break
    if solver.phase() != dem_sim.SolverPhase.Active:
        solver.begin_active_transport_phase()

    n_active_frames = max(6, int(round(active_sec / frame_dt)))
    half_start = n_active_frames // 2
    angles_deg: List[float] = []
    torques: List[float] = []
    max_ov = 0.0
    dedups = 0
    for fidx in range(n_active_frames):
        st = solver.step(frame_dt, params)
        max_ov = max(max_ov, float(st.diagnostics.max_overlap_ratio))
        dedups = int(st.diagnostics.mesh_edge_dedup_count)
        if fidx >= half_start:
            pos = solver.get_positions()
            x_cm = float(np.mean(pos[:, 0]))
            y_cm = float(np.mean(pos[:, 1]))
            # Drum rotates CCW (+omega around +Z) lifting bed toward +X.
            alpha = math.degrees(math.atan2(x_cm, -y_cm))
            angles_deg.append(alpha)
            torques.append(abs(float(st.wall_torque_axis)))

    return {
        "particle_count": int(solver.get_stats().particle_count),
        "dt_rayleigh_us": round(dt_rayleigh * 1e6, 3),
        "dt_sub_us": round(dt_sub * 1e6, 3),
        "dynamic_repose_deg": round(float(np.mean(angles_deg)), 3),
        "repose_std_deg": round(float(np.std(angles_deg)), 3),
        "mean_torque_nm": round(float(np.mean(torques)), 6),
        "max_overlap_pct": round(100.0 * max_ov, 4),
        "mesh_edge_dedup_count": dedups,
    }


def run_benchmark_5_rotating_mesh(quick: bool = False) -> List[Dict[str, Any]]:
    """Verify seam edge-dedup ablation & analytic vs triangulated rotating cylinder convergence."""
    rows: List[Dict[str, Any]] = []

    # Part A: Single-bead bounce directly onto shared diagonal edge of 2 triangles
    seam_preset = dem_sim.PresetDefinition()
    seam_preset.id = dem_sim.PresetId.CustomMesh
    b = dem_sim.DomainBounds3D()
    b.min_x, b.max_x, b.min_y, b.max_y, b.min_z, b.max_z = -0.2, 0.2, -0.1, 0.2, -0.2, 0.2
    seam_preset.bounds = b
    mp = dem_sim.MeshPart3D()
    mp.name = "two_tri_seam"
    mp.is_stationary = True
    # Two coplanar triangles sharing diagonal (-0.1,0,-0.1) <-> (0.1,0,0.1) passing right through (0,0,0)
    mp.vertices = [
        -0.1, 0.0, -0.1,  -0.1, 0.0, 0.1,   0.1, 0.0, 0.1,
        -0.1, 0.0, -0.1,   0.1, 0.0, 0.1,   0.1, 0.0, -0.1,
    ]
    seam_preset.mesh_parts = [mp]

    for dedup_on in [True, False]:
        params = make_base_params(gravity=GRAVITY, restitution=0.95, mu_s=0.0, mu_r=0.0, dt_sub=1.0e-6)
        params.enable_mesh_edge_dedup = dedup_on
        solver = dem_sim.DEMSolver(seam_preset, params, 16)
        solver.spawn_particle(0.0, 0.025, 0.0, 0, 0.0, 0.0, 0.0)
        e0 = solver.compute_energy_momentum().total_mechanical_energy
        v_in = math.sqrt(2.0 * GRAVITY * (0.025 - BEAD_RADIUS))
        e_in = 0.5 * (4.0 / 3.0 * math.pi * BEAD_RADIUS ** 3 * BEAD_DENSITY) * (v_in ** 2)
        e_expected_loss = e_in * (1.0 - 0.95 * 0.95)
        e_expected = e0 - e_expected_loss

        entered = False
        max_ov = 0.0
        for _ in range(150000):
            st = solver.step_substeps(1, 1.0e-6, params)
            max_ov = max(max_ov, float(st.diagnostics.max_overlap_ratio))
            y = float(solver.get_positions()[0, 1])
            vy = float(solver.get_velocities()[0, 1])
            if y < BEAD_RADIUS:
                entered = True
            elif entered and vy > 0.0 and y > BEAD_RADIUS + 1e-4:
                break
        e1 = solver.compute_energy_momentum().total_mechanical_energy
        st_end = solver.get_stats()
        rows.append(
            {
                "case": f"seam_bounce_dedup_{'ON' if dedup_on else 'OFF'}",
                "boundary_type": "2tri_shared_edge",
                "n_theta": 2,
                "enable_dedup": dedup_on,
                "metric_name": "post_bounce_energy_rel_err_pct",
                "metric_value": round(100.0 * (e1 - e_expected) / abs(e0), 4),
                "secondary_torque_nm": "",
                "max_overlap_pct": round(100.0 * max_ov, 4),
                "mesh_edge_dedup_count": int(st_end.diagnostics.mesh_edge_dedup_count),
            }
        )

    # Part B: Rotating drum analytic vs triangulated resolution sweep
    n_beads = 80 if quick else 120
    settle_s = 0.25 if quick else 0.35
    active_s = 0.60 if quick else 1.20
    analytic_res = measure_drum_case(False, 0, True, BEAD_E, 0.15, n_beads, settle_s, active_s)
    rows.append(
        {
            "case": "analytic_cylinder",
            "boundary_type": "analytic_CylinderWall3D",
            "n_theta": 0,
            "enable_dedup": True,
            "metric_name": "dynamic_repose_deg",
            "metric_value": analytic_res["dynamic_repose_deg"],
            "secondary_torque_nm": analytic_res["mean_torque_nm"],
            "max_overlap_pct": analytic_res["max_overlap_pct"],
            "mesh_edge_dedup_count": 0,
        }
    )

    mesh_specs: Sequence[Tuple[int, bool]] = (
        [(24, True), (48, True), (96, True), (48, False)]
        if quick
        else [(24, True), (48, True), (96, True), (192, True), (48, False)]
    )
    for n_theta, dedup_on in mesh_specs:
        res = measure_drum_case(True, n_theta, dedup_on, BEAD_E, 0.15, n_beads, settle_s, active_s)
        rows.append(
            {
                "case": f"mesh_ntheta_{n_theta}_dedup_{'ON' if dedup_on else 'OFF'}",
                "boundary_type": "triangulated_MeshPart3D",
                "n_theta": n_theta,
                "enable_dedup": dedup_on,
                "metric_name": "dynamic_repose_deg",
                "metric_value": res["dynamic_repose_deg"],
                "secondary_torque_nm": res["mean_torque_nm"],
                "max_overlap_pct": res["max_overlap_pct"],
                "mesh_edge_dedup_count": res["mesh_edge_dedup_count"],
            }
        )
    return rows


def run_benchmark_6_soft_sphere_sensitivity(quick: bool = False) -> List[Dict[str, Any]]:
    """Quantify Young's modulus softening & Rayleigh dt invariance in the 5 mm bead drum."""
    rows: List[Dict[str, Any]] = []
    n_beads = 80 if quick else 120
    settle_s = 0.25 if quick else 0.35
    active_s = 0.60 if quick else 1.00
    e_values = [5.0e6, 2.0e7] if quick else [5.0e6, 2.0e7, 1.0e8]
    dt_fracs = [0.20, 0.10]

    for e_val in e_values:
        for frac in dt_fracs:
            res = measure_drum_case(True, 64, True, e_val, frac, n_beads, settle_s, active_s)
            rows.append(
                {
                    "youngs_modulus_pa": f"{e_val:.1e}",
                    "dt_over_dt_rayleigh": frac,
                    "dt_rayleigh_us": res["dt_rayleigh_us"],
                    "dt_sub_us": res["dt_sub_us"],
                    "particle_count": res["particle_count"],
                    "dynamic_repose_deg": res["dynamic_repose_deg"],
                    "repose_std_deg": res["repose_std_deg"],
                    "mean_torque_nm": res["mean_torque_nm"],
                    "max_overlap_pct": res["max_overlap_pct"],
                }
            )
    return rows



def make_open_preset() -> dem_sim.PresetDefinition:
    """Empty zero-gravity domain (no walls) for free two-sphere collisions."""
    preset = dem_sim.PresetDefinition()
    preset.id = dem_sim.PresetId.CustomMesh
    b = dem_sim.DomainBounds3D()
    b.min_x, b.max_x = -0.5, 0.5
    b.min_y, b.max_y = -0.5, 0.5
    b.min_z, b.max_z = -0.5, 0.5
    preset.bounds = b
    return preset


# (radius [m], density [kg/m^3], Young's modulus [Pa], Poisson ratio)
SphereSpec = Tuple[float, float, float, float]


def configure_particle_types(params: dem_sim.SimParams, specs: Sequence[SphereSpec]) -> dem_sim.SimParams:
    ptypes = list(params.particle_types)
    for idx in range(len(ptypes)):
        if idx < len(specs):
            radius, density, youngs, nu = specs[idx]
            ptypes[idx].enabled = True
            ptypes[idx].base_radius = radius
            ptypes[idx].density = density
            ptypes[idx].youngs_modulus = youngs
            ptypes[idx].poisson_ratio = nu
            ptypes[idx].psd_mode = dem_sim.ParticleDistType.Fixed
        else:
            ptypes[idx].enabled = False
    params.particle_types = ptypes
    return params


def hertz_two_sphere_theory(
    spec1: SphereSpec, spec2: SphereSpec, v_rel: float
) -> Dict[str, float]:
    """Elastic Hertz theory for a head-on two-sphere collision.

    delta_max = [15 m* v_rel^2 / (16 E* sqrt(R*))]^(2/5)
    F_n,max   = (4/3) E* sqrt(R*) delta_max^(3/2)
    t_c       = 2.9432 delta_max / v_rel
    with reduced mass m*, reduced radius R* and effective modulus E*.
    """
    r1, rho1, e1, nu1 = spec1
    r2, rho2, e2, nu2 = spec2
    m1 = (4.0 / 3.0) * math.pi * r1 ** 3 * rho1
    m2 = (4.0 / 3.0) * math.pi * r2 ** 3 * rho2
    m_eff = m1 * m2 / (m1 + m2)
    r_eff = r1 * r2 / (r1 + r2)
    e_star = effective_youngs(e1, nu1, e2, nu2)
    delta_max = ((15.0 * m_eff * v_rel * v_rel) / (16.0 * e_star * math.sqrt(r_eff))) ** 0.4
    fn_max = (4.0 / 3.0) * e_star * math.sqrt(r_eff) * delta_max ** 1.5
    tc = 2.9432 * delta_max / v_rel
    return {
        "m1": m1,
        "m2": m2,
        "m_eff": m_eff,
        "r_eff": r_eff,
        "e_star": e_star,
        "delta_max": delta_max,
        "fn_max": fn_max,
        "tc": tc,
    }


def _run_two_sphere(
    specs: Sequence[SphereSpec],
    vel1: Tuple[float, float],
    vel2: Tuple[float, float],
    restitution: float,
    mu_s: float,
    dt_sub: float,
    tc_theory: float,
) -> Dict[str, Any]:
    """Spawn two spheres just out of contact on the x axis and collide them.

    Centres start on the x axis, so the contact normal is (to within the
    sub-micrometre approach drift) the x direction.  Returns peak overlap,
    peak contact-force magnitude, contact duration, outgoing relative
    velocity, spins and the linear-momentum error.
    """
    params = configure_particle_types(
        make_base_params(
            gravity=0.0,
            restitution=restitution,
            mu_s=mu_s,
            mu_r=0.0,
            dt_sub=dt_sub,
        ),
        specs,
    )
    solver = dem_sim.DEMSolver(make_open_preset(), params, 16)
    r1, r2 = specs[0][0], specs[1][0]
    gap = 2.0e-6
    type2 = 1 if len(specs) > 1 else 0
    solver.spawn_particle(-(r1 + 0.5 * gap), 0.0, 0.0, 0, vel1[0], vel1[1], 0.0)
    solver.spawn_particle(r2 + 0.5 * gap, 0.0, 0.0, type2, vel2[0], vel2[1], 0.0)
    p0 = solver.compute_energy_momentum().linear_momentum

    max_overlap = 0.0
    max_force = 0.0
    contact_steps = 0
    entered = False
    vn_in = vel1[0] - vel2[0]
    max_steps = int((gap / max(abs(vn_in), 1e-9) + 3.0 * tc_theory) / dt_sub) + 100
    for _ in range(max_steps):
        solver.step_substeps(1, dt_sub, params)
        pos = solver.get_positions()
        dist = math.dist(pos[0], pos[1])
        overlap = r1 + r2 - dist
        max_force = max(max_force, float(np.max(solver.get_contact_forces())))
        if overlap > 0.0:
            entered = True
            contact_steps += 1
            max_overlap = max(max_overlap, overlap)
        elif entered:
            break

    vel = solver.get_velocities()
    ang = solver.get_angular_velocities()
    p1 = solver.compute_energy_momentum().linear_momentum
    momentum_err = math.sqrt(
        (p1.x - p0.x) ** 2 + (p1.y - p0.y) ** 2 + (p1.z - p0.z) ** 2
    )
    return {
        "max_overlap": max_overlap,
        "max_force": max_force,
        "tc_sim": contact_steps * dt_sub,
        "v_rel_out": (float(vel[0, 0] - vel[1, 0]), float(vel[0, 1] - vel[1, 1])),
        "omega_z": (float(ang[0, 2]), float(ang[1, 2])),
        "momentum_err": momentum_err,
    }


def _pct_err(sim: float, theory: float) -> float:
    return round(100.0 * (sim - theory) / theory, 4) if theory != 0.0 else 0.0


def run_benchmark_7_two_sphere_collision() -> List[Dict[str, Any]]:
    """Two-sphere collision verification against Hertz / Coulomb theory.

    7A: equal 5 mm beads (R = 2.5 mm, rho = 1100, E = 1e7 Pa), head-on at
        v_rel = 1.0 m/s for e = 0.4 ... 0.999.  delta_max / F_n,max / t_c are
        compared with the *elastic* Hertz solution, so at low e the viscous
        (restitution) damping is expected to reduce delta_max and F_n,max and
        lengthen t_c; e_sim and momentum conservation are the checks there.
    7B: unequal spheres (R1 = 2.5 mm rho = 1100 E = 1e7 Pa;
        R2 = 4.0 mm rho = 2500 E = 2e7 Pa), head-on, e = 0.999 and 0.8.
    7C: equal beads at glass-like stiffness (E = 70 GPa), oblique impact with
        fixed normal relative velocity v_n = 0.5 m/s, e = 0.80, mu_s = 0.30,
        incidence angle theta = 15 ... 80 deg from the contact normal.
        Gross-sliding (Coulomb impulse) theory for two equal spheres:
            v_t,out = v_t,in - mu_s (1 + e) v_n
            |omega| = 5 mu_s (1 + e) v_n / (4 R)
        which applies once the contact slips throughout; at small theta the
        contact sticks / microslips and spin falls below that prediction.
    """
    rows: List[Dict[str, Any]] = []
    bead: SphereSpec = (BEAD_RADIUS, BEAD_DENSITY, BEAD_E, BEAD_NU)

    def head_on_row(subtest: str, specs: Sequence[SphereSpec], v_rel: float, e_target: float) -> Dict[str, Any]:
        theory = hertz_two_sphere_theory(specs[0], specs[1], v_rel)
        dt_sub = theory["tc"] / 2000.0
        m1, m2 = theory["m1"], theory["m2"]
        # Centre-of-mass frame so total momentum starts at (near) zero.
        vel1 = (v_rel * m2 / (m1 + m2), 0.0)
        vel2 = (-v_rel * m1 / (m1 + m2), 0.0)
        res = _run_two_sphere(specs, vel1, vel2, e_target, 0.0, dt_sub, theory["tc"])
        e_sim = -res["v_rel_out"][0] / v_rel
        return {
            "subtest": subtest,
            "e_target": e_target,
            "theta_deg": "",
            "v_rel_in_m_s": v_rel,
            "vn_in_m_s": v_rel,
            "vt_in_m_s": 0.0,
            "delta_max_sim_mm": round(res["max_overlap"] * 1e3, 6),
            "delta_max_hertz_mm": round(theory["delta_max"] * 1e3, 6),
            "delta_err_pct": _pct_err(res["max_overlap"], theory["delta_max"]),
            "fn_max_sim_n": round(res["max_force"], 6),
            "fn_max_hertz_n": round(theory["fn_max"], 6),
            "fn_err_pct": _pct_err(res["max_force"], theory["fn_max"]),
            "tc_sim_us": round(res["tc_sim"] * 1e6, 3),
            "tc_hertz_us": round(theory["tc"] * 1e6, 3),
            "tc_err_pct": _pct_err(res["tc_sim"], theory["tc"]),
            "e_sim": round(e_sim, 6),
            "vt_out_m_s": "",
            "vt_out_gross_theory_m_s": "",
            "omega_sim_rad_s": "",
            "omega_gross_theory_rad_s": "",
            "momentum_err_kg_m_s": f"{res['momentum_err']:.3e}",
            "regime": "head_on",
        }

    # 7A: equal beads, restitution sweep.
    for e_target in [0.4, 0.6, 0.8, 0.95, 0.999]:
        rows.append(head_on_row("7A_equal_head_on", [bead, bead], 1.0, e_target))

    # 7B: unequal mass / radius / stiffness.
    big: SphereSpec = (0.0040, 2500.0, 2.0e7, BEAD_NU)
    for e_target in [0.999, 0.8]:
        rows.append(head_on_row("7B_unequal_head_on", [bead, big], 1.0, e_target))

    # 7C: oblique impact at E = 70 GPa, gross-sliding comparison.
    glass: SphereSpec = (BEAD_RADIUS, BEAD_DENSITY, 70.0e9, BEAD_NU)
    e_val, mu_s, vn = 0.80, 0.30, 0.50
    theory = hertz_two_sphere_theory(glass, glass, vn)
    dt_sub = theory["tc"] / 2000.0
    omega_gross = 5.0 * mu_s * (1.0 + e_val) * vn / (4.0 * BEAD_RADIUS)
    for theta_deg in [15.0, 30.0, 45.0, 60.0, 70.0, 80.0]:
        vt = vn * math.tan(math.radians(theta_deg))
        vel1 = (0.5 * vn, 0.5 * vt)
        vel2 = (-0.5 * vn, -0.5 * vt)
        res = _run_two_sphere([glass, glass], vel1, vel2, e_val, mu_s, dt_sub, theory["tc"])
        vt_out = res["v_rel_out"][1]
        vt_gross = vt - mu_s * (1.0 + e_val) * vn
        omega_sim = 0.5 * (abs(res["omega_z"][0]) + abs(res["omega_z"][1]))
        # Gross sliding once spin reaches the Coulomb-impulse prediction.
        regime = "gross_sliding" if omega_sim >= 0.95 * omega_gross else "sticking_microslip"
        rows.append(
            {
                "subtest": "7C_oblique",
                "e_target": e_val,
                "theta_deg": theta_deg,
                "v_rel_in_m_s": round(math.hypot(vn, vt), 6),
                "vn_in_m_s": vn,
                "vt_in_m_s": round(vt, 6),
                "delta_max_sim_mm": round(res["max_overlap"] * 1e3, 6),
                "delta_max_hertz_mm": round(theory["delta_max"] * 1e3, 6),
                "delta_err_pct": _pct_err(res["max_overlap"], theory["delta_max"]),
                "fn_max_sim_n": "",
                "fn_max_hertz_n": "",
                "fn_err_pct": "",
                "tc_sim_us": round(res["tc_sim"] * 1e6, 3),
                "tc_hertz_us": round(theory["tc"] * 1e6, 3),
                "tc_err_pct": _pct_err(res["tc_sim"], theory["tc"]),
                "e_sim": round(-res["v_rel_out"][0] / vn, 6),
                "vt_out_m_s": round(vt_out, 6),
                "vt_out_gross_theory_m_s": round(vt_gross, 6),
                "omega_sim_rad_s": round(omega_sim, 3),
                "omega_gross_theory_rad_s": round(omega_gross, 3),
                "momentum_err_kg_m_s": f"{res['momentum_err']:.3e}",
                "regime": regime,
            }
        )
    return rows


def write_markdown_report(
    out_dir: Path,
    b1: List[Dict[str, Any]],
    b2: List[Dict[str, Any]],
    b3: List[Dict[str, Any]],
    b4: List[Dict[str, Any]],
    b5: List[Dict[str, Any]],
    b6: List[Dict[str, Any]],
    b7: List[Dict[str, Any]],
    elapsed_s: float,
) -> None:
    lines: List[str] = [
        "# Phase 1 DEM Verification & Benchmark Report",
        "",
        f"- Reference particle: **5 mm plastic bead** ($R = {BEAD_RADIUS*1e3:.2f}\\text{{ mm}}$, $\\rho = {BEAD_DENSITY:.0f}\\text{{ kg/m}}^3$, $E = {BEAD_E:.1e}\\text{{ Pa}}$, $\\nu = {BEAD_NU}$)",
        f"- Contact model: Hertz-Mindlin + Type C elastic-plastic rolling resistance",
        f"- Numerical safeguards: `enable_kn_cap = False`, `enable_depenetration = False`",
        f"- Wall-clock execution time: `{elapsed_s:.2f} s`",
        "",
        "## 1. Hertz-Mindlin Normal Impact (`01_normal_impact.csv`)",
        "",
        "| $e_{\\text{target}}$ | $e_{\\text{sim}}$ | Rel Err | $\\delta_{\\max,\\text{sim}}$ (mm) | $\\delta_{\\max,\\text{Hertz}}$ (mm) | $t_{c,\\text{sim}}$ (us) | $t_{c,\\text{Hertz}}$ (us) |",
        "|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for r in b1:
        lines.append(
            f"| {r['e_target']} | {r['e_sim']:.4f} | {r['e_rel_err']*100:.3f}% | {r['delta_max_sim_mm']:.4f} | {r['delta_max_hertz_mm']:.4f} | {r['tc_sim_us']:.1f} | {r['tc_hertz_us']:.1f} |"
        )

    lines.extend(
        [
            "",
            "## 2. Oblique Impact (`02_oblique_impact.csv`)",
            "",
            "| $\\theta$ (deg) | $v_{x,\\text{in}}$ (m/s) | $v_{x,\\text{out}}$ (m/s) | $\\omega_{\\text{out}}$ (rad/s) | $\\omega_{\\text{slide,theory}}$ (rad/s) | $\\omega/\\omega_{\\text{slide}}$ | Regime |",
            "|---:|---:|---:|---:|---:|---:|:---|",
        ]
    )
    for r in b2:
        lines.append(
            f"| {r['theta_deg']:.0f} | {r['vx_in_m_s']:.4f} | {r['vx_out_m_s']:.4f} | {r['omega_out_rad_s']:.2f} | {r['omega_slide_theory_rad_s']:.2f} | {r['omega_to_slide_ratio']:.4f} | {r['regime']} |"
        )

    lines.extend(
        [
            "",
            "## 3. Inclined Plane Sliding & Type C Rolling Resistance (`03_incline_and_rolling.csv`)",
            "",
            "| Subtest | Case | Simulated | Theory | Rel Err (%) | Unit |",
            "|:---|:---|---:|---:|---:|:---|",
        ]
    )
    for r in b3:
        lines.append(
            f"| {r['subtest']} | `{r['param_label']}` | {r['sim_value']} | {r['theory_value']} | {r['rel_err_pct']:.2f}% | {r['unit']} |"
        )

    lines.extend(
        [
            "",
            "## 4. Velocity Verlet Timestep Convergence (`04_timestep_convergence.csv`)",
            "",
            "| $\\Delta t / \\Delta t_R$ | $\\Delta t_{\\text{sub}}$ (us) | Energy Err vs Ref (J) | Observed Order $p$ |",
            "|---:|---:|---:|---:|",
        ]
    )
    for r in b4:
        lines.append(
            f"| {r['dt_over_dt_rayleigh']} | {r['dt_sub_us']:.3f} | {r['energy_err_vs_ref_j']} | {r['convergence_order_p']} |"
        )

    lines.extend(
        [
            "",
            "## 5. Rotating CAD Mesh & Shared-Edge Deduplication (`05_rotating_mesh_verification.csv`)",
            "",
            "| Case | Boundary | $N_\\theta$ | Dedup | Primary Metric | Value | Mean Torque (N·m) | Max Overlap (%) | Dedup Count |",
            "|:---|:---|---:|:---:|:---|---:|---:|---:|---:|",
        ]
    )
    for r in b5:
        lines.append(
            f"| `{r['case']}` | {r['boundary_type']} | {r['n_theta']} | {r['enable_dedup']} | {r['metric_name']} | {r['metric_value']} | {r['secondary_torque_nm']} | {r['max_overlap_pct']} | {r['mesh_edge_dedup_count']} |"
        )

    lines.extend(
        [
            "",
            "## 6. Soft-Sphere Modulus & Timestep Sensitivity (`06_soft_sphere_sensitivity.csv`)",
            "",
            "| $E$ (Pa) | $\\Delta t / \\Delta t_R$ | $\\Delta t_{\\text{sub}}$ (us) | Dynamic Repose (deg) | Mean Torque (N·m) | Max Overlap (%) |",
            "|---:|---:|---:|---:|---:|---:|",
        ]
    )
    for r in b6:
        lines.append(
            f"| {r['youngs_modulus_pa']} | {r['dt_over_dt_rayleigh']} | {r['dt_sub_us']} | {r['dynamic_repose_deg']} ± {r['repose_std_deg']} | {r['mean_torque_nm']} | {r['max_overlap_pct']} |"
        )

    lines.extend(
        [
            "",
            "## 7. Two-Sphere Collision (`07_two_sphere_collision.csv`)",
            "",
            "### 7A/7B Head-on collision vs elastic Hertz theory",
            "",
            "| Subtest | $e_{\\text{target}}$ | $e_{\\text{sim}}$ | $\\delta_{\\max,\\text{sim}}$ (mm) | $\\delta_{\\max,\\text{Hertz}}$ (mm) | $\\delta$ Err | $F_{n,\\max,\\text{sim}}$ (N) | $F_{n,\\max,\\text{Hertz}}$ (N) | $F_n$ Err | $t_{c,\\text{sim}}$ (us) | $t_{c,\\text{Hertz}}$ (us) | $t_c$ Err | $|\\Delta p|$ (kg·m/s) |",
            "|:---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
        ]
    )
    for r in b7:
        if r["subtest"] == "7C_oblique":
            continue
        lines.append(
            f"| {r['subtest']} | {r['e_target']} | {r['e_sim']:.4f} | {r['delta_max_sim_mm']:.4f} | {r['delta_max_hertz_mm']:.4f} | {r['delta_err_pct']:+.2f}% | {r['fn_max_sim_n']:.4f} | {r['fn_max_hertz_n']:.4f} | {r['fn_err_pct']:+.2f}% | {r['tc_sim_us']:.1f} | {r['tc_hertz_us']:.1f} | {r['tc_err_pct']:+.2f}% | {r['momentum_err_kg_m_s']} |"
        )
    lines.extend(
        [
            "",
            "Note: $\\delta_{\\max}$ / $F_{n,\\max}$ / $t_c$ theory values are the *elastic* Hertz solution. "
            "At low restitution the viscous damping that produces $e < 1$ necessarily reduces peak overlap and "
            "peak force and lengthens contact, so growing deviation from the elastic values as $e$ decreases is "
            "expected model behaviour, not an error; $e_{\\text{sim}}$ and momentum conservation are the checks there.",
            "",
            "### 7C Oblique collision vs gross-sliding Coulomb theory ($E = 70$ GPa, $e = 0.80$, $\\mu_s = 0.30$, $v_n = 0.5$ m/s)",
            "",
            "| $\\theta$ (deg) | $v_{t,\\text{in}}$ (m/s) | $v_{t,\\text{out}}$ (m/s) | $v_{t,\\text{out,gross}}$ (m/s) | $\\omega_{\\text{sim}}$ (rad/s) | $\\omega_{\\text{gross}}$ (rad/s) | $e_{n,\\text{sim}}$ | Regime |",
            "|---:|---:|---:|---:|---:|---:|---:|:---|",
        ]
    )
    for r in b7:
        if r["subtest"] != "7C_oblique":
            continue
        lines.append(
            f"| {r['theta_deg']:.0f} | {r['vt_in_m_s']:.4f} | {r['vt_out_m_s']:.4f} | {r['vt_out_gross_theory_m_s']:.4f} | {r['omega_sim_rad_s']:.2f} | {r['omega_gross_theory_rad_s']:.2f} | {r['e_sim']:.4f} | {r['regime']} |"
        )

    with open(out_dir / "verification_report.md", "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")


def run_suite(out_dir: Path, quick: bool = False) -> Dict[str, List[Dict[str, Any]]]:
    out_dir.mkdir(parents=True, exist_ok=True)
    t0 = time.monotonic()
    b1 = run_benchmark_1_normal_impact()
    b2 = run_benchmark_2_oblique_impact()
    b3 = run_benchmark_3_incline_and_rolling()
    b4 = run_benchmark_4_timestep_convergence()
    b5 = run_benchmark_5_rotating_mesh(quick=quick)
    b6 = run_benchmark_6_soft_sphere_sensitivity(quick=quick)
    b7 = run_benchmark_7_two_sphere_collision()
    elapsed = time.monotonic() - t0

    write_csv(out_dir / "01_normal_impact.csv", b1)
    write_csv(out_dir / "02_oblique_impact.csv", b2)
    write_csv(out_dir / "03_incline_and_rolling.csv", b3)
    write_csv(out_dir / "04_timestep_convergence.csv", b4)
    write_csv(out_dir / "05_rotating_mesh_verification.csv", b5)
    write_csv(out_dir / "06_soft_sphere_sensitivity.csv", b6)
    write_csv(out_dir / "07_two_sphere_collision.csv", b7)
    write_markdown_report(out_dir, b1, b2, b3, b4, b5, b6, b7, elapsed)

    return {
        "b1": b1,
        "b2": b2,
        "b3": b3,
        "b4": b4,
        "b5": b5,
        "b6": b6,
        "b7": b7,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Run Phase 1 DEM Verification Suite")
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=Path(__file__).resolve().parent / "output",
        help="Directory for CSVs and verification_report.md",
    )
    parser.add_argument("--quick", action="store_true", help="Run reduced-size drum benchmarks for CI")
    args = parser.parse_args()
    run_suite(args.out_dir, quick=args.quick)
    print(f"Verification suite completed. Report written to {args.out_dir / 'verification_report.md'}")


if __name__ == "__main__":
    main()
