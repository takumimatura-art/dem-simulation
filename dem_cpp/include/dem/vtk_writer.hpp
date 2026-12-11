#pragma once

#include "dem/mesh_bvh.hpp"
#include "dem/types.hpp"

#include <string>

namespace dem {

/**
 * Exports active particle state to a ParaView-readable VTK XML PolyData (.vtp) file.
 */
void write_particles_vtp(const std::string& path, const ParticleBuffers& buf);

/**
 * Exports triangulated MeshBVH geometry transformed by current MeshTransformState to a .vtp file.
 */
void write_mesh_vtp(const std::string& path,
                    const MeshBVH& bvh,
                    const MeshTransformState& transform,
                    MeshMotionMode motion_mode);

} // namespace dem
