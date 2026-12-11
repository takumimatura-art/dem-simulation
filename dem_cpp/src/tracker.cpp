#include "dem/tracker.hpp"

#include <algorithm>
#include <array>
#include <cmath>

namespace dem {

namespace {

constexpr int VOID_SUB_NX = 4;
constexpr int VOID_SUB_NY = 4;
constexpr int VOID_SUB_CELLS = VOID_SUB_NX * VOID_SUB_NY;

inline void get_zone_transverse_bounds(
    const RegionZone3D& z, double& min_u, double& max_u, double& min_v, double& max_v, bool& is_z_cyl) noexcept {
  if (z.shape == ZoneShape::Cylinder) {
    if (z.axis == ZoneCylinderAxis::X) {
      min_u = z.y - z.radius;
      max_u = z.y + z.radius;
      min_v = z.z - z.radius;
      max_v = z.z + z.radius;
      is_z_cyl = false;
    } else if (z.axis == ZoneCylinderAxis::Y) {
      min_u = z.x - z.radius;
      max_u = z.x + z.radius;
      min_v = z.z - z.radius;
      max_v = z.z + z.radius;
      is_z_cyl = false;
    } else {
      min_u = z.x - z.radius;
      max_u = z.x + z.radius;
      min_v = z.y - z.radius;
      max_v = z.y + z.radius;
      is_z_cyl = true;
    }
  } else {
    min_u = z.x - z.half_x;
    max_u = z.x + z.half_x;
    min_v = z.y - z.half_y;
    max_v = z.y + z.half_y;
    is_z_cyl = false;
  }
}

inline void accumulate_zone_subcell(
    const RegionZone3D& z,
    double px,
    double py,
    double pz,
    double pvol,
    std::array<double, VOID_SUB_CELLS>& cell_vols) noexcept {
  double min_u = 0.0, max_u = 0.0, min_v = 0.0, max_v = 0.0;
  bool is_z_cyl = false;
  get_zone_transverse_bounds(z, min_u, max_u, min_v, max_v, is_z_cyl);

  double u = px, v = py;
  if (z.shape == ZoneShape::Cylinder) {
    if (z.axis == ZoneCylinderAxis::X) {
      u = py;
      v = pz;
    } else if (z.axis == ZoneCylinderAxis::Y) {
      u = px;
      v = pz;
    }
  }
  const double span_u = std::max(1e-9, max_u - min_u);
  const double span_v = std::max(1e-9, max_v - min_v);
  const int ix = std::clamp(static_cast<int>(((u - min_u) / span_u) * VOID_SUB_NX), 0, VOID_SUB_NX - 1);
  const int iy = std::clamp(static_cast<int>(((v - min_v) / span_v) * VOID_SUB_NY), 0, VOID_SUB_NY - 1);
  cell_vols[iy * VOID_SUB_NX + ix] += pvol;
}

inline void compute_zone_void_metrics(
    const RegionZone3D& z,
    double eff_vol,
    int inside_count,
    const std::array<double, VOID_SUB_CELLS>& cell_vols,
    ZoneMetricsSnapshot& zs) noexcept {
  if (inside_count <= 0) {
    zs.min_local_packing_fraction = 0.0;
    zs.void_channel_area_ratio = 1.0;
    zs.has_gas_leak_channel = true;
    return;
  }

  double min_u = 0.0, max_u = 0.0, min_v = 0.0, max_v = 0.0;
  bool is_z_cyl = false;
  get_zone_transverse_bounds(z, min_u, max_u, min_v, max_v, is_z_cyl);
  const bool check_circle = (z.shape == ZoneShape::Cylinder);
  const double uc = (min_u + max_u) * 0.5;
  const double vc = (min_v + max_v) * 0.5;
  const double r_sq = std::max(1e-12, z.radius * z.radius);
  const double du = (max_u - min_u) / VOID_SUB_NX;
  const double dv = (max_v - min_v) / VOID_SUB_NY;

  int active_cells = 0;
  std::array<bool, VOID_SUB_CELLS> is_active{};
  for (int iy = 0; iy < VOID_SUB_NY; ++iy) {
    const double cy = min_v + (iy + 0.5) * dv;
    for (int ix = 0; ix < VOID_SUB_NX; ++ix) {
      const double cx = min_u + (ix + 0.5) * du;
      const int idx = iy * VOID_SUB_NX + ix;
      if (!check_circle || ((cx - uc) * (cx - uc) + (cy - vc) * (cy - vc) <= r_sq)) {
        is_active[idx] = true;
        ++active_cells;
      }
    }
  }
  if (active_cells <= 0) {
    active_cells = VOID_SUB_CELLS;
    is_active.fill(true);
  }

  const double sub_vol = std::max(1e-12, eff_vol / static_cast<double>(active_cells));
  double min_local = 1.0;
  int void_cells = 0;
  for (int idx = 0; idx < VOID_SUB_CELLS; ++idx) {
    if (!is_active[idx]) continue;
    const double sub_phi = std::clamp(cell_vols[idx] / sub_vol, 0.0, 0.99);
    if (sub_phi < min_local) {
      min_local = sub_phi;
    }
    if (sub_phi < 0.15) {
      ++void_cells;
    }
  }

  zs.min_local_packing_fraction = min_local;
  zs.void_channel_area_ratio =
      static_cast<double>(void_cells) / static_cast<double>(active_cells);
  zs.has_gas_leak_channel = (zs.void_channel_area_ratio > 0.25);
}

} // namespace

bool is_point_in_zone(double px, double py, double pz, const RegionZone3D& z, double margin) noexcept {
  if (!z.enabled) return false;
  if (z.shape == ZoneShape::Cylinder) {
    const double r = std::max(1e-6, z.radius + margin);
    const double hl = std::max(1e-6, z.half_length + margin);
    if (z.axis == ZoneCylinderAxis::X) {
      const double dy = py - z.y;
      const double dz = pz - z.z;
      return std::abs(px - z.x) <= hl && (dy * dy + dz * dz) <= r * r;
    } else if (z.axis == ZoneCylinderAxis::Y) {
      const double dx = px - z.x;
      const double dz = pz - z.z;
      return std::abs(py - z.y) <= hl && (dx * dx + dz * dz) <= r * r;
    } else {
      const double dx = px - z.x;
      const double dy = py - z.y;
      return std::abs(pz - z.z) <= hl && (dx * dx + dy * dy) <= r * r;
    }
  }
  return std::abs(px - z.x) <= (z.half_x + margin) &&
         std::abs(py - z.y) <= (z.half_y + margin) &&
         std::abs(pz - z.z) <= (z.half_z + margin);
}

static inline bool is_four_way_role(ZoneRole r) noexcept {
  return r == ZoneRole::RightChamber || r == ZoneRole::Mechanism || r == ZoneRole::LeftChamber;
}

static inline int find_primary_zone(
    const std::vector<RegionZone3D>& zones,
    int mech_zone_idx,
    double px,
    double py,
    double pz) noexcept {
  const int n = static_cast<int>(zones.size());
  if (mech_zone_idx >= 0 && mech_zone_idx < n &&
      is_point_in_zone(px, py, pz, zones[mech_zone_idx], 0.0)) {
    return mech_zone_idx;
  }
  for (int z = 0; z < n; ++z) {
    if (zones[z].role == ZoneRole::Mechanism &&
        is_point_in_zone(px, py, pz, zones[z], 0.0)) {
      return z;
    }
  }
  for (int z = 0; z < n; ++z) {
    if ((zones[z].role == ZoneRole::RightChamber || zones[z].role == ZoneRole::LeftChamber) &&
        is_point_in_zone(px, py, pz, zones[z], 0.0)) {
      return z;
    }
  }
  for (int z = 0; z < n; ++z) {
    if (zones[z].role == ZoneRole::Custom &&
        is_point_in_zone(px, py, pz, zones[z], 0.0)) {
      return z;
    }
  }
  return -1;
}

double compute_zone_volume(const RegionZone3D& z) noexcept {
  if (z.shape == ZoneShape::Cylinder) {
    return PI * std::max(1e-6, z.radius) * std::max(1e-6, z.radius) *
           (2.0 * std::max(1e-6, z.half_length));
  }
  return 8.0 * std::max(1e-6, z.half_x) * std::max(1e-6, z.half_y) * std::max(1e-6, z.half_z);
}

double compute_effective_zone_volume(const RegionZone3D& z) noexcept {
  if (z.effective_volume_m3 > 1e-15) {
    return z.effective_volume_m3;
  }
  const double geom = compute_zone_volume(z);
  const double frac = std::clamp(z.void_volume_fraction, 1e-4, 1.0);
  return std::max(1e-12, geom * frac);
}

void TransportTracker::reset(const std::vector<RegionZone3D>& zones, double init_sim_time) {
  zones_ = zones;
  num_zones_ = static_cast<int>(zones_.size());
  zone_snapshots_.resize(num_zones_);
  for (int i = 0; i < num_zones_; ++i) {
    zone_snapshots_[i] = ZoneMetricsSnapshot{};
    zone_snapshots_[i].id = zones_[i].id;
    zone_snapshots_[i].label = zones_[i].label;
    zone_snapshots_[i].role = zones_[i].role;
    zone_snapshots_[i].geometric_volume_m3 = compute_zone_volume(zones_[i]);
    zone_snapshots_[i].effective_volume_m3 = compute_effective_zone_volume(zones_[i]);
  }
  resolve_role_indices();
  reset_counters_only(init_sim_time);
}

void TransportTracker::resolve_role_indices() {
  right_zone_idx_ = -1;
  mech_zone_idx_ = -1;
  left_zone_idx_ = -1;
  right_zone_mask_ = 0ULL;
  for (int i = 0; i < num_zones_; ++i) {
    if (!zones_[i].enabled) continue;
    if (zones_[i].role == ZoneRole::RightChamber) {
      if (right_zone_idx_ == -1) right_zone_idx_ = i;
      if (i < 64) right_zone_mask_ |= (1ULL << i);
    } else if (zones_[i].role == ZoneRole::Mechanism && mech_zone_idx_ == -1) {
      mech_zone_idx_ = i;
    } else if (zones_[i].role == ZoneRole::LeftChamber && left_zone_idx_ == -1) {
      left_zone_idx_ = i;
    }
  }
}

void TransportTracker::reset_counters_only(double current_sim_time) {
  trans_counts_.assign(static_cast<size_t>(num_zones_) * num_zones_, 0);
  trans_masses_.assign(static_cast<size_t>(num_zones_) * num_zones_, 0.0);
  four_way_ = FourWayTransportStats{};

  gate_fwd_count_ = 0;
  gate_bwd_count_ = 0;
  gate_fwd_mass_ = 0.0;
  gate_bwd_mass_ = 0.0;
  gate_fwd_mass_rate_ = 0.0;
  gate_bwd_mass_rate_ = 0.0;

  rtd_count_.assign(num_zones_, 0);
  rtd_mean_.assign(num_zones_, 0.0);
  rtd_m2_.assign(num_zones_, 0.0);

  for (int i = 0; i < num_zones_; ++i) {
    auto& zs = zone_snapshots_[i];
    zs.inside_count = 0;
    zs.inside_mass_kg = 0.0;
    zs.initial_inside_count = 0;
    zs.initial_inside_mass_kg = 0.0;
    zs.packing_fraction = 0.0;
    zs.porosity = 1.0;
    zs.is_self_sealed = false;
    zs.min_local_packing_fraction = 0.0;
    zs.void_channel_area_ratio = 1.0;
    zs.has_gas_leak_channel = true;
    zs.entered_count = 0;
    zs.exited_count = 0;
    zs.entered_mass_kg = 0.0;
    zs.exited_mass_kg = 0.0;
    zs.mean_rtd_s = 0.0;
    zs.active_mean_age_s = 0.0;
    zs.ergun_pressure_drop_pa = 0.0;
    zs.geometric_volume_m3 = compute_zone_volume(zones_[i]);
    zs.effective_volume_m3 = compute_effective_zone_volume(zones_[i]);
    zs.inside_type_counts.fill(0);
    zs.inside_type_mass_kg.fill(0.0);
  }

  rev_next_abs_angle_ = 2.0 * PI;
  completed_revs_ = 0;
  rev_records_.clear();
  cur_rev_ = RevolutionRecord{};
  cur_rev_.rev_index = 1;
  cur_rev_.sim_time_start = current_sim_time;
  cur_rev_torque_sum_ = 0.0;
  cur_rev_power_sum_ = 0.0;
  cur_rev_phi_sum_ = 0.0;
  cur_rev_dt_sum_ = 0.0;
}

void TransportTracker::lock_settled_baseline(ParticleBuffers& buf, double baseline_time) {
  reset_counters_only(baseline_time);
  const int count = buf.count;
  std::vector<int> inside_counts(num_zones_, 0);
  std::vector<double> inside_masses(num_zones_, 0.0);
  std::vector<std::array<int, PARTICLE_TYPE_COUNT>> inside_type_counts(num_zones_);
  std::vector<std::array<double, PARTICLE_TYPE_COUNT>> inside_type_masses(num_zones_);
  for (auto& tc : inside_type_counts) tc.fill(0);
  for (auto& tm : inside_type_masses) tm.fill(0.0);
  std::vector<double> solid_vols(num_zones_, 0.0);
  std::vector<double> mean_diam_sums(num_zones_, 0.0);
  std::vector<std::array<double, VOID_SUB_CELLS>> subcell_vols(num_zones_);
  for (auto& sv : subcell_vols) sv.fill(0.0);

  for (int i = 0; i < count; ++i) {
    const double px = buf.x[i];
    const double py = buf.y[i];
    const double pz = buf.z[i];
    const double r = buf.radius[i];
    const double m = buf.mass[i];
    const int ptype = (buf.type[i] < PARTICLE_TYPE_COUNT) ? static_cast<int>(buf.type[i]) : 0;
    const double pvol = FOUR_THIRDS_PI * r * r * r;

    const int assigned = find_primary_zone(zones_, mech_zone_idx_, px, py, pz);
    const bool assigned_fw = (assigned >= 0 && is_four_way_role(zones_[assigned].role));
    buf.current_zone_id[i] = assigned;
    buf.last_stable_zone_id[i] = assigned_fw ? assigned : -1;
    buf.origin_zone_id[i] = assigned_fw ? assigned : -1;
    buf.zone_enter_time[i] = (assigned >= 0) ? baseline_time : -1.0;
    buf.visited_zone_mask[i] =
        (assigned_fw && assigned < 64) ? (1ULL << assigned) : 0ULL;
    buf.round_trip_count[i] = 0;
    buf.round_trip_flag[i] = 0;
    buf.carry_back_flag[i] = 0;

    for (int z = 0; z < num_zones_; ++z) {
      if (z == assigned || is_point_in_zone(px, py, pz, zones_[z], 0.0)) {
        inside_counts[z] += 1;
        inside_masses[z] += m;
        inside_type_counts[z][ptype] += 1;
        inside_type_masses[z][ptype] += m;
        solid_vols[z] += pvol;
        mean_diam_sums[z] += 2.0 * r;
        accumulate_zone_subcell(zones_[z], px, py, pz, pvol, subcell_vols[z]);
      }
    }
  }

  for (int z = 0; z < num_zones_; ++z) {
    auto& zs = zone_snapshots_[z];
    zs.inside_count = inside_counts[z];
    zs.inside_mass_kg = inside_masses[z];
    zs.inside_type_counts = inside_type_counts[z];
    zs.inside_type_mass_kg = inside_type_masses[z];
    zs.initial_inside_count = inside_counts[z];
    zs.initial_inside_mass_kg = inside_masses[z];
    const double geom_vol = compute_zone_volume(zones_[z]);
    const double eff_vol = compute_effective_zone_volume(zones_[z]);
    zs.geometric_volume_m3 = geom_vol;
    zs.effective_volume_m3 = eff_vol;
    const double phi = std::clamp(solid_vols[z] / eff_vol, 0.0, 0.99);
    const double eps = 1.0 - phi;
    zs.packing_fraction = phi;
    zs.porosity = eps;
    zs.is_self_sealed = (phi >= zones_[z].self_seal_threshold);
    compute_zone_void_metrics(zones_[z], eff_vol, inside_counts[z], subcell_vols[z], zs);
    zs.active_mean_age_s = 0.0;
    if (inside_counts[z] > 0 && phi > 1e-4) {
      const double dp = mean_diam_sums[z] / inside_counts[z];
      const double safe_eps = std::max(0.15, eps);
      const double default_len =
          (zones_[z].shape == ZoneShape::Cylinder) ? 2.0 * zones_[z].half_length
                                                   : 2.0 * zones_[z].half_z;
      const double length =
          (zones_[z].effective_seal_length_m > 1e-9) ? zones_[z].effective_seal_length_m
                                                     : default_len;
      constexpr double mu_air = 1.85e-5;
      constexpr double rho_air = 1.204;
      constexpr double u0 = 0.25;
      const double term1 = 150.0 * mu_air * u0 * phi * phi /
                           (dp * dp * safe_eps * safe_eps * safe_eps);
      const double term2 = 1.75 * rho_air * u0 * u0 * phi /
                           (dp * safe_eps * safe_eps * safe_eps);
      zs.ergun_pressure_drop_pa = (term1 + term2) * length;
    } else {
      zs.ergun_pressure_drop_pa = 0.0;
    }
  }
}

void TransportTracker::on_particle_spawned(ParticleBuffers& buf, int idx, double sim_time) {
  const double px = buf.x[idx];
  const double py = buf.y[idx];
  const double pz = buf.z[idx];
  const int assigned = find_primary_zone(zones_, mech_zone_idx_, px, py, pz);
  const bool assigned_fw = (assigned >= 0 && is_four_way_role(zones_[assigned].role));
  buf.current_zone_id[idx] = assigned;
  buf.last_stable_zone_id[idx] = assigned_fw ? assigned : -1;
  buf.origin_zone_id[idx] = assigned_fw ? assigned : -1;
  buf.zone_enter_time[idx] = (assigned >= 0) ? sim_time : -1.0;
  buf.visited_zone_mask[idx] =
      (assigned_fw && assigned < 64) ? (1ULL << assigned) : 0ULL;
  buf.round_trip_count[idx] = 0;
  buf.round_trip_flag[idx] = 0;
  buf.carry_back_flag[idx] = 0;
}

void TransportTracker::record_zone_transition(
    int from_zone, int to_zone, double mass_kg, int idx, ParticleBuffers& buf) {
  if (from_zone < 0 || to_zone < 0 || from_zone >= num_zones_ || to_zone >= num_zones_ ||
      from_zone == to_zone) {
    return;
  }

  const size_t mat_idx = static_cast<size_t>(from_zone) * num_zones_ + to_zone;
  trans_counts_[mat_idx] += 1;
  trans_masses_[mat_idx] += mass_kg;

  const ZoneRole from_role = zones_[from_zone].role;
  const ZoneRole to_role = zones_[to_zone].role;

  if (from_role == ZoneRole::RightChamber && to_role == ZoneRole::Mechanism) {
    four_way_.right_to_mech_count += 1;
    four_way_.right_to_mech_mass_kg += mass_kg;
    cur_rev_.right_to_mech_count += 1;
    cur_rev_.right_to_mech_mass_kg += mass_kg;
  } else if (from_role == ZoneRole::Mechanism && to_role == ZoneRole::LeftChamber) {
    four_way_.mech_to_left_count += 1;
    four_way_.mech_to_left_mass_kg += mass_kg;
    cur_rev_.mech_to_left_count += 1;
    cur_rev_.mech_to_left_mass_kg += mass_kg;
  } else if (from_role == ZoneRole::LeftChamber && to_role == ZoneRole::Mechanism) {
    four_way_.left_to_mech_count += 1;
    four_way_.left_to_mech_mass_kg += mass_kg;
    cur_rev_.left_to_mech_count += 1;
    cur_rev_.left_to_mech_mass_kg += mass_kg;
  } else if (from_role == ZoneRole::Mechanism && to_role == ZoneRole::RightChamber) {
    four_way_.mech_to_right_count += 1;
    four_way_.mech_to_right_mass_kg += mass_kg;
    cur_rev_.mech_to_right_count += 1;
    cur_rev_.mech_to_right_mass_kg += mass_kg;

    // Carry-back detection: particle started in RightChamber (or entered Mech from Right)
    // and returned back to RightChamber from Mechanism
    const int32_t origin = buf.origin_zone_id[idx];
    const bool started_in_right =
        (origin >= 0 && origin < num_zones_ && zones_[origin].role == ZoneRole::RightChamber);
    if (started_in_right || (buf.visited_zone_mask[idx] & right_zone_mask_) != 0) {
      four_way_.carry_back_count += 1;
      four_way_.carry_back_mass_kg += mass_kg;
      buf.carry_back_flag[idx] = 1;
    }
  } else if (from_role == ZoneRole::RightChamber && to_role == ZoneRole::LeftChamber) {
    four_way_.right_to_mech_count += 1;
    four_way_.right_to_mech_mass_kg += mass_kg;
    cur_rev_.right_to_mech_count += 1;
    cur_rev_.right_to_mech_mass_kg += mass_kg;
    four_way_.mech_to_left_count += 1;
    four_way_.mech_to_left_mass_kg += mass_kg;
    cur_rev_.mech_to_left_count += 1;
    cur_rev_.mech_to_left_mass_kg += mass_kg;
  } else if (from_role == ZoneRole::LeftChamber && to_role == ZoneRole::RightChamber) {
    four_way_.left_to_mech_count += 1;
    four_way_.left_to_mech_mass_kg += mass_kg;
    cur_rev_.left_to_mech_count += 1;
    cur_rev_.left_to_mech_mass_kg += mass_kg;
    four_way_.mech_to_right_count += 1;
    four_way_.mech_to_right_mass_kg += mass_kg;
    cur_rev_.mech_to_right_count += 1;
    cur_rev_.mech_to_right_mass_kg += mass_kg;
    const int32_t origin = buf.origin_zone_id[idx];
    const bool started_in_right =
        (origin >= 0 && origin < num_zones_ && zones_[origin].role == ZoneRole::RightChamber);
    if (started_in_right || (buf.visited_zone_mask[idx] & right_zone_mask_) != 0) {
      four_way_.carry_back_count += 1;
      four_way_.carry_back_mass_kg += mass_kg;
      buf.carry_back_flag[idx] = 1;
    }
  }

  // Net chamber-to-chamber progress across mechanism -> left boundary
  four_way_.net_right_to_left_count =
      four_way_.mech_to_left_count - four_way_.left_to_mech_count;
  four_way_.net_right_to_left_mass_kg =
      four_way_.mech_to_left_mass_kg - four_way_.left_to_mech_mass_kg;

  // Round-trip detection: particle re-enters a 4-way role zone it previously exited (excluding same-role hops)
  if (is_four_way_role(from_role) && is_four_way_role(to_role) && to_zone < 64) {
    const uint64_t bit = (1ULL << to_zone);
    if (from_role != to_role && (buf.visited_zone_mask[idx] & bit) != 0) {
      buf.round_trip_count[idx] += 1;
      four_way_.total_round_trip_events += 1;
      if (buf.round_trip_flag[idx] == 0) {
        buf.round_trip_flag[idx] = 1;
        four_way_.round_trip_particles += 1;
      }
    }
    buf.visited_zone_mask[idx] |= bit;
  }
}

void TransportTracker::finalize_revolution(
    double sim_time, double omega_rad_s, double froude_number) {
  ++completed_revs_;
  cur_rev_.rev_index = completed_revs_;
  cur_rev_.sim_time_end = sim_time;
  cur_rev_.period_s = std::max(0.0, sim_time - cur_rev_.sim_time_start);
  cur_rev_.omega_rad_s = omega_rad_s;
  cur_rev_.rpm = std::abs(omega_rad_s) * 60.0 / (2.0 * PI);
  cur_rev_.froude_number = froude_number;
  cur_rev_.gate_net_count = cur_rev_.gate_forward_count - cur_rev_.gate_backward_count;
  cur_rev_.gate_net_mass_kg = cur_rev_.gate_forward_mass_kg - cur_rev_.gate_backward_mass_kg;
  if (cur_rev_dt_sum_ > 1e-12) {
    const double inv_dt = 1.0 / cur_rev_dt_sum_;
    cur_rev_.mean_wall_torque_nm = cur_rev_torque_sum_ * inv_dt;
    cur_rev_.mean_wall_power_w = cur_rev_power_sum_ * inv_dt;
    cur_rev_.mean_mech_packing_fraction = cur_rev_phi_sum_ * inv_dt;
  }
  rev_records_.push_back(cur_rev_);

  cur_rev_ = RevolutionRecord{};
  cur_rev_.rev_index = completed_revs_ + 1;
  cur_rev_.sim_time_start = sim_time;
  cur_rev_torque_sum_ = 0.0;
  cur_rev_power_sum_ = 0.0;
  cur_rev_phi_sum_ = 0.0;
  cur_rev_dt_sum_ = 0.0;
}

void TransportTracker::update_after_step(
    ParticleBuffers& buf,
    const MeasurementGate3D& gate,
    const std::vector<double>& prev_x,
    const std::vector<double>& prev_y,
    const std::vector<double>& prev_z,
    double dt,
    double sim_time,
    double signed_rot_angle_rad,
    double omega_rad_s,
    double froude_number,
    double mean_wall_torque_axis,
    double mean_wall_power_w) {
  const int count = buf.count;

  // 1. Single-plane MeasurementGate crossings
  int64_t frame_fwd = 0;
  int64_t frame_bwd = 0;
  double frame_fwd_mass = 0.0;
  double frame_bwd_mass = 0.0;

  const double val = gate.value;
  for (int i = 0; i < count; ++i) {
    const double x0 = prev_x[i], y0 = prev_y[i], z0 = prev_z[i];
    const double x1 = buf.x[i], y1 = buf.y[i], z1 = buf.z[i];

    double p0 = 0.0, p1 = 0.0, a0 = 0.0, a1 = 0.0, b0 = 0.0, b1 = 0.0;
    if (gate.axis == GateAxis::X) {
      p0 = x0; p1 = x1; a0 = y0; a1 = y1; b0 = z0; b1 = z1;
    } else if (gate.axis == GateAxis::Y) {
      p0 = y0; p1 = y1; a0 = x0; a1 = x1; b0 = z0; b1 = z1;
    } else {
      p0 = z0; p1 = z1; a0 = x0; a1 = x1; b0 = y0; b1 = y1;
    }

    const bool crossed_pos = (p0 < val && p1 >= val);
    const bool crossed_neg = (p0 > val && p1 <= val);
    if (crossed_pos || crossed_neg) {
      const double t = (val - p0) / (p1 - p0);
      const double ia = a0 + t * (a1 - a0);
      const double ib = b0 + t * (b1 - b0);
      if (ia >= gate.min_a && ia <= gate.max_a && ib >= gate.min_b && ib <= gate.max_b) {
        const bool is_fwd = gate.forward_positive ? crossed_pos : crossed_neg;
        if (is_fwd) {
          ++frame_fwd;
          frame_fwd_mass += buf.mass[i];
        } else {
          ++frame_bwd;
          frame_bwd_mass += buf.mass[i];
        }
      }
    }
  }

  gate_fwd_count_ += frame_fwd;
  gate_bwd_count_ += frame_bwd;
  gate_fwd_mass_ += frame_fwd_mass;
  gate_bwd_mass_ += frame_bwd_mass;
  cur_rev_.gate_forward_count += frame_fwd;
  cur_rev_.gate_backward_count += frame_bwd;
  cur_rev_.gate_forward_mass_kg += frame_fwd_mass;
  cur_rev_.gate_backward_mass_kg += frame_bwd_mass;

  const double alpha = 1.0 - std::exp(-dt / 0.75);
  const double inv_dt = 1.0 / std::max(1e-9, dt);
  gate_fwd_mass_rate_ += alpha * (frame_fwd_mass * inv_dt - gate_fwd_mass_rate_);
  gate_bwd_mass_rate_ += alpha * (frame_bwd_mass * inv_dt - gate_bwd_mass_rate_);

  const int64_t prev_r2m_cnt = four_way_.right_to_mech_count;
  const int64_t prev_m2l_cnt = four_way_.mech_to_left_count;
  const int64_t prev_l2m_cnt = four_way_.left_to_mech_count;
  const int64_t prev_m2r_cnt = four_way_.mech_to_right_count;
  const double prev_r2m_mass = four_way_.right_to_mech_mass_kg;
  const double prev_m2l_mass = four_way_.mech_to_left_mass_kg;
  const double prev_l2m_mass = four_way_.left_to_mech_mass_kg;
  const double prev_m2r_mass = four_way_.mech_to_right_mass_kg;

  // 2. Hysteresis-stabilized zone residency & 4-way directed transitions
  std::vector<int> inside_counts(num_zones_, 0);
  std::vector<double> inside_masses(num_zones_, 0.0);
  std::vector<std::array<int, PARTICLE_TYPE_COUNT>> inside_type_counts(num_zones_);
  std::vector<std::array<double, PARTICLE_TYPE_COUNT>> inside_type_masses(num_zones_);
  for (auto& tc : inside_type_counts) tc.fill(0);
  for (auto& tm : inside_type_masses) tm.fill(0.0);
  std::vector<double> solid_vols(num_zones_, 0.0);
  std::vector<double> active_age_sums(num_zones_, 0.0);
  std::vector<double> mean_diam_sums(num_zones_, 0.0);
  std::vector<std::array<double, VOID_SUB_CELLS>> subcell_vols(num_zones_);
  for (auto& sv : subcell_vols) sv.fill(0.0);

  for (int i = 0; i < count; ++i) {
    const double px = buf.x[i];
    const double py = buf.y[i];
    const double pz = buf.z[i];
    const double r = buf.radius[i];
    const double m = buf.mass[i];
    const double pvol = FOUR_THIRDS_PI * r * r * r;

    // Exit check with +0.5*r hysteresis on previously tracked zone, plus
    // hand-off into an overlapping Mechanism zone once >0.25*r inside it
    const int32_t prev_cur = buf.current_zone_id[i];
    if (prev_cur >= 0 && prev_cur < num_zones_) {
      const bool exited_hysteresis = !is_point_in_zone(px, py, pz, zones_[prev_cur], 0.5 * r);
      const bool entered_overlapping_mech =
          (prev_cur != mech_zone_idx_ && mech_zone_idx_ >= 0 && mech_zone_idx_ < num_zones_ &&
           is_point_in_zone(px, py, pz, zones_[mech_zone_idx_], -0.25 * r));
      bool entered_four_way_from_custom = false;
      if (!exited_hysteresis && !entered_overlapping_mech &&
          zones_[prev_cur].role == ZoneRole::Custom) {
        const int fw_z = find_primary_zone(zones_, mech_zone_idx_, px, py, pz);
        entered_four_way_from_custom = (fw_z >= 0 && is_four_way_role(zones_[fw_z].role));
      }
      if (exited_hysteresis || entered_overlapping_mech || entered_four_way_from_custom) {
        // Exited prev_cur cleanly
        zone_snapshots_[prev_cur].exited_count += 1;
        zone_snapshots_[prev_cur].exited_mass_kg += m;
        if (buf.zone_enter_time[i] >= 0.0) {
          const double tau = sim_time - buf.zone_enter_time[i];
          if (tau >= MIN_RTD_RESIDENCE_SEC) {
            const int64_t next_n = ++rtd_count_[prev_cur];
            const double prev_mean = rtd_mean_[prev_cur];
            const double delta = tau - prev_mean;
            const double next_mean = prev_mean + delta / static_cast<double>(next_n);
            rtd_mean_[prev_cur] = next_mean;
            rtd_m2_[prev_cur] += delta * (tau - next_mean);
            zone_snapshots_[prev_cur].mean_rtd_s = next_mean;
          }
        }
        buf.current_zone_id[i] = -1;
        buf.zone_enter_time[i] = -1.0;
      }
    }

    // Strict containment check for all zones (Mechanism prioritized over overlapping chambers)
    int assigned = buf.current_zone_id[i];
    if (assigned < 0) {
      const int z = find_primary_zone(zones_, mech_zone_idx_, px, py, pz);
      if (z >= 0) {
        assigned = z;
        buf.current_zone_id[i] = z;
        buf.zone_enter_time[i] = sim_time;
        zone_snapshots_[z].entered_count += 1;
        zone_snapshots_[z].entered_mass_kg += m;

        if (is_four_way_role(zones_[z].role)) {
          const int32_t prev_stable = buf.last_stable_zone_id[i];
          if (prev_stable >= 0 && prev_stable != z) {
            record_zone_transition(prev_stable, z, m, i, buf);
          } else if (prev_stable == -1 && z < 64) {
            buf.origin_zone_id[i] = z;
            buf.visited_zone_mask[i] |= (1ULL << z);
          }
          buf.last_stable_zone_id[i] = z;
        }
      }
    }

    // Also count overlapping containment for packing metrics if multiple zones overlap
    const int ptype = (buf.type[i] < PARTICLE_TYPE_COUNT) ? static_cast<int>(buf.type[i]) : 0;
    for (int z = 0; z < num_zones_; ++z) {
      if (z == assigned || is_point_in_zone(px, py, pz, zones_[z], 0.0)) {
        inside_counts[z] += 1;
        inside_masses[z] += m;
        inside_type_counts[z][ptype] += 1;
        inside_type_masses[z][ptype] += m;
        solid_vols[z] += pvol;
        mean_diam_sums[z] += 2.0 * r;
        accumulate_zone_subcell(zones_[z], px, py, pz, pvol, subcell_vols[z]);
        if (z == assigned && buf.zone_enter_time[i] >= 0.0) {
          active_age_sums[z] += std::max(0.0, sim_time - buf.zone_enter_time[i]);
        }
      }
    }
  }

  for (int z = 0; z < num_zones_; ++z) {
    auto& zs = zone_snapshots_[z];
    zs.inside_count = inside_counts[z];
    zs.inside_mass_kg = inside_masses[z];
    zs.inside_type_counts = inside_type_counts[z];
    zs.inside_type_mass_kg = inside_type_masses[z];
    const double geom_vol = compute_zone_volume(zones_[z]);
    const double eff_vol = compute_effective_zone_volume(zones_[z]);
    zs.geometric_volume_m3 = geom_vol;
    zs.effective_volume_m3 = eff_vol;
    const double phi = std::clamp(solid_vols[z] / eff_vol, 0.0, 0.99);
    const double eps = 1.0 - phi;
    zs.packing_fraction = phi;
    zs.porosity = eps;
    zs.is_self_sealed = (phi >= zones_[z].self_seal_threshold);
    compute_zone_void_metrics(zones_[z], eff_vol, inside_counts[z], subcell_vols[z], zs);
    zs.active_mean_age_s =
        inside_counts[z] > 0 ? active_age_sums[z] / inside_counts[z] : 0.0;

    // Ergun pressure drop estimate across zone axial/seal length [Pa] at air u0 = 0.25 m/s
    if (inside_counts[z] > 0 && phi > 1e-4) {
      const double dp = mean_diam_sums[z] / inside_counts[z];
      const double safe_eps = std::max(0.15, eps);
      const double default_len =
          (zones_[z].shape == ZoneShape::Cylinder) ? 2.0 * zones_[z].half_length
                                                   : 2.0 * zones_[z].half_z;
      const double length =
          (zones_[z].effective_seal_length_m > 1e-9) ? zones_[z].effective_seal_length_m
                                                     : default_len;
      constexpr double mu_air = 1.85e-5;
      constexpr double rho_air = 1.204;
      constexpr double u0 = 0.25;
      const double term1 = 150.0 * mu_air * u0 * phi * phi /
                           (dp * dp * safe_eps * safe_eps * safe_eps);
      const double term2 = 1.75 * rho_air * u0 * u0 * phi /
                           (dp * safe_eps * safe_eps * safe_eps);
      zs.ergun_pressure_drop_pa = (term1 + term2) * length;
    } else {
      zs.ergun_pressure_drop_pa = 0.0;
    }
  }

  // Update EMA transport rates ([count/s] and [kg/s]) for all 4 pathways + net
  const double d_r2m_cnt = static_cast<double>(four_way_.right_to_mech_count - prev_r2m_cnt);
  const double d_m2l_cnt = static_cast<double>(four_way_.mech_to_left_count - prev_m2l_cnt);
  const double d_l2m_cnt = static_cast<double>(four_way_.left_to_mech_count - prev_l2m_cnt);
  const double d_m2r_cnt = static_cast<double>(four_way_.mech_to_right_count - prev_m2r_cnt);
  const double d_r2m_mass = four_way_.right_to_mech_mass_kg - prev_r2m_mass;
  const double d_m2l_mass = four_way_.mech_to_left_mass_kg - prev_m2l_mass;
  const double d_l2m_mass = four_way_.left_to_mech_mass_kg - prev_l2m_mass;
  const double d_m2r_mass = four_way_.mech_to_right_mass_kg - prev_m2r_mass;

  four_way_.right_to_mech_rate_count_per_s += alpha * (d_r2m_cnt * inv_dt - four_way_.right_to_mech_rate_count_per_s);
  four_way_.mech_to_left_rate_count_per_s += alpha * (d_m2l_cnt * inv_dt - four_way_.mech_to_left_rate_count_per_s);
  four_way_.left_to_mech_rate_count_per_s += alpha * (d_l2m_cnt * inv_dt - four_way_.left_to_mech_rate_count_per_s);
  four_way_.mech_to_right_rate_count_per_s += alpha * (d_m2r_cnt * inv_dt - four_way_.mech_to_right_rate_count_per_s);
  four_way_.net_rate_count_per_s =
      four_way_.mech_to_left_rate_count_per_s - four_way_.left_to_mech_rate_count_per_s;

  four_way_.right_to_mech_rate_mass_kg_s += alpha * (d_r2m_mass * inv_dt - four_way_.right_to_mech_rate_mass_kg_s);
  four_way_.mech_to_left_rate_mass_kg_s += alpha * (d_m2l_mass * inv_dt - four_way_.mech_to_left_rate_mass_kg_s);
  four_way_.left_to_mech_rate_mass_kg_s += alpha * (d_l2m_mass * inv_dt - four_way_.left_to_mech_rate_mass_kg_s);
  four_way_.mech_to_right_rate_mass_kg_s += alpha * (d_m2r_mass * inv_dt - four_way_.mech_to_right_rate_mass_kg_s);
  four_way_.net_rate_mass_kg_s =
      four_way_.mech_to_left_rate_mass_kg_s - four_way_.left_to_mech_rate_mass_kg_s;

  // 3. Per-revolution accumulation & boundary detection
  cur_rev_dt_sum_ += dt;
  cur_rev_torque_sum_ += mean_wall_torque_axis * dt;
  cur_rev_power_sum_ += mean_wall_power_w * dt;
  const double mech_phi = (mech_zone_idx_ >= 0) ? zone_snapshots_[mech_zone_idx_].packing_fraction : 0.0;
  cur_rev_phi_sum_ += mech_phi * dt;

  const double abs_angle = std::abs(signed_rot_angle_rad);
  while (abs_angle >= rev_next_abs_angle_) {
    finalize_revolution(sim_time, omega_rad_s, froude_number);
    rev_next_abs_angle_ += 2.0 * PI;
  }
}

} // namespace dem
