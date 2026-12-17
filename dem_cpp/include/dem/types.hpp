#pragma once

#include <Eigen/Core>
#include <Eigen/Geometry>
#include <array>
#include <cstdint>
#include <string>
#include <vector>

namespace dem {

inline constexpr double PI = 3.14159265358979323846;
inline constexpr double FOUR_THIRDS_PI = (4.0 / 3.0) * PI;
inline constexpr int PARTICLE_TYPE_COUNT = 3;
inline constexpr int MAX_ZONES = 64;

inline constexpr double MIN_PARTICLE_RADIUS = 0.00025; // 0.25 mm
inline constexpr double MAX_PARTICLE_RADIUS = 0.50;    // 500 mm

enum class ContactModel : int {
  Linear = 0,
  HertzMindlin = 1,
};

enum class RollingModel : int {
  CoulombSimple = 0,
  TypeCElasticPlastic = 1,
};

enum class ParticleDistType : int {
  Fixed = 0,
  Uniform = 1,
  Normal = 2,
};

enum class SpawnOrder : int {
  Random = 0,
  Layered = 1,
};

enum class MeshMotionMode : int {
  None = 0,
  RotateX = 1,
  RotateY = 2,
  RotateZ = 3,
  VibrateX = 4,
  VibrateY = 5,
  TranslateY = 6,
};

enum class ZoneShape : int {
  Box = 0,
  Cylinder = 1,
};

enum class ZoneCylinderAxis : int {
  X = 0,
  Y = 1,
  Z = 2,
};

enum class ZoneRole : int {
  Custom = 0,
  RightChamber = 1,
  Mechanism = 2,
  LeftChamber = 3,
};

enum class GateAxis : int {
  X = 0,
  Y = 1,
  Z = 2,
};

enum class PresetId : int {
  Hopper = 0,
  TwoChamber = 1,
  RotatingDrum = 2,
  RotaryKiln = 3,
  CustomMesh = 4,
};

enum class StabilityStatus : int {
  Stable = 0,
  Warning = 1,
  Unstable = 2,
};

struct Vec3 {
  double x = 0.0;
  double y = 0.0;
  double z = 0.0;
};

struct DomainBounds3D {
  double min_x = -5.0;
  double max_x = 5.0;
  double min_y = -5.0;
  double max_y = 5.0;
  double min_z = -5.0;
  double max_z = 5.0;
};

struct ParticleTypeConfig {
  int type = 0;
  std::string label = "Type A";
  bool enabled = true;
  double ratio = 100.0;
  double base_radius = 0.004;        // [m] e.g. 4 mm woody pellet equivalent
  double density = 1150.0;           // [kg/m^3] true/apparent particle density
  double youngs_modulus = 1.0e7;     // [Pa] DEM effective Young's modulus
  double poisson_ratio = 0.25;       // [-]
  double linear_kn = 2000.0;         // [N/m] used only when ContactModel::Linear & use_explicit_linear_k
  double linear_kt = 800.0;          // [N/m]
  bool use_explicit_linear_k = false;
  ParticleDistType psd_mode = ParticleDistType::Fixed;
  double psd_spread = 0.25;          // half-width fraction for Uniform
  double psd_sigma = 0.15;           // relative sigma for Normal
};

struct PairInteraction {
  double restitution = 0.35;         // [-]
  double sliding_friction = 0.55;    // [-] mu_s
  double rolling_friction = 0.10;    // [-] mu_r
  double rolling_stiffness_ratio = 1.0; // alpha_r for Type C: k_r = alpha_r * k_t * R*^2
  double rolling_damping_ratio = 0.3;   // eta_r for Type C
  double cohesion = 0.0;             // [N/m] normalized cohesive pull-off F_coh = cohesion * R*
};

struct WallMaterialConfig {
  std::string label = "Wall Material";
  // Particle-wall pairs for this wall material: [particle_type 0..2]
  std::array<PairInteraction, PARTICLE_TYPE_COUNT> particle_pairs{};
  double youngs_modulus = 2.0e9; // [Pa] e.g. Acrylic ~ 2–3 GPa, PLA ~ 3 GPa, Steel ~ 200 GPa
  double poisson_ratio = 0.35;   // [-]
};

struct InteractionMatrixConfig {
  // 3x3 particle pairs: [ti * 3 + tj]
  std::array<PairInteraction, 9> particle_pairs{};
  // Default / legacy particle-wall pairs: [ti] (used when wall_materials is empty or material_id is out of range)
  std::array<PairInteraction, 3> wall_pairs{};
  double wall_youngs_modulus = 2.0e9; // [Pa] e.g. Acrylic ~ 2–3 GPa, Steel ~ 200 GPa
  double wall_poisson_ratio = 0.35;   // [-]
  // Optional per-part wall materials indexed by MeshPart3D::material_id
  std::vector<WallMaterialConfig> wall_materials;
};

inline InteractionMatrixConfig make_default_interaction_matrix() {
  InteractionMatrixConfig cfg;
  PairInteraction def;
  cfg.particle_pairs.fill(def);
  cfg.wall_pairs.fill(def);
  return cfg;
}

inline std::array<ParticleTypeConfig, PARTICLE_TYPE_COUNT> make_default_particle_types() {
  std::array<ParticleTypeConfig, PARTICLE_TYPE_COUNT> arr;
  arr[0] = ParticleTypeConfig{
      0, "Type A (Wood Pellet)", true, 75.0, 0.004, 1150.0, 1.0e7, 0.25,
      2000.0, 800.0, false, ParticleDistType::Fixed, 0.25, 0.15};
  arr[1] = ParticleTypeConfig{
      1, "Type B (Tracer)", true, 25.0, 0.004, 1150.0, 1.0e7, 0.25,
      2000.0, 800.0, false, ParticleDistType::Fixed, 0.25, 0.15};
  arr[2] = ParticleTypeConfig{
      2, "Type C (Fines)", false, 0.0, 0.002, 1150.0, 1.0e7, 0.25,
      2000.0, 800.0, false, ParticleDistType::Fixed, 0.25, 0.15};
  return arr;
}

enum class BoundaryKind : int {
  Quad = 0,
  Cylinder = 1,
  Cone = 2,
  Mesh = 3,
};

struct QuadWall3D {
  Vec3 center{};
  Vec3 u_axis{1, 0, 0};
  Vec3 v_axis{0, 0, 1};
  Vec3 normal{0, 1, 0};
  double half_u = 1.0;
  double half_v = 1.0;
  bool rotating = false;
};

struct CylinderWall3D {
  Vec3 center{};
  double radius = 1.0;
  double half_length = 1.0;
  bool closed_caps = true;
  bool rotating = false;
};

struct ConeWall3D {
  Vec3 center{};
  double y_bottom = 0.0;
  double y_top = 1.0;
  double r_bottom = 0.5;
  double r_top = 1.0;
  bool rotating = false;
};

struct MeshPart3D {
  std::string name;
  bool is_stationary = false;
  int material_id = 0; // Index into InteractionMatrixConfig::wall_materials (0 = default/legacy fallback)
  // Flat triangle coordinates: 9 doubles per triangle (v0x,v0y,v0z, v1..., v2...)
  std::vector<double> vertices;
};

struct SpawnPoint3D {
  std::string id = "sp-1";
  std::string label = "Spawn #1";
  double x = 0.0;
  double y = 0.0;
  double z = 0.0;
  double radius = 0.05;
  int quantity = 0; // 0 = continuous
  int emitted = 0;
  double rate = 200.0; // particles/s
  bool use_global_rate = false;
  bool enabled = true;
  SpawnOrder spawn_order = SpawnOrder::Random;
  Vec3 initial_velocity{0.0, -0.5, 0.0};
  double spread_angle_deg = 15.0;
  int particle_type = -1; // -1 = mix by global weights, 0 = Type A, 1 = Type B, 2 = Type C
};

enum class InitialFillTargetZone : int {
  CustomBounds = 0,
  RightChamber = 1,
  LeftChamber = 2,
};

enum class SolverPhase : int {
  Settling = 0,
  Active = 1,
};

struct InitialFillConfig {
  bool enabled = false;
  bool is_cylinder = false;
  DomainBounds3D box{};
  Vec3 center{};
  double radius = 0.0;
  double half_length = 0.0;
  int count = 0;
  int right_count = 0;
  int left_count = 0;
  int right_particle_type = -1; // -1 = mix by global weights, 0 = A, 1 = B, 2 = C
  int left_particle_type = -1;
  InitialFillTargetZone target_zone = InitialFillTargetZone::CustomBounds;
  double target_mass_kg = 0.0;
  bool avoid_mesh_collision = true;
};

struct SettlingConfig {
  bool enabled = false;
  bool wait_for_spawners = false;
  double max_settling_time_s = 1.5;
  double min_settling_time_s = 0.25;
  double velocity_threshold_m_s = 0.015;
  double ke_per_particle_tol_j = 0.0; // <=0: auto mass-proportional (0.5 * mean_mass * v_thr^2)
  double settling_air_drag = 2.0;
  double ramp_up_time_s = 0.05;
};

struct MeasurementGate3D {
  GateAxis axis = GateAxis::Z;
  double value = 0.0;
  double min_a = -10.0;
  double max_a = 10.0;
  double min_b = -10.0;
  double max_b = 10.0;
  std::string label = "Gate";
  bool forward_positive = true; // true: crossing low->high is forward; false: high->low is forward
};

struct RegionZone3D {
  std::string id = "zone-1";
  std::string label = "Zone #1";
  ZoneRole role = ZoneRole::Custom;
  ZoneShape shape = ZoneShape::Box;
  ZoneCylinderAxis axis = ZoneCylinderAxis::Z;
  double x = 0.0;
  double y = 0.0;
  double z = 0.0;
  double half_x = 0.5;
  double half_y = 0.5;
  double half_z = 0.5;
  double radius = 0.5;
  double half_length = 0.5;
  double self_seal_threshold = 0.35;
  bool enabled = true;
  double effective_volume_m3 = 0.0;      // >0: explicit flow volume V_eff [m^3]
  double void_volume_fraction = 1.0;     // (0, 1]: used when effective_volume_m3 <= 0
  double effective_seal_length_m = 0.0;  // >0: explicit Ergun seal path length [m]
  bool auto_calibrate_volume = false;    // true: sample V_eff from primitives/mesh
};

struct PresetDefinition {
  PresetId id = PresetId::CustomMesh;
  std::string name = "Custom";
  DomainBounds3D bounds{};
  std::vector<QuadWall3D> quads;
  std::vector<CylinderWall3D> cylinders;
  std::vector<ConeWall3D> cones;
  std::vector<MeshPart3D> mesh_parts;
  bool has_rotating_drum = false;
  Vec3 drum_center{};
  double drum_radius = 0.0;
  double drum_half_length = 0.0;
  double default_drum_speed = 0.0;
  InitialFillConfig initial_fill{};
  MeasurementGate3D measurement_gate{};
  std::vector<SpawnPoint3D> spawn_points;
  std::vector<RegionZone3D> zones;
};

struct SimParams {
  PresetId preset_id = PresetId::Hopper;
  double gravity = 9.80665;                 // [m/s^2] standard Earth gravity
  double air_drag = 0.0;                    // [1/s] linear viscous drag (0 by default for clean physics)
  ContactModel contact_model = ContactModel::HertzMindlin;
  RollingModel rolling_model = RollingModel::TypeCElasticPlastic;

  // Deterministic time-stepping controls
  double fixed_dt_sub = 0.0;                // [s] >0 enforces exact fixed substep dt; <=0 uses rayleigh_fraction
  double rayleigh_fraction = 0.15;          // fraction of min Rayleigh critical time step
  int max_substeps = 2000;                  // generous safety cap (no 16/32 artificial cap)
  bool enable_kn_cap = false;               // off in research mode so stiffness is never silently softened
  bool enable_depenetration = false;        // off in research mode so momentum/energy stay exact
  bool enable_mesh_edge_dedup = true;       // shared edge/vertex contact deduplication (disable only for ablation benchmarks)

  double inflow_rate = 0.0;                 // [particles/s] when spawn point uses global rate
  double drum_speed = 0.0;                  // [rad/s] for analytical rotating drum
  MeshMotionMode mesh_motion_mode = MeshMotionMode::None;
  double mesh_motion_speed = 0.0;           // [rad/s] for Rotate*, [Hz] for Vibrate*, [m/s] for TranslateY
  double mesh_vibration_amp = 0.0;          // [m]
  double mesh_translate_distance_m = 0.0;   // [m] target +Y displacement for TranslateY (<=0 disables)
  double initial_rotation_angle_deg = 0.0;  // [deg] initial rotation phase angle for rotating mesh/drum

  uint64_t seed = 20261124ULL;
  bool enable_openmp = true;
  int num_threads = 0;                      // 0 = OpenMP default

  std::array<ParticleTypeConfig, PARTICLE_TYPE_COUNT> particle_types = make_default_particle_types();
  InteractionMatrixConfig interaction_matrix = make_default_interaction_matrix();
  SettlingConfig settling{};
};

/**
 * SoA 64-bit floating-point particle buffers with persistent monotonic IDs and zone tracking.
 */
struct ParticleBuffers {
  int count = 0;
  int capacity = 0;

  std::vector<int64_t> id;
  std::vector<double> x, y, z;
  std::vector<double> vx, vy, vz;
  std::vector<double> wx, wy, wz;
  std::vector<double> qx, qy, qz, qw;
  std::vector<double> radius;
  std::vector<double> mass;
  std::vector<double> inv_mass;
  std::vector<double> inv_inertia;
  std::vector<double> contact_force;
  std::vector<double> birth_time;
  std::vector<uint8_t> type;
  std::vector<uint8_t> is_fixed;

  // Per-particle spatial zone & trajectory state
  std::vector<int32_t> current_zone_id;
  std::vector<int32_t> last_stable_zone_id;
  std::vector<int32_t> origin_zone_id;
  std::vector<double> zone_enter_time;
  std::vector<uint64_t> visited_zone_mask;
  std::vector<int32_t> round_trip_count;
  std::vector<uint8_t> round_trip_flag;
  std::vector<uint8_t> carry_back_flag;

  void reserve(int cap) {
    capacity = cap;
    id.resize(cap, 0);
    x.resize(cap, 0.0);
    y.resize(cap, 0.0);
    z.resize(cap, 0.0);
    vx.resize(cap, 0.0);
    vy.resize(cap, 0.0);
    vz.resize(cap, 0.0);
    wx.resize(cap, 0.0);
    wy.resize(cap, 0.0);
    wz.resize(cap, 0.0);
    qx.resize(cap, 0.0);
    qy.resize(cap, 0.0);
    qz.resize(cap, 0.0);
    qw.resize(cap, 1.0);
    radius.resize(cap, 0.0);
    mass.resize(cap, 0.0);
    inv_mass.resize(cap, 0.0);
    inv_inertia.resize(cap, 0.0);
    contact_force.resize(cap, 0.0);
    birth_time.resize(cap, 0.0);
    type.resize(cap, 0);
    is_fixed.resize(cap, 0);
    current_zone_id.resize(cap, -1);
    last_stable_zone_id.resize(cap, -1);
    origin_zone_id.resize(cap, -1);
    zone_enter_time.resize(cap, -1.0);
    visited_zone_mask.resize(cap, 0ULL);
    round_trip_count.resize(cap, 0);
    round_trip_flag.resize(cap, 0);
    carry_back_flag.resize(cap, 0);
  }
};

struct MeshTransformState {
  double pos_x = 0.0;
  double pos_y = 0.0;
  double pos_z = 0.0;
  double rot_x = 0.0;
  double rot_y = 0.0;
  double rot_z = 0.0;
  double angle = 0.0; // signed cumulative rotation angle [rad]
};

struct EnergyMomentumStats {
  double translational_ke = 0.0;
  double rotational_ke = 0.0;
  double potential_energy = 0.0;
  double total_mechanical_energy = 0.0;
  Vec3 linear_momentum{};
  Vec3 angular_momentum{};
  double cumulative_wall_work = 0.0;
};

struct SolverDiagnostics {
  int64_t particle_pair_overflows = 0;
  int64_t wall_pair_overflows = 0;
  int64_t mesh_pair_overflows = 0;
  int64_t depenetration_events = 0;
  int64_t kn_cap_activations = 0;
  double rayleigh_dt_min = 0.0;
  double dt_sub_used = 0.0;
  int last_substeps = 0;
  bool max_substeps_hit = false;
  int64_t max_substeps_hit_count = 0;
  double max_overlap_ratio = 0.0;
  int64_t mesh_edge_dedup_count = 0;
  StabilityStatus stability = StabilityStatus::Stable;
};

struct ZoneMetricsSnapshot {
  std::string id;
  std::string label;
  ZoneRole role = ZoneRole::Custom;
  int inside_count = 0;
  double inside_mass_kg = 0.0;
  int initial_inside_count = 0;
  double initial_inside_mass_kg = 0.0;
  double packing_fraction = 0.0;
  double porosity = 1.0;
  bool is_self_sealed = false;
  double min_local_packing_fraction = 0.0;
  double void_channel_area_ratio = 0.0;
  bool has_gas_leak_channel = false;
  int64_t entered_count = 0;
  int64_t exited_count = 0;
  double entered_mass_kg = 0.0;
  double exited_mass_kg = 0.0;
  double mean_rtd_s = 0.0;
  double active_mean_age_s = 0.0;
  double ergun_pressure_drop_pa = 0.0;
  double geometric_volume_m3 = 0.0;
  double effective_volume_m3 = 0.0;
  std::array<int, PARTICLE_TYPE_COUNT> inside_type_counts{0, 0, 0};
  std::array<double, PARTICLE_TYPE_COUNT> inside_type_mass_kg{0.0, 0.0, 0.0};
};

struct FourWayTransportStats {
  // Directed transitions between labeled roles:
  // RightChamber <-> Mechanism <-> LeftChamber
  int64_t right_to_mech_count = 0;
  int64_t mech_to_left_count = 0;
  int64_t left_to_mech_count = 0;
  int64_t mech_to_right_count = 0;

  double right_to_mech_mass_kg = 0.0;
  double mech_to_left_mass_kg = 0.0;
  double left_to_mech_mass_kg = 0.0;
  double mech_to_right_mass_kg = 0.0;

  // End-to-end net transport (Right -> ... -> Left minus Left -> ... -> Right)
  int64_t net_right_to_left_count = 0;
  double net_right_to_left_mass_kg = 0.0;

  // Round-trip & carry-back diagnostics
  int64_t round_trip_particles = 0;    // unique active/completed particles with round_trip_flag=1
  int64_t total_round_trip_events = 0; // cumulative round-trip events
  int64_t carry_back_count = 0;        // Right -> Mech -> Right short-circuit events
  double carry_back_mass_kg = 0.0;

  // EMA transport rates ([count/s], [kg/s]) across the 4 pathways + net
  double right_to_mech_rate_count_per_s = 0.0;
  double mech_to_left_rate_count_per_s = 0.0;
  double left_to_mech_rate_count_per_s = 0.0;
  double mech_to_right_rate_count_per_s = 0.0;
  double net_rate_count_per_s = 0.0;

  double right_to_mech_rate_mass_kg_s = 0.0;
  double mech_to_left_rate_mass_kg_s = 0.0;
  double left_to_mech_rate_mass_kg_s = 0.0;
  double mech_to_right_rate_mass_kg_s = 0.0;
  double net_rate_mass_kg_s = 0.0;
};

struct RevolutionRecord {
  int rev_index = 0;
  double sim_time_start = 0.0;
  double sim_time_end = 0.0;
  double period_s = 0.0;
  double omega_rad_s = 0.0;
  double rpm = 0.0;
  double froude_number = 0.0;

  int64_t gate_forward_count = 0;
  int64_t gate_backward_count = 0;
  int64_t gate_net_count = 0;
  double gate_forward_mass_kg = 0.0;
  double gate_backward_mass_kg = 0.0;
  double gate_net_mass_kg = 0.0;

  int64_t right_to_mech_count = 0;
  int64_t mech_to_left_count = 0;
  int64_t left_to_mech_count = 0;
  int64_t mech_to_right_count = 0;
  double right_to_mech_mass_kg = 0.0;
  double mech_to_left_mass_kg = 0.0;
  double left_to_mech_mass_kg = 0.0;
  double mech_to_right_mass_kg = 0.0;

  double mean_wall_torque_nm = 0.0;
  double mean_wall_power_w = 0.0;
  double mean_mech_packing_fraction = 0.0;
};

struct SimStats {
  int particle_count = 0;
  double sim_time = 0.0;
  double total_rotation_angle_rad = 0.0;
  int completed_revolutions = 0;
  double rpm = 0.0;
  double rotation_period_s = 0.0;
  double froude_number = 0.0;

  // Wall reaction
  Vec3 wall_force{};
  double wall_force_mag = 0.0;
  Vec3 wall_torque{};
  double wall_torque_axis = 0.0;
  double wall_power_w = 0.0;

  // Single-plane MeasurementGate cumulative & rates
  int64_t gate_forward_count = 0;
  int64_t gate_backward_count = 0;
  int64_t gate_total_crossed = 0;
  double gate_forward_mass_kg = 0.0;
  double gate_backward_mass_kg = 0.0;
  double gate_net_mass_kg = 0.0;
  double gate_forward_mass_rate = 0.0;
  double gate_backward_mass_rate = 0.0;
  double gate_net_mass_rate = 0.0;
  double gate_backflow_ratio = 0.0;

  int64_t spawned_total_count = 0;
  double spawned_total_mass_kg = 0.0;
  SolverPhase phase = SolverPhase::Active;
  double settling_duration_s = 0.0;

  FourWayTransportStats four_way{};
  SolverDiagnostics diagnostics{};
  std::vector<ZoneMetricsSnapshot> zones;
};

struct AxialBinStats {
  int bin_index = 0;
  double range_min_m = 0.0;
  double range_max_m = 0.0;
  int count = 0;
  double mass_kg = 0.0;
  double count_fraction = 0.0;
  double mass_fraction = 0.0;
};

struct AxialDistributionSnapshot {
  GateAxis axis = GateAxis::Z;
  double axis_min_m = 0.0;
  double axis_max_m = 0.0;
  int total_count = 0;
  double total_mass_kg = 0.0;
  int left_count = 0;
  int right_count = 0;
  double right_to_left_ratio = 0.0;
  std::vector<AxialBinStats> bins;
  bool dead_end_is_max = true;
  double dead_end_length_m = 0.0;
  int dead_end_count = 0;
  double dead_end_mass_kg = 0.0;
  double dead_end_mass_fraction = 0.0;
  double dead_end_packing_fraction = 0.0;
};

} // namespace dem
