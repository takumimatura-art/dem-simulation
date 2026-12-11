#include "dem/mesh_bvh.hpp"
#include "dem/presets.hpp"
#include "dem/solver.hpp"

#include <gtest/gtest.h>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <vector>

namespace {

std::string write_temp_binary_stl(const std::string& path, const std::vector<double>& verts) {
  std::ofstream out(path, std::ios::binary);
  uint8_t header[80]{};
  out.write(reinterpret_cast<const char*>(header), 80);
  const uint32_t tri_cnt = static_cast<uint32_t>(verts.size() / 9);
  out.write(reinterpret_cast<const char*>(&tri_cnt), 4);
  for (uint32_t t = 0; t < tri_cnt; ++t) {
    float rec[12]{};
    for (int v = 0; v < 3; ++v) {
      rec[3 + v * 3 + 0] = static_cast<float>(verts[t * 9 + v * 3 + 0]);
      rec[3 + v * 3 + 1] = static_cast<float>(verts[t * 9 + v * 3 + 1]);
      rec[3 + v * 3 + 2] = static_cast<float>(verts[t * 9 + v * 3 + 2]);
    }
    out.write(reinterpret_cast<const char*>(rec), 48);
    uint16_t attr = 0;
    out.write(reinterpret_cast<const char*>(&attr), 2);
  }
  return path;
}

} // namespace

TEST(MeshBVHTest, LoadsBinarySTLAndSeparatesMovingStaticDualBVHWithAccuratePowerBalance) {
  // Rotor plate at y = 0 (rotating around Z), stationary catch plate beneath at y = -0.15
  const std::vector<double> rotor_verts = {
      -0.2, 0.0, -0.2,  -0.2, 0.0, 0.2,   0.2, 0.0, 0.2,
      -0.2, 0.0, -0.2,   0.2, 0.0, 0.2,   0.2, 0.0, -0.2,
  };
  const std::string stl_path = "/tmp/test_rotor_dem_cpp.stl";
  write_temp_binary_stl(stl_path, rotor_verts);

  auto rotor_part = dem::load_stl(stl_path, "rotor", false, 1.0, false);
  std::remove(stl_path.c_str());

  dem::MeshPart3D casing_part;
  casing_part.name = "static_plate";
  casing_part.is_stationary = true;
  casing_part.vertices = {
      -0.5, -0.20, -0.5,  -0.5, -0.20, 0.5,   0.5, -0.20, 0.5,
      -0.5, -0.20, -0.5,   0.5, -0.20, 0.5,   0.5, -0.20, -0.5,
  };

  std::vector<dem::MeshPart3D> parts = {rotor_part, casing_part};
  const auto bounds = dem::compute_mesh_bounds(parts);
  auto preset = dem::make_custom_mesh_preset("dual-test", parts, bounds, false, dem::MeshMotionMode::RotateZ);
  preset.spawn_points.clear();

  dem::SimParams params;
  params.preset_id = dem::PresetId::CustomMesh;
  params.gravity = 9.80665;
  params.contact_model = dem::ContactModel::HertzMindlin;
  params.mesh_motion_mode = dem::MeshMotionMode::RotateZ;
  params.mesh_motion_speed = 2.0; // rad/s
  params.fixed_dt_sub = 2.0e-5;
  params.particle_types[0].base_radius = 0.015;
  params.particle_types[0].density = 1200.0;
  params.interaction_matrix.wall_pairs[0].sliding_friction = 0.5;

  dem::DEMSolver solver(preset, params);
  EXPECT_EQ(solver.mesh_bvh().moving_tri_count(), 2);
  EXPECT_EQ(solver.mesh_bvh().static_tri_count(), 2);
  EXPECT_GE(solver.mesh_bvh().moving_root(), 0);
  EXPECT_GE(solver.mesh_bvh().static_root(), 0);

  // Drop particle onto the rotating plate at x = 0.1 m (off-center so Z torque != 0)
  solver.spawn_particle(0.10, 0.020, 0.0, 0, 0.0, -0.3, 0.0);
  dem::SimStats st;
  for (int f = 0; f < 40; ++f) {
    st = solver.step_substeps(250, 2.0e-5, params); // 5 ms per frame -> 0.2 s
  }

  // Particle sits cleanly above static floor and rotating plane moved it; P == -Tz * omega
  EXPECT_GT(solver.buffers().y[0], -0.20);
  EXPECT_NEAR(st.wall_power_w, -st.wall_torque_axis * params.mesh_motion_speed, 1e-10);
  EXPECT_EQ(st.diagnostics.mesh_pair_overflows, 0);
}

TEST(MeshBVHTest, EdgeContactDeduplicationMatchesInteriorFaceBounceExactly) {
  // Horizontal square floor [-0.5, 0.5]^2 split into 2 triangles sharing the diagonal edge (-0.5,0,-0.5)-(0.5,0,0.5)
  dem::MeshPart3D floor_part;
  floor_part.name = "split_floor";
  floor_part.is_stationary = true;
  floor_part.vertices = {
      -0.5, 0.0, -0.5,  -0.5, 0.0, 0.5,   0.5, 0.0, 0.5,
      -0.5, 0.0, -0.5,   0.5, 0.0, 0.5,   0.5, 0.0, -0.5,
  };

  std::vector<dem::MeshPart3D> parts = {floor_part};
  const auto bounds = dem::compute_mesh_bounds(parts);
  auto preset = dem::make_custom_mesh_preset("edge-dedup", parts, bounds, false, dem::MeshMotionMode::None);
  preset.spawn_points.clear();

  dem::SimParams params;
  params.preset_id = dem::PresetId::CustomMesh;
  params.gravity = 9.80665;
  params.air_drag = 0.0;
  params.contact_model = dem::ContactModel::HertzMindlin;
  params.rolling_model = dem::RollingModel::TypeCElasticPlastic;
  params.fixed_dt_sub = 2.0e-5;
  params.particle_types[0].base_radius = 0.02;
  params.particle_types[0].density = 1200.0;
  params.particle_types[0].youngs_modulus = 5.0e6;
  params.interaction_matrix.wall_pairs[0].restitution = 0.8;
  params.interaction_matrix.wall_pairs[0].sliding_friction = 0.4;

  // Run 1: drop directly on shared diagonal edge (x = 0, z = 0)
  dem::DEMSolver edge_solver(preset, params);
  ASSERT_TRUE(edge_solver.spawn_particle(0.0, 0.03, 0.0, 0, 0.0, -0.5, 0.0));

  // Run 2: drop inside triangle 1 interior (x = 0.15, z = -0.15)
  dem::DEMSolver face_solver(preset, params);
  ASSERT_TRUE(face_solver.spawn_particle(0.15, 0.03, -0.15, 0, 0.0, -0.5, 0.0));

  double min_y_edge = 1e9, min_y_face = 1e9;
  double max_rebound_y_edge = -1e9, max_rebound_y_face = -1e9;
  bool passed_bottom_edge = false, passed_bottom_face = false;

  dem::SimStats st_edge{}, st_face{};
  for (int step = 0; step < 500; ++step) {
    st_edge = edge_solver.step_substeps(20, 2.0e-5, params); // 0.4 ms
    st_face = face_solver.step_substeps(20, 2.0e-5, params);

    const double ye = edge_solver.buffers().y[0];
    const double yf = face_solver.buffers().y[0];
    min_y_edge = std::min(min_y_edge, ye);
    min_y_face = std::min(min_y_face, yf);
    if (edge_solver.buffers().vy[0] > 0.0) passed_bottom_edge = true;
    if (face_solver.buffers().vy[0] > 0.0) passed_bottom_face = true;
    if (passed_bottom_edge) max_rebound_y_edge = std::max(max_rebound_y_edge, ye);
    if (passed_bottom_face) max_rebound_y_face = std::max(max_rebound_y_face, yf);
  }

  EXPECT_GT(st_edge.diagnostics.mesh_edge_dedup_count, 0);
  EXPECT_EQ(st_face.diagnostics.mesh_edge_dedup_count, 0);
  EXPECT_NEAR(min_y_edge, min_y_face, 1e-12);
  EXPECT_NEAR(max_rebound_y_edge, max_rebound_y_face, 1e-12);
  EXPECT_NEAR(st_edge.diagnostics.max_overlap_ratio, st_face.diagnostics.max_overlap_ratio, 1e-12);
}

TEST(MeshBVHTest, OpenMPParallelMeshContactAndBVHParityAndSpeedup) {
  // Build a 3D rotating horizontal drum mesh (48 circumferential segments x 4 axial rings + 4 lifters = ~400 tris)
  // plus a stationary outer catch box beneath it so both moving and static BVH roots are exercised.
  dem::MeshPart3D drum_part;
  drum_part.name = "rotating_drum_with_lifters";
  drum_part.is_stationary = false;

  const int n_seg = 48;
  const int n_axial = 4;
  const double R = 0.22;
  const double half_L = 0.18;
  const double pi = 3.14159265358979323846;

  auto push_tri = [](std::vector<double>& v,
                     double ax, double ay, double az,
                     double bx, double by, double bz,
                     double cx, double cy, double cz) {
    v.insert(v.end(), {ax, ay, az, bx, by, bz, cx, cy, cz});
  };

  for (int iz = 0; iz < n_axial; ++iz) {
    const double z0 = -half_L + (2.0 * half_L * iz) / n_axial;
    const double z1 = -half_L + (2.0 * half_L * (iz + 1)) / n_axial;
    for (int s = 0; s < n_seg; ++s) {
      const double a0 = (2.0 * pi * s) / n_seg;
      const double a1 = (2.0 * pi * (s + 1)) / n_seg;
      const double x0 = R * std::cos(a0), y0 = R * std::sin(a0);
      const double x1 = R * std::cos(a1), y1 = R * std::sin(a1);
      push_tri(drum_part.vertices, x0, y0, z0, x1, y1, z0, x1, y1, z1);
      push_tri(drum_part.vertices, x0, y0, z0, x1, y1, z1, x0, y0, z1);
    }
  }
  // Closed end-caps
  for (int s = 0; s < n_seg; ++s) {
    const double a0 = (2.0 * pi * s) / n_seg;
    const double a1 = (2.0 * pi * (s + 1)) / n_seg;
    const double x0 = R * std::cos(a0), y0 = R * std::sin(a0);
    const double x1 = R * std::cos(a1), y1 = R * std::sin(a1);
    push_tri(drum_part.vertices, 0.0, 0.0, -half_L, x1, y1, -half_L, x0, y0, -half_L);
    push_tri(drum_part.vertices, 0.0, 0.0, half_L, x0, y0, half_L, x1, y1, half_L);
  }
  // 4 internal radial lifters
  for (int b = 0; b < 4; ++b) {
    const double ang = (0.5 * pi) * b;
    const double ca = std::cos(ang), sa = std::sin(ang);
    const double r_in = R - 0.035;
    push_tri(drum_part.vertices,
             r_in * ca, r_in * sa, -half_L,
             R * ca, R * sa, -half_L,
             R * ca, R * sa, half_L);
    push_tri(drum_part.vertices,
             r_in * ca, r_in * sa, -half_L,
             R * ca, R * sa, half_L,
             r_in * ca, r_in * sa, half_L);
  }

  dem::MeshPart3D static_tray;
  static_tray.name = "static_floor";
  static_tray.is_stationary = true;
  push_tri(static_tray.vertices, -0.4, -0.32, -0.4, -0.4, -0.32, 0.4, 0.4, -0.32, 0.4);
  push_tri(static_tray.vertices, -0.4, -0.32, -0.4, 0.4, -0.32, 0.4, 0.4, -0.32, -0.4);

  std::vector<dem::MeshPart3D> parts = {drum_part, static_tray};
  const auto bounds = dem::compute_mesh_bounds(parts);
  auto preset = dem::make_custom_mesh_preset("omp-mesh-parity", parts, bounds, false, dem::MeshMotionMode::RotateZ);
  preset.spawn_points.clear();
  preset.initial_fill.enabled = true;
  preset.initial_fill.is_cylinder = true;
  preset.initial_fill.center = {0.0, -0.02, 0.0};
  preset.initial_fill.radius = 0.18;
  preset.initial_fill.half_length = 0.15;
  preset.initial_fill.count = 2000;
  preset.initial_fill.avoid_mesh_collision = true;

  dem::SimParams p_serial;
  p_serial.preset_id = dem::PresetId::CustomMesh;
  p_serial.gravity = 9.80665;
  p_serial.contact_model = dem::ContactModel::HertzMindlin;
  p_serial.rolling_model = dem::RollingModel::TypeCElasticPlastic;
  p_serial.mesh_motion_mode = dem::MeshMotionMode::RotateZ;
  p_serial.mesh_motion_speed = 2.5; // rad/s
  p_serial.fixed_dt_sub = 2.5e-5;
  p_serial.particle_types[0].base_radius = 0.008;
  p_serial.particle_types[0].density = 1200.0;
  p_serial.particle_types[0].youngs_modulus = 5.0e6;
  p_serial.seed = 2026;
  p_serial.enable_openmp = false;
  p_serial.num_threads = 1;

  dem::SimParams p_parallel = p_serial;
  p_parallel.enable_openmp = true;
  p_parallel.num_threads = 0; // auto max threads

  dem::DEMSolver s_serial(preset, p_serial);
  ASSERT_GE(s_serial.buffers().count, 1500);

  const int frames = 20;
  const int substeps_per_frame = 40; // 800 substeps total (20 ms)

  const auto t0 = std::chrono::steady_clock::now();
  dem::SimStats st_serial{};
  for (int f = 0; f < frames; ++f) {
    st_serial = s_serial.step_substeps(substeps_per_frame, p_serial.fixed_dt_sub, p_serial);
  }
  const auto t1 = std::chrono::steady_clock::now();

  dem::DEMSolver s_parallel(preset, p_parallel);
  ASSERT_EQ(s_serial.buffers().count, s_parallel.buffers().count);

  const auto t2 = std::chrono::steady_clock::now();
  dem::SimStats st_parallel{};
  for (int f = 0; f < frames; ++f) {
    st_parallel = s_parallel.step_substeps(substeps_per_frame, p_parallel.fixed_dt_sub, p_parallel);
  }
  const auto t3 = std::chrono::steady_clock::now();

  const double ms_serial = std::chrono::duration<double, std::milli>(t1 - t0).count();
  const double ms_parallel = std::chrono::duration<double, std::milli>(t3 - t2).count();
  const double speedup = ms_parallel > 1e-6 ? ms_serial / ms_parallel : 0.0;
  std::fprintf(stderr,
               "[OMP Mesh Bench] N=%d tris=%d | serial=%.1f ms | parallel=%.1f ms | speedup=%.2fx\n",
               s_serial.buffers().count,
               s_serial.mesh_bvh().moving_tri_count() + s_serial.mesh_bvh().static_tri_count(),
               ms_serial, ms_parallel, speedup);

  // Verify numerical parity across all particles and diagnostics
  double max_pos_diff = 0.0;
  double max_vel_diff = 0.0;
  for (int i = 0; i < s_serial.buffers().count; ++i) {
    max_pos_diff = std::max(max_pos_diff, std::abs(s_serial.buffers().x[i] - s_parallel.buffers().x[i]));
    max_pos_diff = std::max(max_pos_diff, std::abs(s_serial.buffers().y[i] - s_parallel.buffers().y[i]));
    max_pos_diff = std::max(max_pos_diff, std::abs(s_serial.buffers().z[i] - s_parallel.buffers().z[i]));
    max_vel_diff = std::max(max_vel_diff, std::abs(s_serial.buffers().vx[i] - s_parallel.buffers().vx[i]));
    max_vel_diff = std::max(max_vel_diff, std::abs(s_serial.buffers().vy[i] - s_parallel.buffers().vy[i]));
    max_vel_diff = std::max(max_vel_diff, std::abs(s_serial.buffers().vz[i] - s_parallel.buffers().vz[i]));
  }
  EXPECT_LT(max_pos_diff, 1e-9);
  EXPECT_LT(max_vel_diff, 1e-7);
  EXPECT_NEAR(st_serial.wall_torque_axis, st_parallel.wall_torque_axis, 1e-8);
  EXPECT_NEAR(st_serial.wall_power_w, st_parallel.wall_power_w, 1e-8);
  EXPECT_NEAR(st_serial.diagnostics.max_overlap_ratio, st_parallel.diagnostics.max_overlap_ratio, 1e-9);
  EXPECT_EQ(st_serial.diagnostics.mesh_edge_dedup_count, st_parallel.diagnostics.mesh_edge_dedup_count);
}
