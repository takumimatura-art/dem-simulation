#pragma once

#include "dem/contact.hpp"
#include "dem/mesh_bvh.hpp"
#include "dem/spatial_hash.hpp"
#include "dem/tracker.hpp"
#include "dem/types.hpp"

#include <cstdint>
#include <random>
#include <vector>

namespace dem {

struct SolverStateCheckpoint {
  ParticleBuffers buf{};
  std::vector<double> fx, fy, fz, tx, ty, tz;
  std::vector<double> prev_x, prev_y, prev_z;
  std::vector<int32_t> pair_i, pair_j;
  std::vector<ContactHistoryState> pair_hist;
  std::vector<int32_t> wall_pair_w, wall_pair_i;
  std::vector<ContactHistoryState> wall_pair_hist;
  std::vector<int8_t> wall_pair_side;
  std::vector<int32_t> mesh_pair_i, mesh_pair_tri;
  std::vector<ContactHistoryState> mesh_pair_hist;
  std::vector<int8_t> mesh_pair_side;
  std::vector<int32_t> static_mesh_offsets;
  std::vector<int32_t> moving_mesh_offsets;
  int static_mesh_pair_count = 0;
  std::mt19937_64 rng{};
  int64_t next_particle_id = 1;
  int64_t spawned_total_count = 0;
  double spawned_total_mass = 0.0;
  double active_max_radius = 0.01;
  double settling_duration_s = 0.0;
  SolverPhase phase = SolverPhase::Active;
};

/**
 * High-precision (IEEE-754 double) Full-3D Soft-Sphere DEM Solver
 * supporting Linear & Hertz-Mindlin contacts, Type C elastic-plastic rolling resistance,
 * OpenMP parallel contact evaluation with deterministic reduction, Dual Mesh BVH,
 * persistent particle IDs, 4-way zone transport tracking, and per-revolution metrics.
 */
class DEMSolver {
public:
  explicit DEMSolver(const PresetDefinition& preset = PresetDefinition{},
                     const SimParams& params = SimParams{},
                     int capacity = 32768);

  void load_preset(const PresetDefinition& preset, const SimParams& params);
  void reset(const SimParams& params);

  /**
   * Advances the simulation by up to `frame_dt` seconds (or exact `substeps * fixed_dt_sub`).
   */
  SimStats step(double frame_dt, const SimParams& params);

  /**
   * Advances by an exact number of fixed `dt_sub` substeps (for deterministic dt-convergence studies).
   */
  SimStats step_substeps(int num_substeps, double dt_sub, const SimParams& params);

  bool spawn_particle(double x, double y, double z,
                      int type = 0,
                      double vx = 0.0, double vy = 0.0, double vz = 0.0,
                      double wx = 0.0, double wy = 0.0, double wz = 0.0,
                      double radius_override = -1.0,
                      bool is_fixed = false);

  void set_particle_fixed(int idx, bool fixed);

  int spawn_cluster(double cx, double cy, double cz,
                    double cluster_radius, int count,
                    double type_b_ratio = 0.0);

  void set_spawn_points(const std::vector<SpawnPoint3D>& points);
  void set_zones(const std::vector<RegionZone3D>& zones);
  void calibrate_zone_volumes(int resolution = 24);

  const ParticleBuffers& buffers() const noexcept { return buf_; }
  ParticleBuffers& mutable_buffers() noexcept { return buf_; }
  const PresetDefinition& preset() const noexcept { return preset_; }
  const SimParams& params() const noexcept { return params_; }
  const MeshBVH& mesh_bvh() const noexcept { return mesh_bvh_; }
  const MeshTransformState& mesh_transform() const noexcept { return mesh_transform_; }
  const TransportTracker& tracker() const noexcept { return tracker_; }
  double sim_time() const noexcept { return sim_time_; }
  SolverPhase phase() const noexcept { return phase_; }
  double settling_duration_s() const noexcept { return settling_duration_s_; }

  void begin_active_transport_phase();
  SolverStateCheckpoint create_checkpoint() const;
  void restore_checkpoint(const SolverStateCheckpoint& ckpt, const SimParams& new_params);

  SimStats get_stats() const;
  EnergyMomentumStats compute_energy_momentum() const;
  AxialDistributionSnapshot compute_axial_distribution(
      GateAxis axis = GateAxis::Z,
      int num_bins = 5,
      double axis_min_m = 0.0,
      double axis_max_m = 0.0,
      double dead_end_length_m = 0.0,
      bool dead_end_is_max = true,
      double dead_end_volume_m3 = 0.0,
      double split_coord_m = 0.0) const;
  std::vector<RevolutionRecord> get_revolution_records() const {
    return tracker_.revolution_records();
  }
  std::vector<int64_t> get_transition_counts() const {
    return tracker_.transition_counts();
  }
  std::vector<double> get_transition_masses() const {
    return tracker_.transition_masses();
  }

  void export_particles_vtp(const std::string& path) const;
  void export_mesh_vtp(const std::string& path) const;

private:
  struct BoundaryPrim {
    BoundaryKind kind = BoundaryKind::Quad; // Quad / Cylinder / Cone variants below
    int subkind = 0; // 0: Quad, 1: CylBarrel, 2: CylCapMin, 3: CylCapMax, 4: Cone
    bool rotating = false;
    double cx = 0, cy = 0, cz = 0;
    double ux = 1, uy = 0, uz = 0;
    double vx = 0, vy = 0, vz = 1;
    double nx = 0, ny = 1, nz = 0;
    double half_u = 1, half_v = 1;
    double min_x = 0, max_x = 0, min_y = 0, max_y = 0, min_z = 0, max_z = 0;

    // Base quad coordinates for rotating drum quads
    double base_cx = 0, base_cy = 0;
    double base_ux = 1, base_uy = 0;
    double base_vx = 0, base_vy = 0;
    double base_nx = 0, base_ny = 1;

    // Cylinder / Cone fields
    double radius = 1, half_length = 1;
    double y_bottom = 0, y_top = 1, r_bottom = 0.5, r_top = 1.0;
    double seg_r = 0, seg_y = 1, inv_seg_len_sq = 1;
    double inward_nr = 0, inward_ny = 0;
  };

  struct ContactTableEntry {
    uint64_t key_a = 0;
    uint64_t key_b = 0;
    ContactHistoryState hist{};
    int8_t side = 0;
    int32_t stamp = 0;
  };

  void build_primitives();
  void sync_params(const SimParams& params);
  void apply_initial_rotation_angle();
  void update_spatial_cell_size();
  void update_verlet_skin();
  void populate_initial_fill();
  void handle_staged_batch_fill(double dt);
  bool resolve_fill_region_for(InitialFillTargetZone target_zone,
                               bool& out_is_cyl, ZoneCylinderAxis& out_axis, Vec3& out_center,
                               double& out_radius, double& out_half_len, DomainBounds3D& out_box) const;
  bool resolve_fill_region(bool& out_is_cyl, ZoneCylinderAxis& out_axis, Vec3& out_center,
                           double& out_radius, double& out_half_len, DomainBounds3D& out_box) const;

  double step_substep(double dt_sub, bool track_contact_force, double active_substep_t);
  void rebuild_neighbor_pairs(bool rebuild_particles, bool rebuild_static_bounds, bool rebuild_moving_mesh);
  void update_rotating_quads(double drum_cx, double drum_cy);
  void handle_spawning(double dt);
  bool has_pending_spawners() const noexcept;
  bool is_mesh_clear(double px, double py, double pz, double clearance) const noexcept;
  void remove_out_of_bounds();
  void swap_particle(int dst, int src);

  // Persistent contact history hash table keyed by particle ID
  void ensure_contact_table_capacity(size_t needed);
  int find_contact_slot(uint64_t key_a, uint64_t key_b) const noexcept;
  void store_contact_entry(uint64_t key_a, uint64_t key_b, const ContactHistoryState& hist, int8_t side);
  bool mark_mesh_feature_seen(int32_t particle_idx, uint64_t feature_id);

  double compute_froude_number() const noexcept;
  double compute_min_rayleigh_dt() const noexcept;
  double sample_psd_factor(int type);
  int select_spawn_type(const SpawnPoint3D* pt, int slot_idx);
  Vec3 sample_spawn_velocity(const SpawnPoint3D& pt);

  PresetDefinition preset_{};
  SimParams params_{};
  ParticleBuffers buf_;
  SpatialHash spatial_hash_;
  MeshBVH mesh_bvh_;
  TransportTracker tracker_;

  std::mt19937_64 rng_;
  int64_t next_particle_id_ = 1;
  double sim_time_ = 0.0;
  double drum_angle_ = 0.0;
  MeshTransformState mesh_transform_{};
  MeshMotionMode last_mesh_motion_mode_ = MeshMotionMode::None;
  double mesh_vx_ = 0.0, mesh_vy_ = 0.0, mesh_vz_ = 0.0;
  double mesh_wx_ = 0.0, mesh_wy_ = 0.0, mesh_wz_ = 0.0;
  double mesh_phase_ = 0.0;
  double mesh_cos_ = 1.0, mesh_sin_ = 0.0;
  int mesh_rot_axis_ = 0;

  std::vector<BoundaryPrim> prims_;
  bool has_rotating_quads_ = false;

  // Material lookup caches
  std::array<double, PARTICLE_TYPE_COUNT> type_weights_{};
  std::array<double, 9> pair_beta_{};
  std::array<double, 9> pair_e_star_{};
  std::array<double, 9> pair_g_star_{};
  std::array<double, 3> wall_beta_{};
  std::array<double, 3> wall_e_star_{};
  std::array<double, 3> wall_g_star_{};
  struct WallMaterialCache {
    std::array<double, PARTICLE_TYPE_COUNT> beta{};
    std::array<double, PARTICLE_TYPE_COUNT> e_star{};
    std::array<double, PARTICLE_TYPE_COUNT> g_star{};
  };
  std::vector<WallMaterialCache> wall_mat_caches_;

  double active_max_radius_ = 0.01;
  double current_verlet_skin_ = 0.01;
  bool needs_pair_rebuild_ = true;
  double disp_accum_ = 0.0;
  double wall_disp_accum_ = 0.0;
  double mesh_disp_accum_ = 0.0;

  // Substep & frame force buffers
  std::vector<double> fx_, fy_, fz_;
  std::vector<double> tx_, ty_, tz_;
  std::vector<double> prev_x_, prev_y_, prev_z_;

  // OpenMP per-thread scratch arrays [tid * cap + i]
  int omp_threads_alloc_ = 0;
  int omp_cap_alloc_ = 0;
  std::vector<double> omp_fx_, omp_fy_, omp_fz_;
  std::vector<double> omp_tx_, omp_ty_, omp_tz_;
  std::vector<double> omp_cf_;

  // Dynamic Verlet pair lists (never silently drop pairs!)
  std::vector<int32_t> pair_i_, pair_j_;
  std::vector<ContactHistoryState> pair_hist_;

  std::vector<int32_t> wall_pair_w_, wall_pair_i_;
  std::vector<ContactHistoryState> wall_pair_hist_;
  std::vector<int8_t> wall_pair_side_;

  std::vector<int32_t> mesh_pair_i_, mesh_pair_tri_;
  std::vector<ContactHistoryState> mesh_pair_hist_;
  std::vector<int8_t> mesh_pair_side_;
  std::vector<int32_t> static_mesh_offsets_;
  std::vector<int32_t> moving_mesh_offsets_;
  int static_mesh_pair_count_ = 0;

  // Reusable OpenMP scratch buffers for parallel neighbor/BVH pair collection
  struct MeshPairCand {
    int32_t particle_idx = 0;
    int32_t tri_idx = 0;
    int8_t side = 0;
    ContactHistoryState hist{};
  };
  struct ParticlePairCand {
    int32_t i = 0;
    int32_t j = 0;
    ContactHistoryState hist{};
  };
  std::vector<std::vector<MeshPairCand>> omp_mesh_cands_;
  std::vector<std::vector<ParticlePairCand>> omp_pp_cands_;
  std::vector<int32_t> mesh_cand_counts_;

  // Persistent ID-keyed contact history map
  std::vector<ContactTableEntry> contact_table_;
  size_t contact_table_mask_ = 0;
  size_t contact_table_entries_ = 0;
  int32_t contact_rebuild_id_ = 1;

  // Per-substep shared mesh edge/vertex deduplication table
  struct DedupEntry {
    int32_t particle_idx = -1;
    uint64_t feature_id = 0;
    uint32_t stamp = 0;
  };
  std::vector<DedupEntry> dedup_table_;
  size_t dedup_mask_ = 0;
  uint32_t dedup_stamp_ = 1;

  // Spawner & statistics state
  std::vector<double> spawn_accums_;
  int64_t spawned_total_count_ = 0;
  double spawned_total_mass_ = 0.0;

  // Two-stage experimental protocol (Settling -> Active) state
  SolverPhase phase_ = SolverPhase::Active;
  double settling_elapsed_s_ = 0.0;
  double settling_duration_s_ = 0.0;
  double batch_fill_done_time_ = -1.0;
  bool batch_remaining_ = false;
  int batch_target_count_ = 0;
  double batch_target_mass_kg_ = 0.0;
  int batch_placed_count_ = 0;
  double batch_placed_mass_kg_ = 0.0;
  struct BatchFillJob {
    InitialFillTargetZone target_zone = InitialFillTargetZone::CustomBounds;
    int target_count = 0;
    double target_mass_kg = 0.0;
    int particle_type = -1;
    int placed_count = 0;
    double placed_mass_kg = 0.0;
    double spawn_accum = 0.0;
  };
  std::vector<BatchFillJob> batch_jobs_;
  double batch_spawn_accum_ = 0.0;

  Vec3 wall_force_{};
  double wall_force_mag_ = 0.0;
  Vec3 wall_torque_{};
  double wall_torque_axis_ = 0.0;
  double wall_power_w_ = 0.0;
  double cumulative_wall_work_ = 0.0;

  double sub_wall_fx_ = 0.0, sub_wall_fy_ = 0.0, sub_wall_fz_ = 0.0;
  double sub_wall_tx_ = 0.0, sub_wall_ty_ = 0.0, sub_wall_tz_ = 0.0;
  double sub_wall_torque_axis_ = 0.0;
  double sub_wall_power_ = 0.0;

  SolverDiagnostics diag_{};
};

} // namespace dem
