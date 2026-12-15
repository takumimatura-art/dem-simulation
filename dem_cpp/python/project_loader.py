"""Loader converting Web-app SavedProjectData JSON (.3mf / .stl / inline meshParts) into C++ dem_sim objects."""

from __future__ import annotations

import base64
import io
import json
import os
import struct
import sys
import warnings
import xml.etree.ElementTree as ET
import zipfile
from typing import Any, Dict, List, Optional, Tuple

import dem_sim


_ROLE_KEYWORDS_RIGHT = ("right", "右室", "供給", "第1室", "c1", "zone #1")
_ROLE_KEYWORDS_MECH = ("mech", "seal", "throat", "機構", "自己シール", "連通", "スロート", "中央")
_ROLE_KEYWORDS_LEFT = ("left", "左室", "排出", "第2室", "c2", "tray", "受け皿", "zone #2")


def _infer_zone_role(
    zone_id: str,
    label: str,
    idx: int,
    explicit_role: Optional[str] = None,
    allow_positional_fallback: bool = True,
) -> dem_sim.ZoneRole:
    if explicit_role:
        role_map = {
            "right-chamber": dem_sim.ZoneRole.RightChamber,
            "mechanism": dem_sim.ZoneRole.Mechanism,
            "left-chamber": dem_sim.ZoneRole.LeftChamber,
            "custom": dem_sim.ZoneRole.Custom,
        }
        if explicit_role in role_map:
            return role_map[explicit_role]
    text = f"{zone_id} {label}".lower()
    if any(k in text for k in _ROLE_KEYWORDS_RIGHT):
        return dem_sim.ZoneRole.RightChamber
    if any(k in text for k in _ROLE_KEYWORDS_MECH):
        return dem_sim.ZoneRole.Mechanism
    if any(k in text for k in _ROLE_KEYWORDS_LEFT):
        return dem_sim.ZoneRole.LeftChamber
    if "zone-mesh" in text or "メッシュ" in text:
        return dem_sim.ZoneRole.Custom
    if not allow_positional_fallback:
        return dem_sim.ZoneRole.Custom
    if idx == 0:
        return dem_sim.ZoneRole.RightChamber
    if idx == 1:
        return dem_sim.ZoneRole.LeftChamber
    if idx == 2:
        return dem_sim.ZoneRole.Mechanism
    return dem_sim.ZoneRole.Custom


def _parse_stl_bytes_raw(raw: bytes, z_up_to_y_up: bool) -> List[float]:
    verts: List[float] = []

    def push_pt(x: float, y: float, z: float) -> None:
        if z_up_to_y_up:
            verts.extend((x, z, -y))
        else:
            verts.extend((x, y, z))

    is_ascii = False
    if len(raw) >= 6:
        head = raw[:256].decode("utf-8", errors="ignore").lower()
        if "solid" in head and ("facet" in head or "vertex" in head):
            if len(raw) >= 84:
                tri_cnt = struct.unpack_from("<I", raw, 80)[0]
                if 84 + tri_cnt * 50 != len(raw):
                    is_ascii = True
            else:
                is_ascii = True

    if is_ascii:
        text = raw.decode("utf-8", errors="ignore")
        tri: List[Tuple[float, float, float]] = []
        for line in text.splitlines():
            parts = line.strip().split()
            if len(parts) >= 4 and parts[0] == "vertex":
                tri.append((float(parts[1]), float(parts[2]), float(parts[3])))
                if len(tri) == 3:
                    for vx, vy, vz in tri:
                        push_pt(vx, vy, vz)
                    tri.clear()
    else:
        if len(raw) < 84:
            raise ValueError("Invalid binary STL buffer")
        tri_cnt = struct.unpack_from("<I", raw, 80)[0]
        avail = min(tri_cnt, (len(raw) - 84) // 50)
        for t in range(avail):
            off = 84 + t * 50 + 12
            for v in range(3):
                vx, vy, vz = struct.unpack_from("<fff", raw, off + v * 12)
                push_pt(vx, vy, vz)
    return verts


def _parse_3mf_bytes_raw(
    raw: bytes,
    name: str,
    z_up_to_y_up: bool,
    part_roles: Dict[str, str],
    default_role: str = "rotating",
    part_materials: Optional[Dict[str, int]] = None,
    default_material_id: int = 0,
) -> List[Tuple[str, bool, int, List[float]]]:
    chunks: List[Tuple[str, bool, int, List[float]]] = []
    pm = part_materials or {}
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        model_files = [n for n in zf.namelist() if n.lower().endswith(".model")]
        if not model_files:
            raise ValueError(f"No .model file inside 3MF: {name}")
        root = ET.fromstring(zf.read(model_files[0]))
        cad_unit = root.attrib.get("unit")
        if cad_unit and cad_unit.lower() not in ("millimeter", "millimetre", "mm"):
            # Suggestion only: never auto-convert, the declared unit may be wrong.
            _unit_warning(
                f"3MF declares unit={cad_unit!r}, not millimeter. Coordinates "
                "are interpreted per customMesh scale settings; verify the "
                "physical dimensions before running."
            )
        ns = {"m": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"}
        objects = root.findall(".//m:resources/m:object", ns)
        if not objects:
            objects = root.findall(".//{*}object")

        for idx, obj in enumerate(objects):
            mesh = obj.find("{*}mesh")
            if mesh is None:
                continue
            pts: List[Tuple[float, float, float]] = []
            for v_el in mesh.findall(".//{*}vertex"):
                x = float(v_el.attrib.get("x", "0"))
                y = float(v_el.attrib.get("y", "0"))
                z = float(v_el.attrib.get("z", "0"))
                if z_up_to_y_up:
                    pts.append((x, z, -y))
                else:
                    pts.append((x, y, z))

            verts: List[float] = []
            for t_el in mesh.findall(".//{*}triangle"):
                i1 = int(t_el.attrib["v1"])
                i2 = int(t_el.attrib["v2"])
                i3 = int(t_el.attrib["v3"])
                for vi in (i1, i2, i3):
                    verts.extend(pts[vi])

            if not verts:
                continue
            obj_name = obj.attrib.get("name") or f"{name}-part-{idx + 1}"
            obj_id = obj.attrib.get("id", str(idx + 1))
            role = (
                part_roles.get(f"obj-{obj_id}")
                or part_roles.get(obj_id)
                or part_roles.get(obj_name)
                or part_roles.get(f"component-{idx + 1}")
                or default_role
            )
            mat_id = default_material_id
            for mk in (f"obj-{obj_id}", obj_id, obj_name, f"component-{idx + 1}"):
                if mk in pm:
                    mat_id = int(pm[mk])
                    break
            chunks.append((obj_name, role == "stationary", mat_id, verts))
    return chunks


def _compute_raw_bounds(chunks: List[Tuple[str, bool, int, List[float]]]) -> Tuple[float, float, float, float, float, float]:
    min_x = float("inf")
    max_x = float("-inf")
    min_y = float("inf")
    max_y = float("-inf")
    min_z = float("inf")
    max_z = float("-inf")
    for _, _, _, verts in chunks:
        for i in range(0, len(verts), 3):
            x, y, z = verts[i], verts[i + 1], verts[i + 2]
            if x < min_x:
                min_x = x
            if x > max_x:
                max_x = x
            if y < min_y:
                min_y = y
            if y > max_y:
                max_y = y
            if z < min_z:
                min_z = z
            if z > max_z:
                max_z = z
    return min_x, max_x, min_y, max_y, min_z, max_z


def _resolve_unit_scale_factor(
    scale_mode: str,
    unit_conv: Optional[str],
    max_dim: float,
    target_max_span: float,
    user_scale: float,
    mm_per_unit: Optional[float] = None,
) -> float:
    if scale_mode != "real-mm":
        return (target_max_span / max(1e-9, max_dim)) * user_scale
    # Precedence (shared with threeMFLoader.ts): an explicit positive
    # mmPerUnit is authoritative; unitConversion is a preset/display label
    # and only fills in when mmPerUnit is absent.
    if mm_per_unit is not None and mm_per_unit > 0:
        return (1.0 / mm_per_unit) * user_scale

    resolved = unit_conv or ("100mm-per-unit" if max_dim >= 25.0 else "raw-1to1")
    if resolved in ("100mm-per-unit", "100mm"):
        base_factor = 0.01
    elif resolved in ("1000mm-per-m", "1000mm"):
        base_factor = 0.001
    else:
        base_factor = 1.0
    return base_factor * user_scale


def _unit_warning(message: str) -> None:
    warnings.warn(message, UserWarning, stacklevel=3)
    print(f"[DEM][unit] WARNING: {message}", file=sys.stderr, flush=True)


def _check_unit_metadata(cm: dict, *, raw_cad: bool) -> Tuple[str, Optional[str], bool, Optional[float]]:
    """Validate CAD unit metadata; warn instead of silently rescaling.

    Returns (scale_mode, unit_conversion, legacy_fallback, mm_per_unit).
    Missing keys keep
    the legacy interpretation (auto / old real-mm conversion) so old saved
    files reproduce at their original scale, but always with a warning.
    """
    has_schema = isinstance(cm.get("unitSchemaVersion"), (int, float)) and float(cm["unitSchemaVersion"]) >= 2
    scale_mode_raw = cm.get("scaleMode")
    unit_conv = cm.get("unitConversion")
    mm_per_unit = cm.get("mmPerUnit")
    legacy = bool(cm.get("legacyUnitFallback")) or (
        not has_schema
        and (scale_mode_raw is None or (scale_mode_raw == "real-mm" and unit_conv is None and mm_per_unit is None))
    )
    if scale_mode_raw is None:
        _unit_warning(
            "customMesh.scaleMode is missing; interpreting CAD with the legacy "
            "auto-fit scale (max span -> 7.2 internal units), NOT SI real size. "
            "Re-save from the Web UI or set scaleMode='real-mm', "
            "unitConversion='1000mm-per-m', mmPerUnit=1000 for real size."
        )
        scale_mode = "auto"
    else:
        scale_mode = str(scale_mode_raw)
    if scale_mode == "real-mm" and unit_conv is None and mm_per_unit is None:
        _unit_warning(
            "customMesh.unitConversion/mmPerUnit are missing for real-mm mode; "
            "using the legacy conversion (100mm-per-unit, or raw-1to1 for small "
            "models), which is NOT SI real size."
        )
    if mm_per_unit is not None:
        try:
            mm_val = float(mm_per_unit)
        except (TypeError, ValueError):
            mm_val = 0.0
        expected = {"100mm-per-unit": 100.0, "1000mm-per-m": 1000.0, "raw-1to1": 1.0}.get(str(unit_conv))
        if expected is not None and mm_val > 0 and abs(mm_val - expected) > 1e-6:
            _unit_warning(
                f"customMesh.mmPerUnit={mm_val} disagrees with "
                f"unitConversion={unit_conv} (expected {expected}); "
                "mmPerUnit takes precedence."
            )
        if mm_val > 0:
            unit_conv = {100.0: "100mm-per-unit", 1000.0: "1000mm-per-m", 1.0: "raw-1to1"}.get(
                mm_val, unit_conv
            )
    mm_val_pos = None
    if mm_per_unit is not None:
        try:
            _v = float(mm_per_unit)
            mm_val_pos = _v if _v > 0 else None
        except (TypeError, ValueError):
            mm_val_pos = None
    is_si = scale_mode == "real-mm" and (
        mm_val_pos == 1000.0
        if mm_val_pos is not None
        else unit_conv in ("1000mm-per-m", "1000mm")
    )
    if not is_si:
        _unit_warning(
            f"Non-SI CAD scale (scaleMode={scale_mode}, "
            f"unitConversion={unit_conv}, mmPerUnit={mm_per_unit}): internal "
            "dimensions do not match real meters, so gravity/Froude number "
            "differ from the physical apparatus. Use real-mm + 1000mm-per-m "
            "for apparatus comparison."
        )
    return scale_mode, unit_conv, legacy, mm_val_pos


def _decode_custom_mesh_parts(
    cm: dict,
) -> Tuple[List[dem_sim.MeshPart3D], dem_sim.DomainBounds3D]:
    z_up = bool(cm.get("zUpToYUp", True))
    scale_mode, unit_conv, _legacy, mm_per_unit = _check_unit_metadata(cm, raw_cad=True)
    user_scale = float(cm.get("scale", 1.0))
    target_max_span = float(cm.get("targetMaxSpan", 7.2))
    preserve_origin = bool(cm.get("preserveOrigin", False))
    part_roles = cm.get("partRoles", {}) or {}
    part_materials = cm.get("partMaterials", {}) or {}
    default_primary_mat = int(cm.get("materialId", cm.get("material_id", 0)))

    raw = base64.b64decode(cm["dataBase64"])
    name = str(cm.get("name", "custom.stl"))

    primary_chunks: List[Tuple[str, bool, int, List[float]]] = []
    if name.lower().endswith(".stl"):
        role = part_roles.get("component-1") or part_roles.get("primary") or "rotating"
        mat_id = int(
            part_materials.get(
                "component-1",
                part_materials.get("primary", part_materials.get(name, default_primary_mat)),
            )
        )
        primary_chunks.append((name, role == "stationary", mat_id, _parse_stl_bytes_raw(raw, z_up)))
    else:
        primary_chunks.extend(
            _parse_3mf_bytes_raw(raw, name, z_up, part_roles, "rotating", part_materials, default_primary_mat)
        )

    extra_chunks: List[Tuple[str, bool, int, List[float]]] = []
    for extra in cm.get("extraParts", []):
        ex_raw = base64.b64decode(extra["dataBase64"])
        ex_name = str(extra.get("name", "extra.stl"))
        ex_role = str(extra.get("role", "stationary"))
        ex_mat = int(extra.get("materialId", extra.get("material_id", part_materials.get(ex_name, 0))))
        if ex_name.lower().endswith(".stl"):
            extra_chunks.append((ex_name, ex_role == "stationary", ex_mat, _parse_stl_bytes_raw(ex_raw, z_up)))
        else:
            extra_chunks.extend(_parse_3mf_bytes_raw(ex_raw, ex_name, z_up, {}, ex_role, part_materials, ex_mat))

    all_chunks = primary_chunks + extra_chunks
    if not all_chunks:
        raise ValueError(f"No mesh geometry found in {name}")

    p_min_x, p_max_x, p_min_y, p_max_y, p_min_z, p_max_z = _compute_raw_bounds(
        primary_chunks if primary_chunks else all_chunks
    )
    max_dim = max(p_max_x - p_min_x, p_max_y - p_min_y, p_max_z - p_min_z)
    if max_dim <= 1e-9:
        p_min_x, p_max_x, p_min_y, p_max_y, p_min_z, p_max_z = _compute_raw_bounds(all_chunks)
        max_dim = max(p_max_x - p_min_x, p_max_y - p_min_y, p_max_z - p_min_z)

    cx = 0.0 if preserve_origin else 0.5 * (p_min_x + p_max_x)
    cy = 0.0 if preserve_origin else 0.5 * (p_min_y + p_max_y)
    cz = 0.0 if preserve_origin else 0.5 * (p_min_z + p_max_z)

    uniform_scale = _resolve_unit_scale_factor(scale_mode, unit_conv, max_dim, target_max_span, user_scale, mm_per_unit)

    parts: List[dem_sim.MeshPart3D] = []
    for p_name, is_stat, mat_id, verts in all_chunks:
        scaled = [0.0] * len(verts)
        for i in range(0, len(verts), 3):
            scaled[i] = (verts[i] - cx) * uniform_scale
            scaled[i + 1] = (verts[i + 1] - cy) * uniform_scale
            scaled[i + 2] = (verts[i + 2] - cz) * uniform_scale
        mp = dem_sim.MeshPart3D()
        mp.name = p_name
        mp.is_stationary = is_stat
        mp.material_id = int(mat_id)
        mp.vertices = scaled
        parts.append(mp)

    bounds = dem_sim.compute_mesh_bounds(parts)
    return parts, bounds


def _parse_inline_mesh_parts(raw_parts: List[dict]) -> Tuple[List[dem_sim.MeshPart3D], dem_sim.DomainBounds3D]:
    # Vertices arrive already converted to internal SI units by the Web UI;
    # unit metadata on this path is logging/validation only. Never rescale
    # here (that would double-apply 1/mmPerUnit).
    parts: List[dem_sim.MeshPart3D] = []
    for idx, rp in enumerate(raw_parts):
        mp = dem_sim.MeshPart3D()
        mp.name = str(rp.get("name", f"part-{idx + 1}"))
        mp.is_stationary = bool(rp.get("isStationary", rp.get("role") == "stationary"))
        mp.material_id = int(rp.get("materialId", rp.get("material_id", 0)))
        mp.vertices = [float(v) for v in rp.get("vertices", [])]
        if mp.vertices:
            parts.append(mp)
    if not parts:
        raise ValueError("Inline meshParts provided but contained zero vertices.")
    bounds = dem_sim.compute_mesh_bounds(parts)
    return parts, bounds


def build_preset_and_params_from_dict(
    data: Dict[str, Any],
    density_override_kg_m3: Optional[float] = None,
) -> Tuple[dem_sim.PresetDefinition, dem_sim.SimParams]:
    """Builds C++ PresetDefinition and SimParams from an in-memory project/config dict."""
    raw_p = data.get("params", {}) or {}
    cpp_p = data.get("cpp", {}) or raw_p.get("cpp", {}) or {}
    params = dem_sim.SimParams()

    preset_map = {
        "hopper": dem_sim.PresetId.Hopper,
        "two-chamber": dem_sim.PresetId.TwoChamber,
        "rotating-drum": dem_sim.PresetId.RotatingDrum,
        "rotary-kiln": dem_sim.PresetId.RotaryKiln,
        "custom-3mf": dem_sim.PresetId.CustomMesh,
    }
    params.preset_id = preset_map.get(raw_p.get("presetId", "hopper"), dem_sim.PresetId.Hopper)

    raw_g = float(raw_p.get("gravity", 9.80665))
    params.gravity = raw_g
    params.air_drag = float(raw_p.get("airDrag", 0.0))
    params.inflow_rate = float(raw_p.get("inflowRate", 0.0))
    params.drum_speed = float(raw_p.get("drumSpeed", 0.0))

    motion_map = {
        "none": dem_sim.MeshMotionMode.Stationary,
        "rotate-x": dem_sim.MeshMotionMode.RotateX,
        "rotate-y": dem_sim.MeshMotionMode.RotateY,
        "rotate-z": dem_sim.MeshMotionMode.RotateZ,
        "vibrate-x": dem_sim.MeshMotionMode.VibrateX,
        "vibrate-y": dem_sim.MeshMotionMode.VibrateY,
    }
    params.mesh_motion_mode = motion_map.get(
        raw_p.get("meshMotionMode", "none"), dem_sim.MeshMotionMode.Stationary
    )
    params.mesh_motion_speed = float(raw_p.get("meshMotionSpeed", 0.0))
    params.mesh_vibration_amp = float(raw_p.get("meshVibrationAmp", 0.0))
    init_angle = cpp_p.get(
        "initialRotationAngleDeg",
        cpp_p.get(
            "initial_rotation_angle_deg",
            raw_p.get("initialRotationAngleDeg", raw_p.get("initial_rotation_angle_deg", 0.0)),
        ),
    )
    params.initial_rotation_angle_deg = float(init_angle)

    # C++ engine numerical / physics configuration
    contact_str = str(cpp_p.get("contactModel", raw_p.get("contactModel", "hertz-mindlin"))).lower()
    params.contact_model = (
        dem_sim.ContactModel.Linear if contact_str == "linear" else dem_sim.ContactModel.HertzMindlin
    )
    rolling_str = str(cpp_p.get("rollingModel", raw_p.get("rollingModel", "type-c"))).lower()
    params.rolling_model = (
        dem_sim.RollingModel.CoulombSimple
        if rolling_str in ("coulomb", "coulomb-simple", "simple")
        else dem_sim.RollingModel.TypeCElasticPlastic
    )
    if "fixedDtSub" in cpp_p and float(cpp_p["fixedDtSub"]) > 0.0:
        params.fixed_dt_sub = float(cpp_p["fixedDtSub"])
    if "rayleighFraction" in cpp_p and float(cpp_p["rayleighFraction"]) > 0.0:
        params.rayleigh_fraction = float(cpp_p["rayleighFraction"])
    if "maxSubsteps" in cpp_p and int(cpp_p["maxSubsteps"]) > 0:
        params.max_substeps = int(cpp_p["maxSubsteps"])
    if "enableKnCap" in cpp_p:
        params.enable_kn_cap = bool(cpp_p["enableKnCap"])
    if "enableDepenetration" in cpp_p:
        params.enable_depenetration = bool(cpp_p["enableDepenetration"])
    if "enableOpenMP" in cpp_p:
        params.enable_openmp = bool(cpp_p["enableOpenMP"])
    if "numThreads" in cpp_p:
        params.num_threads = int(cpp_p["numThreads"])
    if "seed" in cpp_p:
        params.seed = int(cpp_p["seed"])

    raw_settle = cpp_p.get("settling") or data.get("settling")
    if isinstance(raw_settle, dict):
        sc = params.settling
        sc.enabled = bool(raw_settle.get("enabled", sc.enabled))
        if "waitForSpawners" in raw_settle:
            sc.wait_for_spawners = bool(raw_settle["waitForSpawners"])
        if "maxSettlingTimeSec" in raw_settle:
            sc.max_settling_time_s = float(raw_settle["maxSettlingTimeSec"])
        if "minSettlingTimeSec" in raw_settle:
            sc.min_settling_time_s = float(raw_settle["minSettlingTimeSec"])
        if "velocityThresholdMS" in raw_settle:
            sc.velocity_threshold_m_s = float(raw_settle["velocityThresholdMS"])
        if "kePerParticleTolJ" in raw_settle:
            sc.ke_per_particle_tol_j = float(raw_settle["kePerParticleTolJ"])
        if "settlingAirDrag" in raw_settle:
            sc.settling_air_drag = float(raw_settle["settlingAirDrag"])
        if "rampUpTimeSec" in raw_settle:
            sc.ramp_up_time_s = float(raw_settle["rampUpTimeSec"])
        params.settling = sc

    # Particle types
    scale_mult = float(raw_p.get("particleScale", 1.0))
    raw_types = raw_p.get("particleTypes", [])
    types_arr = list(params.particle_types)
    youngs_override = cpp_p.get("youngsModulusPa")
    poisson_override = cpp_p.get("poissonRatio")
    for idx in range(min(3, len(raw_types))):
        rt = raw_types[idx]
        tc = types_arr[idx]
        tc.enabled = bool(rt.get("enabled", tc.enabled))
        tc.label = str(rt.get("label", tc.label))
        tc.ratio = float(rt.get("ratio", tc.ratio))
        tc.base_radius = float(rt.get("baseRadius", tc.base_radius)) * scale_mult
        raw_rho = float(rt.get("density", tc.density))
        if density_override_kg_m3 is not None:
            tc.density = float(density_override_kg_m3)
        else:
            if raw_rho < 50.0:
                warnings.warn(
                    f"Legacy Web density={raw_rho} detected for {tc.label}. "
                    "Use SI density (kg/m^3, e.g. 1150.0) for real particle mass.",
                    stacklevel=2,
                )
            tc.density = raw_rho
        if "youngsModulusPa" in rt:
            tc.youngs_modulus = float(rt["youngsModulusPa"])
        elif youngs_override is not None:
            tc.youngs_modulus = float(youngs_override)
        if "poissonRatio" in rt:
            tc.poisson_ratio = float(rt["poissonRatio"])
        elif poisson_override is not None:
            tc.poisson_ratio = float(poisson_override)
        tc.psd_spread = float(rt.get("psdSpread", tc.psd_spread))
        tc.psd_sigma = float(rt.get("psdSigma", tc.psd_sigma))
        psd_mode = rt.get("psdMode", "fixed")
        tc.psd_mode = {
            "fixed": dem_sim.ParticleDistType.Fixed,
            "uniform": dem_sim.ParticleDistType.Uniform,
            "normal": dem_sim.ParticleDistType.Normal,
        }.get(psd_mode, dem_sim.ParticleDistType.Fixed)
        types_arr[idx] = tc
    params.particle_types = types_arr

    # Interaction matrix
    im = params.interaction_matrix
    if "wallYoungsModulusPa" in cpp_p:
        im.wall_youngs_modulus = float(cpp_p["wallYoungsModulusPa"])
    if "wallPoissonRatio" in cpp_p:
        im.wall_poisson_ratio = float(cpp_p["wallPoissonRatio"])
    raw_im = raw_p.get("interactionMatrix", {}) or {}
    raw_pairs = raw_im.get("pairs", {}) or {}

    global_restitution = float(raw_p.get("restitution", 0.35))
    global_sliding = float(raw_p.get("friction", raw_p.get("slidingFriction", 0.55)))
    global_rolling = float(raw_p.get("rollingFriction", cpp_p.get("rollingFriction", 0.10)))
    global_alpha_r = float(
        raw_p.get(
            "rollingStiffnessRatio",
            cpp_p.get("rollingStiffnessRatio", cpp_p.get("rolling_stiffness_ratio", 1.0)),
        )
    )
    global_eta_r = float(
        raw_p.get(
            "rollingDampingRatio",
            cpp_p.get("rollingDampingRatio", cpp_p.get("rolling_damping_ratio", 0.3)),
        )
    )
    global_cohesion = float(raw_p.get("cohesion", 0.0))

    def to_pair(d: dict, default_rolling: float = 0.02) -> dem_sim.PairInteraction:
        pi = dem_sim.PairInteraction()
        pi.restitution = float(d.get("restitution", global_restitution))
        pi.sliding_friction = float(
            d.get("slidingFriction", d.get("sliding_friction", global_sliding))
        )
        pi.rolling_friction = float(
            d.get("rollingFriction", d.get("rolling_friction", default_rolling))
        )
        pi.rolling_stiffness_ratio = float(
            d.get(
                "rollingStiffnessRatio",
                d.get("rolling_stiffness_ratio", global_alpha_r),
            )
        )
        pi.rolling_damping_ratio = float(
            d.get(
                "rollingDampingRatio",
                d.get("rolling_damping_ratio", global_eta_r),
            )
        )
        pi.cohesion = float(d.get("cohesion", global_cohesion))
        return pi

    has_global_contact_overrides = any(
        k in raw_p
        for k in (
            "friction",
            "slidingFriction",
            "restitution",
            "rollingFriction",
            "rollingStiffnessRatio",
            "rollingDampingRatio",
            "cohesion",
        )
    ) or any(
        k in cpp_p
        for k in (
            "rollingFriction",
            "rollingStiffnessRatio",
            "rolling_stiffness_ratio",
            "rollingDampingRatio",
            "rolling_damping_ratio",
        )
    )

    fallback_pair = to_pair({}, default_rolling=global_rolling)
    key_grid = [
        ["aa", "ab", "ac"],
        ["ab", "bb", "bc"],
        ["ac", "bc", "cc"],
    ]
    if raw_pairs:
        p_list = list(im.particle_pairs)
        for ti in range(3):
            for tj in range(3):
                k = key_grid[ti][tj]
                if k in raw_pairs:
                    p_list[ti * 3 + tj] = to_pair(raw_pairs[k])
                elif has_global_contact_overrides:
                    p_list[ti * 3 + tj] = fallback_pair
        im.particle_pairs = p_list

        w_list = list(im.wall_pairs)
        for ti, wk in enumerate(("aWall", "bWall", "cWall")):
            if wk in raw_pairs:
                w_list[ti] = to_pair(raw_pairs[wk])
            elif has_global_contact_overrides:
                w_list[ti] = fallback_pair
        im.wall_pairs = w_list
    elif has_global_contact_overrides:
        warnings.warn(
            "interactionMatrix.pairs is omitted; applying top-level params.friction / restitution "
            "(and rolling parameters) as fallback to all particle and wall pairs.",
            stacklevel=2,
        )
        im.particle_pairs = [fallback_pair for _ in range(9)]
        im.wall_pairs = [fallback_pair for _ in range(3)]

    raw_wall_mats = raw_im.get("wallMaterials") or cpp_p.get("wallMaterials") or []
    if raw_wall_mats:
        wm_list: List[dem_sim.WallMaterialConfig] = []
        for idx, rwm in enumerate(raw_wall_mats):
            wm = dem_sim.WallMaterialConfig()
            wm.label = str(rwm.get("label", f"Wall Material #{idx}"))
            wm.youngs_modulus = float(
                rwm.get("youngsModulusPa", rwm.get("youngs_modulus", im.wall_youngs_modulus))
            )
            wm.poisson_ratio = float(
                rwm.get("poissonRatio", rwm.get("poisson_ratio", im.wall_poisson_ratio))
            )
            wm_pairs_raw = rwm.get("pairs", {}) or {}
            base_wm_pair = to_pair(rwm, default_rolling=global_rolling)
            p_arr = [base_wm_pair, base_wm_pair, base_wm_pair]
            for ti, wk in enumerate(("aWall", "bWall", "cWall")):
                if wk in wm_pairs_raw:
                    merged = dict(rwm)
                    merged.update(wm_pairs_raw[wk])
                    p_arr[ti] = to_pair(merged, default_rolling=global_rolling)
            wm.particle_pairs = p_arr
            wm_list.append(wm)
        im.wall_materials = wm_list

    params.interaction_matrix = im

    # Preset & custom mesh (inline Web-parsed triangles OR saved customMesh STL/3MF OR Web presetGeometry)
    inline_parts = data.get("meshParts")
    cm = data.get("customMesh")
    pg = data.get("presetGeometry")
    if inline_parts and params.preset_id == dem_sim.PresetId.CustomMesh:
        if isinstance(cm, dict) and cm:
            _check_unit_metadata(cm, raw_cad=False)
        parts, bounds = _parse_inline_mesh_parts(inline_parts)
        preset = dem_sim.make_custom_mesh_preset(
            str(cm.get("name", "custom")) if isinstance(cm, dict) else "custom",
            parts,
            bounds,
            bool(cm.get("addFloor", False)) if isinstance(cm, dict) else False,
            params.mesh_motion_mode,
        )
    elif cm and params.preset_id == dem_sim.PresetId.CustomMesh:
        parts, bounds = _decode_custom_mesh_parts(cm)
        preset = dem_sim.make_custom_mesh_preset(
            str(cm.get("name", "custom")),
            parts,
            bounds,
            bool(cm.get("addFloor", False)),
            params.mesh_motion_mode,
        )
    elif isinstance(pg, dict):
        preset = dem_sim.PresetDefinition()
        preset.id = params.preset_id
        preset.name = str(pg.get("name", "Web Preset"))
        rb = pg.get("bounds", {}) or {}
        b = dem_sim.DomainBounds3D()
        b.min_x = float(rb.get("minX", -5.0))
        b.max_x = float(rb.get("maxX", 5.0))
        b.min_y = float(rb.get("minY", -5.0))
        b.max_y = float(rb.get("maxY", 5.0))
        b.min_z = float(rb.get("minZ", -5.0))
        b.max_z = float(rb.get("maxZ", 5.0))
        preset.bounds = b

        quads = []
        for q in pg.get("quads", []):
            qw = dem_sim.QuadWall3D()
            qw.center = dem_sim.Vec3(float(q["center"]["x"]), float(q["center"]["y"]), float(q["center"]["z"]))
            qw.u_axis = dem_sim.Vec3(float(q["uAxis"]["x"]), float(q["uAxis"]["y"]), float(q["uAxis"]["z"]))
            qw.v_axis = dem_sim.Vec3(float(q["vAxis"]["x"]), float(q["vAxis"]["y"]), float(q["vAxis"]["z"]))
            qw.normal = dem_sim.Vec3(float(q["normal"]["x"]), float(q["normal"]["y"]), float(q["normal"]["z"]))
            qw.half_u = float(q["halfU"])
            qw.half_v = float(q["halfV"])
            qw.rotating = bool(q.get("rotating", False))
            quads.append(qw)
        preset.quads = quads

        cyls = []
        for c in pg.get("cylinders", []):
            cw = dem_sim.CylinderWall3D()
            cw.center = dem_sim.Vec3(float(c["center"]["x"]), float(c["center"]["y"]), float(c["center"]["z"]))
            cw.radius = float(c["radius"])
            cw.half_length = float(c["halfLength"])
            cw.closed_caps = bool(c.get("closedCaps", True))
            cw.rotating = bool(c.get("rotating", False))
            cyls.append(cw)
        preset.cylinders = cyls

        cones = []
        for cn in pg.get("cones", []):
            cw = dem_sim.ConeWall3D()
            cw.center = dem_sim.Vec3(float(cn.get("centerX", 0.0)), 0.0, float(cn.get("centerZ", 0.0)))
            cw.y_bottom = float(cn["yBottom"])
            cw.y_top = float(cn["yTop"])
            cw.r_bottom = float(cn["rBottom"])
            cw.r_top = float(cn["rTop"])
            cw.rotating = False
            cones.append(cw)
        preset.cones = cones

        preset.has_rotating_drum = bool(pg.get("hasRotatingDrum", False))
        dc = pg.get("drumCenter") or {"x": 0.0, "y": 0.0, "z": 0.0}
        preset.drum_center = dem_sim.Vec3(float(dc.get("x", 0.0)), float(dc.get("y", 0.0)), float(dc.get("z", 0.0)))
        preset.drum_radius = float(pg.get("drumRadius", 0.0))
        preset.drum_half_length = float(pg.get("drumHalfLength", 0.0))
        preset.default_drum_speed = float(pg.get("defaultDrumSpeed", 0.0))

        inf = pg.get("initialFill")
        if isinstance(inf, dict) and (int(inf.get("count", 0)) > 0 or float(inf.get("targetMassKg", 0.0)) > 0.0):
            ic = dem_sim.InitialFillConfig()
            ic.enabled = True
            ic.is_cylinder = inf.get("shape") == "cylinder"
            box = dem_sim.DomainBounds3D()
            box.min_x = float(inf.get("minX", -1.0))
            box.max_x = float(inf.get("maxX", 1.0))
            box.min_y = float(inf.get("minY", -1.0))
            box.max_y = float(inf.get("maxY", 1.0))
            box.min_z = float(inf.get("minZ", -1.0))
            box.max_z = float(inf.get("maxZ", 1.0))
            ic.box = box
            ctr = inf.get("center") or {
                "x": 0.5 * (box.min_x + box.max_x),
                "y": 0.5 * (box.min_y + box.max_y),
                "z": 0.5 * (box.min_z + box.max_z),
            }
            ic.center = dem_sim.Vec3(float(ctr.get("x", 0.0)), float(ctr.get("y", 0.0)), float(ctr.get("z", 0.0)))
            ic.radius = float(inf.get("radius", 0.5 * (box.max_x - box.min_x)))
            ic.half_length = float(inf.get("halfLength", 0.5 * (box.max_z - box.min_z)))
            ic.count = int(inf.get("count", 0))
            ic.target_mass_kg = float(inf.get("targetMassKg", 0.0))
            tz = str(inf.get("targetZone", "custom")).lower()
            ic.target_zone = (
                dem_sim.InitialFillTargetZone.RightChamber
                if tz in ("right", "right-chamber")
                else (
                    dem_sim.InitialFillTargetZone.LeftChamber
                    if tz in ("left", "left-chamber")
                    else dem_sim.InitialFillTargetZone.CustomBounds
                )
            )
            ic.avoid_mesh_collision = bool(inf.get("avoidMeshCollision", True))
            preset.initial_fill = ic

        mg = pg.get("measurementGate")
        if isinstance(mg, dict):
            g = dem_sim.MeasurementGate3D()
            g.axis = {
                "x": dem_sim.GateAxis.X,
                "y": dem_sim.GateAxis.Y,
                "z": dem_sim.GateAxis.Z,
            }.get(mg.get("axis", "z"), dem_sim.GateAxis.Z)
            g.value = float(mg.get("value", 0.0))
            g.min_a = float(mg.get("minA", -10.0))
            g.max_a = float(mg.get("maxA", 10.0))
            g.min_b = float(mg.get("minB", -10.0))
            g.max_b = float(mg.get("maxB", 10.0))
            g.label = str(mg.get("label", "Gate"))
            g.forward_positive = bool(mg.get("direction", 1) >= 0)
            preset.measurement_gate = g
    else:
        preset = dem_sim.get_preset(params.preset_id)

    # Top-level batch initialFill override (supports CustomMesh two-stage experiments)
    top_inf = data.get("initialFill") or cpp_p.get("initialFill")
    if isinstance(top_inf, dict) and bool(top_inf.get("enabled", True)) and (
        int(top_inf.get("count", 0)) > 0
        or float(top_inf.get("targetMassKg", 0.0)) > 0.0
        or int(top_inf.get("rightCount", 0)) > 0
        or int(top_inf.get("leftCount", 0)) > 0
    ):
        ic = dem_sim.InitialFillConfig()
        ic.enabled = True
        ic.count = int(top_inf.get("count", 0))
        ic.right_count = max(0, int(top_inf.get("rightCount", 0)))
        ic.left_count = max(0, int(top_inf.get("leftCount", 0)))
        raw_rpt = top_inf.get("rightParticleType", -1)
        raw_lpt = top_inf.get("leftParticleType", -1)
        ic.right_particle_type = int(raw_rpt) if raw_rpt in (0, 1, 2) else -1
        ic.left_particle_type = int(raw_lpt) if raw_lpt in (0, 1, 2) else -1
        ic.target_mass_kg = float(top_inf.get("targetMassKg", 0.0))
        tz = str(top_inf.get("targetZone", "right-chamber")).lower()
        ic.target_zone = (
            dem_sim.InitialFillTargetZone.RightChamber
            if tz in ("right", "right-chamber")
            else (
                dem_sim.InitialFillTargetZone.LeftChamber
                if tz in ("left", "left-chamber")
                else dem_sim.InitialFillTargetZone.CustomBounds
            )
        )
        ic.avoid_mesh_collision = bool(top_inf.get("avoidMeshCollision", True))
        ic.is_cylinder = bool(top_inf.get("shape") == "cylinder")
        preset.initial_fill = ic

    # Spawn points
    raw_sp = data.get("spawnPoints", [])
    if raw_sp:
        sps = []
        for idx, s in enumerate(raw_sp):
            sp = dem_sim.SpawnPoint3D()
            sp.id = str(s.get("id", f"sp-{idx + 1}"))
            sp.label = str(s.get("name", f"Spawn #{idx + 1}"))
            sp.x = float(s.get("x", 0.0))
            sp.y = float(s.get("y", 0.0))
            sp.z = float(s.get("z", 0.0))
            sp.radius = float(s.get("radius", 0.05))
            sp.quantity = int(s.get("quantity", 0))
            sp.rate = float(s.get("rate", 180.0))
            sp.use_global_rate = bool(s.get("useGlobalRate", False))
            sp.enabled = bool(s.get("enabled", True))
            raw_pt = s.get("particleType", -1)
            sp.particle_type = int(raw_pt) if raw_pt in (0, 1, 2) else -1
            sp.spawn_order = (
                dem_sim.SpawnOrder.Layered
                if s.get("spawnOrder") == "layered"
                else dem_sim.SpawnOrder.Random
            )
            iv = s.get("initialVelocity", [0.0, -0.5, 0.0])
            sp.initial_velocity = dem_sim.Vec3(float(iv[0]), float(iv[1]), float(iv[2]))
            sp.spread_angle_deg = float(s.get("spreadAngle", 15.0))
            sps.append(sp)
        preset.spawn_points = sps

    # Zones
    raw_z = data.get("zones", [])
    if raw_z:
        all_role_keywords = _ROLE_KEYWORDS_RIGHT + _ROLE_KEYWORDS_MECH + _ROLE_KEYWORDS_LEFT
        has_assigned_roles = any(
            bool(z.get("role"))
            or any(
                k in f"{z.get('id', '')} {z.get('label', '')}".lower()
                for k in all_role_keywords
            )
            for z in raw_z
        )
        zs = []
        for idx, z in enumerate(raw_z):
            rz = dem_sim.RegionZone3D()
            rz.id = str(z.get("id", f"zone-{idx + 1}"))
            rz.label = str(z.get("label", f"Zone #{idx + 1}"))
            rz.role = _infer_zone_role(
                rz.id,
                rz.label,
                idx,
                z.get("role"),
                allow_positional_fallback=not has_assigned_roles,
            )
            rz.shape = (
                dem_sim.ZoneShape.Cylinder
                if z.get("shape") == "cylinder"
                else dem_sim.ZoneShape.Box
            )
            ax = z.get("axis", "z")
            rz.axis = {
                "x": dem_sim.ZoneCylinderAxis.X,
                "y": dem_sim.ZoneCylinderAxis.Y,
                "z": dem_sim.ZoneCylinderAxis.Z,
            }.get(ax, dem_sim.ZoneCylinderAxis.Z)
            rz.x = float(z.get("x", 0.0))
            rz.y = float(z.get("y", 0.0))
            rz.z = float(z.get("z", 0.0))
            rz.half_x = float(z.get("halfX", 0.5))
            rz.half_y = float(z.get("halfY", 0.5))
            rz.half_z = float(z.get("halfZ", 0.5))
            rz.radius = float(z.get("radius", rz.half_x))
            rz.half_length = float(z.get("halfLength", rz.half_z))
            rz.self_seal_threshold = float(z.get("selfSealThreshold", 0.35))
            rz.enabled = bool(z.get("enabled", True))
            if z.get("effectiveVolumeM3") is not None:
                rz.effective_volume_m3 = float(z["effectiveVolumeM3"])
            if z.get("voidVolumeFraction") is not None:
                rz.void_volume_fraction = float(z["voidVolumeFraction"])
            if z.get("effectiveSealLengthM") is not None:
                rz.effective_seal_length_m = float(z["effectiveSealLengthM"])
            if z.get("autoCalibrateVolume") is not None:
                rz.auto_calibrate_volume = bool(z["autoCalibrateVolume"])
            zs.append(rz)
        preset.zones = zs

    return preset, params


def load_project_json(json_path: str, density_override_kg_m3: Optional[float] = None) -> Tuple[dem_sim.PresetDefinition, dem_sim.SimParams]:
    """Loads a Web-exported project JSON into C++ PresetDefinition and SimParams."""
    if not os.path.exists(json_path):
        raise FileNotFoundError(json_path)

    with open(json_path, "r", encoding="utf-8") as f:
        data = json.load(f)

    return build_preset_and_params_from_dict(data, density_override_kg_m3=density_override_kg_m3)

