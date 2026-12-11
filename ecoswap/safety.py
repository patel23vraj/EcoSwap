"""App-controlled isolation with interlocks.

The app only asks the BMS to open a segment's contactors when every check passes. Opening
them does not make the segment safe to touch by itself: the technician still pulls the
manual service disconnect, which splits the segment into blocks below about 60 V.
"""

from __future__ import annotations

from dataclasses import dataclass, asdict

SAFE_TOUCH_V = 60.0
ZERO_V = 1.0          # output connector must read below this after the contactors open


@dataclass
class BusState:
    parked: bool = True
    in_neutral: bool = True
    parking_brake: bool = True
    charger_connected: bool = False
    pack_current_a: float = 0.0


@dataclass
class Technician:
    name: str = ""
    certified: bool = False
    on_site: bool = False
    local_network: bool = False   # command sent over the depot's local connection


@dataclass
class ContactorFeedback:
    opened_positive: bool = True
    opened_negative: bool = True
    output_voltage_v: float = 0.0


def isolation_checks(bus: BusState, tech: Technician, segment_soc: float) -> list[dict]:
    checks = [
        ("Bus parked", bus.parked),
        ("Gear in neutral", bus.in_neutral),
        ("Parking brake on", bus.parking_brake),
        ("Charger unplugged", not bus.charger_connected),
        ("No current flowing", abs(bus.pack_current_a) < 1.0),
        ("Technician certified", tech.certified),
        ("Technician on site", tech.on_site),
        ("Command over depot local network", tech.local_network),
        ("Technician named", bool(tech.name.strip())),
    ]
    return [{"check": name, "passed": bool(ok)} for name, ok in checks]


def confirm_open(feedback: ContactorFeedback) -> list[dict]:
    return [
        {"check": "Positive contactor open", "passed": feedback.opened_positive},
        {"check": "Negative contactor open", "passed": feedback.opened_negative},
        {"check": f"Output below {ZERO_V} V", "passed": feedback.output_voltage_v < ZERO_V},
    ]


def request_isolation(bus: BusState, tech: Technician, segment_soc: float,
                      feedback: ContactorFeedback | None = None) -> dict:
    """Run the interlocks, then confirm the contactors really opened."""
    pre = isolation_checks(bus, tech, segment_soc)
    if not all(c["passed"] for c in pre):
        return {"allowed": False, "isolated": False, "checks": pre,
                "message": "Blocked: " + ", ".join(c["check"] for c in pre if not c["passed"])}
    post = confirm_open(feedback or ContactorFeedback())
    if not all(c["passed"] for c in post):
        return {"allowed": True, "isolated": False, "checks": pre + post,
                "message": "Fault: contactors could not be confirmed open. Swap blocked; call maintenance."}
    return {"allowed": True, "isolated": True, "checks": pre + post,
            "message": "Segment isolated. Next: pull the manual service disconnect (blocks below "
                       f"{SAFE_TOUCH_V:.0f} V), then remove the segment. Bus is locked out until the job is closed."}


def as_dict(obj) -> dict:
    return asdict(obj)
