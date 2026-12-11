"""Health matching: pick a replacement whose health fits the segments staying in the bus."""

from __future__ import annotations

from .config import Config, DEFAULT
from .models import Segment


def evidence_complete(seg: Segment) -> bool:
    return seg.soh_test is not None and all(seg.documents.get(k) for k in
                                            ("bms_history", "test_report", "passport"))


def find_match(staying: list[Segment], pool: list[Segment], cfg: Config = DEFAULT) -> dict:
    """Best pool segment for a bus, given the segments that stay in it."""
    if not staying:
        return {"match": None, "target_soh": None, "note": "No segments stay in this bus"}
    target = sum(s.soh for s in staying) / len(staying)
    allow_new = target >= cfg.new_segment_min_avg_soh
    candidates = [p for p in pool
                  if p.location == "pool" and not p.damaged and evidence_complete(p)
                  and (allow_new or not p.is_new)]
    if not candidates:
        return {"match": None, "target_soh": round(target, 3), "note": "No suitable segment in the pool"}
    best = min(candidates, key=lambda p: (abs(p.soh - target), p.segment_id))
    gap = abs(best.soh - target)
    note = ("Health matches the segments staying in the bus" if gap <= cfg.match_tolerance else
            f"Closest available is {gap:.0%} away from the others: order a closer match if possible")
    return {"match": best.segment_id, "match_soh": best.soh, "target_soh": round(target, 3),
            "gap": round(gap, 3), "within_tolerance": gap <= cfg.match_tolerance,
            "is_new": best.is_new, "note": note}
