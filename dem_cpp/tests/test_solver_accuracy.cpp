#include "dem/presets.hpp"
#include "dem/solver.hpp"

#include <gtest/gtest.h>
#include <cmath>

TEST(SolverAccuracyTest, OutOfBoundsRemovalDoesNotResetSurvivingPairContactHistory) {
  dem::PresetDefinition p;
  p.bounds = {-0.5, 0.5, -0.5, 0.5, -0.5, 0.5};
  p.quads.push_back({{0, 0, 0}, {1, 0, 0}, {0, 0, 1}, {0, 1, 0}, 0.4, 0.4, false});

  dem::SimParams params;
  params.gravity = 9.80665;
  params.contact_model = dem::ContactModel::HertzMindlin;
  params.rolling_model = dem::RollingModel::TypeCElasticPlastic;
  params.fixed_dt_sub = 2.0e-5;
  params.particle_types[0].base_radius = 0.015;
  params.particle_types[0].density = 1200.0;
  params.interaction_matrix.wall_pairs[0].sliding_friction = 0.7;

  // Baseline solver with 1 resting particle on floor pushed slightly laterally without sliding
  dem::DEMSolver base_solver(p, params);
  base_solver.spawn_particle(0.0, 0.0145, 0.0, 0, 0.02, 0.0, 0.0);

  // Test solver with same particle PLUS a second particle about to exit bounds
  dem::DEMSolver rem_solver(p, params);
  rem_solver.spawn_particle(0.0, 0.0145, 0.0, 0, 0.02, 0.0, 0.0);
  rem_solver.spawn_particle(0.995, 0.0, 0.0, 0, 2.0, 0.0, 0.0); // removed on first OOB pass

  // Step both so particle 0 builds tangential contact force, while particle 1 gets removed OOB
  for (int i = 0; i < 20; ++i) {
    base_solver.step_substeps(50, 2.0e-5, params);
    rem_solver.step_substeps(50, 2.0e-5, params);
  }

  ASSERT_EQ(base_solver.buffers().count, 1);
  ASSERT_EQ(rem_solver.buffers().count, 1);
  EXPECT_NEAR(rem_solver.buffers().x[0], base_solver.buffers().x[0], 1e-12);
  EXPECT_NEAR(rem_solver.buffers().vx[0], base_solver.buffers().vx[0], 1e-12);
}

TEST(SolverAccuracyTest, TimestepConvergenceAndOpenMPThreadInvariance) {
  auto preset = dem::make_rotating_drum_preset();
  preset.spawn_points.clear();
  preset.initial_fill.count = 120;

  auto make_params = [&](double dt_sub, bool omp_on, int threads) {
    dem::SimParams params;
    params.preset_id = dem::PresetId::RotatingDrum;
    params.gravity = 9.80665;
    params.contact_model = dem::ContactModel::HertzMindlin;
    params.rolling_model = dem::RollingModel::TypeCElasticPlastic;
    params.drum_speed = 1.5;
    params.fixed_dt_sub = dt_sub;
    params.max_substeps = 50000;
    params.seed = 999ULL;
    params.enable_openmp = omp_on;
    params.num_threads = threads;
    params.particle_types[0].base_radius = 0.01;
    params.particle_types[0].density = 1150.0;
    params.particle_types[0].youngs_modulus = 5.0e6;
    params.particle_types[1].enabled = false;
    return params;
  };

  // 1. OpenMP parity test (1 thread vs 4 threads) on identical fixed dt
  const auto p_single = make_params(2.5e-5, false, 1);
  dem::DEMSolver s_single(preset, p_single);
  const auto st_single = s_single.step_substeps(2000, 2.5e-5, p_single);

  const auto p_omp = make_params(2.5e-5, true, 4);
  dem::DEMSolver s_omp(preset, p_omp);
  const auto st_omp = s_omp.step_substeps(2000, 2.5e-5, p_omp);

  EXPECT_EQ(st_omp.particle_count, st_single.particle_count);
  EXPECT_NEAR(s_omp.buffers().x[0], s_single.buffers().x[0], 1e-9);
  EXPECT_NEAR(st_omp.wall_torque_axis, st_single.wall_torque_axis, 1e-9);

  // 2. dt convergence check: compare dt_sub = 5e-5, 2.5e-5, 1.25e-5 over 50 ms
  const auto p_coarse = make_params(5.0e-5, false, 1);
  const auto p_fine = make_params(1.25e-5, false, 1);
  dem::DEMSolver s_coarse(preset, p_coarse);
  dem::DEMSolver s_fine(preset, p_fine);
  s_coarse.step_substeps(1000, 5.0e-5, p_coarse);
  s_fine.step_substeps(4000, 1.25e-5, p_fine);

  const auto em_coarse = s_coarse.compute_energy_momentum();
  const auto em_mid = s_single.compute_energy_momentum();
  const auto em_fine = s_fine.compute_energy_momentum();

  // Difference between mid and fine should be smaller than coarse and fine
  const double err_coarse = std::abs(em_coarse.total_mechanical_energy - em_fine.total_mechanical_energy);
  const double err_mid = std::abs(em_mid.total_mechanical_energy - em_fine.total_mechanical_energy);
  EXPECT_LE(err_mid, err_coarse + 1e-6);
}

TEST(SolverAccuracyTest, VelocityVerletFreeFallExactAndSecondOrderBounceConvergence) {
  dem::PresetDefinition p;
  p.bounds = {-0.5, 0.5, -0.5, 0.5, -0.5, 0.5};
  p.quads.push_back({{0, 0, 0}, {1, 0, 0}, {0, 0, 1}, {0, 1, 0}, 0.4, 0.4, false});

  auto run_drop = [&](double dt_sub, int n_steps) -> dem::EnergyMomentumStats {
    dem::SimParams params;
    params.gravity = 9.80665;
    params.air_drag = 0.0;
    params.contact_model = dem::ContactModel::HertzMindlin;
    params.rolling_model = dem::RollingModel::TypeCElasticPlastic;
    params.fixed_dt_sub = dt_sub;
    params.max_substeps = 100000;
    params.particle_types[0].base_radius = 0.015;
    params.particle_types[0].density = 1500.0;
    params.particle_types[0].youngs_modulus = 5.0e6;
    params.interaction_matrix.wall_pairs[0].restitution = 0.999;
    params.interaction_matrix.wall_pairs[0].sliding_friction = 0.0;
    params.interaction_matrix.wall_pairs[0].rolling_friction = 0.0;

    dem::DEMSolver solver(p, params);
    solver.spawn_particle(0.0, 0.06, 0.0, 0, 0.0, 0.0, 0.0);
    solver.step_substeps(n_steps, dt_sub, params);
    return solver.compute_energy_momentum();
  };

  // 1. Free fall segment (0.04 s, before reaching y=0.015 contact): exact analytical energy conservation
  const auto em0 = run_drop(1.0e-4, 0);
  const auto em_flight = run_drop(1.0e-4, 400); // 40 ms -> dy ~ 0.0078 m, still above wall
  EXPECT_NEAR(em_flight.total_mechanical_energy, em0.total_mechanical_energy, 1e-13);

  // 2. Full bounce over 0.24 s across dt = 4e-5, 2e-5, 1e-5 vs fine reference dt = 2.5e-6
  const auto em_ref = run_drop(2.5e-6, 96000);
  const auto em_coarse = run_drop(4.0e-5, 6000);
  const auto em_mid = run_drop(2.0e-5, 12000);
  const auto em_fine = run_drop(1.0e-5, 24000);

  const double err_coarse = std::abs(em_coarse.total_mechanical_energy - em_ref.total_mechanical_energy);
  const double err_mid = std::abs(em_mid.total_mechanical_energy - em_ref.total_mechanical_energy);
  const double err_fine = std::abs(em_fine.total_mechanical_energy - em_ref.total_mechanical_energy);

  // 2nd-order convergence: halving dt reduces error by ~4x (check strict < 0.35x)
  EXPECT_LT(err_mid, 0.35 * err_coarse);
  EXPECT_LT(err_fine, 0.35 * err_mid);
  EXPECT_LT(err_fine / em0.total_mechanical_energy, 1e-5);
}

TEST(SolverAccuracyTest, HighRateSpawningNeverOverlapsOrExplodes) {
  dem::MeshPart3D blade;
  blade.name = "blade";
  blade.is_stationary = false;
  // Two triangles forming a vertical paddle across half of the nozzle region (x in [-0.02, 0.02], y=0, z in [-0.02, 0.02])
  blade.vertices = {
      -0.02, 0.0, -0.02,  0.02, 0.0, -0.02,  0.02, 0.0, 0.02,
      -0.02, 0.0, -0.02,  0.02, 0.0,  0.02, -0.02, 0.0, 0.02,
  };

  dem::DomainBounds3D bounds{-0.5, 0.5, -0.5, 0.5, -0.5, 0.5};
  auto p = dem::make_custom_mesh_preset("blade", {blade}, bounds, true, dem::MeshMotionMode::RotateZ);

  dem::SpawnPoint3D sp;
  sp.id = "nozzle";
  sp.label = "Nozzle";
  sp.x = 0.0;
  sp.y = 0.015;
  sp.z = 0.0;
  sp.radius = 0.018;
  sp.quantity = 0;
  sp.rate = 2000.0;
  sp.use_global_rate = false;
  sp.enabled = true;
  sp.initial_velocity = {0.0, -0.3, 0.0};
  p.spawn_points = {sp};

  dem::SimParams params;
  params.preset_id = dem::PresetId::CustomMesh;
  params.mesh_motion_mode = dem::MeshMotionMode::RotateZ;
  params.mesh_motion_speed = 3.0;
  params.gravity = 9.80665;
  params.contact_model = dem::ContactModel::HertzMindlin;
  params.fixed_dt_sub = 2.0e-5;
  params.particle_types[0].base_radius = 0.0025;
  params.particle_types[0].density = 1150.0;
  params.particle_types[0].youngs_modulus = 2.0e7;
  params.particle_types[0].poisson_ratio = 0.3;

  dem::DEMSolver solver(p, params);
  for (int frame = 0; frame < 30; ++frame) {
    const auto st = solver.step(1.0 / 60.0, params);
    EXPECT_LT(st.diagnostics.max_overlap_ratio, 0.15);
    const auto& buf = solver.buffers();
    for (int i = 0; i < buf.count; ++i) {
      const double spd = std::sqrt(buf.vx[i] * buf.vx[i] + buf.vy[i] * buf.vy[i] + buf.vz[i] * buf.vz[i]);
      EXPECT_LT(spd, 10.0);
    }
  }
  EXPECT_GT(solver.buffers().count, 20);
}

TEST(SolverAccuracyTest, SpawnPointFixedParticleTypeOverridesGlobalMix) {
  dem::PresetDefinition p;
  p.bounds = {-0.5, 0.5, -0.5, 0.5, -0.5, 0.5};
  p.quads.push_back({{0, -0.2, 0}, {1, 0, 0}, {0, 0, 1}, {0, 1, 0}, 0.4, 0.4, false});

  dem::SpawnPoint3D spA;
  spA.id = "sp-a";
  spA.x = -0.1;
  spA.y = 0.05;
  spA.z = 0.0;
  spA.radius = 0.02;
  spA.rate = 600.0;
  spA.enabled = true;
  spA.particle_type = 0; // Type A only

  dem::SpawnPoint3D spB;
  spB.id = "sp-b";
  spB.x = 0.1;
  spB.y = 0.05;
  spB.z = 0.0;
  spB.radius = 0.02;
  spB.rate = 600.0;
  spB.enabled = true;
  spB.particle_type = 1; // Type B only

  p.spawn_points = {spA, spB};

  dem::SimParams params;
  params.gravity = 9.80665;
  params.fixed_dt_sub = 2.0e-5;
  params.particle_types[0].enabled = true;
  params.particle_types[0].ratio = 100.0; // Global mix is 100% Type A
  params.particle_types[1].enabled = false;
  params.particle_types[1].ratio = 0.0;

  dem::DEMSolver solver(p, params);
  for (int f = 0; f < 10; ++f) {
    solver.step(1.0 / 60.0, params);
  }

  const auto& buf = solver.buffers();
  int countLeft = 0, countRight = 0;
  for (int i = 0; i < buf.count; ++i) {
    if (buf.x[i] < 0.0) {
      ++countLeft;
      EXPECT_EQ(buf.type[i], 0);
    } else {
      ++countRight;
      EXPECT_EQ(buf.type[i], 1);
    }
  }
  EXPECT_GT(countLeft, 5);
  EXPECT_GT(countRight, 5);
}

TEST(SolverAccuracyTest, SmallParticlesAutoClampFixedDtToRayleighLimit) {
  dem::PresetDefinition p;
  p.bounds = {-0.5, 0.5, -0.5, 0.5, -0.5, 0.5};
  p.quads.push_back({{0, -0.05, 0}, {1, 0, 0}, {0, 0, 1}, {0, 1, 0}, 0.4, 0.4, false});

  dem::SpawnPoint3D sp;
  sp.id = "small-inlet";
  sp.x = 0.0;
  sp.y = 0.02;
  sp.z = 0.0;
  sp.radius = 0.015;
  sp.rate = 500.0;
  sp.enabled = true;
  sp.initial_velocity = {0.0, -0.5, 0.0};
  p.spawn_points = {sp};

  // Case A: Standard gravity (9.81 m/s^2) and 20 MPa with r = 1 mm and fixed_dt_sub = 50 us -> clamped & Stable
  {
    dem::SimParams params;
    params.gravity = 9.80665;
    params.contact_model = dem::ContactModel::HertzMindlin;
    params.fixed_dt_sub = 5.0e-5; // Exceeds 0.25 * rayleigh_dt (~10.4 us) unless clamped
    params.rayleigh_fraction = 0.15;
    params.particle_types[0].enabled = true;
    params.particle_types[0].base_radius = 0.001;
    params.particle_types[0].density = 1150.0;
    params.particle_types[0].youngs_modulus = 2.0e7;
    params.particle_types[0].poisson_ratio = 0.3;

    dem::DEMSolver solver(p, params);
    for (int f = 0; f < 30; ++f) {
      const auto st = solver.step(1.0 / 60.0, params);
      EXPECT_LE(st.diagnostics.dt_sub_used, 0.25 * st.diagnostics.rayleigh_dt_min + 1e-12);
      EXPECT_LT(st.diagnostics.max_overlap_ratio, 0.15);
      EXPECT_EQ(st.diagnostics.stability, dem::StabilityStatus::Stable);
    }
    EXPECT_GT(solver.buffers().count, 50);
  }

  // Case B: High gravity (30 m/s^2) and soft 5 MPa with r = 1 mm and fixed_dt_sub = 50 us -> never explodes
  {
    dem::SimParams params;
    params.gravity = 30.0;
    params.contact_model = dem::ContactModel::HertzMindlin;
    params.fixed_dt_sub = 5.0e-5; // Unclamped dt=50us explodes to ~300 m/s; clamped stays < 5 m/s
    params.rayleigh_fraction = 0.15;
    params.particle_types[0].enabled = true;
    params.particle_types[0].base_radius = 0.001;
    params.particle_types[0].density = 1150.0;
    params.particle_types[0].youngs_modulus = 5.0e6;
    params.particle_types[0].poisson_ratio = 0.3;

    dem::DEMSolver solver(p, params);
    for (int f = 0; f < 30; ++f) {
      const auto st = solver.step(1.0 / 60.0, params);
      EXPECT_LE(st.diagnostics.dt_sub_used, 0.25 * st.diagnostics.rayleigh_dt_min + 1e-12);
      const auto& buf = solver.buffers();
      for (int i = 0; i < buf.count; ++i) {
        const double spd = std::sqrt(buf.vx[i] * buf.vx[i] + buf.vy[i] * buf.vy[i] + buf.vz[i] * buf.vz[i]);
        EXPECT_LT(spd, 5.0);
      }
    }
    EXPECT_GT(solver.buffers().count, 50);
  }
}

namespace dem {

TEST(SolverAccuracyTest, PerPartWallMaterialsApplyDistinctFrictionAndRestitution) {
  MeshPart3D pad0;
  pad0.name = "AcrylicPad";
  pad0.is_stationary = true;
  pad0.material_id = 0;
  pad0.vertices = {
      -0.4, 0.0, -0.2,  -0.05, 0.0, 0.2,  -0.05, 0.0, -0.2,
      -0.4, 0.0, -0.2,  -0.4,  0.0, 0.2,  -0.05, 0.0,  0.2,
  };

  MeshPart3D pad1;
  pad1.name = "PLAPad";
  pad1.is_stationary = true;
  pad1.material_id = 1;
  pad1.vertices = {
      0.05, 0.0, -0.2,  0.4, 0.0, 0.2,  0.4, 0.0, -0.2,
      0.05, 0.0, -0.2,  0.05, 0.0, 0.2, 0.4, 0.0,  0.2,
  };

  DomainBounds3D bounds{-1.0, 1.0, -0.5, 1.0, -1.0, 1.0};
  PresetDefinition preset = make_custom_mesh_preset(
      "TwoMaterialPads", {pad0, pad1}, bounds, false, MeshMotionMode::None);
  preset.spawn_points.clear();
  preset.initial_fill.enabled = false;

  SimParams params;
  params.preset_id = PresetId::CustomMesh;
  params.gravity = 9.80665;
  params.fixed_dt_sub = 2.0e-5;
  params.particle_types[0].base_radius = 0.005;
  params.particle_types[0].density = 1100.0;
  params.particle_types[0].youngs_modulus = 1.0e7;
  params.particle_types[0].poisson_ratio = 0.35;

  WallMaterialConfig mat0;
  mat0.label = "LowFrictionHighBounce";
  mat0.youngs_modulus = 3.0e9;
  mat0.poisson_ratio = 0.37;
  for (auto& p : mat0.particle_pairs) {
    p.restitution = 0.90;
    p.sliding_friction = 0.05;
    p.rolling_friction = 0.005;
  }

  WallMaterialConfig mat1;
  mat1.label = "HighFrictionLowBounce";
  mat1.youngs_modulus = 2.5e9;
  mat1.poisson_ratio = 0.35;
  for (auto& p : mat1.particle_pairs) {
    p.restitution = 0.40;
    p.sliding_friction = 0.80;
    p.rolling_friction = 0.10;
  }
  params.interaction_matrix.wall_materials = {mat0, mat1};

  DEMSolver solver(preset, params);
  ASSERT_TRUE(solver.spawn_particle(-0.25, 0.02, 0.0, 0, 0.35, -0.4, 0.0));
  ASSERT_TRUE(solver.spawn_particle(0.20, 0.02, 0.0, 0, 0.35, -0.4, 0.0));

  solver.step(0.08, params);
  const auto& b = solver.buffers();
  ASSERT_EQ(b.count, 2);
  EXPECT_GT(b.vx[0], b.vx[1] + 0.05);
  EXPECT_GT(b.y[0], b.y[1] + 0.002);
}

TEST(SolverAccuracyTest, InitialRotationAngleStartsAtConfiguredPhaseAndCountsElapsedRevs) {
  MeshPart3D blade;
  blade.name = "ScrewBlade";
  blade.is_stationary = false;
  blade.vertices = {
      0.0, 0.0, -0.05,  0.1, 0.0, -0.05,  0.1, 0.0, 0.05,
  };
  DomainBounds3D bounds{-0.5, 0.5, -0.5, 0.5, -0.5, 0.5};
  PresetDefinition preset = make_custom_mesh_preset(
      "InitAngleTest", {blade}, bounds, false, MeshMotionMode::RotateZ);
  preset.spawn_points.clear();

  SimParams params;
  params.preset_id = PresetId::CustomMesh;
  params.mesh_motion_mode = MeshMotionMode::RotateZ;
  params.mesh_motion_speed = 2.0 * PI; // 1 rev/s
  params.initial_rotation_angle_deg = 180.0;
  params.fixed_dt_sub = 1.0e-3;

  DEMSolver solver(preset, params);
  EXPECT_NEAR(solver.mesh_transform().angle, PI, 1e-12);
  EXPECT_NEAR(solver.mesh_transform().rot_z, PI, 1e-12);
  auto st0 = solver.get_stats();
  EXPECT_NEAR(st0.total_rotation_angle_rad, 0.0, 1e-12);
  EXPECT_EQ(st0.completed_revolutions, 0);

  solver.step_substeps(600, 1.0e-3, params);
  auto st1 = solver.get_stats();
  EXPECT_NEAR(solver.mesh_transform().angle, PI + 0.6 * 2.0 * PI, 1e-6);
  EXPECT_NEAR(st1.total_rotation_angle_rad, 0.6 * 2.0 * PI, 1e-6);
  EXPECT_EQ(st1.completed_revolutions, 0);

  solver.step_substeps(500, 1.0e-3, params);
  auto st2 = solver.get_stats();
  EXPECT_EQ(st2.completed_revolutions, 1);
}

TEST(SolverAccuracyTest, AxialDistributionAndDeadEndRetentionMetrics) {
  PresetDefinition preset;
  preset.bounds = {-0.075, 0.075, -0.075, 0.075, -0.25, 0.25};
  preset.drum_radius = 0.075;
  SimParams params;
  params.particle_types[0].base_radius = 0.003;
  params.particle_types[0].density = 1800.0;

  DEMSolver solver(preset, params);
  solver.spawn_particle(0.0, 0.0, -0.20, 0);
  solver.spawn_particle(0.0, 0.0, 0.08, 0);
  solver.spawn_particle(0.0, 0.0, 0.18, 0);
  solver.spawn_particle(0.0, 0.0, 0.21, 0);
  solver.spawn_particle(0.0, 0.0, 0.24, 0);

  const auto snap = solver.compute_axial_distribution(
      GateAxis::Z, 5, -0.25, 0.25, 0.10, true, 0.0, 0.0);
  EXPECT_EQ(snap.total_count, 5);
  EXPECT_EQ(snap.left_count, 1);
  EXPECT_EQ(snap.right_count, 4);
  EXPECT_NEAR(snap.right_to_left_ratio, 4.0, 1e-12);
  ASSERT_EQ(snap.bins.size(), 5u);
  EXPECT_EQ(snap.bins[0].count, 1);
  EXPECT_EQ(snap.bins[3].count, 1);
  EXPECT_EQ(snap.bins[4].count, 3);
  EXPECT_EQ(snap.dead_end_count, 3);
  EXPECT_NEAR(snap.dead_end_mass_fraction, 0.6, 1e-12);
  EXPECT_GT(snap.dead_end_packing_fraction, 0.0);
}

} // namespace dem

TEST(SolverAccuracyTest, MeshTranslateYMovesAfterSettlingAndStopsAtTargetDistance) {
  dem::PresetDefinition p;
  p.id = dem::PresetId::CustomMesh;
  p.bounds = {-0.2, 0.2, -0.1, 0.3, -0.2, 0.2};
  dem::MeshPart3D plate;
  plate.name = "lifting_plate";
  plate.is_stationary = false;
  plate.vertices = {
      -0.05, 0.0, -0.05,   0.05, 0.0, -0.05,   0.05, 0.0,  0.05,
      -0.05, 0.0, -0.05,   0.05, 0.0,  0.05,  -0.05, 0.0,  0.05,
  };
  p.mesh_parts = {plate};

  const double r = 0.002989;
  const double v_lift = 0.05;     // 50 mm/s
  const double target_y = 0.015;  // 15 mm lift
  const double dt_sub = 1.0e-5;

  dem::SimParams params;
  params.preset_id = dem::PresetId::CustomMesh;
  params.mesh_motion_mode = dem::MeshMotionMode::TranslateY;
  params.mesh_motion_speed = v_lift;
  params.mesh_translate_distance_m = target_y;
  params.gravity = 0.0;
  params.air_drag = 0.0;
  params.fixed_dt_sub = dt_sub;
  params.max_substeps = 50000;
  params.settling.enabled = true;
  params.settling.min_settling_time_s = 0.005;
  params.settling.max_settling_time_s = 0.01;
  params.settling.velocity_threshold_m_s = -1.0;
  params.settling.ke_per_particle_tol_j = -1.0;
  params.settling.ramp_up_time_s = 0.0;
  params.particle_types[0].enabled = true;
  params.particle_types[0].base_radius = r;
  params.particle_types[0].density = 1012.0;
  params.particle_types[0].youngs_modulus = 1.0e7;
  params.particle_types[0].poisson_ratio = 0.35;
  for (auto& wp : params.interaction_matrix.wall_pairs) {
    wp.restitution = 0.9;
    wp.sliding_friction = 0.0;
    wp.rolling_friction = 0.0;
  }

  dem::DEMSolver solver(p, params);
  // Spawn a free particle resting just above the lifting plate
  ASSERT_TRUE(solver.spawn_particle(0.0, r + 2.0e-5, 0.0, 0, 0.0, 0.0, 0.0));

  // During settling, mesh must stay at pos_y == 0
  solver.step_substeps(200, dt_sub, params); // 2 ms
  EXPECT_EQ(solver.phase(), dem::SolverPhase::Settling);
  EXPECT_DOUBLE_EQ(solver.mesh_transform().pos_y, 0.0);

  // Switch to active phase and advance partway (0.1 s -> 5 mm)
  solver.begin_active_transport_phase();
  solver.step_substeps(10000, dt_sub, params);
  EXPECT_NEAR(solver.mesh_transform().pos_y, 0.005, 1e-6);
  EXPECT_DOUBLE_EQ(solver.get_stats().rpm, 0.0);
  // Particle must have been pushed upward by mesh_vy_
  EXPECT_GT(solver.buffers().y[0], r + 0.004);
  EXPECT_GT(solver.buffers().vy[0], 0.0);

  // Advance well past target distance (0.4 s total -> clamped at 15 mm)
  solver.step_substeps(30000, dt_sub, params);
  EXPECT_DOUBLE_EQ(solver.mesh_transform().pos_y, target_y);
}

TEST(SolverAccuracyTest, FixedParticleStaysImmobileActsAsInfiniteMassAndSurvivesCheckpointAndSwap) {
  const double r = 0.002989;
  const double rho = 1012.0;
  const double e_target = 0.999;
  const double v_in = 0.40;
  const double dt_sub = 1.0e-6;

  dem::PresetDefinition p;
  p.id = dem::PresetId::CustomMesh;
  p.bounds = {-0.5, 0.5, -0.5, 0.5, -0.5, 0.5};

  dem::SimParams params;
  params.gravity = 9.80665;
  params.air_drag = 0.0;
  params.fixed_dt_sub = dt_sub;
  params.max_substeps = 50000;
  params.contact_model = dem::ContactModel::HertzMindlin;
  params.enable_kn_cap = false;
  params.enable_depenetration = false;
  params.particle_types[0].enabled = true;
  params.particle_types[0].base_radius = r;
  params.particle_types[0].density = rho;
  params.particle_types[0].youngs_modulus = 1.0e7;
  params.particle_types[0].poisson_ratio = 0.35;
  for (auto& pp : params.interaction_matrix.particle_pairs) {
    pp.restitution = e_target;
    pp.sliding_friction = 0.0;
    pp.rolling_friction = 0.0;
  }

  // Case A: Infinite-mass elastic rebound off fixed particle (zero gravity)
  params.gravity = 0.0;
  dem::DEMSolver solver(p, params);
  ASSERT_TRUE(solver.spawn_particle(0.0, 0.0, 0.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, -1.0, true));
  ASSERT_TRUE(solver.spawn_particle(2.0 * r + 5.0e-6, 0.0, 0.0, 0, 0.0, 0.0, 0.0));
  solver.set_particle_fixed(1, true); // second fixed particle (tests fixed-fixed pair skip)
  ASSERT_TRUE(solver.spawn_particle(0.0, 2.0 * r + 5.0e-6, 0.0, 0, 0.0, -v_in, 0.0));

  EXPECT_EQ(solver.buffers().is_fixed[0], 1);
  EXPECT_EQ(solver.buffers().is_fixed[1], 1);
  EXPECT_EQ(solver.buffers().is_fixed[2], 0);
  EXPECT_DOUBLE_EQ(solver.buffers().inv_mass[0], 0.0);
  EXPECT_DOUBLE_EQ(solver.buffers().inv_inertia[0], 0.0);

  solver.step_substeps(2000, dt_sub, params); // 2 ms through full contact
  // Fixed particles must remain exactly at origin / initial pos with zero velocity
  EXPECT_DOUBLE_EQ(solver.buffers().x[0], 0.0);
  EXPECT_DOUBLE_EQ(solver.buffers().y[0], 0.0);
  EXPECT_DOUBLE_EQ(solver.buffers().vx[0], 0.0);
  EXPECT_DOUBLE_EQ(solver.buffers().vy[0], 0.0);
  EXPECT_DOUBLE_EQ(solver.buffers().wy[0], 0.0);
  EXPECT_DOUBLE_EQ(solver.buffers().vy[1], 0.0);

  // Free particle rebounds at e_target * v_in (infinite-mass wall behavior)
  const double v_out = solver.buffers().vy[2];
  EXPECT_NEAR(v_out / v_in, e_target, 0.01);

  // Energy/momentum must be finite and exclude fixed particles
  const auto em = solver.compute_energy_momentum();
  EXPECT_TRUE(std::isfinite(em.total_mechanical_energy));
  EXPECT_TRUE(std::isfinite(em.angular_momentum.z));
  EXPECT_GT(em.translational_ke, 0.0);

  // Checkpoint save/restore preserves is_fixed
  const auto ckpt = solver.create_checkpoint();
  solver.set_particle_fixed(0, false);
  EXPECT_EQ(solver.buffers().is_fixed[0], 0);
  solver.restore_checkpoint(ckpt, params);
  EXPECT_EQ(solver.buffers().is_fixed[0], 1);
  EXPECT_EQ(solver.buffers().is_fixed[1], 1);
  EXPECT_EQ(solver.buffers().is_fixed[2], 0);
  EXPECT_DOUBLE_EQ(solver.buffers().inv_mass[0], 0.0);

  // Out-of-bounds removal swaps the last particle into removed slots while preserving is_fixed
  // Spawn a free particle outside bounds at idx 0? Instead push free idx 2 outside bounds and add fixed idx 3.
  ASSERT_TRUE(solver.spawn_particle(0.05, 0.0, 0.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, -1.0, true));
  const int64_t fixed_id_last = solver.buffers().id[3];
  solver.mutable_buffers().x[2] = 100.0; // out of bounds
  solver.step_substeps(1, dt_sub, params); // trigger remove_out_of_bounds via step() below
  solver.step(1.0e-5, params);
  EXPECT_EQ(solver.buffers().count, 3);
  EXPECT_EQ(solver.buffers().id[2], fixed_id_last);
  EXPECT_EQ(solver.buffers().is_fixed[2], 1);
  EXPECT_DOUBLE_EQ(solver.buffers().inv_mass[2], 0.0);

  // Settling converges cleanly when all remaining particles are fixed
  params.settling.enabled = true;
  params.settling.min_settling_time_s = 0.0;
  params.settling.max_settling_time_s = 1.0;
  dem::DEMSolver s2(p, params);
  ASSERT_TRUE(s2.spawn_particle(0.0, 0.0, 0.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, -1.0, true));
  s2.step(1.0e-4, params);
  EXPECT_EQ(s2.phase(), dem::SolverPhase::Active);
}
