#include "dem/contact.hpp"
#include "dem/mesh_bvh.hpp"
#include "dem/presets.hpp"
#include "dem/solver.hpp"
#include "dem/types.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <pybind11/numpy.h>
#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

namespace py = pybind11;
using namespace dem;

namespace {

template <typename T>
py::array_t<T> make_1d_copy(const std::vector<T>& src, int count) {
  py::array_t<T> out(py::array::ShapeContainer{static_cast<py::ssize_t>(count)});
  if (count > 0) {
    std::copy_n(src.data(), count, out.mutable_data());
  }
  return out;
}

py::array_t<double> make_vec3_copy(const std::vector<double>& a,
                                   const std::vector<double>& b,
                                   const std::vector<double>& c,
                                   int count) {
  py::array_t<double> out({count, 3});
  auto buf = out.mutable_unchecked<2>();
  for (int i = 0; i < count; ++i) {
    buf(i, 0) = a[i];
    buf(i, 1) = b[i];
    buf(i, 2) = c[i];
  }
  return out;
}

py::bytes pack_compact_frame_bytes(const DEMSolver& s, int max_render_particles) {
  const auto& b = s.buffers();
  const int total = b.count;
  const int cap = (max_render_particles > 0) ? max_render_particles : total;
  const int rendered = std::min(total, cap);
  const double sim_t = s.sim_time();

  constexpr uint32_t kMagic = 0x4D454443u; // "CDEM" LE
  constexpr size_t kHeaderBytes = 16;
  constexpr size_t kStrideBytes = 36; // 7 * f32 + u32 + i32
  std::vector<uint8_t> raw(kHeaderBytes + static_cast<size_t>(rendered) * kStrideBytes);

  uint32_t header[4] = {
      kMagic,
      static_cast<uint32_t>(total),
      static_cast<uint32_t>(rendered),
      0u,
  };
  std::memcpy(raw.data(), header, kHeaderBytes);

  struct alignas(4) CompactParticleRecord {
    float x;
    float y;
    float z;
    float radius;
    float speed;
    float contact_force;
    float age_sec;
    uint32_t packed_type_flags;
    int32_t zone_id;
  };
  static_assert(sizeof(CompactParticleRecord) == kStrideBytes);

  uint8_t* dst = raw.data() + kHeaderBytes;
  for (int k = 0; k < rendered; ++k) {
    const int idx = (rendered == total)
                        ? k
                        : static_cast<int>((static_cast<int64_t>(k) * total) / rendered);
    const double vx = b.vx[idx];
    const double vy = b.vy[idx];
    const double vz = b.vz[idx];
    const double enter_t = b.zone_enter_time[idx];
    const double age = (enter_t >= 0.0) ? (sim_t - enter_t) : (sim_t - b.birth_time[idx]);

    CompactParticleRecord rec{};
    rec.x = static_cast<float>(b.x[idx]);
    rec.y = static_cast<float>(b.y[idx]);
    rec.z = static_cast<float>(b.z[idx]);
    rec.radius = static_cast<float>(b.radius[idx]);
    rec.speed = static_cast<float>(std::sqrt(vx * vx + vy * vy + vz * vz));
    rec.contact_force = static_cast<float>(b.contact_force[idx]);
    rec.age_sec = static_cast<float>(std::max(0.0, age));
    rec.packed_type_flags =
        static_cast<uint32_t>(b.type[idx]) |
        (static_cast<uint32_t>(b.round_trip_flag[idx] != 0 ? 1u : 0u) << 8u) |
        (static_cast<uint32_t>(b.carry_back_flag[idx] != 0 ? 1u : 0u) << 9u);
    rec.zone_id = b.current_zone_id[idx];

    std::memcpy(dst + static_cast<size_t>(k) * kStrideBytes, &rec, kStrideBytes);
  }

  return py::bytes(reinterpret_cast<const char*>(raw.data()), raw.size());
}

} // namespace

PYBIND11_MODULE(dem_sim, m) {
  m.doc() = "C++20 / OpenMP / Eigen 64-bit DEM Solver for Self-Sealing Particle Transfer";

  py::enum_<ContactModel>(m, "ContactModel")
      .value("Linear", ContactModel::Linear)
      .value("HertzMindlin", ContactModel::HertzMindlin);

  py::enum_<RollingModel>(m, "RollingModel")
      .value("CoulombSimple", RollingModel::CoulombSimple)
      .value("TypeCElasticPlastic", RollingModel::TypeCElasticPlastic);

  py::enum_<ParticleDistType>(m, "ParticleDistType")
      .value("Fixed", ParticleDistType::Fixed)
      .value("Uniform", ParticleDistType::Uniform)
      .value("Normal", ParticleDistType::Normal);

  py::enum_<SpawnOrder>(m, "SpawnOrder")
      .value("Random", SpawnOrder::Random)
      .value("Layered", SpawnOrder::Layered);

  py::enum_<MeshMotionMode>(m, "MeshMotionMode")
      .value("Stationary", MeshMotionMode::None)
      .value("None", MeshMotionMode::None)
      .value("RotateX", MeshMotionMode::RotateX)
      .value("RotateY", MeshMotionMode::RotateY)
      .value("RotateZ", MeshMotionMode::RotateZ)
      .value("VibrateX", MeshMotionMode::VibrateX)
      .value("VibrateY", MeshMotionMode::VibrateY)
      .value("TranslateY", MeshMotionMode::TranslateY);

  py::enum_<ZoneShape>(m, "ZoneShape")
      .value("Box", ZoneShape::Box)
      .value("Cylinder", ZoneShape::Cylinder);

  py::enum_<ZoneCylinderAxis>(m, "ZoneCylinderAxis")
      .value("X", ZoneCylinderAxis::X)
      .value("Y", ZoneCylinderAxis::Y)
      .value("Z", ZoneCylinderAxis::Z);

  py::enum_<ZoneRole>(m, "ZoneRole")
      .value("Custom", ZoneRole::Custom)
      .value("RightChamber", ZoneRole::RightChamber)
      .value("Mechanism", ZoneRole::Mechanism)
      .value("LeftChamber", ZoneRole::LeftChamber);

  py::enum_<GateAxis>(m, "GateAxis")
      .value("X", GateAxis::X)
      .value("Y", GateAxis::Y)
      .value("Z", GateAxis::Z);

  py::enum_<PresetId>(m, "PresetId")
      .value("Hopper", PresetId::Hopper)
      .value("TwoChamber", PresetId::TwoChamber)
      .value("RotatingDrum", PresetId::RotatingDrum)
      .value("RotaryKiln", PresetId::RotaryKiln)
      .value("CustomMesh", PresetId::CustomMesh);

  py::enum_<StabilityStatus>(m, "StabilityStatus")
      .value("Stable", StabilityStatus::Stable)
      .value("Warning", StabilityStatus::Warning)
      .value("Unstable", StabilityStatus::Unstable);

  py::enum_<InitialFillTargetZone>(m, "InitialFillTargetZone")
      .value("CustomBounds", InitialFillTargetZone::CustomBounds)
      .value("RightChamber", InitialFillTargetZone::RightChamber)
      .value("LeftChamber", InitialFillTargetZone::LeftChamber);

  py::enum_<SolverPhase>(m, "SolverPhase")
      .value("Settling", SolverPhase::Settling)
      .value("Active", SolverPhase::Active);

  py::class_<Vec3>(m, "Vec3")
      .def(py::init<>())
      .def(py::init<double, double, double>())
      .def_readwrite("x", &Vec3::x)
      .def_readwrite("y", &Vec3::y)
      .def_readwrite("z", &Vec3::z);

  py::class_<DomainBounds3D>(m, "DomainBounds3D")
      .def(py::init<>())
      .def_readwrite("min_x", &DomainBounds3D::min_x)
      .def_readwrite("max_x", &DomainBounds3D::max_x)
      .def_readwrite("min_y", &DomainBounds3D::min_y)
      .def_readwrite("max_y", &DomainBounds3D::max_y)
      .def_readwrite("min_z", &DomainBounds3D::min_z)
      .def_readwrite("max_z", &DomainBounds3D::max_z);

  py::class_<ParticleTypeConfig>(m, "ParticleTypeConfig")
      .def(py::init<>())
      .def_readwrite("type", &ParticleTypeConfig::type)
      .def_readwrite("label", &ParticleTypeConfig::label)
      .def_readwrite("enabled", &ParticleTypeConfig::enabled)
      .def_readwrite("ratio", &ParticleTypeConfig::ratio)
      .def_readwrite("base_radius", &ParticleTypeConfig::base_radius)
      .def_readwrite("density", &ParticleTypeConfig::density)
      .def_readwrite("youngs_modulus", &ParticleTypeConfig::youngs_modulus)
      .def_readwrite("poisson_ratio", &ParticleTypeConfig::poisson_ratio)
      .def_readwrite("linear_kn", &ParticleTypeConfig::linear_kn)
      .def_readwrite("linear_kt", &ParticleTypeConfig::linear_kt)
      .def_readwrite("use_explicit_linear_k", &ParticleTypeConfig::use_explicit_linear_k)
      .def_readwrite("psd_mode", &ParticleTypeConfig::psd_mode)
      .def_readwrite("psd_spread", &ParticleTypeConfig::psd_spread)
      .def_readwrite("psd_sigma", &ParticleTypeConfig::psd_sigma);

  py::class_<PairInteraction>(m, "PairInteraction")
      .def(py::init<>())
      .def_readwrite("restitution", &PairInteraction::restitution)
      .def_readwrite("sliding_friction", &PairInteraction::sliding_friction)
      .def_readwrite("rolling_friction", &PairInteraction::rolling_friction)
      .def_readwrite("rolling_stiffness_ratio", &PairInteraction::rolling_stiffness_ratio)
      .def_readwrite("rolling_damping_ratio", &PairInteraction::rolling_damping_ratio)
      .def_readwrite("cohesion", &PairInteraction::cohesion);

  py::class_<WallMaterialConfig>(m, "WallMaterialConfig")
      .def(py::init<>())
      .def_readwrite("label", &WallMaterialConfig::label)
      .def_readwrite("particle_pairs", &WallMaterialConfig::particle_pairs)
      .def_readwrite("youngs_modulus", &WallMaterialConfig::youngs_modulus)
      .def_readwrite("poisson_ratio", &WallMaterialConfig::poisson_ratio);

  py::class_<InteractionMatrixConfig>(m, "InteractionMatrixConfig")
      .def(py::init<>())
      .def_readwrite("particle_pairs", &InteractionMatrixConfig::particle_pairs)
      .def_readwrite("wall_pairs", &InteractionMatrixConfig::wall_pairs)
      .def_readwrite("wall_youngs_modulus", &InteractionMatrixConfig::wall_youngs_modulus)
      .def_readwrite("wall_poisson_ratio", &InteractionMatrixConfig::wall_poisson_ratio)
      .def_readwrite("wall_materials", &InteractionMatrixConfig::wall_materials);

  py::class_<QuadWall3D>(m, "QuadWall3D")
      .def(py::init<>())
      .def_readwrite("center", &QuadWall3D::center)
      .def_readwrite("u_axis", &QuadWall3D::u_axis)
      .def_readwrite("v_axis", &QuadWall3D::v_axis)
      .def_readwrite("normal", &QuadWall3D::normal)
      .def_readwrite("half_u", &QuadWall3D::half_u)
      .def_readwrite("half_v", &QuadWall3D::half_v)
      .def_readwrite("rotating", &QuadWall3D::rotating);

  py::class_<CylinderWall3D>(m, "CylinderWall3D")
      .def(py::init<>())
      .def_readwrite("center", &CylinderWall3D::center)
      .def_readwrite("radius", &CylinderWall3D::radius)
      .def_readwrite("half_length", &CylinderWall3D::half_length)
      .def_readwrite("closed_caps", &CylinderWall3D::closed_caps)
      .def_readwrite("rotating", &CylinderWall3D::rotating);

  py::class_<ConeWall3D>(m, "ConeWall3D")
      .def(py::init<>())
      .def_readwrite("center", &ConeWall3D::center)
      .def_readwrite("y_bottom", &ConeWall3D::y_bottom)
      .def_readwrite("y_top", &ConeWall3D::y_top)
      .def_readwrite("r_bottom", &ConeWall3D::r_bottom)
      .def_readwrite("r_top", &ConeWall3D::r_top)
      .def_readwrite("rotating", &ConeWall3D::rotating);

  py::class_<MeshPart3D>(m, "MeshPart3D")
      .def(py::init<>())
      .def_readwrite("name", &MeshPart3D::name)
      .def_readwrite("is_stationary", &MeshPart3D::is_stationary)
      .def_readwrite("material_id", &MeshPart3D::material_id)
      .def_readwrite("vertices", &MeshPart3D::vertices);

  py::class_<SpawnPoint3D>(m, "SpawnPoint3D")
      .def(py::init<>())
      .def_readwrite("id", &SpawnPoint3D::id)
      .def_readwrite("label", &SpawnPoint3D::label)
      .def_readwrite("x", &SpawnPoint3D::x)
      .def_readwrite("y", &SpawnPoint3D::y)
      .def_readwrite("z", &SpawnPoint3D::z)
      .def_readwrite("radius", &SpawnPoint3D::radius)
      .def_readwrite("quantity", &SpawnPoint3D::quantity)
      .def_readwrite("emitted", &SpawnPoint3D::emitted)
      .def_readwrite("rate", &SpawnPoint3D::rate)
      .def_readwrite("use_global_rate", &SpawnPoint3D::use_global_rate)
      .def_readwrite("enabled", &SpawnPoint3D::enabled)
      .def_readwrite("particle_type", &SpawnPoint3D::particle_type)
      .def_readwrite("spawn_order", &SpawnPoint3D::spawn_order)
      .def_readwrite("initial_velocity", &SpawnPoint3D::initial_velocity)
      .def_readwrite("spread_angle_deg", &SpawnPoint3D::spread_angle_deg);

  py::class_<InitialFillConfig>(m, "InitialFillConfig")
      .def(py::init<>())
      .def_readwrite("enabled", &InitialFillConfig::enabled)
      .def_readwrite("is_cylinder", &InitialFillConfig::is_cylinder)
      .def_readwrite("box", &InitialFillConfig::box)
      .def_readwrite("center", &InitialFillConfig::center)
      .def_readwrite("radius", &InitialFillConfig::radius)
      .def_readwrite("half_length", &InitialFillConfig::half_length)
      .def_readwrite("count", &InitialFillConfig::count)
      .def_readwrite("right_count", &InitialFillConfig::right_count)
      .def_readwrite("left_count", &InitialFillConfig::left_count)
      .def_readwrite("right_particle_type", &InitialFillConfig::right_particle_type)
      .def_readwrite("left_particle_type", &InitialFillConfig::left_particle_type)
      .def_readwrite("target_zone", &InitialFillConfig::target_zone)
      .def_readwrite("target_mass_kg", &InitialFillConfig::target_mass_kg)
      .def_readwrite("avoid_mesh_collision", &InitialFillConfig::avoid_mesh_collision);

  py::class_<SettlingConfig>(m, "SettlingConfig")
      .def(py::init<>())
      .def_readwrite("enabled", &SettlingConfig::enabled)
      .def_readwrite("wait_for_spawners", &SettlingConfig::wait_for_spawners)
      .def_readwrite("max_settling_time_s", &SettlingConfig::max_settling_time_s)
      .def_readwrite("min_settling_time_s", &SettlingConfig::min_settling_time_s)
      .def_readwrite("velocity_threshold_m_s", &SettlingConfig::velocity_threshold_m_s)
      .def_readwrite("ke_per_particle_tol_j", &SettlingConfig::ke_per_particle_tol_j)
      .def_readwrite("settling_air_drag", &SettlingConfig::settling_air_drag)
      .def_readwrite("ramp_up_time_s", &SettlingConfig::ramp_up_time_s);

  py::class_<MeasurementGate3D>(m, "MeasurementGate3D")
      .def(py::init<>())
      .def_readwrite("axis", &MeasurementGate3D::axis)
      .def_readwrite("value", &MeasurementGate3D::value)
      .def_readwrite("min_a", &MeasurementGate3D::min_a)
      .def_readwrite("max_a", &MeasurementGate3D::max_a)
      .def_readwrite("min_b", &MeasurementGate3D::min_b)
      .def_readwrite("max_b", &MeasurementGate3D::max_b)
      .def_readwrite("label", &MeasurementGate3D::label)
      .def_readwrite("forward_positive", &MeasurementGate3D::forward_positive);

  py::class_<RegionZone3D>(m, "RegionZone3D")
      .def(py::init<>())
      .def_readwrite("id", &RegionZone3D::id)
      .def_readwrite("label", &RegionZone3D::label)
      .def_readwrite("role", &RegionZone3D::role)
      .def_readwrite("shape", &RegionZone3D::shape)
      .def_readwrite("axis", &RegionZone3D::axis)
      .def_readwrite("x", &RegionZone3D::x)
      .def_readwrite("y", &RegionZone3D::y)
      .def_readwrite("z", &RegionZone3D::z)
      .def_readwrite("half_x", &RegionZone3D::half_x)
      .def_readwrite("half_y", &RegionZone3D::half_y)
      .def_readwrite("half_z", &RegionZone3D::half_z)
      .def_readwrite("radius", &RegionZone3D::radius)
      .def_readwrite("half_length", &RegionZone3D::half_length)
      .def_readwrite("self_seal_threshold", &RegionZone3D::self_seal_threshold)
      .def_readwrite("enabled", &RegionZone3D::enabled)
      .def_readwrite("effective_volume_m3", &RegionZone3D::effective_volume_m3)
      .def_readwrite("void_volume_fraction", &RegionZone3D::void_volume_fraction)
      .def_readwrite("effective_seal_length_m", &RegionZone3D::effective_seal_length_m)
      .def_readwrite("auto_calibrate_volume", &RegionZone3D::auto_calibrate_volume);

  py::class_<PresetDefinition>(m, "PresetDefinition")
      .def(py::init<>())
      .def_readwrite("id", &PresetDefinition::id)
      .def_readwrite("name", &PresetDefinition::name)
      .def_readwrite("bounds", &PresetDefinition::bounds)
      .def_readwrite("quads", &PresetDefinition::quads)
      .def_readwrite("cylinders", &PresetDefinition::cylinders)
      .def_readwrite("cones", &PresetDefinition::cones)
      .def_readwrite("mesh_parts", &PresetDefinition::mesh_parts)
      .def_readwrite("has_rotating_drum", &PresetDefinition::has_rotating_drum)
      .def_readwrite("drum_center", &PresetDefinition::drum_center)
      .def_readwrite("drum_radius", &PresetDefinition::drum_radius)
      .def_readwrite("drum_half_length", &PresetDefinition::drum_half_length)
      .def_readwrite("default_drum_speed", &PresetDefinition::default_drum_speed)
      .def_readwrite("initial_fill", &PresetDefinition::initial_fill)
      .def_readwrite("measurement_gate", &PresetDefinition::measurement_gate)
      .def_readwrite("spawn_points", &PresetDefinition::spawn_points)
      .def_readwrite("zones", &PresetDefinition::zones);

  py::class_<SimParams>(m, "SimParams")
      .def(py::init<>())
      .def_readwrite("preset_id", &SimParams::preset_id)
      .def_readwrite("gravity", &SimParams::gravity)
      .def_readwrite("air_drag", &SimParams::air_drag)
      .def_readwrite("contact_model", &SimParams::contact_model)
      .def_readwrite("rolling_model", &SimParams::rolling_model)
      .def_readwrite("fixed_dt_sub", &SimParams::fixed_dt_sub)
      .def_readwrite("rayleigh_fraction", &SimParams::rayleigh_fraction)
      .def_readwrite("max_substeps", &SimParams::max_substeps)
      .def_readwrite("enable_kn_cap", &SimParams::enable_kn_cap)
      .def_readwrite("enable_depenetration", &SimParams::enable_depenetration)
      .def_readwrite("enable_mesh_edge_dedup", &SimParams::enable_mesh_edge_dedup)
      .def_readwrite("inflow_rate", &SimParams::inflow_rate)
      .def_readwrite("drum_speed", &SimParams::drum_speed)
      .def_readwrite("mesh_motion_mode", &SimParams::mesh_motion_mode)
      .def_readwrite("mesh_motion_speed", &SimParams::mesh_motion_speed)
      .def_readwrite("mesh_vibration_amp", &SimParams::mesh_vibration_amp)
      .def_readwrite("mesh_translate_distance_m", &SimParams::mesh_translate_distance_m)
      .def_readwrite("initial_rotation_angle_deg", &SimParams::initial_rotation_angle_deg)
      .def_readwrite("seed", &SimParams::seed)
      .def_readwrite("enable_openmp", &SimParams::enable_openmp)
      .def_readwrite("num_threads", &SimParams::num_threads)
      .def_readwrite("particle_types", &SimParams::particle_types)
      .def_readwrite("interaction_matrix", &SimParams::interaction_matrix)
      .def_readwrite("settling", &SimParams::settling);

  py::class_<MeshTransformState>(m, "MeshTransformState")
      .def_readonly("pos_x", &MeshTransformState::pos_x)
      .def_readonly("pos_y", &MeshTransformState::pos_y)
      .def_readonly("pos_z", &MeshTransformState::pos_z)
      .def_readonly("rot_x", &MeshTransformState::rot_x)
      .def_readonly("rot_y", &MeshTransformState::rot_y)
      .def_readonly("rot_z", &MeshTransformState::rot_z)
      .def_readonly("angle", &MeshTransformState::angle);

  py::class_<EnergyMomentumStats>(m, "EnergyMomentumStats")
      .def_readonly("translational_ke", &EnergyMomentumStats::translational_ke)
      .def_readonly("rotational_ke", &EnergyMomentumStats::rotational_ke)
      .def_readonly("potential_energy", &EnergyMomentumStats::potential_energy)
      .def_readonly("total_mechanical_energy", &EnergyMomentumStats::total_mechanical_energy)
      .def_readonly("linear_momentum", &EnergyMomentumStats::linear_momentum)
      .def_readonly("angular_momentum", &EnergyMomentumStats::angular_momentum)
      .def_readonly("cumulative_wall_work", &EnergyMomentumStats::cumulative_wall_work);

  py::class_<SolverDiagnostics>(m, "SolverDiagnostics")
      .def_readonly("particle_pair_overflows", &SolverDiagnostics::particle_pair_overflows)
      .def_readonly("wall_pair_overflows", &SolverDiagnostics::wall_pair_overflows)
      .def_readonly("mesh_pair_overflows", &SolverDiagnostics::mesh_pair_overflows)
      .def_readonly("depenetration_events", &SolverDiagnostics::depenetration_events)
      .def_readonly("kn_cap_activations", &SolverDiagnostics::kn_cap_activations)
      .def_readonly("rayleigh_dt_min", &SolverDiagnostics::rayleigh_dt_min)
      .def_readonly("dt_sub_used", &SolverDiagnostics::dt_sub_used)
      .def_readonly("last_substeps", &SolverDiagnostics::last_substeps)
      .def_readonly("max_substeps_hit", &SolverDiagnostics::max_substeps_hit)
      .def_readonly("max_substeps_hit_count", &SolverDiagnostics::max_substeps_hit_count)
      .def_readonly("max_overlap_ratio", &SolverDiagnostics::max_overlap_ratio)
      .def_readonly("mesh_edge_dedup_count", &SolverDiagnostics::mesh_edge_dedup_count)
      .def_readonly("stability", &SolverDiagnostics::stability);

  py::class_<ZoneMetricsSnapshot>(m, "ZoneMetricsSnapshot")
      .def_readonly("id", &ZoneMetricsSnapshot::id)
      .def_readonly("label", &ZoneMetricsSnapshot::label)
      .def_readonly("role", &ZoneMetricsSnapshot::role)
      .def_readonly("inside_count", &ZoneMetricsSnapshot::inside_count)
      .def_readonly("inside_mass_kg", &ZoneMetricsSnapshot::inside_mass_kg)
      .def_readonly("inside_type_counts", &ZoneMetricsSnapshot::inside_type_counts)
      .def_readonly("inside_type_mass_kg", &ZoneMetricsSnapshot::inside_type_mass_kg)
      .def_readonly("initial_inside_count", &ZoneMetricsSnapshot::initial_inside_count)
      .def_readonly("initial_inside_mass_kg", &ZoneMetricsSnapshot::initial_inside_mass_kg)
      .def_readonly("packing_fraction", &ZoneMetricsSnapshot::packing_fraction)
      .def_readonly("porosity", &ZoneMetricsSnapshot::porosity)
      .def_readonly("is_self_sealed", &ZoneMetricsSnapshot::is_self_sealed)
      .def_readonly("min_local_packing_fraction", &ZoneMetricsSnapshot::min_local_packing_fraction)
      .def_readonly("void_channel_area_ratio", &ZoneMetricsSnapshot::void_channel_area_ratio)
      .def_readonly("has_gas_leak_channel", &ZoneMetricsSnapshot::has_gas_leak_channel)
      .def_readonly("entered_count", &ZoneMetricsSnapshot::entered_count)
      .def_readonly("exited_count", &ZoneMetricsSnapshot::exited_count)
      .def_readonly("entered_mass_kg", &ZoneMetricsSnapshot::entered_mass_kg)
      .def_readonly("exited_mass_kg", &ZoneMetricsSnapshot::exited_mass_kg)
      .def_readonly("mean_rtd_s", &ZoneMetricsSnapshot::mean_rtd_s)
      .def_readonly("active_mean_age_s", &ZoneMetricsSnapshot::active_mean_age_s)
      .def_readonly("ergun_pressure_drop_pa", &ZoneMetricsSnapshot::ergun_pressure_drop_pa)
      .def_readonly("geometric_volume_m3", &ZoneMetricsSnapshot::geometric_volume_m3)
      .def_readonly("effective_volume_m3", &ZoneMetricsSnapshot::effective_volume_m3);

  py::class_<FourWayTransportStats>(m, "FourWayTransportStats")
      .def_readonly("right_to_mech_count", &FourWayTransportStats::right_to_mech_count)
      .def_readonly("mech_to_left_count", &FourWayTransportStats::mech_to_left_count)
      .def_readonly("left_to_mech_count", &FourWayTransportStats::left_to_mech_count)
      .def_readonly("mech_to_right_count", &FourWayTransportStats::mech_to_right_count)
      .def_readonly("right_to_mech_mass_kg", &FourWayTransportStats::right_to_mech_mass_kg)
      .def_readonly("mech_to_left_mass_kg", &FourWayTransportStats::mech_to_left_mass_kg)
      .def_readonly("left_to_mech_mass_kg", &FourWayTransportStats::left_to_mech_mass_kg)
      .def_readonly("mech_to_right_mass_kg", &FourWayTransportStats::mech_to_right_mass_kg)
      .def_readonly("net_right_to_left_count", &FourWayTransportStats::net_right_to_left_count)
      .def_readonly("net_right_to_left_mass_kg", &FourWayTransportStats::net_right_to_left_mass_kg)
      .def_readonly("round_trip_particles", &FourWayTransportStats::round_trip_particles)
      .def_readonly("total_round_trip_events", &FourWayTransportStats::total_round_trip_events)
      .def_readonly("carry_back_count", &FourWayTransportStats::carry_back_count)
      .def_readonly("carry_back_mass_kg", &FourWayTransportStats::carry_back_mass_kg)
      .def_readonly("right_to_mech_rate_count_per_s", &FourWayTransportStats::right_to_mech_rate_count_per_s)
      .def_readonly("mech_to_left_rate_count_per_s", &FourWayTransportStats::mech_to_left_rate_count_per_s)
      .def_readonly("left_to_mech_rate_count_per_s", &FourWayTransportStats::left_to_mech_rate_count_per_s)
      .def_readonly("mech_to_right_rate_count_per_s", &FourWayTransportStats::mech_to_right_rate_count_per_s)
      .def_readonly("net_rate_count_per_s", &FourWayTransportStats::net_rate_count_per_s)
      .def_readonly("right_to_mech_rate_mass_kg_s", &FourWayTransportStats::right_to_mech_rate_mass_kg_s)
      .def_readonly("mech_to_left_rate_mass_kg_s", &FourWayTransportStats::mech_to_left_rate_mass_kg_s)
      .def_readonly("left_to_mech_rate_mass_kg_s", &FourWayTransportStats::left_to_mech_rate_mass_kg_s)
      .def_readonly("mech_to_right_rate_mass_kg_s", &FourWayTransportStats::mech_to_right_rate_mass_kg_s)
      .def_readonly("net_rate_mass_kg_s", &FourWayTransportStats::net_rate_mass_kg_s);

  py::class_<RevolutionRecord>(m, "RevolutionRecord")
      .def_readonly("rev_index", &RevolutionRecord::rev_index)
      .def_readonly("sim_time_start", &RevolutionRecord::sim_time_start)
      .def_readonly("sim_time_end", &RevolutionRecord::sim_time_end)
      .def_readonly("period_s", &RevolutionRecord::period_s)
      .def_readonly("omega_rad_s", &RevolutionRecord::omega_rad_s)
      .def_readonly("rpm", &RevolutionRecord::rpm)
      .def_readonly("froude_number", &RevolutionRecord::froude_number)
      .def_readonly("gate_forward_count", &RevolutionRecord::gate_forward_count)
      .def_readonly("gate_backward_count", &RevolutionRecord::gate_backward_count)
      .def_readonly("gate_net_count", &RevolutionRecord::gate_net_count)
      .def_readonly("gate_forward_mass_kg", &RevolutionRecord::gate_forward_mass_kg)
      .def_readonly("gate_backward_mass_kg", &RevolutionRecord::gate_backward_mass_kg)
      .def_readonly("gate_net_mass_kg", &RevolutionRecord::gate_net_mass_kg)
      .def_readonly("right_to_mech_count", &RevolutionRecord::right_to_mech_count)
      .def_readonly("mech_to_left_count", &RevolutionRecord::mech_to_left_count)
      .def_readonly("left_to_mech_count", &RevolutionRecord::left_to_mech_count)
      .def_readonly("mech_to_right_count", &RevolutionRecord::mech_to_right_count)
      .def_readonly("right_to_mech_mass_kg", &RevolutionRecord::right_to_mech_mass_kg)
      .def_readonly("mech_to_left_mass_kg", &RevolutionRecord::mech_to_left_mass_kg)
      .def_readonly("left_to_mech_mass_kg", &RevolutionRecord::left_to_mech_mass_kg)
      .def_readonly("mech_to_right_mass_kg", &RevolutionRecord::mech_to_right_mass_kg)
      .def_readonly("mean_wall_torque_nm", &RevolutionRecord::mean_wall_torque_nm)
      .def_readonly("mean_wall_power_w", &RevolutionRecord::mean_wall_power_w)
      .def_readonly("mean_mech_packing_fraction", &RevolutionRecord::mean_mech_packing_fraction);

  py::class_<SimStats>(m, "SimStats")
      .def_readonly("particle_count", &SimStats::particle_count)
      .def_readonly("sim_time", &SimStats::sim_time)
      .def_readonly("total_rotation_angle_rad", &SimStats::total_rotation_angle_rad)
      .def_readonly("completed_revolutions", &SimStats::completed_revolutions)
      .def_readonly("rpm", &SimStats::rpm)
      .def_readonly("rotation_period_s", &SimStats::rotation_period_s)
      .def_readonly("froude_number", &SimStats::froude_number)
      .def_readonly("wall_force", &SimStats::wall_force)
      .def_readonly("wall_force_mag", &SimStats::wall_force_mag)
      .def_readonly("wall_torque", &SimStats::wall_torque)
      .def_readonly("wall_torque_axis", &SimStats::wall_torque_axis)
      .def_readonly("wall_power_w", &SimStats::wall_power_w)
      .def_readonly("gate_forward_count", &SimStats::gate_forward_count)
      .def_readonly("gate_backward_count", &SimStats::gate_backward_count)
      .def_readonly("gate_total_crossed", &SimStats::gate_total_crossed)
      .def_readonly("gate_forward_mass_kg", &SimStats::gate_forward_mass_kg)
      .def_readonly("gate_backward_mass_kg", &SimStats::gate_backward_mass_kg)
      .def_readonly("gate_net_mass_kg", &SimStats::gate_net_mass_kg)
      .def_readonly("gate_forward_mass_rate", &SimStats::gate_forward_mass_rate)
      .def_readonly("gate_backward_mass_rate", &SimStats::gate_backward_mass_rate)
      .def_readonly("gate_net_mass_rate", &SimStats::gate_net_mass_rate)
      .def_readonly("gate_backflow_ratio", &SimStats::gate_backflow_ratio)
      .def_readonly("spawned_total_count", &SimStats::spawned_total_count)
      .def_readonly("spawned_total_mass_kg", &SimStats::spawned_total_mass_kg)
      .def_readonly("phase", &SimStats::phase)
      .def_readonly("settling_duration_s", &SimStats::settling_duration_s)
      .def_readonly("four_way", &SimStats::four_way)
      .def_readonly("diagnostics", &SimStats::diagnostics)
      .def_readonly("zones", &SimStats::zones);

  py::class_<AxialBinStats>(m, "AxialBinStats")
      .def_readonly("bin_index", &AxialBinStats::bin_index)
      .def_readonly("range_min_m", &AxialBinStats::range_min_m)
      .def_readonly("range_max_m", &AxialBinStats::range_max_m)
      .def_readonly("count", &AxialBinStats::count)
      .def_readonly("mass_kg", &AxialBinStats::mass_kg)
      .def_readonly("count_fraction", &AxialBinStats::count_fraction)
      .def_readonly("mass_fraction", &AxialBinStats::mass_fraction);

  py::class_<AxialDistributionSnapshot>(m, "AxialDistributionSnapshot")
      .def_readonly("axis", &AxialDistributionSnapshot::axis)
      .def_readonly("axis_min_m", &AxialDistributionSnapshot::axis_min_m)
      .def_readonly("axis_max_m", &AxialDistributionSnapshot::axis_max_m)
      .def_readonly("total_count", &AxialDistributionSnapshot::total_count)
      .def_readonly("total_mass_kg", &AxialDistributionSnapshot::total_mass_kg)
      .def_readonly("left_count", &AxialDistributionSnapshot::left_count)
      .def_readonly("right_count", &AxialDistributionSnapshot::right_count)
      .def_readonly("right_to_left_ratio", &AxialDistributionSnapshot::right_to_left_ratio)
      .def_readonly("bins", &AxialDistributionSnapshot::bins)
      .def_readonly("dead_end_is_max", &AxialDistributionSnapshot::dead_end_is_max)
      .def_readonly("dead_end_length_m", &AxialDistributionSnapshot::dead_end_length_m)
      .def_readonly("dead_end_count", &AxialDistributionSnapshot::dead_end_count)
      .def_readonly("dead_end_mass_kg", &AxialDistributionSnapshot::dead_end_mass_kg)
      .def_readonly("dead_end_mass_fraction", &AxialDistributionSnapshot::dead_end_mass_fraction)
      .def_readonly("dead_end_packing_fraction", &AxialDistributionSnapshot::dead_end_packing_fraction);

  m.def("load_stl", &load_stl,
        py::arg("path"),
        py::arg("name") = "",
        py::arg("is_stationary") = false,
        py::arg("scale") = 1.0,
        py::arg("z_up_to_y_up") = false,
        py::arg("material_id") = 0);
  m.def("compute_mesh_bounds", &compute_mesh_bounds);
  m.def("get_preset", &get_preset);
  m.def("make_custom_mesh_preset", &make_custom_mesh_preset,
        py::arg("name"),
        py::arg("parts"),
        py::arg("mesh_bounds"),
        py::arg("add_floor") = false,
        py::arg("motion_mode") = MeshMotionMode::RotateZ);
  m.def("make_default_interaction_matrix", &make_default_interaction_matrix);
  m.def("make_default_particle_types", &make_default_particle_types);
  m.def("rayleigh_critical_dt", &rayleigh_critical_dt);

  py::class_<SolverStateCheckpoint>(m, "SolverStateCheckpoint")
      .def_readonly("settling_duration_s", &SolverStateCheckpoint::settling_duration_s)
      .def_readonly("phase", &SolverStateCheckpoint::phase)
      .def_readonly("spawned_total_count", &SolverStateCheckpoint::spawned_total_count)
      .def_readonly("spawned_total_mass", &SolverStateCheckpoint::spawned_total_mass);

  py::class_<DEMSolver>(m, "DEMSolver")
      .def(py::init<const PresetDefinition&, const SimParams&, int>(),
           py::arg("preset") = get_preset(PresetId::Hopper),
           py::arg("params") = SimParams{},
           py::arg("capacity") = 32768)
      .def("load_preset", &DEMSolver::load_preset)
      .def("reset", &DEMSolver::reset)
      .def("step", &DEMSolver::step, py::call_guard<py::gil_scoped_release>())
      .def("step_substeps", &DEMSolver::step_substeps, py::call_guard<py::gil_scoped_release>())
      .def("spawn_particle", &DEMSolver::spawn_particle,
           py::arg("x"), py::arg("y"), py::arg("z"),
           py::arg("type") = 0,
           py::arg("vx") = 0.0, py::arg("vy") = 0.0, py::arg("vz") = 0.0,
           py::arg("wx") = 0.0, py::arg("wy") = 0.0, py::arg("wz") = 0.0,
           py::arg("radius_override") = -1.0,
           py::arg("is_fixed") = false)
      .def("set_particle_fixed", &DEMSolver::set_particle_fixed,
           py::arg("idx"), py::arg("fixed"))
      .def("spawn_cluster", &DEMSolver::spawn_cluster,
           py::arg("cx"), py::arg("cy"), py::arg("cz"),
           py::arg("cluster_radius"), py::arg("count"), py::arg("type_b_ratio") = 0.0)
      .def("set_spawn_points", &DEMSolver::set_spawn_points)
      .def("set_zones", &DEMSolver::set_zones)
      .def("calibrate_zone_volumes", &DEMSolver::calibrate_zone_volumes, py::arg("resolution") = 24)
      .def("get_stats", &DEMSolver::get_stats)
      .def("compute_energy_momentum", &DEMSolver::compute_energy_momentum)
      .def("compute_axial_distribution", &DEMSolver::compute_axial_distribution,
           py::arg("axis") = GateAxis::Z,
           py::arg("num_bins") = 5,
           py::arg("axis_min_m") = 0.0,
           py::arg("axis_max_m") = 0.0,
           py::arg("dead_end_length_m") = 0.0,
           py::arg("dead_end_is_max") = true,
           py::arg("dead_end_volume_m3") = 0.0,
           py::arg("split_coord_m") = 0.0)
      .def("get_revolution_records", &DEMSolver::get_revolution_records)
      .def("get_transition_counts", &DEMSolver::get_transition_counts)
      .def("get_transition_masses", &DEMSolver::get_transition_masses)
      .def("get_mesh_transform", &DEMSolver::mesh_transform)
      .def("sim_time", &DEMSolver::sim_time)
      .def("phase", &DEMSolver::phase)
      .def("settling_duration_s", &DEMSolver::settling_duration_s)
      .def("begin_active_transport_phase", &DEMSolver::begin_active_transport_phase)
      .def("create_checkpoint", &DEMSolver::create_checkpoint)
      .def("restore_checkpoint", &DEMSolver::restore_checkpoint)
      .def("pack_compact_frame", &pack_compact_frame_bytes, py::arg("max_render_particles") = 15000)
      .def("export_particles_vtp", &DEMSolver::export_particles_vtp)
      .def("export_mesh_vtp", &DEMSolver::export_mesh_vtp)
      .def("get_ids", [](const DEMSolver& s) {
        return make_1d_copy(s.buffers().id, s.buffers().count);
      })
      .def("get_types", [](const DEMSolver& s) {
        return make_1d_copy(s.buffers().type, s.buffers().count);
      })
      .def("get_is_fixed", [](const DEMSolver& s) {
        return make_1d_copy(s.buffers().is_fixed, s.buffers().count);
      })
      .def("get_positions", [](const DEMSolver& s) {
        const auto& b = s.buffers();
        return make_vec3_copy(b.x, b.y, b.z, b.count);
      })
      .def("get_velocities", [](const DEMSolver& s) {
        const auto& b = s.buffers();
        return make_vec3_copy(b.vx, b.vy, b.vz, b.count);
      })
      .def("get_angular_velocities", [](const DEMSolver& s) {
        const auto& b = s.buffers();
        return make_vec3_copy(b.wx, b.wy, b.wz, b.count);
      })
      .def("get_quaternions", [](const DEMSolver& s) {
        const auto& b = s.buffers();
        py::array_t<double> out({b.count, 4});
        auto buf = out.mutable_unchecked<2>();
        for (int i = 0; i < b.count; ++i) {
          buf(i, 0) = b.qx[i];
          buf(i, 1) = b.qy[i];
          buf(i, 2) = b.qz[i];
          buf(i, 3) = b.qw[i];
        }
        return out;
      })
      .def("get_radii", [](const DEMSolver& s) {
        return make_1d_copy(s.buffers().radius, s.buffers().count);
      })
      .def("get_masses", [](const DEMSolver& s) {
        return make_1d_copy(s.buffers().mass, s.buffers().count);
      })
      .def("get_contact_forces", [](const DEMSolver& s) {
        return make_1d_copy(s.buffers().contact_force, s.buffers().count);
      })
      .def("get_zone_ids", [](const DEMSolver& s) {
        return make_1d_copy(s.buffers().current_zone_id, s.buffers().count);
      })
      .def("get_round_trip_flags", [](const DEMSolver& s) {
        return make_1d_copy(s.buffers().round_trip_flag, s.buffers().count);
      })
      .def("get_carry_back_flags", [](const DEMSolver& s) {
        return make_1d_copy(s.buffers().carry_back_flag, s.buffers().count);
      });
}
