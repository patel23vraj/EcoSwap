"""Economic threshold: replace a segment when keeping it costs more than replacing it.

In a series-wired pack the weakest segment limits the whole battery. So the main cost of
keeping a weak segment is the range the bus loses because of it, which replacing that one
segment wins back. A weak segment also wastes energy as heat because its resistance is higher.
"""

from __future__ import annotations

from .config import Config, DEFAULT
from .models import Decision, Segment

FADE_PER_MONTH = 0.0018      # typical health loss per month in bus service
HEAT_LOSS_SHARE = 0.02       # energy share lost as heat per unit of extra resistance ratio
NEW_RESISTANCE = 1.2         # milliohm, a new segment (matches the simulator)


def usable_kwh(min_soh: float, cfg: Config) -> float:
    return cfg.segments_per_bus * cfg.segment_kwh * min_soh * cfg.usable_window


def range_cost_month(soh: float, others: list[float], cfg: Config) -> float:
    """Monthly cost of the range this segment takes away, compared with a matched replacement."""
    if not others:
        return 0.0
    now = min([soh] + others)
    after = min(others)          # a matched replacement is about as healthy as the others
    if soh > now + 1e-9:         # not the weakest segment: it isn't limiting the pack
        return 0.0
    deficit_now = max(0.0, cfg.daily_route_kwh - usable_kwh(now, cfg))
    deficit_after = max(0.0, cfg.daily_route_kwh - usable_kwh(after, cfg))
    return (deficit_now - deficit_after) * cfg.deficit_cost_per_kwh_eur * cfg.service_days_per_month


def heat_cost_month(resistance_mohm: float, cfg: Config) -> float:
    extra = max(0.0, resistance_mohm / NEW_RESISTANCE - 1)
    kwh_per_day = cfg.daily_route_kwh / cfg.segments_per_bus * HEAT_LOSS_SHARE * extra
    return kwh_per_day * cfg.electricity_eur_per_kwh * cfg.service_days_per_month


def replacement_cost(replacement_soh: float, is_new: bool, cfg: Config) -> float:
    price = cfg.segment_price_eur if is_new else (
        cfg.segment_price_eur * replacement_soh * cfg.matched_segment_discount)
    return price + cfg.swap_labour_eur + cfg.night_out_of_service_eur


def decide(seg: Segment, others: list[Segment], cfg: Config = DEFAULT) -> Decision:
    other_soh = [o.soh for o in others]
    target = sum(other_soh) / len(other_soh) if other_soh else seg.soh
    monthly = range_cost_month(seg.soh, other_soh, cfg) + heat_cost_month(seg.resistance_mohm, cfg)
    keep = monthly * cfg.horizon_months
    replace = replacement_cost(target, False, cfg)
    reasons = []
    action = "keep"
    if seg.damaged:
        action, reasons = "replace", ["Marked damaged"]
    elif seg.soh < cfg.second_life_min_soh:
        action, reasons = "replace", [f"Health {seg.soh:.0%} is below the safe minimum"]
    elif keep > replace:
        action = "replace"
        reasons.append(f"Keeping it costs about €{keep:,.0f} over {cfg.horizon_months} months; "
                       f"a matched replacement costs about €{replace:,.0f}")
    if any("High temperature" in a for a in seg.alarms):
        action = "replace"
        reasons.append("Overheating: inspect before the next shift")
    if action == "keep":
        reasons.append(f"Keeping it costs about €{keep:,.0f} over {cfg.horizon_months} months, "
                       f"less than a €{replace:,.0f} swap")
    return Decision(seg.segment_id, action, round(keep, 2), round(replace, 2), reasons)


def months_until_flag(seg: Segment, others: list[Segment], cfg: Config = DEFAULT,
                      max_months: int = 12) -> int | None:
    """Months until this segment is expected to cross the threshold (0 = now)."""
    for m in range(max_months + 1):
        future = Segment(**{**seg.to_dict(), "soh": max(0.0, seg.soh - FADE_PER_MONTH * m * 1.5),
                            "resistance_mohm": seg.resistance_mohm * (1 + 0.01 * m)})
        others_future = [Segment(**{**o.to_dict(), "soh": max(0.0, o.soh - FADE_PER_MONTH * m)})
                         for o in others]
        if decide(future, others_future, cfg).action == "replace":
            return m
    return None


def swap_saving(cfg: Config = DEFAULT, matched_soh: float = 0.85) -> dict:
    """Saving from replacing one segment instead of the whole pack."""
    whole = cfg.pack_price_eur + cfg.swap_labour_eur + cfg.night_out_of_service_eur
    one = replacement_cost(matched_soh, False, cfg)
    one_new = replacement_cost(1.0, True, cfg)
    return {"whole_pack_eur": round(whole), "one_matched_segment_eur": round(one),
            "one_new_segment_eur": round(one_new), "saving_eur": round(whole - one),
            "saving_share": round((whole - one) / whole, 3)}
