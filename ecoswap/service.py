"""FleetService: the whole EcoSwap loop in one place (monitor, decide, swap, store, route).

Segment state is kept in memory for speed. Every reading and every event (isolation,
swap, routing, test) is also written to SQLite, so the history survives and can be audited.
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from typing import Optional

from . import economics, matching, routing, safety, storage
from .config import Config
from .models import Reading, Segment
from .processing import ingest_batch
from .simulator import Gateway, Rng, build_fleet

SCHEMA = """
CREATE TABLE IF NOT EXISTS readings (
    id INTEGER PRIMARY KEY AUTOINCREMENT, segment_id TEXT, ts REAL, data TEXT);
CREATE INDEX IF NOT EXISTS readings_segment ON readings (segment_id, ts);
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, kind TEXT, segment_id TEXT, actor TEXT, message TEXT);
"""


class EcoSwapError(Exception):
    """A request the system refuses, with a reason a person can act on."""


class FleetService:
    def __init__(self, db_path: str = ":memory:", seed: int = 7, cfg: Optional[Config] = None):
        self.cfg = cfg or Config()
        self.seed = seed
        self.lock = threading.RLock()
        self.db = sqlite3.connect(db_path, check_same_thread=False)
        self.db.executescript(SCHEMA)
        self.reset()

    # ---------- setup ----------
    def reset(self) -> None:
        with self.lock:
            self.segments: dict[str, Segment] = {s.segment_id: s for s in build_fleet(self.seed, self.cfg)}
            self.gateway = Gateway(list(self.segments.values()), seed=self.seed + 4, cfg=self.cfg)
            self.test_rng = Rng(self.seed + 99)
            self.db.execute("DELETE FROM readings")
            self.db.execute("DELETE FROM events")
            self.db.commit()
            self.sim_clock = 1_797_033_600.0  # 12 Dec 2026, 00:00 UTC
            self.log("system", None, "system", f"Fleet loaded: {self.cfg.buses} buses, "
                                               f"{len(self.segments)} segments")

    def log(self, kind: str, segment_id: Optional[str], actor: str, message: str) -> None:
        self.db.execute("INSERT INTO events (ts, kind, segment_id, actor, message) VALUES (?,?,?,?,?)",
                        (time.time(), kind, segment_id, actor, message))
        self.db.commit()

    def get(self, segment_id: str) -> Segment:
        seg = self.segments.get(segment_id)
        if seg is None:
            raise EcoSwapError(f"Unknown segment {segment_id}")
        return seg

    # ---------- monitor ----------
    def ingest(self, readings: list[Reading]) -> dict:
        with self.lock:
            result = ingest_batch(self.segments, readings, self.cfg)
            self.db.executemany("INSERT INTO readings (segment_id, ts, data) VALUES (?,?,?)",
                                [(r.segment_id, r.ts, json.dumps(r.to_dict())) for r in readings])
            self.db.commit()
            for a in result["alarms"]:
                self.log("alarm", a["segment_id"], "bms", a["alarm"])
            return result

    def tick(self, hours: int = 1) -> dict:
        """Advance the simulated gateway by some hours and ingest everything it sends."""
        totals = {"accepted": 0, "rejected": 0, "alarms": 0}
        for _ in range(max(1, min(hours, 24 * 7))):
            self.sim_clock += 3600
            batch = self.gateway.tick(list(self.segments.values()), ts=self.sim_clock)
            r = self.ingest(batch)
            totals["accepted"] += r["accepted"]
            totals["rejected"] += len(r["rejected"])
            totals["alarms"] += len(r["alarms"])
        return totals

    def history(self, segment_id: str, limit: int = 200) -> list[dict]:
        rows = self.db.execute("SELECT data FROM readings WHERE segment_id=? ORDER BY ts DESC LIMIT ?",
                               (segment_id, limit)).fetchall()
        return [json.loads(r[0]) for r in reversed(rows)]

    # ---------- views ----------
    def bus_segments(self, bus_id: str) -> list[Segment]:
        segs = [s for s in self.segments.values() if s.bus_id == bus_id and s.location == "bus"]
        return sorted(segs, key=lambda s: s.position or 0)

    def bus_ids(self) -> list[str]:
        return sorted({s.bus_id for s in self.segments.values() if s.bus_id and s.location == "bus"})

    def decision_for(self, seg: Segment):
        others = [o for o in self.bus_segments(seg.bus_id) if o.segment_id != seg.segment_id]
        return economics.decide(seg, others, self.cfg)

    def bus_view(self, bus_id: str) -> dict:
        segs = self.bus_segments(bus_id)
        if not segs:
            raise EcoSwapError(f"Unknown bus {bus_id}")
        items, flagged = [], 0
        for s in segs:
            d = self.decision_for(s)
            flagged += d.action == "replace"
            items.append({**s.to_dict(), "decision": d.to_dict()})
        min_soh = min(s.soh for s in segs)
        locked = any(s.isolated for s in segs)
        status = "locked" if locked else ("swap" if flagged else ("watch" if min_soh < 0.84 else "ok"))
        return {"bus_id": bus_id, "segments": items, "min_soh": min_soh, "status": status,
                "locked_out": locked,
                "usable_kwh": round(economics.usable_kwh(min_soh, self.cfg), 1),
                "route_kwh": self.cfg.daily_route_kwh}

    def fleet(self) -> dict:
        with self.lock:
            buses = [self.bus_view(b) for b in self.bus_ids()]
            counts = {k: sum(b["status"] == k for b in buses) for k in ("ok", "watch", "swap", "locked")}
            alarms = [{"segment_id": s.segment_id, "alarms": s.alarms}
                      for s in self.segments.values() if s.alarms and s.location == "bus"]
            locs = {}
            for s in self.segments.values():
                locs[s.location] = locs.get(s.location, 0) + 1
            return {"buses": buses, "counts": counts, "alarms": alarms, "locations": locs,
                    "saving": economics.swap_saving(self.cfg), "sim_time": self.sim_clock}

    def decisions(self) -> list[dict]:
        with self.lock:
            out = []
            for b in self.bus_ids():
                for s in self.bus_segments(b):
                    d = self.decision_for(s)
                    if d.action == "replace":
                        out.append({**d.to_dict(), "bus_id": b, "soh": s.soh,
                                    "margin_eur": round(d.keep_cost_eur - d.replace_cost_eur, 2)})
            return sorted(out, key=lambda d: d["soh"])

    def forecast(self, months: int = 12) -> dict:
        with self.lock:
            buckets = [0] * (months + 1)
            for b in self.bus_ids():
                segs = self.bus_segments(b)
                for s in segs:
                    others = [o for o in segs if o.segment_id != s.segment_id]
                    m = economics.months_until_flag(s, others, self.cfg, months)
                    if m is not None:
                        buckets[m] += 1
            return {"months": list(range(months + 1)), "segments_to_order": buckets,
                    "note": "Month 0 = flagged now. Assumes typical fade; a weak segment fades faster."}

    # ---------- decide / swap ----------
    def match(self, segment_id: str) -> dict:
        with self.lock:
            seg = self.get(segment_id)
            if seg.location != "bus":
                raise EcoSwapError(f"{segment_id} is not in a bus")
            staying = [o for o in self.bus_segments(seg.bus_id) if o.segment_id != segment_id]
            pool = [s for s in self.segments.values() if s.location == "pool"]
            return matching.find_match(staying, pool, self.cfg)

    def isolate(self, segment_id: str, bus: safety.BusState, tech: safety.Technician,
                feedback: Optional[safety.ContactorFeedback] = None) -> dict:
        with self.lock:
            seg = self.get(segment_id)
            if seg.location != "bus":
                raise EcoSwapError(f"{segment_id} is not in a bus")
            result = safety.request_isolation(bus, tech, seg.soc, feedback)
            if result["isolated"]:
                seg.isolated = True
                self.log("isolate", segment_id, tech.name, "Contactors opened and confirmed; bus locked out")
            else:
                self.log("isolate_blocked", segment_id, tech.name or "unknown", result["message"])
            return result

    def swap(self, segment_id: str, replacement_id: str, technician: str) -> dict:
        with self.lock:
            old = self.get(segment_id)
            new = self.get(replacement_id)
            if not old.isolated:
                raise EcoSwapError("Isolate the segment first: the swap is blocked until its contactors are confirmed open")
            if new.location != "pool":
                raise EcoSwapError(f"{replacement_id} is not in the segment pool")
            if not technician.strip():
                raise EcoSwapError("Name the technician closing the job")
            bus_id, position = old.bus_id, old.position
            staying = [o for o in self.bus_segments(bus_id) if o.segment_id != segment_id]
            target_soc = round(sum(o.soc for o in staying) / len(staying), 3) if staying else 0.5

            # replacement goes in, brought to the same charge level as the pack first
            new.location, new.bus_id, new.position, new.soc = "bus", bus_id, position, target_soc
            new.isolated = False
            self.gateway.true_soh[new.segment_id] = new.soh
            self.gateway.soc[new.segment_id] = target_soc

            # removed segment: storage level at the discharge station, then monitored storage
            old.location, old.bus_id, old.position = "storage", None, None
            old.isolated, old.alarms = False, []
            old.soc, old.temp_c = self.cfg.storage_soc_min, 15.0
            old.soh_test = None
            old.documents = {**old.documents, "test_report": False}

            self.log("swap", segment_id, technician,
                     f"Replaced by {replacement_id} in {bus_id} slot {position}; job closed, lockout released")
            self.log("storage", segment_id, technician,
                     f"Brought to {self.cfg.storage_soc_min:.0%} at the discharge station and stored")
            return {"bus": self.bus_view(bus_id), "removed": old.to_dict(),
                    "next": "Overnight charge balances the pack. Removed segment waits for a lab test."}

    # ---------- store / route ----------
    def storage(self) -> list[dict]:
        with self.lock:
            return [{**storage.storage_status(s, self.cfg), "route": routing.route(s, self.cfg)}
                    for s in self.segments.values() if s.location in ("storage", "testing")]

    def route(self, segment_id: str) -> dict:
        with self.lock:
            return routing.route(self.get(segment_id), self.cfg)

    def apply_route(self, segment_id: str, actor: str = "app") -> dict:
        with self.lock:
            seg = self.get(segment_id)
            if seg.location not in ("storage", "testing"):
                raise EcoSwapError(f"{segment_id} is not waiting for routing")
            r = routing.route(seg, self.cfg)
            move = {"pool": "pool", "second_life": "second_life", "recycling": "recycling",
                    "test": "testing"}.get(r["outcome"])
            if move:
                seg.location = move
                self.log("route", segment_id, actor, f"{r['outcome']}: {r['next_step']}")
            else:
                self.log("route", segment_id, actor, f"Held: {r['next_step']}")
            return {**r, "location": seg.location}

    def lab_test(self, segment_id: str, actor: str = "testing centre") -> dict:
        with self.lock:
            seg = self.get(segment_id)
            if seg.location not in ("storage", "testing"):
                raise EcoSwapError(f"{segment_id} is not at the testing centre or in storage")
            measured = round(max(0.0, min(1.0, (seg.soh or 0.7) + self.test_rng.uniform(-0.02, 0.02))), 3)
            seg.soh_test = measured
            if seg.soh is None:
                seg.soh = measured
            if abs(seg.soh - measured) > self.cfg.figure_conflict_tolerance:
                seg.soh = measured           # a fresh lab test replaces an outdated figure
            seg.documents = {**seg.documents, "test_report": True}
            seg.location = "storage"
            self.log("test", segment_id, actor, f"Capacity test: {measured:.0%}")
            return {"segment": seg.to_dict(), "route": routing.route(seg, self.cfg)}

    def add_document(self, segment_id: str, document: str, actor: str = "owner") -> dict:
        with self.lock:
            seg = self.get(segment_id)
            if document not in routing.DOC_NAMES:
                raise EcoSwapError(f"Unknown document {document}; use one of {list(routing.DOC_NAMES)}")
            seg.documents = {**seg.documents, document: True}
            self.log("document", segment_id, actor, f"{routing.DOC_NAMES[document]} received")
            return {"segment": seg.to_dict(), "route": routing.route(seg, self.cfg)}

    def events(self, limit: int = 100) -> list[dict]:
        rows = self.db.execute("SELECT ts, kind, segment_id, actor, message FROM events "
                               "ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
        return [dict(zip(("ts", "kind", "segment_id", "actor", "message"), r)) for r in rows]
