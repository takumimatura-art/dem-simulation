#include "dem/presets.hpp"

#include <algorithm>
#include <cmath>

namespace dem {

PresetDefinition make_hopper_preset() {
  PresetDefinition p;
  p.id = PresetId::Hopper;
  p.name = "3D Conical Hopper";
  p.bounds = {-0.6, 0.6, -0.6, 0.8, -0.6, 0.6};
  // Flat receiving floor at y = -0.35 + hopper cone above
  p.quads.push_back({{0, -0.35, 0}, {1, 0, 0}, {0, 0, 1}, {0, 1, 0}, 0.5, 0.5, false});
  p.quads.push_back({{-0.5, -0.25, 0}, {0, 0, 1}, {0, 1, 0}, {1, 0, 0}, 0.5, 0.1, false});
  p.quads.push_back({{0.5, -0.25, 0}, {0, 0, 1}, {0, 1, 0}, {-1, 0, 0}, 0.5, 0.1, false});
  p.quads.push_back({{0, -0.25, -0.5}, {1, 0, 0}, {0, 1, 0}, {0, 0, 1}, 0.5, 0.1, false});
  p.quads.push_back({{0, -0.25, 0.5}, {1, 0, 0}, {0, 1, 0}, {0, 0, -1}, 0.5, 0.1, false});
  p.cones.push_back({{0, 0, 0}, 0.0, 0.55, 0.08, 0.32, false});
  p.measurement_gate = {GateAxis::Y, -0.02, -0.15, 0.15, -0.15, 0.15, "Hopper Outlet", false};
  p.spawn_points.push_back(
      {"sp-hopper", "Hopper Feed", 0.0, 0.48, 0.0, 0.14, 0, 0, 400.0, false, true,
       SpawnOrder::Random, {0.0, -0.3, 0.0}, 10.0});
  p.zones.push_back({"zone-hopper", "Hopper", ZoneRole::RightChamber, ZoneShape::Box,
                     ZoneCylinderAxis::Y, 0.0, 0.28, 0.0, 0.35, 0.28, 0.35, 0.35, 0.28, 0.35, true});
  p.zones.push_back({"zone-tray", "Catch Tray", ZoneRole::LeftChamber, ZoneShape::Box,
                     ZoneCylinderAxis::Y, 0.0, -0.20, 0.0, 0.50, 0.15, 0.50, 0.50, 0.15, 0.30, true});
  return p;
}

PresetDefinition make_two_chamber_preset() {
  PresetDefinition p;
  p.id = PresetId::TwoChamber;
  p.name = "3D Two-Chamber Partition";
  p.bounds = {-0.5, 0.5, -0.4, 0.4, -0.25, 0.25};
  p.quads.push_back({{0.0, -0.25, 0.0}, {1, 0, 0}, {0, 0, 1}, {0, 1, 0}, 0.4, 0.15, false});
  p.quads.push_back({{-0.4, 0.0, 0.0}, {0, 0, 1}, {0, 1, 0}, {1, 0, 0}, 0.15, 0.25, false});
  p.quads.push_back({{0.4, 0.0, 0.0}, {0, 0, 1}, {0, 1, 0}, {-1, 0, 0}, 0.15, 0.25, false});
  p.quads.push_back({{0.0, 0.0, -0.15}, {1, 0, 0}, {0, 1, 0}, {0, 0, 1}, 0.4, 0.25, false});
  p.quads.push_back({{0.0, 0.0, 0.15}, {1, 0, 0}, {0, 1, 0}, {0, 0, -1}, 0.4, 0.25, false});
  // Partition baffle at x=0 leaving underflow throat [-0.25, -0.17]
  p.quads.push_back({{0.0, 0.04, 0.0}, {0, 0, 1}, {0, 1, 0}, {-1, 0, 0}, 0.15, 0.21, false});

  p.measurement_gate = {GateAxis::X, 0.0, -0.25, -0.17, -0.15, 0.15, "Underflow Gate", true};
  p.spawn_points.push_back(
      {"sp-right", "Right Supply (+X/Left)", -0.22, 0.18, 0.0, 0.10, 0, 0, 300.0, false, true,
       SpawnOrder::Random, {0.0, -0.3, 0.0}, 10.0});
  p.zones.push_back({"zone-right", "Right Chamber", ZoneRole::RightChamber, ZoneShape::Box,
                     ZoneCylinderAxis::Z, -0.22, 0.0, 0.0, 0.18, 0.25, 0.15, 0.18, 0.15, 0.35, true});
  p.zones.push_back({"zone-mech", "Underflow Seal", ZoneRole::Mechanism, ZoneShape::Box,
                     ZoneCylinderAxis::Z, 0.0, -0.20, 0.0, 0.04, 0.05, 0.15, 0.05, 0.15, 0.35, true});
  p.zones.push_back({"zone-left", "Left Chamber", ZoneRole::LeftChamber, ZoneShape::Box,
                     ZoneCylinderAxis::Z, 0.22, 0.0, 0.0, 0.18, 0.25, 0.15, 0.18, 0.15, 0.30, true});
  return p;
}

PresetDefinition make_rotating_drum_preset() {
  PresetDefinition p;
  p.id = PresetId::RotatingDrum;
  p.name = "3D Rotating Drum";
  p.bounds = {-0.3, 0.3, -0.3, 0.3, -0.2, 0.2};
  p.cylinders.push_back({{0, 0, 0}, 0.20, 0.12, true, true});
  p.has_rotating_drum = true;
  p.drum_center = {0, 0, 0};
  p.drum_radius = 0.20;
  p.drum_half_length = 0.12;
  p.default_drum_speed = 1.5;
  p.initial_fill = {true, true, {}, {0, -0.05, 0}, 0.15, 0.09, 600};
  p.measurement_gate = {GateAxis::X, 0.0, -0.2, 0.2, -0.12, 0.12, "Drum Midplane", true};
  p.zones.push_back({"zone-drum", "Drum Interior", ZoneRole::Mechanism, ZoneShape::Cylinder,
                     ZoneCylinderAxis::Z, 0.0, 0.0, 0.0, 0.20, 0.20, 0.12, 0.20, 0.12, 0.35, true});
  return p;
}

PresetDefinition make_rotary_kiln_preset() {
  PresetDefinition p;
  p.id = PresetId::RotaryKiln;
  p.name = "3D Two-Chamber Self-Sealing Rotary Mechanism";
  p.bounds = {-0.35, 0.35, -0.35, 0.35, -0.40, 0.40};
  // Rotating cylinder along Z in [-0.30, +0.30], radius 0.20 m
  p.cylinders.push_back({{0, 0, 0}, 0.20, 0.30, true, true});
  // Stationary central partition baffle at z = 0 leaving lower self-sealing throat [-0.20, -0.08]
  p.quads.push_back({{0.0, 0.06, 0.0}, {1, 0, 0}, {0, 1, 0}, {0, 0, 1}, 0.19, 0.14, false});
  // 4 rotating lifter flights
  p.quads.push_back({{0.17, 0.0, 0.0}, {1, 0, 0}, {0, 0, 1}, {0, 1, 0}, 0.025, 0.28, true});
  p.quads.push_back({{-0.17, 0.0, 0.0}, {1, 0, 0}, {0, 0, 1}, {0, -1, 0}, 0.025, 0.28, true});
  p.quads.push_back({{0.0, 0.17, 0.0}, {0, 1, 0}, {0, 0, 1}, {-1, 0, 0}, 0.025, 0.28, true});
  p.quads.push_back({{0.0, -0.17, 0.0}, {0, 1, 0}, {0, 0, 1}, {1, 0, 0}, 0.025, 0.28, true});

  p.has_rotating_drum = true;
  p.drum_center = {0, 0, 0};
  p.drum_radius = 0.20;
  p.drum_half_length = 0.30;
  p.default_drum_speed = 1.5;

  p.initial_fill = {true, true, {}, {0.0, -0.04, 0.17}, 0.16, 0.09, 500};
  // Right chamber (+Z) -> Mechanism (Z=0 throat) -> Left chamber (-Z)
  p.measurement_gate = {GateAxis::Z, 0.0, -0.20, 0.20, -0.20, -0.07, "Self-Seal Throat", false};
  p.spawn_points.push_back(
      {"sp-kiln-feed", "Right Chamber Feed", 0.0, 0.06, 0.17, 0.06, 0, 0, 250.0, false, true,
       SpawnOrder::Layered, {0.0, -0.3, 0.0}, 10.0});

  p.zones.push_back({"zone-right", "Right Chamber (+Z)", ZoneRole::RightChamber, ZoneShape::Cylinder,
                     ZoneCylinderAxis::Z, 0.0, 0.0, 0.175, 0.20, 0.20, 0.125, 0.20, 0.125, 0.30, true});
  p.zones.push_back({"zone-mech", "Self-Seal Mechanism (Z=0)", ZoneRole::Mechanism, ZoneShape::Cylinder,
                     ZoneCylinderAxis::Z, 0.0, -0.13, 0.0, 0.16, 0.07, 0.05, 0.16, 0.05, 0.35, true});
  p.zones.push_back({"zone-left", "Left Chamber (-Z)", ZoneRole::LeftChamber, ZoneShape::Cylinder,
                     ZoneCylinderAxis::Z, 0.0, 0.0, -0.175, 0.20, 0.20, 0.125, 0.20, 0.125, 0.25, true});
  return p;
}

PresetDefinition make_custom_mesh_preset(
    const std::string& name,
    const std::vector<MeshPart3D>& parts,
    const DomainBounds3D& mesh_bounds,
    bool add_floor,
    MeshMotionMode motion_mode) {
  PresetDefinition p;
  p.id = PresetId::CustomMesh;
  p.name = name;
  p.mesh_parts = parts;

  const double sx = std::max(0.05, mesh_bounds.max_x - mesh_bounds.min_x);
  const double sy = std::max(0.05, mesh_bounds.max_y - mesh_bounds.min_y);
  const double sz = std::max(0.05, mesh_bounds.max_z - mesh_bounds.min_z);
  const double pad = std::max({sx, sy, sz}) * 0.35;

  p.bounds = {
      mesh_bounds.min_x - pad, mesh_bounds.max_x + pad,
      mesh_bounds.min_y - pad, mesh_bounds.max_y + pad,
      mesh_bounds.min_z - pad, mesh_bounds.max_z + pad,
  };

  const double cx = 0.5 * (mesh_bounds.min_x + mesh_bounds.max_x);
  const double cy = 0.5 * (mesh_bounds.min_y + mesh_bounds.max_y);
  const double cz = 0.5 * (mesh_bounds.min_z + mesh_bounds.max_z);

  if (add_floor) {
    p.quads.push_back({
        {cx, mesh_bounds.min_y - 0.1 * sy, cz},
        {1, 0, 0},
        {0, 0, 1},
        {0, 1, 0},
        sx * 0.8,
        sz * 0.8,
        false,
    });
  }

  if (motion_mode == MeshMotionMode::RotateZ) {
    p.measurement_gate = {
        GateAxis::Z, cz, mesh_bounds.min_x, mesh_bounds.max_x,
        mesh_bounds.min_y, mesh_bounds.max_y, "Center Gate (Z)", false};
  } else if (motion_mode == MeshMotionMode::RotateX) {
    p.measurement_gate = {
        GateAxis::X, cx, mesh_bounds.min_y, mesh_bounds.max_y,
        mesh_bounds.min_z, mesh_bounds.max_z, "Center Gate (X)", true};
  } else {
    p.measurement_gate = {
        GateAxis::Y, mesh_bounds.min_y, mesh_bounds.min_x, mesh_bounds.max_x,
        mesh_bounds.min_z, mesh_bounds.max_z, "Mesh Outlet", false};
  }

  // Default 3-zone split along Z for self-sealing rotary mechanism
  const double hz_chamber = std::max(0.02, sz * 0.18);
  const double hz_seal = std::max(0.01, sz * 0.08);
  const double z_off = hz_seal + hz_chamber;
  const double rad = 0.45 * std::max(sx, sy);

  p.zones.push_back({"zone-right", "Right Chamber (+Z)", ZoneRole::RightChamber, ZoneShape::Cylinder,
                     ZoneCylinderAxis::Z, cx, cy, cz + z_off, rad, rad, hz_chamber, rad, hz_chamber, 0.25, true});
  p.zones.push_back({"zone-mech", "Mechanism (Z=0)", ZoneRole::Mechanism, ZoneShape::Cylinder,
                     ZoneCylinderAxis::Z, cx, cy, cz, rad, rad, hz_seal, rad, hz_seal, 0.35, true});
  p.zones.push_back({"zone-left", "Left Chamber (-Z)", ZoneRole::LeftChamber, ZoneShape::Cylinder,
                     ZoneCylinderAxis::Z, cx, cy, cz - z_off, rad, rad, hz_chamber, rad, hz_chamber, 0.25, true});
  return p;
}

PresetDefinition get_preset(PresetId id) {
  switch (id) {
    case PresetId::Hopper: return make_hopper_preset();
    case PresetId::TwoChamber: return make_two_chamber_preset();
    case PresetId::RotatingDrum: return make_rotating_drum_preset();
    case PresetId::RotaryKiln: return make_rotary_kiln_preset();
    case PresetId::CustomMesh: return make_custom_mesh_preset("Custom", {}, DomainBounds3D{}, false);
  }
  return make_hopper_preset();
}

} // namespace dem
