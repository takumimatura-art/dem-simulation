"""Unit-metadata handling in project_loader: SI default path, legacy fallback, warnings."""

import base64
import os
import struct
import sys
import warnings

import pytest

CPP_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
for _p in (os.path.join(CPP_ROOT, "build"), os.path.join(CPP_ROOT, "python")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from project_loader import build_preset_and_params_from_dict  # noqa: E402


def _box_stl_bytes(sx=180.0, sy=120.0, sz=120.0) -> bytes:
    verts = [
        (0, 0, 0), (sx, 0, 0), (sx, sy, 0), (0, sy, 0),
        (0, 0, sz), (sx, 0, sz), (sx, sy, sz), (0, sy, sz),
    ]
    indices = [
        (0, 2, 1), (0, 3, 2), (4, 5, 6), (4, 6, 7),
        (0, 4, 7), (0, 7, 3), (1, 2, 6), (1, 6, 5),
        (0, 1, 5), (0, 5, 4), (3, 7, 6), (3, 6, 2),
    ]
    out = bytearray(80)
    out += struct.pack("<I", len(indices))
    for tri in indices:
        out += struct.pack("<fff", 0, 0, 1)
        for vi in tri:
            out += struct.pack("<fff", *verts[vi])
        out += struct.pack("<H", 0)
    return bytes(out)


def _project(custom_mesh: dict) -> dict:
    return {
        "params": {
            "presetId": "custom-3mf",
            "particleTypes": [
                {"enabled": True, "label": "A", "baseRadius": 0.003, "density": 1150.0}
            ],
        },
        "customMesh": custom_mesh,
    }


def _span(preset):
    xs, ys, zs = [], [], []
    for mp in preset.mesh_parts:
        v = list(mp.vertices)
        xs += v[0::3]
        ys += v[1::3]
        zs += v[2::3]
    return max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs)


def _cm(**kw):
    base = {
        "name": "box.stl",
        "zUpToYUp": False,
        "scale": 1.0,
        "addFloor": False,
        "dataBase64": base64.b64encode(_box_stl_bytes()).decode(),
    }
    base.update(kw)
    return base


def test_si_real_mm_gives_meter_dimensions_without_unit_warning():
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        preset, _ = build_preset_and_params_from_dict(
            _project(_cm(scaleMode="real-mm", unitConversion="1000mm-per-m",
                         mmPerUnit=1000, unitSchemaVersion=2, preserveOrigin=True))
        )
    assert _span(preset) == pytest.approx((0.18, 0.12, 0.12), abs=1e-6)
    assert not [w for w in caught if "unit" in str(w.message).lower()
                or "Non-SI" in str(w.message)]


def test_missing_scale_metadata_warns_and_keeps_legacy_auto_scale():
    with pytest.warns(UserWarning, match="scaleMode is missing"):
        preset, _ = build_preset_and_params_from_dict(_project(_cm()))
    assert max(_span(preset)) == pytest.approx(7.2, abs=1e-5)


def test_legacy_real_mm_without_conversion_warns_and_keeps_old_factor():
    with pytest.warns(UserWarning, match="legacy conversion"):
        preset, _ = build_preset_and_params_from_dict(
            _project(_cm(scaleMode="real-mm", preserveOrigin=True))
        )
    assert _span(preset)[0] == pytest.approx(1.8, abs=1e-6)  # 180mm x 0.01


def test_mm_per_unit_alone_selects_si_conversion():
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        preset, _ = build_preset_and_params_from_dict(
            _project(_cm(scaleMode="real-mm", mmPerUnit=1000,
                         unitSchemaVersion=2, preserveOrigin=True))
        )
    assert _span(preset)[0] == pytest.approx(0.18, abs=1e-6)


def _box_vertices(sx, sy, sz):
    v = [(0,0,0),(sx,0,0),(sx,sy,0),(0,sy,0),(0,0,sz),(sx,0,sz),(sx,sy,sz),(0,sy,sz)]
    idx = [(0,2,1),(0,3,2),(4,5,6),(4,6,7),(0,4,7),(0,7,3),
           (1,2,6),(1,6,5),(0,1,5),(0,5,4),(3,7,6),(3,6,2)]
    out = []
    for tri in idx:
        for vi in tri:
            out.extend(v[vi])
    return out


def test_inline_mesh_parts_si_vertices_not_rescaled():
    """meshParts vertices are already internal SI(m); metadata is log-only."""
    project = _project({
        "name": "box.stl", "scaleMode": "real-mm",
        "unitConversion": "1000mm-per-m", "mmPerUnit": 1000,
        "unitSchemaVersion": 2, "addFloor": False,
    })
    project["meshParts"] = [{
        "name": "box", "isStationary": False, "materialId": 0,
        "vertices": _box_vertices(0.18, 0.12, 0.12),
    }]
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        preset, _ = build_preset_and_params_from_dict(project)
    assert _span(preset) == pytest.approx((0.18, 0.12, 0.12), abs=1e-9)
    assert not [w for w in caught if "Non-SI" in str(w.message)]


def test_mm_per_unit_wins_over_contradictory_unit_conversion():
    with pytest.warns(UserWarning, match="mmPerUnit takes precedence"):
        preset, _ = build_preset_and_params_from_dict(
            _project(_cm(scaleMode="real-mm", unitConversion="100mm-per-unit",
                         mmPerUnit=1000, unitSchemaVersion=2, preserveOrigin=True))
        )
    assert _span(preset)[0] == pytest.approx(0.18, abs=1e-6)
    # Non-preset mmPerUnit: 180 / 500 = 0.36
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        preset2, _ = build_preset_and_params_from_dict(
            _project(_cm(scaleMode="real-mm", unitConversion="1000mm-per-m",
                         mmPerUnit=500, unitSchemaVersion=2, preserveOrigin=True))
        )
    assert _span(preset2)[0] == pytest.approx(0.36, abs=1e-6)


def test_legacy_explicit_resave_round_trip_keeps_old_span():
    """Old file -> explicit auto + legacyUnitFallback saved -> same span."""
    import json as _json
    path = os.path.join(CPP_ROOT, "..", "pre2_optimized.demsim.json")
    if not os.path.exists(path):
        pytest.skip("pre2 fixture not present")
    data = _json.load(open(path))
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        preset1, _ = build_preset_and_params_from_dict(data)
    span1 = sorted(_span(preset1))
    assert span1 == pytest.approx([4.8, 4.8, 7.2], abs=1e-3)
    # Simulate Web UI save without scale change: explicit auto, schema v2,
    # legacy flag preserved.
    cm = dict(data["customMesh"])
    cm.update(scaleMode="auto", unitConversion="100mm-per-unit",
              mmPerUnit=100, unitSchemaVersion=2, legacyUnitFallback=True)
    data2 = dict(data); data2["customMesh"] = cm
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        preset2, _ = build_preset_and_params_from_dict(data2)
    assert sorted(_span(preset2)) == pytest.approx(span1, abs=1e-6)
    assert [w for w in caught if "Non-SI" in str(w.message)]
