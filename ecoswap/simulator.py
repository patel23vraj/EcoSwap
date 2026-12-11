"""Simulated fleet and battery gateway.

There is no real fleet data yet, so this module creates a fictional fleet of buses and
streams readings from every segment the way a bus's data gateway would. The random
generator is seeded (mulberry32, same as the browser demo) so every run is repeatable.
"""

from __future__ import annotations

import math
import time

from .config import Config, DEFAULT
from .models import Reading, Segment


class Rng:
    """mulberry32: tiny seeded generator, identical in Python and JavaScript."""

    def __init__(self, seed: int):
        self.state = seed & 0xFFFFFFFF

    def random(self) -> float:
        self.state = (self.state + 0x6D2B79F5) & 0xFFFFFFFF
        t = self.state
        t = ((t ^ (t >> 15)) * (t | 1)) & 0xFFFFFFFF
        t ^= (t + (((t ^ (t >> 7)) * (t | 61)) & 0xFFFFFFFF)) & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296

    def uniform(self, a: float, b: float) -> float:
        return a + (b - a) * self.random()


def _segment_soh(rng: Rng, age_years: float) -> float:
    fade = 0.022 * age_years + rng.uniform(-0.015, 0.015)
    if rng.random() < 0.06:           # a few segments wear much faster (bad cells, heat)
        fade += rng.uniform(0.08, 0.20)
    return round(max(0.45, min(1.0, 1.0 - fade)), 3)


def _resistance(soh: float) -> float:
    return round(1.2 * (1 + 3.0 * (1 - soh)), 3)   # milliohm per segment, rises as it ages


def build_fleet(seed: int = 7, cfg: Config = DEFAULT) -> list[Segment]:
    """Fleet segments in buses, plus a pool of spares and a few segments in storage."""
    rng = Rng(seed)
    segments: list[Segment] = []
    for b in range(1, cfg.buses + 1):
        bus_id = f"BUS-{b:03d}"
        age = rng.uniform(0.3, 9.0)
        for p in range(1, cfg.segments_per_bus + 1):
            soh = _segment_soh(rng, age)
            segments.append(Segment(
                segment_id=f"{bus_id}-S{p}", bus_id=bus_id, position=p, location="bus",
                soh=soh, resistance_mohm=_resistance(soh), cycles=int(age * 300),
                soc=round(rng.uniform(0.4, 0.9), 3),
                voltage_v=round(cfg.segment_nominal_v, 1), is_new=age < 0.5))

    for i in range(1, 19):              # used spares in the segment pool, already tested
        soh = round(rng.uniform(0.80, 0.96), 3)
        segments.append(Segment(
            segment_id=f"POOL-{i:02d}", bus_id=None, position=None, location="pool",
            soh=soh, soh_test=soh, resistance_mohm=_resistance(soh), cycles=int((1 - soh) * 12000),
            soc=0.40, documents={"bms_history": True, "test_report": True, "passport": True}))
    for i in range(1, 4):               # brand-new spares
        segments.append(Segment(
            segment_id=f"NEW-{i:02d}", bus_id=None, position=None, location="pool",
            soh=1.0, soh_test=1.0, resistance_mohm=_resistance(1.0), cycles=0, soc=0.40, is_new=True,
            documents={"bms_history": True, "test_report": True, "passport": True}))

    storage = [  # removed segments waiting for routing, with mixed evidence
        ("STORE-01", 0.72, 0.71, {"bms_history": True, "test_report": True, "passport": True}, 0.42, 14.0),
        ("STORE-02", 0.84, None, {"bms_history": True, "test_report": False, "passport": True}, 0.35, 9.0),
        ("STORE-03", 0.78, 0.64, {"bms_history": True, "test_report": True, "passport": True}, 0.55, 18.0),
        ("STORE-04", 0.66, 0.66, {"bms_history": True, "test_report": True, "passport": False}, 0.31, -3.0),
        ("STORE-05", 0.41, 0.40, {"bms_history": True, "test_report": True, "passport": True}, 0.24, 12.0),
    ]
    for sid, soh, test, docs, soc, temp in storage:
        segments.append(Segment(
            segment_id=sid, bus_id=None, position=None, location="storage", soh=soh, soh_test=test,
            resistance_mohm=_resistance(soh), cycles=int((1 - soh) * 12000), soc=soc, temp_c=temp,
            documents=docs))
    return segments


class Gateway:
    """Produces the telemetry stream for every segment that is in a bus."""

    def __init__(self, segments: list[Segment], seed: int = 11, cfg: Config = DEFAULT):
        self.rng = Rng(seed)
        self.cfg = cfg
        self.true_soh = {s.segment_id: s.soh for s in segments}
        self.soc = {s.segment_id: s.soc for s in segments}
        self.cycles = {s.segment_id: s.cycles for s in segments}
        self.tick_no = 0

    def reading(self, seg: Segment, ts: float) -> Reading:
        cfg, rng = self.cfg, self.rng
        sid = seg.segment_id
        true = self.true_soh.setdefault(sid, seg.soh)
        hour = (self.tick_no % 24)
        driving = 6 <= hour <= 22
        current = rng.uniform(60, 180) if driving else -rng.uniform(80, 120)
        soc = self.soc.get(sid, 0.6)
        soc += (-0.035 if driving else 0.06) / max(true, 0.3)
        soc = min(0.98, max(0.08, soc))
        self.soc[sid] = soc
        if not driving and soc >= 0.97:
            self.cycles[sid] = self.cycles.get(sid, 0) + 1
        weak = 1 - true
        cell_v = 3.0 + 1.15 * soc
        spread = 0.01 + 0.25 * weak ** 2 + rng.uniform(0, 0.01)
        temp = 18 + abs(current) * 0.07 + 25 * weak + rng.uniform(-1.5, 1.5)
        noisy_soh = true + rng.uniform(-0.01, 0.01)
        return Reading(
            segment_id=sid, bus_id=seg.bus_id or "", ts=ts,
            pack_voltage_v=round(cell_v * cfg.cells_in_series_per_segment, 1),
            cell_v_min=round(cell_v - spread / 2, 3), cell_v_max=round(cell_v + spread / 2, 3),
            current_a=round(current, 1), temp_c=round(temp, 1), soc=round(soc, 3),
            soh=round(max(0.0, min(1.0, noisy_soh)), 3),
            resistance_mohm=round(_resistance(true) * (1 + 0.004 * (temp - 25)), 3),
            cycles=self.cycles.get(sid, 0))

    def tick(self, segments: list[Segment], ts: float | None = None) -> list[Reading]:
        ts = time.time() if ts is None else ts
        self.tick_no += 1
        for sid in self.true_soh:          # slow ageing every simulated hour
            self.true_soh[sid] = max(0.3, self.true_soh[sid] - 0.00002)
        return [self.reading(s, ts) for s in segments if s.location == "bus" and not s.isolated]


def route_energy_ok(min_soh: float, cfg: Config = DEFAULT) -> bool:
    """Can a pack whose weakest segment has this health still finish a day's routes?"""
    usable = cfg.segments_per_bus * cfg.segment_kwh * min_soh * cfg.usable_window
    return usable >= cfg.daily_route_kwh and not math.isnan(usable)
