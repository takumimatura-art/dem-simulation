"""Local aiohttp HTTP + WebSocket bridge hosting the C++20/OpenMP DEM solver."""

from __future__ import annotations

import asyncio
import csv
import datetime
import hashlib
import io
import json
import math
import os
import sys
import tempfile
import threading
import time
import uuid
import zipfile
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from aiohttp import WSMsgType, web

CPP_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
BUILD_DIR = os.path.join(CPP_ROOT, "build")
PY_DIR = os.path.join(CPP_ROOT, "python")
for _p in (BUILD_DIR, PY_DIR):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import dem_sim  # noqa: E402
from project_loader import build_preset_and_params_from_dict  # noqa: E402


def _role_to_str(role: dem_sim.ZoneRole) -> str:
    if role == dem_sim.ZoneRole.RightChamber:
        return "right-chamber"
    if role == dem_sim.ZoneRole.Mechanism:
        return "mechanism"
    if role == dem_sim.ZoneRole.LeftChamber:
        return "left-chamber"
    return "custom"


def _stability_to_str(stab: dem_sim.StabilityStatus) -> str:
    if stab == dem_sim.StabilityStatus.Unstable:
        return "unstable"
    if stab == dem_sim.StabilityStatus.Warning:
        return "warning"
    return "stable"


def serialize_stats(st: dem_sim.SimStats, em: dem_sim.EnergyMomentumStats, mt: dem_sim.MeshTransformState) -> Dict[str, Any]:
    fw = st.four_way
    diag = st.diagnostics
    return {
        "particleCount": int(st.particle_count),
        "simTime": float(st.sim_time),
        "phase": "settling" if st.phase == dem_sim.SolverPhase.Settling else "active",
        "settlingDurationSec": float(st.settling_duration_s),
        "totalRotationAngleRad": float(st.total_rotation_angle_rad),
        "completedRevolutions": int(st.completed_revolutions),
        "rpm": float(st.rpm),
        "rotationPeriodSec": float(st.rotation_period_s),
        "froudeNumber": float(st.froude_number),
        "wallForceMag": float(st.wall_force_mag),
        "wallTorqueAxis": float(st.wall_torque_axis),
        "wallPowerW": float(st.wall_power_w),
        "spawnedTotalCount": int(st.spawned_total_count),
        "spawnedTotalMassKg": float(st.spawned_total_mass_kg),
        "gate": {
            "forwardCount": int(st.gate_forward_count),
            "backwardCount": int(st.gate_backward_count),
            "totalCrossed": int(st.gate_total_crossed),
            "forwardMassKg": float(st.gate_forward_mass_kg),
            "backwardMassKg": float(st.gate_backward_mass_kg),
            "netMassKg": float(st.gate_net_mass_kg),
            "forwardMassRateKgS": float(st.gate_forward_mass_rate),
            "backwardMassRateKgS": float(st.gate_backward_mass_rate),
            "netMassRateKgS": float(st.gate_net_mass_rate),
            "backflowRatio": float(st.gate_backflow_ratio),
        },
        "fourWay": {
            "rightToMechCount": int(fw.right_to_mech_count),
            "mechToLeftCount": int(fw.mech_to_left_count),
            "leftToMechCount": int(fw.left_to_mech_count),
            "mechToRightCount": int(fw.mech_to_right_count),
            "rightToMechMassKg": float(fw.right_to_mech_mass_kg),
            "mechToLeftMassKg": float(fw.mech_to_left_mass_kg),
            "leftToMechMassKg": float(fw.left_to_mech_mass_kg),
            "mechToRightMassKg": float(fw.mech_to_right_mass_kg),
            "netRightToLeftCount": int(fw.net_right_to_left_count),
            "netRightToLeftMassKg": float(fw.net_right_to_left_mass_kg),
            "roundTripParticles": int(fw.round_trip_particles),
            "totalRoundTripEvents": int(fw.total_round_trip_events),
            "carryBackCount": int(fw.carry_back_count),
            "carryBackMassKg": float(fw.carry_back_mass_kg),
            "rightToMechRateCountPerS": float(fw.right_to_mech_rate_count_per_s),
            "mechToLeftRateCountPerS": float(fw.mech_to_left_rate_count_per_s),
            "leftToMechRateCountPerS": float(fw.left_to_mech_rate_count_per_s),
            "mechToRightRateCountPerS": float(fw.mech_to_right_rate_count_per_s),
            "netRateCountPerS": float(fw.net_rate_count_per_s),
            "rightToMechRateMassKgS": float(fw.right_to_mech_rate_mass_kg_s),
            "mechToLeftRateMassKgS": float(fw.mech_to_left_rate_mass_kg_s),
            "leftToMechRateMassKgS": float(fw.left_to_mech_rate_mass_kg_s),
            "mechToRightRateMassKgS": float(fw.mech_to_right_rate_mass_kg_s),
            "netRateMassKgS": float(fw.net_rate_mass_kg_s),
        },
        "energy": {
            "translationalKE": float(em.translational_ke),
            "rotationalKE": float(em.rotational_ke),
            "potentialEnergy": float(em.potential_energy),
            "totalMechanicalEnergy": float(em.total_mechanical_energy),
            "cumulativeWallWork": float(em.cumulative_wall_work),
        },
        "diagnostics": {
            "dtSubUsed": float(diag.dt_sub_used),
            "rayleighDtMin": float(diag.rayleigh_dt_min),
            "lastSubsteps": int(diag.last_substeps),
            "maxSubstepsHit": bool(getattr(diag, "max_substeps_hit", False)),
            "maxSubstepsHitCount": int(getattr(diag, "max_substeps_hit_count", 0)),
            "maxOverlapRatio": float(diag.max_overlap_ratio),
            "meshEdgeDedupCount": int(diag.mesh_edge_dedup_count),
            "particlePairOverflows": int(diag.particle_pair_overflows),
            "wallPairOverflows": int(diag.wall_pair_overflows),
            "meshPairOverflows": int(diag.mesh_pair_overflows),
            "knCapActivations": int(diag.kn_cap_activations),
            "depenetrationEvents": int(diag.depenetration_events),
            "stability": _stability_to_str(diag.stability),
        },
        "meshTransform": {
            "posX": float(mt.pos_x),
            "posY": float(mt.pos_y),
            "posZ": float(mt.pos_z),
            "rotX": float(mt.rot_x),
            "rotY": float(mt.rot_y),
            "rotZ": float(mt.rot_z),
            "angle": float(mt.angle),
        },
        "zones": [
            {
                "id": z.id,
                "label": z.label,
                "role": _role_to_str(z.role),
                "insideCount": int(z.inside_count),
                "insideMassKg": float(z.inside_mass_kg),
                "insideTypeCounts": [int(c) for c in z.inside_type_counts],
                "insideTypeMassKg": [float(m) for m in z.inside_type_mass_kg],
                "initialInsideCount": int(z.initial_inside_count),
                "initialInsideMassKg": float(z.initial_inside_mass_kg),
                "packingFraction": float(z.packing_fraction),
                "porosity": float(z.porosity),
                "isSelfSealed": bool(z.is_self_sealed),
                "minLocalPackingFraction": float(z.min_local_packing_fraction),
                "voidChannelAreaRatio": float(z.void_channel_area_ratio),
                "hasGasLeakChannel": bool(z.has_gas_leak_channel),
                "enteredCount": int(z.entered_count),
                "exitedCount": int(z.exited_count),
                "enteredMassKg": float(z.entered_mass_kg),
                "exitedMassKg": float(z.exited_mass_kg),
                "meanRtdSec": float(z.mean_rtd_s),
                "activeMeanAgeSec": float(z.active_mean_age_s),
                "ergunPressureDropPa": float(z.ergun_pressure_drop_pa),
                "geometricVolumeM3": float(z.geometric_volume_m3),
                "effectiveVolumeM3": float(z.effective_volume_m3),
            }
            for z in st.zones
        ],
    }


def serialize_revolution(r: dem_sim.RevolutionRecord) -> Dict[str, Any]:
    return {
        "revIndex": int(r.rev_index),
        "simTimeStartSec": float(r.sim_time_start),
        "simTimeEndSec": float(r.sim_time_end),
        "periodSec": float(r.period_s),
        "omegaRadS": float(r.omega_rad_s),
        "rpm": float(r.rpm),
        "froudeNumber": float(r.froude_number),
        "gateForwardCount": int(r.gate_forward_count),
        "gateBackwardCount": int(r.gate_backward_count),
        "gateNetCount": int(r.gate_net_count),
        "gateForwardMassKg": float(r.gate_forward_mass_kg),
        "gateBackwardMassKg": float(r.gate_backward_mass_kg),
        "gateNetMassKg": float(r.gate_net_mass_kg),
        "rightToMechCount": int(r.right_to_mech_count),
        "mechToLeftCount": int(r.mech_to_left_count),
        "leftToMechCount": int(r.left_to_mech_count),
        "mechToRightCount": int(r.mech_to_right_count),
        "rightToMechMassKg": float(r.right_to_mech_mass_kg),
        "mechToLeftMassKg": float(r.mech_to_left_mass_kg),
        "leftToMechMassKg": float(r.left_to_mech_mass_kg),
        "mechToRightMassKg": float(r.mech_to_right_mass_kg),
        "meanWallTorqueNm": float(r.mean_wall_torque_nm),
        "meanWallPowerW": float(r.mean_wall_power_w),
        "meanMechPackingFraction": float(r.mean_mech_packing_fraction),
    }


def stats_to_history_row(s: Dict[str, Any]) -> Dict[str, Any]:
    fw = s["fourWay"]
    g = s["gate"]
    e = s["energy"]
    d = s["diagnostics"]
    rc_cnt, mc_cnt, lc_cnt = 0, 0, 0
    rc_mass, mc_mass, lc_mass = 0.0, 0.0, 0.0
    mech_min_phi = 0.0
    mech_void_ratio = 1.0
    mech_has_leak = True
    saw_mech = False
    for z in s.get("zones", []):
        r = z.get("role")
        if r == "right-chamber":
            rc_cnt += int(z.get("insideCount", 0))
            rc_mass += float(z.get("insideMassKg", 0.0))
        elif r == "mechanism":
            mc_cnt += int(z.get("insideCount", 0))
            mc_mass += float(z.get("insideMassKg", 0.0))
            if not saw_mech:
                mech_min_phi = float(z.get("minLocalPackingFraction", 0.0))
                mech_void_ratio = float(z.get("voidChannelAreaRatio", 1.0))
                mech_has_leak = bool(z.get("hasGasLeakChannel", True))
                saw_mech = True
        elif r == "left-chamber":
            lc_cnt += int(z.get("insideCount", 0))
            lc_mass += float(z.get("insideMassKg", 0.0))
    row: Dict[str, Any] = {
        "simTimeSec": s["simTime"],
        "phase": s.get("phase", "active"),
        "particleCount": s["particleCount"],
        "rpm": s["rpm"],
        "completedRevolutions": s["completedRevolutions"],
        "rightChamberCount": rc_cnt,
        "mechCount": mc_cnt,
        "leftChamberCount": lc_cnt,
        "rightChamberMassKg": rc_mass,
        "mechMassKg": mc_mass,
        "leftChamberMassKg": lc_mass,
        "mechMinLocalPhi": mech_min_phi,
        "mechVoidChannelRatio": mech_void_ratio,
        "mechHasGasLeakChannel": mech_has_leak,
        "rightToMechCount": fw["rightToMechCount"],
        "mechToLeftCount": fw["mechToLeftCount"],
        "leftToMechCount": fw["leftToMechCount"],
        "mechToRightCount": fw["mechToRightCount"],
        "netRightToLeftCount": fw["netRightToLeftCount"],
        "rightToMechMassKg": fw["rightToMechMassKg"],
        "mechToLeftMassKg": fw["mechToLeftMassKg"],
        "leftToMechMassKg": fw["leftToMechMassKg"],
        "mechToRightMassKg": fw["mechToRightMassKg"],
        "netRightToLeftMassKg": fw["netRightToLeftMassKg"],
        "roundTripParticles": fw["roundTripParticles"],
        "carryBackCount": fw["carryBackCount"],
        "carryBackMassKg": fw["carryBackMassKg"],
        "gateNetMassKg": g["netMassKg"],
        "gateNetMassRateKgS": g["netMassRateKgS"],
        "gateBackflowRatio": g["backflowRatio"],
        "wallTorqueAxisNm": s["wallTorqueAxis"],
        "wallPowerW": s["wallPowerW"],
        "totalMechanicalEnergyJ": e["totalMechanicalEnergy"],
        "maxOverlapRatio": d["maxOverlapRatio"],
    }
    return row


def stats_to_zone_type_rows(s: Dict[str, Any]) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    sim_time = round(float(s.get("simTime", 0.0)), 6)
    phase = s.get("phase", "active")
    rpm = round(float(s.get("rpm", 0.0)), 4)
    completed_revs = int(s.get("completedRevolutions", 0))
    for z in s.get("zones", []):
        counts = z.get("insideTypeCounts") or [0, 0, 0]
        masses = z.get("insideTypeMassKg") or [0.0, 0.0, 0.0]
        c0 = int(counts[0]) if len(counts) > 0 else 0
        c1 = int(counts[1]) if len(counts) > 1 else 0
        c2 = int(counts[2]) if len(counts) > 2 else 0
        m0 = float(masses[0]) if len(masses) > 0 else 0.0
        m1 = float(masses[1]) if len(masses) > 1 else 0.0
        m2 = float(masses[2]) if len(masses) > 2 else 0.0
        rows.append(
            {
                "simTimeSec": sim_time,
                "phase": phase,
                "rpm": rpm,
                "completedRevolutions": completed_revs,
                "zoneId": str(z.get("id", "")),
                "zoneLabel": str(z.get("label", "")),
                "zoneRole": str(z.get("role", "")),
                "totalCount": int(z.get("insideCount", 0)),
                "typeACount": c0,
                "typeBCount": c1,
                "typeCCount": c2,
                "totalMassKg": round(float(z.get("insideMassKg", 0.0)), 8),
                "typeAMassKg": round(m0, 8),
                "typeBMassKg": round(m1, 8),
                "typeCMassKg": round(m2, 8),
                "packingFraction": round(float(z.get("packingFraction", 0.0)), 6),
            }
        )
    return rows


class SimulationManager:
    """Thread-safe lifecycle coordinator for C++ DEM solver runs and WS streaming."""

    def __init__(
        self,
        loop: Optional[asyncio.AbstractEventLoop] = None,
        runs_dir: Optional[str] = None,
    ) -> None:
        self.loop: Optional[asyncio.AbstractEventLoop] = loop
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._pause_event = threading.Event()
        self._worker: Optional[threading.Thread] = None
        self._ws_clients: Set[web.WebSocketResponse] = set()
        self._export_dir = tempfile.mkdtemp(prefix="dem_cpp_server_")
        default_runs_dir = os.environ.get("DEM_CPP_RUNS_DIR") or os.path.join(CPP_ROOT, "runs")
        self._runs_root = os.path.abspath(runs_dir or default_runs_dir)
        os.makedirs(self._runs_root, exist_ok=True)
        self._current_run_dir: Optional[str] = None
        self._current_manifest: Optional[Dict[str, Any]] = None
        self._current_unit_scale: Optional[Dict[str, Any]] = None
        self._pvd_particles_entries: List[Tuple[float, str]] = []
        self._pvd_mesh_entries: List[Tuple[float, str]] = []

        self.status: str = "idle"
        self.job_id: str = ""
        self.mode: str = "single"
        self.error: Optional[str] = None
        self.progress: float = 0.0
        self.wall_elapsed_s: float = 0.0
        self.sim_time: float = 0.0
        self.target_time_s: float = 0.0
        self.particle_count: int = 0
        self.current_rpm: float = 0.0

        self.latest_stats: Optional[Dict[str, Any]] = None
        self.history_rows: List[Dict[str, Any]] = []
        self.zone_type_rows: List[Dict[str, Any]] = []
        self.revolutions: List[Dict[str, Any]] = []
        self.latest_frame: Optional[bytes] = None
        self.particle_snapshot: List[Dict[str, Any]] = []

    def set_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self.loop = loop

    def status_payload(self, include_series: bool = False) -> Dict[str, Any]:
        with self._lock:
            payload: Dict[str, Any] = {
                "type": "status",
                "status": self.status,
                "mode": self.mode,
                "jobId": self.job_id,
                "progress": self.progress,
                "wallElapsedSec": self.wall_elapsed_s,
                "simTime": self.sim_time,
                "targetTimeSec": self.target_time_s,
                "particleCount": self.particle_count,
                "currentRpm": self.current_rpm,
                "error": self.error,
                "stats": self.latest_stats,
                "historyCount": len(self.history_rows),
                "revolutionsCount": len(self.revolutions),
            }
            if include_series:
                payload["history"] = list(self.history_rows)
                payload["revolutions"] = list(self.revolutions)
            elif self.history_rows:
                payload["latestHistoryRow"] = self.history_rows[-1]
                payload["revolutions"] = list(self.revolutions)
            return payload

    async def _broadcast_payload(self, msg_json: Optional[str], frame_bytes: Optional[bytes]) -> None:
        dead: List[web.WebSocketResponse] = []
        clients = list(self._ws_clients)
        for ws in clients:
            if ws.closed:
                dead.append(ws)
                continue
            try:
                if frame_bytes is not None:
                    await ws.send_bytes(frame_bytes)
                if msg_json is not None:
                    await ws.send_str(msg_json)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self._ws_clients.discard(ws)

    def _schedule_broadcast(self, payload: Optional[Dict[str, Any]], frame_bytes: Optional[bytes] = None) -> None:
        if self.loop is None or not self._ws_clients:
            return
        msg_json = json.dumps(payload, ensure_ascii=False) if payload is not None else None
        asyncio.run_coroutine_threadsafe(self._broadcast_payload(msg_json, frame_bytes), self.loop)

    def stop_sync(self, timeout_s: float = 5.0) -> bool:
        worker = self._worker
        if worker is not None and worker.is_alive():
            self._stop_event.set()
            self._pause_event.clear()
            worker.join(timeout=timeout_s)
            return not worker.is_alive()
        return True

    @staticmethod
    def _unit_scale_metadata(
        project: Dict[str, Any], preset: dem_sim.PresetDefinition
    ) -> Dict[str, Any]:
        cm = project.get("customMesh") if isinstance(project, dict) else None
        cm = cm if isinstance(cm, dict) else {}
        scale_mode = cm.get("scaleMode")
        unit_conv = cm.get("unitConversion")
        mm_per_unit = cm.get("mmPerUnit")
        is_si = scale_mode == "real-mm" and (
            unit_conv in ("1000mm-per-m", "1000mm") or mm_per_unit == 1000
        )
        bounds = None
        span = None
        if preset.mesh_parts:
            xs: List[float] = []
            ys: List[float] = []
            zs: List[float] = []
            for mp in preset.mesh_parts:
                v = mp.vertices
                xs.extend(v[0::3]); ys.extend(v[1::3]); zs.extend(v[2::3])
            if xs:
                bounds = {
                    "minX": min(xs), "maxX": max(xs),
                    "minY": min(ys), "maxY": max(ys),
                    "minZ": min(zs), "maxZ": max(zs),
                }
                span = [
                    bounds["maxX"] - bounds["minX"],
                    bounds["maxY"] - bounds["minY"],
                    bounds["maxZ"] - bounds["minZ"],
                ]
        meta: Dict[str, Any] = {
            "scaleMode": scale_mode,
            "unitConversion": unit_conv,
            "mmPerUnit": mm_per_unit,
            "unitSchemaVersion": cm.get("unitSchemaVersion"),
            "legacyUnitFallback": bool(cm.get("legacyUnitFallback", False)),
            "isSiRealSize": bool(is_si),
            "meshBoundsM": bounds,
            "meshSpanM": span,
        }
        if preset.mesh_parts and not is_si:
            meta["warning"] = (
                "Non-SI CAD scale: internal dimensions do not match real "
                "meters; gravity/Froude number differ from the apparatus."
            )
        return meta

    def start_run(self, body: Dict[str, Any]) -> Dict[str, Any]:
        self.stop_sync(timeout_s=5.0)
        run_cfg = body.get("runConfig", {}) or {}
        project = body.get("project", body)
        preset, params = build_preset_and_params_from_dict(project)
        unit_scale = self._unit_scale_metadata(project, preset)
        print(f"[DEM][unit] {json.dumps(unit_scale, ensure_ascii=False)}", flush=True)
        if unit_scale.get("warning"):
            print(f"[DEM][unit] WARNING: {unit_scale['warning']}", flush=True)
        if preset.initial_fill.enabled:
            print(
                f"[DEM] start_run initialFill: right={preset.initial_fill.right_count}(type={preset.initial_fill.right_particle_type}) "
                f"left={preset.initial_fill.left_count}(type={preset.initial_fill.left_particle_type}) "
                f"total={preset.initial_fill.count} zones={[(_role_to_str(z.role), z.enabled) for z in preset.zones]}",
                flush=True,
            )

        target_time_s = max(0.01, float(run_cfg.get("targetTimeSec", 3.0)))
        step_dt_s = max(1e-4, min(0.1, float(run_cfg.get("stepDtSec", 1.0 / 60.0))))
        progress_hz = max(1.0, min(30.0, float(run_cfg.get("progressHz", 15.0))))
        max_render_particles = max(100, int(run_cfg.get("maxRenderParticles", 15000)))
        init_total = max(
            int(getattr(preset.initial_fill, "count", 0)),
            int(getattr(preset.initial_fill, "right_count", 0)) + int(getattr(preset.initial_fill, "left_count", 0)),
        )
        capacity = max(4096, int(run_cfg.get("capacity", 32768)), init_total + 1024)
        vtp_interval_s = max(0.0, float(run_cfg.get("vtpIntervalSec", 0.0)))

        job_id = str(uuid.uuid4())[:8]
        run_dir = self._create_run_dir(job_id)
        mesh_sha256 = self._compute_mesh_sha256(project, preset)
        with self._lock:
            self._stop_event.clear()
            self._pause_event.clear()
            self.status = "running"
            self.mode = "single"
            self.job_id = job_id
            self._current_run_dir = run_dir
            self._current_manifest = None
            self._current_unit_scale = unit_scale
            self._pvd_particles_entries = []
            self._pvd_mesh_entries = []
            self.error = None
            self.progress = 0.0
            self.wall_elapsed_s = 0.0
            self.sim_time = 0.0
            self.target_time_s = target_time_s
            self.particle_count = 0
            self.current_rpm = 0.0
            self.latest_stats = None
            self.history_rows = []
            self.zone_type_rows = []
            self.revolutions = []
            self.latest_frame = None
            self.particle_snapshot = []

        t = threading.Thread(
            target=self._run_single_worker,
            args=(
                job_id,
                preset,
                params,
                target_time_s,
                step_dt_s,
                progress_hz,
                max_render_particles,
                capacity,
                vtp_interval_s,
                run_dir,
                mesh_sha256,
            ),
            daemon=True,
        )
        self._worker = t
        t.start()
        return self.status_payload(include_series=False)

    def _create_run_dir(self, job_id: str) -> str:
        stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d_%H%M%S")
        run_dir = os.path.join(self._runs_root, f"{stamp}_{job_id}")
        os.makedirs(run_dir, exist_ok=True)
        return run_dir

    @staticmethod
    def _compute_mesh_sha256(project: Dict[str, Any], preset: dem_sim.PresetDefinition) -> str:
        h = hashlib.sha256()
        if preset.mesh_parts:
            for mp in preset.mesh_parts:
                h.update(mp.name.encode("utf-8", errors="ignore"))
                h.update(b"\x01" if mp.is_stationary else b"\x00")
                sample = mp.vertices[: min(len(mp.vertices), 3000)]
                h.update(f"{len(mp.vertices)}:".encode("ascii"))
                for v in sample:
                    h.update(f"{v:.6g},".encode("ascii"))
            return h.hexdigest()
        cm = project.get("customMesh") if isinstance(project, dict) else None
        if isinstance(cm, dict) and isinstance(cm.get("dataBase64"), str):
            h.update(cm["dataBase64"].encode("ascii", errors="ignore"))
            return h.hexdigest()
        h.update(f"preset:{int(preset.id)}:{preset.name}".encode("utf-8", errors="ignore"))
        return h.hexdigest()

    @staticmethod
    def _write_pvd(path: str, entries: Sequence[Tuple[float, str]]) -> None:
        lines = [
            '<?xml version="1.0"?>',
            '<VTKFile type="Collection" version="0.1" byte_order="LittleEndian">',
            '  <Collection>',
        ]
        for ts, rel_file in entries:
            lines.append(
                f'    <DataSet timestep="{ts:.6f}" group="" part="0" file="{rel_file}"/>'
            )
        lines.extend(["  </Collection>", "</VTKFile>", ""])
        with open(path, "w", encoding="utf-8") as f:
            f.write("\n".join(lines))

    def _persist_run_artifacts(
        self,
        run_dir: str,
        job_id: str,
        mode: str,
        status: str,
        wall_elapsed_s: float,
        params: dem_sim.SimParams,
        seeds: Sequence[int],
        target_time_s: float,
        step_dt_s: float,
        vtp_interval_s: float,
        mesh_sha256: str,
        last_stats: Optional[Dict[str, Any]],
        preset: Optional[dem_sim.PresetDefinition] = None,
    ) -> None:
        with self._lock:
            hist = list(self.history_rows)
            zone_types = list(self.zone_type_rows)
            revs = list(self.revolutions)
            parts = list(self.particle_snapshot)
            pvd_p = list(self._pvd_particles_entries)
            pvd_m = list(self._pvd_mesh_entries)

        for fname, rows in (
            ("history.csv", hist),
            ("zone_types.csv", zone_types),
            ("revolutions.csv", revs),
            ("particles.csv", parts),
        ):
            if rows:
                with open(os.path.join(run_dir, fname), "w", encoding="utf-8") as f:
                    f.write("\ufeff" + _rows_to_csv_text(rows))

        if pvd_p:
            self._write_pvd(os.path.join(run_dir, "particles.pvd"), pvd_p)
        if pvd_m:
            self._write_pvd(os.path.join(run_dir, "mesh.pvd"), pvd_m)

        for vtp_name in ("particles.vtp", "mesh.vtp"):
            src = os.path.join(self._export_dir, vtp_name)
            if os.path.exists(src):
                with open(src, "rb") as rf, open(os.path.join(run_dir, vtp_name), "wb") as wf:
                    wf.write(rf.read())

        manifest: Dict[str, Any] = {
            "jobId": job_id,
            "mode": mode,
            "createdAtUtc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "status": status,
            "wallElapsedSec": float(wall_elapsed_s),
            "seed": int(params.seed),
            "seeds": [int(s) for s in seeds],
            "openmpThreads": int(dem_sim.max_openmp_threads()) if hasattr(dem_sim, "max_openmp_threads") else 1,
            "targetTimeSec": float(target_time_s),
            "stepDtSec": float(step_dt_s),
            "vtpIntervalSec": float(vtp_interval_s),
            "vtpSeriesCount": len(pvd_p),
            "meshSha256": mesh_sha256,
            "unitScale": self._current_unit_scale,
            "gravity": float(params.gravity),
            "initialRotationAngleDeg": float(getattr(params, "initial_rotation_angle_deg", 0.0)),
            "wallMaterialsCount": len(params.interaction_matrix.wall_materials),
            **(
                {
                    "initialFill": {
                        "enabled": bool(preset.initial_fill.enabled),
                        "count": int(preset.initial_fill.count),
                        "rightCount": int(preset.initial_fill.right_count),
                        "leftCount": int(preset.initial_fill.left_count),
                        "rightParticleType": int(preset.initial_fill.right_particle_type),
                        "leftParticleType": int(preset.initial_fill.left_particle_type),
                    }
                }
                if preset is not None
                else {}
            ),
            "zones": [
                {
                    "id": z["id"],
                    "label": z["label"],
                    "role": z["role"],
                    "geometricVolumeM3": z["geometricVolumeM3"],
                    "effectiveVolumeM3": z["effectiveVolumeM3"],
                    "packingFraction": z["packingFraction"],
                    "minLocalPackingFraction": z.get("minLocalPackingFraction", 0.0),
                    "voidChannelAreaRatio": z.get("voidChannelAreaRatio", 1.0),
                    "hasGasLeakChannel": z.get("hasGasLeakChannel", True),
                }
                for z in (last_stats.get("zones", []) if last_stats else [])
            ],
            "diagnostics": last_stats.get("diagnostics") if last_stats else None,
            "fourWay": last_stats.get("fourWay") if last_stats else None,
        }
        with open(os.path.join(run_dir, "run_manifest.json"), "w", encoding="utf-8") as f:
            json.dump(manifest, f, ensure_ascii=False, indent=2)
        with self._lock:
            self._current_manifest = manifest

    def _capture_final_outputs(self, solver: dem_sim.DEMSolver) -> None:
        solver.export_particles_vtp(os.path.join(self._export_dir, "particles.vtp"))
        solver.export_mesh_vtp(os.path.join(self._export_dir, "mesh.vtp"))
        pos = solver.get_positions()
        vel = solver.get_velocities()
        ids = solver.get_ids()
        types = solver.get_types()
        radii = solver.get_radii()
        masses = solver.get_masses()
        zones = solver.get_zone_ids()
        rt = solver.get_round_trip_flags()
        cb = solver.get_carry_back_flags()
        rows: List[Dict[str, Any]] = []
        n = int(pos.shape[0])
        for i in range(n):
            rows.append(
                {
                    "id": int(ids[i]),
                    "type": int(types[i]),
                    "x": float(pos[i, 0]),
                    "y": float(pos[i, 1]),
                    "z": float(pos[i, 2]),
                    "vx": float(vel[i, 0]),
                    "vy": float(vel[i, 1]),
                    "vz": float(vel[i, 2]),
                    "radius_m": float(radii[i]),
                    "mass_kg": float(masses[i]),
                    "zone_id": int(zones[i]),
                    "round_trip": int(rt[i]),
                    "carry_back": int(cb[i]),
                }
            )
        with self._lock:
            self.particle_snapshot = rows

    def _execute_solver_segment(
        self,
        solver: dem_sim.DEMSolver,
        params: dem_sim.SimParams,
        segment_time_s: float,
        step_dt_s: float,
        progress_hz: float,
        max_render_particles: int,
        wall_start: float,
        progress_base: float,
        progress_span: float,
        vtp_interval_s: float = 0.0,
        vtp_series_dir: Optional[str] = None,
    ) -> Dict[str, Any]:
        start_sim_time = float(solver.get_stats().sim_time)
        target_sim_time = start_sim_time + max(0.0, segment_time_s)
        est_steps = max(1, int(math.ceil(segment_time_s / step_dt_s)))
        max_iters = max(1000, est_steps * 50)
        min_ws_interval = 1.0 / progress_hz
        last_ws_sent = 0.0
        sample_every = max(1, int(round(0.05 / step_dt_s)))
        last_stats_dict: Optional[Dict[str, Any]] = None
        next_vtp_t = 0.0
        vtp_frame_idx = 0
        if vtp_interval_s > 0.0 and vtp_series_dir:
            os.makedirs(vtp_series_dir, exist_ok=True)

        current_sim_time = start_sim_time
        idx = 0
        while idx < max_iters:
            remaining_s = target_sim_time - current_sim_time
            if remaining_s <= 1e-9:
                break
            if self._stop_event.is_set():
                break
            while self._pause_event.is_set() and not self._stop_event.is_set():
                time.sleep(0.04)
            if self._stop_event.is_set():
                break

            dt_now = min(step_dt_s, max(1e-6, remaining_s))
            st = solver.step(dt_now, params)
            current_sim_time = float(st.sim_time)
            is_done = (target_sim_time - current_sim_time) <= 1e-9 or (idx + 1 >= max_iters)
            now = time.monotonic()
            is_sample = ((idx + 1) % sample_every == 0) or is_done
            should_ws = (now - last_ws_sent >= min_ws_interval) or is_done

            if vtp_interval_s > 0.0 and vtp_series_dir:
                sim_t_now = current_sim_time
                if sim_t_now >= next_vtp_t - 1e-9 or is_done:
                    p_rel = f"vtp_series/particles_{vtp_frame_idx:04d}.vtp"
                    m_rel = f"vtp_series/mesh_{vtp_frame_idx:04d}.vtp"
                    solver.export_particles_vtp(os.path.join(os.path.dirname(vtp_series_dir), p_rel))
                    solver.export_mesh_vtp(os.path.join(os.path.dirname(vtp_series_dir), m_rel))
                    with self._lock:
                        self._pvd_particles_entries.append((sim_t_now, p_rel))
                        self._pvd_mesh_entries.append((sim_t_now, m_rel))
                    vtp_frame_idx += 1
                    while next_vtp_t <= sim_t_now + 1e-9:
                        next_vtp_t += vtp_interval_s

            if is_sample or should_ws:
                em = solver.compute_energy_momentum()
                mt = solver.get_mesh_transform()
                stats_dict = serialize_stats(st, em, mt)
                revs = [serialize_revolution(r) for r in solver.get_revolution_records()]
                frame_bytes = solver.pack_compact_frame(max_render_particles)
                last_stats_dict = stats_dict

                seg_frac = min(1.0, max(0.0, (current_sim_time - start_sim_time) / max(1e-9, segment_time_s)))
                prog = min(1.0, progress_base + progress_span * seg_frac)
                with self._lock:
                    self.wall_elapsed_s = now - wall_start
                    self.sim_time = float(st.sim_time)
                    self.particle_count = int(st.particle_count)
                    self.progress = prog
                    self.latest_stats = stats_dict
                    self.revolutions = revs
                    self.latest_frame = frame_bytes
                    if is_sample:
                        self.history_rows.append(stats_to_history_row(stats_dict))
                        self.zone_type_rows.extend(stats_to_zone_type_rows(stats_dict))

                if should_ws:
                    last_ws_sent = now
                    self._schedule_broadcast(self.status_payload(include_series=False), frame_bytes)
            idx += 1

        self._capture_final_outputs(solver)
        if last_stats_dict is None:
            st = solver.get_stats()
            em = solver.compute_energy_momentum()
            mt = solver.get_mesh_transform()
            last_stats_dict = serialize_stats(st, em, mt)
        return last_stats_dict

    def _run_settling_phase(
        self,
        solver: dem_sim.DEMSolver,
        preset: dem_sim.PresetDefinition,
        params: dem_sim.SimParams,
        step_dt_s: float,
        progress_hz: float,
        max_render_particles: int,
        wall_start: float,
    ) -> None:
        if solver.phase() != dem_sim.SolverPhase.Settling:
            return
        min_ws_interval = 1.0 / progress_hz
        last_ws_sent = 0.0
        max_settling_budget = float(params.settling.max_settling_time_s)
        if params.settling.wait_for_spawners:
            est_fill_s = 0.0
            for sp in preset.spawn_points:
                if not sp.enabled or sp.quantity <= 0:
                    continue
                rate = float(params.inflow_rate if sp.use_global_rate else sp.rate)
                if rate > 0.0:
                    est_fill_s = max(est_fill_s, float(sp.quantity) / rate)
            max_settling_budget = min(
                600.0,
                est_fill_s * 2.0 + max(0.0, float(params.settling.max_settling_time_s)) + 5.0,
            )
        max_iters = max(1, int(math.ceil(max_settling_budget / step_dt_s)) + 5)
        for _ in range(max_iters):
            if self._stop_event.is_set() or solver.phase() == dem_sim.SolverPhase.Active:
                break
            while self._pause_event.is_set() and not self._stop_event.is_set():
                time.sleep(0.04)
            if self._stop_event.is_set():
                break
            st = solver.step(step_dt_s, params)
            now = time.monotonic()
            if now - last_ws_sent >= min_ws_interval or solver.phase() == dem_sim.SolverPhase.Active:
                last_ws_sent = now
                em = solver.compute_energy_momentum()
                mt = solver.get_mesh_transform()
                stats_dict = serialize_stats(st, em, mt)
                frame_bytes = solver.pack_compact_frame(max_render_particles)
                with self._lock:
                    self.wall_elapsed_s = now - wall_start
                    self.sim_time = float(st.sim_time)
                    self.particle_count = int(st.particle_count)
                    self.latest_stats = stats_dict
                    self.latest_frame = frame_bytes
                self._schedule_broadcast(self.status_payload(include_series=False), frame_bytes)

    def _run_single_worker(
        self,
        job_id: str,
        preset: dem_sim.PresetDefinition,
        params: dem_sim.SimParams,
        target_time_s: float,
        step_dt_s: float,
        progress_hz: float,
        max_render_particles: int,
        capacity: int,
        vtp_interval_s: float,
        run_dir: str,
        mesh_sha256: str,
    ) -> None:
        wall_start = time.monotonic()
        try:
            solver = dem_sim.DEMSolver(preset, params, capacity)
            self._run_settling_phase(
                solver, preset, params, step_dt_s, progress_hz, max_render_particles, wall_start
            )
            vtp_series_dir = os.path.join(run_dir, "vtp_series") if vtp_interval_s > 0.0 else None
            last_stats = self._execute_solver_segment(
                solver,
                params,
                target_time_s,
                step_dt_s,
                progress_hz,
                max_render_particles,
                wall_start,
                0.0,
                1.0,
                vtp_interval_s=vtp_interval_s,
                vtp_series_dir=vtp_series_dir,
            )
            wall_elapsed = time.monotonic() - wall_start
            final_status = "stopped" if self._stop_event.is_set() else "completed"
            self._persist_run_artifacts(
                run_dir,
                job_id,
                "single",
                final_status,
                wall_elapsed,
                params,
                [int(params.seed)],
                target_time_s,
                step_dt_s,
                vtp_interval_s,
                mesh_sha256,
                last_stats,
                preset,
            )
            with self._lock:
                self.wall_elapsed_s = wall_elapsed
                self.status = final_status
                if not self._stop_event.is_set():
                    self.progress = 1.0
            self._schedule_broadcast(self.status_payload(include_series=True), self.latest_frame)
        except Exception as exc:
            with self._lock:
                self.wall_elapsed_s = time.monotonic() - wall_start
                self.status = "error"
                self.error = str(exc)
            self._schedule_broadcast(self.status_payload(include_series=False), None)


def _rows_to_csv_text(rows: Sequence[Dict[str, Any]]) -> str:
    if not rows:
        return ""
    buf = io.StringIO()
    fieldnames = list(rows[0].keys())
    writer = csv.DictWriter(buf, fieldnames=fieldnames)
    writer.writeheader()
    writer.writerows(rows)
    return buf.getvalue()


MANAGER_APP_KEY: web.AppKey[SimulationManager] = web.AppKey("manager", SimulationManager)


def create_app(runs_dir: Optional[str] = None) -> web.Application:
    manager = SimulationManager(runs_dir=runs_dir)

    async def on_startup(app: web.Application) -> None:
        manager.set_loop(asyncio.get_running_loop())

    async def on_shutdown(app: web.Application) -> None:
        manager.stop_sync(timeout_s=3.0)
        for ws in list(manager._ws_clients):
            await ws.close()

    async def handle_health(request: web.Request) -> web.Response:
        return web.json_response(
            {
                "ok": True,
                "engine": "cpp20-openmp",
                "status": manager.status,
                "openmpThreads": os.cpu_count() or 1,
            }
        )

    async def handle_status(request: web.Request) -> web.Response:
        include_series = request.query.get("series", "1") != "0"
        return web.json_response(manager.status_payload(include_series=include_series))

    async def handle_run(request: web.Request) -> web.Response:
        try:
            body = await request.json()
            payload = manager.start_run(body)
            return web.json_response(payload)
        except (ValueError, KeyError, TypeError, json.JSONDecodeError) as exc:
            return web.json_response({"error": str(exc)}, status=400)

    async def handle_stop(request: web.Request) -> web.Response:
        stopped_cleanly = manager.stop_sync(timeout_s=5.0)
        payload = manager.status_payload(include_series=True)
        payload["stoppedCleanly"] = stopped_cleanly
        return web.json_response(payload)

    async def handle_pause(request: web.Request) -> web.Response:
        with manager._lock:
            if manager.status == "running":
                manager._pause_event.set()
                manager.status = "paused"
        return web.json_response(manager.status_payload(include_series=False))

    async def handle_resume(request: web.Request) -> web.Response:
        with manager._lock:
            if manager.status == "paused":
                manager._pause_event.clear()
                manager.status = "running"
        return web.json_response(manager.status_payload(include_series=False))

    async def handle_export_csv(request: web.Request) -> web.Response:
        kind = request.match_info["kind"]
        filename_kind = kind
        with manager._lock:
            if kind == "history":
                rows = list(manager.history_rows)
            elif kind in ("zone_types", "zone-types"):
                rows = list(manager.zone_type_rows)
                filename_kind = "zone_types"
            elif kind == "revolutions":
                rows = list(manager.revolutions)
            elif kind == "particles":
                rows = list(manager.particle_snapshot)
            else:
                return web.json_response({"error": f"Unknown CSV export kind: {kind}"}, status=404)
        csv_text = _rows_to_csv_text(rows)
        return web.Response(
            text="\ufeff" + csv_text,
            headers={
                "Content-Type": "text/csv; charset=utf-8",
                "Content-Disposition": f'attachment; filename="dem_cpp_{filename_kind}.csv"',
            },
        )

    async def handle_export_vtk(request: web.Request) -> web.Response:
        kind = request.query.get("kind", "particles")
        fname = "mesh.vtp" if kind == "mesh" else "particles.vtp"
        path = os.path.join(manager._export_dir, fname)
        if not os.path.exists(path):
            return web.json_response({"error": f"VTK file '{fname}' is not available yet."}, status=404)
        with open(path, "r", encoding="utf-8") as f:
            xml_text = f.read()
        return web.Response(
            text=xml_text,
            headers={
                "Content-Type": "application/xml; charset=utf-8",
                "Content-Disposition": f'attachment; filename="{fname}"',
            },
        )

    async def handle_runs(request: web.Request) -> web.Response:
        runs: List[Dict[str, Any]] = []
        if os.path.isdir(manager._runs_root):
            entries = sorted(os.listdir(manager._runs_root), reverse=True)
            for name in entries[:50]:
                manifest_path = os.path.join(manager._runs_root, name, "run_manifest.json")
                if os.path.isfile(manifest_path):
                    try:
                        with open(manifest_path, "r", encoding="utf-8") as mf:
                            m = json.load(mf)
                            m["runDir"] = name
                            runs.append(m)
                    except Exception:
                        continue
        return web.json_response({"runs": runs})

    async def handle_export_manifest(request: web.Request) -> web.Response:
        with manager._lock:
            manifest = manager._current_manifest
        if not manifest:
            return web.json_response({"error": "No run manifest available yet."}, status=404)
        return web.Response(
            text=json.dumps(manifest, ensure_ascii=False, indent=2),
            headers={
                "Content-Type": "application/json; charset=utf-8",
                "Content-Disposition": 'attachment; filename="run_manifest.json"',
            },
        )

    async def handle_export_pvd(request: web.Request) -> web.Response:
        kind = request.query.get("kind", "bundle")
        with manager._lock:
            run_dir = manager._current_run_dir
        if not run_dir or not os.path.isdir(run_dir):
            return web.json_response({"error": "No persisted run directory available yet."}, status=404)

        if kind in ("particles", "mesh"):
            fname = "mesh.pvd" if kind == "mesh" else "particles.pvd"
            pvd_path = os.path.join(run_dir, fname)
            if os.path.isfile(pvd_path):
                with open(pvd_path, "r", encoding="utf-8") as f:
                    xml_text = f.read()
            else:
                vtp_name = "mesh.vtp" if kind == "mesh" else "particles.vtp"
                vtp_path = os.path.join(run_dir, vtp_name)
                if not os.path.isfile(vtp_path):
                    return web.json_response({"error": f"PVD target '{vtp_name}' not available yet."}, status=404)
                xml_text = (
                    '<?xml version="1.0"?>\n'
                    '<VTKFile type="Collection" version="0.1" byte_order="LittleEndian">\n'
                    "  <Collection>\n"
                    f'    <DataSet timestep="{manager.sim_time:.6f}" group="" part="0" file="{vtp_name}"/>\n'
                    "  </Collection>\n"
                    "</VTKFile>\n"
                )
            return web.Response(
                text=xml_text,
                headers={
                    "Content-Type": "application/xml; charset=utf-8",
                    "Content-Disposition": f'attachment; filename="{fname}"',
                },
            )

        zip_buf = io.BytesIO()
        with zipfile.ZipFile(zip_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for base_file in ("run_manifest.json", "particles.pvd", "mesh.pvd", "particles.vtp", "mesh.vtp"):
                fpath = os.path.join(run_dir, base_file)
                if os.path.isfile(fpath):
                    zf.write(fpath, arcname=base_file)
            series_dir = os.path.join(run_dir, "vtp_series")
            if os.path.isdir(series_dir):
                for sname in sorted(os.listdir(series_dir)):
                    if sname.endswith(".vtp"):
                        zf.write(os.path.join(series_dir, sname), arcname=os.path.join("vtp_series", sname))
        return web.Response(
            body=zip_buf.getvalue(),
            headers={
                "Content-Type": "application/zip",
                "Content-Disposition": 'attachment; filename="paraview_timeseries.zip"',
            },
        )

    async def handle_ws(request: web.Request) -> web.WebSocketResponse:
        ws = web.WebSocketResponse(max_msg_size=16 * 1024 * 1024)
        await ws.prepare(request)
        manager._ws_clients.add(ws)
        try:
            init_payload = manager.status_payload(include_series=True)
            if manager.latest_frame is not None:
                await ws.send_bytes(manager.latest_frame)
            await ws.send_str(json.dumps(init_payload, ensure_ascii=False))
            async for msg in ws:
                if msg.type == WSMsgType.TEXT:
                    try:
                        cmd = json.loads(msg.data)
                    except json.JSONDecodeError:
                        continue
                    action = cmd.get("type")
                    if action == "stop":
                        manager.stop_sync(timeout_s=5.0)
                        await ws.send_str(json.dumps(manager.status_payload(include_series=True), ensure_ascii=False))
                    elif action == "pause":
                        with manager._lock:
                            if manager.status == "running":
                                manager._pause_event.set()
                                manager.status = "paused"
                        await ws.send_str(json.dumps(manager.status_payload(include_series=False), ensure_ascii=False))
                    elif action == "resume":
                        with manager._lock:
                            if manager.status == "paused":
                                manager._pause_event.clear()
                                manager.status = "running"
                        await ws.send_str(json.dumps(manager.status_payload(include_series=False), ensure_ascii=False))
                elif msg.type == WSMsgType.ERROR:
                    break
        finally:
            manager._ws_clients.discard(ws)
        return ws

    app = web.Application(client_max_size=128 * 1024 * 1024)
    app[MANAGER_APP_KEY] = manager
    app.on_startup.append(on_startup)
    app.on_shutdown.append(on_shutdown)

    app.router.add_get("/api/health", handle_health)
    app.router.add_get("/api/status", handle_status)
    app.router.add_post("/api/run", handle_run)
    app.router.add_post("/api/stop", handle_stop)
    app.router.add_post("/api/pause", handle_pause)
    app.router.add_post("/api/resume", handle_resume)
    app.router.add_get("/api/export/{kind}.csv", handle_export_csv)
    app.router.add_get("/api/export/vtk", handle_export_vtk)
    app.router.add_get("/api/export/manifest.json", handle_export_manifest)
    app.router.add_get("/api/export/pvd", handle_export_pvd)
    app.router.add_get("/api/runs", handle_runs)
    app.router.add_get("/api/ws", handle_ws)
    return app


def main() -> None:
    host = os.environ.get("DEM_CPP_HOST", "127.0.0.1")
    port = int(os.environ.get("DEM_CPP_PORT", "8765"))
    web.run_app(create_app(), host=host, port=port, print=lambda msg: print(msg, flush=True))


if __name__ == "__main__":
    main()
