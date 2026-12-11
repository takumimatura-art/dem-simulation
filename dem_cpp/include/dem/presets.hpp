#pragma once

#include "dem/types.hpp"

namespace dem {

PresetDefinition make_hopper_preset();
PresetDefinition make_two_chamber_preset();
PresetDefinition make_rotating_drum_preset();
PresetDefinition make_rotary_kiln_preset();
PresetDefinition make_custom_mesh_preset(
    const std::string& name,
    const std::vector<MeshPart3D>& parts,
    const DomainBounds3D& mesh_bounds,
    bool add_floor = false,
    MeshMotionMode motion_mode = MeshMotionMode::RotateZ);

PresetDefinition get_preset(PresetId id);

} // namespace dem
