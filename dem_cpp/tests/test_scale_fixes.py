import os
import sys
import time

BUILD_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "build"))
SERVER_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "server"))
for d in (BUILD_DIR, SERVER_DIR):
    if d not in sys.path:
        sys.path.insert(0, d)

import dem_sim  # noqa: E402
from app import SimulationManager  # noqa: E402


def test_execute_solver_segment_reaches_target_time_with_max_substeps_hit():
    """E=100MPa, r=3mm: even when max_substeps caps each step, sim_time reaches target."""
    preset = dem_sim.PresetDefinition()
    preset.bounds.min_x, preset.bounds.max_x = -0.09, 0.09
    preset.bounds.min_y, preset.bounds.max_y = -0.09, 0.09
    preset.bounds.min_z, preset.bounds.max_z = -0.09, 0.09

    params = dem_sim.SimParams()
    params.gravity = 0.0
    params.particle_types[0].youngs_modulus = 1.0e8
    params.particle_types[0].density = 1200.0
    params.particle_types[0].poisson_ratio = 0.3
    params.particle_types[0].base_radius = 0.003
    params.max_substeps = 50  # force cap hits

    solver = dem_sim.DEMSolver(preset, params)
    for idx, r in enumerate([0.0024, 0.0030, 0.0036]):
        solver.spawn_particle(idx * 0.01, 0.0, 0.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, r)

    mgr = SimulationManager()
    target_s = 0.02
    mgr._execute_solver_segment(
        solver=solver,
        params=params,
        segment_time_s=target_s,
        step_dt_s=0.01,
        progress_hz=10.0,
        max_render_particles=1000,
        wall_start=time.monotonic(),
        progress_base=0.0,
        progress_span=1.0,
    )

    st = solver.get_stats()
    assert st.sim_time >= target_s - 1e-6
    assert st.diagnostics.max_substeps_hit_count > 0
