#include "dem/vtk_writer.hpp"

#include <cmath>
#include <fstream>
#include <iomanip>
#include <stdexcept>

namespace dem {

void write_particles_vtp(const std::string& path, const ParticleBuffers& buf) {
  std::ofstream out(path);
  if (!out) {
    throw std::runtime_error("Failed to write particle VTP file: " + path);
  }

  const int n = buf.count;
  out << std::setprecision(9);
  out << "<?xml version=\"1.0\"?>\n";
  out << "<VTKFile type=\"PolyData\" version=\"0.1\" byte_order=\"LittleEndian\">\n";
  out << "  <PolyData>\n";
  out << "    <Piece NumberOfPoints=\"" << n << "\" NumberOfVerts=\"" << n
      << "\" NumberOfLines=\"0\" NumberOfStrips=\"0\" NumberOfPolys=\"0\">\n";

  out << "      <PointData Scalars=\"radius\" Vectors=\"velocity\">\n";

  auto write_scalar_i = [&](const char* name, const char* type_str, auto getter) {
    out << "        <DataArray type=\"" << type_str << "\" Name=\"" << name << "\" format=\"ascii\">\n";
    for (int i = 0; i < n; ++i) {
      out << getter(i) << (i + 1 < n ? " " : "");
    }
    out << "\n        </DataArray>\n";
  };

  auto write_scalar_d = [&](const char* name, auto getter) {
    write_scalar_i(name, "Float64", getter);
  };

  write_scalar_i("id", "Int64", [&](int i) { return buf.id[i]; });
  write_scalar_i("type", "Int32", [&](int i) { return static_cast<int>(buf.type[i]); });
  write_scalar_d("radius", [&](int i) { return buf.radius[i]; });
  write_scalar_d("mass", [&](int i) { return buf.mass[i]; });
  write_scalar_d("contact_force", [&](int i) { return buf.contact_force[i]; });
  write_scalar_i("zone_id", "Int32", [&](int i) { return buf.current_zone_id[i]; });
  write_scalar_i("origin_zone_id", "Int32", [&](int i) { return buf.origin_zone_id[i]; });
  write_scalar_i("round_trip_flag", "Int32", [&](int i) { return static_cast<int>(buf.round_trip_flag[i]); });
  write_scalar_i("carry_back_flag", "Int32", [&](int i) { return static_cast<int>(buf.carry_back_flag[i]); });

  out << "        <DataArray type=\"Float64\" Name=\"velocity\" NumberOfComponents=\"3\" format=\"ascii\">\n";
  for (int i = 0; i < n; ++i) {
    out << buf.vx[i] << " " << buf.vy[i] << " " << buf.vz[i] << (i + 1 < n ? " " : "");
  }
  out << "\n        </DataArray>\n";

  out << "        <DataArray type=\"Float64\" Name=\"angular_velocity\" NumberOfComponents=\"3\" format=\"ascii\">\n";
  for (int i = 0; i < n; ++i) {
    out << buf.wx[i] << " " << buf.wy[i] << " " << buf.wz[i] << (i + 1 < n ? " " : "");
  }
  out << "\n        </DataArray>\n";

  out << "      </PointData>\n";

  out << "      <Points>\n";
  out << "        <DataArray type=\"Float64\" NumberOfComponents=\"3\" format=\"ascii\">\n";
  for (int i = 0; i < n; ++i) {
    out << buf.x[i] << " " << buf.y[i] << " " << buf.z[i] << (i + 1 < n ? " " : "");
  }
  out << "\n        </DataArray>\n";
  out << "      </Points>\n";

  out << "      <Verts>\n";
  out << "        <DataArray type=\"Int32\" Name=\"connectivity\" format=\"ascii\">\n";
  for (int i = 0; i < n; ++i) out << i << (i + 1 < n ? " " : "");
  out << "\n        </DataArray>\n";
  out << "        <DataArray type=\"Int32\" Name=\"offsets\" format=\"ascii\">\n";
  for (int i = 0; i < n; ++i) out << (i + 1) << (i + 1 < n ? " " : "");
  out << "\n        </DataArray>\n";
  out << "      </Verts>\n";

  out << "    </Piece>\n";
  out << "  </PolyData>\n";
  out << "</VTKFile>\n";
}

void write_mesh_vtp(const std::string& path,
                    const MeshBVH& bvh,
                    const MeshTransformState& transform,
                    MeshMotionMode motion_mode) {
  std::ofstream out(path);
  if (!out) {
    throw std::runtime_error("Failed to write mesh VTP file: " + path);
  }

  const int total_tris = bvh.total_tris();
  const int moving_tris = bvh.moving_tri_count();
  const int total_pts = total_tris * 3;
  const auto& verts = bvh.tri_verts();

  double cos_a = 1.0, sin_a = 0.0;
  int rot_axis = 0;
  if (motion_mode == MeshMotionMode::RotateX) {
    rot_axis = 1; cos_a = std::cos(transform.rot_x); sin_a = std::sin(transform.rot_x);
  } else if (motion_mode == MeshMotionMode::RotateY) {
    rot_axis = 2; cos_a = std::cos(transform.rot_y); sin_a = std::sin(transform.rot_y);
  } else if (motion_mode == MeshMotionMode::RotateZ) {
    rot_axis = 3; cos_a = std::cos(transform.rot_z); sin_a = std::sin(transform.rot_z);
  }

  out << std::setprecision(9);
  out << "<?xml version=\"1.0\"?>\n";
  out << "<VTKFile type=\"PolyData\" version=\"0.1\" byte_order=\"LittleEndian\">\n";
  out << "  <PolyData>\n";
  out << "    <Piece NumberOfPoints=\"" << total_pts << "\" NumberOfVerts=\"0\""
      << " NumberOfLines=\"0\" NumberOfStrips=\"0\" NumberOfPolys=\"" << total_tris << "\">\n";

  out << "      <CellData Scalars=\"is_stationary\">\n";
  out << "        <DataArray type=\"Int32\" Name=\"is_stationary\" format=\"ascii\">\n";
  for (int t = 0; t < total_tris; ++t) {
    out << (t >= moving_tris ? 1 : 0) << (t + 1 < total_tris ? " " : "");
  }
  out << "\n        </DataArray>\n";
  out << "      </CellData>\n";

  out << "      <Points>\n";
  out << "        <DataArray type=\"Float64\" NumberOfComponents=\"3\" format=\"ascii\">\n";
  for (int t = 0; t < total_tris; ++t) {
    const bool is_static = (t >= moving_tris);
    for (int v = 0; v < 3; ++v) {
      const size_t base = static_cast<size_t>(t) * 9 + v * 3;
      const double lx = verts[base + 0];
      const double ly = verts[base + 1];
      const double lz = verts[base + 2];
      double wx = lx, wy = ly, wz = lz;
      if (!is_static) {
        if (rot_axis == 1) {
          wy = ly * cos_a - lz * sin_a;
          wz = ly * sin_a + lz * cos_a;
        } else if (rot_axis == 2) {
          wx = lx * cos_a + lz * sin_a;
          wz = -lx * sin_a + lz * cos_a;
        } else if (rot_axis == 3) {
          wx = lx * cos_a - ly * sin_a;
          wy = lx * sin_a + ly * cos_a;
        }
        wx += transform.pos_x;
        wy += transform.pos_y;
        wz += transform.pos_z;
      }
      out << wx << " " << wy << " " << wz << " ";
    }
  }
  out << "\n        </DataArray>\n";
  out << "      </Points>\n";

  out << "      <Polys>\n";
  out << "        <DataArray type=\"Int32\" Name=\"connectivity\" format=\"ascii\">\n";
  for (int i = 0; i < total_pts; ++i) out << i << (i + 1 < total_pts ? " " : "");
  out << "\n        </DataArray>\n";
  out << "        <DataArray type=\"Int32\" Name=\"offsets\" format=\"ascii\">\n";
  for (int t = 0; t < total_tris; ++t) out << ((t + 1) * 3) << (t + 1 < total_tris ? " " : "");
  out << "\n        </DataArray>\n";
  out << "      </Polys>\n";

  out << "    </Piece>\n";
  out << "  </PolyData>\n";
  out << "</VTKFile>\n";
}

} // namespace dem
