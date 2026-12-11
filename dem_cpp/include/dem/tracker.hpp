#pragma once

#include "dem/types.hpp"

#include <cstdint>
#include <vector>

namespace dem {

bool is_point_in_zone(double px, double py, double pz, const RegionZone3D& z, double margin = 0.0) noexcept;
double compute_zone_volume(const RegionZone3D& z) noexcept;
double compute_effective_zone_volume(const RegionZone3D& z) noexcept;

/**
 * Tracks persistent per-particle zone residency, 4-way chamber/mechanism transitions,
 * round-trip / carry-back diagnostics, per-revolution transport performance, and RTD statistics.
 */
class TransportTracker {
public:
  static constexpr double MIN_RTD_RESIDENCE_SEC = 0.05;
  static constexpr double RTD_BIN_WIDTH = 0.5;
  static constexpr int RTD_BIN_COUNT = 600;

  void reset(const std::vector<RegionZone3D>& zones, double init_sim_time = 0.0);
  void reset_counters_only(double current_sim_time);

  /**
   * Locks settled particle positions as t=baseline_time starting state: zeroes all
   * 4-way/gate/revolution counters, re-stamps each particle's origin_zone_id/visited_mask,
   * and captures initial_inside_count & initial_inside_mass_kg per zone.
   */
  void lock_settled_baseline(ParticleBuffers& buf, double baseline_time = 0.0);

  /**
   * Assigns initial zone state when a new particle is spawned at index `idx`.
   */
  void on_particle_spawned(ParticleBuffers& buf, int idx, double sim_time);

  /**
   * Evaluates gate crossings and zone transitions for active particles after a solver step.
   */
  void update_after_step(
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
      double mean_wall_power_w);

  const std::vector<ZoneMetricsSnapshot>& zone_snapshots() const noexcept {
    return zone_snapshots_;
  }
  const FourWayTransportStats& four_way_stats() const noexcept { return four_way_; }
  const std::vector<int64_t>& transition_counts() const noexcept { return trans_counts_; }
  const std::vector<double>& transition_masses() const noexcept { return trans_masses_; }
  const std::vector<RevolutionRecord>& revolution_records() const noexcept { return rev_records_; }

  int64_t gate_forward_count() const noexcept { return gate_fwd_count_; }
  int64_t gate_backward_count() const noexcept { return gate_bwd_count_; }
  double gate_forward_mass_kg() const noexcept { return gate_fwd_mass_; }
  double gate_backward_mass_kg() const noexcept { return gate_bwd_mass_; }
  double gate_forward_mass_rate() const noexcept { return gate_fwd_mass_rate_; }
  double gate_backward_mass_rate() const noexcept { return gate_bwd_mass_rate_; }
  int completed_revolutions() const noexcept { return completed_revs_; }

private:
  void resolve_role_indices();
  void record_zone_transition(int from_zone, int to_zone, double mass_kg, int idx, ParticleBuffers& buf);
  void finalize_revolution(double sim_time, double omega_rad_s, double froude_number);

  std::vector<RegionZone3D> zones_;
  std::vector<ZoneMetricsSnapshot> zone_snapshots_;
  int num_zones_ = 0;
  int right_zone_idx_ = -1;
  int mech_zone_idx_ = -1;
  int left_zone_idx_ = -1;
  uint64_t right_zone_mask_ = 0ULL;

  // Flat num_zones x num_zones transition matrices
  std::vector<int64_t> trans_counts_;
  std::vector<double> trans_masses_;
  FourWayTransportStats four_way_{};

  // Single-plane gate state
  int64_t gate_fwd_count_ = 0;
  int64_t gate_bwd_count_ = 0;
  double gate_fwd_mass_ = 0.0;
  double gate_bwd_mass_ = 0.0;
  double gate_fwd_mass_rate_ = 0.0;
  double gate_bwd_mass_rate_ = 0.0;

  // Online RTD statistics per zone (Welford)
  std::vector<int64_t> rtd_count_;
  std::vector<double> rtd_mean_;
  std::vector<double> rtd_m2_;

  // Per-revolution tracking state
  double rev_next_abs_angle_ = 2.0 * PI;
  int completed_revs_ = 0;
  RevolutionRecord cur_rev_{};
  double cur_rev_torque_sum_ = 0.0;
  double cur_rev_power_sum_ = 0.0;
  double cur_rev_phi_sum_ = 0.0;
  double cur_rev_dt_sum_ = 0.0;
  std::vector<RevolutionRecord> rev_records_;
};

} // namespace dem
