"""Ready-to-run graduation research demo using pre2_optimized.demsim.json or built-in presets.

Usage:
  python3 dem_cpp/examples/run_research_demo.py
  python3 dem_cpp/examples/run_research_demo.py --project pre2_optimized.demsim.json --time 5.0 --omega 2.0
"""

from __future__ import annotations

import argparse
import os
import sys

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
from project_loader import load_project_json  # noqa: E402
from run_study import export_revolutions_csv, export_rows_csv, run_with_history  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="Run C++20/OpenMP DEM study on self-sealing mechanism.")
    parser.add_argument(
        "--project",
        default=os.path.join(REPO_ROOT, "pre2_optimized.demsim.json"),
        help="Path to Web-exported .demsim.json / project.json",
    )
    parser.add_argument("--time", type=float, default=3.0, help="Simulation duration [s]")
    parser.add_argument("--dt", type=float, default=1.0e-4, help="Fixed substep dt_sub [s]")
    parser.add_argument("--omega", type=float, default=None, help="Override rotation angular speed [rad/s]")
    parser.add_argument("--gravity", type=float, default=9.80665, help="Gravity [m/s^2]")
    parser.add_argument("--density", type=float, default=1150.0, help="Particle density [kg/m^3]")
    parser.add_argument("--out", default=os.path.join(CPP_DIR, "output"), help="Output directory")
    args = parser.parse_args()

    if os.path.exists(args.project):
        print(f"Loading project: {args.project}")
        preset, params = load_project_json(args.project, density_override_kg_m3=args.density)
    else:
        print("Project file not found; falling back to RotaryKiln preset.")
        preset = dem_sim.get_preset(dem_sim.PresetId.RotaryKiln)
        params = dem_sim.SimParams()
        params.preset_id = dem_sim.PresetId.RotaryKiln

    params.gravity = args.gravity
    params.contact_model = dem_sim.ContactModel.HertzMindlin
    params.rolling_model = dem_sim.RollingModel.TypeCElasticPlastic
    params.fixed_dt_sub = args.dt
    params.max_substeps = 5000
    params.enable_openmp = True
    if args.omega is not None:
        if params.preset_id == dem_sim.PresetId.CustomMesh:
            params.mesh_motion_speed = args.omega
        else:
            params.drum_speed = args.omega

    solver = dem_sim.DEMSolver(preset, params)
    vtk_dir = os.path.join(args.out, "vtk")
    os.makedirs(args.out, exist_ok=True)

    print(
        f"Running {args.time:.2f}s (fixed dt_sub={params.fixed_dt_sub:.2e}s, "
        f"g={params.gravity:.3f} m/s^2, rho={params.particle_types[0].density:.0f} kg/m^3, "
        f"omega={params.mesh_motion_speed if params.preset_id == dem_sim.PresetId.CustomMesh else params.drum_speed:.2f} rad/s)..."
    )
    rows = run_with_history(
        solver,
        params,
        total_time_s=args.time,
        sample_dt_s=0.05,
        vtk_dir=vtk_dir,
        vtk_every_n_samples=2,
    )

    history_csv = os.path.join(args.out, "history.csv")
    rev_csv = os.path.join(args.out, "revolutions.csv")
    export_rows_csv(rows, history_csv)
    revs = solver.get_revolution_records()
    export_revolutions_csv(revs, rev_csv)

    st = solver.get_stats()
    fw = st.four_way
    em = solver.compute_energy_momentum()

    print("\n=== Simulation Summary ===")
    print(f"Sim Time          : {st.sim_time:.3f} s  (Revs: {st.completed_revolutions}, Angle: {st.total_rotation_angle_rad:.2f} rad)")
    print(f"Active Particles  : {st.particle_count}")
    print(f"Max Overlap Ratio : {st.diagnostics.max_overlap_ratio * 100:.2f} %  (Overflows: {st.diagnostics.particle_pair_overflows}/{st.diagnostics.mesh_pair_overflows})")
    print(f"Wall Torque / Pwr : {st.wall_torque_axis:.4f} N*m  /  {st.wall_power_w:.4f} W  (Fr={st.froude_number:.4f})")
    print(f"Total Mech Energy : {em.total_mechanical_energy:.4f} J")
    print("\n=== 4-Way Self-Sealing Transport ===")
    print(f"Right -> Mech     : {fw.right_to_mech_count:5d} particles  ({fw.right_to_mech_mass_kg:.4f} kg)")
    print(f"Mech  -> Left     : {fw.mech_to_left_count:5d} particles  ({fw.mech_to_left_mass_kg:.4f} kg)")
    print(f"Left  -> Mech     : {fw.left_to_mech_count:5d} particles  ({fw.left_to_mech_mass_kg:.4f} kg)")
    print(f"Mech  -> Right    : {fw.mech_to_right_count:5d} particles  ({fw.mech_to_right_mass_kg:.4f} kg)")
    print(f"Net (R -> L)      : {fw.net_right_to_left_count:5d} particles  ({fw.net_right_to_left_mass_kg:.4f} kg)")
    print(f"Round-trip / Back : {fw.round_trip_particles} unique round-trip particles / {fw.carry_back_count} carry-back events")
    print("\n=== Zones ===")
    for z in st.zones:
        print(
            f"  {z.label:32s}: inside={z.inside_count:4d}, phi={z.packing_fraction:.3f}, "
            f"sealed={z.is_self_sealed}, Ergun_dP={z.ergun_pressure_drop_pa:.1f} Pa, meanRTD={z.mean_rtd_s:.2f}s"
        )

    # Generate diagnostic plot
    t_vals = [r["sim_time_s"] for r in rows]
    fig, axes = plt.subplots(3, 1, figsize=(9, 8), sharex=True)

    axes[0].plot(t_vals, [r["right_to_mech_mass_kg"] for r in rows], label="Right -> Mech")
    axes[0].plot(t_vals, [r["mech_to_left_mass_kg"] for r in rows], label="Mech -> Left")
    axes[0].plot(t_vals, [r["left_to_mech_mass_kg"] for r in rows], label="Left -> Mech")
    axes[0].plot(t_vals, [r["mech_to_right_mass_kg"] for r in rows], label="Mech -> Right")
    axes[0].plot(t_vals, [r["net_right_to_left_mass_kg"] for r in rows], "--", color="black", label="Net (R->L)")
    axes[0].set_ylabel("Cumulative Mass [kg]")
    axes[0].set_title("4-Way Self-Sealing Transport & Mechanism Metrics")
    axes[0].legend(loc="upper left", ncol=3, fontsize=8)
    axes[0].grid(True, alpha=0.3)

    for z in st.zones:
        pcol = f"{z.id.replace(' ', '_')}_packing_fraction"
        axes[1].plot(t_vals, [r[pcol] for r in rows], label=z.label)
    axes[1].axhline(0.35, color="red", linestyle=":", label="Self-seal threshold (0.35)")
    axes[1].set_ylabel("Packing Fraction phi [-]")
    axes[1].legend(loc="upper left", fontsize=8)
    axes[1].grid(True, alpha=0.3)

    axes[2].plot(t_vals, [r["wall_torque_axis_Nm"] for r in rows], color="tab:purple", label="Drive Torque [N*m]")
    axes[2].set_xlabel("Simulation Time [s]")
    axes[2].set_ylabel("Torque [N*m]")
    axes[2].legend(loc="upper left", fontsize=8)
    axes[2].grid(True, alpha=0.3)

    plot_path = os.path.join(args.out, "transport_plot.png")
    fig.tight_layout()
    fig.savefig(plot_path, dpi=150)
    plt.close(fig)

    print(f"\nOutputs saved to:")
    print(f"  Time-series CSV : {history_csv}")
    print(f"  Per-rev CSV     : {rev_csv}")
    print(f"  ParaView VTP    : {vtk_dir}")
    print(f"  Summary Plot    : {plot_path}")


if __name__ == "__main__":
    main()
