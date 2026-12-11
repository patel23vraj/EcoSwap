import pytest
from fastapi.testclient import TestClient

from ecoswap import economics, matching, routing, safety, storage
from ecoswap.config import Config
from ecoswap.models import Reading, Segment
from ecoswap.processing import ingest_batch, validate
from ecoswap.renew import compare
from ecoswap.service import EcoSwapError, FleetService
from ecoswap.simulator import Rng, build_fleet

CFG = Config()


def seg(sid="S", soh=0.9, **kw):
    base = dict(segment_id=sid, bus_id="BUS-001", position=1, location="bus", soh=soh,
                resistance_mohm=1.2 * (1 + 3 * (1 - (soh or 0.7))))
    base.update(kw)
    return Segment(**base)


def reading(sid="BUS-001-S1", **kw):
    base = dict(segment_id=sid, bus_id="BUS-001", ts=1.0, pack_voltage_v=144.0, cell_v_min=3.60,
                cell_v_max=3.62, current_a=50.0, temp_c=25.0, soc=0.6, soh=0.9,
                resistance_mohm=1.5, cycles=100)
    base.update(kw)
    return Reading(**base)


# ---------- simulator ----------
def test_rng_matches_javascript_mulberry32():
    # First three values of mulberry32(7), as produced by web/engine.js
    r = Rng(7)
    values = [round(r.random(), 10) for _ in range(3)]
    assert values == [0.0117047532, 0.0619582576, 0.9769076328]


def test_fleet_shape():
    fleet = build_fleet()
    in_bus = [s for s in fleet if s.location == "bus"]
    assert len(in_bus) == CFG.buses * CFG.segments_per_bus
    assert any(s.location == "pool" for s in fleet)
    assert any(s.location == "storage" for s in fleet)


# ---------- processing ----------
def test_valid_reading_is_accepted_and_updates_segment():
    s = seg("BUS-001-S1", soh=0.9)
    result = ingest_batch({s.segment_id: s}, [reading(soh=0.8)])
    assert result["accepted"] == 1
    assert s.soh == pytest.approx(0.88)          # smoothed, not jumped


def test_invalid_reading_is_rejected():
    assert validate(reading(soc=1.4))
    s = seg("BUS-001-S1")
    result = ingest_batch({s.segment_id: s}, [reading(temp_c=150)])
    assert result["accepted"] == 0 and result["rejected"]


def test_unknown_segment_is_rejected():
    result = ingest_batch({}, [reading()])
    assert result["rejected"][0]["problems"] == ["unknown segment"]


def test_overheating_raises_alarm():
    s = seg("BUS-001-S1")
    result = ingest_batch({s.segment_id: s}, [reading(temp_c=60)])
    assert result["alarms"]


# ---------- economics ----------
def test_weak_segment_is_flagged_healthy_one_is_kept():
    others = [seg(f"O{i}", 0.88) for i in range(4)]
    assert economics.decide(seg("W", 0.66), others, CFG).action == "replace"
    assert economics.decide(seg("H", 0.90), others, CFG).action == "keep"


def test_only_weakest_segment_costs_range():
    assert economics.range_cost_month(0.85, [0.70, 0.88, 0.88, 0.88], CFG) == 0.0


def test_swap_saving_is_most_of_a_pack():
    s = economics.swap_saving(CFG)
    assert s["saving_eur"] > 0.75 * CFG.pack_price_eur


# ---------- matching ----------
def test_match_picks_closest_health_and_skips_new_for_old_bus():
    staying = [seg(f"O{i}", 0.82) for i in range(4)]
    pool = [seg("P1", 0.95, location="pool", soh_test=0.95,
                documents={"bms_history": True, "test_report": True, "passport": True}),
            seg("P2", 0.83, location="pool", soh_test=0.83,
                documents={"bms_history": True, "test_report": True, "passport": True}),
            seg("NEW", 1.0, location="pool", soh_test=1.0, is_new=True,
                documents={"bms_history": True, "test_report": True, "passport": True})]
    m = matching.find_match(staying, pool, CFG)
    assert m["match"] == "P2" and m["within_tolerance"]


def test_match_ignores_segments_without_evidence():
    staying = [seg(f"O{i}", 0.85) for i in range(4)]
    pool = [seg("P1", 0.85, location="pool")]          # no test report
    assert matching.find_match(staying, pool, CFG)["match"] is None


# ---------- safety ----------
def tech():
    return safety.Technician("Alex", True, True, True)


def test_isolation_blocked_when_charger_plugged_in():
    r = safety.request_isolation(safety.BusState(charger_connected=True), tech(), 0.5)
    assert not r["isolated"] and "Charger unplugged" in r["message"]


def test_isolation_blocked_for_uncertified_or_remote_technician():
    assert not safety.request_isolation(safety.BusState(), safety.Technician("Sam", False, True, True), 0.5)["isolated"]
    assert not safety.request_isolation(safety.BusState(), safety.Technician("Sam", True, True, False), 0.5)["isolated"]


def test_isolation_fault_when_contactor_does_not_open():
    fb = safety.ContactorFeedback(opened_positive=True, opened_negative=False, output_voltage_v=144)
    r = safety.request_isolation(safety.BusState(), tech(), 0.5, fb)
    assert r["allowed"] and not r["isolated"]


def test_isolation_succeeds_when_all_checks_pass():
    assert safety.request_isolation(safety.BusState(), tech(), 0.5)["isolated"]


# ---------- storage ----------
def test_storage_never_charges_below_freezing():
    s = seg("X", 0.7, location="storage", soc=0.2, temp_c=-5)
    actions = " ".join(storage.storage_status(s, CFG)["actions"])
    assert "too cold to charge" in actions


def test_storage_ok_in_band():
    s = seg("X", 0.7, location="storage", soc=0.4, temp_c=15)
    assert storage.storage_status(s, CFG)["ok"]


# ---------- routing ----------
DOCS = {"bms_history": True, "test_report": True, "passport": True}


def test_no_figure_goes_to_test():
    assert routing.route(seg("X", None, location="storage"), CFG)["outcome"] == "test"


def test_conflicting_figures_go_to_test_with_lower_value():
    r = routing.route(seg("X", 0.80, soh_test=0.64, location="storage", documents=DOCS), CFG)
    assert r["outcome"] == "test" and r["planning_soh"] == 0.64


def test_missing_passport_goes_to_ask():
    docs = {**DOCS, "passport": False}
    r = routing.route(seg("X", 0.70, soh_test=0.70, location="storage", documents=docs), CFG)
    assert r["outcome"] == "ask" and "battery passport" in r["next_step"]


@pytest.mark.parametrize("soh,outcome", [(0.86, "pool"), (0.70, "second_life"), (0.45, "recycling")])
def test_destinations(soh, outcome):
    r = routing.route(seg("X", soh, soh_test=soh, location="storage", documents=DOCS), CFG)
    assert r["outcome"] == outcome


# ---------- RENEW ----------
def test_renew_numbers_used_in_the_pitch():
    s = compare()["summary"]
    assert s["matched_on_weak_evidence"] == {"baseline": 2, "ecoswap": 0}
    assert s["lab_tests_needed"] == 2


def test_r04_is_held_for_retest():
    row = next(r for r in compare()["rows"] if r["id"] == "R-04")
    assert row["baseline"] == "Match" and row["ecoswap"] == "Test"


# ---------- full loop ----------
def test_full_loop_end_to_end():
    s = FleetService()
    s.tick(6)
    flagged = s.decisions()
    assert flagged
    target = flagged[0]["segment_id"]
    with pytest.raises(EcoSwapError):
        s.swap(target, "POOL-01", "Alex")              # not isolated yet
    m = s.match(target)
    assert s.isolate(target, safety.BusState(), tech())["isolated"]
    assert s.bus_view(flagged[0]["bus_id"])["locked_out"]
    s.swap(target, m["match"], "Alex")
    assert s.get(m["match"]).location == "bus"
    assert s.get(target).location == "storage"
    assert s.get(target).soc == CFG.storage_soc_min
    assert s.route(target)["outcome"] == "test"
    s.lab_test(target)
    assert s.apply_route(target)["location"] in ("pool", "second_life", "recycling")
    kinds = [e["kind"] for e in s.events()]
    assert "isolate" in kinds and "swap" in kinds and "route" in kinds


# ---------- API ----------
def test_api_end_to_end(tmp_path, monkeypatch):
    monkeypatch.setenv("ECOSWAP_DB", str(tmp_path / "t.db"))
    import importlib
    import ecoswap.api as api
    importlib.reload(api)
    c = TestClient(api.app)
    assert c.get("/api/health").json() == {"ok": True}
    assert c.post("/api/simulate/tick?hours=2").json()["accepted"] == 1000
    fleet = c.get("/api/fleet").json()
    assert len(fleet["buses"]) == 100
    flagged = c.get("/api/decisions").json()
    sid = flagged[0]["segment_id"]
    m = c.get(f"/api/match/{sid}").json()
    blocked = c.post(f"/api/isolate/{sid}", json={"technician": "Alex"}).json()
    assert not blocked["isolated"]
    ok = c.post(f"/api/isolate/{sid}", json={"technician": "Alex", "certified": True,
                                             "on_site": True, "local_network": True}).json()
    assert ok["isolated"]
    assert c.post(f"/api/swap/{sid}", json={"replacement_id": m["match"], "technician": "Alex"}).status_code == 200
    assert c.post(f"/api/test/{sid}").status_code == 200
    assert c.post(f"/api/route/{sid}/apply").status_code == 200
    bad = c.post("/api/telemetry", json=[{**reading().to_dict(), "segment_id": "NOPE"}]).json()
    assert bad["rejected"]
    assert c.get("/api/renew").json()["summary"]["lab_tests_needed"] == 2
    assert c.get("/").status_code == 200
