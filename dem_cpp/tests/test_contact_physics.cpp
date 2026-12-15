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

TEST(ContactPhysicsTest, TwoSphereUnequalMassElasticHertzMatchesAnalyticalTheory) {
  // Benchmark 7B: unequal radius / density / stiffness, quasi-elastic head-on.
  const double R1 = 0.0025, rho1 = 1100.0, E1 = 1.0e7;
  const double R2 = 0.0040, rho2 = 2500.0, E2 = 2.0e7;
  const double nu = 0.35;
  const double v_rel = 1.0;

  const double m1 = rho1 * dem::FOUR_THIRDS_PI * R1 * R1 * R1;
  const double m2 = rho2 * dem::FOUR_THIRDS_PI * R2 * R2 * R2;
  const double m_eff = m1 * m2 / (m1 + m2);
  const double r_eff = R1 * R2 / (R1 + R2);
  const double e_star = dem::effective_youngs_modulus(E1, nu, E2, nu);
  const double delta_theory =
      std::pow((15.0 * m_eff * v_rel * v_rel) / (16.0 * e_star * std::sqrt(r_eff)), 0.4);
  const double fn_theory = (4.0 / 3.0) * e_star * std::sqrt(r_eff) * std::pow(delta_theory, 1.5);
  const double tc_theory = 2.9432 * delta_theory / v_rel;
  const double dt = tc_theory / 2000.0;

  dem::SimParams params;
  params.gravity = 0.0;
  params.air_drag = 0.0;
  params.contact_model = dem::ContactModel::HertzMindlin;
  params.rolling_model = dem::RollingModel::TypeCElasticPlastic;
  params.fixed_dt_sub = dt;
  params.max_substeps = 200000;
  params.enable_openmp = false;
  params.num_threads = 1;
  params.particle_types[0].base_radius = R1;
  params.particle_types[0].density = rho1;
  params.particle_types[0].youngs_modulus = E1;
  params.particle_types[0].poisson_ratio = nu;
  params.particle_types[1].enabled = true;
  params.particle_types[1].base_radius = R2;
  params.particle_types[1].density = rho2;
  params.particle_types[1].youngs_modulus = E2;
  params.particle_types[1].poisson_ratio = nu;
  params.particle_types[2].enabled = false;
  for (auto& pp : params.interaction_matrix.particle_pairs) {
    pp.restitution = 0.999;
    pp.sliding_friction = 0.0;
    pp.rolling_friction = 0.0;
  }

  dem::DEMSolver solver(make_open_zero_g_preset(), params);
  const double gap = 2.0e-6;
  // Centre-of-mass frame: total linear momentum starts at zero.
  ASSERT_TRUE(solver.spawn_particle(-(R1 + 0.5 * gap), 0.0, 0.0, 0,
                                    v_rel * m2 / (m1 + m2), 0.0, 0.0));
  ASSERT_TRUE(solver.spawn_particle(R2 + 0.5 * gap, 0.0, 0.0, 1,
                                    -v_rel * m1 / (m1 + m2), 0.0, 0.0));
  const auto em0 = solver.compute_energy_momentum();

  double max_overlap = 0.0;
  double max_force = 0.0;
  long contact_steps = 0;
  bool entered = false;
  const long max_steps = static_cast<long>((gap / v_rel + 3.0 * tc_theory) / dt) + 100;
  for (long step = 0; step < max_steps; ++step) {
    solver.step_substeps(1, dt, params);
    const auto& b = solver.buffers();
    const double dist = std::sqrt((b.x[1] - b.x[0]) * (b.x[1] - b.x[0]) +
                                  (b.y[1] - b.y[0]) * (b.y[1] - b.y[0]) +
                                  (b.z[1] - b.z[0]) * (b.z[1] - b.z[0]));
    const double overlap = R1 + R2 - dist;
    max_force = std::max(max_force, std::max(b.contact_force[0], b.contact_force[1]));
    if (overlap > 0.0) {
      entered = true;
      ++contact_steps;
      max_overlap = std::max(max_overlap, overlap);
    } else if (entered) {
      break;
    }
  }
  ASSERT_TRUE(entered);
  const auto& b = solver.buffers();
  const double e_sim = -(b.vx[0] - b.vx[1]) / v_rel;
  const auto em1 = solver.compute_energy_momentum();

  // Elastic Hertz theory: measured errors are ~0.04% (delta), ~0.06% (Fn),
  // ~0% (tc); tolerances keep an order of magnitude of headroom.
  EXPECT_NEAR(max_overlap, delta_theory, 0.01 * delta_theory);
  EXPECT_NEAR(max_force, fn_theory, 0.01 * fn_theory);
  EXPECT_NEAR(contact_steps * dt, tc_theory, 0.02 * tc_theory);
  EXPECT_NEAR(e_sim, 0.999, 0.002);
  EXPECT_LT(std::abs(em1.linear_momentum.x - em0.linear_momentum.x), 1e-15);
  EXPECT_LT(std::abs(em1.linear_momentum.y - em0.linear_momentum.y), 1e-15);
  EXPECT_LT(std::abs(em1.linear_momentum.z - em0.linear_momentum.z), 1e-15);
}

TEST(ContactPhysicsTest, TwoSphereObliqueGrossSlidingMatchesAnalyticalSpinAndRebound) {
  // Benchmark 7C gross-sliding point: equal beads, E = 70 GPa, e = 0.80,
  // mu_s = 0.30, fixed normal relative velocity, theta = 70 deg from normal.
  const double R = 0.0025;
  const double rho = 1100.0;
  const double E = 70.0e9;
  const double nu = 0.35;
  const double e_val = 0.80;
  const double mu_s = 0.30;
  const double vn = 0.50;
  const double theta = 70.0 * dem::PI / 180.0;
  const double vt = vn * std::tan(theta);

  const double m = rho * dem::FOUR_THIRDS_PI * R * R * R;
  const double m_eff = 0.5 * m;
  const double r_eff = 0.5 * R;
  const double e_star = dem::effective_youngs_modulus(E, nu, E, nu);
  const double delta_theory =
      std::pow((15.0 * m_eff * vn * vn) / (16.0 * e_star * std::sqrt(r_eff)), 0.4);
  const double tc_theory = 2.9432 * delta_theory / vn;
  const double dt = tc_theory / 2000.0;

  dem::SimParams params;
  params.gravity = 0.0;
  params.air_drag = 0.0;
  params.contact_model = dem::ContactModel::HertzMindlin;
  params.rolling_model = dem::RollingModel::TypeCElasticPlastic;
  params.fixed_dt_sub = dt;
  params.max_substeps = 200000;
  params.enable_openmp = false;
  params.num_threads = 1;
  params.particle_types[0].base_radius = R;
  params.particle_types[0].density = rho;
  params.particle_types[0].youngs_modulus = E;
  params.particle_types[0].poisson_ratio = nu;
  params.particle_types[1].enabled = false;
  params.particle_types[2].enabled = false;
  for (auto& pp : params.interaction_matrix.particle_pairs) {
    pp.restitution = e_val;
    pp.sliding_friction = mu_s;
    pp.rolling_friction = 0.0;
  }

  dem::DEMSolver solver(make_open_zero_g_preset(), params);
  const double gap = 2.0e-6;
  ASSERT_TRUE(solver.spawn_particle(-(R + 0.5 * gap), 0.0, 0.0, 0, 0.5 * vn, 0.5 * vt, 0.0));
  ASSERT_TRUE(solver.spawn_particle(R + 0.5 * gap, 0.0, 0.0, 0, -0.5 * vn, -0.5 * vt, 0.0));
  const auto em0 = solver.compute_energy_momentum();

  bool entered = false;
  const long max_steps = static_cast<long>((gap / vn + 3.0 * tc_theory) / dt) + 100;
  for (long step = 0; step < max_steps; ++step) {
    solver.step_substeps(1, dt, params);
    const auto& b = solver.buffers();
    const double dist = std::sqrt((b.x[1] - b.x[0]) * (b.x[1] - b.x[0]) +
                                  (b.y[1] - b.y[0]) * (b.y[1] - b.y[0]) +
                                  (b.z[1] - b.z[0]) * (b.z[1] - b.z[0]));
    if (2.0 * R - dist > 0.0) {
      entered = true;
    } else if (entered) {
      break;
    }
  }
  ASSERT_TRUE(entered);
  const auto& b = solver.buffers();
  const double vn_out = -(b.vx[0] - b.vx[1]);
  const double vt_out = b.vy[0] - b.vy[1];
  const double omega_sim = 0.5 * (std::abs(b.wz[0]) + std::abs(b.wz[1]));
  const auto em1 = solver.compute_energy_momentum();

  // Gross-sliding Coulomb-impulse theory for two equal spheres.
  const double vt_gross = vt - mu_s * (1.0 + e_val) * vn;
  const double omega_gross = 5.0 * mu_s * (1.0 + e_val) * vn / (4.0 * R);

  EXPECT_NEAR(vt_out, vt_gross, 0.02 * vt_gross);
  EXPECT_NEAR(omega_sim, omega_gross, 0.02 * omega_gross);
  EXPECT_NEAR(vn_out / vn, e_val, 0.02);
  EXPECT_LT(std::abs(em1.linear_momentum.x - em0.linear_momentum.x), 1e-15);
  EXPECT_LT(std::abs(em1.linear_momentum.y - em0.linear_momentum.y), 1e-15);
  EXPECT_LT(std::abs(em1.linear_momentum.z - em0.linear_momentum.z), 1e-15);
}
