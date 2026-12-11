import asyncio
import io
import json
import os
import struct
import sys
import zipfile

import pytest
from aiohttp import WSMsgType
from aiohttp.test_utils import TestClient, TestServer

SERVER_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "server"))
if SERVER_DIR not in sys.path:
    sys.path.insert(0, SERVER_DIR)

from app import create_app  # noqa: E402


async def _wait_for_status(client: TestClient, targets: tuple[str, ...], timeout_s: float = 10.0) -> dict:
    deadline = asyncio.get_running_loop().time() + timeout_s
    while asyncio.get_running_loop().time() < deadline:
        resp = await client.get("/api/status")
        assert resp.status == 200
        data = await resp.json()
        if data["status"] == "error":
            raise AssertionError(f"Server entered error state: {data.get('error')}")
        if data["status"] in targets:
            return data
        await asyncio.sleep(0.05)
    raise AssertionError(f"Timed out waiting for status in {targets}")


def _sample_project_payload(preset_id: str = "rotary-kiln") -> dict:
    return {
        "project": {
            "params": {
                "presetId": preset_id,
                "gravity": 9.80665,
                "drumSpeed": 3.141592653589793,
                "inflowRate": 80,
                "particleScale": 1.0,
                "particleTypes": [
                    {"enabled": True, "label": "Wood A", "ratio": 100, "baseRadius": 0.015, "density": 1150.0},
                ],
                "cpp": {
                    "contactModel": "hertz-mindlin",
                    "fixedDtSub": 1.0e-4,
                    "enableOpenMP": True,
                },
            },
        },
        "runConfig": {
            "targetTimeSec": 0.15,
            "stepDtSec": 0.025,
            "progressHz": 20.0,
            "maxRenderParticles": 2000,
        },
    }


def test_server_health_run_ws_stop_and_exports(tmp_path):
    async def scenario():
        app = create_app(runs_dir=str(tmp_path))
        async with TestClient(TestServer(app)) as client:
            health = await client.get("/api/health")
            assert health.status == 200
            h_json = await health.json()
            assert h_json["ok"] is True
            assert h_json["engine"] == "cpp20-openmp"

            # Connect WebSocket, start run, verify binary + JSON frames arrive
            ws = await client.ws_connect("/api/ws")
            resp = await client.post("/api/run", json=_sample_project_payload())
            assert resp.status == 200
            start_data = await resp.json()
            assert start_data["status"] == "running"

            saw_binary = False
            saw_status = False
            final_data = None
            for _ in range(80):
                msg = await asyncio.wait_for(ws.receive(), timeout=5.0)
                if msg.type == WSMsgType.BINARY:
                    magic, total, rendered, _ = struct.unpack_from("<4I", msg.data, 0)
                    assert magic == 0x4D454443
                    assert len(msg.data) == 16 + rendered * 36
                    assert total >= rendered
                    saw_binary = True
                elif msg.type == WSMsgType.TEXT:
                    payload = json.loads(msg.data)
                    if payload.get("type") == "status":
                        saw_status = True
                        if payload.get("status") == "completed":
                            final_data = payload
                            break
            await ws.close()

            assert saw_status
            assert saw_binary
            if final_data is None:
                final_data = await _wait_for_status(client, ("completed",))
            assert final_data["status"] == "completed"
            assert final_data["particleCount"] > 0
            assert "fourWay" in final_data["stats"]
            assert final_data["stats"]["rpm"] == pytest.approx(30.0, abs=1e-2)
            assert final_data["historyCount"] >= 1

            # Verify CSV & VTK downloads
            csv_hist = await client.get("/api/export/history.csv")
            assert csv_hist.status == 200
            assert "rightToMechMassKg" in await csv_hist.text()

            csv_zt = await client.get("/api/export/zone_types.csv")
            assert csv_zt.status == 200
            zt_text = await csv_zt.text()
            zt_lines = [line for line in zt_text.strip().splitlines() if line]
            assert len(zt_lines) >= 2
            header = zt_lines[0]
            for col in ("simTimeSec", "zoneId", "zoneLabel", "typeACount", "typeBCount", "typeCCount", "typeAMassKg", "typeBMassKg", "typeCMassKg"):
                assert col in header

            # Also verify zone_types.csv is persisted inside the run artifact directory
            run_dirs = [p for p in tmp_path.iterdir() if p.is_dir()]
            assert run_dirs
            assert (run_dirs[0] / "zone_types.csv").exists()

            csv_particles = await client.get("/api/export/particles.csv")
            assert csv_particles.status == 200
            assert "round_trip" in await csv_particles.text()

            vtk_resp = await client.get("/api/export/vtk?kind=particles")
            assert vtk_resp.status == 200
            assert "<VTKFile" in await vtk_resp.text()

    asyncio.run(scenario())


def test_server_manifest_pvd_timeseries_and_multiseed_sweep(tmp_path):
    async def scenario():
        app = create_app(runs_dir=str(tmp_path))
        async with TestClient(TestServer(app)) as client:
            # 1. Single run with time-series VTP enabled
            payload = _sample_project_payload("rotary-kiln")
            payload["runConfig"]["targetTimeSec"] = 0.10
            payload["runConfig"]["vtpIntervalSec"] = 0.05
            resp = await client.post("/api/run", json=payload)
            assert resp.status == 200
            done = await _wait_for_status(client, ("completed",), timeout_s=10.0)
            assert done["stats"]["zones"]
            assert "minLocalPackingFraction" in done["stats"]["zones"][0]
            assert "hasGasLeakChannel" in done["stats"]["zones"][0]

            # Verify manifest JSON, /api/runs list, .pvd XML, and .zip bundle
            man_resp = await client.get("/api/export/manifest.json")
            assert man_resp.status == 200
            manifest = await man_resp.json()
            assert manifest["jobId"] == done["jobId"]
            assert manifest["vtpSeriesCount"] >= 2
            assert manifest["meshSha256"]

            runs_resp = await client.get("/api/runs")
            assert runs_resp.status == 200
            runs_json = await runs_resp.json()
            assert len(runs_json["runs"]) >= 1
            assert runs_json["runs"][0]["jobId"] == done["jobId"]

            pvd_resp = await client.get("/api/export/pvd?kind=particles")
            assert pvd_resp.status == 200
            pvd_xml = await pvd_resp.text()
            assert '<VTKFile type="Collection"' in pvd_xml
            assert "vtp_series/particles_0000.vtp" in pvd_xml

            zip_resp = await client.get("/api/export/pvd?kind=bundle")
            assert zip_resp.status == 200
            zip_bytes = await zip_resp.read()
            with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
                names = set(zf.namelist())
                assert "run_manifest.json" in names
                assert "particles.pvd" in names
                assert "vtp_series/particles_0000.vtp" in names

    asyncio.run(scenario())


def test_server_safe_stop_and_error_handling(tmp_path):
    async def scenario():
        app = create_app(runs_dir=str(tmp_path))
        async with TestClient(TestServer(app)) as client:
            # Malformed JSON payload -> 400
            bad_run = await client.post(
                "/api/run",
                data="{invalid-json",
                headers={"Content-Type": "application/json"},
            )
            assert bad_run.status == 400
            err_body = await bad_run.json()
            assert "error" in err_body

            # Long run then immediate safe stop
            long_payload = _sample_project_payload("rotating-drum")
            long_payload["runConfig"]["targetTimeSec"] = 10.0
            run_resp = await client.post("/api/run", json=long_payload)
            assert run_resp.status == 200
            await asyncio.sleep(0.1)
            stop_resp = await client.post("/api/stop")
            assert stop_resp.status == 200
            stop_json = await stop_resp.json()
            assert stop_json["stoppedCleanly"] is True
            assert stop_json["status"] in ("stopped", "completed")

            # Removed /api/sweep and /api/export/sweep.csv should return 404
            sweep_resp = await client.post("/api/sweep", json=_sample_project_payload("rotary-kiln"))
            assert sweep_resp.status == 404
            csv_sw = await client.get("/api/export/sweep.csv")
            assert csv_sw.status == 404

    asyncio.run(scenario())
