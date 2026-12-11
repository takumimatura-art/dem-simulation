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
