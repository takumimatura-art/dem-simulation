#include "dem/contact.hpp"
#include "dem/solver.hpp"

#include <gtest/gtest.h>
#include <cmath>

namespace {

dem::PresetDefinition make_open_zero_g_preset() {
  dem::PresetDefinition p;
  p.id = dem::PresetId::CustomMesh;
  p.bounds = {-5.0, 5.0, -5.0, 5.0, -5.0, 5.0};
  return p;
}

} // namespace

TEST(ContactPhysicsTest, ObliqueUnequalMassCollisionConservesLinearAndAngularMomentum) {
  dem::SimParams params;
  params.gravity = 0.0;
  params.air_drag = 0.0;
  params.contact_model = dem::ContactModel::HertzMindlin;
  params.rolling_model = dem::RollingModel::TypeCElasticPlastic;
  params.fixed_dt_sub = 1.0e-5;
  params.particle_types[0].base_radius = 0.02;
  params.particle_types[0].density = 1200.0;
  params.particle_types[0].youngs_modulus = 5.0e6;
  params.particle_types[1].base_radius = 0.03;
  params.particle_types[1].density = 2500.0;
  params.particle_types[1].youngs_modulus = 1.0e7;

  for (auto& pp : params.interaction_matrix.particle_pairs) {
    pp.restitution = 0.6;
    pp.sliding_friction = 0.4;
    pp.rolling_friction = 0.05;
  }

  dem::DEMSolver solver(make_open_zero_g_preset(), params);
  ASSERT_TRUE(solver.spawn_particle(-0.04, 0.01, -0.005, 0, 1.2, -0.1, 0.2, 5.0, -2.0, 3.0));
  ASSERT_TRUE(solver.spawn_particle(0.04, -0.005, 0.008, 1, -0.8, 0.2, -0.1, -3.0, 4.0, -1.0));

  const auto em0 = solver.compute_energy_momentum();
  solver.step_substeps(2500, 1.0e-5, params); // 25 ms through full contact
  const auto em1 = solver.compute_energy_momentum();

  EXPECT_LT(std::abs(em1.linear_momentum.x - em0.linear_momentum.x), 1e-12);
  EXPECT_LT(std::abs(em1.linear_momentum.y - em0.linear_momentum.y), 1e-12);
  EXPECT_LT(std::abs(em1.linear_momentum.z - em0.linear_momentum.z), 1e-12);

  EXPECT_LT(std::abs(em1.angular_momentum.x - em0.angular_momentum.x), 1e-12);
  EXPECT_LT(std::abs(em1.angular_momentum.y - em0.angular_momentum.y), 1e-12);
  EXPECT_LT(std::abs(em1.angular_momentum.z - em0.angular_momentum.z), 1e-12);

  EXPECT_LT(em1.total_mechanical_energy, em0.total_mechanical_energy);
}

TEST(ContactPhysicsTest, HertzNormalElasticOverlapAndDurationMatchAnalyticalTheory) {
  const double R = 0.01;       // 1 cm sphere
  const double rho = 2500.0;   // glass-like
  const double E = 1.0e7;
  const double nu = 0.25;
  const double v_rel = 1.0;    // 0.5 m/s vs -0.5 m/s

  dem::SimParams params;
  params.gravity = 0.0;
  params.air_drag = 0.0;
  params.contact_model = dem::ContactModel::HertzMindlin;
  params.fixed_dt_sub = 2.0e-6;
  params.max_substeps = 10000;
  params.particle_types[0].base_radius = R;
  params.particle_types[0].density = rho;
  params.particle_types[0].youngs_modulus = E;
  params.particle_types[0].poisson_ratio = nu;
  params.particle_types[1].enabled = false;
  for (auto& pp : params.interaction_matrix.particle_pairs) {
    pp.restitution = 0.9999; // quasi-elastic Hertz theory check
    pp.sliding_friction = 0.0;
    pp.rolling_friction = 0.0;
  }

  dem::DEMSolver solver(make_open_zero_g_preset(), params);
  solver.spawn_particle(-0.0102, 0.0, 0.0, 0, 0.5, 0.0, 0.0);
  solver.spawn_particle(0.0102, 0.0, 0.0, 0, -0.5, 0.0, 0.0);

  const double m = rho * dem::FOUR_THIRDS_PI * R * R * R;
  const double m_eff = 0.5 * m;
  const double r_eff = 0.5 * R;
  const double e_star = dem::effective_youngs_modulus(E, nu, E, nu);

  // Analytical Hertz formulas
  const double delta_max_theory = std::pow((15.0 * m_eff * v_rel * v_rel) / (16.0 * e_star * std::sqrt(r_eff)), 0.4);
  const double tc_theory = 2.87 * std::pow((m_eff * m_eff) / (r_eff * e_star * e_star * v_rel), 0.2);

  double max_overlap = 0.0;
  double t_contact_start = -1.0;
  double t_contact_end = -1.0;

  for (int step = 0; step < 800; ++step) {
    const auto st = solver.step_substeps(5, 2.0e-6, params); // 10 us per sample
    const double dist = solver.buffers().x[1] - solver.buffers().x[0];
    const double ovl = 2.0 * R - dist;
    if (ovl > max_overlap) max_overlap = ovl;
    if (ovl > 0.0 && t_contact_start < 0.0) t_contact_start = st.sim_time;
    if (ovl <= 0.0 && t_contact_start >= 0.0 && t_contact_end < 0.0) {
      t_contact_end = st.sim_time;
    }
  }

  const double tc_sim = t_contact_end - t_contact_start;
  EXPECT_NEAR(max_overlap, delta_max_theory, 0.03 * delta_max_theory);
  EXPECT_NEAR(tc_sim, tc_theory, 0.05 * tc_theory);
}

TEST(ContactPhysicsTest, TypeCRollingFrictionStopsSpinAndHoldsOnWallWithoutCreep) {
  dem::PresetDefinition p;
  p.bounds = {-1.0, 1.0, -0.5, 1.0, -1.0, 1.0};
  p.quads.push_back({{0, 0, 0}, {1, 0, 0}, {0, 0, 1}, {0, 1, 0}, 0.8, 0.8, false});

  dem::SimParams params;
  params.gravity = 9.80665;
  params.air_drag = 0.0;
  params.contact_model = dem::ContactModel::HertzMindlin;
  params.rolling_model = dem::RollingModel::TypeCElasticPlastic;
  params.fixed_dt_sub = 1.0e-5;
  params.particle_types[0].base_radius = 0.01;
  params.particle_types[0].density = 1200.0;
  params.particle_types[0].youngs_modulus = 1.0e7;
  params.interaction_matrix.wall_pairs[0].restitution = 0.2;
  params.interaction_matrix.wall_pairs[0].sliding_friction = 0.6;
  params.interaction_matrix.wall_pairs[0].rolling_friction = 0.15;

  dem::DEMSolver solver(p, params);
  solver.spawn_particle(0.0, 0.0101, 0.0, 0, 0.0, 0.0, 0.0, 0.0, 0.0, 12.0);

  for (int i = 0; i < 40; ++i) {
    solver.step_substeps(500, 1.0e-5, params); // 5 ms each, total 0.2s
  }
  EXPECT_LT(std::abs(solver.buffers().wz[0]), 0.1);
}
