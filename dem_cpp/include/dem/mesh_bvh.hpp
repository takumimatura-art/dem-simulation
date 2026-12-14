#pragma once

#include "dem/types.hpp"

#include <cstdint>
#include <string>
#include <vector>

namespace dem {

enum class TriFeatureKind : uint8_t {
  Face = 0,
  Edge = 1,
  Vertex = 2,
};

struct TriClosestPoint {
  double x = 0.0;
  double y = 0.0;
  double z = 0.0;
  TriFeatureKind feature = TriFeatureKind::Face;
  uint64_t feature_id = 0;
};

/**
 * Loads an ASCII or binary STL file into a MeshPart3D, optionally scaling coordinates (e.g. 0.001 for mm -> m)
 * and rotating Z-up CAD coordinates to Y-up solver coordinates if requested.
 */
MeshPart3D load_stl(const std::string& path,
                    const std::string& name = "",
                    bool is_stationary = false,
                    double scale = 1.0,
                    bool z_up_to_y_up = false,
                    int material_id = 0);

DomainBounds3D compute_mesh_bounds(const std::vector<MeshPart3D>& parts);

/**
 * Dual AABB BVH for triangulated boundaries separating moving (rotating/vibrating)
 * triangles [0 .. moving_tri_count) from stationary triangles [moving_tri_count .. total_tris).
 */
class MeshBVH {
public:
  void build(const std::vector<MeshPart3D>& parts);
  void clear();

  bool empty() const noexcept { return total_tris_ == 0; }
  int total_tris() const noexcept { return total_tris_; }
  int moving_tri_count() const noexcept { return moving_tri_count_; }
  int static_tri_count() const noexcept { return total_tris_ - moving_tri_count_; }
  int moving_root() const noexcept { return moving_root_; }
  int static_root() const noexcept { return static_root_; }

  double max_radius() const noexcept { return max_radius_; }
  double rot_radius_x() const noexcept { return rot_radius_x_; }
  double rot_radius_y() const noexcept { return rot_radius_y_; }
  double rot_radius_z() const noexcept { return rot_radius_z_; }

  const std::vector<double>& tri_verts() const noexcept { return tri_verts_; }
  const std::vector<double>& tri_normals() const noexcept { return tri_normals_; }
  const std::vector<double>& tri_min_x() const noexcept { return tri_min_x_; }
  const std::vector<double>& tri_max_x() const noexcept { return tri_max_x_; }
  const std::vector<double>& tri_min_y() const noexcept { return tri_min_y_; }
  const std::vector<double>& tri_max_y() const noexcept { return tri_max_y_; }
  const std::vector<double>& tri_min_z() const noexcept { return tri_min_z_; }
  const std::vector<double>& tri_max_z() const noexcept { return tri_max_z_; }
  const std::vector<uint32_t>& tri_vids() const noexcept { return tri_vids_; }
  const std::vector<uint32_t>& tri_eids() const noexcept { return tri_eids_; }
  const std::vector<int>& tri_material_ids() const noexcept { return tri_material_ids_; }
  int tri_material_id(int tri_idx) const noexcept {
    return (tri_idx >= 0 && tri_idx < static_cast<int>(tri_material_ids_.size()))
               ? tri_material_ids_[tri_idx]
               : 0;
  }

  /**
   * Computes Ericson's exact closest point on triangle `tri_idx` to query point (px, py, pz),
   * together with topological feature kind (Face/Edge/Vertex) and welded global feature ID.
   */
  TriClosestPoint closest_point_on_tri(double px, double py, double pz, int tri_idx) const noexcept;

  /**
   * Computes minimum squared distance from (px, py, pz) to triangles in `root` within `max_search_radius`.
   */
  double min_distance_sq_in_root(int root, double px, double py, double pz, double max_search_radius) const noexcept;

  /**
   * Computes minimum squared distance from (px, py, pz) to any triangle within `max_search_radius`.
   */
  double min_distance_sq(double px, double py, double pz, double max_search_radius) const noexcept;

  /**
   * Estimates whether (px, py, pz) lies inside the enclosed mesh volume using 6-ray parity
   * and opposing-axis containment (supports both watertight and open-ended drum/duct meshes).
   */
  bool is_point_enclosed(double px, double py, double pz) const noexcept;

  /**
   * Queries all triangles whose AABBs overlap [qmin, qmax] starting from `root`.
   */
  template <typename Callback>
  void query_aabb(int root,
                  double qmin_x, double qmax_x,
                  double qmin_y, double qmax_y,
                  double qmin_z, double qmax_z,
                  Callback&& cb) const {
    if (root < 0) return;
    int stack[256];
    int sp = 0;
    stack[sp++] = root;
    while (sp > 0) {
      const int node = stack[--sp];
      if (qmax_x < bvh_min_x_[node] || qmin_x > bvh_max_x_[node] ||
          qmax_y < bvh_min_y_[node] || qmin_y > bvh_max_y_[node] ||
          qmax_z < bvh_min_z_[node] || qmin_z > bvh_max_z_[node]) {
        continue;
      }
      const int tri_cnt = bvh_tri_count_[node];
      if (tri_cnt > 0) {
        const int start = bvh_tri_start_[node];
        for (int t = 0; t < tri_cnt; ++t) {
          const int tri = start + t;
          if (qmax_x >= tri_min_x_[tri] && qmin_x <= tri_max_x_[tri] &&
              qmax_y >= tri_min_y_[tri] && qmin_y <= tri_max_y_[tri] &&
              qmax_z >= tri_min_z_[tri] && qmin_z <= tri_max_z_[tri]) {
            cb(tri);
          }
        }
      } else {
        const int left = bvh_left_[node];
        const int right = bvh_right_[node];
        if (left >= 0 && sp < 256) stack[sp++] = left;
        if (right >= 0 && sp < 256) stack[sp++] = right;
      }
    }
  }

private:
  int build_subtree(std::vector<int>& tri_order,
                    const std::vector<double>& raw_min_x, const std::vector<double>& raw_max_x,
                    const std::vector<double>& raw_min_y, const std::vector<double>& raw_max_y,
                    const std::vector<double>& raw_min_z, const std::vector<double>& raw_max_z,
                    const std::vector<double>& cent_x, const std::vector<double>& cent_y,
                    const std::vector<double>& cent_z,
                    int start, int end,
                    std::vector<int>& out_sorted_tris);

  int total_tris_ = 0;
  int moving_tri_count_ = 0;
  int moving_root_ = -1;
  int static_root_ = -1;

  double max_radius_ = 0.0;
  double rot_radius_x_ = 0.0;
  double rot_radius_y_ = 0.0;
  double rot_radius_z_ = 0.0;

  std::vector<double> tri_verts_;
  std::vector<double> tri_normals_;
  std::vector<double> tri_min_x_, tri_max_x_;
  std::vector<double> tri_min_y_, tri_max_y_;
  std::vector<double> tri_min_z_, tri_max_z_;
  std::vector<uint32_t> tri_vids_;
  std::vector<uint32_t> tri_eids_;
  std::vector<int> tri_material_ids_;

  std::vector<double> bvh_min_x_, bvh_max_x_;
  std::vector<double> bvh_min_y_, bvh_max_y_;
  std::vector<double> bvh_min_z_, bvh_max_z_;
  std::vector<int> bvh_left_, bvh_right_;
  std::vector<int> bvh_tri_start_, bvh_tri_count_;
};

} // namespace dem
