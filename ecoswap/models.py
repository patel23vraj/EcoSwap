"""Data types shared by every part of EcoSwap."""

from __future__ import annotations

from dataclasses import dataclass, field, asdict
from typing import Optional


@dataclass
class Reading:
    """One telemetry message from a segment, as the bus gateway sends it."""
    segment_id: str
    bus_id: str
    ts: float                 # seconds since epoch
    pack_voltage_v: float     # segment terminal voltage
    cell_v_min: float
    cell_v_max: float
    current_a: float          # + discharging, - charging
    temp_c: float
    soc: float                # state of charge, 0-1
    soh: float                # state of health from the BMS, 0-1
    resistance_mohm: float
    cycles: int

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class Segment:
    """Current state of one segment, kept up to date from its readings."""
    segment_id: str
    bus_id: Optional[str]           # None when the segment is not in a bus
    position: Optional[int]         # 1-5 slot in the bus
    location: str                   # bus | pool | storage | second_life | recycling | testing
    soh: Optional[float]            # smoothed BMS state of health (None = no figure)
    soh_test: Optional[float] = None  # lab capacity test result, if any
    resistance_mohm: float = 0.0
    cycles: int = 0
    soc: float = 0.5
    temp_c: float = 20.0
    voltage_v: float = 0.0
    cell_spread_v: float = 0.0
    is_new: bool = False
    damaged: bool = False
    documents: dict = field(default_factory=lambda: {"bms_history": True, "test_report": False,
                                                       "passport": True})
    alarms: list = field(default_factory=list)
    last_seen: float = 0.0
    isolated: bool = False

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class Decision:
    segment_id: str
    action: str          # keep | replace
    keep_cost_eur: float
    replace_cost_eur: float
    reasons: list

    def to_dict(self) -> dict:
        return asdict(self)
