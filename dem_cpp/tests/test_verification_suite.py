"""Tests for the Phase 1 quantitative DEM verification suite."""

import sys
from pathlib import Path

BENCH_DIR = Path(__file__).resolve().parents[1] / "benchmarks"
if str(BENCH_DIR) not in sys.path:
    sys.path.insert(0, str(BENCH_DIR))

from run_verification_suite import run_suite  # noqa: E402


def test_verification_suite_quick_mode(tmp_path: Path) -> None:
    res = run_suite(tmp_path, quick=True)

    for fname in [
        "01_normal_impact.csv",
        "02_oblique_impact.csv",
        "03_incline_and_rolling.csv",
        "04_timestep_convergence.csv",
        "05_rotating_mesh_verification.csv",
        "06_soft_sphere_sensitivity.csv",
        "verification_report.md",
    ]:
        p = tmp_path / fname
        assert p.exists() and p.stat().st_size > 0

    # Benchmark 1: Elastic restitution matches 0.999 tightly and Hertz delta_max matches < 1%
    b1_elastic = [r for r in res["b1"] if r["e_target"] == 0.999][0]
    assert b1_elastic["e_rel_err"] < 0.002
    assert abs(b1_elastic["delta_max_sim_mm"] - b1_elastic["delta_max_hertz_mm"]) / b1_elastic["delta_max_hertz_mm"] < 0.01

    # Benchmark 2: High-angle gross sliding spin matches Coulomb theory within 2%
    b2_75 = [r for r in res["b2"] if r["theta_deg"] == 75.0][0]
    assert abs(b2_75["omega_to_slide_ratio"] - 1.0) < 0.02

    # Benchmark 3: Inclined sliding & Type C rolling stop match analytical solution within 1%
    for r in res["b3"]:
        assert r["rel_err_pct"] < 1.0

    # Benchmark 4: Monotonic timestep convergence with ~O(dt^2) order for C^1 Hertz contact
    errs = [float(r["energy_err_vs_ref_j"]) for r in res["b4"]]
    for i in range(1, len(errs)):
        assert errs[i] < errs[i - 1]
    orders = [r["convergence_order_p"] for r in res["b4"] if r["convergence_order_p"] != ""]
    assert len(orders) >= 3
    assert min(orders) > 1.5

    # Benchmark 5: Shared-edge deduplication cuts seam energy error sharply
    dedup_on = [r for r in res["b5"] if r["case"] == "seam_bounce_dedup_ON"][0]
    dedup_off = [r for r in res["b5"] if r["case"] == "seam_bounce_dedup_OFF"][0]
    assert dedup_on["mesh_edge_dedup_count"] > 0
    assert abs(dedup_on["metric_value"]) < abs(dedup_off["metric_value"])
