#include "dem/solver.hpp"

#include "dem/presets.hpp"
#include "dem/vtk_writer.hpp"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <numeric>

#if DEM_HAS_OPENMP
#include <omp.h>
#endif
#if defined(__APPLE__)
#include <sys/sysctl.h>
#elif defined(__linux__)
#include <fstream>
#include <set>
#include <string>
#include <utility>
#endif

namespace dem {

namespace {

constexpr double BOUND_MARGIN_RATIO = 0.5;
constexpr double BOUND_MARGIN_MIN = 0.05;
constexpr double BOUND_MARGIN_MAX = 0.5;
constexpr double MIN_SPATIAL_CELL = 0.002;
constexpr int PAIR_MATRIX_INDEX[3][3] = {{0, 1, 2}, {1, 4, 5}, {2, 5, 8}};

constexpr uint64_t TAG_PARTICLE = 0ULL;
constexpr uint64_t TAG_WALL = 1ULL << 60;
constexpr uint64_t TAG_MESH = 2ULL << 60;

inline uint64_t hash_keys(uint64_t ka, uint64_t kb) noexcept {
  uint64_t h = ka * 0x9e3779b97f4a7c15ULL ^ (kb * 0xbf58476d1ce4e5b9ULL);
  h ^= (h >> 30);
  h *= 0xbf58476d1ce4e5b9ULL;
  h ^= (h >> 27);
  return h;
}

int detect_optimal_omp_threads(int requested_threads) noexcept {
#if DEM_HAS_OPENMP
  if (requested_threads > 0) return requested_threads;
  if (const char* env = std::getenv("OMP_NUM_THREADS"); env != nullptr && env[0] != '\0') {
    const int v = std::atoi(env);
    if (v > 0) return v;
  }
#if defined(__APPLE__)
  // On Apple Silicon (hybrid P-core / E-core), spilling tight DEM substep barriers
  // onto slower E-cores causes severe straggler stalls. Query P-core count BEFORE
  // touching omp_get_max_threads() so libomp never spawns idle E-core threads.
  static const int p_cores = []() {
    int n = 0;
    size_t sz = sizeof(n);
    if (sysctlbyname("hw.perflevel0.logicalcpu", &n, &sz, nullptr, 0) == 0 && n > 0) {
      return n;
    }
    return 0;
  }();
  if (p_cores > 0) {
    return p_cores;
  }
#elif defined(__linux__)
  // On SMT-enabled Linux CPUs, oversubscribing memory-bandwidth-bound DEM barriers
  // across logical SMT siblings degrades substep performance; cap to physical cores.
  static const int physical_cores = []() {
    std::ifstream cpuinfo("/proc/cpuinfo");
    if (!cpuinfo.is_open()) {
      return 0;
    }
    std::set<std::pair<int, int>> cores;
    int phys_id = 0;
    int core_id = -1;
    bool has_core = false;
    auto flush_stanza = [&]() {
      if (has_core) {
        cores.emplace(phys_id, core_id);
      }
      phys_id = 0;
      core_id = -1;
      has_core = false;
    };
    std::string line;
    while (std::getline(cpuinfo, line)) {
      if (line.empty()) {
        flush_stanza();
        continue;
      }
      const auto colon = line.find(':');
      if (colon == std::string::npos) {
        continue;
      }
      const std::string key = line.substr(0, colon);
      if (key.rfind("physical id", 0) == 0) {
        phys_id = std::atoi(line.c_str() + colon + 1);
      } else if (key.rfind("core id", 0) == 0) {
        core_id = std::atoi(line.c_str() + colon + 1);
        has_core = true;
      }
    }
    flush_stanza();
    return static_cast<int>(cores.size());
  }();
  if (physical_cores > 0) {
    return std::min(physical_cores, std::max(1, omp_get_max_threads()));
  }
#endif
  return std::max(1, omp_get_max_threads());
#else
  (void)requested_threads;
  return 1;
#endif
}

} // namespace

DEMSolver::DEMSolver(const PresetDefinition& preset, const SimParams& params, int capacity) {
#if DEM_HAS_OPENMP && defined(__APPLE__)
  // Configure libomp once before the first parallel region so it only allocates
  // P-core worker threads and keeps them hot across consecutive substeps (10 ms)
  // without spinning unnecessarily when idle.
  static const bool omp_configured = []() {
    if (std::getenv("OMP_NUM_THREADS") == nullptr) {
      omp_set_num_threads(detect_optimal_omp_threads(0));
    }
    if (std::getenv("KMP_BLOCKTIME") == nullptr && std::getenv("OMP_WAIT_POLICY") == nullptr) {
      kmp_set_blocktime(10);
    }
    return true;
  }();
  (void)omp_configured;
#endif
  const int cap = std::max(64, capacity);
  buf_.reserve(cap);
  fx_.assign(cap, 0.0);
  fy_.assign(cap, 0.0);
  fz_.assign(cap, 0.0);
  tx_.assign(cap, 0.0);
  ty_.assign(cap, 0.0);
  tz_.assign(cap, 0.0);
  prev_x_.assign(cap, 0.0);
  prev_y_.assign(cap, 0.0);
  prev_z_.assign(cap, 0.0);
  spatial_hash_.resize(cap);
  ensure_contact_table_capacity(65536);

  pair_i_.reserve(65536);
  pair_j_.reserve(65536);
  pair_hist_.reserve(65536);
  wall_pair_w_.reserve(16384);
  wall_pair_i_.reserve(16384);
  wall_pair_hist_.reserve(16384);
  wall_pair_side_.reserve(16384);
  mesh_pair_i_.reserve(32768);
  mesh_pair_tri_.reserve(32768);
  mesh_pair_hist_.reserve(32768);
  mesh_pair_side_.reserve(32768);

  load_preset(preset, params);
}

void DEMSolver::load_preset(const PresetDefinition& preset, const SimParams& params) {
  preset_ = preset;
  build_primitives();
  mesh_bvh_.build(preset_.mesh_parts);
  calibrate_zone_volumes();
  reset(params);
}

void DEMSolver::reset(const SimParams& params) {
  params_ = params;
  rng_.seed(params_.seed);
  next_particle_id_ = 1;
  buf_.count = 0;
  sim_time_ = 0.0;
  last_mesh_motion_mode_ = params_.mesh_motion_mode;

  spawned_total_count_ = 0;
  spawned_total_mass_ = 0.0;
  phase_ = params_.settling.enabled ? SolverPhase::Settling : SolverPhase::Active;
  settling_elapsed_s_ = 0.0;
  settling_duration_s_ = 0.0;
  batch_fill_done_time_ = -1.0;
  batch_remaining_ = false;
  batch_target_count_ = 0;
  batch_target_mass_kg_ = 0.0;
  batch_placed_count_ = 0;
  batch_placed_mass_kg_ = 0.0;
  batch_jobs_.clear();
  batch_spawn_accum_ = 0.0;
  wall_force_ = Vec3{};
  wall_force_mag_ = 0.0;
  wall_torque_ = Vec3{};
  wall_torque_axis_ = 0.0;
  wall_power_w_ = 0.0;
  cumulative_wall_work_ = 0.0;
  diag_ = SolverDiagnostics{};

  for (auto& sp : preset_.spawn_points) {
    sp.emitted = 0;
  }
  spawn_accums_.assign(preset_.spawn_points.size(), 0.0);

  contact_rebuild_id_ = 1;
  for (auto& e : contact_table_) e.stamp = 0;
  std::fill(fx_.begin(), fx_.end(), 0.0);
  std::fill(fy_.begin(), fy_.end(), 0.0);
  std::fill(fz_.begin(), fz_.end(), 0.0);
  std::fill(tx_.begin(), tx_.end(), 0.0);
  std::fill(ty_.begin(), ty_.end(), 0.0);
  std::fill(tz_.begin(), tz_.end(), 0.0);
  dedup_stamp_ = 1;
  for (auto& d : dedup_table_) d.stamp = 0;
  pair_i_.clear();
  pair_j_.clear();
  pair_hist_.clear();
  wall_pair_w_.clear();
  wall_pair_i_.clear();
  wall_pair_hist_.clear();
  wall_pair_side_.clear();
  mesh_pair_i_.clear();
  mesh_pair_tri_.clear();
  mesh_pair_hist_.clear();
  mesh_pair_side_.clear();
  static_mesh_offsets_.clear();
  moving_mesh_offsets_.clear();
  static_mesh_pair_count_ = 0;
  needs_pair_rebuild_ = true;
  disp_accum_ = wall_disp_accum_ = mesh_disp_accum_ = 0.0;

  build_primitives();
  apply_initial_rotation_angle();
  sync_params(params_);
  tracker_.reset(preset_.zones, 0.0);
  update_spatial_cell_size();
  populate_initial_fill();
  rebuild_neighbor_pairs(true, true, true);
}

void DEMSolver::set_spawn_points(const std::vector<SpawnPoint3D>& points) {
  preset_.spawn_points = points;
  spawn_accums_.assign(points.size(), 0.0);
}

void DEMSolver::set_zones(const std::vector<RegionZone3D>& zones) {
  preset_.zones = zones;
  calibrate_zone_volumes();
  tracker_.reset(preset_.zones, sim_time_);
}

void DEMSolver::calibrate_zone_volumes(int resolution) {
  const bool has_cyl = !preset_.cylinders.empty();
  const bool has_cone = !preset_.cones.empty();
  const bool has_mesh = !mesh_bvh_.empty();
  if (!has_cyl && !has_cone && !has_mesh) return;

  const int res = std::clamp(resolution, 8, 48);
  bool any_calibrated = false;

  for (auto& z : preset_.zones) {
    if (!z.enabled || !z.auto_calibrate_volume || z.effective_volume_m3 > 0.0) continue;

    double hx = z.half_x, hy = z.half_y, hz = z.half_z;
    if (z.shape == ZoneShape::Cylinder) {
      if (z.axis == ZoneCylinderAxis::X) {
        hx = z.half_length; hy = z.radius; hz = z.radius;
      } else if (z.axis == ZoneCylinderAxis::Y) {
        hx = z.radius; hy = z.half_length; hz = z.radius;
      } else {
        hx = z.radius; hy = z.radius; hz = z.half_length;
      }
    }
    const double minx = z.x - hx, maxx = z.x + hx;
    const double miny = z.y - hy, maxy = z.y + hy;
    const double minz = z.z - hz, maxz = z.z + hz;
    const double dx = (maxx - minx) / res;
    const double dy = (maxy - miny) / res;
    const double dz = (maxz - minz) / res;

    int64_t n_in_zone = 0;
    int64_t n_valid = 0;

    for (int ix = 0; ix < res; ++ix) {
      const double qx = minx + (ix + 0.5) * dx;
      for (int iy = 0; iy < res; ++iy) {
        const double qy = miny + (iy + 0.5) * dy;
        for (int iz = 0; iz < res; ++iz) {
          const double qz = minz + (iz + 0.5) * dz;
          if (!is_point_in_zone(qx, qy, qz, z, 0.0)) continue;
          ++n_in_zone;

          bool ok = true;
          if (has_cyl) {
            bool in_cyl = false;
            for (const auto& c : preset_.cylinders) {
              const double rho = std::hypot(qx - c.center.x, qy - c.center.y);
              if (rho <= c.radius && (!c.closed_caps || std::abs(qz - c.center.z) <= c.half_length)) {
                in_cyl = true;
                break;
              }
            }
            ok = ok && in_cyl;
          }
          if (ok && has_cone) {
            bool in_cone = false;
            for (const auto& co : preset_.cones) {
              const double y0 = std::min(co.y_bottom, co.y_top);
              const double y1 = std::max(co.y_bottom, co.y_top);
              if (qy >= y0 && qy <= y1) {
                const double t = (std::abs(co.y_top - co.y_bottom) > 1e-12)
                                     ? (qy - co.y_bottom) / (co.y_top - co.y_bottom)
                                     : 0.0;
                const double rad = co.r_bottom + std::clamp(t, 0.0, 1.0) * (co.r_top - co.r_bottom);
                if (std::hypot(qx - co.center.x, qz - co.center.z) <= rad) {
                  in_cone = true;
                  break;
                }
              }
            }
            ok = ok && in_cone;
          }
          if (ok && has_mesh) {
            ok = mesh_bvh_.is_point_enclosed(qx, qy, qz) &&
                 mesh_bvh_.min_distance_sq(qx, qy, qz, 1e-4) >= 1e-10;
          }
          if (ok) ++n_valid;
        }
      }
    }

    if (n_in_zone > 0 && n_valid > 0) {
      const double geom = compute_zone_volume(z);
      z.effective_volume_m3 = geom * (static_cast<double>(n_valid) / static_cast<double>(n_in_zone));
      any_calibrated = true;
    }
  }
  if (any_calibrated) {
    tracker_.reset(preset_.zones, sim_time_);
  }
}

void DEMSolver::build_primitives() {
  prims_.clear();
  has_rotating_quads_ = false;
  for (const auto& q : preset_.quads) {
    BoundaryPrim bp;
    bp.subkind = 0;
    bp.rotating = q.rotating;
    if (q.rotating) has_rotating_quads_ = true;
    bp.cx = bp.base_cx = q.center.x;
    bp.cy = bp.base_cy = q.center.y;
    bp.cz = q.center.z;
    bp.ux = bp.base_ux = q.u_axis.x;
    bp.uy = bp.base_uy = q.u_axis.y;
    bp.uz = q.u_axis.z;
    bp.vx = bp.base_vx = q.v_axis.x;
    bp.vy = bp.base_vy = q.v_axis.y;
    bp.vz = q.v_axis.z;
    bp.nx = bp.base_nx = q.normal.x;
    bp.ny = bp.base_ny = q.normal.y;
    bp.nz = q.normal.z;
    bp.half_u = q.half_u;
    bp.half_v = q.half_v;

    const double ex = std::abs(bp.ux) * bp.half_u + std::abs(bp.vx) * bp.half_v;
    const double ey = std::abs(bp.uy) * bp.half_u + std::abs(bp.vy) * bp.half_v;
    const double ez = std::abs(bp.uz) * bp.half_u + std::abs(bp.vz) * bp.half_v;
    bp.min_x = bp.cx - ex; bp.max_x = bp.cx + ex;
    bp.min_y = bp.cy - ey; bp.max_y = bp.cy + ey;
    bp.min_z = bp.cz - ez; bp.max_z = bp.cz + ez;
    prims_.push_back(bp);
  }
  for (const auto& c : preset_.cylinders) {
    BoundaryPrim barrel;
    barrel.subkind = 1;
    barrel.rotating = c.rotating;
    barrel.cx = c.center.x; barrel.cy = c.center.y; barrel.cz = c.center.z;
    barrel.radius = c.radius;
    barrel.half_length = c.half_length;
    prims_.push_back(barrel);
    if (c.closed_caps) {
      BoundaryPrim cap_min = barrel;
      cap_min.subkind = 2;
      prims_.push_back(cap_min);
      BoundaryPrim cap_max = barrel;
      cap_max.subkind = 3;
      prims_.push_back(cap_max);
    }
  }
  for (const auto& co : preset_.cones) {
    BoundaryPrim cp;
    cp.subkind = 4;
    cp.rotating = co.rotating;
    cp.cx = co.center.x; cp.cy = co.center.y; cp.cz = co.center.z;
    cp.y_bottom = co.y_bottom;
    cp.y_top = co.y_top;
    cp.r_bottom = co.r_bottom;
    cp.r_top = co.r_top;
    const double seg_r = co.r_top - co.r_bottom;
    const double seg_y = co.y_top - co.y_bottom;
    const double seg_len = std::hypot(seg_r, seg_y);
    cp.seg_r = seg_r;
    cp.seg_y = seg_y;
    cp.inv_seg_len_sq = seg_len > 1e-12 ? 1.0 / (seg_len * seg_len) : 1.0;
    cp.inward_nr = seg_len > 1e-12 ? -seg_y / seg_len : -1.0;
    cp.inward_ny = seg_len > 1e-12 ? seg_r / seg_len : 0.0;
    prims_.push_back(cp);
  }
}

void DEMSolver::sync_params(const SimParams& params) {
  params_ = params;

  double sum_w = 0.0;
  double max_r = MIN_PARTICLE_RADIUS;
  for (int t = 0; t < PARTICLE_TYPE_COUNT; ++t) {
    auto& tc = params_.particle_types[t];
    tc.base_radius = std::clamp(tc.base_radius, MIN_PARTICLE_RADIUS, MAX_PARTICLE_RADIUS);
    tc.density = std::clamp(tc.density, 1.0, 25000.0);
    tc.youngs_modulus = std::max(1.0e4, tc.youngs_modulus);
    tc.poisson_ratio = std::clamp(tc.poisson_ratio, 0.05, 0.49);
    const double w = tc.enabled ? std::max(0.0, tc.ratio) : 0.0;
    type_weights_[t] = w;
    sum_w += w;
    if (tc.enabled) {
      const double mult = tc.psd_mode == ParticleDistType::Normal
                              ? 2.0
                              : (tc.psd_mode == ParticleDistType::Uniform
                                     ? 1.0 + std::clamp(tc.psd_spread, 0.0, 0.8)
                                     : 1.0);
      max_r = std::max(max_r, tc.base_radius * mult);
    }
  }
  if (sum_w <= 1e-12) {
    type_weights_ = {1.0, 0.0, 0.0};
  } else {
    const double inv = 1.0 / sum_w;
    for (int t = 0; t < PARTICLE_TYPE_COUNT; ++t) type_weights_[t] *= inv;
  }
  active_max_radius_ = std::max(active_max_radius_, max_r);

  const auto& im = params_.interaction_matrix;
  for (int i = 0; i < PARTICLE_TYPE_COUNT; ++i) {
    const auto& ti = params_.particle_types[i];
    for (int j = 0; j < PARTICLE_TYPE_COUNT; ++j) {
      const auto& tj = params_.particle_types[j];
      const int idx = i * 3 + j;
      const int pidx = PAIR_MATRIX_INDEX[i][j];
      pair_beta_[idx] = restitution_to_beta(im.particle_pairs[pidx].restitution);
      pair_e_star_[idx] = effective_youngs_modulus(
          ti.youngs_modulus, ti.poisson_ratio, tj.youngs_modulus, tj.poisson_ratio);
      pair_g_star_[idx] = effective_shear_modulus(
          ti.youngs_modulus, ti.poisson_ratio, tj.youngs_modulus, tj.poisson_ratio);
    }
    wall_beta_[i] = restitution_to_beta(im.wall_pairs[i].restitution);
    wall_e_star_[i] = effective_youngs_modulus(
        ti.youngs_modulus, ti.poisson_ratio, im.wall_youngs_modulus, im.wall_poisson_ratio);
    wall_g_star_[i] = effective_shear_modulus(
        ti.youngs_modulus, ti.poisson_ratio, im.wall_youngs_modulus, im.wall_poisson_ratio);
  }

  wall_mat_caches_.resize(im.wall_materials.size());
  for (size_t m = 0; m < im.wall_materials.size(); ++m) {
    const auto& wm = im.wall_materials[m];
    auto& cache = wall_mat_caches_[m];
    for (int i = 0; i < PARTICLE_TYPE_COUNT; ++i) {
      const auto& ti = params_.particle_types[i];
      cache.beta[i] = restitution_to_beta(wm.particle_pairs[i].restitution);
      cache.e_star[i] = effective_youngs_modulus(
          ti.youngs_modulus, ti.poisson_ratio, wm.youngs_modulus, wm.poisson_ratio);
      cache.g_star[i] = effective_shear_modulus(
          ti.youngs_modulus, ti.poisson_ratio, wm.youngs_modulus, wm.poisson_ratio);
    }
  }

  update_verlet_skin();
}

void DEMSolver::apply_initial_rotation_angle() {
  const double init_rad = params_.initial_rotation_angle_deg * (PI / 180.0);
  drum_angle_ = init_rad;
  mesh_transform_ = MeshTransformState{};
  mesh_vx_ = mesh_vy_ = mesh_vz_ = 0.0;
  mesh_wx_ = mesh_wy_ = mesh_wz_ = 0.0;
  mesh_phase_ = 0.0;
  mesh_rot_axis_ = (params_.mesh_motion_mode == MeshMotionMode::RotateX)
                       ? 1
                       : (params_.mesh_motion_mode == MeshMotionMode::RotateY
                              ? 2
                              : (params_.mesh_motion_mode == MeshMotionMode::RotateZ ? 3 : 0));
  if (mesh_rot_axis_ != 0) {
    mesh_transform_.angle = init_rad;
    mesh_transform_.rot_x = (mesh_rot_axis_ == 1) ? init_rad : 0.0;
    mesh_transform_.rot_y = (mesh_rot_axis_ == 2) ? init_rad : 0.0;
    mesh_transform_.rot_z = (mesh_rot_axis_ == 3) ? init_rad : 0.0;
    mesh_cos_ = std::cos(init_rad);
    mesh_sin_ = std::sin(init_rad);
  } else {
    mesh_cos_ = 1.0;
    mesh_sin_ = 0.0;
  }
  if (has_rotating_quads_) {
    update_rotating_quads(preset_.drum_center.x, preset_.drum_center.y);
  }
}

void DEMSolver::update_verlet_skin() {
  double min_r = 1e9;
  for (int t = 0; t < PARTICLE_TYPE_COUNT; ++t) {
    bool active = params_.particle_types[t].enabled;
    if (!active) {
      for (const auto& sp : preset_.spawn_points) {
        if (sp.enabled && sp.particle_type == t) {
          active = true;
          break;
        }
      }
    }
    if (active) {
      min_r = std::min(min_r, params_.particle_types[t].base_radius);
    }
  }
  if (!std::isfinite(min_r) || min_r > 1e6) min_r = 0.004;
  current_verlet_skin_ = std::max(0.0005, 1.2 * min_r);
}

void DEMSolver::update_spatial_cell_size() {
  double max_r = active_max_radius_;
  for (int i = 0; i < buf_.count; ++i) {
    if (buf_.radius[i] > max_r) max_r = buf_.radius[i];
  }
  active_max_radius_ = max_r;
  const double desired = std::max({
      2.2 * max_r,
      2.0 * max_r + current_verlet_skin_ + std::min(0.01, 0.25 * max_r),
      MIN_SPATIAL_CELL,
  });
  if (std::abs(desired - spatial_hash_.cell_size()) > 0.02 * spatial_hash_.cell_size()) {
    spatial_hash_.set_cell_size(desired);
    needs_pair_rebuild_ = true;
  }
}

double DEMSolver::compute_min_rayleigh_dt() const noexcept {
  double min_dt = 1.0;
  bool any = false;
  for (int t = 0; t < PARTICLE_TYPE_COUNT; ++t) {
    const auto& tc = params_.particle_types[t];
    bool active = tc.enabled;
    if (!active) {
      for (const auto& sp : preset_.spawn_points) {
        if (sp.enabled && sp.particle_type == t) {
          active = true;
          break;
        }
      }
    }
    if (!active) continue;
    any = true;
    const double r_min = tc.base_radius *
                         (tc.psd_mode == ParticleDistType::Normal
                              ? 0.4
                              : (tc.psd_mode == ParticleDistType::Uniform
                                     ? std::max(0.2, 1.0 - tc.psd_spread)
                                     : 1.0));
    if (params_.contact_model == ContactModel::Linear && tc.use_explicit_linear_k) {
      const double m_min = tc.density * FOUR_THIRDS_PI * r_min * r_min * r_min;
      const double k_max = std::max(1.0, tc.linear_kn);
      min_dt = std::min(min_dt, 0.2 * std::sqrt(m_min / k_max));
    } else {
      const double rdt = rayleigh_critical_dt(r_min, tc.density, tc.youngs_modulus, tc.poisson_ratio);
      min_dt = std::min(min_dt, rdt);
    }
  }
  if (!any) return 1e-4;
  return std::max(1e-7, min_dt);
}

double DEMSolver::sample_psd_factor(int type) {
  const auto& cfg = params_.particle_types[type];
  std::uniform_real_distribution<double> u01(0.0, 1.0);
  if (cfg.psd_mode == ParticleDistType::Uniform) {
    const double spread = std::clamp(cfg.psd_spread, 0.0, 0.8);
    return 1.0 + (2.0 * u01(rng_) - 1.0) * spread;
  }
  if (cfg.psd_mode == ParticleDistType::Normal) {
    const double u1 = std::max(1e-9, u01(rng_));
    const double u2 = u01(rng_);
    const double z = std::sqrt(-2.0 * std::log(u1)) * std::cos(2.0 * PI * u2);
    const double sigma = std::clamp(cfg.psd_sigma, 0.005, 0.5);
    return std::clamp(1.0 + z * sigma, 0.4, 2.0);
  }
  return 1.0;
}

int DEMSolver::select_spawn_type(const SpawnPoint3D* pt, int slot_idx) {
  if (pt && pt->particle_type >= 0 && pt->particle_type < PARTICLE_TYPE_COUNT) {
    return pt->particle_type;
  }
  const double wA = type_weights_[0], wB = type_weights_[1], wC = type_weights_[2];
  if (pt && pt->spawn_order == SpawnOrder::Layered) {
    const int cycle = pt->quantity > 0 ? pt->quantity : 100;
    const int pos = (slot_idx >= 0 ? slot_idx : pt->emitted) % cycle;
    const int cutA = static_cast<int>(std::llround(cycle * wA));
    const int cutB = cutA + static_cast<int>(std::llround(cycle * wB));
    if (pos < cutA && wA > 0.0) return 0;
    if (pos < cutB && wB > 0.0) return 1;
    if (wC > 0.0) return 2;
    if (wB > 0.0) return 1;
    return 0;
  }
  std::uniform_real_distribution<double> u01(0.0, 1.0);
  const double r = u01(rng_);
  if (r < wA) return 0;
  if (r < wA + wB) return 1;
  if (wC > 0.0) return 2;
  return wB > 0.0 ? 1 : 0;
}

Vec3 DEMSolver::sample_spawn_velocity(const SpawnPoint3D& pt) {
  const double vx0 = pt.initial_velocity.x;
  const double vy0 = pt.initial_velocity.y;
  const double vz0 = pt.initial_velocity.z;
  const double speed = std::sqrt(vx0 * vx0 + vy0 * vy0 + vz0 * vz0);
  std::uniform_real_distribution<double> u01(0.0, 1.0);

  if (speed < 1e-8) {
    const double s = std::tan(std::clamp(pt.spread_angle_deg, 0.0, 60.0) * PI / 180.0) * 0.25;
    return {(u01(rng_) - 0.5) * s, (u01(rng_) - 0.5) * s, (u01(rng_) - 0.5) * s};
  }
  const double max_angle = std::clamp(pt.spread_angle_deg, 0.0, 60.0) * PI / 180.0;
  if (max_angle < 1e-5) {
    return {vx0, vy0, vz0};
  }
  const double inv = 1.0 / speed;
  const double dx = vx0 * inv, dy = vy0 * inv, dz = vz0 * inv;
  double ax = 0.0, ay = 1.0, az = 0.0;
  if (std::abs(dy) > 0.9) { ax = 1.0; ay = 0.0; }
  double ux = ay * dz - az * dy, uy = az * dx - ax * dz, uz = ax * dy - ay * dx;
  const double ulen = std::sqrt(ux * ux + uy * uy + uz * uz);
  ux /= ulen; uy /= ulen; uz /= ulen;
  const double wx = dy * uz - dz * uy, wy = dz * ux - dx * uz, wz = dx * uy - dy * ux;

  const double cos_max = std::cos(max_angle);
  const double cos_t = 1.0 - u01(rng_) * (1.0 - cos_max);
  const double sin_t = std::sqrt(std::max(0.0, 1.0 - cos_t * cos_t));
  const double phi = u01(rng_) * 2.0 * PI;
  const double cp = std::cos(phi), sp = std::sin(phi);
  return {
      (dx * cos_t + sin_t * (ux * cp + wx * sp)) * speed,
      (dy * cos_t + sin_t * (uy * cp + wy * sp)) * speed,
      (dz * cos_t + sin_t * (uz * cp + wz * sp)) * speed,
  };
}

bool DEMSolver::spawn_particle(double x, double y, double z,
                               int type,
                               double vx, double vy, double vz,
                               double wx, double wy, double wz,
                               double radius_override,
                               bool is_fixed) {
  if (buf_.count >= buf_.capacity) {
    const int new_cap = buf_.capacity * 2;
    buf_.reserve(new_cap);
    fx_.resize(new_cap, 0.0);
    fy_.resize(new_cap, 0.0);
    fz_.resize(new_cap, 0.0);
    tx_.resize(new_cap, 0.0);
    ty_.resize(new_cap, 0.0);
    tz_.resize(new_cap, 0.0);
    prev_x_.resize(new_cap, 0.0);
    prev_y_.resize(new_cap, 0.0);
    prev_z_.resize(new_cap, 0.0);
    spatial_hash_.resize(new_cap);
  }

  const int idx = buf_.count++;
  const int safe_type = (type >= 0 && type < PARTICLE_TYPE_COUNT) ? type : 0;
  const auto& tc = params_.particle_types[safe_type];
  const double r = radius_override > 0.0 ? radius_override : tc.base_radius * sample_psd_factor(safe_type);
  const double m = tc.density * FOUR_THIRDS_PI * r * r * r;
  const double inertia = 0.4 * m * r * r;

  buf_.id[idx] = next_particle_id_++;
  buf_.x[idx] = x;
  buf_.y[idx] = y;
  buf_.z[idx] = z;
  buf_.vx[idx] = is_fixed ? 0.0 : vx;
  buf_.vy[idx] = is_fixed ? 0.0 : vy;
  buf_.vz[idx] = is_fixed ? 0.0 : vz;
  buf_.wx[idx] = is_fixed ? 0.0 : wx;
  buf_.wy[idx] = is_fixed ? 0.0 : wy;
  buf_.wz[idx] = is_fixed ? 0.0 : wz;

  std::uniform_real_distribution<double> u01(0.0, 1.0);
  const double u1 = u01(rng_);
  const double u2 = u01(rng_) * 2.0 * PI;
  const double u3 = u01(rng_) * 2.0 * PI;
  const double sq1 = std::sqrt(1.0 - u1), sq2 = std::sqrt(u1);
  buf_.qx[idx] = sq1 * std::sin(u2);
  buf_.qy[idx] = sq1 * std::cos(u2);
  buf_.qz[idx] = sq2 * std::sin(u3);
  buf_.qw[idx] = sq2 * std::cos(u3);

  buf_.radius[idx] = r;
  buf_.mass[idx] = m;
  buf_.inv_mass[idx] = is_fixed ? 0.0 : (1.0 / m);
  buf_.inv_inertia[idx] = is_fixed ? 0.0 : (1.0 / inertia);
  buf_.type[idx] = static_cast<uint8_t>(safe_type);
  buf_.is_fixed[idx] = is_fixed ? uint8_t{1} : uint8_t{0};
  buf_.contact_force[idx] = 0.0;
  buf_.birth_time[idx] = sim_time_;

  if (is_fixed) {
    fx_[idx] = fy_[idx] = fz_[idx] = 0.0;
    tx_[idx] = ty_[idx] = tz_[idx] = 0.0;
  } else {
    fx_[idx] = -params_.air_drag * m * vx;
    fy_[idx] = -m * params_.gravity - params_.air_drag * m * vy;
    fz_[idx] = -params_.air_drag * m * vz;
    tx_[idx] = -params_.air_drag * inertia * wx;
    ty_[idx] = -params_.air_drag * inertia * wy;
    tz_[idx] = -params_.air_drag * inertia * wz;
  }

  prev_x_[idx] = x;
  prev_y_[idx] = y;
  prev_z_[idx] = z;
  active_max_radius_ = std::max(active_max_radius_, r);

  ++spawned_total_count_;
  spawned_total_mass_ += m;
  tracker_.on_particle_spawned(buf_, idx, sim_time_);
  needs_pair_rebuild_ = true;
  return true;
}

void DEMSolver::set_particle_fixed(int idx, bool fixed) {
  if (idx < 0 || idx >= buf_.count) return;
  buf_.is_fixed[idx] = fixed ? uint8_t{1} : uint8_t{0};
  if (fixed) {
    buf_.inv_mass[idx] = 0.0;
    buf_.inv_inertia[idx] = 0.0;
    buf_.vx[idx] = buf_.vy[idx] = buf_.vz[idx] = 0.0;
    buf_.wx[idx] = buf_.wy[idx] = buf_.wz[idx] = 0.0;
    fx_[idx] = fy_[idx] = fz_[idx] = 0.0;
    tx_[idx] = ty_[idx] = tz_[idx] = 0.0;
    buf_.contact_force[idx] = 0.0;
  } else {
    const double m = buf_.mass[idx];
    const double r = buf_.radius[idx];
    const double inertia = 0.4 * m * r * r;
    buf_.inv_mass[idx] = m > 0.0 ? (1.0 / m) : 0.0;
    buf_.inv_inertia[idx] = inertia > 0.0 ? (1.0 / inertia) : 0.0;
  }
}

int DEMSolver::spawn_cluster(double cx, double cy, double cz,
                             double cluster_radius, int count,
                             double type_b_ratio) {
  int spawned = 0;
  std::uniform_real_distribution<double> u01(0.0, 1.0);
  const double r_ref = std::max(
      params_.particle_types[0].base_radius,
      params_.particle_types[1].base_radius);
  const double spacing = 2.05 * r_ref;
  int attempts = 0;
  while (spawned < count && attempts < count * 20) {
    ++attempts;
    const double u = u01(rng_);
    const double cos_t = 2.0 * u01(rng_) - 1.0;
    const double sin_t = std::sqrt(std::max(0.0, 1.0 - cos_t * cos_t));
    const double phi = u01(rng_) * 2.0 * PI;
    const double rad = cluster_radius * std::cbrt(u);
    const double px = cx + rad * sin_t * std::cos(phi);
    const double py = cy + rad * cos_t;
    const double pz = cz + rad * sin_t * std::sin(phi);

    bool overlap = false;
    for (int i = 0; i < buf_.count; ++i) {
      const double dx = buf_.x[i] - px;
      const double dy = buf_.y[i] - py;
      const double dz = buf_.z[i] - pz;
      const double dmin = std::max(spacing, buf_.radius[i] + r_ref) * 0.98;
      if (dx * dx + dy * dy + dz * dz < dmin * dmin) {
        overlap = true;
        break;
      }
    }
    if (overlap) continue;
    const int type = (u01(rng_) < type_b_ratio) ? 1 : 0;
    if (spawn_particle(px, py, pz, type, 0.0, 0.0, 0.0)) {
      ++spawned;
    }
  }
  return spawned;
}

bool DEMSolver::resolve_fill_region_for(
    InitialFillTargetZone target_zone,
    bool& out_is_cyl, ZoneCylinderAxis& out_axis, Vec3& out_center,
    double& out_radius, double& out_half_len, DomainBounds3D& out_box) const {
  const auto& fill = preset_.initial_fill;
  out_axis = ZoneCylinderAxis::Z;

  if (target_zone == InitialFillTargetZone::RightChamber ||
      target_zone == InitialFillTargetZone::LeftChamber) {
    const ZoneRole want_role = (target_zone == InitialFillTargetZone::RightChamber)
                                   ? ZoneRole::RightChamber
                                   : ZoneRole::LeftChamber;
    for (const auto& z : preset_.zones) {
      if (z.enabled && z.role == want_role) {
        out_is_cyl = (z.shape == ZoneShape::Cylinder);
        out_axis = z.axis;
        out_center = {z.x, z.y, z.z};
        out_radius = z.radius;
        out_half_len = z.half_length;
        out_box = {z.x - z.half_x, z.x + z.half_x,
                   z.y - z.half_y, z.y + z.half_y,
                   z.z - z.half_z, z.z + z.half_z};
        if (!mesh_bvh_.empty()) {
          const auto mb = compute_mesh_bounds(preset_.mesh_parts);
          out_box.min_x = std::max(out_box.min_x, mb.min_x);
          out_box.max_x = std::min(out_box.max_x, mb.max_x);
          out_box.min_y = std::max(out_box.min_y, mb.min_y);
          out_box.max_y = std::min(out_box.max_y, mb.max_y);
          out_box.min_z = std::max(out_box.min_z, mb.min_z);
          out_box.max_z = std::min(out_box.max_z, mb.max_z);
          if (out_is_cyl) {
            if (out_axis == ZoneCylinderAxis::Z) {
              const double z0 = std::max(z.z - z.half_length, mb.min_z);
              const double z1 = std::min(z.z + z.half_length, mb.max_z);
              out_center.z = 0.5 * (z0 + z1);
              out_half_len = std::max(0.005, 0.5 * (z1 - z0));
            } else if (out_axis == ZoneCylinderAxis::X) {
              const double x0 = std::max(z.x - z.half_length, mb.min_x);
              const double x1 = std::min(z.x + z.half_length, mb.max_x);
              out_center.x = 0.5 * (x0 + x1);
              out_half_len = std::max(0.005, 0.5 * (x1 - x0));
            } else {
              const double y0 = std::max(z.y - z.half_length, mb.min_y);
              const double y1 = std::min(z.y + z.half_length, mb.max_y);
              out_center.y = 0.5 * (y0 + y1);
              out_half_len = std::max(0.005, 0.5 * (y1 - y0));
            }
          }
        }
        return true;
      }
    }
  }

  out_is_cyl = fill.is_cylinder;
  out_center = fill.center;
  out_radius = fill.radius;
  out_half_len = fill.half_length;
  out_box = fill.box;
  return fill.enabled;
}

bool DEMSolver::resolve_fill_region(
    bool& out_is_cyl, ZoneCylinderAxis& out_axis, Vec3& out_center,
    double& out_radius, double& out_half_len, DomainBounds3D& out_box) const {
  return resolve_fill_region_for(
      preset_.initial_fill.target_zone,
      out_is_cyl, out_axis, out_center, out_radius, out_half_len, out_box);
}

void DEMSolver::populate_initial_fill() {
  const auto& fill = preset_.initial_fill;
  batch_jobs_.clear();
  if (!fill.enabled ||
      (fill.count <= 0 && fill.target_mass_kg <= 0.0 && fill.right_count <= 0 && fill.left_count <= 0)) {
    return;
  }

  if (fill.right_count > 0 || fill.left_count > 0) {
    if (fill.right_count > 0) {
      BatchFillJob job;
      job.target_zone = InitialFillTargetZone::RightChamber;
      job.target_count = fill.right_count;
      job.particle_type = fill.right_particle_type;
      batch_jobs_.push_back(job);
    }
    if (fill.left_count > 0) {
      BatchFillJob job;
      job.target_zone = InitialFillTargetZone::LeftChamber;
      job.target_count = fill.left_count;
      job.particle_type = fill.left_particle_type;
      batch_jobs_.push_back(job);
    }
  } else {
    BatchFillJob job;
    job.target_zone = fill.target_zone;
    job.target_count = fill.count;
    job.target_mass_kg = fill.target_mass_kg;
    job.particle_type =
        (fill.target_zone == InitialFillTargetZone::LeftChamber) ? fill.left_particle_type : fill.right_particle_type;
    batch_jobs_.push_back(job);
  }

  const double max_r = active_max_radius_;
  const double d_eff = 2.04 * max_r;
  const double dx_step = d_eff;
  const double dz_step = 0.8660254037844386 * d_eff;
  const double dy_step = 0.8164965809277260 * d_eff;
  const bool check_mesh = fill.avoid_mesh_collision && !mesh_bvh_.empty();

  auto job_need_more = [](const BatchFillJob& job) {
    if (job.target_mass_kg > 0.0) {
      if (job.placed_mass_kg >= job.target_mass_kg) return false;
      if (job.target_count > 0 && job.placed_count >= job.target_count) return false;
      return true;
    }
    return job.placed_count < job.target_count;
  };

  int total_placed = 0;
  double total_mass = 0.0;
  int total_target_cnt = 0;
  double total_target_mass = 0.0;
  bool any_remaining = false;

  for (size_t job_idx = 0; job_idx < batch_jobs_.size(); ++job_idx) {
    auto& job = batch_jobs_[job_idx];
    total_target_cnt += job.target_count;
    total_target_mass += job.target_mass_kg;

    bool is_cyl = false;
    ZoneCylinderAxis cyl_axis = ZoneCylinderAxis::Z;
    Vec3 center{};
    double radius = 0.0, half_len = 0.0;
    DomainBounds3D box{};
    resolve_fill_region_for(job.target_zone, is_cyl, cyl_axis, center, radius, half_len, box);

    if (job_idx > 0 && buf_.count > 0) {
      spatial_hash_.rebuild(buf_.x.data(), buf_.y.data(), buf_.z.data(), buf_.count);
    }

    double x_min, x_max, y_min, y_max, z_min, z_max;
    if (is_cyl) {
      const double r_eff = std::max(0.005, radius - 1.15 * max_r);
      if (cyl_axis == ZoneCylinderAxis::X) {
        x_min = center.x - half_len + 1.15 * max_r;
        x_max = center.x + half_len - 1.15 * max_r;
        y_min = center.y - r_eff;
        y_max = center.y + r_eff;
        z_min = center.z - r_eff;
        z_max = center.z + r_eff;
      } else if (cyl_axis == ZoneCylinderAxis::Y) {
        x_min = center.x - r_eff;
        x_max = center.x + r_eff;
        y_min = center.y - half_len + 1.15 * max_r;
        y_max = center.y + half_len - 1.15 * max_r;
        z_min = center.z - r_eff;
        z_max = center.z + r_eff;
      } else {
        x_min = center.x - r_eff;
        x_max = center.x + r_eff;
        y_min = center.y - r_eff;
        y_max = center.y + r_eff;
        z_min = center.z - half_len + 1.15 * max_r;
        z_max = center.z + half_len - 1.15 * max_r;
      }
    } else {
      x_min = box.min_x + 1.15 * max_r;
      x_max = box.max_x - 1.15 * max_r;
      y_min = box.min_y + 1.15 * max_r;
      y_max = box.max_y - 1.15 * max_r;
      z_min = box.min_z + 1.15 * max_r;
      z_max = box.max_z - 1.15 * max_r;
    }

    const double cyl_r_lim = std::max(0.005, radius - 1.15 * max_r);

    for (int ly = 0; ; ++ly) {
      const double py = y_min + ly * dy_step;
      if (py > y_max || !job_need_more(job)) break;
      const double ox_layer = ((ly & 1) != 0) ? 0.5 * dx_step : 0.0;
      const double oz_layer = ((ly & 1) != 0) ? 0.2886751345948129 * d_eff : 0.0;

      for (int lz = 0; ; ++lz) {
        const double pz = z_min + oz_layer + lz * dz_step;
        if (pz > z_max || !job_need_more(job)) break;
        const double ox_row = ((lz & 1) != 0) ? 0.5 * dx_step : 0.0;

        for (int lx = 0; ; ++lx) {
          const double px = x_min + ox_layer + ox_row + lx * dx_step;
          if (px > x_max || !job_need_more(job)) break;

          if (is_cyl) {
            double d2 = 0.0;
            if (cyl_axis == ZoneCylinderAxis::X) {
              d2 = (py - center.y) * (py - center.y) + (pz - center.z) * (pz - center.z);
            } else if (cyl_axis == ZoneCylinderAxis::Y) {
              d2 = (px - center.x) * (px - center.x) + (pz - center.z) * (pz - center.z);
            } else {
              d2 = (px - center.x) * (px - center.x) + (py - center.y) * (py - center.y);
            }
            if (d2 > cyl_r_lim * cyl_r_lim) continue;
          }
          const int pt = (job.particle_type >= 0 && job.particle_type < PARTICLE_TYPE_COUNT)
                             ? job.particle_type
                             : select_spawn_type(nullptr, job.placed_count);
          const double pr = std::min(
              params_.particle_types[pt].base_radius * sample_psd_factor(pt),
              1.01 * max_r);
          if (check_mesh && !is_mesh_clear(px, py, pz, 1.05 * pr)) {
            continue;
          }
          if (job_idx > 0 && buf_.count > 0) {
            bool blocked = false;
            spatial_hash_.query_neighbors(px, py, pz, [&](int idx) {
              if (blocked) return;
              const double dx = buf_.x[idx] - px;
              const double dy = buf_.y[idx] - py;
              const double dz = buf_.z[idx] - pz;
              const double dmin = (pr + buf_.radius[idx]) * 1.02;
              if (dx * dx + dy * dy + dz * dz < dmin * dmin) blocked = true;
            });
            if (blocked) continue;
          }
          const int prev_cap = buf_.capacity;
          if (spawn_particle(px, py, pz, pt, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, pr)) {
            ++job.placed_count;
            job.placed_mass_kg += buf_.mass[buf_.count - 1];
            ++total_placed;
            total_mass += buf_.mass[buf_.count - 1];
            if (job_idx > 0) {
              if (buf_.capacity != prev_cap) {
                spatial_hash_.rebuild(buf_.x.data(), buf_.y.data(), buf_.z.data(), buf_.count);
              } else {
                spatial_hash_.insert(buf_.count - 1, px, py, pz);
              }
            }
          }
        }
      }
    }
    if (job_need_more(job)) {
      any_remaining = true;
    }
  }

  batch_target_count_ = total_target_cnt;
  batch_target_mass_kg_ = total_target_mass;
  batch_placed_count_ = total_placed;
  batch_placed_mass_kg_ = total_mass;
  batch_remaining_ = any_remaining;
  batch_fill_done_time_ = batch_remaining_ ? -1.0 : 0.0;
}

void DEMSolver::handle_staged_batch_fill(double dt) {
  if (!batch_remaining_ || batch_jobs_.empty()) return;
  const auto& fill = preset_.initial_fill;
  auto job_need_more = [](const BatchFillJob& job) {
    if (job.target_mass_kg > 0.0) {
      if (job.placed_mass_kg >= job.target_mass_kg) return false;
      if (job.target_count > 0 && job.placed_count >= job.target_count) return false;
      return true;
    }
    return job.placed_count < job.target_count;
  };

  const double max_r = active_max_radius_;
  const bool check_mesh = fill.avoid_mesh_collision && !mesh_bvh_.empty();
  std::uniform_real_distribution<double> u01(0.0, 1.0);
  bool any_remaining = false;
  bool hash_built = false;

  for (auto& job : batch_jobs_) {
    if (!job_need_more(job)) continue;

    bool is_cyl = false;
    ZoneCylinderAxis cyl_axis = ZoneCylinderAxis::Z;
    Vec3 center{};
    double radius = 0.0, half_len = 0.0;
    DomainBounds3D box{};
    resolve_fill_region_for(job.target_zone, is_cyl, cyl_axis, center, radius, half_len, box);

    const double inject_rate = std::max(1200.0, static_cast<double>(std::max(100, job.target_count)) * 4.0);
    job.spawn_accum += inject_rate * dt;

    if (job.spawn_accum >= 1.0 && !hash_built) {
      spatial_hash_.rebuild(buf_.x.data(), buf_.y.data(), buf_.z.data(), buf_.count);
      hash_built = true;
    }

    int spawned_now = 0;
    while (job.spawn_accum >= 1.0 && spawned_now < 250 && job_need_more(job)) {
      job.spawn_accum -= 1.0;
      const int ptype = (job.particle_type >= 0 && job.particle_type < PARTICLE_TYPE_COUNT)
                            ? job.particle_type
                            : select_spawn_type(nullptr, job.placed_count);
      const double pr = params_.particle_types[ptype].base_radius * sample_psd_factor(ptype);
      bool placed = false;

      for (int attempt = 0; attempt < 12; ++attempt) {
        double px = 0.0, py = 0.0, pz = 0.0;
        if (is_cyl) {
          const double r_lim = std::max(0.004, radius - 1.5 * max_r);
          if (cyl_axis == ZoneCylinderAxis::Z) {
            const double r_u = r_lim * 0.7 * (2.0 * u01(rng_) - 1.0);
            px = center.x + r_u;
            py = center.y + 0.35 * radius + 0.35 * radius * u01(rng_);
            pz = center.z + (2.0 * u01(rng_) - 1.0) * std::max(0.004, half_len - 1.5 * max_r);
          } else if (cyl_axis == ZoneCylinderAxis::X) {
            const double r_u = r_lim * 0.7 * (2.0 * u01(rng_) - 1.0);
            px = center.x + (2.0 * u01(rng_) - 1.0) * std::max(0.004, half_len - 1.5 * max_r);
            py = center.y + 0.35 * radius + 0.35 * radius * u01(rng_);
            pz = center.z + r_u;
          } else {
            const double ang = u01(rng_) * 2.0 * PI;
            const double rad = r_lim * std::sqrt(u01(rng_));
            px = center.x + rad * std::cos(ang);
            pz = center.z + rad * std::sin(ang);
            py = center.y + std::max(0.004, half_len - 2.0 * max_r) * (0.4 + 0.55 * u01(rng_));
          }
        } else {
          px = box.min_x + 1.5 * max_r + u01(rng_) * std::max(0.002, (box.max_x - box.min_x) - 3.0 * max_r);
          pz = box.min_z + 1.5 * max_r + u01(rng_) * std::max(0.002, (box.max_z - box.min_z) - 3.0 * max_r);
          py = box.min_y + (0.60 + 0.35 * u01(rng_)) * std::max(0.01, box.max_y - box.min_y - 1.5 * max_r);
        }

        if (check_mesh && !is_mesh_clear(px, py, pz, 1.05 * pr)) continue;
        bool blocked = false;
        spatial_hash_.query_neighbors(px, py, pz, [&](int idx) {
          if (blocked) return;
          const double dx = buf_.x[idx] - px;
          const double dy = buf_.y[idx] - py;
          const double dz = buf_.z[idx] - pz;
          const double dmin = (pr + buf_.radius[idx]) * 1.02;
          if (dx * dx + dy * dy + dz * dz < dmin * dmin) blocked = true;
        });
        if (!blocked) {
          const int prev_cap = buf_.capacity;
          if (spawn_particle(px, py, pz, ptype, 0.0, -0.35, 0.0, 0.0, 0.0, 0.0, pr)) {
            if (buf_.capacity != prev_cap) {
              spatial_hash_.rebuild(buf_.x.data(), buf_.y.data(), buf_.z.data(), buf_.count);
            } else {
              spatial_hash_.insert(buf_.count - 1, px, py, pz);
            }
            ++job.placed_count;
            job.placed_mass_kg += buf_.mass[buf_.count - 1];
            ++batch_placed_count_;
            batch_placed_mass_kg_ += buf_.mass[buf_.count - 1];
            ++spawned_now;
            placed = true;
            break;
          }
        }
      }
      if (!placed) {
        job.spawn_accum = std::min(job.spawn_accum + 1.0, 2.0);
        break;
      }
    }
    if (job_need_more(job)) {
      any_remaining = true;
    }
  }

  if (!any_remaining) {
    batch_remaining_ = false;
    batch_fill_done_time_ = settling_elapsed_s_;
  }
}

void DEMSolver::begin_active_transport_phase() {
  phase_ = SolverPhase::Active;
  settling_duration_s_ = settling_elapsed_s_;
  batch_remaining_ = false;
  sim_time_ = 0.0;
  apply_initial_rotation_angle();
  wall_force_ = Vec3{};
  wall_force_mag_ = 0.0;
  wall_torque_ = Vec3{};
  wall_torque_axis_ = 0.0;
  wall_power_w_ = 0.0;
  cumulative_wall_work_ = 0.0;
  tracker_.lock_settled_baseline(buf_, 0.0);
  diag_.kn_cap_activations = 0;
  diag_.depenetration_events = 0;
  diag_.mesh_edge_dedup_count = 0;
}

SolverStateCheckpoint DEMSolver::create_checkpoint() const {
  SolverStateCheckpoint ckpt;
  ckpt.buf = buf_;
  ckpt.fx = fx_;
  ckpt.fy = fy_;
  ckpt.fz = fz_;
  ckpt.tx = tx_;
  ckpt.ty = ty_;
  ckpt.tz = tz_;
  ckpt.prev_x = prev_x_;
  ckpt.prev_y = prev_y_;
  ckpt.prev_z = prev_z_;
  ckpt.pair_i = pair_i_;
  ckpt.pair_j = pair_j_;
  ckpt.pair_hist = pair_hist_;
  ckpt.wall_pair_w = wall_pair_w_;
  ckpt.wall_pair_i = wall_pair_i_;
  ckpt.wall_pair_hist = wall_pair_hist_;
  ckpt.wall_pair_side = wall_pair_side_;
  ckpt.mesh_pair_i = mesh_pair_i_;
  ckpt.mesh_pair_tri = mesh_pair_tri_;
  ckpt.mesh_pair_hist = mesh_pair_hist_;
  ckpt.mesh_pair_side = mesh_pair_side_;
  ckpt.static_mesh_offsets = static_mesh_offsets_;
  ckpt.moving_mesh_offsets = moving_mesh_offsets_;
  ckpt.static_mesh_pair_count = static_mesh_pair_count_;
  ckpt.rng = rng_;
  ckpt.next_particle_id = next_particle_id_;
  ckpt.spawned_total_count = spawned_total_count_;
  ckpt.spawned_total_mass = spawned_total_mass_;
  ckpt.active_max_radius = active_max_radius_;
  ckpt.settling_duration_s = settling_duration_s_;
  ckpt.phase = phase_;
  return ckpt;
}

void DEMSolver::restore_checkpoint(const SolverStateCheckpoint& ckpt, const SimParams& new_params) {
  sync_params(new_params);
  buf_ = ckpt.buf;
  const int cap = std::max(buf_.capacity, buf_.count);
  fx_ = ckpt.fx; fx_.resize(cap, 0.0);
  fy_ = ckpt.fy; fy_.resize(cap, 0.0);
  fz_ = ckpt.fz; fz_.resize(cap, 0.0);
  tx_ = ckpt.tx; tx_.resize(cap, 0.0);
  ty_ = ckpt.ty; ty_.resize(cap, 0.0);
  tz_ = ckpt.tz; tz_.resize(cap, 0.0);
  prev_x_ = buf_.x; prev_x_.resize(cap, 0.0);
  prev_y_ = buf_.y; prev_y_.resize(cap, 0.0);
  prev_z_ = buf_.z; prev_z_.resize(cap, 0.0);
  pair_i_ = ckpt.pair_i;
  pair_j_ = ckpt.pair_j;
  pair_hist_ = ckpt.pair_hist;
  wall_pair_w_ = ckpt.wall_pair_w;
  wall_pair_i_ = ckpt.wall_pair_i;
  wall_pair_hist_ = ckpt.wall_pair_hist;
  wall_pair_side_ = ckpt.wall_pair_side;
  mesh_pair_i_ = ckpt.mesh_pair_i;
  mesh_pair_tri_ = ckpt.mesh_pair_tri;
  mesh_pair_hist_ = ckpt.mesh_pair_hist;
  mesh_pair_side_ = ckpt.mesh_pair_side;
  static_mesh_offsets_ = ckpt.static_mesh_offsets;
  moving_mesh_offsets_ = ckpt.moving_mesh_offsets;
  static_mesh_pair_count_ = ckpt.static_mesh_pair_count;

  rng_ = ckpt.rng;
  next_particle_id_ = ckpt.next_particle_id;
  spawned_total_count_ = ckpt.spawned_total_count;
  spawned_total_mass_ = ckpt.spawned_total_mass;
  active_max_radius_ = ckpt.active_max_radius;
  settling_duration_s_ = ckpt.settling_duration_s;
  settling_elapsed_s_ = ckpt.settling_duration_s;
  phase_ = SolverPhase::Active;
  batch_remaining_ = false;
  sim_time_ = 0.0;
  last_mesh_motion_mode_ = params_.mesh_motion_mode;
  apply_initial_rotation_angle();
  wall_force_ = Vec3{};
  wall_force_mag_ = 0.0;
  wall_torque_ = Vec3{};
  wall_torque_axis_ = 0.0;
  wall_power_w_ = 0.0;
  cumulative_wall_work_ = 0.0;
  diag_ = SolverDiagnostics{};
  spatial_hash_.resize(cap);
  update_spatial_cell_size();
  spatial_hash_.rebuild(buf_.x.data(), buf_.y.data(), buf_.z.data(), buf_.count);
  needs_pair_rebuild_ = true;
  disp_accum_ = wall_disp_accum_ = mesh_disp_accum_ = 0.0;
  tracker_.lock_settled_baseline(buf_, 0.0);
}

bool DEMSolver::is_mesh_clear(
    double px, double py, double pz, double clearance) const noexcept {
  if (mesh_bvh_.empty()) return true;
  const double search_r = clearance * 1.05;
  const double clear_sq = clearance * clearance;

  if (mesh_bvh_.static_root() >= 0) {
    if (mesh_bvh_.min_distance_sq_in_root(
            mesh_bvh_.static_root(), px, py, pz, search_r) < clear_sq) {
      return false;
    }
  }

  if (mesh_bvh_.moving_root() >= 0) {
    const double dxW = px - mesh_transform_.pos_x;
    const double dyW = py - mesh_transform_.pos_y;
    const double dzW = pz - mesh_transform_.pos_z;
    double lpx = dxW, lpy = dyW, lpz = dzW;
    if (mesh_rot_axis_ == 1) {
      lpy = dyW * mesh_cos_ + dzW * mesh_sin_;
      lpz = -dyW * mesh_sin_ + dzW * mesh_cos_;
    } else if (mesh_rot_axis_ == 2) {
      lpx = dxW * mesh_cos_ - dzW * mesh_sin_;
      lpz = dxW * mesh_sin_ + dzW * mesh_cos_;
    } else if (mesh_rot_axis_ == 3) {
      lpx = dxW * mesh_cos_ + dyW * mesh_sin_;
      lpy = -dxW * mesh_sin_ + dyW * mesh_cos_;
    }
    if (mesh_bvh_.min_distance_sq_in_root(
            mesh_bvh_.moving_root(), lpx, lpy, lpz, search_r) < clear_sq) {
      return false;
    }
  }

  return true;
}

bool DEMSolver::has_pending_spawners() const noexcept {
  for (const auto& pt : preset_.spawn_points) {
    if (!pt.enabled) continue;
    const double rate = pt.use_global_rate ? params_.inflow_rate : pt.rate;
    if (rate <= 0.0) continue;
    if (pt.quantity > 0 && pt.emitted < pt.quantity) {
      return true;
    }
  }
  return false;
}

void DEMSolver::handle_spawning(double dt) {
  bool any_due = false;
  for (size_t s = 0; s < preset_.spawn_points.size(); ++s) {
    const auto& pt = preset_.spawn_points[s];
    if (!pt.enabled) continue;
    const double rate = pt.use_global_rate ? params_.inflow_rate : pt.rate;
    if (rate <= 0.0) continue;
    if (pt.quantity > 0 && pt.emitted >= pt.quantity) continue;
    if (spawn_accums_[s] + rate * dt >= 1.0) {
      any_due = true;
      break;
    }
  }
  if (!any_due) {
    for (size_t s = 0; s < preset_.spawn_points.size(); ++s) {
      const auto& pt = preset_.spawn_points[s];
      if (!pt.enabled) continue;
      const double rate = pt.use_global_rate ? params_.inflow_rate : pt.rate;
      if (rate <= 0.0 || (pt.quantity > 0 && pt.emitted >= pt.quantity)) continue;
      spawn_accums_[s] += rate * dt;
    }
    return;
  }

  spatial_hash_.rebuild(buf_.x.data(), buf_.y.data(), buf_.z.data(), buf_.count);

  std::uniform_real_distribution<double> u01(0.0, 1.0);
  for (size_t s = 0; s < preset_.spawn_points.size(); ++s) {
    auto& pt = preset_.spawn_points[s];
    if (!pt.enabled) continue;
    const double rate = pt.use_global_rate ? params_.inflow_rate : pt.rate;
    if (rate <= 0.0) continue;
    if (pt.quantity > 0 && pt.emitted >= pt.quantity) continue;

    spawn_accums_[s] += rate * dt;
    while (spawn_accums_[s] >= 1.0) {
      if (pt.quantity > 0 && pt.emitted >= pt.quantity) {
        spawn_accums_[s] = 0.0;
        break;
      }
      spawn_accums_[s] -= 1.0;

      const int ptype = select_spawn_type(&pt, pt.emitted);
      const double pr = params_.particle_types[ptype].base_radius * sample_psd_factor(ptype);
      bool placed = false;
      for (int attempt = 0; attempt < 12; ++attempt) {
        const double ang = u01(rng_) * 2.0 * PI;
        const double rad = std::sqrt(u01(rng_)) * std::max(0.0, pt.radius - pr);
        const double px = pt.x + rad * std::cos(ang);
        const double pz = pt.z + rad * std::sin(ang);
        const double py = pt.y + (u01(rng_) - 0.5) * pr * 0.5;

        if (!is_mesh_clear(px, py, pz, 1.05 * pr)) continue;

        bool blocked = false;
        spatial_hash_.query_neighbors(px, py, pz, [&](int idx) {
          if (blocked) return;
          const double dx = buf_.x[idx] - px;
          const double dy = buf_.y[idx] - py;
          const double dz = buf_.z[idx] - pz;
          const double dmin = (pr + buf_.radius[idx]) * 1.02;
          if (dx * dx + dy * dy + dz * dz < dmin * dmin) blocked = true;
        });
        if (!blocked) {
          const Vec3 v = sample_spawn_velocity(pt);
          const int prev_cap = buf_.capacity;
          if (spawn_particle(px, py, pz, ptype, v.x, v.y, v.z, 0.0, 0.0, 0.0, pr)) {
            if (buf_.capacity != prev_cap) {
              spatial_hash_.rebuild(buf_.x.data(), buf_.y.data(), buf_.z.data(), buf_.count);
            } else {
              spatial_hash_.insert(buf_.count - 1, px, py, pz);
            }
            ++pt.emitted;
            placed = true;
          }
          break;
        }
      }
      if (!placed) {
        spawn_accums_[s] = std::min(spawn_accums_[s] + 1.0, 2.0);
        break;
      }
    }
  }
}

void DEMSolver::swap_particle(int dst, int src) {
  if (dst == src) return;
  buf_.id[dst] = buf_.id[src];
  buf_.x[dst] = buf_.x[src];
  buf_.y[dst] = buf_.y[src];
  buf_.z[dst] = buf_.z[src];
  buf_.vx[dst] = buf_.vx[src];
  buf_.vy[dst] = buf_.vy[src];
  buf_.vz[dst] = buf_.vz[src];
  buf_.wx[dst] = buf_.wx[src];
  buf_.wy[dst] = buf_.wy[src];
  buf_.wz[dst] = buf_.wz[src];
  buf_.qx[dst] = buf_.qx[src];
  buf_.qy[dst] = buf_.qy[src];
  buf_.qz[dst] = buf_.qz[src];
  buf_.qw[dst] = buf_.qw[src];
  buf_.radius[dst] = buf_.radius[src];
  buf_.mass[dst] = buf_.mass[src];
  buf_.inv_mass[dst] = buf_.inv_mass[src];
  buf_.inv_inertia[dst] = buf_.inv_inertia[src];
  buf_.contact_force[dst] = buf_.contact_force[src];
  buf_.birth_time[dst] = buf_.birth_time[src];
  buf_.type[dst] = buf_.type[src];
  buf_.is_fixed[dst] = buf_.is_fixed[src];
  buf_.current_zone_id[dst] = buf_.current_zone_id[src];
  buf_.last_stable_zone_id[dst] = buf_.last_stable_zone_id[src];
  buf_.origin_zone_id[dst] = buf_.origin_zone_id[src];
  buf_.zone_enter_time[dst] = buf_.zone_enter_time[src];
  buf_.visited_zone_mask[dst] = buf_.visited_zone_mask[src];
  buf_.round_trip_count[dst] = buf_.round_trip_count[src];
  buf_.round_trip_flag[dst] = buf_.round_trip_flag[src];
  buf_.carry_back_flag[dst] = buf_.carry_back_flag[src];
  prev_x_[dst] = prev_x_[src];
  prev_y_[dst] = prev_y_[src];
  prev_z_[dst] = prev_z_[src];
  fx_[dst] = fx_[src];
  fy_[dst] = fy_[src];
  fz_[dst] = fz_[src];
  tx_[dst] = tx_[src];
  ty_[dst] = ty_[src];
  tz_[dst] = tz_[src];
}

void DEMSolver::remove_out_of_bounds() {
  const auto& b = preset_.bounds;
  const double max_extent = std::max({b.max_x - b.min_x, b.max_y - b.min_y, b.max_z - b.min_z});
  const double margin = std::clamp(max_extent * BOUND_MARGIN_RATIO, BOUND_MARGIN_MIN, BOUND_MARGIN_MAX);
  const double min_x = b.min_x - margin, max_x = b.max_x + margin;
  const double min_y = b.min_y - margin, max_y = b.max_y + margin;
  const double min_z = b.min_z - margin, max_z = b.max_z + margin;

  bool removed = false;
  int i = 0;
  while (i < buf_.count) {
    if (buf_.is_fixed[i]) {
      ++i;
      continue;
    }
    const double px = buf_.x[i], py = buf_.y[i], pz = buf_.z[i];
    if (px < min_x || px > max_x || py < min_y || py > max_y || pz < min_z || pz > max_z) {
      const int last = buf_.count - 1;
      if (i != last) swap_particle(i, last);
      --buf_.count;
      removed = true;
    } else {
      ++i;
    }
  }
  if (removed) {
    // Contact table keys use persistent buf_.id[i], so spring history for all
    // surviving pairs remains completely intact! We only rebuild pair index lists.
    needs_pair_rebuild_ = true;
  }
}

void DEMSolver::ensure_contact_table_capacity(size_t needed) {
  if (contact_table_.size() >= needed &&
      contact_table_entries_ * 2 < contact_table_.size()) {
    return;
  }
  size_t new_cap = std::max<size_t>(65536, contact_table_.size());
  while (new_cap < needed * 2) new_cap <<= 1;

  std::vector<ContactTableEntry> next(new_cap);
  const size_t next_mask = new_cap - 1;
  const int32_t cur_stamp = contact_rebuild_id_;
  size_t entries = 0;

  for (const auto& e : contact_table_) {
    if (e.stamp != cur_stamp) continue;
    size_t slot = hash_keys(e.key_a, e.key_b) & next_mask;
    while (next[slot].stamp == cur_stamp) {
      slot = (slot + 1) & next_mask;
    }
    next[slot] = e;
    ++entries;
  }
  contact_table_.swap(next);
  contact_table_mask_ = next_mask;
  contact_table_entries_ = entries;
}

int DEMSolver::find_contact_slot(uint64_t key_a, uint64_t key_b) const noexcept {
  if (contact_table_.empty()) return -1;
  size_t slot = hash_keys(key_a, key_b) & contact_table_mask_;
  for (size_t probe = 0; probe < contact_table_.size(); ++probe) {
    const auto& e = contact_table_[slot];
    if (e.stamp != contact_rebuild_id_) return -1;
    if (e.key_a == key_a && e.key_b == key_b) return static_cast<int>(slot);
    slot = (slot + 1) & contact_table_mask_;
  }
  return -1;
}

void DEMSolver::store_contact_entry(
    uint64_t key_a, uint64_t key_b, const ContactHistoryState& hist, int8_t side) {
  ensure_contact_table_capacity(contact_table_entries_ + 8);
  size_t slot = hash_keys(key_a, key_b) & contact_table_mask_;
  while (contact_table_[slot].stamp == contact_rebuild_id_) {
    if (contact_table_[slot].key_a == key_a && contact_table_[slot].key_b == key_b) {
      contact_table_[slot].hist = hist;
      contact_table_[slot].side = side;
      return;
    }
    slot = (slot + 1) & contact_table_mask_;
  }
  contact_table_[slot] = {key_a, key_b, hist, side, contact_rebuild_id_};
  ++contact_table_entries_;
}

bool DEMSolver::mark_mesh_feature_seen(int32_t particle_idx, uint64_t feature_id) {
  if (dedup_table_.empty()) {
    dedup_table_.resize(8192);
    dedup_mask_ = dedup_table_.size() - 1;
  }
  size_t slot = hash_keys(static_cast<uint64_t>(particle_idx), feature_id) & dedup_mask_;
  for (size_t probe = 0; probe < dedup_table_.size(); ++probe) {
    auto& e = dedup_table_[slot];
    if (e.stamp != dedup_stamp_) {
      e.particle_idx = particle_idx;
      e.feature_id = feature_id;
      e.stamp = dedup_stamp_;
      return false;
    }
    if (e.particle_idx == particle_idx && e.feature_id == feature_id) {
      return true;
    }
    slot = (slot + 1) & dedup_mask_;
  }
  return false;
}

void DEMSolver::update_rotating_quads(double drum_cx, double drum_cy) {
  const double c = std::cos(drum_angle_);
  const double s = std::sin(drum_angle_);
  for (auto& prim : prims_) {
    if (prim.subkind != 0 || !prim.rotating) continue;
    const double dx = prim.base_cx - drum_cx;
    const double dy = prim.base_cy - drum_cy;
    prim.cx = drum_cx + dx * c - dy * s;
    prim.cy = drum_cy + dx * s + dy * c;
    prim.ux = prim.base_ux * c - prim.base_uy * s;
    prim.uy = prim.base_ux * s + prim.base_uy * c;
    prim.vx = prim.base_vx * c - prim.base_vy * s;
    prim.vy = prim.base_vx * s + prim.base_vy * c;
    prim.nx = prim.base_nx * c - prim.base_ny * s;
    prim.ny = prim.base_nx * s + prim.base_ny * c;

    const double ex = std::abs(prim.ux) * prim.half_u + std::abs(prim.vx) * prim.half_v;
    const double ey = std::abs(prim.uy) * prim.half_u + std::abs(prim.vy) * prim.half_v;
    const double ez = std::abs(prim.uz) * prim.half_u + std::abs(prim.vz) * prim.half_v;
    prim.min_x = prim.cx - ex; prim.max_x = prim.cx + ex;
    prim.min_y = prim.cy - ey; prim.max_y = prim.cy + ey;
    prim.min_z = prim.cz - ez; prim.max_z = prim.cz + ez;
  }
}

void DEMSolver::rebuild_neighbor_pairs(
    bool rebuild_particles, bool rebuild_static_bounds, bool rebuild_moving_mesh) {
  const int prev_stamp = contact_rebuild_id_;
  ++contact_rebuild_id_;
  if (contact_rebuild_id_ >= 2000000000) contact_rebuild_id_ = 1;
  contact_table_entries_ = 0;

  // Persist active spring/rolling history keyed by monotonic particle ID
  if (rebuild_particles) {
    for (size_t k = 0; k < pair_i_.size(); ++k) {
      const auto& h = pair_hist_[k];
      if (h.dt_x != 0.0 || h.dt_y != 0.0 || h.dt_z != 0.0 ||
          h.rt_x != 0.0 || h.rt_y != 0.0 || h.rt_z != 0.0) {
        const int64_t ida = buf_.id[pair_i_[k]];
        const int64_t idb = buf_.id[pair_j_[k]];
        const uint64_t k1 = TAG_PARTICLE | static_cast<uint64_t>(std::min(ida, idb));
        const uint64_t k2 = static_cast<uint64_t>(std::max(ida, idb));
        store_contact_entry(k1, k2, h, 0);
      }
    }
  }
  if (rebuild_static_bounds) {
    for (size_t k = 0; k < wall_pair_i_.size(); ++k) {
      const auto& h = wall_pair_hist_[k];
      if (h.dt_x != 0.0 || h.dt_y != 0.0 || h.dt_z != 0.0 ||
          h.rt_x != 0.0 || h.rt_y != 0.0 || h.rt_z != 0.0 ||
          wall_pair_side_[k] != 0) {
        const uint64_t k1 = TAG_WALL | static_cast<uint64_t>(buf_.id[wall_pair_i_[k]]);
        store_contact_entry(k1, static_cast<uint64_t>(wall_pair_w_[k]), h, wall_pair_side_[k]);
      }
    }
  }
  if (rebuild_static_bounds || rebuild_moving_mesh) {
    const size_t start = rebuild_static_bounds ? 0 : static_cast<size_t>(static_mesh_pair_count_);
    for (size_t k = start; k < mesh_pair_i_.size(); ++k) {
      const auto& h = mesh_pair_hist_[k];
      if (h.dt_x != 0.0 || h.dt_y != 0.0 || h.dt_z != 0.0 ||
          h.rt_x != 0.0 || h.rt_y != 0.0 || h.rt_z != 0.0 ||
          mesh_pair_side_[k] != 0) {
        const uint64_t k1 = TAG_MESH | static_cast<uint64_t>(buf_.id[mesh_pair_i_[k]]);
        store_contact_entry(k1, static_cast<uint64_t>(mesh_pair_tri_[k]), h, mesh_pair_side_[k]);
      }
    }
  }
  (void)prev_stamp;

  const int count = buf_.count;
  const double verlet_skin = current_verlet_skin_;

#if DEM_HAS_OPENMP
  int nb_threads = 1;
  if (params_.enable_openmp && count >= 512) {
    nb_threads = detect_optimal_omp_threads(params_.num_threads);
  }
#else
  const int nb_threads = 1;
#endif

  // 1. Particle-particle Verlet pairs via 3D SpatialHash (OpenMP parallelized)
  if (rebuild_particles) {
    pair_i_.clear();
    pair_j_.clear();
    pair_hist_.clear();
    if (count > 1) {
      if (nb_threads > 1) {
#if DEM_HAS_OPENMP
        spatial_hash_.rebuild(buf_.x.data(), buf_.y.data(), buf_.z.data(), count);
        if (static_cast<int>(omp_pp_cands_.size()) < nb_threads) {
          omp_pp_cands_.resize(nb_threads);
        }
        for (int t = 0; t < nb_threads; ++t) omp_pp_cands_[t].clear();

#pragma omp parallel num_threads(nb_threads)
        {
          const int tid = omp_get_thread_num();
          auto& local = omp_pp_cands_[tid];
#pragma omp for schedule(guided, 32)
          for (int p = 0; p < count; ++p) {
            spatial_hash_.for_each_candidate_pair_for_particle(p, [&](int i, int j) {
              const double dx = buf_.x[j] - buf_.x[i];
              const double dy = buf_.y[j] - buf_.y[i];
              const double dz = buf_.z[j] - buf_.z[i];
              const double max_d = buf_.radius[i] + buf_.radius[j] + verlet_skin;
              if (dx * dx + dy * dy + dz * dz <= max_d * max_d) {
                const int64_t ida = buf_.id[i];
                const int64_t idb = buf_.id[j];
                const int slot = find_contact_slot(
                    TAG_PARTICLE | static_cast<uint64_t>(std::min(ida, idb)),
                    static_cast<uint64_t>(std::max(ida, idb)));
                local.push_back(ParticlePairCand{
                    i, j, slot >= 0 ? contact_table_[slot].hist : ContactHistoryState{}});
              }
            });
          }
        }

        size_t total_pp = 0;
        for (int t = 0; t < nb_threads; ++t) total_pp += omp_pp_cands_[t].size();
        pair_i_.reserve(total_pp);
        pair_j_.reserve(total_pp);
        pair_hist_.reserve(total_pp);
        for (int t = 0; t < nb_threads; ++t) {
          for (const auto& c : omp_pp_cands_[t]) {
            pair_i_.push_back(c.i);
            pair_j_.push_back(c.j);
            pair_hist_.push_back(c.hist);
          }
        }
#endif
      } else {
        spatial_hash_.for_each_candidate_pair(
            buf_.x.data(), buf_.y.data(), buf_.z.data(), count,
            [&](int i, int j) {
              const double dx = buf_.x[j] - buf_.x[i];
              const double dy = buf_.y[j] - buf_.y[i];
              const double dz = buf_.z[j] - buf_.z[i];
              const double max_d = buf_.radius[i] + buf_.radius[j] + verlet_skin;
              if (dx * dx + dy * dy + dz * dz <= max_d * max_d) {
                pair_i_.push_back(i);
                pair_j_.push_back(j);
                const int64_t ida = buf_.id[i];
                const int64_t idb = buf_.id[j];
                const int slot = find_contact_slot(
                    TAG_PARTICLE | static_cast<uint64_t>(std::min(ida, idb)),
                    static_cast<uint64_t>(std::max(ida, idb)));
                pair_hist_.push_back(slot >= 0 ? contact_table_[slot].hist : ContactHistoryState{});
              }
            });
      }
    }
    disp_accum_ = 0.0;
  }

  // 2. Particle-primitive boundary pairs
  if (rebuild_static_bounds) {
    wall_pair_w_.clear();
    wall_pair_i_.clear();
    wall_pair_hist_.clear();
    wall_pair_side_.clear();

    auto push_wall = [&](int p_idx, int i, int8_t cur_side) {
      wall_pair_w_.push_back(p_idx);
      wall_pair_i_.push_back(i);
      const int slot = find_contact_slot(
          TAG_WALL | static_cast<uint64_t>(buf_.id[i]), static_cast<uint64_t>(p_idx));
      if (slot >= 0) {
        wall_pair_hist_.push_back(contact_table_[slot].hist);
        const int8_t ps = contact_table_[slot].side;
        wall_pair_side_.push_back(ps != 0 ? ps : cur_side);
      } else {
        wall_pair_hist_.push_back(ContactHistoryState{});
        wall_pair_side_.push_back(cur_side);
      }
    };

    for (int p_idx = 0; p_idx < static_cast<int>(prims_.size()); ++p_idx) {
      const auto& prim = prims_[p_idx];
      if (prim.subkind == 0) {
        for (int i = 0; i < count; ++i) {
          const double r = buf_.radius[i];
          const double reach = r + std::max(verlet_skin, 0.25 * r);
          const double px = buf_.x[i], py = buf_.y[i], pz = buf_.z[i];
          if (px + reach < prim.min_x || px - reach > prim.max_x ||
              py + reach < prim.min_y || py - reach > prim.max_y ||
              pz + reach < prim.min_z || pz - reach > prim.max_z) {
            continue;
          }
          const double dx = px - prim.cx, dy = py - prim.cy, dz = pz - prim.cz;
          const double u = std::clamp(dx * prim.ux + dy * prim.uy + dz * prim.uz, -prim.half_u, prim.half_u);
          const double v = std::clamp(dx * prim.vx + dy * prim.vy + dz * prim.vz, -prim.half_v, prim.half_v);
          const double cx = prim.cx + u * prim.ux + v * prim.vx;
          const double cy = prim.cy + u * prim.uy + v * prim.vy;
          const double cz = prim.cz + u * prim.uz + v * prim.vz;
          const double rx = px - cx, ry = py - cy, rz = pz - cz;
          if (rx * rx + ry * ry + rz * rz <= reach * reach) {
            const double sdot = rx * prim.nx + ry * prim.ny + rz * prim.nz;
            push_wall(p_idx, i, sdot >= 0.0 ? int8_t{1} : int8_t{-1});
          }
        }
      } else if (prim.subkind == 1) {
        for (int i = 0; i < count; ++i) {
          const double r = buf_.radius[i];
          const double skin = std::max(verlet_skin, 0.25 * r);
          if (std::abs(buf_.z[i] - prim.cz) > prim.half_length + r + skin) continue;
          const double rho = std::hypot(buf_.x[i] - prim.cx, buf_.y[i] - prim.cy);
          if (rho >= prim.radius - r - skin) push_wall(p_idx, i, 0);
        }
      } else if (prim.subkind == 2) {
        const double z_min = prim.cz - prim.half_length;
        for (int i = 0; i < count; ++i) {
          const double r = buf_.radius[i];
          const double skin = std::max(verlet_skin, 0.25 * r);
          if (buf_.z[i] <= z_min + r + skin) push_wall(p_idx, i, 0);
        }
      } else if (prim.subkind == 3) {
        const double z_max = prim.cz + prim.half_length;
        for (int i = 0; i < count; ++i) {
          const double r = buf_.radius[i];
          const double skin = std::max(verlet_skin, 0.25 * r);
          if (buf_.z[i] >= z_max - r - skin) push_wall(p_idx, i, 0);
        }
      } else {
        const double max_rad = std::max(prim.r_bottom, prim.r_top);
        for (int i = 0; i < count; ++i) {
          const double r = buf_.radius[i];
          const double reach = r + std::max(verlet_skin, 0.25 * r);
          if (buf_.y[i] < prim.y_bottom - reach || buf_.y[i] > prim.y_top + reach) continue;
          const double rho = std::hypot(buf_.x[i] - prim.cx, buf_.z[i] - prim.cz);
          if (rho <= max_rad + reach) push_wall(p_idx, i, 0);
        }
      }
    }
    wall_disp_accum_ = 0.0;
  }

  // 3. Particle-Mesh BVH pairs (static root + moving root) in deterministic per-particle CSR layout
  if (!mesh_bvh_.empty() && (rebuild_static_bounds || rebuild_moving_mesh)) {
    const auto& verts = mesh_bvh_.tri_verts();
    const auto& norms = mesh_bvh_.tri_normals();

    auto make_mesh_cand = [&](int i, int tri, int8_t cur_side) -> MeshPairCand {
      const int slot = find_contact_slot(
          TAG_MESH | static_cast<uint64_t>(buf_.id[i]), static_cast<uint64_t>(tri));
      if (slot >= 0) {
        const int8_t ps = contact_table_[slot].side;
        return MeshPairCand{i, tri, ps != 0 ? ps : cur_side, contact_table_[slot].hist};
      }
      return MeshPairCand{i, tri, cur_side, ContactHistoryState{}};
    };

    auto push_mesh = [&](int i, int tri, int8_t cur_side) {
      const MeshPairCand c = make_mesh_cand(i, tri, cur_side);
      mesh_pair_i_.push_back(c.particle_idx);
      mesh_pair_tri_.push_back(c.tri_idx);
      mesh_pair_hist_.push_back(c.hist);
      mesh_pair_side_.push_back(c.side);
    };

    if (rebuild_static_bounds) {
      mesh_pair_i_.clear();
      mesh_pair_tri_.clear();
      mesh_pair_hist_.clear();
      mesh_pair_side_.clear();
      static_mesh_offsets_.assign(static_cast<size_t>(count) + 1, 0);

      if (mesh_bvh_.static_root() >= 0 && count > 0) {
        if (nb_threads > 1) {
#if DEM_HAS_OPENMP
          if (static_cast<int>(omp_mesh_cands_.size()) < nb_threads) {
            omp_mesh_cands_.resize(nb_threads);
          }
          for (int t = 0; t < nb_threads; ++t) omp_mesh_cands_[t].clear();
          mesh_cand_counts_.assign(count, 0);

#pragma omp parallel num_threads(nb_threads)
          {
            const int tid = omp_get_thread_num();
            auto& local = omp_mesh_cands_[tid];
#pragma omp for schedule(guided, 32)
            for (int i = 0; i < count; ++i) {
              const double r = buf_.radius[i];
              const double reach = r + std::max(verlet_skin, 0.25 * r);
              const double px = buf_.x[i], py = buf_.y[i], pz = buf_.z[i];
              int32_t cnt = 0;
              mesh_bvh_.query_aabb(
                  mesh_bvh_.static_root(),
                  px - reach, px + reach, py - reach, py + reach, pz - reach, pz + reach,
                  [&](int tri) {
                    const size_t vb = static_cast<size_t>(tri) * 9;
                    const size_t nb = static_cast<size_t>(tri) * 3;
                    const double dot =
                        (px - verts[vb]) * norms[nb] +
                        (py - verts[vb + 1]) * norms[nb + 1] +
                        (pz - verts[vb + 2]) * norms[nb + 2];
                    if (std::abs(dot) <= reach * 1.15) {
                      local.push_back(make_mesh_cand(i, tri, dot >= 0.0 ? int8_t{1} : int8_t{-1}));
                      ++cnt;
                    }
                  });
              mesh_cand_counts_[i] = cnt;
            }
          }

          int32_t running = 0;
          for (int i = 0; i < count; ++i) {
            static_mesh_offsets_[i] = running;
            running += mesh_cand_counts_[i];
            mesh_cand_counts_[i] = static_mesh_offsets_[i]; // reuse as write cursor
          }
          static_mesh_offsets_[count] = running;
          static_mesh_pair_count_ = running;

          mesh_pair_i_.resize(running);
          mesh_pair_tri_.resize(running);
          mesh_pair_hist_.resize(running);
          mesh_pair_side_.resize(running);
          for (int t = 0; t < nb_threads; ++t) {
            for (const auto& c : omp_mesh_cands_[t]) {
              const int32_t pos = mesh_cand_counts_[c.particle_idx]++;
              mesh_pair_i_[pos] = c.particle_idx;
              mesh_pair_tri_[pos] = c.tri_idx;
              mesh_pair_hist_[pos] = c.hist;
              mesh_pair_side_[pos] = c.side;
            }
          }
#endif
        } else {
          for (int i = 0; i < count; ++i) {
            static_mesh_offsets_[i] = static_cast<int32_t>(mesh_pair_i_.size());
            const double r = buf_.radius[i];
            const double reach = r + std::max(verlet_skin, 0.25 * r);
            const double px = buf_.x[i], py = buf_.y[i], pz = buf_.z[i];
            mesh_bvh_.query_aabb(
                mesh_bvh_.static_root(),
                px - reach, px + reach, py - reach, py + reach, pz - reach, pz + reach,
                [&](int tri) {
                  const size_t vb = static_cast<size_t>(tri) * 9;
                  const size_t nb = static_cast<size_t>(tri) * 3;
                  const double dot =
                      (px - verts[vb]) * norms[nb] +
                      (py - verts[vb + 1]) * norms[nb + 1] +
                      (pz - verts[vb + 2]) * norms[nb + 2];
                  if (std::abs(dot) <= reach * 1.15) {
                    push_mesh(i, tri, dot >= 0.0 ? int8_t{1} : int8_t{-1});
                  }
                });
          }
          static_mesh_offsets_[count] = static_cast<int32_t>(mesh_pair_i_.size());
          static_mesh_pair_count_ = static_mesh_offsets_[count];
        }
      } else {
        static_mesh_pair_count_ = 0;
      }
    } else {
      mesh_pair_i_.resize(static_mesh_pair_count_);
      mesh_pair_tri_.resize(static_mesh_pair_count_);
      mesh_pair_hist_.resize(static_mesh_pair_count_);
      mesh_pair_side_.resize(static_mesh_pair_count_);
    }

    moving_mesh_offsets_.assign(static_cast<size_t>(count) + 1, static_mesh_pair_count_);
    if (mesh_bvh_.moving_root() >= 0 && count > 0) {
      if (nb_threads > 1) {
#if DEM_HAS_OPENMP
        if (static_cast<int>(omp_mesh_cands_.size()) < nb_threads) {
          omp_mesh_cands_.resize(nb_threads);
        }
        for (int t = 0; t < nb_threads; ++t) omp_mesh_cands_[t].clear();
        mesh_cand_counts_.assign(count, 0);

#pragma omp parallel num_threads(nb_threads)
        {
          const int tid = omp_get_thread_num();
          auto& local = omp_mesh_cands_[tid];
#pragma omp for schedule(guided, 32)
          for (int i = 0; i < count; ++i) {
            const double r = buf_.radius[i];
            const double reach = r + std::max(verlet_skin, 0.25 * r);
            const double dxW = buf_.x[i] - mesh_transform_.pos_x;
            const double dyW = buf_.y[i] - mesh_transform_.pos_y;
            const double dzW = buf_.z[i] - mesh_transform_.pos_z;
            double lpx = dxW, lpy = dyW, lpz = dzW;
            if (mesh_rot_axis_ == 1) {
              lpy = dyW * mesh_cos_ + dzW * mesh_sin_;
              lpz = -dyW * mesh_sin_ + dzW * mesh_cos_;
            } else if (mesh_rot_axis_ == 2) {
              lpx = dxW * mesh_cos_ - dzW * mesh_sin_;
              lpz = dxW * mesh_sin_ + dzW * mesh_cos_;
            } else if (mesh_rot_axis_ == 3) {
              lpx = dxW * mesh_cos_ + dyW * mesh_sin_;
              lpy = -dxW * mesh_sin_ + dyW * mesh_cos_;
            }
            int32_t cnt = 0;
            mesh_bvh_.query_aabb(
                mesh_bvh_.moving_root(),
                lpx - reach, lpx + reach, lpy - reach, lpy + reach, lpz - reach, lpz + reach,
                [&](int tri) {
                  const size_t vb = static_cast<size_t>(tri) * 9;
                  const size_t nb = static_cast<size_t>(tri) * 3;
                  const double dot =
                      (lpx - verts[vb]) * norms[nb] +
                      (lpy - verts[vb + 1]) * norms[nb + 1] +
                      (lpz - verts[vb + 2]) * norms[nb + 2];
                  if (std::abs(dot) <= reach * 1.15) {
                    local.push_back(make_mesh_cand(i, tri, dot >= 0.0 ? int8_t{1} : int8_t{-1}));
                    ++cnt;
                  }
                });
            mesh_cand_counts_[i] = cnt;
          }
        }

        int32_t running = static_mesh_pair_count_;
        for (int i = 0; i < count; ++i) {
          moving_mesh_offsets_[i] = running;
          running += mesh_cand_counts_[i];
          mesh_cand_counts_[i] = moving_mesh_offsets_[i]; // reuse as write cursor
        }
        moving_mesh_offsets_[count] = running;

        mesh_pair_i_.resize(running);
        mesh_pair_tri_.resize(running);
        mesh_pair_hist_.resize(running);
        mesh_pair_side_.resize(running);
        for (int t = 0; t < nb_threads; ++t) {
          for (const auto& c : omp_mesh_cands_[t]) {
            const int32_t pos = mesh_cand_counts_[c.particle_idx]++;
            mesh_pair_i_[pos] = c.particle_idx;
            mesh_pair_tri_[pos] = c.tri_idx;
            mesh_pair_hist_[pos] = c.hist;
            mesh_pair_side_[pos] = c.side;
          }
        }
#endif
      } else {
        for (int i = 0; i < count; ++i) {
          moving_mesh_offsets_[i] = static_cast<int32_t>(mesh_pair_i_.size());
          const double r = buf_.radius[i];
          const double reach = r + std::max(verlet_skin, 0.25 * r);
          const double dxW = buf_.x[i] - mesh_transform_.pos_x;
          const double dyW = buf_.y[i] - mesh_transform_.pos_y;
          const double dzW = buf_.z[i] - mesh_transform_.pos_z;
          double lpx = dxW, lpy = dyW, lpz = dzW;
          if (mesh_rot_axis_ == 1) {
            lpy = dyW * mesh_cos_ + dzW * mesh_sin_;
            lpz = -dyW * mesh_sin_ + dzW * mesh_cos_;
          } else if (mesh_rot_axis_ == 2) {
            lpx = dxW * mesh_cos_ - dzW * mesh_sin_;
            lpz = dxW * mesh_sin_ + dzW * mesh_cos_;
          } else if (mesh_rot_axis_ == 3) {
            lpx = dxW * mesh_cos_ + dyW * mesh_sin_;
            lpy = -dxW * mesh_sin_ + dyW * mesh_cos_;
          }
          mesh_bvh_.query_aabb(
              mesh_bvh_.moving_root(),
              lpx - reach, lpx + reach, lpy - reach, lpy + reach, lpz - reach, lpz + reach,
              [&](int tri) {
                const size_t vb = static_cast<size_t>(tri) * 9;
                const size_t nb = static_cast<size_t>(tri) * 3;
                const double dot =
                    (lpx - verts[vb]) * norms[nb] +
                    (lpy - verts[vb + 1]) * norms[nb + 1] +
                    (lpz - verts[vb + 2]) * norms[nb + 2];
                if (std::abs(dot) <= reach * 1.15) {
                  push_mesh(i, tri, dot >= 0.0 ? int8_t{1} : int8_t{-1});
                }
              });
        }
        moving_mesh_offsets_[count] = static_cast<int32_t>(mesh_pair_i_.size());
      }
    }
    mesh_disp_accum_ = 0.0;
  }

  needs_pair_rebuild_ = false;
}

double DEMSolver::step_substep(double dt_sub, bool track_contact_force, double active_substep_t) {
  const bool is_settling = (phase_ == SolverPhase::Settling);
  double ramp = 1.0;
  if (!is_settling && params_.settling.enabled && params_.settling.ramp_up_time_s > 1e-6 &&
      active_substep_t < params_.settling.ramp_up_time_s) {
    const double u = std::clamp(active_substep_t / params_.settling.ramp_up_time_s, 0.0, 1.0);
    const double s = std::sin(0.5 * PI * u);
    ramp = s * s;
  }

  const double drum_speed = is_settling ? 0.0 : (params_.drum_speed * ramp);
  const bool has_drum = preset_.has_rotating_drum;
  const double drum_cx = preset_.drum_center.x;
  const double drum_cy = preset_.drum_center.y;

  sub_wall_fx_ = sub_wall_fy_ = sub_wall_fz_ = 0.0;
  sub_wall_tx_ = sub_wall_ty_ = sub_wall_tz_ = 0.0;
  sub_wall_torque_axis_ = sub_wall_power_ = 0.0;

  if (has_drum && drum_speed != 0.0) {
    drum_angle_ += drum_speed * dt_sub;
    if (has_rotating_quads_) {
      update_rotating_quads(drum_cx, drum_cy);
      wall_disp_accum_ += std::abs(drum_speed) * preset_.drum_radius * dt_sub;
    }
  }

  if (!mesh_bvh_.empty()) {
    const auto mode = is_settling ? MeshMotionMode::None : params_.mesh_motion_mode;
    if (mode != last_mesh_motion_mode_) {
      last_mesh_motion_mode_ = mode;
      needs_pair_rebuild_ = true;
    }
    const double spd = is_settling ? 0.0 : (params_.mesh_motion_speed * ramp);
    if (mode == MeshMotionMode::RotateX || mode == MeshMotionMode::RotateY ||
        mode == MeshMotionMode::RotateZ) {
      mesh_transform_.angle += spd * dt_sub;
      mesh_transform_.pos_x = mesh_transform_.pos_y = mesh_transform_.pos_z = 0.0;
      mesh_vx_ = mesh_vy_ = mesh_vz_ = 0.0;
      mesh_wx_ = (mode == MeshMotionMode::RotateX) ? spd : 0.0;
      mesh_wy_ = (mode == MeshMotionMode::RotateY) ? spd : 0.0;
      mesh_wz_ = (mode == MeshMotionMode::RotateZ) ? spd : 0.0;
      mesh_transform_.rot_x = (mode == MeshMotionMode::RotateX) ? mesh_transform_.angle : 0.0;
      mesh_transform_.rot_y = (mode == MeshMotionMode::RotateY) ? mesh_transform_.angle : 0.0;
      mesh_transform_.rot_z = (mode == MeshMotionMode::RotateZ) ? mesh_transform_.angle : 0.0;
      mesh_rot_axis_ = (mode == MeshMotionMode::RotateX)
                           ? 1
                           : (mode == MeshMotionMode::RotateY ? 2 : 3);
      mesh_cos_ = std::cos(mesh_transform_.angle);
      mesh_sin_ = std::sin(mesh_transform_.angle);
      const double rot_rad =
          mesh_rot_axis_ == 1
              ? mesh_bvh_.rot_radius_x()
              : (mesh_rot_axis_ == 2 ? mesh_bvh_.rot_radius_y() : mesh_bvh_.rot_radius_z());
      mesh_disp_accum_ += std::abs(spd) * (rot_rad > 1e-5 ? rot_rad : mesh_bvh_.max_radius()) * dt_sub;
    } else if (mode == MeshMotionMode::VibrateX || mode == MeshMotionMode::VibrateY) {
      mesh_transform_.rot_x = mesh_transform_.rot_y = mesh_transform_.rot_z = 0.0;
      mesh_wx_ = mesh_wy_ = mesh_wz_ = 0.0;
      mesh_rot_axis_ = 0;
      mesh_cos_ = 1.0;
      mesh_sin_ = 0.0;
      const double w_freq = 2.0 * PI * std::abs(spd);
      if (w_freq > 0.0 && params_.mesh_vibration_amp != 0.0) {
        mesh_phase_ += w_freq * dt_sub;
        const double disp = params_.mesh_vibration_amp * std::sin(mesh_phase_);
        const double vel = params_.mesh_vibration_amp * w_freq * std::cos(mesh_phase_);
        mesh_transform_.pos_x = (mode == MeshMotionMode::VibrateX) ? disp : 0.0;
        mesh_transform_.pos_y = (mode == MeshMotionMode::VibrateY) ? disp : 0.0;
        mesh_transform_.pos_z = 0.0;
        mesh_vx_ = (mode == MeshMotionMode::VibrateX) ? vel : 0.0;
        mesh_vy_ = (mode == MeshMotionMode::VibrateY) ? vel : 0.0;
        mesh_vz_ = 0.0;
        mesh_disp_accum_ += std::abs(vel) * dt_sub;
      } else {
        mesh_transform_.pos_x = mesh_transform_.pos_y = mesh_transform_.pos_z = 0.0;
        mesh_vx_ = mesh_vy_ = mesh_vz_ = 0.0;
      }
    } else if (mode == MeshMotionMode::TranslateY) {
      mesh_transform_.rot_x = mesh_transform_.rot_y = mesh_transform_.rot_z = 0.0;
      mesh_wx_ = mesh_wy_ = mesh_wz_ = 0.0;
      mesh_rot_axis_ = 0;
      mesh_cos_ = 1.0;
      mesh_sin_ = 0.0;
      mesh_vx_ = 0.0;
      mesh_vz_ = 0.0;
      const double target_dist = params_.mesh_translate_distance_m;
      const double v_req = params_.mesh_motion_speed * ramp;
      if (v_req > 0.0 && target_dist > 0.0 && mesh_transform_.pos_y < target_dist) {
        const double remaining = target_dist - mesh_transform_.pos_y;
        const double step_dy = v_req * dt_sub;
        if (step_dy >= remaining) {
          mesh_transform_.pos_y = target_dist;
          mesh_vy_ = (dt_sub > 0.0) ? (remaining / dt_sub) : 0.0;
          mesh_disp_accum_ += std::abs(remaining);
        } else {
          mesh_transform_.pos_y += step_dy;
          mesh_vy_ = v_req;
          mesh_disp_accum_ += std::abs(step_dy);
        }
      } else {
        mesh_vy_ = 0.0;
      }
    } else {
      mesh_vx_ = mesh_vy_ = mesh_vz_ = 0.0;
      mesh_wx_ = mesh_wy_ = mesh_wz_ = 0.0;
    }
  }

  const int count = buf_.count;
  if (count == 0) return 0.0;

  const double half_dt = 0.5 * dt_sub;

#if DEM_HAS_OPENMP
  int int_threads = 1;
  if (params_.enable_openmp && count >= 4096) {
    int_threads = detect_optimal_omp_threads(params_.num_threads);
  }
#else
  const int int_threads = 1;
#endif

  // Velocity Verlet Pass 1: half-step velocity/angular velocity + full-step position/quaternion
  double max_half_speed_sq = 0.0;
#pragma omp parallel for if(int_threads > 1) num_threads(int_threads) schedule(static) reduction(max : max_half_speed_sq)
  for (int i = 0; i < count; ++i) {
    if (buf_.is_fixed[i]) {
      buf_.vx[i] = buf_.vy[i] = buf_.vz[i] = 0.0;
      buf_.wx[i] = buf_.wy[i] = buf_.wz[i] = 0.0;
      continue;
    }
    const double im = buf_.inv_mass[i];
    const double ii = buf_.inv_inertia[i];
    const double hvx = buf_.vx[i] + fx_[i] * im * half_dt;
    const double hvy = buf_.vy[i] + fy_[i] * im * half_dt;
    const double hvz = buf_.vz[i] + fz_[i] * im * half_dt;
    const double hwx = buf_.wx[i] + tx_[i] * ii * half_dt;
    const double hwy = buf_.wy[i] + ty_[i] * ii * half_dt;
    const double hwz = buf_.wz[i] + tz_[i] * ii * half_dt;

    buf_.vx[i] = hvx; buf_.vy[i] = hvy; buf_.vz[i] = hvz;
    buf_.wx[i] = hwx; buf_.wy[i] = hwy; buf_.wz[i] = hwz;

    buf_.x[i] += hvx * dt_sub;
    buf_.y[i] += hvy * dt_sub;
    buf_.z[i] += hvz * dt_sub;

    const double cqx = buf_.qx[i], cqy = buf_.qy[i], cqz = buf_.qz[i], cqw = buf_.qw[i];
    const double nqx = cqx + half_dt * (cqw * hwx + hwy * cqz - hwz * cqy);
    const double nqy = cqy + half_dt * (cqw * hwy + hwz * cqx - hwx * cqz);
    const double nqz = cqz + half_dt * (cqw * hwz + hwx * cqy - hwy * cqx);
    const double nqw = cqw + half_dt * (-hwx * cqx - hwy * cqy - hwz * cqz);
    const double qlen = std::sqrt(nqx * nqx + nqy * nqy + nqz * nqz + nqw * nqw);
    if (qlen > 1e-12) {
      const double inv_q = 1.0 / qlen;
      buf_.qx[i] = nqx * inv_q;
      buf_.qy[i] = nqy * inv_q;
      buf_.qz[i] = nqz * inv_q;
      buf_.qw[i] = nqw * inv_q;
    } else {
      buf_.qx[i] = buf_.qy[i] = buf_.qz[i] = 0.0;
      buf_.qw[i] = 1.0;
    }

    max_half_speed_sq = std::max(max_half_speed_sq, hvx * hvx + hvy * hvy + hvz * hvz);
  }
  disp_accum_ += std::sqrt(max_half_speed_sq) * dt_sub;

  // Velocity Verlet Pass 2: Neighbor list maintenance + Force evaluation at (x^{n+1}, v^{n+1/2})
  const double skin_lim = current_verlet_skin_ * 0.9;
  const bool need_full = needs_pair_rebuild_ || (2.0 * disp_accum_ + wall_disp_accum_ >= skin_lim);
  const bool need_moving_mesh =
      mesh_bvh_.moving_root() >= 0 &&
      (need_full || disp_accum_ + mesh_disp_accum_ >= skin_lim);
  if (need_full || need_moving_mesh) {
    rebuild_neighbor_pairs(need_full, need_full, need_moving_mesh);
  }

  const double grav = params_.gravity;
  const bool apply_settling_drag =
      (phase_ == SolverPhase::Settling) &&
      !batch_remaining_ &&
      !(params_.settling.wait_for_spawners && has_pending_spawners());
  const double drag = apply_settling_drag
                          ? std::max(params_.air_drag, params_.settling.settling_air_drag)
                          : params_.air_drag;

  double max_overlap_ratio = 0.0;
  int64_t total_kn_caps = 0;
  int64_t total_mesh_dedups = 0;
  const int pair_count = static_cast<int>(pair_i_.size());
  const int mesh_pair_count = static_cast<int>(mesh_pair_i_.size());
  const bool has_static_mesh =
      (static_mesh_pair_count_ > 0 && static_cast<int>(static_mesh_offsets_.size()) == count + 1);
  const bool has_moving_mesh =
      (mesh_pair_count > static_mesh_pair_count_ && static_cast<int>(moving_mesh_offsets_.size()) == count + 1);
  const bool has_mesh_contacts = has_static_mesh || has_moving_mesh;

#if DEM_HAS_OPENMP
  int num_threads = 1;
  if (params_.enable_openmp && (count >= 768 || (pair_count + mesh_pair_count) >= 1536)) {
    num_threads = detect_optimal_omp_threads(params_.num_threads);
  }
#else
  const int num_threads = 1;
#endif

  // Thread-safe helper to apply a single wall or mesh triangle contact to particle i
  auto apply_wall_contact = [&](int i, double overlap,
                                double wall_nx, double wall_ny, double wall_nz,
                                double cpx, double cpy, double cpz,
                                double vwx, double vwy, double vwz,
                                double wwx, double wwy, double wwz,
                                ContactHistoryState& hist,
                                bool is_moving,
                                double& local_max_ovl,
                                int64_t& local_kn_caps,
                                double& sum_wfx, double& sum_wfy, double& sum_wfz,
                                double& sum_wtx, double& sum_wty, double& sum_wtz,
                                double rcx, double rcy, double rcz,
                                int wall_mat_id = -1) {
    const double r = buf_.radius[i];
    local_max_ovl = std::max(local_max_ovl, overlap / r);
    const int pt = buf_.type[i] < PARTICLE_TYPE_COUNT ? buf_.type[i] : 0;
    const bool use_mat =
        (wall_mat_id >= 0 &&
         wall_mat_id < static_cast<int>(params_.interaction_matrix.wall_materials.size()) &&
         wall_mat_id < static_cast<int>(wall_mat_caches_.size()));
    const auto& wi = use_mat
                         ? params_.interaction_matrix.wall_materials[wall_mat_id].particle_pairs[pt]
                         : params_.interaction_matrix.wall_pairs[pt];
    const auto& tc = params_.particle_types[pt];

    const double dvx = buf_.vx[i] - vwx;
    const double dvy = buf_.vy[i] - vwy;
    const double dvz = buf_.vz[i] - vwz;

    // Unit vector pointing FROM particle i TOWARD wall contact point = -wall_n
    const double nx = -wall_nx;
    const double ny = -wall_ny;
    const double nz = -wall_nz;

    ContactInputs ci{};
    ci.nx = nx; ci.ny = ny; ci.nz = nz;
    ci.overlap = overlap;
    ci.r_eff = r;
    ci.m_eff = buf_.mass[i];
    ci.inv_i_eff = buf_.inv_inertia[i];
    ci.dvx = dvx; ci.dvy = dvy; ci.dvz = dvz;
    ci.v_rel_x = dvx + r * (buf_.wy[i] * nz - buf_.wz[i] * ny);
    ci.v_rel_y = dvy + r * (buf_.wz[i] * nx - buf_.wx[i] * nz);
    ci.v_rel_z = dvz + r * (buf_.wx[i] * ny - buf_.wy[i] * nx);
    ci.wx_rel = buf_.wx[i] - wwx;
    ci.wy_rel = buf_.wy[i] - wwy;
    ci.wz_rel = buf_.wz[i] - wwz;
    ci.e_star = use_mat ? wall_mat_caches_[wall_mat_id].e_star[pt] : wall_e_star_[pt];
    ci.g_star = use_mat ? wall_mat_caches_[wall_mat_id].g_star[pt] : wall_g_star_[pt];
    ci.kn_linear = tc.linear_kn * 1.5;
    ci.kt_linear = tc.linear_kt * 1.5;
    ci.beta = use_mat ? wall_mat_caches_[wall_mat_id].beta[pt] : wall_beta_[pt];
    ci.mu_s = wi.sliding_friction;
    ci.mu_r = wi.rolling_friction;
    ci.alpha_r = wi.rolling_stiffness_ratio;
    ci.eta_r = wi.rolling_damping_ratio;
    ci.cohesion = wi.cohesion;
    ci.dt_sub = dt_sub;
    ci.contact_model = params_.contact_model;
    ci.rolling_model = params_.rolling_model;
    ci.enable_kn_cap = params_.enable_kn_cap;
    ci.kn_cap_factor = 0.28;

    const ContactOutputs co = evaluate_contact(ci, hist);
    if (!co.active) return;
    if (co.kn_capped) ++local_kn_caps;

    fx_[i] += co.fx; fy_[i] += co.fy; fz_[i] += co.fz;
    const double cux = ny * co.ftz - nz * co.fty;
    const double cuy = nz * co.ftx - nx * co.ftz;
    const double cuz = nx * co.fty - ny * co.ftx;
    tx_[i] += r * cux + co.mrx;
    ty_[i] += r * cuy + co.mry;
    tz_[i] += r * cuz + co.mrz;

    if (track_contact_force && co.fn > 0.0) {
      buf_.contact_force[i] += co.fn;
    }

    const double fwx = -co.fx, fwy = -co.fy, fwz = -co.fz;
    sum_wfx += fwx;
    sum_wfy += fwy;
    sum_wfz += fwz;
    if (is_moving) {
      const double rx_rel = cpx - rcx;
      const double ry_rel = cpy - rcy;
      const double rz_rel = cpz - rcz;
      sum_wtx += (ry_rel * fwz - rz_rel * fwy) - co.mrx;
      sum_wty += (rz_rel * fwx - rx_rel * fwz) - co.mry;
      sum_wtz += (rx_rel * fwy - ry_rel * fwx) - co.mrz;
    }
  };

  double sub_prim_fx = 0, sub_prim_fy = 0, sub_prim_fz = 0;
  double sub_prim_tx = 0, sub_prim_ty = 0, sub_prim_tz = 0;
  auto eval_primitive_walls = [&](double& local_max_ovl, int64_t& local_kn_caps) {
    for (size_t k = 0; k < wall_pair_i_.size(); ++k) {
      const int p_idx = wall_pair_w_[k];
      const int i = wall_pair_i_[k];
      if (buf_.is_fixed[i]) {
        wall_pair_hist_[k] = ContactHistoryState{};
        continue;
      }
      const auto& prim = prims_[p_idx];
      const double px = buf_.x[i], py = buf_.y[i], pz = buf_.z[i], r = buf_.radius[i];

      double overlap = 0.0, nx = 0.0, ny = 0.0, nz = 0.0;
      double vwx = 0.0, vwy = 0.0, cpx = 0.0, cpy = 0.0, cpz = 0.0;

      if (prim.subkind == 0) {
        const double dx = px - prim.cx, dy = py - prim.cy, dz = pz - prim.cz;
        const double u = std::clamp(dx * prim.ux + dy * prim.uy + dz * prim.uz, -prim.half_u, prim.half_u);
        const double v = std::clamp(dx * prim.vx + dy * prim.vy + dz * prim.vz, -prim.half_v, prim.half_v);
        cpx = prim.cx + u * prim.ux + v * prim.vx;
        cpy = prim.cy + u * prim.uy + v * prim.vy;
        cpz = prim.cz + u * prim.uz + v * prim.vz;
        const double rx = px - cpx, ry = py - cpy, rz = pz - cpz;
        const double dsq = rx * rx + ry * ry + rz * rz;
        const double sdot = rx * prim.nx + ry * prim.ny + rz * prim.nz;
        int8_t side = wall_pair_side_[k];
        if (side == 0) { side = sdot >= 0.0 ? 1 : -1; wall_pair_side_[k] = side; }
        const double side_dot = sdot * side;
        if (side_dot <= 0.0 && side_dot > -0.5 * r &&
            std::abs(u) < prim.half_u - 1e-6 && std::abs(v) < prim.half_v - 1e-6) {
          overlap = r - side_dot;
          nx = prim.nx * side; ny = prim.ny * side; nz = prim.nz * side;
        } else if (dsq < r * r) {
          const double dist = dsq > 1e-24 ? std::sqrt(dsq) : 0.0;
          overlap = r - dist;
          if (dist > 1e-12) {
            nx = rx / dist; ny = ry / dist; nz = rz / dist;
          } else {
            nx = prim.nx * side; ny = prim.ny * side; nz = prim.nz * side;
          }
        } else {
          wall_pair_hist_[k] = ContactHistoryState{};
          continue;
        }
        if (prim.rotating && has_drum && drum_speed != 0.0) {
          vwx = -drum_speed * (cpy - drum_cy);
          vwy = drum_speed * (cpx - drum_cx);
        }
      } else if (prim.subkind == 1) {
        if (std::abs(pz - prim.cz) > prim.half_length + r) {
          wall_pair_hist_[k] = ContactHistoryState{};
          continue;
        }
        const double dx = px - prim.cx, dy = py - prim.cy;
        const double rho = std::hypot(dx, dy);
        if (rho + r <= prim.radius || rho < 1e-12) {
          wall_pair_hist_[k] = ContactHistoryState{};
          continue;
        }
        const double inv_rho = 1.0 / rho;
        nx = -dx * inv_rho; ny = -dy * inv_rho; nz = 0.0;
        overlap = rho + r - prim.radius;
        cpx = prim.cx + dx * inv_rho * prim.radius;
        cpy = prim.cy + dy * inv_rho * prim.radius;
        cpz = pz;
        if (prim.rotating && drum_speed != 0.0) {
          vwx = -drum_speed * (cpy - drum_cy);
          vwy = drum_speed * (cpx - drum_cx);
        }
      } else if (prim.subkind == 2) {
        const double dz = pz - (prim.cz - prim.half_length);
        if (dz >= r || std::hypot(px - prim.cx, py - prim.cy) > prim.radius + r) {
          wall_pair_hist_[k] = ContactHistoryState{};
          continue;
        }
        overlap = r - dz;
        nx = 0.0; ny = 0.0; nz = 1.0;
        cpx = px; cpy = py; cpz = prim.cz - prim.half_length;
        if (prim.rotating && drum_speed != 0.0) {
          vwx = -drum_speed * (cpy - drum_cy);
          vwy = drum_speed * (cpx - drum_cx);
        }
      } else if (prim.subkind == 3) {
        const double dz = (prim.cz + prim.half_length) - pz;
        if (dz >= r || std::hypot(px - prim.cx, py - prim.cy) > prim.radius + r) {
          wall_pair_hist_[k] = ContactHistoryState{};
          continue;
        }
        overlap = r - dz;
        nx = 0.0; ny = 0.0; nz = -1.0;
        cpx = px; cpy = py; cpz = prim.cz + prim.half_length;
        if (prim.rotating && drum_speed != 0.0) {
          vwx = -drum_speed * (cpy - drum_cy);
          vwy = drum_speed * (cpx - drum_cx);
        }
      } else {
        const double dx = px - prim.cx, dz = pz - prim.cz;
        const double rho = std::hypot(dx, dz);
        const double ur = rho > 1e-12 ? dx / rho : 1.0;
        const double uz = rho > 1e-12 ? dz / rho : 0.0;
        const double s = std::clamp(
            ((rho - prim.r_bottom) * prim.seg_r + (py - prim.y_bottom) * prim.seg_y) * prim.inv_seg_len_sq,
            0.0, 1.0);
        const double cr = prim.r_bottom + s * prim.seg_r;
        const double cy = prim.y_bottom + s * prim.seg_y;
        const double dr = rho - cr, dy = py - cy;
        const double dsq = dr * dr + dy * dy;
        if (s > 0.01 && s < 0.99 && dr > 0.0) {
          overlap = dr + r;
          nx = prim.inward_nr * ur; ny = prim.inward_ny; nz = prim.inward_nr * uz;
        } else if (dsq < r * r) {
          const double dist = dsq > 1e-24 ? std::sqrt(dsq) : 0.0;
          overlap = r - dist;
          if (dist > 1e-12) {
            nx = (dr / dist) * ur; ny = dy / dist; nz = (dr / dist) * uz;
          } else {
            nx = prim.inward_nr * ur; ny = prim.inward_ny; nz = prim.inward_nr * uz;
          }
        } else {
          wall_pair_hist_[k] = ContactHistoryState{};
          continue;
        }
        cpx = prim.cx + cr * ur; cpy = cy; cpz = prim.cz + cr * uz;
      }

      const double wall_wz = (prim.rotating && has_drum) ? drum_speed : 0.0;
      apply_wall_contact(i, overlap, nx, ny, nz, cpx, cpy, cpz,
                         vwx, vwy, 0.0, 0.0, 0.0, wall_wz,
                         wall_pair_hist_[k], prim.rotating && has_drum,
                         local_max_ovl, local_kn_caps,
                         sub_prim_fx, sub_prim_fy, sub_prim_fz,
                         sub_prim_tx, sub_prim_ty, sub_prim_tz,
                         drum_cx, drum_cy, preset_.drum_center.z);
    }
  };

  // Lock-free per-particle mesh contact evaluation with stack-local shared edge/vertex deduplication
  const auto& m_verts = mesh_bvh_.tri_verts();
  const auto& m_norms = mesh_bvh_.tri_normals();
  const auto& m_tminx = mesh_bvh_.tri_min_x();
  const auto& m_tmaxx = mesh_bvh_.tri_max_x();
  const auto& m_tminy = mesh_bvh_.tri_min_y();
  const auto& m_tmaxy = mesh_bvh_.tri_max_y();
  const auto& m_tminz = mesh_bvh_.tri_min_z();
  const auto& m_tmaxz = mesh_bvh_.tri_max_z();
  const int moving_lim = mesh_bvh_.moving_tri_count();

  auto eval_particle_mesh_contacts = [&](int i,
                                         double& local_max_ovl,
                                         int64_t& local_kn_caps,
                                         int64_t& local_dedups,
                                         double& local_mfx, double& local_mfy, double& local_mfz,
                                         double& local_mtx, double& local_mty, double& local_mtz) {
    if (buf_.is_fixed[i]) return;
    uint64_t seen_feats[64];
    int seen_cnt = 0;

    const double pxW = buf_.x[i], pyW = buf_.y[i], pzW = buf_.z[i], r = buf_.radius[i];
    double mov_lpx = pxW, mov_lpy = pyW, mov_lpz = pzW;
    if (has_moving_mesh) {
      const double dxW = pxW - mesh_transform_.pos_x;
      const double dyW = pyW - mesh_transform_.pos_y;
      const double dzW = pzW - mesh_transform_.pos_z;
      if (mesh_rot_axis_ == 0) {
        mov_lpx = dxW; mov_lpy = dyW; mov_lpz = dzW;
      } else if (mesh_rot_axis_ == 1) {
        mov_lpx = dxW;
        mov_lpy = dyW * mesh_cos_ + dzW * mesh_sin_;
        mov_lpz = -dyW * mesh_sin_ + dzW * mesh_cos_;
      } else if (mesh_rot_axis_ == 2) {
        mov_lpx = dxW * mesh_cos_ - dzW * mesh_sin_;
        mov_lpy = dyW;
        mov_lpz = dxW * mesh_sin_ + dzW * mesh_cos_;
      } else {
        mov_lpx = dxW * mesh_cos_ + dyW * mesh_sin_;
        mov_lpy = -dxW * mesh_sin_ + dyW * mesh_cos_;
        mov_lpz = dzW;
      }
    }

    auto process_range = [&](int k_begin, int k_end, bool is_static) {
      const int rot_axis = is_static ? 0 : mesh_rot_axis_;
      const double lpx = is_static ? pxW : mov_lpx;
      const double lpy = is_static ? pyW : mov_lpy;
      const double lpz = is_static ? pzW : mov_lpz;

      for (int k = k_begin; k < k_end; ++k) {
        const int tri = mesh_pair_tri_[k];
        if (lpx + r < m_tminx[tri] || lpx - r > m_tmaxx[tri] ||
            lpy + r < m_tminy[tri] || lpy - r > m_tmaxy[tri] ||
            lpz + r < m_tminz[tri] || lpz - r > m_tmaxz[tri]) {
          mesh_pair_hist_[k] = ContactHistoryState{};
          continue;
        }

        const size_t nb = static_cast<size_t>(tri) * 3;
        const size_t vb = static_cast<size_t>(tri) * 9;
        const double tnxL = m_norms[nb], tnyL = m_norms[nb + 1], tnzL = m_norms[nb + 2];
        const double plane_dist =
            (lpx - m_verts[vb]) * tnxL + (lpy - m_verts[vb + 1]) * tnyL + (lpz - m_verts[vb + 2]) * tnzL;
        if (std::abs(plane_dist) >= r) {
          mesh_pair_side_[k] = plane_dist >= 0.0 ? int8_t{1} : int8_t{-1};
          mesh_pair_hist_[k] = ContactHistoryState{};
          continue;
        }

        const TriClosestPoint cpL = mesh_bvh_.closest_point_on_tri(lpx, lpy, lpz, tri);
        const double rxL = lpx - cpL.x, ryL = lpy - cpL.y, rzL = lpz - cpL.z;
        const double dsq = rxL * rxL + ryL * ryL + rzL * rzL;
        int8_t side = mesh_pair_side_[k];
        if (side == 0) { side = plane_dist >= 0.0 ? 1 : -1; mesh_pair_side_[k] = side; }
        const double side_dot = plane_dist * side;
        const double tan_sq = std::max(0.0, dsq - plane_dist * plane_dist);
        const bool crossed_face = side_dot <= 0.0 && side_dot > -0.6 * r && tan_sq <= 1e-4 * r * r;

        double nxL = 0.0, nyL = 0.0, nzL = 0.0, overlap = 0.0;
        if (crossed_face) {
          overlap = r - side_dot;
          nxL = tnxL * side; nyL = tnyL * side; nzL = tnzL * side;
        } else if (dsq < r * r) {
          const double dist = dsq > 1e-24 ? std::sqrt(dsq) : 0.0;
          overlap = r - dist;
          if (dist > 1e-12) {
            nxL = rxL / dist; nyL = ryL / dist; nzL = rzL / dist;
          } else {
            nxL = tnxL * side; nyL = tnyL * side; nzL = tnzL * side;
          }
        } else {
          mesh_pair_hist_[k] = ContactHistoryState{};
          continue;
        }

        // Prevent duplicate contact impulses on shared mesh edges/vertices within the same substep
        if (params_.enable_mesh_edge_dedup && cpL.feature != TriFeatureKind::Face) {
          bool dup = false;
          for (int s = 0; s < seen_cnt; ++s) {
            if (seen_feats[s] == cpL.feature_id) {
              dup = true;
              break;
            }
          }
          if (dup) {
            ++local_dedups;
            mesh_pair_hist_[k] = ContactHistoryState{};
            continue;
          }
          if (seen_cnt < 64) {
            seen_feats[seen_cnt++] = cpL.feature_id;
          }
        }

        double nxW = nxL, nyW = nyL, nzW = nzL;
        double rcWx = cpL.x, rcWy = cpL.y, rcWz = cpL.z;
        if (rot_axis == 1) {
          nyW = nyL * mesh_cos_ - nzL * mesh_sin_;
          nzW = nyL * mesh_sin_ + nzL * mesh_cos_;
          rcWy = cpL.y * mesh_cos_ - cpL.z * mesh_sin_;
          rcWz = cpL.y * mesh_sin_ + cpL.z * mesh_cos_;
        } else if (rot_axis == 2) {
          nxW = nxL * mesh_cos_ + nzL * mesh_sin_;
          nzW = -nxL * mesh_sin_ + nzL * mesh_cos_;
          rcWx = cpL.x * mesh_cos_ + cpL.z * mesh_sin_;
          rcWz = -cpL.x * mesh_sin_ + cpL.z * mesh_cos_;
        } else if (rot_axis == 3) {
          nxW = nxL * mesh_cos_ - nyL * mesh_sin_;
          nyW = nxL * mesh_sin_ + nyL * mesh_cos_;
          rcWx = cpL.x * mesh_cos_ - cpL.y * mesh_sin_;
          rcWy = cpL.x * mesh_sin_ + cpL.y * mesh_cos_;
        }

        const double cpxW = is_static ? cpL.x : (rcWx + mesh_transform_.pos_x);
        const double cpyW = is_static ? cpL.y : (rcWy + mesh_transform_.pos_y);
        const double cpzW = is_static ? cpL.z : (rcWz + mesh_transform_.pos_z);
        const double vwx = is_static ? 0.0 : (mesh_vx_ + (mesh_wy_ * rcWz - mesh_wz_ * rcWy));
        const double vwy = is_static ? 0.0 : (mesh_vy_ + (mesh_wz_ * rcWx - mesh_wx_ * rcWz));
        const double vwz = is_static ? 0.0 : (mesh_vz_ + (mesh_wx_ * rcWy - mesh_wy_ * rcWx));

        apply_wall_contact(i, overlap, nxW, nyW, nzW, cpxW, cpyW, cpzW,
                           vwx, vwy, vwz,
                           is_static ? 0.0 : mesh_wx_,
                           is_static ? 0.0 : mesh_wy_,
                           is_static ? 0.0 : mesh_wz_,
                           mesh_pair_hist_[k], !is_static,
                           local_max_ovl, local_kn_caps,
                           local_mfx, local_mfy, local_mfz,
                           local_mtx, local_mty, local_mtz,
                           mesh_transform_.pos_x, mesh_transform_.pos_y, mesh_transform_.pos_z,
                           mesh_bvh_.tri_material_id(tri));
      }
    };

    if (has_static_mesh) {
      const int s0 = static_mesh_offsets_[i];
      const int s1 = static_mesh_offsets_[i + 1];
      if (s0 < s1) process_range(s0, s1, true);
    }
    if (has_moving_mesh) {
      const int m0 = moving_mesh_offsets_[i];
      const int m1 = moving_mesh_offsets_[i + 1];
      if (m0 < m1) process_range(m0, m1, false);
    }
    (void)moving_lim;
  };

  double sub_mesh_fx = 0, sub_mesh_fy = 0, sub_mesh_fz = 0;
  double sub_mesh_tx = 0, sub_mesh_ty = 0, sub_mesh_tz = 0;

  if (num_threads > 1) {
#if DEM_HAS_OPENMP
    if (pair_count > 0 && (omp_threads_alloc_ < num_threads || omp_cap_alloc_ < count)) {
      omp_threads_alloc_ = std::max(omp_threads_alloc_, num_threads);
      omp_cap_alloc_ = std::max(omp_cap_alloc_, buf_.capacity);
      const size_t total_sz = static_cast<size_t>(omp_threads_alloc_) * omp_cap_alloc_;
      omp_fx_.assign(total_sz, 0.0);
      omp_fy_.assign(total_sz, 0.0);
      omp_fz_.assign(total_sz, 0.0);
      omp_tx_.assign(total_sz, 0.0);
      omp_ty_.assign(total_sz, 0.0);
      omp_tz_.assign(total_sz, 0.0);
      omp_cf_.assign(total_sz, 0.0);
    }

    // Unified OpenMP parallel region covering force reset, particle-particle contacts,
    // primitive walls, lock-free particle-mesh contacts, and Velocity Verlet Pass 3.
#pragma omp parallel num_threads(num_threads) \
    reduction(max : max_overlap_ratio) \
    reduction(+ : total_kn_caps, total_mesh_dedups, \
                  sub_mesh_fx, sub_mesh_fy, sub_mesh_fz, \
                  sub_mesh_tx, sub_mesh_ty, sub_mesh_tz)
    {
      // (A) Reset forces & apply gravity + air drag at half-step velocity
#pragma omp for schedule(static)
      for (int i = 0; i < count; ++i) {
        if (buf_.is_fixed[i]) {
          fx_[i] = fy_[i] = fz_[i] = 0.0;
          tx_[i] = ty_[i] = tz_[i] = 0.0;
          if (track_contact_force) buf_.contact_force[i] = 0.0;
          continue;
        }
        const double m = buf_.mass[i];
        fx_[i] = -drag * m * buf_.vx[i];
        fy_[i] = -m * grav - drag * m * buf_.vy[i];
        fz_[i] = -drag * m * buf_.vz[i];
        const double inert = 1.0 / buf_.inv_inertia[i];
        tx_[i] = -drag * inert * buf_.wx[i];
        ty_[i] = -drag * inert * buf_.wy[i];
        tz_[i] = -drag * inert * buf_.wz[i];
        if (track_contact_force) buf_.contact_force[i] = 0.0;
      }

      // (B) Particle-particle contact pass (guided scheduling for Apple Silicon P/E cores)
      if (pair_count > 0) {
        const int tid = omp_get_thread_num();
        const size_t off = static_cast<size_t>(tid) * omp_cap_alloc_;
        std::fill_n(omp_fx_.data() + off, count, 0.0);
        std::fill_n(omp_fy_.data() + off, count, 0.0);
        std::fill_n(omp_fz_.data() + off, count, 0.0);
        std::fill_n(omp_tx_.data() + off, count, 0.0);
        std::fill_n(omp_ty_.data() + off, count, 0.0);
        std::fill_n(omp_tz_.data() + off, count, 0.0);
        if (track_contact_force) {
          std::fill_n(omp_cf_.data() + off, count, 0.0);
        }

#pragma omp for schedule(guided, 64)
        for (int k = 0; k < pair_count; ++k) {
          const int i = pair_i_[k];
          const int j = pair_j_[k];
          const bool fix_i = buf_.is_fixed[i] != 0;
          const bool fix_j = buf_.is_fixed[j] != 0;
          if (fix_i && fix_j) {
            pair_hist_[k] = ContactHistoryState{};
            continue;
          }
          const double dx = buf_.x[j] - buf_.x[i];
          const double dy = buf_.y[j] - buf_.y[i];
          const double dz = buf_.z[j] - buf_.z[i];
          const double ri = buf_.radius[i];
          const double rj = buf_.radius[j];
          const double rad_sum = ri + rj;
          const double dist_sq = dx * dx + dy * dy + dz * dz;
          if (dist_sq >= rad_sum * rad_sum) {
            pair_hist_[k] = ContactHistoryState{};
            continue;
          }
          const double dist = dist_sq > 1e-24 ? std::sqrt(dist_sq) : 0.0;
          const double inv_dist = dist > 0.0 ? 1.0 / dist : 0.0;
          const double nx = dist > 0.0 ? dx * inv_dist : 0.0;
          const double ny = dist > 0.0 ? dy * inv_dist : 1.0;
          const double nz = dist > 0.0 ? dz * inv_dist : 0.0;
          const double overlap = rad_sum - dist;
          max_overlap_ratio = std::max(max_overlap_ratio, overlap / rad_sum);

          const int ti = buf_.type[i] < PARTICLE_TYPE_COUNT ? buf_.type[i] : 0;
          const int tj = buf_.type[j] < PARTICLE_TYPE_COUNT ? buf_.type[j] : 0;
          const int p_idx = ti * 3 + tj;
          const int sym_idx = PAIR_MATRIX_INDEX[ti][tj];
          const auto& pi = params_.interaction_matrix.particle_pairs[sym_idx];

          const double di = dist * (ri / rad_sum);
          const double dj = dist - di;
          const double dvx = buf_.vx[i] - buf_.vx[j];
          const double dvy = buf_.vy[i] - buf_.vy[j];
          const double dvz = buf_.vz[i] - buf_.vz[j];
          const double swx = di * buf_.wx[i] + dj * buf_.wx[j];
          const double swy = di * buf_.wy[i] + dj * buf_.wy[j];
          const double swz = di * buf_.wz[i] + dj * buf_.wz[j];

          ContactInputs ci{};
          ci.nx = nx; ci.ny = ny; ci.nz = nz;
          ci.overlap = overlap;
          ci.r_eff = (ri * rj) / rad_sum;
          ci.m_eff = fix_i ? buf_.mass[j]
                           : (fix_j ? buf_.mass[i]
                                    : (buf_.mass[i] * buf_.mass[j]) / (buf_.mass[i] + buf_.mass[j]));
          ci.inv_i_eff = buf_.inv_inertia[i] + buf_.inv_inertia[j];
          ci.dvx = dvx; ci.dvy = dvy; ci.dvz = dvz;
          ci.v_rel_x = dvx + (swy * nz - swz * ny);
          ci.v_rel_y = dvy + (swz * nx - swx * nz);
          ci.v_rel_z = dvz + (swx * ny - swy * nx);
          ci.wx_rel = buf_.wx[i] - buf_.wx[j];
          ci.wy_rel = buf_.wy[i] - buf_.wy[j];
          ci.wz_rel = buf_.wz[i] - buf_.wz[j];
          ci.e_star = pair_e_star_[p_idx];
          ci.g_star = pair_g_star_[p_idx];
          ci.kn_linear = 0.5 * (params_.particle_types[ti].linear_kn + params_.particle_types[tj].linear_kn);
          ci.kt_linear = 0.5 * (params_.particle_types[ti].linear_kt + params_.particle_types[tj].linear_kt);
          ci.beta = pair_beta_[p_idx];
          ci.mu_s = pi.sliding_friction;
          ci.mu_r = pi.rolling_friction;
          ci.alpha_r = pi.rolling_stiffness_ratio;
          ci.eta_r = pi.rolling_damping_ratio;
          ci.cohesion = pi.cohesion;
          ci.dt_sub = dt_sub;
          ci.contact_model = params_.contact_model;
          ci.rolling_model = params_.rolling_model;
          ci.enable_kn_cap = params_.enable_kn_cap;
          ci.kn_cap_factor = 0.25;

          const ContactOutputs co = evaluate_contact(ci, pair_hist_[k]);
          if (!co.active) continue;
          if (co.kn_capped) ++total_kn_caps;

          omp_fx_[off + i] += co.fx;
          omp_fy_[off + i] += co.fy;
          omp_fz_[off + i] += co.fz;
          omp_fx_[off + j] -= co.fx;
          omp_fy_[off + j] -= co.fy;
          omp_fz_[off + j] -= co.fz;

          const double cux = ny * co.ftz - nz * co.fty;
          const double cuy = nz * co.ftx - nx * co.ftz;
          const double cuz = nx * co.fty - ny * co.ftx;
          omp_tx_[off + i] += di * cux + co.mrx;
          omp_ty_[off + i] += di * cuy + co.mry;
          omp_tz_[off + i] += di * cuz + co.mrz;
          omp_tx_[off + j] += dj * cux - co.mrx;
          omp_ty_[off + j] += dj * cuy - co.mry;
          omp_tz_[off + j] += dj * cuz - co.mrz;

          if (track_contact_force && co.fn > 0.0) {
            omp_cf_[off + i] += co.fn;
            omp_cf_[off + j] += co.fn;
          }
        }

#pragma omp for schedule(static)
        for (int i = 0; i < count; ++i) {
          double sfx = 0.0, sfy = 0.0, sfz = 0.0;
          double stx = 0.0, sty = 0.0, stz = 0.0;
          double scf = 0.0;
          for (int t = 0; t < num_threads; ++t) {
            const size_t t_idx = static_cast<size_t>(t) * omp_cap_alloc_ + i;
            sfx += omp_fx_[t_idx];
            sfy += omp_fy_[t_idx];
            sfz += omp_fz_[t_idx];
            stx += omp_tx_[t_idx];
            sty += omp_ty_[t_idx];
            stz += omp_tz_[t_idx];
            if (track_contact_force) scf += omp_cf_[t_idx];
          }
          fx_[i] += sfx;
          fy_[i] += sfy;
          fz_[i] += sfz;
          tx_[i] += stx;
          ty_[i] += sty;
          tz_[i] += stz;
          if (track_contact_force) buf_.contact_force[i] += scf;
        }
      }

      // (C) Particle-primitive boundary pass
      if (!wall_pair_i_.empty()) {
#pragma omp single
        {
          eval_primitive_walls(max_overlap_ratio, total_kn_caps);
        }
      }

      // (D) Lock-free parallel Particle-Mesh BVH triangle pass (guided scheduling)
      if (has_mesh_contacts) {
#pragma omp for schedule(guided, 32)
        for (int i = 0; i < count; ++i) {
          eval_particle_mesh_contacts(
              i, max_overlap_ratio, total_kn_caps, total_mesh_dedups,
              sub_mesh_fx, sub_mesh_fy, sub_mesh_fz,
              sub_mesh_tx, sub_mesh_ty, sub_mesh_tz);
        }
      }

      // (E) Velocity Verlet Pass 3: second half-step velocity/angular velocity update
#pragma omp for schedule(static)
      for (int i = 0; i < count; ++i) {
        if (buf_.is_fixed[i]) continue;
        const double im = buf_.inv_mass[i];
        const double ii = buf_.inv_inertia[i];
        buf_.vx[i] += fx_[i] * im * half_dt;
        buf_.vy[i] += fy_[i] * im * half_dt;
        buf_.vz[i] += fz_[i] * im * half_dt;
        buf_.wx[i] += tx_[i] * ii * half_dt;
        buf_.wy[i] += ty_[i] * ii * half_dt;
        buf_.wz[i] += tz_[i] * ii * half_dt;
      }
    }
#endif
  } else {
    // Single-threaded fast path
    for (int i = 0; i < count; ++i) {
      if (buf_.is_fixed[i]) {
        fx_[i] = fy_[i] = fz_[i] = 0.0;
        tx_[i] = ty_[i] = tz_[i] = 0.0;
        if (track_contact_force) buf_.contact_force[i] = 0.0;
        continue;
      }
      const double m = buf_.mass[i];
      fx_[i] = -drag * m * buf_.vx[i];
      fy_[i] = -m * grav - drag * m * buf_.vy[i];
      fz_[i] = -drag * m * buf_.vz[i];
      const double inert = 1.0 / buf_.inv_inertia[i];
      tx_[i] = -drag * inert * buf_.wx[i];
      ty_[i] = -drag * inert * buf_.wy[i];
      tz_[i] = -drag * inert * buf_.wz[i];
      if (track_contact_force) buf_.contact_force[i] = 0.0;
    }

    for (int k = 0; k < pair_count; ++k) {
      const int i = pair_i_[k];
      const int j = pair_j_[k];
      const bool fix_i = buf_.is_fixed[i] != 0;
      const bool fix_j = buf_.is_fixed[j] != 0;
      if (fix_i && fix_j) {
        pair_hist_[k] = ContactHistoryState{};
        continue;
      }
      const double dx = buf_.x[j] - buf_.x[i];
      const double dy = buf_.y[j] - buf_.y[i];
      const double dz = buf_.z[j] - buf_.z[i];
      const double ri = buf_.radius[i];
      const double rj = buf_.radius[j];
      const double rad_sum = ri + rj;
      const double dist_sq = dx * dx + dy * dy + dz * dz;
      if (dist_sq >= rad_sum * rad_sum) {
        pair_hist_[k] = ContactHistoryState{};
        continue;
      }
      const double dist = dist_sq > 1e-24 ? std::sqrt(dist_sq) : 0.0;
      const double inv_dist = dist > 0.0 ? 1.0 / dist : 0.0;
      const double nx = dist > 0.0 ? dx * inv_dist : 0.0;
      const double ny = dist > 0.0 ? dy * inv_dist : 1.0;
      const double nz = dist > 0.0 ? dz * inv_dist : 0.0;
      const double overlap = rad_sum - dist;
      max_overlap_ratio = std::max(max_overlap_ratio, overlap / rad_sum);

      const int ti = buf_.type[i] < PARTICLE_TYPE_COUNT ? buf_.type[i] : 0;
      const int tj = buf_.type[j] < PARTICLE_TYPE_COUNT ? buf_.type[j] : 0;
      const int p_idx = ti * 3 + tj;
      const int sym_idx = PAIR_MATRIX_INDEX[ti][tj];
      const auto& pi = params_.interaction_matrix.particle_pairs[sym_idx];

      const double di = dist * (ri / rad_sum);
      const double dj = dist - di;
      const double dvx = buf_.vx[i] - buf_.vx[j];
      const double dvy = buf_.vy[i] - buf_.vy[j];
      const double dvz = buf_.vz[i] - buf_.vz[j];
      const double swx = di * buf_.wx[i] + dj * buf_.wx[j];
      const double swy = di * buf_.wy[i] + dj * buf_.wy[j];
      const double swz = di * buf_.wz[i] + dj * buf_.wz[j];

      ContactInputs ci{};
      ci.nx = nx; ci.ny = ny; ci.nz = nz;
      ci.overlap = overlap;
      ci.r_eff = (ri * rj) / rad_sum;
      ci.m_eff = fix_i ? buf_.mass[j]
                       : (fix_j ? buf_.mass[i]
                                : (buf_.mass[i] * buf_.mass[j]) / (buf_.mass[i] + buf_.mass[j]));
      ci.inv_i_eff = buf_.inv_inertia[i] + buf_.inv_inertia[j];
      ci.dvx = dvx; ci.dvy = dvy; ci.dvz = dvz;
      ci.v_rel_x = dvx + (swy * nz - swz * ny);
      ci.v_rel_y = dvy + (swz * nx - swx * nz);
      ci.v_rel_z = dvz + (swx * ny - swy * nx);
      ci.wx_rel = buf_.wx[i] - buf_.wx[j];
      ci.wy_rel = buf_.wy[i] - buf_.wy[j];
      ci.wz_rel = buf_.wz[i] - buf_.wz[j];
      ci.e_star = pair_e_star_[p_idx];
      ci.g_star = pair_g_star_[p_idx];
      ci.kn_linear = 0.5 * (params_.particle_types[ti].linear_kn + params_.particle_types[tj].linear_kn);
      ci.kt_linear = 0.5 * (params_.particle_types[ti].linear_kt + params_.particle_types[tj].linear_kt);
      ci.beta = pair_beta_[p_idx];
      ci.mu_s = pi.sliding_friction;
      ci.mu_r = pi.rolling_friction;
      ci.alpha_r = pi.rolling_stiffness_ratio;
      ci.eta_r = pi.rolling_damping_ratio;
      ci.cohesion = pi.cohesion;
      ci.dt_sub = dt_sub;
      ci.contact_model = params_.contact_model;
      ci.rolling_model = params_.rolling_model;
      ci.enable_kn_cap = params_.enable_kn_cap;
      ci.kn_cap_factor = 0.25;

      const ContactOutputs co = evaluate_contact(ci, pair_hist_[k]);
      if (!co.active) continue;
      if (co.kn_capped) ++total_kn_caps;

      fx_[i] += co.fx; fy_[i] += co.fy; fz_[i] += co.fz;
      fx_[j] -= co.fx; fy_[j] -= co.fy; fz_[j] -= co.fz;

      const double cux = ny * co.ftz - nz * co.fty;
      const double cuy = nz * co.ftx - nx * co.ftz;
      const double cuz = nx * co.fty - ny * co.ftx;
      tx_[i] += di * cux + co.mrx;
      ty_[i] += di * cuy + co.mry;
      tz_[i] += di * cuz + co.mrz;
      tx_[j] += dj * cux - co.mrx;
      ty_[j] += dj * cuy - co.mry;
      tz_[j] += dj * cuz - co.mrz;

      if (track_contact_force && co.fn > 0.0) {
        buf_.contact_force[i] += co.fn;
        buf_.contact_force[j] += co.fn;
      }
    }

    if (!wall_pair_i_.empty()) {
      eval_primitive_walls(max_overlap_ratio, total_kn_caps);
    }

    if (has_mesh_contacts) {
      for (int i = 0; i < count; ++i) {
        eval_particle_mesh_contacts(
            i, max_overlap_ratio, total_kn_caps, total_mesh_dedups,
            sub_mesh_fx, sub_mesh_fy, sub_mesh_fz,
            sub_mesh_tx, sub_mesh_ty, sub_mesh_tz);
      }
    }

    for (int i = 0; i < count; ++i) {
      if (buf_.is_fixed[i]) continue;
      const double im = buf_.inv_mass[i];
      const double ii = buf_.inv_inertia[i];
      buf_.vx[i] += fx_[i] * im * half_dt;
      buf_.vy[i] += fy_[i] * im * half_dt;
      buf_.vz[i] += fz_[i] * im * half_dt;
      buf_.wx[i] += tx_[i] * ii * half_dt;
      buf_.wy[i] += ty_[i] * ii * half_dt;
      buf_.wz[i] += tz_[i] * ii * half_dt;
    }
  }

  diag_.kn_cap_activations += total_kn_caps;
  diag_.mesh_edge_dedup_count += total_mesh_dedups;

  sub_wall_fx_ = sub_prim_fx + sub_mesh_fx;
  sub_wall_fy_ = sub_prim_fy + sub_mesh_fy;
  sub_wall_fz_ = sub_prim_fz + sub_mesh_fz;
  sub_wall_tx_ = sub_prim_tx + sub_mesh_tx;
  sub_wall_ty_ = sub_prim_ty + sub_mesh_ty;
  sub_wall_tz_ = sub_prim_tz + sub_mesh_tz;

  if (!mesh_bvh_.empty() && phase_ == SolverPhase::Active && params_.mesh_motion_mode != MeshMotionMode::None) {
    if (params_.mesh_motion_mode == MeshMotionMode::RotateX) {
      sub_wall_torque_axis_ = sub_wall_tx_;
      sub_wall_power_ = -sub_wall_tx_ * mesh_wx_;
    } else if (params_.mesh_motion_mode == MeshMotionMode::RotateY) {
      sub_wall_torque_axis_ = sub_wall_ty_;
      sub_wall_power_ = -sub_wall_ty_ * mesh_wy_;
    } else if (params_.mesh_motion_mode == MeshMotionMode::RotateZ) {
      sub_wall_torque_axis_ = sub_wall_tz_;
      sub_wall_power_ = -sub_wall_tz_ * mesh_wz_;
    } else {
      sub_wall_torque_axis_ = 0.0;
      sub_wall_power_ = -(sub_mesh_fx * mesh_vx_ + sub_mesh_fy * mesh_vy_ + sub_mesh_fz * mesh_vz_);
    }
  } else if (has_drum && phase_ == SolverPhase::Active) {
    sub_wall_torque_axis_ = sub_prim_tz;
    sub_wall_power_ = -sub_prim_tz * drum_speed;
  }

  cumulative_wall_work_ += sub_wall_power_ * dt_sub;
  return max_overlap_ratio;
}

SimStats DEMSolver::step(double frame_dt, const SimParams& params) {
  if (frame_dt <= 0.0) return get_stats();
  sync_params(params);

  const double rayleigh_dt = compute_min_rayleigh_dt();
  diag_.rayleigh_dt_min = rayleigh_dt;

  const double safe_rayleigh_dt =
      std::clamp(params_.rayleigh_fraction, 0.01, 0.25) * rayleigh_dt;
  const double target_dt_sub = std::max(
      1e-7,
      (params_.fixed_dt_sub > 0.0)
          ? std::min(params_.fixed_dt_sub, safe_rayleigh_dt)
          : safe_rayleigh_dt);

  const int max_sub = std::max(1, params_.max_substeps);
  const int needed = std::max(1, static_cast<int>(std::ceil(frame_dt / target_dt_sub)));
  const int substeps = std::clamp(needed, 1, max_sub);
  const double dt_sub = (needed <= max_sub) ? (frame_dt / substeps) : target_dt_sub;
  const bool hit_cap = (needed > max_sub);
  diag_.max_substeps_hit = hit_cap;
  if (hit_cap) {
    ++diag_.max_substeps_hit_count;
  }

  return step_substeps(substeps, dt_sub, params_);
}

SimStats DEMSolver::step_substeps(int num_substeps, double dt_sub, const SimParams& params) {
  sync_params(params);
  update_spatial_cell_size();

  const int substeps = std::max(1, num_substeps);
  const double dt = substeps * dt_sub;
  diag_.rayleigh_dt_min = compute_min_rayleigh_dt();
  diag_.dt_sub_used = dt_sub;
  diag_.last_substeps = substeps;

  for (int i = 0; i < buf_.count; ++i) {
    prev_x_[i] = buf_.x[i];
    prev_y_[i] = buf_.y[i];
    prev_z_[i] = buf_.z[i];
  }

  double frame_max_ovl = 0.0;
  double sum_fx = 0, sum_fy = 0, sum_fz = 0;
  double sum_tx = 0, sum_ty = 0, sum_tz = 0;
  double sum_taxis = 0, sum_power = 0;

  for (int s = 0; s < substeps; ++s) {
    const double ovl = step_substep(dt_sub, s == substeps - 1, sim_time_ + s * dt_sub);
    frame_max_ovl = std::max(frame_max_ovl, ovl);
    sum_fx += sub_wall_fx_;
    sum_fy += sub_wall_fy_;
    sum_fz += sub_wall_fz_;
    sum_tx += sub_wall_tx_;
    sum_ty += sub_wall_ty_;
    sum_tz += sub_wall_tz_;
    sum_taxis += sub_wall_torque_axis_;
    sum_power += sub_wall_power_;
  }

  const double inv_sub = 1.0 / substeps;
  wall_force_ = {sum_fx * inv_sub, sum_fy * inv_sub, sum_fz * inv_sub};
  wall_force_mag_ = std::sqrt(
      wall_force_.x * wall_force_.x + wall_force_.y * wall_force_.y + wall_force_.z * wall_force_.z);
  wall_torque_ = {sum_tx * inv_sub, sum_ty * inv_sub, sum_tz * inv_sub};
  wall_torque_axis_ = sum_taxis * inv_sub;
  wall_power_w_ = sum_power * inv_sub;

  if (phase_ == SolverPhase::Settling) {
    settling_elapsed_s_ += dt;
    handle_staged_batch_fill(dt);
    if (params_.settling.wait_for_spawners) {
      handle_spawning(dt);
    }
    remove_out_of_bounds();
    update_spatial_cell_size();

    // Update zone residency snapshots for HUD feedback while settling
    tracker_.update_after_step(
        buf_, preset_.measurement_gate, prev_x_, prev_y_, prev_z_,
        dt, settling_elapsed_s_, 0.0, 0.0, 0.0, 0.0, 0.0);

    if (params_.settling.wait_for_spawners) {
      const bool spawners_remaining = has_pending_spawners();
      if (spawners_remaining || batch_remaining_) {
        batch_fill_done_time_ = settling_elapsed_s_;
      } else {
        if (batch_fill_done_time_ < 0.0) {
          batch_fill_done_time_ = settling_elapsed_s_;
        }
        const double post_fill_s = settling_elapsed_s_ - batch_fill_done_time_;
        if (params_.settling.max_settling_time_s <= 1e-9) {
          begin_active_transport_phase();
        } else {
          bool converged = false;
          if (post_fill_s >= params_.settling.min_settling_time_s) {
            const int n = buf_.count;
            if (n == 0) {
              converged = true;
            } else {
              double sum_v2 = 0.0, sum_ke = 0.0, sum_mass = 0.0;
              int n_free = 0;
              for (int i = 0; i < n; ++i) {
                if (buf_.is_fixed[i]) continue;
                ++n_free;
                const double v2 = buf_.vx[i] * buf_.vx[i] + buf_.vy[i] * buf_.vy[i] + buf_.vz[i] * buf_.vz[i];
                const double w2 = buf_.wx[i] * buf_.wx[i] + buf_.wy[i] * buf_.wy[i] + buf_.wz[i] * buf_.wz[i];
                sum_v2 += v2;
                sum_ke += 0.5 * buf_.mass[i] * v2 + 0.5 * (1.0 / buf_.inv_inertia[i]) * w2;
            sum_mass += buf_.mass[i];
                sum_mass += buf_.mass[i];
              }
              const double v_rms = (n_free > 0) ? std::sqrt(sum_v2 / n_free) : 0.0;
              const double mean_ke = (n_free > 0) ? (sum_ke / n_free) : 0.0;
              const double mean_mass = (n_free > 0) ? (sum_mass / n_free) : 0.0;
              const double v_thr = params_.settling.velocity_threshold_m_s;
              const double ke_tol = (params_.settling.ke_per_particle_tol_j > 0.0)
                                        ? params_.settling.ke_per_particle_tol_j
                                        : (0.5 * mean_mass * v_thr * v_thr);
              if (v_rms <= v_thr && mean_ke <= ke_tol) {
                converged = true;
              }
            }
          }
          if (converged || post_fill_s >= params_.settling.max_settling_time_s) {
            begin_active_transport_phase();
          }
        }
      }
      if (phase_ == SolverPhase::Settling && settling_elapsed_s_ >= 600.0) {
        begin_active_transport_phase();
      }
    } else {
      bool converged = false;
      if (!batch_remaining_ &&
          (settling_elapsed_s_ - batch_fill_done_time_) >= params_.settling.min_settling_time_s) {
        const int n = buf_.count;
        if (n == 0) {
          converged = true;
        } else {
          double sum_v2 = 0.0, sum_ke = 0.0, sum_mass = 0.0;
          int n_free = 0;
          for (int i = 0; i < n; ++i) {
            if (buf_.is_fixed[i]) continue;
            ++n_free;
            const double v2 = buf_.vx[i] * buf_.vx[i] + buf_.vy[i] * buf_.vy[i] + buf_.vz[i] * buf_.vz[i];
            const double w2 = buf_.wx[i] * buf_.wx[i] + buf_.wy[i] * buf_.wy[i] + buf_.wz[i] * buf_.wz[i];
            sum_v2 += v2;
            sum_ke += 0.5 * buf_.mass[i] * v2 + 0.5 * (1.0 / buf_.inv_inertia[i]) * w2;
          }
          const double v_rms = (n_free > 0) ? std::sqrt(sum_v2 / n_free) : 0.0;
          const double mean_ke = (n_free > 0) ? (sum_ke / n_free) : 0.0;
          const double mean_mass = (n_free > 0) ? (sum_mass / n_free) : 0.0;
          const double v_thr = params_.settling.velocity_threshold_m_s;
          const double ke_tol = (params_.settling.ke_per_particle_tol_j > 0.0)
                                    ? params_.settling.ke_per_particle_tol_j
                                    : (0.5 * mean_mass * v_thr * v_thr);
          if (v_rms <= v_thr && mean_ke <= ke_tol) {
            converged = true;
          }
        }
      }
      if (converged || settling_elapsed_s_ >= params_.settling.max_settling_time_s) {
        begin_active_transport_phase();
      }
    }
  } else {
    sim_time_ += dt;

    const double init_rad = params_.initial_rotation_angle_deg * (PI / 180.0);
    const double raw_rot_angle =
        (!mesh_bvh_.empty() && params_.mesh_motion_mode != MeshMotionMode::None)
            ? mesh_transform_.angle
            : drum_angle_;
    const double rot_angle = raw_rot_angle - init_rad;
    const double omega =
        (!mesh_bvh_.empty() && params_.mesh_motion_mode != MeshMotionMode::None &&
         params_.mesh_motion_mode != MeshMotionMode::TranslateY)
            ? params_.mesh_motion_speed
            : (preset_.has_rotating_drum ? params_.drum_speed : 0.0);
    const double fr = compute_froude_number();

    tracker_.update_after_step(
        buf_, preset_.measurement_gate, prev_x_, prev_y_, prev_z_,
        dt, sim_time_, rot_angle, omega, fr, wall_torque_axis_, wall_power_w_);

    remove_out_of_bounds();
    handle_spawning(dt);
    update_spatial_cell_size();
  }

  diag_.max_overlap_ratio = frame_max_ovl;
  if (frame_max_ovl > 0.30 || diag_.kn_cap_activations > 0) {
    diag_.stability = StabilityStatus::Unstable;
  } else if (frame_max_ovl > 0.15) {
    diag_.stability = StabilityStatus::Warning;
  } else {
    diag_.stability = StabilityStatus::Stable;
  }

  return get_stats();
}

double DEMSolver::compute_froude_number() const noexcept {
  const double g = std::max(1e-6, params_.gravity);
  if (!mesh_bvh_.empty()) {
    const auto mode = params_.mesh_motion_mode;
    if (mode != MeshMotionMode::RotateX && mode != MeshMotionMode::RotateY &&
        mode != MeshMotionMode::RotateZ) {
      return 0.0;
    }
    const double r =
        mode == MeshMotionMode::RotateX
            ? mesh_bvh_.rot_radius_x()
            : (mode == MeshMotionMode::RotateY ? mesh_bvh_.rot_radius_y() : mesh_bvh_.rot_radius_z());
    return (params_.mesh_motion_speed * params_.mesh_motion_speed * r) / g;
  }
  if (preset_.has_rotating_drum && preset_.drum_radius > 0.0) {
    return (params_.drum_speed * params_.drum_speed * preset_.drum_radius) / g;
  }
  return 0.0;
}

EnergyMomentumStats DEMSolver::compute_energy_momentum() const {
  EnergyMomentumStats em;
  Eigen::Vector3d p_sum = Eigen::Vector3d::Zero();
  Eigen::Vector3d l_sum = Eigen::Vector3d::Zero();
  double ke_trans = 0.0, ke_rot = 0.0, pe = 0.0;
  const double grav = params_.gravity;

  for (int i = 0; i < buf_.count; ++i) {
    if (buf_.is_fixed[i]) continue;
    const double m = buf_.mass[i];
    const double inert = 1.0 / buf_.inv_inertia[i];
    const Eigen::Vector3d r(buf_.x[i], buf_.y[i], buf_.z[i]);
    const Eigen::Vector3d v(buf_.vx[i], buf_.vy[i], buf_.vz[i]);
    const Eigen::Vector3d w(buf_.wx[i], buf_.wy[i], buf_.wz[i]);

    ke_trans += 0.5 * m * v.squaredNorm();
    ke_rot += 0.5 * inert * w.squaredNorm();
    pe += m * grav * r.y();
    p_sum += m * v;
    l_sum += r.cross(m * v) + inert * w;
  }

  em.translational_ke = ke_trans;
  em.rotational_ke = ke_rot;
  em.potential_energy = pe;
  em.total_mechanical_energy = ke_trans + ke_rot + pe;
  em.linear_momentum = {p_sum.x(), p_sum.y(), p_sum.z()};
  em.angular_momentum = {l_sum.x(), l_sum.y(), l_sum.z()};
  em.cumulative_wall_work = cumulative_wall_work_;
  return em;
}

SimStats DEMSolver::get_stats() const {
  SimStats st;
  st.particle_count = buf_.count;
  st.sim_time = (phase_ == SolverPhase::Settling) ? settling_elapsed_s_ : sim_time_;
  st.phase = phase_;
  st.settling_duration_s = (phase_ == SolverPhase::Settling) ? settling_elapsed_s_ : settling_duration_s_;
  const double init_rad = params_.initial_rotation_angle_deg * (PI / 180.0);
  const double raw_rot_angle =
      (!mesh_bvh_.empty() && params_.mesh_motion_mode != MeshMotionMode::None)
          ? mesh_transform_.angle
          : drum_angle_;
  st.total_rotation_angle_rad = raw_rot_angle - init_rad;
  const double omega =
      (phase_ == SolverPhase::Settling)
          ? 0.0
          : ((!mesh_bvh_.empty() && params_.mesh_motion_mode != MeshMotionMode::None &&
              params_.mesh_motion_mode != MeshMotionMode::TranslateY)
                 ? params_.mesh_motion_speed
                 : (preset_.has_rotating_drum ? params_.drum_speed : 0.0));
  st.completed_revolutions = tracker_.completed_revolutions();
  st.rpm = std::abs(omega) * 60.0 / (2.0 * PI);
  st.rotation_period_s = (std::abs(omega) > 1e-9) ? (2.0 * PI / std::abs(omega)) : 0.0;
  st.froude_number = compute_froude_number();

  st.wall_force = wall_force_;
  st.wall_force_mag = wall_force_mag_;
  st.wall_torque = wall_torque_;
  st.wall_torque_axis = wall_torque_axis_;
  st.wall_power_w = wall_power_w_;

  st.gate_forward_count = tracker_.gate_forward_count();
  st.gate_backward_count = tracker_.gate_backward_count();
  st.gate_total_crossed = st.gate_forward_count + st.gate_backward_count;
  st.gate_forward_mass_kg = tracker_.gate_forward_mass_kg();
  st.gate_backward_mass_kg = tracker_.gate_backward_mass_kg();
  st.gate_net_mass_kg = st.gate_forward_mass_kg - st.gate_backward_mass_kg;
  st.gate_forward_mass_rate = tracker_.gate_forward_mass_rate();
  st.gate_backward_mass_rate = tracker_.gate_backward_mass_rate();
  st.gate_net_mass_rate = st.gate_forward_mass_rate - st.gate_backward_mass_rate;
  const double tot_dir = st.gate_forward_mass_rate + st.gate_backward_mass_rate;
  st.gate_backflow_ratio = tot_dir > 1e-12 ? st.gate_backward_mass_rate / tot_dir : 0.0;

  st.spawned_total_count = spawned_total_count_;
  st.spawned_total_mass_kg = spawned_total_mass_;
  st.four_way = tracker_.four_way_stats();
  st.diagnostics = diag_;
  st.zones = tracker_.zone_snapshots();
  return st;
}

AxialDistributionSnapshot DEMSolver::compute_axial_distribution(
    GateAxis axis,
    int num_bins,
    double axis_min_m,
    double axis_max_m,
    double dead_end_length_m,
    bool dead_end_is_max,
    double dead_end_volume_m3,
    double split_coord_m) const {
  AxialDistributionSnapshot snap{};
  snap.axis = axis;
  snap.dead_end_is_max = dead_end_is_max;

  const int bins_n = std::max(1, num_bins);
  const int count = buf_.count;

  auto get_coord = [&](int i) -> double {
    if (axis == GateAxis::X) return buf_.x[i];
    if (axis == GateAxis::Y) return buf_.y[i];
    return buf_.z[i];
  };

  double lo = axis_min_m;
  double hi = axis_max_m;
  if (hi <= lo) {
    if (axis == GateAxis::X) {
      lo = preset_.bounds.min_x;
      hi = preset_.bounds.max_x;
    } else if (axis == GateAxis::Y) {
      lo = preset_.bounds.min_y;
      hi = preset_.bounds.max_y;
    } else {
      lo = preset_.bounds.min_z;
      hi = preset_.bounds.max_z;
    }
    if (hi <= lo && count > 0) {
      lo = hi = get_coord(0);
      for (int i = 1; i < count; ++i) {
        const double c = get_coord(i);
        lo = std::min(lo, c);
        hi = std::max(hi, c);
      }
      if (hi <= lo) hi = lo + 1e-3;
    }
  }
  const double span = std::max(1e-9, hi - lo);
  const double bin_w = span / static_cast<double>(bins_n);

  snap.axis_min_m = lo;
  snap.axis_max_m = hi;
  snap.bins.resize(static_cast<size_t>(bins_n));
  for (int b = 0; b < bins_n; ++b) {
    snap.bins[b].bin_index = b;
    snap.bins[b].range_min_m = lo + b * bin_w;
    snap.bins[b].range_max_m = (b + 1 == bins_n) ? hi : (lo + (b + 1) * bin_w);
  }

  const double dead_len = (dead_end_length_m > 0.0) ? dead_end_length_m : bin_w;
  snap.dead_end_length_m = dead_len;
  const double dead_lo = dead_end_is_max ? (hi - dead_len) : lo;
  const double dead_hi = dead_end_is_max ? hi : (lo + dead_len);

  double dead_solid_vol = 0.0;
  for (int i = 0; i < count; ++i) {
    const double c = get_coord(i);
    const double m = buf_.mass[i];
    const double r = buf_.radius[i];
    ++snap.total_count;
    snap.total_mass_kg += m;
    if (c < split_coord_m) {
      ++snap.left_count;
    } else {
      ++snap.right_count;
    }
    int b = static_cast<int>(std::floor((c - lo) / bin_w));
    b = std::clamp(b, 0, bins_n - 1);
    ++snap.bins[b].count;
    snap.bins[b].mass_kg += m;

    if (c >= dead_lo && c <= dead_hi) {
      ++snap.dead_end_count;
      snap.dead_end_mass_kg += m;
      dead_solid_vol += FOUR_THIRDS_PI * r * r * r;
    }
  }

  if (snap.left_count > 0) {
    snap.right_to_left_ratio =
        static_cast<double>(snap.right_count) / static_cast<double>(snap.left_count);
  }
  for (auto& bs : snap.bins) {
    bs.count_fraction = (snap.total_count > 0)
                            ? (static_cast<double>(bs.count) / static_cast<double>(snap.total_count))
                            : 0.0;
    bs.mass_fraction = (snap.total_mass_kg > 1e-18) ? (bs.mass_kg / snap.total_mass_kg) : 0.0;
  }
  snap.dead_end_mass_fraction =
      (snap.total_mass_kg > 1e-18) ? (snap.dead_end_mass_kg / snap.total_mass_kg) : 0.0;

  double dead_vol = dead_end_volume_m3;
  if (dead_vol <= 0.0) {
    if (preset_.drum_radius > 1e-9) {
      dead_vol = PI * preset_.drum_radius * preset_.drum_radius * dead_len;
    } else {
      double area = 0.0;
      if (axis == GateAxis::X) {
        area = std::max(0.0, preset_.bounds.max_y - preset_.bounds.min_y) *
               std::max(0.0, preset_.bounds.max_z - preset_.bounds.min_z);
      } else if (axis == GateAxis::Y) {
        area = std::max(0.0, preset_.bounds.max_x - preset_.bounds.min_x) *
               std::max(0.0, preset_.bounds.max_z - preset_.bounds.min_z);
      } else {
        area = std::max(0.0, preset_.bounds.max_x - preset_.bounds.min_x) *
               std::max(0.0, preset_.bounds.max_y - preset_.bounds.min_y);
      }
      dead_vol = area * dead_len;
    }
  }
  snap.dead_end_packing_fraction =
      (dead_vol > 1e-18) ? std::clamp(dead_solid_vol / dead_vol, 0.0, 1.0) : 0.0;
  return snap;
}

void DEMSolver::export_particles_vtp(const std::string& path) const {
  write_particles_vtp(path, buf_);
}

void DEMSolver::export_mesh_vtp(const std::string& path) const {
  write_mesh_vtp(path, mesh_bvh_, mesh_transform_, params_.mesh_motion_mode);
}

} // namespace dem
