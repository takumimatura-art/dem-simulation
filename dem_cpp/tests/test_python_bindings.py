import base64
import io
import json
import os
import struct
import sys
import zipfile

import numpy as np
import pytest

# Add build dir & python helpers to sys.path when invoked from dem_cpp
CPP_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
BUILD_DIR = os.path.join(CPP_ROOT, "build")
PY_DIR = os.path.join(CPP_ROOT, "python")
if BUILD_DIR not in sys.path:
    sys.path.insert(0, BUILD_DIR)
if PY_DIR not in sys.path:
    sys.path.insert(0, PY_DIR)

import dem_sim  # noqa: E402
from project_loader import build_preset_and_params_from_dict, load_project_json  # noqa: E402
from run_study import (  # noqa: E402
    export_revolutions_csv,
    export_rows_csv,
    run_dt_convergence_study,
    run_with_history,
)

EXAMPLES_DIR = os.path.join(CPP_ROOT, "examples")
if EXAMPLES_DIR not in sys.path:
    sys.path.insert(0, EXAMPLES_DIR)
import run_stl_study  # noqa: E402


def _make_sample_3mf_bytes() -> bytes:
    model_xml = """<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" name="RotorPart" type="model">
      <mesh>
        <vertices>
          <vertex x="-100" y="-100" z="0" />
          <vertex x="100" y="-100" z="0" />
          <vertex x="100" y="100" z="0" />
          <vertex x="-100" y="100" z="0" />
        </vertices>
        <triangles>
          <triangle v1="0" v2="1" v3="2" />
          <triangle v1="0" v2="2" v3="3" />
        </triangles>
      </mesh>
    </object>
    <object id="2" name="StaticCasing" type="model">
      <mesh>
        <vertices>
          <vertex x="-120" y="-120" z="-50" />
          <vertex x="120" y="-120" z="-50" />
          <vertex x="120" y="120" z="-50" />
        </vertices>
        <triangles>
          <triangle v1="0" v2="1" v3="2" />
        </triangles>
      </mesh>
    </object>
  </resources>
  <build><item objectid="1" /><item objectid="2" /></build>
</model>"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("3D/3dmodel.model", model_xml)
    return buf.getvalue()


def test_python_bindings_numpy_and_study_pipeline(tmp_path):
    preset = dem_sim.get_preset(dem_sim.PresetId.RotaryKiln)
    params = dem_sim.SimParams()
    params.preset_id = dem_sim.PresetId.RotaryKiln
    params.drum_speed = 4.0
    params.fixed_dt_sub = 5.0e-5
    params.particle_types[0].base_radius = 0.012
    params.particle_types[0].density = 1150.0
    params.particle_types[1].base_radius = 0.012
    params.particle_types[1].density = 1150.0

    solver = dem_sim.DEMSolver(preset, params)
    vtk_out = tmp_path / "vtk"
    rows = run_with_history(
        solver,
        params,
        total_time_s=0.2,
        sample_dt_s=0.05,
        vtk_dir=str(vtk_out),
        vtk_every_n_samples=2,
    )
    assert len(rows) == 4
    assert rows[-1]["particle_count"] > 0

    pos = solver.get_positions()
    vel = solver.get_velocities()
    ids = solver.get_ids()
    assert isinstance(pos, np.ndarray)
    assert pos.dtype == np.float64
    assert pos.shape == (rows[-1]["particle_count"], 3)
    assert vel.shape == pos.shape
    assert ids.dtype == np.int64
    assert np.all(np.isfinite(pos))

    csv_path = tmp_path / "history.csv"
    export_rows_csv(rows, str(csv_path))
    assert csv_path.exists()
    assert "right_to_mech_mass_kg" in csv_path.read_text(encoding="utf-8-sig")

    assert (vtk_out / "particles_00000.vtp").exists()


def test_dt_convergence_helper():
    preset = dem_sim.get_preset(dem_sim.PresetId.RotatingDrum)
    preset.spawn_points = []
    preset.initial_fill.count = 40
    params = dem_sim.SimParams()
    params.preset_id = dem_sim.PresetId.RotatingDrum
    params.drum_speed = 1.5
    params.particle_types[0].base_radius = 0.01
    res = run_dt_convergence_study(preset, params, [5.0e-5, 2.5e-5], total_time_s=0.02)
    assert len(res) == 2
    assert res[0]["dt_sub_s"] == pytest.approx(5.0e-5)
    assert res[1]["dt_sub_s"] == pytest.approx(2.5e-5)
    assert np.isfinite(res[1]["total_energy_J"])


def test_web_project_json_with_3mf_loads_into_dual_bvh(tmp_path):
    raw_3mf = _make_sample_3mf_bytes()
    proj = {
        "format": "dem-particle-sim-project",
        "version": 1,
        "params": {
            "presetId": "custom-3mf",
            "gravity": 9.81,
            "meshMotionMode": "rotate-z",
            "meshMotionSpeed": 2.0,
            "particleScale": 1.0,
            "particleTypes": [
                {"enabled": True, "label": "Wood", "ratio": 100, "baseRadius": 0.005, "density": 1100.0},
            ],
            "interactionMatrix": {
                "pairs": {
                    "aa": {"restitution": 0.2, "slidingFriction": 0.5, "rollingFriction": 0.04, "cohesion": 0.0},
                    "aWall": {"restitution": 0.25, "slidingFriction": 0.4, "rollingFriction": 0.02, "cohesion": 0.0},
                }
            },
        },
        "spawnPoints": [
            {"id": "sp1", "name": "Feed", "x": 0.0, "y": 0.05, "z": 0.05, "radius": 0.02, "quantity": 10, "rate": 100, "enabled": True}
        ],
        "zones": [
            {"id": "z1", "label": "右室", "x": 0, "y": 0, "z": 0.1, "halfX": 0.1, "halfY": 0.1, "halfZ": 0.05, "enabled": True},
            {"id": "z2", "label": "機構", "x": 0, "y": 0, "z": 0.0, "halfX": 0.1, "halfY": 0.1, "halfZ": 0.05, "enabled": True},
            {"id": "z3", "label": "左室", "x": 0, "y": 0, "z": -0.1, "halfX": 0.1, "halfY": 0.1, "halfZ": 0.05, "enabled": True},
        ],
        "customMesh": {
            "name": "test_reactor.3mf",
            "zUpToYUp": True,
            "scaleMode": "real-mm",
            "unitConversion": "1000mm",
            "dataBase64": base64.b64encode(raw_3mf).decode("ascii"),
            "partRoles": {"1": "rotating", "2": "stationary"},
        },
    }
    json_path = tmp_path / "project.json"
    json_path.write_text(json.dumps(proj), encoding="utf-8")

    preset, params = load_project_json(str(json_path))
    solver = dem_sim.DEMSolver(preset, params)
    st = solver.step(0.02, params)
    assert st.zones[0].role == dem_sim.ZoneRole.RightChamber
    assert st.zones[1].role == dem_sim.ZoneRole.Mechanism
    assert st.zones[2].role == dem_sim.ZoneRole.LeftChamber
    assert len(preset.mesh_parts) == 2
    assert preset.mesh_parts[0].is_stationary is False
    assert preset.mesh_parts[1].is_stationary is True
    assert params.interaction_matrix.wall_pairs[0].rolling_friction == pytest.approx(0.02)


def _write_binary_stl_box_or_plate(path: str, tris: list[tuple[tuple[float, float, float], ...]]) -> None:
    with open(path, "wb") as f:
        f.write(b"\x00" * 80)
        f.write(struct.pack("<I", len(tris)))
        for a, b, c in tris:
            f.write(struct.pack("<12fH", 0.0, 0.0, 1.0, *a, *b, *c, 0))


def test_real_mm_stl_study_runner_end_to_end(tmp_path):
    # Create mm-scale rotating plate (200x200 mm at z=0 in CAD Z-up) and stationary catch plate
    rot_stl = tmp_path / "rotor_mm.stl"
    stat_stl = tmp_path / "casing_mm.stl"
    _write_binary_stl_box_or_plate(
        str(rot_stl),
        [
            ((-100.0, -100.0, 0.0), (100.0, -100.0, 0.0), (100.0, 100.0, 0.0)),
            ((-100.0, -100.0, 0.0), (100.0, 100.0, 0.0), (-100.0, 100.0, 0.0)),
        ],
    )
    _write_binary_stl_box_or_plate(
        str(stat_stl),
        [
            ((-150.0, -150.0, -80.0), (150.0, -150.0, -80.0), (150.0, 150.0, -80.0)),
            ((-150.0, -150.0, -80.0), (150.0, 150.0, -80.0), (-150.0, 150.0, -80.0)),
        ],
    )

    out_dir = tmp_path / "stl_out"
    run_stl_study.main(
        [
            "--rotating-stl",
            str(rot_stl),
            "--stationary-stl",
            str(stat_stl),
            "--stl-unit",
            "mm",
            "--radius-mm",
            "5.0",
            "--sweep-rpm",
            "10",
            "20",
            "--time",
            "0.1",
            "--feed-rate",
            "200",
            "--feed-qty",
            "20",
            "--out",
            str(out_dir),
        ]
    )

    assert (out_dir / "rpm_sweep_comparison.csv").exists()
    assert (out_dir / "rpm_sweep_plot.png").exists()
    assert (out_dir / "rpm_10" / "history.csv").exists()
    assert (out_dir / "rpm_10" / "summary_plot.png").exists()
    assert (out_dir / "rpm_10" / "vtk" / "particles_00000.vtp").exists()
    assert (out_dir / "rpm_20" / "history.csv").exists()


def test_compact_frame_and_loader_parity():
    raw_3mf = _make_sample_3mf_bytes()
    payload = {
        "params": {
            "presetId": "custom-3mf",
            "gravity": 9.80665,
            "meshMotionMode": "rotate-z",
            "meshMotionSpeed": 3.141592653589793,
            "particleTypes": [
                {"enabled": True, "label": "Biomass", "ratio": 100, "baseRadius": 0.01, "density": 1150.0},
            ],
            "cpp": {"contactModel": "hertz-mindlin", "youngsModulusPa": 5e6, "poissonRatio": 0.3, "fixedDtSub": 5e-5},
        },
        "spawnPoints": [
            {"id": "sp1", "name": "Feed", "x": 0.0, "y": 0.2, "z": 0.0, "radius": 0.05, "quantity": 10, "rate": 200, "enabled": True}
        ],
        "zones": [
            {"id": "z1", "label": "Zone 1", "role": "right-chamber", "x": 0, "y": 0, "z": 0.2, "halfX": 0.2, "halfY": 0.2, "halfZ": 0.2, "enabled": True},
            {"id": "z2", "label": "Zone 2", "role": "mechanism", "x": 0, "y": 0, "z": 0.0, "halfX": 0.2, "halfY": 0.2, "halfZ": 0.2, "enabled": True},
            {"id": "z3", "label": "Zone 3", "role": "left-chamber", "x": 0, "y": 0, "z": -0.2, "halfX": 0.2, "halfY": 0.2, "halfZ": 0.2, "enabled": True},
        ],
        "customMesh": {
            "name": "auto_norm.3mf",
            "zUpToYUp": True,
            "scaleMode": "auto",
            "preserveOrigin": False,
            "dataBase64": base64.b64encode(raw_3mf).decode("ascii"),
            "partRoles": {"obj-1": "rotating", "obj-2": "stationary"},
        },
    }
    preset, params = build_preset_and_params_from_dict(payload)
    # Primary rotor span in _make_sample_3mf_bytes is 200; auto mode rescales primary max span to 7.2
    assert preset.bounds.max_x - preset.bounds.min_x > 6.5
    assert preset.zones[0].role == dem_sim.ZoneRole.RightChamber
    assert preset.zones[1].role == dem_sim.ZoneRole.Mechanism
    assert preset.zones[2].role == dem_sim.ZoneRole.LeftChamber
    assert params.particle_types[0].youngs_modulus == pytest.approx(5e6)

    solver = dem_sim.DEMSolver(preset, params)
    solver.spawn_particle(0.0, 0.0, 0.0, 0, 1.0, 0.0, 0.0)
    solver.spawn_particle(0.05, 0.0, 0.0, 0, 0.0, 2.0, 0.0)
    st = solver.step(0.01, params)
    assert st.rpm == pytest.approx(30.0, abs=1e-4)
    assert st.rotation_period_s == pytest.approx(2.0, abs=1e-4)

    quats = solver.get_quaternions()
    assert quats.shape == (st.particle_count, 4)

    frame = solver.pack_compact_frame(max_render_particles=1)
    magic, total, rendered, flags = struct.unpack_from("<4I", frame, 0)
    assert magic == 0x4D454443
    assert total == st.particle_count
    assert rendered == 1
    assert flags == 0
    assert len(frame) == 16 + 36


def test_web_preset_geometry_scales_1_to_1():
    payload = {
        "params": {
            "presetId": "rotary-kiln",
            "gravity": 9.81,
            "drumSpeed": 1.2,
            "particleTypes": [
                {"enabled": True, "label": "A", "ratio": 100, "baseRadius": 0.14, "density": 1150.0},
            ],
        },
        "presetGeometry": {
            "name": "3D 2室ロータリー炉",
            "bounds": {"minX": -5.8, "maxX": 5.8, "minY": -5.0, "maxY": 5.8, "minZ": -6.2, "maxZ": 6.2},
            "quads": [],
            "cylinders": [{"center": {"x": 0, "y": 0, "z": 0}, "radius": 3.6, "halfLength": 5.6, "closedCaps": True, "rotating": True}],
            "cones": [],
            "hasRotatingDrum": True,
            "drumCenter": {"x": 0, "y": 0, "z": 0},
            "drumRadius": 3.6,
            "drumHalfLength": 5.6,
            "defaultDrumSpeed": 1.2,
            "initialFill": {
                "shape": "cylinder", "minX": -3.2, "maxX": 3.2, "minY": -3.3, "maxY": 0.2, "minZ": 0.4, "maxZ": 5.1,
                "center": {"x": 0, "y": -1.5, "z": 2.75}, "radius": 2.8, "halfLength": 2.2, "count": 120,
            },
            "measurementGate": {"axis": "z", "value": 0, "minA": -3.6, "maxA": 3.6, "minB": -3.6, "maxB": 0, "label": "Gate", "direction": -1},
        },
    }
    preset, params = build_preset_and_params_from_dict(payload)
    solver = dem_sim.DEMSolver(preset, params)
    st = solver.step(0.05, params)
    assert st.particle_count >= 100


def test_zone_mesh_without_explicit_role_stays_custom_when_chambers_exist():
    payload = {
        "params": {
            "presetId": "hopper",
            "gravity": 9.81,
            "particleTypes": [
                {"enabled": True, "label": "A", "ratio": 100, "baseRadius": 0.01, "density": 1150.0},
            ],
        },
        "zones": [
            {"id": "zone-mesh", "label": "メッシュ領域", "x": 0, "y": 0, "z": 0, "halfX": 0.5, "halfY": 0.5, "halfZ": 0.5, "enabled": True},
            {"id": "zone-ui-2", "label": "Zone #2", "role": "left-chamber", "x": 0, "y": 0, "z": -0.3, "halfX": 0.2, "halfY": 0.2, "halfZ": 0.2, "enabled": True},
            {"id": "zone-ui-3", "label": "Zone #3", "role": "right-chamber", "x": 0, "y": 0, "z": 0.3, "halfX": 0.2, "halfY": 0.2, "halfZ": 0.2, "enabled": True},
        ],
    }
    preset, _ = build_preset_and_params_from_dict(payload)
    assert [z.role for z in preset.zones] == [
        dem_sim.ZoneRole.Custom,
        dem_sim.ZoneRole.LeftChamber,
        dem_sim.ZoneRole.RightChamber,
    ]


def test_wall_materials_initial_angle_type_c_rolling_and_fallback(tmp_path):
    # 1) Wall materials + Type C rolling stiffness/damping + initialRotationAngleDeg
    proj = {
        "params": {
            "presetId": "custom-3mf",
            "meshMotionMode": "rotate-z",
            "meshMotionSpeed": 0.1,
            "initialRotationAngleDeg": 90.0,
            "particleTypes": [
                {"enabled": True, "label": "BB", "ratio": 100, "baseRadius": 0.003, "density": 1800.0},
            ],
            "interactionMatrix": {
                "pairs": {
                    "aa": {
                        "restitution": 0.6,
                        "slidingFriction": 0.25,
                        "rollingFriction": 0.02,
                        "rollingStiffnessRatio": 2.5,
                        "rollingDampingRatio": 0.45,
                    },
                    "aWall": {
                        "restitution": 0.65,
                        "slidingFriction": 0.30,
                        "rollingFriction": 0.015,
                        "rollingStiffnessRatio": 1.8,
                        "rollingDampingRatio": 0.35,
                    },
                },
                "wallMaterials": [
                    {
                        "label": "AcrylicOuter",
                        "youngsModulusPa": 3.0e9,
                        "poissonRatio": 0.37,
                        "slidingFriction": 0.22,
                        "restitution": 0.70,
                        "rollingFriction": 0.01,
                    },
                    {
                        "label": "PLAScrew",
                        "youngsModulusPa": 2.4e9,
                        "poissonRatio": 0.35,
                        "slidingFriction": 0.42,
                        "restitution": 0.55,
                        "rollingFriction": 0.03,
                        "rollingStiffnessRatio": 1.5,
                        "rollingDampingRatio": 0.40,
                    },
                ],
            },
        },
        "meshParts": [
            {
                "name": "OuterDrum",
                "isStationary": True,
                "materialId": 0,
                "vertices": [0.0, 0.0, 0.0, 0.1, 0.0, 0.0, 0.0, 0.1, 0.0],
            },
            {
                "name": "ScrewBlade",
                "isStationary": False,
                "materialId": 1,
                "vertices": [0.0, 0.0, 0.05, 0.1, 0.0, 0.05, 0.0, 0.1, 0.05],
            },
        ],
    }
    preset, params = build_preset_and_params_from_dict(proj)
    assert params.initial_rotation_angle_deg == pytest.approx(90.0)
    assert params.interaction_matrix.particle_pairs[0].rolling_stiffness_ratio == pytest.approx(2.5)
    assert params.interaction_matrix.particle_pairs[0].rolling_damping_ratio == pytest.approx(0.45)
    assert params.interaction_matrix.wall_pairs[0].rolling_stiffness_ratio == pytest.approx(1.8)
    assert params.interaction_matrix.wall_pairs[0].rolling_damping_ratio == pytest.approx(0.35)
    assert len(params.interaction_matrix.wall_materials) == 2
    assert params.interaction_matrix.wall_materials[0].label == "AcrylicOuter"
    assert params.interaction_matrix.wall_materials[0].particle_pairs[0].sliding_friction == pytest.approx(0.22)
    assert params.interaction_matrix.wall_materials[1].particle_pairs[0].sliding_friction == pytest.approx(0.42)
    assert params.interaction_matrix.wall_materials[1].particle_pairs[0].rolling_stiffness_ratio == pytest.approx(1.5)
    assert preset.mesh_parts[0].material_id == 0
    assert preset.mesh_parts[1].material_id == 1

    # 2) Global friction/restitution fallback when interactionMatrix.pairs is omitted (Gap 5)
    proj_fallback = {
        "params": {
            "presetId": "hopper",
            "friction": 0.28,
            "restitution": 0.62,
            "rollingFriction": 0.03,
            "rollingStiffnessRatio": 1.6,
            "rollingDampingRatio": 0.42,
            "particleTypes": [
                {"enabled": True, "label": "BB", "ratio": 100, "baseRadius": 0.003, "density": 1800.0},
            ],
        }
    }
    with pytest.warns(UserWarning, match="interactionMatrix.pairs is omitted"):
        _, params_fb = build_preset_and_params_from_dict(proj_fallback)
    assert params_fb.interaction_matrix.particle_pairs[0].sliding_friction == pytest.approx(0.28)
    assert params_fb.interaction_matrix.particle_pairs[0].restitution == pytest.approx(0.62)
    assert params_fb.interaction_matrix.particle_pairs[0].rolling_friction == pytest.approx(0.03)
    assert params_fb.interaction_matrix.particle_pairs[0].rolling_stiffness_ratio == pytest.approx(1.6)
    assert params_fb.interaction_matrix.particle_pairs[0].rolling_damping_ratio == pytest.approx(0.42)
    assert params_fb.interaction_matrix.wall_pairs[0].sliding_friction == pytest.approx(0.28)

    # 3) Axial distribution logging via run_with_history & CSV export (Gap 3)
    from run_study import export_axial_distribution_csv

    p_ax = dem_sim.SimParams()
    p_ax.gravity = 0.0
    p_ax.particle_types[0].base_radius = 0.003
    p_ax.particle_types[0].density = 1800.0
    pr_ax = dem_sim.PresetDefinition()
    pr_ax.bounds.min_x, pr_ax.bounds.max_x = -0.05, 0.05
    pr_ax.bounds.min_y, pr_ax.bounds.max_y = -0.05, 0.05
    pr_ax.bounds.min_z, pr_ax.bounds.max_z = -0.05, 0.05
    solver = dem_sim.DEMSolver(pr_ax, p_ax)
    solver.spawn_particle(0.0, 0.0, -0.02, 0)
    solver.spawn_particle(0.0, 0.0, 0.035, 0)
    solver.spawn_particle(0.0, 0.0, 0.042, 0)
    rows = run_with_history(
        solver,
        p_ax,
        total_time_s=0.01,
        sample_dt_s=0.01,
        axial_config={
            "axis": "z",
            "num_bins": 5,
            "axis_min_m": -0.05,
            "axis_max_m": 0.05,
            "dead_end_length_m": 0.02,
            "dead_end_is_max": True,
            "dead_end_volume_m3": 1.0e-4,
            "split_coord_m": 0.0,
        },
    )
    assert len(rows) == 1
    assert rows[0]["axial_left_count"] == 1
    assert rows[0]["axial_right_count"] == 2
    assert rows[0]["dead_end_count"] == 2
    assert rows[0]["dead_end_packing_fraction"] > 0.0

    snap = solver.compute_axial_distribution(
        axis=dem_sim.GateAxis.Z, num_bins=5, axis_min_m=-0.05, axis_max_m=0.05
    )
    axial_csv = tmp_path / "axial.csv"
    export_axial_distribution_csv(snap, str(axial_csv))
    assert axial_csv.exists()
    assert "count_fraction" in axial_csv.read_text(encoding="utf-8-sig")



def test_translate_y_and_fixed_particles_python_api():
    preset = dem_sim.PresetDefinition()
    preset.id = dem_sim.PresetId.CustomMesh
    b = dem_sim.DomainBounds3D()
    b.min_x, b.max_x = -0.2, 0.2
    b.min_y, b.max_y = -0.1, 0.3
    b.min_z, b.max_z = -0.2, 0.2
    preset.bounds = b
    mp = dem_sim.MeshPart3D()
    mp.name = "cylinder_plate"
    mp.is_stationary = False
    mp.vertices = [
        -0.05, 0.0, -0.05,   0.05, 0.0, -0.05,   0.05, 0.0,  0.05,
        -0.05, 0.0, -0.05,   0.05, 0.0,  0.05,  -0.05, 0.0,  0.05,
    ]
    preset.mesh_parts = [mp]

    params = dem_sim.SimParams()
    params.preset_id = dem_sim.PresetId.CustomMesh
    params.mesh_motion_mode = dem_sim.MeshMotionMode.TranslateY
    params.mesh_motion_speed = 0.04
    params.mesh_translate_distance_m = 0.01
    params.gravity = 0.0
    params.fixed_dt_sub = 1.0e-5
    params.settling.enabled = False
    params.particle_types[0].base_radius = 0.002989
    params.particle_types[0].density = 1012.0

    solver = dem_sim.DEMSolver(preset, params, 32)
    assert solver.spawn_particle(0.0, 0.0, 0.0, 0, is_fixed=True)
    assert solver.spawn_particle(0.02, 0.01, 0.0, 0)
    solver.set_particle_fixed(1, True)
    flags = solver.get_is_fixed()
    assert flags.tolist() == [1, 1]

    solver.set_particle_fixed(1, False)
    assert solver.get_is_fixed().tolist() == [1, 0]

    ckpt = solver.create_checkpoint()
    solver.step_substeps(30000, 1.0e-5, params)  # 0.3 s -> clamped at 0.01 m
    assert solver.get_mesh_transform().pos_y == pytest.approx(0.01)
    assert solver.get_positions()[0, 1] == pytest.approx(0.0)
    assert solver.get_stats().rpm == pytest.approx(0.0)

    solver.restore_checkpoint(ckpt, params)
    assert solver.get_is_fixed().tolist() == [1, 0]
