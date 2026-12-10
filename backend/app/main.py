"""FastAPI service: runs the simulation clock and exposes the twin over REST + WebSocket."""
from __future__ import annotations

import asyncio
import time
from contextlib import asynccontextmanager, suppress
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .bus import Bus
from .house import ROOM_BY_ID, ROOMS
from .physical import FAULT_KINDS, PhysicalHouse
from .twin import DigitalTwin

SIM_START = datetime(2026, 1, 15, 6, 0, tzinfo=timezone.utc).timestamp()
TICK_S = 0.1
BROADCAST_S = 0.5
SPEEDS = (0, 1, 10, 60, 300, 900)
HvacMode = Literal["off", "heat", "cool", "auto"]


class Simulation:
    def __init__(self) -> None:
        self.bus = Bus()
        self.twin = DigitalTwin(self.bus)  # subscribe before the house starts publishing
        self.house = PhysicalHouse(self.bus, SIM_START)
        self.house.publish_telemetry()
        self.speed = 60

    async def run(self) -> None:
        last = time.perf_counter()
        while True:
            await asyncio.sleep(TICK_S)
            now = time.perf_counter()
            # cap the catch-up so a paused laptop doesn't simulate hours in one go
            self.house.advance(min(now - last, 1.0) * self.speed)
            last = now

    def snapshot(self) -> dict:
        snap = self.twin.snapshot()
        snap["speed"] = self.speed
        snap["faults"] = self.house.faults()  # ground truth, shown only in the Scenario Lab
        return snap


sim = Simulation()


@asynccontextmanager
async def lifespan(app: FastAPI):
    task = asyncio.create_task(sim.run())
    yield
    task.cancel()
    with suppress(asyncio.CancelledError):
        await task


app = FastAPI(title="Smart Home Digital Twin", lifespan=lifespan)


# --- REST ---------------------------------------------------------------------

class HvacCommand(BaseModel):
    hvac_mode: HvacMode | None = None
    setpoint: float | None = Field(default=None, ge=10, le=30)


class ScenarioRequest(BaseModel):
    action: Literal["inject", "clear"]
    room: str | None = None
    kind: Literal["window_open", "hvac_degraded"] | None = None


class SpeedRequest(BaseModel):
    speed: int


def _room_or_404(room_id: str) -> None:
    if room_id not in ROOM_BY_ID:
        raise HTTPException(404, f"unknown room '{room_id}'")


@app.get("/api/house")
def get_house() -> dict:
    return {"width_m": 12, "depth_m": 9, "rooms": [r.to_dict() for r in ROOMS]}


@app.get("/api/state")
def get_state() -> dict:
    return sim.snapshot()


@app.get("/api/history")
def get_history() -> list[dict]:
    return sim.twin.history_since(0)


@app.post("/api/rooms/{room_id}/hvac")
def set_hvac(room_id: str, cmd: HvacCommand) -> dict:
    _room_or_404(room_id)
    sim.twin.command_hvac(room_id, cmd.hvac_mode, cmd.setpoint)
    return {"ok": True}


@app.get("/api/forecast")
def get_forecast(room: str | None = None, hvac_mode: HvacMode | None = None,
                 setpoint: float | None = None, hours: float = 3.0) -> dict:
    hours = min(max(hours, 0.5), 12.0)
    baseline = sim.twin.forecast(hours=hours)
    whatif = None
    if room is not None and (hvac_mode is not None or setpoint is not None):
        _room_or_404(room)
        whatif = sim.twin.forecast(hours=hours, overrides={room: {"hvac_mode": hvac_mode, "setpoint": setpoint}})
    return {"baseline": baseline, "whatif": whatif}


@app.post("/api/scenario")
def scenario(req: ScenarioRequest) -> dict:
    if req.room is not None:
        _room_or_404(req.room)
    if req.action == "clear":
        sim.house.clear_faults(req.room)
    else:
        if req.room is None or req.kind not in FAULT_KINDS:
            raise HTTPException(422, "inject needs a room and a fault kind")
        sim.house.set_fault(req.room, req.kind, True)
    return {"faults": sim.house.faults()}


@app.post("/api/sim/speed")
def set_speed(req: SpeedRequest) -> dict:
    if req.speed not in SPEEDS:
        raise HTTPException(422, f"speed must be one of {SPEEDS}")
    sim.speed = req.speed
    return {"speed": sim.speed}


# --- WebSocket -------------------------------------------------------------------

@app.websocket("/ws")
async def ws_stream(ws: WebSocket) -> None:
    await ws.accept()
    last_seq = sim.twin.seq
    await ws.send_json({
        "type": "init",
        "house": get_house(),
        "history": sim.twin.history_since(0),
        "snapshot": sim.snapshot(),
    })
    try:
        while True:
            await asyncio.sleep(BROADCAST_S)
            points = sim.twin.history_since(last_seq)
            if points:
                last_seq = points[-1]["seq"]
            await ws.send_json({"type": "update", "snapshot": sim.snapshot(), "points": points})
    except (WebSocketDisconnect, RuntimeError):
        pass


# --- Built frontend (production) ----------------------------------------------------

_dist = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if _dist.is_dir():
    app.mount("/", StaticFiles(directory=_dist, html=True), name="frontend")
