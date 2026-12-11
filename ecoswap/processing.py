"""Ingest pipeline: validate each reading, update the segment's state, raise alarms."""

from __future__ import annotations

from .config import Config, DEFAULT
from .models import Reading, Segment

SOH_SMOOTHING = 0.2   # weight of the newest reading in the smoothed health figure

LIMITS = {
    "pack_voltage_v": (0.0, 1000.0),
    "cell_v_min": (2.0, 4.4),
    "cell_v_max": (2.0, 4.4),
    "current_a": (-1000.0, 1000.0),
    "temp_c": (-40.0, 90.0),
    "soc": (0.0, 1.0),
    "soh": (0.0, 1.0),
    "resistance_mohm": (0.0, 100.0),
}


def validate(r: Reading) -> list[str]:
    """Return the problems with a reading; an empty list means it can be used."""
    problems = []
    for name, (low, high) in LIMITS.items():
        value = getattr(r, name)
        if value is None or not (low <= value <= high):
            problems.append(f"{name}={value} outside {low}..{high}")
    if r.cell_v_min > r.cell_v_max:
        problems.append("cell_v_min is above cell_v_max")
    if r.cycles < 0:
        problems.append("cycles is negative")
    return problems


def ingest(seg: Segment, r: Reading, cfg: Config = DEFAULT) -> list[str]:
    """Apply one valid reading to its segment. Returns alarms raised by this reading."""
    previous = seg.soh
    seg.soh = round((1 - SOH_SMOOTHING) * seg.soh + SOH_SMOOTHING * r.soh, 4)
    seg.soc = r.soc
    seg.temp_c = r.temp_c
    seg.voltage_v = r.pack_voltage_v
    seg.cell_spread_v = round(r.cell_v_max - r.cell_v_min, 3)
    seg.resistance_mohm = r.resistance_mohm
    seg.cycles = max(seg.cycles, r.cycles)
    seg.last_seen = r.ts

    alarms = []
    if r.temp_c > cfg.max_cell_temp_c:
        alarms.append(f"High temperature: {r.temp_c} °C")
    if seg.cell_spread_v > cfg.max_voltage_spread_v:
        alarms.append(f"Cell voltage spread {seg.cell_spread_v} V (cell imbalance)")
    if previous - r.soh > 0.05:
        alarms.append(f"Sudden health drop: reading {r.soh:.2f} vs {previous:.2f}")
    seg.alarms = alarms
    return alarms


def ingest_batch(segments: dict[str, Segment], readings: list[Reading],
                 cfg: Config = DEFAULT) -> dict:
    """Process a batch from the gateway. Unknown or invalid readings are rejected, not guessed."""
    accepted, rejected, alarms = 0, [], []
    for r in readings:
        seg = segments.get(r.segment_id)
        if seg is None:
            rejected.append({"segment_id": r.segment_id, "problems": ["unknown segment"]})
            continue
        if seg.isolated:
            rejected.append({"segment_id": r.segment_id, "problems": ["segment is isolated"]})
            continue
        problems = validate(r)
        if problems:
            rejected.append({"segment_id": r.segment_id, "problems": problems})
            continue
        for a in ingest(seg, r, cfg):
            alarms.append({"segment_id": r.segment_id, "alarm": a})
        accepted += 1
    return {"accepted": accepted, "rejected": rejected, "alarms": alarms}
