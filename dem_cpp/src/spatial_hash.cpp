#include "dem/spatial_hash.hpp"

#include <algorithm>
#include <cmath>

namespace dem {

SpatialHash::SpatialHash(double cell_size, int max_particles) {
  set_cell_size(cell_size);
  resize(max_particles);
}

void SpatialHash::resize(int max_particles) {
  const int safe_cap = std::max(1, max_particles);
  uint32_t size = 16384U;
  const uint32_t min_size = static_cast<uint32_t>(safe_cap) * 2U;
  while (size < min_size) {
    size <<= 1U;
  }
  table_size_ = size;
  table_mask_ = size - 1U;
  buckets_.assign(table_size_, -1);
  next_.assign(safe_cap, -1);
  cell_x_.assign(safe_cap, 0);
  cell_y_.assign(safe_cap, 0);
  cell_z_.assign(safe_cap, 0);
}

void SpatialHash::set_cell_size(double cell_size) {
  const double safe = cell_size > 1e-6 ? cell_size : 0.01;
  cell_size_ = safe;
  inv_cell_size_ = 1.0 / safe;
}

void SpatialHash::clear() {
  std::fill(buckets_.begin(), buckets_.end(), -1);
}

int32_t SpatialHash::floor_cell(double v) const noexcept {
  return static_cast<int32_t>(std::floor(v * inv_cell_size_));
}

void SpatialHash::insert(int index, double x, double y, double z) {
  if (index < 0 || index >= static_cast<int>(next_.size())) {
    return;
  }
  const int32_t cx = floor_cell(x);
  const int32_t cy = floor_cell(y);
  const int32_t cz = floor_cell(z);
  cell_x_[index] = cx;
  cell_y_[index] = cy;
  cell_z_[index] = cz;

  const uint32_t h =
      ((static_cast<uint32_t>(cx) * 73856093U) ^
       (static_cast<uint32_t>(cy) * 19349663U) ^
       (static_cast<uint32_t>(cz) * 83492791U)) &
      table_mask_;
  next_[index] = buckets_[h];
  buckets_[h] = index;
}

void SpatialHash::rebuild(const double* x, const double* y, const double* z, int count) {
  if (count > static_cast<int>(next_.size())) {
    resize(count * 2);
  }
  clear();
  for (int i = count - 1; i >= 0; --i) {
    insert(i, x[i], y[i], z[i]);
  }
}

} // namespace dem
