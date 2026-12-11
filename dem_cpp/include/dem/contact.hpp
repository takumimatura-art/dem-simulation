#pragma once

#include "dem/types.hpp"

#include <algorithm>
#include <cmath>

namespace dem {

/**
 * Normal-to-damping ratio coefficient beta = -ln(e) / sqrt(pi^2 + ln^2(e)).
 */
inline double restitution_to_beta(double raw_e) noexcept {
  const double e = std::clamp(raw_e, 0.02, 0.999);
  const double ln_e = std::log(e);
  return -ln_e / std::sqrt(PI * PI + ln_e * ln_e);
}

/**
 * Effective Young's modulus E* and effective shear modulus G* between two elastic materials.
 */
inline double effective_youngs_modulus(double e1, double nu1, double e2, double nu2) noexcept {
  const double inv_e_star = (1.0 - nu1 * nu1) / e1 + (1.0 - nu2 * nu2) / e2;
  return inv_e_star > 0.0 ? 1.0 / inv_e_star : 0.0;
}

inline double effective_shear_modulus(double e1, double nu1, double e2, double nu2) noexcept {
  const double inv_g_star =
      2.0 * (2.0 - nu1) * (1.0 + nu1) / e1 +
      2.0 * (2.0 - nu2) * (1.0 + nu2) / e2;
  return inv_g_star > 0.0 ? 1.0 / inv_g_star : 0.0;
}

/**
 * Rayleigh critical timestep for a sphere of radius r, density rho, Young's modulus E, Poisson's ratio nu.
 */
inline double rayleigh_critical_dt(double r, double rho, double youngs_modulus, double poisson_ratio) noexcept {
  const double g_shear = youngs_modulus / (2.0 * (1.0 + poisson_ratio));
  const double denom = 0.1631 * poisson_ratio + 0.8766;
  return PI * r * std::sqrt(rho / std::max(1.0, g_shear)) / denom;
}

struct ContactInputs {
  double nx, ny, nz;       // Unit normal pointing from body i -> body j (or into wall contact from i)
  double overlap;          // Normal overlap delta_n [m]
  double r_eff;            // Effective radius R* [m]
  double m_eff;            // Effective mass m* [kg]
  double inv_i_eff;        // 1/I_i + 1/I_j [1/(kg*m^2)] (0 for 1/I_wall)
  double dvx, dvy, dvz;    // Relative translational velocity (v_i - v_j) [m/s]
  double v_rel_x, v_rel_y, v_rel_z; // Total contact point relative velocity [m/s]
  double wx_rel, wy_rel, wz_rel;    // Relative angular velocity (w_i - w_j) [rad/s]

  double e_star;           // Effective Young's modulus E* [Pa]
  double g_star;           // Effective shear modulus G* [Pa]
  double kn_linear;        // Linear normal stiffness [N/m]
  double kt_linear;        // Linear tangential stiffness [N/m]
  double beta;             // Damping parameter beta from restitution
  double mu_s;             // Sliding friction coefficient
  double mu_r;             // Rolling friction coefficient
  double alpha_r;          // Type C rolling stiffness multiplier
  double eta_r;            // Type C rolling damping ratio
  double cohesion;         // Normalized cohesion [N/m] (pull-off F_coh = cohesion * R*)

  double dt_sub;           // Substep timestep [s]
  ContactModel contact_model;
  RollingModel rolling_model;
  bool enable_kn_cap;
  double kn_cap_factor;    // e.g. 0.25 for particle-particle, 0.28 for particle-wall
};

struct ContactHistoryState {
  double dt_x = 0.0;
  double dt_y = 0.0;
  double dt_z = 0.0;
  double rt_x = 0.0;
  double rt_y = 0.0;
  double rt_z = 0.0;
};

struct ContactOutputs {
  bool active = false;
  bool kn_capped = false;
  double fn = 0.0;         // Normal repulsive force (>0 repulsive, <0 cohesive)
  double fx = 0.0, fy = 0.0, fz = 0.0;     // Force applied ON body i
  double ftx = 0.0, fty = 0.0, ftz = 0.0;  // Tangential force component applied ON body i
  double mrx = 0.0, mry = 0.0, mrz = 0.0;  // Rolling resistance torque applied ON body i
};

/**
 * Shared 3D contact force & rolling resistance evaluation used identically for
 * particle-particle, particle-primitive, and particle-mesh contacts.
 * Returns force applied ON body i along (-n) for normal repulsion + tangential ft.
 */
inline ContactOutputs evaluate_contact(const ContactInputs& in, ContactHistoryState& hist) noexcept {
  ContactOutputs out;
  const double overlap = in.overlap;
  if (overlap <= 0.0) {
    hist = ContactHistoryState{};
    return out;
  }

  const double vn_approach = in.dvx * in.nx + in.dvy * in.ny + in.dvz * in.nz;
  double kn_sec = 0.0;
  double kt_eff = 0.0;
  double gamma_n = 0.0;
  double gamma_t = 0.0;

  if (in.contact_model == ContactModel::HertzMindlin) {
    const double sqrt_rd = std::sqrt(in.r_eff * overlap);
    double sn = 2.0 * in.e_star * sqrt_rd;
    double st = 8.0 * in.g_star * sqrt_rd;
    kn_sec = (4.0 / 3.0) * in.e_star * sqrt_rd;

    if (in.enable_kn_cap) {
      const double kn_cap = in.kn_cap_factor * in.m_eff / (in.dt_sub * in.dt_sub);
      if (sn > kn_cap) {
        const double ratio = kn_cap / sn;
        sn = kn_cap;
        kn_sec *= ratio;
        st *= ratio;
        out.kn_capped = true;
      }
    }
    kt_eff = st;
    constexpr double SQRT_5_6 = 0.9128709291752769; // sqrt(5/6)
    gamma_n = 2.0 * SQRT_5_6 * in.beta * std::sqrt(sn * in.m_eff);
    gamma_t = 2.0 * SQRT_5_6 * in.beta * std::sqrt(st * in.m_eff);
  } else {
    double kn = in.kn_linear;
    double kt = in.kt_linear;
    if (in.enable_kn_cap) {
      const double kn_cap = in.kn_cap_factor * in.m_eff / (in.dt_sub * in.dt_sub);
      if (kn > kn_cap) {
        kt *= (kn_cap / kn);
        kn = kn_cap;
        out.kn_capped = true;
      }
    }
    kn_sec = kn;
    kt_eff = kt;
    gamma_n = 2.0 * in.beta * std::sqrt(kn * in.m_eff);
    gamma_t = 0.35 * std::sqrt(kt * in.m_eff);
  }

  const double f_coh = in.cohesion * in.r_eff;
  const double fn_raw = kn_sec * overlap + gamma_n * vn_approach;
  double fn = 0.0;
  if (in.cohesion <= 0.0) {
    if (fn_raw <= 0.0) {
      hist = ContactHistoryState{};
      return out;
    }
    fn = fn_raw;
  } else {
    fn = std::max(-f_coh, fn_raw - f_coh);
  }

  const double fn_pos = std::max(0.0, fn + f_coh);
  out.active = true;
  out.fn = fn;

  // Tangential velocity in current contact plane
  const double vr_dot_n = in.v_rel_x * in.nx + in.v_rel_y * in.ny + in.v_rel_z * in.nz;
  const double vtx = in.v_rel_x - vr_dot_n * in.nx;
  const double vty = in.v_rel_y - vr_dot_n * in.ny;
  const double vtz = in.v_rel_z - vr_dot_n * in.nz;

  // Project previous tangential spring displacement onto tangent plane and integrate
  const double dt_dot_n = hist.dt_x * in.nx + hist.dt_y * in.ny + hist.dt_z * in.nz;
  double dtx = hist.dt_x - dt_dot_n * in.nx + vtx * in.dt_sub;
  double dty = hist.dt_y - dt_dot_n * in.ny + vty * in.dt_sub;
  double dtz = hist.dt_z - dt_dot_n * in.nz + vtz * in.dt_sub;

  const double max_ft = in.mu_s * fn_pos;
  const double inv_kt = kt_eff > 1e-12 ? 1.0 / kt_eff : 0.0;
  const double max_delta = max_ft * inv_kt;
  const double dt_len_sq = dtx * dtx + dty * dty + dtz * dtz;
  if (dt_len_sq > max_delta * max_delta) {
    if (max_delta <= 0.0) {
      dtx = dty = dtz = 0.0;
    } else {
      const double scale = max_delta / std::sqrt(dt_len_sq);
      dtx *= scale;
      dty *= scale;
      dtz *= scale;
    }
  }
  hist.dt_x = dtx;
  hist.dt_y = dty;
  hist.dt_z = dtz;

  double ftx = -kt_eff * dtx - gamma_t * vtx;
  double fty = -kt_eff * dty - gamma_t * vty;
  double ftz = -kt_eff * dtz - gamma_t * vtz;

  const double ft_len_sq = ftx * ftx + fty * fty + ftz * ftz;
  if (ft_len_sq > max_ft * max_ft) {
    if (max_ft <= 0.0) {
      ftx = fty = ftz = 0.0;
    } else {
      const double scale = max_ft / std::sqrt(ft_len_sq);
      ftx *= scale;
      fty *= scale;
      ftz *= scale;
    }
  }

  out.ftx = ftx;
  out.fty = fty;
  out.ftz = ftz;
  out.fx = -fn * in.nx + ftx;
  out.fy = -fn * in.ny + fty;
  out.fz = -fn * in.nz + ftz;

  // Rolling friction torque applied on body i
  if (in.mu_r > 0.0 && fn_pos > 0.0) {
    // Pure rolling relative angular velocity perpendicular to normal vector
    const double w_dot_n = in.wx_rel * in.nx + in.wy_rel * in.ny + in.wz_rel * in.nz;
    const double wrx = in.wx_rel - w_dot_n * in.nx;
    const double wry = in.wy_rel - w_dot_n * in.ny;
    const double wrz = in.wz_rel - w_dot_n * in.nz;
    const double m_r_max = in.mu_r * fn_pos * in.r_eff;

    if (in.rolling_model == RollingModel::TypeCElasticPlastic) {
      // Elastic-plastic rolling resistance model (Ai et al., 2011 Type C)
      const double rt_dot_n = hist.rt_x * in.nx + hist.rt_y * in.ny + hist.rt_z * in.nz;
      double rtx = hist.rt_x - rt_dot_n * in.nx + wrx * in.dt_sub;
      double rty = hist.rt_y - rt_dot_n * in.ny + wry * in.dt_sub;
      double rtz = hist.rt_z - rt_dot_n * in.nz + wrz * in.dt_sub;

      const double kr = std::max(1e-15, in.alpha_r * kt_eff * in.r_eff * in.r_eff);
      double mk_x = -kr * rtx;
      double mk_y = -kr * rty;
      double mk_z = -kr * rtz;
      const double mk_sq = mk_x * mk_x + mk_y * mk_y + mk_z * mk_z;
      bool mobilized = false;

      if (mk_sq >= m_r_max * m_r_max) {
        mobilized = true;
        if (m_r_max <= 0.0) {
          rtx = rty = rtz = 0.0;
          mk_x = mk_y = mk_z = 0.0;
        } else {
          const double mk_len = std::sqrt(mk_sq);
          const double scale = m_r_max / mk_len;
          rtx *= scale;
          rty *= scale;
          rtz *= scale;
          mk_x *= scale;
          mk_y *= scale;
          mk_z *= scale;
        }
      }
      hist.rt_x = rtx;
      hist.rt_y = rty;
      hist.rt_z = rtz;

      double m_x = mk_x;
      double m_y = mk_y;
      double m_z = mk_z;
      if (!mobilized && in.eta_r > 0.0 && in.inv_i_eff > 0.0) {
        const double i_eff = 1.0 / in.inv_i_eff;
        const double cr = 2.0 * in.eta_r * std::sqrt(i_eff * kr);
        m_x -= cr * wrx;
        m_y -= cr * wry;
        m_z -= cr * wrz;
        const double m_sq = m_x * m_x + m_y * m_y + m_z * m_z;
        if (m_sq > m_r_max * m_r_max && m_sq > 0.0) {
          const double scale = m_r_max / std::sqrt(m_sq);
          m_x *= scale;
          m_y *= scale;
          m_z *= scale;
        }
      }
      out.mrx = m_x;
      out.mry = m_y;
      out.mrz = m_z;
    } else {
      hist.rt_x = hist.rt_y = hist.rt_z = 0.0;
      const double wr_sq = wrx * wrx + wry * wry + wrz * wrz;
      if (wr_sq > 1e-24) {
        const double wr_len = std::sqrt(wr_sq);
        const double tau_stop = in.inv_i_eff > 0.0 ? wr_len / (in.dt_sub * in.inv_i_eff) : m_r_max;
        const double mag = std::min(m_r_max, tau_stop);
        const double inv = -mag / wr_len;
        out.mrx = wrx * inv;
        out.mry = wry * inv;
        out.mrz = wrz * inv;
      }
    }
  } else {
    hist.rt_x = hist.rt_y = hist.rt_z = 0.0;
  }

  return out;
}

} // namespace dem
