"""Assumptions used across EcoSwap.

Every number here is a demo assumption, not measured data. Change them in one place
(or through the API's /config endpoint) when the team has real figures.
"""

from dataclasses import dataclass, asdict


@dataclass
class Config:
    # Fleet and battery
    buses: int = 100
    segments_per_bus: int = 5
    segment_kwh: float = 70.0            # nominal energy per segment (pack = 350 kWh)
    cells_in_series_per_segment: int = 40
    nominal_cell_v: float = 3.6
    daily_route_kwh: float = 250.0       # energy one bus needs for a day's routes
    usable_window: float = 0.85          # share of capacity used day to day

    # Money (EUR) - placeholders until the team has a real pack price
    pack_price_eur: float = 70_000.0     # price of one new 5-segment pack
    swap_labour_eur: float = 400.0
    night_out_of_service_eur: float = 300.0
    matched_segment_discount: float = 0.6  # used segment price = new price x health x this
    deficit_cost_per_kwh_eur: float = 1.5  # cost of covering missing range (spare bus, top-up)
    electricity_eur_per_kwh: float = 0.20
    service_days_per_month: int = 26
    horizon_months: int = 12             # keep-vs-replace is compared over this horizon

    # Health thresholds (state of health, 0-1)
    bus_min_soh: float = 0.80            # good enough to drive in a bus
    second_life_min_soh: float = 0.60    # still stores energy reliably
    figure_conflict_tolerance: float = 0.03  # BMS and lab test may differ by this much
    new_segment_min_avg_soh: float = 0.95    # brand-new segments only go to buses this healthy
    match_tolerance: float = 0.05        # replacement may differ from the others by this much

    # Storage between lives
    storage_soc_min: float = 0.30
    storage_soc_max: float = 0.50
    storage_min_temp_c: float = 0.0
    storage_max_temp_c: float = 35.0

    # Live alarms on the bus
    max_cell_temp_c: float = 55.0
    max_voltage_spread_v: float = 0.15   # per-cell spread inside one segment

    @property
    def segment_price_eur(self) -> float:
        return self.pack_price_eur / self.segments_per_bus

    @property
    def segment_nominal_v(self) -> float:
        return self.cells_in_series_per_segment * self.nominal_cell_v

    def to_dict(self) -> dict:
        d = asdict(self)
        d["segment_price_eur"] = self.segment_price_eur
        d["segment_nominal_v"] = self.segment_nominal_v
        return d

    def update(self, values: dict) -> None:
        for key, value in values.items():
            if not hasattr(self, key) or key.startswith("_") or isinstance(getattr(type(self), key, None), property):
                raise KeyError(f"Unknown setting: {key}")
            current = getattr(self, key)
            setattr(self, key, type(current)(value))


DEFAULT = Config()
