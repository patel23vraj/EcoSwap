"""SecondCharge routing rules: four questions asked in a fixed order.

1. Is there a health figure on file?   No  -> Test
2. Do the figures agree?               No  -> Test (plan with the lower value)
3. Does it fit a destination?          bus pool / second life / recycling
4. Are all documents on file?          No test report -> Test; other record missing -> Ask; all there -> send it
"""

from __future__ import annotations

from .config import Config, DEFAULT
from .models import Segment

DOC_NAMES = {"bms_history": "BMS history", "test_report": "lab test report", "passport": "battery passport"}
DESTINATION_LABEL = {"pool": "Segment pool (another bus)", "second_life": "Second life (battery bank)",
                     "recycling": "Recycling"}


def destination_for(soh: float, damaged: bool, cfg: Config) -> str:
    if damaged:
        return "recycling"
    if soh >= cfg.bus_min_soh:
        return "pool"
    if soh >= cfg.second_life_min_soh:
        return "second_life"
    return "recycling"


def route(seg: Segment, cfg: Config = DEFAULT) -> dict:
    figures = [f for f in (seg.soh, seg.soh_test) if f is not None]
    steps = []

    # 1. Is there a health figure on file?
    if not figures:
        steps.append("No health figure on file")
        return _result(seg, "test", None, steps, "Run a capacity test before any match")
    steps.append("Health figure on file")

    # 2. Do the figures agree?
    planning = min(figures)
    if len(figures) == 2 and abs(seg.soh - seg.soh_test) > cfg.figure_conflict_tolerance:
        steps.append(f"Figures disagree: BMS {seg.soh:.0%} vs test {seg.soh_test:.0%}")
        plan = DESTINATION_LABEL[destination_for(planning, seg.damaged, cfg)]
        return _result(seg, "test", planning, steps,
                       f"Re-test; until then plan with {planning:.0%} ({plan})")
    steps.append("Figures agree" if len(figures) == 2 else "Only one figure, nothing to compare")

    # 3. Does it fit a destination?
    dest = destination_for(planning, seg.damaged, cfg)
    steps.append(f"Fits: {DESTINATION_LABEL[dest]}")
    if dest == "recycling":
        return _result(seg, "recycling", planning, steps, "Send to the recycler; materials go back to the maker")

    # 4. Are all documents on file?
    if not seg.documents.get("test_report"):
        steps.append("Missing: lab test report")
        return _result(seg, "test", planning, steps,
                       f"Fits {DESTINATION_LABEL[dest]} on paper; run a capacity test before sending it",
                       intended=dest)
    missing = [DOC_NAMES[k] for k in DOC_NAMES if not seg.documents.get(k)]
    if missing:
        steps.append("Missing: " + ", ".join(missing))
        return _result(seg, "ask", planning, steps,
                       f"Fits {DESTINATION_LABEL[dest]}, but ask for the {', '.join(missing)}",
                       intended=dest)
    steps.append("All documents on file")
    return _result(seg, dest, planning, steps, f"Send to {DESTINATION_LABEL[dest]}")


def _result(seg, outcome, planning, steps, next_step, intended=None) -> dict:
    return {"segment_id": seg.segment_id, "outcome": outcome, "planning_soh": planning,
            "intended": intended, "steps": steps, "next_step": next_step}
