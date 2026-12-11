"""EcoSwap web API (FastAPI). Also serves the web dashboard at /.

Run:  python -m ecoswap serve      then open http://localhost:8000
Docs: http://localhost:8000/docs
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import renew, safety
from .models import Reading
from .service import EcoSwapError, FleetService

WEB_DIR = Path(__file__).resolve().parent.parent / "web"

app = FastAPI(title="EcoSwap API", version="1.0",
              description="Monitor, decide, swap, store and route bus battery segments.")
service = FleetService(db_path=os.environ.get("ECOSWAP_DB", "ecoswap.db"))


class ReadingIn(BaseModel):
    segment_id: str
    bus_id: str = ""
    ts: float
    pack_voltage_v: float
    cell_v_min: float
    cell_v_max: float
    current_a: float
    temp_c: float
    soc: float
    soh: float
    resistance_mohm: float
    cycles: int = 0


class IsolateIn(BaseModel):
    parked: bool = True
    in_neutral: bool = True
    parking_brake: bool = True
    charger_connected: bool = False
    pack_current_a: float = 0.0
    technician: str = ""
    certified: bool = False
    on_site: bool = False
    local_network: bool = False
    contactors_confirmed: bool = True


class SwapIn(BaseModel):
    replacement_id: str
    technician: str


class DocumentIn(BaseModel):
    document: str = Field(description="bms_history, test_report or passport")


def _run(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except EcoSwapError as e:
        raise HTTPException(status_code=409, detail=str(e))


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/config")
def get_config():
    return service.cfg.to_dict()


@app.put("/api/config")
def put_config(values: dict):
    try:
        service.cfg.update(values)
    except (KeyError, ValueError) as e:
        raise HTTPException(status_code=422, detail=str(e))
    return service.cfg.to_dict()


@app.post("/api/telemetry")
def post_telemetry(readings: list[ReadingIn]):
    """Endpoint the bus data gateway posts readings to."""
    return service.ingest([Reading(**r.model_dump()) for r in readings])


@app.post("/api/simulate/tick")
def simulate_tick(hours: int = 1):
    return service.tick(hours)


@app.post("/api/reset")
def reset():
    service.reset()
    return {"ok": True}


@app.get("/api/fleet")
def fleet():
    return service.fleet()


@app.get("/api/buses/{bus_id}")
def bus(bus_id: str):
    return _run(service.bus_view, bus_id)


@app.get("/api/segments/{segment_id}")
def segment(segment_id: str):
    seg = _run(service.get, segment_id)
    return {**seg.to_dict(), "history": service.history(segment_id, 48)}


@app.get("/api/decisions")
def decisions():
    return service.decisions()


@app.get("/api/forecast")
def forecast(months: int = 12):
    return service.forecast(months)


@app.get("/api/match/{segment_id}")
def match(segment_id: str):
    return _run(service.match, segment_id)


@app.post("/api/isolate/{segment_id}")
def isolate(segment_id: str, body: IsolateIn):
    bus_state = safety.BusState(body.parked, body.in_neutral, body.parking_brake,
                                body.charger_connected, body.pack_current_a)
    tech = safety.Technician(body.technician, body.certified, body.on_site, body.local_network)
    feedback = safety.ContactorFeedback() if body.contactors_confirmed else safety.ContactorFeedback(
        opened_positive=True, opened_negative=False, output_voltage_v=144.0)
    return _run(service.isolate, segment_id, bus_state, tech, feedback)


@app.post("/api/swap/{segment_id}")
def swap(segment_id: str, body: SwapIn):
    return _run(service.swap, segment_id, body.replacement_id, body.technician)


@app.get("/api/storage")
def storage():
    return service.storage()


@app.get("/api/route/{segment_id}")
def route(segment_id: str):
    return _run(service.route, segment_id)


@app.post("/api/route/{segment_id}/apply")
def apply_route(segment_id: str):
    return _run(service.apply_route, segment_id)


@app.post("/api/test/{segment_id}")
def lab_test(segment_id: str):
    return _run(service.lab_test, segment_id)


@app.post("/api/documents/{segment_id}")
def add_document(segment_id: str, body: DocumentIn):
    return _run(service.add_document, segment_id, body.document)


@app.get("/api/renew")
def renew_test():
    return renew.compare()


@app.get("/api/events")
def events(limit: int = 100):
    return service.events(limit)


if WEB_DIR.exists():
    app.mount("/static", StaticFiles(directory=WEB_DIR), name="static")

    @app.get("/", include_in_schema=False)
    def index():
        return FileResponse(WEB_DIR / "index.html")
