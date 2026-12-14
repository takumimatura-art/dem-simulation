#include "dem/mesh_bvh.hpp"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstring>
#include <fstream>
#include <sstream>
#include <stdexcept>
#include <unordered_map>

namespace dem {

namespace {

inline void transform_cad_point(double& x, double& y, double& z,
                                double scale, bool z_up_to_y_up) {
  const double sx = x * scale;
  const double sy = y * scale;
  const double sz = z * scale;
  if (z_up_to_y_up) {
    // Rotate -90 deg about X: (x, z, -y)
    x = sx;
    y = sz;
    z = -sy;
  } else {
    x = sx;
    y = sy;
    z = sz;
  }
}

float read_f32_le(const uint8_t* p) {
  float v = 0.0f;
  std::memcpy(&v, p, sizeof(float));
  return v;
}

uint32_t read_u32_le(const uint8_t* p) {
  return static_cast<uint32_t>(p[0]) |
         (static_cast<uint32_t>(p[1]) << 8U) |
         (static_cast<uint32_t>(p[2]) << 16U) |
         (static_cast<uint32_t>(p[3]) << 24U);
}

bool looks_like_ascii_stl(const std::vector<uint8_t>& buf) {
  if (buf.size() < 6) return false;
  // Compare header trimmed
  std::string head(reinterpret_cast<const char*>(buf.data()),
                   std::min<size_t>(buf.size(), 256));
  for (char& ch : head) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
  if (head.find("solid") == std::string::npos) return false;
  // Binary STLs sometimes start with "solid ", so verify expected binary byte size doesn't match
  if (buf.size() >= 84) {
    const uint32_t tri_count = read_u32_le(buf.data() + 80);
    const size_t expected_bin_size = 84ULL + static_cast<size_t>(tri_count) * 50ULL;
    if (tri_count > 0 && expected_bin_size == buf.size()) {
      return false;
    }
  }
  return head.find("facet") != std::string::npos || head.find("vertex") != std::string::npos;
}

struct QuantVertKey {
  int64_t x, y, z;
  bool operator==(const QuantVertKey& o) const noexcept {
    return x == o.x && y == o.y && z == o.z;
  }
};

struct QuantVertHash {
  size_t operator()(const QuantVertKey& k) const noexcept {
    uint64_t h = static_cast<uint64_t>(k.x) * 0x9e3779b97f4a7c15ULL;
    h ^= static_cast<uint64_t>(k.y) * 0xbf58476d1ce4e5b9ULL;
    h ^= static_cast<uint64_t>(k.z) * 0x94d049bb133111ebULL;
    h ^= (h >> 30);
    return static_cast<size_t>(h);
  }
};

bool ray_intersects_aabb(double ox, double oy, double oz,
                         double inv_dx, double inv_dy, double inv_dz,
                         double min_x, double max_x,
                         double min_y, double max_y,
                         double min_z, double max_z) noexcept {
  const double tx1 = (min_x - ox) * inv_dx;
  const double tx2 = (max_x - ox) * inv_dx;
  double tmin = std::min(tx1, tx2);
  double tmax = std::max(tx1, tx2);

  const double ty1 = (min_y - oy) * inv_dy;
  const double ty2 = (max_y - oy) * inv_dy;
  tmin = std::max(tmin, std::min(ty1, ty2));
  tmax = std::min(tmax, std::max(ty1, ty2));

  const double tz1 = (min_z - oz) * inv_dz;
  const double tz2 = (max_z - oz) * inv_dz;
  tmin = std::max(tmin, std::min(tz1, tz2));
  tmax = std::min(tmax, std::max(tz1, tz2));

  return tmax >= std::max(0.0, tmin);
}

bool ray_intersects_tri(double ox, double oy, double oz,
                        double dx, double dy, double dz,
                        const double* v) noexcept {
  constexpr double EPS = 1e-12;
  const double e1x = v[3] - v[0], e1y = v[4] - v[1], e1z = v[5] - v[2];
  const double e2x = v[6] - v[0], e2y = v[7] - v[1], e2z = v[8] - v[2];
  const double px = dy * e2z - dz * e2y;
  const double py = dz * e2x - dx * e2z;
  const double pz = dx * e2y - dy * e2x;
  const double det = e1x * px + e1y * py + e1z * pz;
  if (std::abs(det) < EPS) return false;
  const double inv_det = 1.0 / det;
  const double tx = ox - v[0], ty = oy - v[1], tz = oz - v[2];
  const double u = (tx * px + ty * py + tz * pz) * inv_det;
  if (u < 0.0 || u > 1.0) return false;
  const double qx = ty * e1z - tz * e1y;
  const double qy = tz * e1x - tx * e1z;
  const double qz = tx * e1y - ty * e1x;
  const double w = (dx * qx + dy * qy + dz * qz) * inv_det;
  if (w < 0.0 || u + w > 1.0) return false;
  const double t = (e2x * qx + e2y * qy + e2z * qz) * inv_det;
  return t > 1e-9;
}

} // namespace

MeshPart3D load_stl(const std::string& path,
                    const std::string& name,
                    bool is_stationary,
                    double scale,
                    bool z_up_to_y_up,
                    int material_id) {
  std::ifstream ifs(path, std::ios::binary | std::ios::ate);
  if (!ifs) {
    throw std::runtime_error("Failed to open STL file: " + path);
  }
  const std::streamsize size = ifs.tellg();
  if (size <= 0) {
    throw std::runtime_error("Empty STL file: " + path);
  }
  ifs.seekg(0, std::ios::beg);
  std::vector<uint8_t> buf(static_cast<size_t>(size));
  if (!ifs.read(reinterpret_cast<char*>(buf.data()), size)) {
    throw std::runtime_error("Failed to read STL file: " + path);
  }

  MeshPart3D part;
  part.name = name.empty() ? path : name;
  part.is_stationary = is_stationary;
  part.material_id = material_id;

  if (looks_like_ascii_stl(buf)) {
    std::string text(reinterpret_cast<const char*>(buf.data()), buf.size());
    std::istringstream iss(text);
    std::string tok;
    double tri_buf[9]{};
    int v_idx = 0;
    while (iss >> tok) {
      if (tok == "vertex") {
        double vx = 0.0, vy = 0.0, vz = 0.0;
        if (iss >> vx >> vy >> vz) {
          transform_cad_point(vx, vy, vz, scale, z_up_to_y_up);
          tri_buf[v_idx * 3 + 0] = vx;
          tri_buf[v_idx * 3 + 1] = vy;
          tri_buf[v_idx * 3 + 2] = vz;
          ++v_idx;
          if (v_idx == 3) {
            part.vertices.insert(part.vertices.end(), tri_buf, tri_buf + 9);
            v_idx = 0;
          }
        }
      }
    }
  } else {
    if (buf.size() < 84) {
      throw std::runtime_error("Invalid binary STL header: " + path);
    }
    const uint32_t tri_count = read_u32_le(buf.data() + 80);
    const size_t available = (buf.size() - 84) / 50;
    const size_t count = std::min<size_t>(tri_count, available);
    part.vertices.reserve(count * 9);
    for (size_t t = 0; t < count; ++t) {
      const uint8_t* rec = buf.data() + 84 + t * 50;
      for (int v = 0; v < 3; ++v) {
        const uint8_t* vp = rec + 12 + v * 12;
        double vx = static_cast<double>(read_f32_le(vp + 0));
        double vy = static_cast<double>(read_f32_le(vp + 4));
        double vz = static_cast<double>(read_f32_le(vp + 8));
        transform_cad_point(vx, vy, vz, scale, z_up_to_y_up);
        part.vertices.push_back(vx);
        part.vertices.push_back(vy);
        part.vertices.push_back(vz);
      }
    }
  }
  return part;
}

DomainBounds3D compute_mesh_bounds(const std::vector<MeshPart3D>& parts) {
  DomainBounds3D b;
  b.min_x = b.min_y = b.min_z = 1e30;
  b.max_x = b.max_y = b.max_z = -1e30;
  bool any = false;
  for (const auto& part : parts) {
    for (size_t i = 0; i + 2 < part.vertices.size(); i += 3) {
      any = true;
      b.min_x = std::min(b.min_x, part.vertices[i]);
      b.max_x = std::max(b.max_x, part.vertices[i]);
      b.min_y = std::min(b.min_y, part.vertices[i + 1]);
      b.max_y = std::max(b.max_y, part.vertices[i + 1]);
      b.min_z = std::min(b.min_z, part.vertices[i + 2]);
      b.max_z = std::max(b.max_z, part.vertices[i + 2]);
    }
  }
  if (!any) {
    return DomainBounds3D{};
  }
  return b;
}

void MeshBVH::clear() {
  total_tris_ = 0;
  moving_tri_count_ = 0;
  moving_root_ = -1;
  static_root_ = -1;
  max_radius_ = rot_radius_x_ = rot_radius_y_ = rot_radius_z_ = 0.0;
  tri_verts_.clear();
  tri_normals_.clear();
  tri_min_x_.clear();
  tri_max_x_.clear();
  tri_min_y_.clear();
  tri_max_y_.clear();
  tri_min_z_.clear();
  tri_max_z_.clear();
  tri_vids_.clear();
  tri_eids_.clear();
  tri_material_ids_.clear();
  bvh_min_x_.clear();
  bvh_max_x_.clear();
  bvh_min_y_.clear();
  bvh_max_y_.clear();
  bvh_min_z_.clear();
  bvh_max_z_.clear();
  bvh_left_.clear();
  bvh_right_.clear();
  bvh_tri_start_.clear();
  bvh_tri_count_.clear();
}

void MeshBVH::build(const std::vector<MeshPart3D>& parts) {
  clear();

  int moving_tris = 0;
  int static_tris = 0;
  for (const auto& p : parts) {
    const int tc = static_cast<int>(p.vertices.size() / 9);
    if (p.is_stationary) static_tris += tc;
    else moving_tris += tc;
  }
  total_tris_ = moving_tris + static_tris;
  if (total_tris_ == 0) return;

  moving_tri_count_ = moving_tris;

  std::vector<double> raw_verts(static_cast<size_t>(total_tris_) * 9);
  std::vector<double> raw_normals(static_cast<size_t>(total_tris_) * 3);
  std::vector<double> raw_min_x(total_tris_), raw_max_x(total_tris_);
  std::vector<double> raw_min_y(total_tris_), raw_max_y(total_tris_);
  std::vector<double> raw_min_z(total_tris_), raw_max_z(total_tris_);
  std::vector<double> cent_x(total_tris_), cent_y(total_tris_), cent_z(total_tris_);
  std::vector<int> raw_material_ids(total_tris_, 0);
  std::vector<int> tri_order(total_tris_);

  int moving_cursor = 0;
  int static_cursor = moving_tris;
  double max_r_sq = 0.0, max_rx_sq = 0.0, max_ry_sq = 0.0, max_rz_sq = 0.0;

  for (const auto& p : parts) {
    const int tc = static_cast<int>(p.vertices.size() / 9);
    for (int t = 0; t < tc; ++t) {
      const int idx = p.is_stationary ? static_cursor++ : moving_cursor++;
      tri_order[idx] = idx;
      raw_material_ids[idx] = p.material_id;
      const size_t src = static_cast<size_t>(t) * 9;
      const size_t dst = static_cast<size_t>(idx) * 9;
      for (int k = 0; k < 9; ++k) {
        raw_verts[dst + k] = p.vertices[src + k];
      }

      const double ax = raw_verts[dst + 0], ay = raw_verts[dst + 1], az = raw_verts[dst + 2];
      const double bx = raw_verts[dst + 3], by = raw_verts[dst + 4], bz = raw_verts[dst + 5];
      const double cx = raw_verts[dst + 6], cy = raw_verts[dst + 7], cz = raw_verts[dst + 8];

      const double e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const double e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      double nx = e1y * e2z - e1z * e2y;
      double ny = e1z * e2x - e1x * e2z;
      double nz = e1x * e2y - e1y * e2x;
      const double nlen = std::sqrt(nx * nx + ny * ny + nz * nz);
      if (nlen > 1e-12) {
        nx /= nlen;
        ny /= nlen;
        nz /= nlen;
      } else {
        nx = 0.0;
        ny = 1.0;
        nz = 0.0;
      }
      raw_normals[idx * 3 + 0] = nx;
      raw_normals[idx * 3 + 1] = ny;
      raw_normals[idx * 3 + 2] = nz;

      raw_min_x[idx] = std::min({ax, bx, cx});
      raw_max_x[idx] = std::max({ax, bx, cx});
      raw_min_y[idx] = std::min({ay, by, cy});
      raw_max_y[idx] = std::max({ay, by, cy});
      raw_min_z[idx] = std::min({az, bz, cz});
      raw_max_z[idx] = std::max({az, bz, cz});

      cent_x[idx] = (ax + bx + cx) / 3.0;
      cent_y[idx] = (ay + by + cy) / 3.0;
      cent_z[idx] = (az + bz + cz) / 3.0;

      const double vx[3] = {ax, bx, cx};
      const double vy[3] = {ay, by, cy};
      const double vz[3] = {az, bz, cz};
      for (int vi = 0; vi < 3; ++vi) {
        max_r_sq = std::max(max_r_sq, vx[vi] * vx[vi] + vy[vi] * vy[vi] + vz[vi] * vz[vi]);
        if (!p.is_stationary) {
          max_rx_sq = std::max(max_rx_sq, vy[vi] * vy[vi] + vz[vi] * vz[vi]);
          max_ry_sq = std::max(max_ry_sq, vx[vi] * vx[vi] + vz[vi] * vz[vi]);
          max_rz_sq = std::max(max_rz_sq, vx[vi] * vx[vi] + vy[vi] * vy[vi]);
        }
      }
    }
  }

  max_radius_ = std::sqrt(max_r_sq);
  rot_radius_x_ = std::sqrt(max_rx_sq);
  rot_radius_y_ = std::sqrt(max_ry_sq);
  rot_radius_z_ = std::sqrt(max_rz_sq);

  std::vector<int> sorted_tris;
  sorted_tris.reserve(total_tris_);

  if (moving_tris > 0) {
    moving_root_ = build_subtree(
        tri_order, raw_min_x, raw_max_x, raw_min_y, raw_max_y, raw_min_z, raw_max_z,
        cent_x, cent_y, cent_z, 0, moving_tris, sorted_tris);
  }
  if (static_tris > 0) {
    static_root_ = build_subtree(
        tri_order, raw_min_x, raw_max_x, raw_min_y, raw_max_y, raw_min_z, raw_max_z,
        cent_x, cent_y, cent_z, moving_tris, total_tris_, sorted_tris);
  }

  tri_verts_.resize(static_cast<size_t>(total_tris_) * 9);
  tri_normals_.resize(static_cast<size_t>(total_tris_) * 3);
  tri_min_x_.resize(total_tris_);
  tri_max_x_.resize(total_tris_);
  tri_min_y_.resize(total_tris_);
  tri_max_y_.resize(total_tris_);
  tri_min_z_.resize(total_tris_);
  tri_max_z_.resize(total_tris_);
  tri_material_ids_.resize(total_tris_, 0);

  for (int i = 0; i < total_tris_; ++i) {
    const int src_tri = sorted_tris[i];
    for (int k = 0; k < 9; ++k) {
      tri_verts_[static_cast<size_t>(i) * 9 + k] =
          raw_verts[static_cast<size_t>(src_tri) * 9 + k];
    }
    for (int k = 0; k < 3; ++k) {
      tri_normals_[i * 3 + k] = raw_normals[src_tri * 3 + k];
    }
    tri_min_x_[i] = raw_min_x[src_tri];
    tri_max_x_[i] = raw_max_x[src_tri];
    tri_min_y_[i] = raw_min_y[src_tri];
    tri_max_y_[i] = raw_max_y[src_tri];
    tri_min_z_[i] = raw_min_z[src_tri];
    tri_max_z_[i] = raw_max_z[src_tri];
    tri_material_ids_[i] = raw_material_ids[src_tri];
  }

  // Topology welding separately for moving [0..moving_tri_count_) and static [moving_tri_count_..total_tris_)
  // triangles at 1e-7 m resolution so adjacent edges/vertices share exact deterministic integer IDs.
  tri_vids_.assign(static_cast<size_t>(total_tris_) * 3, 0U);
  tri_eids_.assign(static_cast<size_t>(total_tris_) * 3, 0U);

  auto weld_group = [&](int start_tri, int end_tri) {
    if (start_tri >= end_tri) return;
    std::unordered_map<QuantVertKey, uint32_t, QuantVertHash> vert_map;
    std::unordered_map<uint64_t, uint32_t> edge_map;
    const size_t n_tris = static_cast<size_t>(end_tri - start_tri);
    vert_map.reserve(n_tris * 2);
    edge_map.reserve(n_tris * 3);
    uint32_t next_vid = 0;
    uint32_t next_eid = 0;

    auto get_vid = [&](double x, double y, double z) -> uint32_t {
      const QuantVertKey key{
          static_cast<int64_t>(std::llround(x * 1e7)),
          static_cast<int64_t>(std::llround(y * 1e7)),
          static_cast<int64_t>(std::llround(z * 1e7)),
      };
      auto [it, inserted] = vert_map.emplace(key, next_vid);
      if (inserted) ++next_vid;
      return it->second;
    };

    auto get_eid = [&](uint32_t a, uint32_t b) -> uint32_t {
      const uint32_t lo = std::min(a, b);
      const uint32_t hi = std::max(a, b);
      const uint64_t key = (static_cast<uint64_t>(lo) << 32) | static_cast<uint64_t>(hi);
      auto [it, inserted] = edge_map.emplace(key, next_eid);
      if (inserted) ++next_eid;
      return it->second;
    };

    for (int t = start_tri; t < end_tri; ++t) {
      const size_t vb = static_cast<size_t>(t) * 9;
      const uint32_t v0 = get_vid(tri_verts_[vb + 0], tri_verts_[vb + 1], tri_verts_[vb + 2]);
      const uint32_t v1 = get_vid(tri_verts_[vb + 3], tri_verts_[vb + 4], tri_verts_[vb + 5]);
      const uint32_t v2 = get_vid(tri_verts_[vb + 6], tri_verts_[vb + 7], tri_verts_[vb + 8]);
      const size_t tb = static_cast<size_t>(t) * 3;
      tri_vids_[tb + 0] = v0;
      tri_vids_[tb + 1] = v1;
      tri_vids_[tb + 2] = v2;
      tri_eids_[tb + 0] = get_eid(v0, v1); // Edge AB
      tri_eids_[tb + 1] = get_eid(v0, v2); // Edge AC
      tri_eids_[tb + 2] = get_eid(v1, v2); // Edge BC
    }
  };

  weld_group(0, moving_tri_count_);
  weld_group(moving_tri_count_, total_tris_);
}

int MeshBVH::build_subtree(
    std::vector<int>& tri_order,
    const std::vector<double>& raw_min_x, const std::vector<double>& raw_max_x,
    const std::vector<double>& raw_min_y, const std::vector<double>& raw_max_y,
    const std::vector<double>& raw_min_z, const std::vector<double>& raw_max_z,
    const std::vector<double>& cent_x, const std::vector<double>& cent_y,
    const std::vector<double>& cent_z,
    int start, int end,
    std::vector<int>& out_sorted_tris) {
  const int node_idx = static_cast<int>(bvh_left_.size());
  double minx = 1e30, maxx = -1e30;
  double miny = 1e30, maxy = -1e30;
  double minz = 1e30, maxz = -1e30;
  for (int i = start; i < end; ++i) {
    const int ti = tri_order[i];
    minx = std::min(minx, raw_min_x[ti]);
    maxx = std::max(maxx, raw_max_x[ti]);
    miny = std::min(miny, raw_min_y[ti]);
    maxy = std::max(maxy, raw_max_y[ti]);
    minz = std::min(minz, raw_min_z[ti]);
    maxz = std::max(maxz, raw_max_z[ti]);
  }
  bvh_min_x_.push_back(minx);
  bvh_max_x_.push_back(maxx);
  bvh_min_y_.push_back(miny);
  bvh_max_y_.push_back(maxy);
  bvh_min_z_.push_back(minz);
  bvh_max_z_.push_back(maxz);
  bvh_left_.push_back(-1);
  bvh_right_.push_back(-1);
  bvh_tri_start_.push_back(0);
  bvh_tri_count_.push_back(0);

  const int count = end - start;
  constexpr int BVH_LEAF_SIZE = 4;
  if (count <= BVH_LEAF_SIZE) {
    bvh_tri_start_[node_idx] = static_cast<int>(out_sorted_tris.size());
    bvh_tri_count_[node_idx] = count;
    for (int i = start; i < end; ++i) {
      out_sorted_tris.push_back(tri_order[i]);
    }
    return node_idx;
  }

  const double sx = maxx - minx;
  const double sy = maxy - miny;
  const double sz = maxz - minz;
  const int axis = (sx >= sy && sx >= sz) ? 0 : (sy >= sz ? 1 : 2);
  const auto& cent_arr = (axis == 0) ? cent_x : (axis == 1 ? cent_y : cent_z);

  const int mid = start + count / 2;
  std::nth_element(tri_order.begin() + start,
                   tri_order.begin() + mid,
                   tri_order.begin() + end,
                   [&](int a, int b) { return cent_arr[a] < cent_arr[b]; });

  const int left_idx = build_subtree(
      tri_order, raw_min_x, raw_max_x, raw_min_y, raw_max_y, raw_min_z, raw_max_z,
      cent_x, cent_y, cent_z, start, mid, out_sorted_tris);
  const int right_idx = build_subtree(
      tri_order, raw_min_x, raw_max_x, raw_min_y, raw_max_y, raw_min_z, raw_max_z,
      cent_x, cent_y, cent_z, mid, end, out_sorted_tris);
  bvh_left_[node_idx] = left_idx;
  bvh_right_[node_idx] = right_idx;
  return node_idx;
}

TriClosestPoint MeshBVH::closest_point_on_tri(double px, double py, double pz, int tri_idx) const noexcept {
  const size_t b = static_cast<size_t>(tri_idx) * 9;
  const double ax = tri_verts_[b + 0], ay = tri_verts_[b + 1], az = tri_verts_[b + 2];
  const double bx = tri_verts_[b + 3], by = tri_verts_[b + 4], bz = tri_verts_[b + 5];
  const double cx = tri_verts_[b + 6], cy = tri_verts_[b + 7], cz = tri_verts_[b + 8];

  const size_t tb = static_cast<size_t>(tri_idx) * 3;
  const uint64_t group_bit = (tri_idx >= moving_tri_count_) ? (1ULL << 62) : 0ULL;
  auto vert_fid = [&](int vi) noexcept -> uint64_t {
    return group_bit | (1ULL << 60) | static_cast<uint64_t>(tri_vids_[tb + vi]);
  };
  auto edge_fid = [&](int ei) noexcept -> uint64_t {
    return group_bit | (2ULL << 60) | static_cast<uint64_t>(tri_eids_[tb + ei]);
  };
  const uint64_t face_fid = group_bit | (3ULL << 60) | static_cast<uint64_t>(tri_idx);

  const double abx = bx - ax, aby = by - ay, abz = bz - az;
  const double acx = cx - ax, acy = cy - ay, acz = cz - az;
  const double apx = px - ax, apy = py - ay, apz = pz - az;

  const double d1 = abx * apx + aby * apy + abz * apz;
  const double d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0.0 && d2 <= 0.0) {
    return {ax, ay, az, TriFeatureKind::Vertex, vert_fid(0)};
  }

  const double bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const double d3 = abx * bpx + aby * bpy + abz * bpz;
  const double d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0.0 && d4 <= d3) {
    return {bx, by, bz, TriFeatureKind::Vertex, vert_fid(1)};
  }

  const double vc = d1 * d4 - d3 * d2;
  if (vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0) {
    const double v = d1 / (d1 - d3);
    if (v <= 1e-12) return {ax, ay, az, TriFeatureKind::Vertex, vert_fid(0)};
    if (v >= 1.0 - 1e-12) return {bx, by, bz, TriFeatureKind::Vertex, vert_fid(1)};
    return {ax + v * abx, ay + v * aby, az + v * abz, TriFeatureKind::Edge, edge_fid(0)};
  }

  const double cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const double d5 = abx * cpx + aby * cpy + abz * cpz;
  const double d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0.0 && d5 <= d6) {
    return {cx, cy, cz, TriFeatureKind::Vertex, vert_fid(2)};
  }

  const double vb = d5 * d2 - d1 * d6;
  if (vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0) {
    const double w = d2 / (d2 - d6);
    if (w <= 1e-12) return {ax, ay, az, TriFeatureKind::Vertex, vert_fid(0)};
    if (w >= 1.0 - 1e-12) return {cx, cy, cz, TriFeatureKind::Vertex, vert_fid(2)};
    return {ax + w * acx, ay + w * acy, az + w * acz, TriFeatureKind::Edge, edge_fid(1)};
  }

  const double va = d3 * d6 - d5 * d4;
  if (va <= 0.0 && (d4 - d3) >= 0.0 && (d5 - d6) >= 0.0) {
    const double w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    if (w <= 1e-12) return {bx, by, bz, TriFeatureKind::Vertex, vert_fid(1)};
    if (w >= 1.0 - 1e-12) return {cx, cy, cz, TriFeatureKind::Vertex, vert_fid(2)};
    return {bx + w * (cx - bx), by + w * (cy - by), bz + w * (cz - bz), TriFeatureKind::Edge, edge_fid(2)};
  }

  const double denom = 1.0 / (va + vb + vc);
  const double v = vb * denom;
  const double w = vc * denom;
  return {ax + abx * v + acx * w,
          ay + aby * v + acy * w,
          az + abz * v + acz * w,
          TriFeatureKind::Face,
          face_fid};
}

double MeshBVH::min_distance_sq_in_root(
    int root, double px, double py, double pz, double max_search_radius) const noexcept {
  double best_sq = max_search_radius * max_search_radius;
  if (root < 0) return best_sq;
  const double r = max_search_radius;
  query_aabb(root, px - r, px + r, py - r, py + r, pz - r, pz + r, [&](int tri) {
    const TriClosestPoint cp = closest_point_on_tri(px, py, pz, tri);
    const double dx = px - cp.x, dy = py - cp.y, dz = pz - cp.z;
    const double dsq = dx * dx + dy * dy + dz * dz;
    if (dsq < best_sq) best_sq = dsq;
  });
  return best_sq;
}

double MeshBVH::min_distance_sq(double px, double py, double pz, double max_search_radius) const noexcept {
  const double d_mov = min_distance_sq_in_root(moving_root_, px, py, pz, max_search_radius);
  const double d_stat = min_distance_sq_in_root(static_root_, px, py, pz, max_search_radius);
  return std::min(d_mov, d_stat);
}

bool MeshBVH::is_point_enclosed(double px, double py, double pz) const noexcept {
  if (empty()) return false;

  // 6 slightly tilted +/- axis rays avoid hitting exact triangle grid seams
  static constexpr double DIRS[6][3] = {
      {1.0, 0.0137, 0.0211},  {-1.0, -0.0173, 0.0191},
      {0.0193, 1.0, 0.0149},  {-0.0157, -1.0, -0.0223},
      {0.0163, -0.0207, 1.0}, {-0.0181, 0.0143, -1.0},
  };

  auto count_hits = [&](int root, double dx, double dy, double dz) -> int {
    if (root < 0) return 0;
    const double inv_dx = 1.0 / dx;
    const double inv_dy = 1.0 / dy;
    const double inv_dz = 1.0 / dz;
    int hits = 0;
    int stack[256];
    int sp = 0;
    stack[sp++] = root;
    while (sp > 0) {
      const int node = stack[--sp];
      if (!ray_intersects_aabb(px, py, pz, inv_dx, inv_dy, inv_dz,
                               bvh_min_x_[node], bvh_max_x_[node],
                               bvh_min_y_[node], bvh_max_y_[node],
                               bvh_min_z_[node], bvh_max_z_[node])) {
        continue;
      }
      const int tri_cnt = bvh_tri_count_[node];
      if (tri_cnt > 0) {
        const int start = bvh_tri_start_[node];
        for (int t = 0; t < tri_cnt; ++t) {
          const int tri = start + t;
          if (ray_intersects_aabb(px, py, pz, inv_dx, inv_dy, inv_dz,
                                  tri_min_x_[tri], tri_max_x_[tri],
                                  tri_min_y_[tri], tri_max_y_[tri],
                                  tri_min_z_[tri], tri_max_z_[tri])) {
            if (ray_intersects_tri(px, py, pz, dx, dy, dz,
                                   &tri_verts_[static_cast<size_t>(tri) * 9])) {
              ++hits;
            }
          }
        }
      } else {
        const int left = bvh_left_[node];
        const int right = bvh_right_[node];
        if (left >= 0 && sp < 256) stack[sp++] = left;
        if (right >= 0 && sp < 256) stack[sp++] = right;
      }
    }
    return hits;
  };

  int ray_hits[6]{};
  int odd_rays = 0;
  for (int d = 0; d < 6; ++d) {
    const double len = std::sqrt(DIRS[d][0] * DIRS[d][0] + DIRS[d][1] * DIRS[d][1] + DIRS[d][2] * DIRS[d][2]);
    const double dx = DIRS[d][0] / len;
    const double dy = DIRS[d][1] / len;
    const double dz = DIRS[d][2] / len;
    const int h = count_hits(moving_root_, dx, dy, dz) + count_hits(static_root_, dx, dy, dz);
    ray_hits[d] = h;
    if ((h & 1) != 0) ++odd_rays;
  }

  if (odd_rays >= 4) return true;
  int enclosed_axes = 0;
  for (int a = 0; a < 3; ++a) {
    if (ray_hits[2 * a] > 0 && ray_hits[2 * a + 1] > 0) ++enclosed_axes;
  }
  return enclosed_axes >= 2;
}

} // namespace dem
