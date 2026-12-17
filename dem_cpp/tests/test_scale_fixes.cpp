#include "dem/solver.hpp"

#include <gtest/gtest.h>

namespace {

dem::PresetDefinition make_preset(double half_extent) {
  dem::PresetDefinition p;
  p.id = dem::PresetId::CustomMesh;
  p.bounds = {-half_extent, half_extent, -half_extent, half_extent, -half_extent, half_extent};
  return p;
}

dem::SimParams make_params(double radius) {
  dem::SimParams params;
  params.gravity = 0.0;
  params.air_drag = 0.0;
  params.particle_types[0].base_radius = radius;
  params.particle_types[0].density = 1200.0;
  params.particle_types[0].youngs_modulus = 1.0e8;  // E=100 MPa
  params.particle_types[0].poisson_ratio = 0.3;
  return params;
}

}  // namespace

TEST(ScaleFixTest, MaxSubstepsHitSetsDiagnosticsFlagAndCounter) {
  auto params = make_params(0.003);
  params.max_substeps = 10;
  dem::DEMSolver solver(make_preset(0.09), params);
  ASSERT_TRUE(solver.spawn_particle(0.0, 0.0, 0.0, 0));
  const double frame_dt = 0.02;
  const auto st = solver.step(frame_dt, params);
  EXPECT_TRUE(st.diagnostics.max_substeps_hit);
  EXPECT_EQ(st.diagnostics.max_substeps_hit_count, 1);
  EXPECT_LT(st.sim_time, frame_dt);
}

TEST(ScaleFixTest, SettlingUsesMassProportionalKeAndLogicalAnd) {
  auto run_settling = [](double ke_tol_override, double vx0, double wz0,
                         bool wait_for_spawners, bool add_heavy_fixed) {
    auto params = make_params(0.003);
    params.particle_types[1].enabled = true;
    params.particle_types[1].base_radius = 0.010;  // ~37x heavier than type 0
    params.particle_types[1].density = 1200.0;
    params.settling.enabled = true;
    params.settling.wait_for_spawners = wait_for_spawners;
    params.settling.min_settling_time_s = 0.01;
    params.settling.max_settling_time_s = 1.0;
    params.settling.velocity_threshold_m_s = 0.015;
    params.settling.ke_per_particle_tol_j = ke_tol_override;
    params.settling.settling_air_drag = 2.0;
    dem::DEMSolver solver(make_preset(0.09), params);
    solver.spawn_particle(0.0, 0.0, 0.0, 0, vx0, 0.0, 0.0, 0.0, 0.0, wz0);
    if (add_heavy_fixed) {
      for (int k = 0; k < 5; ++k) {
        solver.spawn_particle(-0.04 + 0.02 * k, -0.05, 0.0, 1,
                              0.0, 0.0, 0.0, 0.0, 0.0, 0.0, -1.0, true);
      }
    }
    double elapsed = 0.0;
    while (solver.phase() == dem::SolverPhase::Settling && elapsed < 1.0) {
      solver.step(0.01, params);
      elapsed += 0.01;
    }
    return elapsed;
  };

  for (bool wait_spawners : {false, true}) {
    // 1. Translational-only (vx=0.03 m/s > v_thr=0.015, initial KE ~6.1e-8 J < 1e-7 J):
    //    Logical AND prevents premature exit at 0.01 s; both auto mass-proportional KE
    //    (0.5*m*v_thr^2) and loose 1e-7 J converge when v decays to v_thr (~0.35 s).
    const double t_auto_trans = run_settling(0.0, 0.03, 0.0, wait_spawners, false);
    const double t_legacy_trans = run_settling(1e-7, 0.03, 0.0, wait_spawners, false);
    EXPECT_GT(t_legacy_trans, 0.30);
    EXPECT_LT(t_legacy_trans, 0.50);
    EXPECT_NEAR(t_auto_trans, t_legacy_trans, 0.02);

    // 2. Pure spin (vx=0 <= v_thr, wz=20 rad/s -> rotational KE ~9.8e-8 J > 0.5*m*v_thr^2 ~1.5e-8 J):
    //    Auto mass-proportional KE holds settling until spin decays (~0.47 s < 1.0 s timeout),
    //    whereas loose 1e-6 J exits immediately at min_settling_time_s (0.01 s).
    const double t_auto_spin = run_settling(0.0, 0.0, 20.0, wait_spawners, false);
    const double t_loose_spin = run_settling(1e-6, 0.0, 20.0, wait_spawners, false);
    EXPECT_LE(t_loose_spin, 0.02);
    EXPECT_GT(t_auto_spin, 0.35);
    EXPECT_LT(t_auto_spin, 0.65);

    // 3. Heavy fixed particles must be excluded from sum_mass / v_rms / mean_ke so
    //    they do not inflate mean_mass or dilute v_rms.
    const double t_auto_spin_with_fixed = run_settling(0.0, 0.0, 20.0, wait_spawners, true);
    EXPECT_NEAR(t_auto_spin_with_fixed, t_auto_spin, 0.02);
  }
}

TEST(ScaleFixTest, BoundMarginScalesWithBoundsAndMatchesLegacyAt7p2) {
  {
    auto params = make_params(0.003);
    dem::DEMSolver solver(make_preset(0.09), params);
    solver.spawn_particle(0.17, 0.0, 0.0, 0);  // within 0.09 + 0.09 margin
    solver.spawn_particle(0.20, 0.0, 0.0, 0);  // beyond -> removed
    solver.step(1e-4, params);
    EXPECT_EQ(solver.get_stats().particle_count, 1);
  }
  {
    auto params = make_params(0.1);
    dem::DEMSolver solver(make_preset(3.6), params);
    solver.spawn_particle(4.09, 0.0, 0.0, 0);  // within 3.6 + 0.5 legacy margin
    solver.spawn_particle(4.11, 0.0, 0.0, 0);  // beyond -> removed
    solver.step(1e-4, params);
    EXPECT_EQ(solver.get_stats().particle_count, 1);
  }
}
