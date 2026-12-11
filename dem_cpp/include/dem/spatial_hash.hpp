#pragma once

#include <cstdint>
#include <functional>
#include <vector>

namespace dem {

/**
 * Zero-allocation-per-step 3D Spatial Hash Grid in 64-bit coordinates.
 * Uses open-chaining via `buckets_` + `next_` and stores exact integer 3D cell coordinates
 * so neighborhood queries have zero false positives from hash collisions.
 */
class SpatialHash {
public:
  explicit SpatialHash(double cell_size = 0.02, int max_particles = 32768);

  void resize(int max_particles);
  void set_cell_size(double cell_size);
  double cell_size() const noexcept { return cell_size_; }

  void clear();
  void insert(int index, double x, double y, double z);
  void rebuild(const double* x, const double* y, const double* z, int count);

  template <typename Callback>
  void query_neighbors(double x, double y, double z, Callback&& cb) const {
    const int32_t cx = floor_cell(x);
    const int32_t cy = floor_cell(y);
    const int32_t cz = floor_cell(z);

    for (int32_t dz = -1; dz <= 1; ++dz) {
      const int32_t nz = cz + dz;
      const uint32_t hz = static_cast<uint32_t>(nz) * 83492791U;
      for (int32_t dy = -1; dy <= 1; ++dy) {
        const int32_t ny = cy + dy;
        const uint32_t hyz = (static_cast<uint32_t>(ny) * 19349663U) ^ hz;
        for (int32_t dx = -1; dx <= 1; ++dx) {
          const int32_t nx = cx + dx;
          const uint32_t h = ((static_cast<uint32_t>(nx) * 73856093U) ^ hyz) & table_mask_;
          int32_t idx = buckets_[h];
          while (idx != -1) {
            if (cell_x_[idx] == nx && cell_y_[idx] == ny && cell_z_[idx] == nz) {
              cb(idx);
            }
            idx = next_[idx];
          }
        }
      }
    }
  }

  template <typename Callback>
  void for_each_candidate_pair_for_particle(int i, Callback&& cb) const {
    const int32_t cx = cell_x_[i];
    const int32_t cy = cell_y_[i];
    const int32_t cz = cell_z_[i];
    const uint32_t hx0 = static_cast<uint32_t>(cx) * 73856093U;
    const uint32_t hy0 = static_cast<uint32_t>(cy) * 19349663U;
    const uint32_t hz0 = static_cast<uint32_t>(cz) * 83492791U;

    // 1. Same cell (0,0,0): emit j > i
    {
      const uint32_t h = (hx0 ^ hy0 ^ hz0) & table_mask_;
      int32_t j = buckets_[h];
      while (j != -1) {
        if (j > i && cell_x_[j] == cx && cell_y_[j] == cy && cell_z_[j] == cz) {
          cb(i, j);
        }
        j = next_[j];
      }
    }

    // 2. Forward 13 half-space offsets
    const int32_t nx1 = cx + 1;
    const uint32_t hx1 = static_cast<uint32_t>(nx1) * 73856093U;
    for (int32_t dy = -1; dy <= 1; ++dy) {
      const int32_t ny = cy + dy;
      const uint32_t hxy = hx1 ^ (static_cast<uint32_t>(ny) * 19349663U);
      for (int32_t dz = -1; dz <= 1; ++dz) {
        const int32_t nz = cz + dz;
        const uint32_t h = (hxy ^ (static_cast<uint32_t>(nz) * 83492791U)) & table_mask_;
        int32_t j = buckets_[h];
        while (j != -1) {
          if (cell_x_[j] == nx1 && cell_y_[j] == ny && cell_z_[j] == nz) {
            if (i < j) cb(i, j);
            else cb(j, i);
          }
          j = next_[j];
        }
      }
    }

    const int32_t ny1 = cy + 1;
    const uint32_t hx0y1 = hx0 ^ (static_cast<uint32_t>(ny1) * 19349663U);
    for (int32_t dz = -1; dz <= 1; ++dz) {
      const int32_t nz = cz + dz;
      const uint32_t h = (hx0y1 ^ (static_cast<uint32_t>(nz) * 83492791U)) & table_mask_;
      int32_t j = buckets_[h];
      while (j != -1) {
        if (cell_x_[j] == cx && cell_y_[j] == ny1 && cell_z_[j] == nz) {
          if (i < j) cb(i, j);
          else cb(j, i);
        }
        j = next_[j];
      }
    }

    {
      const int32_t nz1 = cz + 1;
      const uint32_t h = (hx0 ^ hy0 ^ (static_cast<uint32_t>(nz1) * 83492791U)) & table_mask_;
      int32_t j = buckets_[h];
      while (j != -1) {
        if (cell_x_[j] == cx && cell_y_[j] == cy && cell_z_[j] == nz1) {
          if (i < j) cb(i, j);
          else cb(j, i);
        }
        j = next_[j];
      }
    }
  }

  template <typename Callback>
  void for_each_candidate_pair(const double* x, const double* y, const double* z,
                               int count, Callback&& cb) {
    rebuild(x, y, z, count);
    for (int i = 0; i < count; ++i) {
      for_each_candidate_pair_for_particle(i, cb);
    }
  }

private:
  int32_t floor_cell(double v) const noexcept;

  double cell_size_ = 0.02;
  double inv_cell_size_ = 50.0;
  uint32_t table_size_ = 16384;
  uint32_t table_mask_ = 16383;
  std::vector<int32_t> buckets_;
  std::vector<int32_t> next_;
  std::vector<int32_t> cell_x_;
  std::vector<int32_t> cell_y_;
  std::vector<int32_t> cell_z_;
};

} // namespace dem
