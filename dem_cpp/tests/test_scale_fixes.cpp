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
  auto run_settling = [](double ke_tol_override) {
    auto params = make_params(0.003);
    params.settling.enabled = true;
    params.settling.min_settling_time_s = 0.01;
    params.settling.max_settling_time_s = 1.0;
    params.settling.velocity_threshold_m_s = 0.015;
    params.settling.ke_per_particle_tol_j = ke_tol_override;
    params.settling.settling_air_drag = 2.0;
    dem::DEMSolver solver(make_preset(0.09), params);
    // phi6mm, initial speed 0.03 m/s: above v_thr, below legacy 1e-7 J KE tol.
    solver.spawn_particle(0.0, 0.0, 0.0, 0, 0.03, 0.0, 0.0);
    double elapsed = 0.0;
    while (solver.phase() == dem::SolverPhase::Settling && elapsed < 1.0) {
      solver.step(0.01, params);
      elapsed += 0.01;
    }
    return elapsed;
  };
  EXPECT_GT(run_settling(0.0), run_settling(1e-7));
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
