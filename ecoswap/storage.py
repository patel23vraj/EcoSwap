"""Safe storage between lives: partial charge, above freezing, nothing connected, watched."""

from __future__ import annotations

from .config import Config, DEFAULT
from .models import Segment


def storage_status(seg: Segment, cfg: Config = DEFAULT) -> dict:
    actions, ok = [], True
    if seg.damaged or seg.alarms:
        ok = False
        actions.append("Abnormal: move to the separate damaged-battery cabinet and send to Test")
    if seg.soc < cfg.storage_soc_min:
        ok = False
        if seg.temp_c <= cfg.storage_min_temp_c:
            actions.append(f"Charge low ({seg.soc:.0%}) but too cold to charge: warm above "
                           f"{cfg.storage_min_temp_c:.0f} °C first, then top up to {cfg.storage_soc_min:.0%}")
        else:
            actions.append(f"Top up from {seg.soc:.0%} to {cfg.storage_soc_min:.0%}-{cfg.storage_soc_max:.0%}")
    elif seg.soc > cfg.storage_soc_max:
        ok = False
        actions.append(f"Discharge from {seg.soc:.0%} to {cfg.storage_soc_max:.0%} at the discharge station")
    if seg.temp_c <= cfg.storage_min_temp_c:
        ok = False
        actions.append(f"{seg.temp_c} °C: switch on the enclosure heater; never charge below 0 °C")
    elif seg.temp_c > cfg.storage_max_temp_c:
        ok = False
        actions.append(f"{seg.temp_c} °C: improve ventilation or move to a cooler room")
    if not actions:
        actions.append("Stored correctly: keep monitoring")
    return {"segment_id": seg.segment_id, "ok": ok, "soc": seg.soc, "temp_c": seg.temp_c,
            "actions": actions}
