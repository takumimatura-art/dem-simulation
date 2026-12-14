"""Research batch runner for dt-convergence studies, RPM sweeps, CSV, and ParaView VTP output."""

from __future__ import annotations

import csv
import math
import os
from typing import Any, Dict, List, Optional, Sequence

import dem_sim


def run_with_history(
    solver: dem_sim.DEMSolver,
    params: dem_sim.SimParams,
    total_time_s: float,
    sample_dt_s: float = 0.05,
    vtk_dir: str | None = None,
    vtk_every_n_samples: int = 2,
    axial_config: Optional[Dict[str, Any]] = None,
) -> List[dict]:
    """Runs simulation for `total_time_s` at fixed `sample_dt_s` logging all 4-way & energy metrics."""
    if vtk_dir:
        os.makedirs(vtk_dir, exist_ok=True)

    rows: List[dict] = []
    n_samples = max(1, int(math.ceil(total_time_s / sample_dt_s)))
    for step_idx in range(n_samples):
        st = solver.step(sample_dt_s, params)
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
            "gate_net_mass_rate_kg_s": st.gate_net_mass_rate,
            "gate_backflow_ratio": st.gate_backflow_ratio,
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
            "translational_ke_J": em.translational_ke,
            "rotational_ke_J": em.rotational_ke,
        }
        for z in st.zones:
            prefix = z.id.replace(" ", "_")
            row[f"{prefix}_inside_count"] = z.inside_count
            row[f"{prefix}_packing_fraction"] = z.packing_fraction
            row[f"{prefix}_self_sealed"] = int(z.is_self_sealed)
            row[f"{prefix}_ergun_dp_Pa"] = z.ergun_pressure_drop_pa
        if axial_config is not None:
            ax_map = {
                "x": dem_sim.GateAxis.X,
                "y": dem_sim.GateAxis.Y,
                "z": dem_sim.GateAxis.Z,
            }
            raw_ax = axial_config.get("axis", dem_sim.GateAxis.Z)
            ax_enum = ax_map.get(raw_ax.lower(), dem_sim.GateAxis.Z) if isinstance(raw_ax, str) else raw_ax
            snap = solver.compute_axial_distribution(
                axis=ax_enum,
                num_bins=int(axial_config.get("num_bins", 5)),
                axis_min_m=float(axial_config.get("axis_min_m", 0.0)),
                axis_max_m=float(axial_config.get("axis_max_m", 0.0)),
                dead_end_length_m=float(axial_config.get("dead_end_length_m", 0.0)),
                dead_end_is_max=bool(axial_config.get("dead_end_is_max", True)),
                dead_end_volume_m3=float(axial_config.get("dead_end_volume_m3", 0.0)),
                split_coord_m=float(axial_config.get("split_coord_m", 0.0)),
            )
            row["axial_left_count"] = snap.left_count
            row["axial_right_count"] = snap.right_count
            row["axial_right_to_left_ratio"] = snap.right_to_left_ratio
            row["dead_end_count"] = snap.dead_end_count
            row["dead_end_mass_kg"] = snap.dead_end_mass_kg
            row["dead_end_mass_fraction"] = snap.dead_end_mass_fraction
            row["dead_end_packing_fraction"] = snap.dead_end_packing_fraction
            for b in snap.bins:
                row[f"axial_bin_{b.bin_index}_count"] = b.count
                row[f"axial_bin_{b.bin_index}_mass_kg"] = b.mass_kg
        rows.append(row)

        if vtk_dir and (step_idx % max(1, vtk_every_n_samples) == 0):
            frame_id = step_idx // max(1, vtk_every_n_samples)
            solver.export_particles_vtp(os.path.join(vtk_dir, f"particles_{frame_id:05d}.vtp"))
            solver.export_mesh_vtp(os.path.join(vtk_dir, f"mesh_{frame_id:05d}.vtp"))
    return rows


def export_axial_distribution_csv(snap: dem_sim.AxialDistributionSnapshot, out_csv: str) -> None:
    fieldnames = [
        "bin_index",
        "range_min_m",
        "range_max_m",
        "count",
        "mass_kg",
        "count_fraction",
        "mass_fraction",
    ]
    with open(out_csv, "w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for b in snap.bins:
            writer.writerow(
                {
                    "bin_index": b.bin_index,
                    "range_min_m": f"{b.range_min_m:.6f}",
                    "range_max_m": f"{b.range_max_m:.6f}",
                    "count": b.count,
                    "mass_kg": f"{b.mass_kg:.6f}",
                    "count_fraction": f"{b.count_fraction:.6f}",
                    "mass_fraction": f"{b.mass_fraction:.6f}",
                }
            )


def export_rows_csv(rows: Sequence[Dict[str, object]], out_csv: str) -> None:
    if not rows:
        return
    fieldnames = list(rows[0].keys())
    with open(out_csv, "w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)


def export_revolutions_csv(records: Sequence[dem_sim.RevolutionRecord], out_csv: str) -> None:
    fieldnames = [
        "rev_index",
        "sim_time_start_s",
        "sim_time_end_s",
        "omega_rad_s",
        "rpm",
        "froude_number",
        "gate_fwd_count",
        "gate_bwd_count",
        "gate_net_count",
        "gate_fwd_mass_kg",
        "gate_bwd_mass_kg",
        "gate_net_mass_kg",
        "right_to_mech_count",
        "mech_to_left_count",
        "left_to_mech_count",
        "mech_to_right_count",
        "right_to_mech_mass_kg",
        "mech_to_left_mass_kg",
        "left_to_mech_mass_kg",
        "mech_to_right_mass_kg",
        "mean_wall_torque_nm",
        "mean_wall_power_w",
        "mean_mech_packing_fraction",
    ]
    with open(out_csv, "w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for r in records:
            writer.writerow(
                {
                    "rev_index": r.rev_index,
                    "sim_time_start_s": f"{r.sim_time_start:.6f}",
                    "sim_time_end_s": f"{r.sim_time_end:.6f}",
                    "omega_rad_s": f"{r.omega_rad_s:.6f}",
                    "rpm": f"{r.rpm:.4f}",
                    "froude_number": f"{r.froude_number:.6f}",
                    "gate_fwd_count": r.gate_forward_count,
                    "gate_bwd_count": r.gate_backward_count,
                    "gate_net_count": r.gate_net_count,
                    "gate_fwd_mass_kg": f"{r.gate_forward_mass_kg:.6f}",
                    "gate_bwd_mass_kg": f"{r.gate_backward_mass_kg:.6f}",
                    "gate_net_mass_kg": f"{r.gate_net_mass_kg:.6f}",
                    "right_to_mech_count": r.right_to_mech_count,
                    "mech_to_left_count": r.mech_to_left_count,
                    "left_to_mech_count": r.left_to_mech_count,
                    "mech_to_right_count": r.mech_to_right_count,
                    "right_to_mech_mass_kg": f"{r.right_to_mech_mass_kg:.6f}",
                    "mech_to_left_mass_kg": f"{r.mech_to_left_mass_kg:.6f}",
                    "left_to_mech_mass_kg": f"{r.left_to_mech_mass_kg:.6f}",
                    "mech_to_right_mass_kg": f"{r.mech_to_right_mass_kg:.6f}",
                    "mean_wall_torque_nm": f"{r.mean_wall_torque_nm:.6f}",
                    "mean_wall_power_w": f"{r.mean_wall_power_w:.6f}",
                    "mean_mech_packing_fraction": f"{r.mean_mech_packing_fraction:.6f}",
                }
            )


def run_dt_convergence_study(
    preset: dem_sim.PresetDefinition,
    base_params: dem_sim.SimParams,
    dt_values_s: Sequence[float],
    total_time_s: float = 0.5,
) -> List[dict]:
    """Runs identical initial condition across multiple fixed dt_sub values for convergence checks."""
    results: List[dict] = []
    for dt_sub in dt_values_s:
        p = dem_sim.SimParams()
        # Copy base parameters deterministically
        for attr in (
            "preset_id", "gravity", "air_drag", "contact_model", "rolling_model",
            "max_substeps", "enable_kn_cap", "enable_depenetration", "inflow_rate",
            "drum_speed", "mesh_motion_mode", "mesh_motion_speed", "mesh_vibration_amp",
            "initial_rotation_angle_deg",
            "seed", "enable_openmp", "num_threads", "particle_types", "interaction_matrix"
        ):
            setattr(p, attr, getattr(base_params, attr))
        p.fixed_dt_sub = float(dt_sub)
        p.max_substeps = max(2000, int(math.ceil(total_time_s / dt_sub)) + 10)

        solver = dem_sim.DEMSolver(preset, p)
        n_steps = int(round(total_time_s / dt_sub))
        st = solver.step_substeps(n_steps, dt_sub, p)
        em = solver.compute_energy_momentum()
        results.append(
            {
                "dt_sub_s": dt_sub,
                "sim_time_s": st.sim_time,
                "net_mass_kg": st.four_way.net_right_to_left_mass_kg,
                "gate_net_mass_kg": st.gate_net_mass_kg,
                "max_overlap_ratio": st.diagnostics.max_overlap_ratio,
                "total_energy_J": em.total_mechanical_energy,
                "wall_torque_axis_Nm": st.wall_torque_axis,
            }
        )
    return results
