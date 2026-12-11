#include "dem/presets.hpp"
#include "dem/solver.hpp"

#include <gtest/gtest.h>
#include <cstdio>
#include <fstream>
#include <string>

TEST(TrackerAndSealingTest, TracksFourWayTransitionsRoundTripsAndRevolutions) {
  dem::PresetDefinition p;
  p.id = dem::PresetId::CustomMesh;
  p.bounds = {-1.0, 1.0, -1.0, 1.0, -1.0, 1.0};
  p.has_rotating_drum = true;
  p.drum_radius = 0.3;

  // Z-aligned chambers: Right (z in [0.1, 0.4]), Mech (z in [-0.1, 0.1]), Left (z in [-0.4, -0.1])
  p.zones.push_back({"zr", "Right Chamber", dem::ZoneRole::RightChamber, dem::ZoneShape::Box,
                     dem::ZoneCylinderAxis::Z, 0.0, 0.0, 0.25, 0.4, 0.4, 0.15, 0.4, 0.15, 0.3, true});
  p.zones.push_back({"zm", "Mechanism", dem::ZoneRole::Mechanism, dem::ZoneShape::Box,
                     dem::ZoneCylinderAxis::Z, 0.0, 0.0, 0.0, 0.4, 0.4, 0.10, 0.4, 0.10, 0.35, true});
  p.zones.push_back({"zl", "Left Chamber", dem::ZoneRole::LeftChamber, dem::ZoneShape::Box,
                     dem::ZoneCylinderAxis::Z, 0.0, 0.0, -0.25, 0.4, 0.4, 0.15, 0.4, 0.15, 0.25, true});

  dem::SimParams params;
  params.gravity = 0.0;
  params.air_drag = 0.0;
  params.drum_speed = 2.0 * dem::PI; // 1 rev / sec (60 rpm)
  params.fixed_dt_sub = 1.0e-3;
  params.particle_types[0].base_radius = 0.01;
  params.particle_types[0].density = 1000.0;

  dem::DEMSolver solver(p, params);
  // P0: travels cleanly Right (+0.20) -> Mech (0.0) -> Left (-0.20)
  solver.spawn_particle(-0.10, 0.0, 0.20, 0, 0.0, 0.0, -0.45);
  // P1: starts in Right (+0.20), enters Mech (0.0), then we reverse vz so it returns Right (carry-back)
  solver.spawn_particle(0.10, 0.0, 0.20, 0, 0.0, 0.0, -0.35);
  // P2: starts in Left (-0.20), enters Mech (0.0) -> Right (+0.20)
  solver.spawn_particle(0.0, 0.10, -0.20, 0, 0.0, 0.0, 0.45);

  const double m_each = solver.buffers().mass[0];

  // Step 0.55 s -> P0 & P1 & P2 enter Mech; P0 stays/moves toward Left
  solver.step_substeps(55, 1.0e-2, params);
  // Reverse P1 inside Mechanism so it moves back into RightChamber (Right -> Mech -> Right)
  solver.mutable_buffers().vz[1] = 0.55;

  // Step another 1.0 s (total 1.55 s -> 1 full revolution completed!)
  dem::SimStats st;
  for (int i = 0; i < 100; ++i) {
    st = solver.step_substeps(10, 1.0e-3, params);
  }

  // Verify 4-way counts:
  // P0: Right -> Mech -> Left
  // P1: Right -> Mech -> Right (carry-back & round-trip!)
  // P2: Left -> Mech -> Right
  EXPECT_EQ(st.four_way.right_to_mech_count, 2);
  EXPECT_EQ(st.four_way.mech_to_left_count, 1);
  EXPECT_EQ(st.four_way.left_to_mech_count, 1);
  EXPECT_EQ(st.four_way.mech_to_right_count, 2);
  EXPECT_EQ(st.four_way.net_right_to_left_count, 0); // 1 forward - 1 backward across Mech<->Left
  EXPECT_NEAR(st.four_way.right_to_mech_mass_kg, 2.0 * m_each, 1e-12);
  EXPECT_EQ(st.four_way.carry_back_count, 1);
  EXPECT_EQ(st.four_way.round_trip_particles, 1);
  EXPECT_EQ(solver.buffers().carry_back_flag[1], 1);
  EXPECT_EQ(solver.buffers().round_trip_flag[0], 0);

  // Per-revolution metrics: at least 1 completed revolution at ~60 rpm
  EXPECT_EQ(st.completed_revolutions, 1);
  EXPECT_NEAR(st.rpm, 60.0, 1e-6);
  EXPECT_NEAR(st.rotation_period_s, 1.0, 1e-6);
  EXPECT_GE(st.four_way.right_to_mech_rate_count_per_s, 0.0);
  EXPECT_GE(st.four_way.right_to_mech_rate_mass_kg_s, 0.0);
  const auto revs = solver.get_revolution_records();
  ASSERT_EQ(revs.size(), 1u);
  EXPECT_NEAR(revs[0].rpm, 60.0, 1e-6);
  EXPECT_GT(revs[0].period_s, 0.0);

  // Verify VTP writer produces valid PolyData XML
  const std::string vtp_path = "/tmp/test_dem_particles.vtp";
  solver.export_particles_vtp(vtp_path);
  std::ifstream ifs(vtp_path);
  std::string content((std::istreambuf_iterator<char>(ifs)), std::istreambuf_iterator<char>());
  std::remove(vtp_path.c_str());
  EXPECT_NE(content.find("NumberOfPoints=\"3\""), std::string::npos);
  EXPECT_NE(content.find("Name=\"carry_back_flag\""), std::string::npos);
}

TEST(TrackerAndSealingTest, BoundaryHysteresisPreventsZoneOscillationChattering) {
  dem::PresetDefinition p;
  p.bounds = {-1.0, 1.0, -1.0, 1.0, -1.0, 1.0};
  p.zones.push_back({"z1", "Zone 1", dem::ZoneRole::Mechanism, dem::ZoneShape::Box,
                     dem::ZoneCylinderAxis::Z, 0.0, 0.0, 0.0, 0.2, 0.2, 0.2, 0.2, 0.2, 0.35, true});

  dem::SimParams params;
  params.gravity = 0.0;
  params.fixed_dt_sub = 1.0e-3;
  params.particle_types[0].base_radius = 0.02;

  dem::DEMSolver solver(p, params);
  // Spawn at z = 0.195 inside zone (edge z = 0.20, margin = +0.5 * 0.02 = 0.01 -> exit at z > 0.21)
  solver.spawn_particle(0.0, 0.0, 0.195, 0, 0.0, 0.0, 0.0);

  for (int step = 0; step < 10; ++step) {
    // Oscillate slightly across 0.200 without exceeding hysteresis margin 0.210
    solver.mutable_buffers().z[0] = (step % 2 == 0) ? 0.204 : 0.196;
    solver.step_substeps(1, 1.0e-3, params);
  }
  const auto st = solver.get_stats();
  EXPECT_EQ(st.zones[0].exited_count, 0);
}

TEST(TrackerAndSealingTest, EffectiveZoneVolumeCalibrationCorrectsPackingAndErgunDrop) {
  const double R = 0.20;
  const double HL = 0.25;
  const double true_cyl_vol = dem::PI * R * R * (2.0 * HL);

  auto make_cyl_preset = [&](bool auto_cal) {
    dem::PresetDefinition p;
    p.id = dem::PresetId::CustomMesh;
    p.bounds = {-0.5, 0.5, -0.5, 0.5, -0.5, 0.5};
    p.cylinders.push_back({{0.0, 0.0, 0.0}, R, HL, true, false});

    // Deliberately oversized 0.50m x 0.50m x 0.50m Box zone (V_geom = 0.125 m^3 ~= 2x true_cyl_vol)
    dem::RegionZone3D z;
    z.id = "mech";
    z.label = "Mechanism";
    z.role = dem::ZoneRole::Mechanism;
    z.shape = dem::ZoneShape::Box;
    z.half_x = 0.25;
    z.half_y = 0.25;
    z.half_z = 0.25;
    z.self_seal_threshold = 0.30;
    z.enabled = true;
    z.auto_calibrate_volume = auto_cal;
    p.zones.push_back(z);
    return p;
  };

  dem::SimParams params;
  params.gravity = 0.0;
  params.fixed_dt_sub = 1.0e-4;
  params.particle_types[0].base_radius = 0.02;
  params.particle_types[0].density = 1200.0;

  dem::DEMSolver cal_solver(make_cyl_preset(true), params);
  dem::DEMSolver raw_solver(make_cyl_preset(false), params);

  // Place ~616 non-overlapping 2cm spheres (V_solid ~ 0.0206 m^3 -> phi_geom ~ 0.165 < 0.30, phi_eff ~ 0.329 >= 0.30)
  int placed = 0;
  for (double z = -0.22; z <= 0.22 && placed < 700; z += 0.041) {
    for (double y = -0.175; y <= 0.175 && placed < 700; y += 0.041) {
      for (double x = -0.175; x <= 0.175 && placed < 700; x += 0.041) {
        if (x * x + y * y > 0.175 * 0.175) continue;
        cal_solver.spawn_particle(x, y, z, 0);
        raw_solver.spawn_particle(x, y, z, 0);
        ++placed;
      }
    }
  }
  ASSERT_GE(placed, 600);

  const auto st_cal = cal_solver.step_substeps(1, 1.0e-4, params);
  const auto st_raw = raw_solver.step_substeps(1, 1.0e-4, params);

  ASSERT_EQ(st_cal.zones.size(), 1u);
  EXPECT_NEAR(st_cal.zones[0].geometric_volume_m3, 0.125, 1e-9);
  EXPECT_NEAR(st_cal.zones[0].effective_volume_m3, true_cyl_vol, 0.03 * true_cyl_vol);
  EXPECT_TRUE(st_cal.zones[0].is_self_sealed);
  EXPECT_FALSE(st_raw.zones[0].is_self_sealed);
  EXPECT_GT(st_cal.zones[0].packing_fraction, 1.8 * st_raw.zones[0].packing_fraction);
  EXPECT_GT(st_cal.zones[0].ergun_pressure_drop_pa, 4.0 * st_raw.zones[0].ergun_pressure_drop_pa);
}

TEST(TrackerAndSealingTest, TwoStageSettlingLocksRotationAndZeroesBaseline) {
  auto preset = dem::make_rotary_kiln_preset();
  preset.spawn_points.clear();
  preset.initial_fill.enabled = true;
  preset.initial_fill.target_zone = dem::InitialFillTargetZone::RightChamber;
  preset.initial_fill.count = 400;

  dem::SimParams params;
  params.preset_id = dem::PresetId::RotaryKiln;
  params.gravity = 9.80665;
  params.drum_speed = 4.0;
  params.fixed_dt_sub = 2.0e-5;
  params.max_substeps = 2000;
  params.particle_types[0].base_radius = 0.008;
  params.particle_types[0].density = 1150.0;
  params.particle_types[0].youngs_modulus = 5.0e6;
  params.settling.enabled = true;
  params.settling.min_settling_time_s = 0.15;
  params.settling.max_settling_time_s = 0.60;
  params.settling.velocity_threshold_m_s = 0.03;
  params.settling.settling_air_drag = 3.0;
  params.settling.ramp_up_time_s = 0.04;

  dem::DEMSolver solver(preset, params);
  ASSERT_EQ(solver.phase(), dem::SolverPhase::Settling);

  dem::SimStats st{};
  int guard = 0;
  while (solver.phase() == dem::SolverPhase::Settling && guard++ < 40) {
    st = solver.step(0.02, params);
    if (solver.phase() == dem::SolverPhase::Settling) {
      EXPECT_DOUBLE_EQ(st.total_rotation_angle_rad, 0.0);
      EXPECT_DOUBLE_EQ(st.rpm, 0.0);
    }
  }

  ASSERT_EQ(solver.phase(), dem::SolverPhase::Active);
  st = solver.get_stats();
  EXPECT_DOUBLE_EQ(st.sim_time, 0.0);
  EXPECT_DOUBLE_EQ(st.total_rotation_angle_rad, 0.0);
  EXPECT_EQ(st.particle_count, 400);
  EXPECT_GT(st.settling_duration_s, 0.10);
  EXPECT_EQ(st.four_way.right_to_mech_count, 0);
  EXPECT_EQ(st.four_way.mech_to_left_count, 0);
  EXPECT_EQ(st.four_way.left_to_mech_count, 0);
  EXPECT_EQ(st.four_way.mech_to_right_count, 0);
  EXPECT_EQ(st.gate_total_crossed, 0);
  ASSERT_GE(st.zones.size(), 1u);
  EXPECT_GT(st.zones[0].initial_inside_mass_kg, 0.0);

  // Advance into Stage 2 active rotation
  for (int i = 0; i < 10; ++i) {
    st = solver.step(0.02, params);
  }
  EXPECT_NEAR(st.sim_time, 0.20, 1e-6);
  EXPECT_GT(st.total_rotation_angle_rad, 0.5);
}

TEST(TrackerAndSealingTest, CheckpointRestoreSharesIdenticalSettledBedAcrossRpms) {
  auto preset = dem::make_rotary_kiln_preset();
  preset.spawn_points.clear();
  preset.initial_fill.enabled = true;
  preset.initial_fill.target_zone = dem::InitialFillTargetZone::RightChamber;
  preset.initial_fill.count = 250;

  dem::SimParams params;
  params.preset_id = dem::PresetId::RotaryKiln;
  params.gravity = 9.80665;
  params.drum_speed = 1.0;
  params.fixed_dt_sub = 2.5e-5;
  params.max_substeps = 2000;
  params.particle_types[0].base_radius = 0.009;
  params.particle_types[0].density = 1150.0;
  params.particle_types[0].youngs_modulus = 5.0e6;
  params.settling.enabled = true;
  params.settling.min_settling_time_s = 0.10;
  params.settling.max_settling_time_s = 0.30;
  params.settling.ramp_up_time_s = 0.0;

  dem::DEMSolver base_solver(preset, params);
  while (base_solver.phase() == dem::SolverPhase::Settling) {
    base_solver.step(0.02, params);
  }
  const auto ckpt = base_solver.create_checkpoint();

  auto p_low = params;
  p_low.drum_speed = 1.0;
  auto p_high = params;
  p_high.drum_speed = 5.0;

  dem::DEMSolver s_low(preset, p_low);
  dem::DEMSolver s_high(preset, p_high);
  s_low.restore_checkpoint(ckpt, p_low);
  s_high.restore_checkpoint(ckpt, p_high);

  ASSERT_EQ(s_low.buffers().count, 250);
  ASSERT_EQ(s_high.buffers().count, 250);
  EXPECT_DOUBLE_EQ(s_low.buffers().x[0], s_high.buffers().x[0]);
  EXPECT_DOUBLE_EQ(s_low.buffers().vx[100], s_high.buffers().vx[100]);

  dem::SimStats st_low{}, st_high{};
  for (int i = 0; i < 10; ++i) {
    st_low = s_low.step(0.02, p_low);
    st_high = s_high.step(0.02, p_high);
  }
  EXPECT_NEAR(st_low.total_rotation_angle_rad, 0.20, 1e-4);
  EXPECT_NEAR(st_high.total_rotation_angle_rad, 1.00, 1e-4);
}

TEST(TrackerAndSealingTest, DetectsLocalVoidGasLeakChannelVsUniformSealBed) {
  dem::RegionZone3D z;
  z.id = "seal";
  z.label = "Seal";
  z.role = dem::ZoneRole::Mechanism;
  z.shape = dem::ZoneShape::Box;
  z.x = 0.0;
  z.y = 0.0;
  z.z = 0.0;
  z.half_x = 0.04;
  z.half_y = 0.04;
  z.half_z = 0.02;
  z.self_seal_threshold = 0.30;

  // Helper to push a dense cluster at a specific (x, y) location
  dem::ParticleBuffers buf;
  buf.reserve(512);
  const double r = 0.0086; // ~2.66e-6 m^3 sphere
  const double m = 0.003;

  // Case A: Only bottom half (y < 0) packed densely -> upper 8 sub-cells empty (void ratio >= 0.5)
  for (int ix = 0; ix < 4; ++ix) {
    for (int iy = 0; iy < 2; ++iy) {
      for (int iz = 0; iz < 2; ++iz) {
        const int idx = buf.count++;
        buf.id[idx] = idx + 1;
        buf.x[idx] = -0.03 + ix * 0.02;
        buf.y[idx] = -0.03 + iy * 0.02;
        buf.z[idx] = -0.01 + iz * 0.02;
        buf.radius[idx] = r;
        buf.mass[idx] = m;
        buf.current_zone_id[idx] = -1;
        buf.last_stable_zone_id[idx] = -1;
        buf.origin_zone_id[idx] = -1;
        buf.zone_enter_time[idx] = -1.0;
        buf.visited_zone_mask[idx] = 0ULL;
        buf.round_trip_count[idx] = 0;
        buf.round_trip_flag[idx] = 0;
        buf.carry_back_flag[idx] = 0;
      }
    }
  }

  dem::MeasurementGate3D gate;
  dem::TransportTracker tracker;
  std::vector<double> prev_x(buf.capacity, 0.0), prev_y(buf.capacity, 0.0), prev_z(buf.capacity, 0.0);

  tracker.reset({z}, 0.0);
  tracker.update_after_step(buf, gate, prev_x, prev_y, prev_z, 0.01, 0.01, 0.0, 0.0, 0.0, 0.0, 0.0);
  const auto& half_snap = tracker.zone_snapshots()[0];
  EXPECT_GT(half_snap.void_channel_area_ratio, 0.4);
  EXPECT_TRUE(half_snap.has_gas_leak_channel);
  EXPECT_LT(half_snap.min_local_packing_fraction, 0.05);

  // Case B: Fill upper half uniformly too -> all 16 sub-cells occupied
  for (int ix = 0; ix < 4; ++ix) {
    for (int iy = 2; iy < 4; ++iy) {
      for (int iz = 0; iz < 2; ++iz) {
        const int idx = buf.count++;
        buf.id[idx] = idx + 1;
        buf.x[idx] = -0.03 + ix * 0.02;
        buf.y[idx] = -0.03 + iy * 0.02;
        buf.z[idx] = -0.01 + iz * 0.02;
        buf.radius[idx] = r;
        buf.mass[idx] = m;
        buf.current_zone_id[idx] = -1;
        buf.last_stable_zone_id[idx] = -1;
        buf.origin_zone_id[idx] = -1;
        buf.zone_enter_time[idx] = -1.0;
        buf.visited_zone_mask[idx] = 0ULL;
        buf.round_trip_count[idx] = 0;
        buf.round_trip_flag[idx] = 0;
        buf.carry_back_flag[idx] = 0;
      }
    }
  }
  tracker.reset({z}, 0.0);
  tracker.update_after_step(buf, gate, prev_x, prev_y, prev_z, 0.01, 0.01, 0.0, 0.0, 0.0, 0.0, 0.0);
  const auto& full_snap = tracker.zone_snapshots()[0];
  EXPECT_NEAR(full_snap.void_channel_area_ratio, 0.0, 1e-9);
  EXPECT_FALSE(full_snap.has_gas_leak_channel);
  EXPECT_GT(full_snap.min_local_packing_fraction, 0.30);
}

TEST(TrackerAndSealingTest, HandlesOverlappingMechanismAndDirectChamberTransitions) {
  // Case A: Overlapping RightChamber (idx 0), LeftChamber (idx 1), Mechanism (idx 2, matching optimizeRotaryReactorSetup)
  {
    dem::PresetDefinition p;
    p.id = dem::PresetId::CustomMesh;
    p.bounds = {-1.0, 1.0, -1.0, 1.0, -1.0, 1.0};
    // Right overlaps z in [0.0, 0.5], Left overlaps z in [-0.5, 0.0], Mechanism sits at z in [-0.08, 0.08]
    p.zones.push_back({"zr", "Right Chamber", dem::ZoneRole::RightChamber, dem::ZoneShape::Box,
                       dem::ZoneCylinderAxis::Z, 0.0, 0.0, 0.25, 0.4, 0.4, 0.25, 0.4, 0.25, 0.25, true});
    p.zones.push_back({"zl", "Left Chamber", dem::ZoneRole::LeftChamber, dem::ZoneShape::Box,
                       dem::ZoneCylinderAxis::Z, 0.0, 0.0, -0.25, 0.4, 0.4, 0.25, 0.4, 0.25, 0.25, true});
    p.zones.push_back({"zm", "Mechanism", dem::ZoneRole::Mechanism, dem::ZoneShape::Box,
                       dem::ZoneCylinderAxis::Z, 0.0, 0.0, 0.0, 0.4, 0.4, 0.08, 0.4, 0.08, 0.35, true});

    dem::SimParams params;
    params.gravity = 0.0;
    params.air_drag = 0.0;
    params.fixed_dt_sub = 1.0e-3;
    params.particle_types[0].base_radius = 0.01;
    params.particle_types[0].density = 1000.0;

    dem::DEMSolver solver(p, params);
    solver.spawn_particle(0.0, 0.0, 0.25, 0, 0.0, 0.0, -0.8);

    const auto st = solver.step_substeps(70, 1.0e-2, params); // moves from z=0.25 to z=-0.31
    EXPECT_EQ(st.four_way.right_to_mech_count, 1);
    EXPECT_EQ(st.four_way.mech_to_left_count, 1);
    EXPECT_EQ(st.four_way.net_right_to_left_count, 1);
  }

  // Case B: Direct 2-chamber setup without Mechanism zone (Right <-> Left)
  {
    dem::PresetDefinition p;
    p.id = dem::PresetId::CustomMesh;
    p.bounds = {-1.0, 1.0, -1.0, 1.0, -1.0, 1.0};
    p.zones.push_back({"zr", "Right Chamber", dem::ZoneRole::RightChamber, dem::ZoneShape::Box,
                       dem::ZoneCylinderAxis::Z, 0.0, 0.0, 0.25, 0.4, 0.4, 0.15, 0.4, 0.15, 0.25, true});
    p.zones.push_back({"zl", "Left Chamber", dem::ZoneRole::LeftChamber, dem::ZoneShape::Box,
                       dem::ZoneCylinderAxis::Z, 0.0, 0.0, -0.25, 0.4, 0.4, 0.15, 0.4, 0.15, 0.25, true});

    dem::SimParams params;
    params.gravity = 0.0;
    params.air_drag = 0.0;
    params.fixed_dt_sub = 1.0e-3;
    params.particle_types[0].base_radius = 0.01;
    params.particle_types[0].density = 1000.0;

    dem::DEMSolver solver(p, params);
    solver.spawn_particle(0.0, 0.0, 0.20, 0, 0.0, 0.0, -0.6);

    auto st = solver.step_substeps(70, 1.0e-2, params); // moves Right -> Left
    EXPECT_EQ(st.four_way.right_to_mech_count, 1);
    EXPECT_EQ(st.four_way.mech_to_left_count, 1);
    EXPECT_EQ(st.four_way.net_right_to_left_count, 1);

    // Reverse particle back Left -> Right
    solver.mutable_buffers().vz[0] = 0.8;
    st = solver.step_substeps(70, 1.0e-2, params);
    EXPECT_EQ(st.four_way.left_to_mech_count, 1);
    EXPECT_EQ(st.four_way.mech_to_right_count, 1);
    EXPECT_EQ(st.four_way.carry_back_count, 1);
    EXPECT_EQ(st.four_way.net_right_to_left_count, 0);
  }
}

TEST(TrackerAndSealingTest, TracksPerTypeCountsAndMassesInsideEachZone) {
  dem::PresetDefinition p;
  p.id = dem::PresetId::CustomMesh;
  p.bounds = {-1.0, 1.0, -1.0, 1.0, -1.0, 1.0};
  p.zones.push_back({"zr", "Right Chamber", dem::ZoneRole::RightChamber, dem::ZoneShape::Box,
                     dem::ZoneCylinderAxis::Z, 0.0, 0.0, 0.25, 0.4, 0.4, 0.15, 0.4, 0.15, 0.25, true});
  p.zones.push_back({"zl", "Left Chamber", dem::ZoneRole::LeftChamber, dem::ZoneShape::Box,
                     dem::ZoneCylinderAxis::Z, 0.0, 0.0, -0.25, 0.4, 0.4, 0.15, 0.4, 0.15, 0.25, true});

  dem::SimParams params;
  params.gravity = 0.0;
  params.air_drag = 0.0;
  params.fixed_dt_sub = 1.0e-3;
  params.particle_types[0].base_radius = 0.01;
  params.particle_types[0].density = 1000.0;
  params.particle_types[1].base_radius = 0.01;
  params.particle_types[1].density = 2000.0;
  params.particle_types[2].base_radius = 0.01;
  params.particle_types[2].density = 3000.0;

  dem::DEMSolver solver(p, params);
  // Spawn 2 Type A and 1 Type B in Right Chamber; 1 Type B and 2 Type C in Left Chamber
  solver.spawn_particle(-0.05, 0.0, 0.25, 0, 0.0, 0.0, 0.0);
  solver.spawn_particle(0.05, 0.0, 0.25, 0, 0.0, 0.0, 0.0);
  solver.spawn_particle(0.0, 0.05, 0.25, 1, 0.0, 0.0, 0.0);

  solver.spawn_particle(-0.05, 0.0, -0.25, 1, 0.0, 0.0, 0.0);
  solver.spawn_particle(0.05, 0.0, -0.25, 2, 0.0, 0.0, 0.0);
  solver.spawn_particle(0.0, 0.05, -0.25, 2, 0.0, 0.0, 0.0);

  const auto st = solver.step(0.01, params);
  ASSERT_EQ(st.zones.size(), 2u);

  const auto& zr = st.zones[0];
  EXPECT_EQ(zr.inside_count, 3);
  EXPECT_EQ(zr.inside_type_counts[0], 2);
  EXPECT_EQ(zr.inside_type_counts[1], 1);
  EXPECT_EQ(zr.inside_type_counts[2], 0);
  EXPECT_NEAR(zr.inside_mass_kg,
              zr.inside_type_mass_kg[0] + zr.inside_type_mass_kg[1] + zr.inside_type_mass_kg[2],
              1e-12);
  EXPECT_GT(zr.inside_type_mass_kg[0], 0.0);
  EXPECT_GT(zr.inside_type_mass_kg[1], 0.0);
  EXPECT_DOUBLE_EQ(zr.inside_type_mass_kg[2], 0.0);

  const auto& zl = st.zones[1];
  EXPECT_EQ(zl.inside_count, 3);
  EXPECT_EQ(zl.inside_type_counts[0], 0);
  EXPECT_EQ(zl.inside_type_counts[1], 1);
  EXPECT_EQ(zl.inside_type_counts[2], 2);
  EXPECT_NEAR(zl.inside_mass_kg,
              zl.inside_type_mass_kg[0] + zl.inside_type_mass_kg[1] + zl.inside_type_mass_kg[2],
              1e-12);
  EXPECT_DOUBLE_EQ(zl.inside_type_mass_kg[0], 0.0);
  EXPECT_GT(zl.inside_type_mass_kg[1], 0.0);
  EXPECT_GT(zl.inside_type_mass_kg[2], 0.0);
}

TEST(TrackerAndSealingTest, CustomZoneAtIndexZeroDoesNotInterfereWithFourWayOrRoundTrips) {
  // Case A: Custom zone ("zone-mesh") at index 0 overlapping LeftChamber & RightChamber
  {
    dem::PresetDefinition p;
    p.id = dem::PresetId::CustomMesh;
    p.bounds = {-1.0, 1.0, -1.0, 1.0, -1.0, 1.0};
    p.zones.push_back({"zone-mesh", "メッシュ領域", dem::ZoneRole::Custom, dem::ZoneShape::Box,
                       dem::ZoneCylinderAxis::Z, 0.0, 0.0, 0.0, 0.5, 0.5, 0.4, 0.5, 0.4, 0.25, true});
    p.zones.push_back({"zl", "Left Chamber", dem::ZoneRole::LeftChamber, dem::ZoneShape::Box,
                       dem::ZoneCylinderAxis::Z, 0.0, 0.0, -0.25, 0.4, 0.4, 0.15, 0.4, 0.15, 0.25, true});
    p.zones.push_back({"zr", "Right Chamber", dem::ZoneRole::RightChamber, dem::ZoneShape::Box,
                       dem::ZoneCylinderAxis::Z, 0.0, 0.0, 0.25, 0.4, 0.4, 0.15, 0.4, 0.15, 0.25, true});

    dem::SimParams params;
    params.gravity = 0.0;
    params.air_drag = 0.0;
    params.fixed_dt_sub = 1.0e-3;
    params.particle_types[0].base_radius = 0.01;
    params.particle_types[0].density = 1000.0;

    dem::DEMSolver solver(p, params);
    // Moves cleanly Right (z=+0.25) -> Left (z=-0.25) across the overlapping Custom zone at z=0
    solver.spawn_particle(0.0, 0.0, 0.25, 0, 0.0, 0.0, -0.8);
    const auto st = solver.step_substeps(70, 1.0e-2, params);

    EXPECT_EQ(st.four_way.right_to_mech_count, 1);
    EXPECT_EQ(st.four_way.mech_to_left_count, 1);
    EXPECT_EQ(st.four_way.left_to_mech_count, 0);
    EXPECT_EQ(st.four_way.mech_to_right_count, 0);
    EXPECT_EQ(st.four_way.net_right_to_left_count, 1);
    EXPECT_EQ(st.four_way.round_trip_particles, 0);
    EXPECT_EQ(st.four_way.carry_back_count, 0);
  }

  // Case B: Same-role hop (Right1 -> Right2) does not trigger round-trip, and Right2 carry-back is detected
  {
    dem::PresetDefinition p;
    p.id = dem::PresetId::CustomMesh;
    p.bounds = {-1.0, 1.0, -1.0, 1.0, -1.0, 1.0};
    p.zones.push_back({"zr1", "Right 1", dem::ZoneRole::RightChamber, dem::ZoneShape::Box,
                       dem::ZoneCylinderAxis::Z, 0.0, 0.0, 0.45, 0.4, 0.4, 0.10, 0.4, 0.10, 0.25, true});
    p.zones.push_back({"zr2", "Right 2", dem::ZoneRole::RightChamber, dem::ZoneShape::Box,
                       dem::ZoneCylinderAxis::Z, 0.0, 0.0, 0.22, 0.4, 0.4, 0.10, 0.4, 0.10, 0.25, true});
    p.zones.push_back({"zm", "Mechanism", dem::ZoneRole::Mechanism, dem::ZoneShape::Box,
                       dem::ZoneCylinderAxis::Z, 0.0, 0.0, 0.0, 0.4, 0.4, 0.08, 0.4, 0.08, 0.35, true});
    p.zones.push_back({"zl", "Left", dem::ZoneRole::LeftChamber, dem::ZoneShape::Box,
                       dem::ZoneCylinderAxis::Z, 0.0, 0.0, -0.25, 0.4, 0.4, 0.15, 0.4, 0.15, 0.25, true});

    dem::SimParams params;
    params.gravity = 0.0;
    params.air_drag = 0.0;
    params.fixed_dt_sub = 1.0e-3;
    params.particle_types[0].base_radius = 0.01;
    params.particle_types[0].density = 1000.0;

    dem::DEMSolver solver(p, params);
    // P0: Right1 -> Right2 -> Right1 (same-role hops only -> zero round trips)
    solver.spawn_particle(-0.1, 0.0, 0.45, 0, 0.0, 0.0, -0.6);
    // P1: starts in Right2 -> Mech -> back to Right2 (carry-back on second RightChamber zone)
    solver.spawn_particle(0.1, 0.0, 0.22, 0, 0.0, 0.0, -0.5);

    solver.step_substeps(45, 1.0e-2, params);
    solver.mutable_buffers().vz[0] = 0.6;
    solver.mutable_buffers().vz[1] = 0.5;
    const auto st = solver.step_substeps(45, 1.0e-2, params);

    EXPECT_EQ(st.four_way.carry_back_count, 1);
    EXPECT_EQ(st.four_way.round_trip_particles, 1); // Only P1 (Right2 -> Mech -> Right2), not P0
  }
}

TEST(TrackerAndSealingTest, WaitForSpawnersLocksRotationUntilFillCompletesThenStartsAtZero) {
  auto preset = dem::make_rotary_kiln_preset();
  preset.spawn_points.clear();
  preset.initial_fill.enabled = false;

  dem::SpawnPoint3D sp;
  sp.id = "sp-fill";
  sp.x = 0.0;
  sp.y = 0.06;
  sp.z = 0.17;
  sp.radius = 0.06;
  sp.quantity = 20;
  sp.rate = 100.0; // ~0.20s to finish spawning 20 particles
  sp.enabled = true;
  preset.spawn_points.push_back(sp);

  dem::SimParams params;
  params.preset_id = dem::PresetId::RotaryKiln;
  params.gravity = 9.80665;
  params.drum_speed = 4.0;
  params.fixed_dt_sub = 5.0e-5;
  params.max_substeps = 1000;
  params.particle_types[0].base_radius = 0.02;
  params.particle_types[0].density = 1150.0;
  params.particle_types[0].youngs_modulus = 5.0e6;
  params.settling.enabled = true;
  params.settling.wait_for_spawners = true;
  params.settling.max_settling_time_s = 0.0; // Immediate rotation start right after fill completes
  params.settling.ramp_up_time_s = 0.0;

  dem::DEMSolver solver(preset, params);
  ASSERT_EQ(solver.phase(), dem::SolverPhase::Settling);

  // While spawning (< 0.20s), rotation stays locked and phase remains Settling
  dem::SimStats st{};
  for (int i = 0; i < 5; ++i) {
    st = solver.step(0.02, params); // 0.10s elapsed (~10 particles)
    if (solver.phase() == dem::SolverPhase::Settling) {
      EXPECT_DOUBLE_EQ(st.total_rotation_angle_rad, 0.0);
      EXPECT_DOUBLE_EQ(st.rpm, 0.0);
    }
  }
  EXPECT_EQ(solver.phase(), dem::SolverPhase::Settling);
  EXPECT_LT(st.particle_count, 20);

  // Continue until all 20 particles finish spawning -> immediately transitions to Active at sim_time=0
  int guard = 0;
  while (solver.phase() == dem::SolverPhase::Settling && guard++ < 40) {
    st = solver.step(0.02, params);
  }
  ASSERT_EQ(solver.phase(), dem::SolverPhase::Active);
  st = solver.get_stats();
  EXPECT_EQ(st.particle_count, 20);
  EXPECT_DOUBLE_EQ(st.sim_time, 0.0);
  EXPECT_DOUBLE_EQ(st.total_rotation_angle_rad, 0.0);

  // Step into Active phase -> rotation advances from 0
  for (int i = 0; i < 5; ++i) {
    st = solver.step(0.02, params);
  }
  EXPECT_NEAR(st.sim_time, 0.10, 1e-6);
  EXPECT_NEAR(st.total_rotation_angle_rad, 0.40, 1e-4);
}

TEST(TrackerAndSealingTest, DualChamberBatchFillPlacesRequestedCountsAndTypesInRightAndLeft) {
  dem::PresetDefinition p;
  p.id = dem::PresetId::CustomMesh;
  p.bounds = {-0.5, 0.5, -0.5, 0.5, -0.5, 0.5};
  p.zones.push_back({"zr", "Right Chamber", dem::ZoneRole::RightChamber, dem::ZoneShape::Box,
                     dem::ZoneCylinderAxis::Z, 0.0, 0.0, 0.25, 0.25, 0.25, 0.15, 0.25, 0.15, 0.25, true});
  p.zones.push_back({"zl", "Left Chamber", dem::ZoneRole::LeftChamber, dem::ZoneShape::Box,
                     dem::ZoneCylinderAxis::Z, 0.0, 0.0, -0.25, 0.25, 0.25, 0.15, 0.25, 0.15, 0.25, true});

  p.initial_fill.enabled = true;
  p.initial_fill.right_count = 30;
  p.initial_fill.left_count = 20;
  p.initial_fill.right_particle_type = 0;
  p.initial_fill.left_particle_type = 1;
  p.initial_fill.count = 50;

  dem::SimParams params;
  params.gravity = 0.0;
  params.fixed_dt_sub = 1.0e-4;
  params.particle_types[0].base_radius = 0.015;
  params.particle_types[0].density = 1100.0;
  params.particle_types[1].enabled = true;
  params.particle_types[1].base_radius = 0.015;
  params.particle_types[1].density = 1200.0;

  dem::DEMSolver solver(p, params);
  const auto st = solver.step(0.01, params);
  ASSERT_EQ(st.zones.size(), 2u);
  EXPECT_EQ(st.particle_count, 50);

  // Zone 0 is RightChamber -> 30 Type A particles
  EXPECT_EQ(st.zones[0].inside_count, 30);
  EXPECT_EQ(st.zones[0].inside_type_counts[0], 30);
  EXPECT_EQ(st.zones[0].inside_type_counts[1], 0);

  // Zone 1 is LeftChamber -> 20 Type B particles
  EXPECT_EQ(st.zones[1].inside_count, 20);
  EXPECT_EQ(st.zones[1].inside_type_counts[0], 0);
  EXPECT_EQ(st.zones[1].inside_type_counts[1], 20);
}
