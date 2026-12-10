"""Twin service: the digital twin behind a REST + WebSocket API.

Transport is chosen with ``TWIN_TRANSPORT``:

* ``memory`` (default): the house node runs inside this process on an in-memory bus.
  One command, no broker needed.
* ``mqtt``: the twin connects to a broker (``MQTT_HOST``/``MQTT_PORT``) and the house
  runs as its own process (``python -m app.house_node``). They share nothing but topics.

Either way, the API never touches the house directly: speed changes, fault
injection and HVAC commands are all published as messages.
"""
from __future__ import annotations

import asyncio
import os
import time
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .bus import InMemoryBus, MqttBus, RateMeter, _BaseBus
from .house import ROOM_BY_ID, ROOMS
from .house_node import SIM_START, SPEEDS, HouseNode
from .twin import DigitalTwin

__all__ = ["app", "SIM_START"]

TICK_S = 0.05
BROADCAST_S = 0.5
HvacMode = Literal["off", "heat", "cool", "auto"]


class TwinService:
    def __init__(self, transport: str) -> None:
        self.bus: _BaseBus
        if transport == "mqtt":
            self.bus = MqttBus(os.getenv("MQTT_HOST", "localhost"), int(os.getenv("MQTT_PORT", "1883")),
                               client_id=f"twin-service-{os.getpid()}")
        else:
            self.bus = InMemoryBus()
        self.twin = DigitalTwin(self.bus)  # subscribe before anything is published
        self.sim_status: dict = {}
        self.house_online = transport == "memory"
        self.bus.subscribe("sim/status", self._on_sim_status)
        self.bus.subscribe("house/status", self._on_house_status)
        self.rate = RateMeter()
        self.msg_rate = 0.0
        # In memory mode the house lives here too, on the same bus.
        self.house_node = HouseNode(self.bus) if transport == "memory" else None
        if self.house_node:
            self.house_node.announce()
            self.house_node.house.publish_telemetry()

    def _on_sim_status(self, topic: str, msg: dict) -> None:
        self.sim_status = msg

    def _on_house_status(self, topic: str, msg: dict) -> None:
        self.house_online = bool(msg.get("online"))

    async def run(self) -> None:
        last = time.perf_counter()
        while True:
            await asyncio.sleep(TICK_S)
            now = time.perf_counter()
            if self.house_node:
                self.house_node.tick(now - last)
            else:
                self.bus.poll()
            self.msg_rate = self.rate.update(self.bus.received)
            last = now

    def snapshot(self) -> dict:
        snap = self.twin.snapshot()
        snap["speed"] = self.sim_status.get("speed", 0)
        snap["faults"] = self.sim_status.get("faults", {})  # ground truth, Scenario Lab only
        snap["link"] = {
            "transport": self.bus.transport,
            "broker_connected": self.bus.connected,
            "house_online": self.house_online,
            "msg_rate": round(self.msg_rate, 1),
        }
        return snap


svc = TwinService(os.getenv("TWIN_TRANSPORT", "memory").lower())


@asynccontextmanager
async def lifespan(app: FastAPI):
    task = asyncio.create_task(svc.run())
    yield
    task.cancel()
    with suppress(asyncio.CancelledError):
        await task
    svc.bus.close()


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


def _require_link() -> None:
    if not svc.bus.connected:
        raise HTTPException(503, "not connected to the MQTT broker")


@app.get("/api/house")
def get_house() -> dict:
    return {"width_m": 12, "depth_m": 9, "rooms": [r.to_dict() for r in ROOMS]}


@app.get("/api/state")
def get_state() -> dict:
    return svc.snapshot()


@app.get("/api/history")
def get_history() -> list[dict]:
    return svc.twin.history_since(0)


@app.post("/api/rooms/{room_id}/hvac")
def set_hvac(room_id: str, cmd: HvacCommand) -> dict:
    _room_or_404(room_id)
    _require_link()
    svc.twin.command_hvac(room_id, cmd.hvac_mode, cmd.setpoint)
    return {"ok": True}


@app.get("/api/forecast")
def get_forecast(room: str | None = None, hvac_mode: HvacMode | None = None,
                 setpoint: float | None = None, hours: float = 3.0) -> dict:
    hours = min(max(hours, 0.5), 12.0)
    baseline = svc.twin.forecast(hours=hours)
    whatif = None
    if room is not None and (hvac_mode is not None or setpoint is not None):
        _room_or_404(room)
        whatif = svc.twin.forecast(hours=hours, overrides={room: {"hvac_mode": hvac_mode, "setpoint": setpoint}})
    return {"baseline": baseline, "whatif": whatif}


@app.post("/api/scenario")
def scenario(req: ScenarioRequest) -> dict:
    if req.room is not None:
        _room_or_404(req.room)
    if req.action == "inject" and (req.room is None or req.kind is None):
        raise HTTPException(422, "inject needs a room and a fault kind")
    _require_link()
    svc.bus.publish("sim/control/scenario", req.model_dump(), qos=1)
    return {"ok": True}


@app.post("/api/sim/speed")
def set_speed(req: SpeedRequest) -> dict:
    if req.speed not in SPEEDS:
        raise HTTPException(422, f"speed must be one of {SPEEDS}")
    _require_link()
    svc.bus.publish("sim/control/speed", {"speed": req.speed}, qos=1)
    return {"ok": True}


# --- WebSocket -------------------------------------------------------------------

@app.websocket("/ws")
async def ws_stream(ws: WebSocket) -> None:
    await ws.accept()

    async def send_init() -> tuple[int, int]:
        await ws.send_json({"type": "init", "house": get_house(),
                            "history": svc.twin.history_since(0), "snapshot": svc.snapshot()})
        return svc.twin.seq, svc.twin.epoch

    last_seq, epoch = await send_init()
    try:
        while True:
            await asyncio.sleep(BROADCAST_S)
            if svc.twin.epoch != epoch:  # the house restarted and the twin started over
                last_seq, epoch = await send_init()
                continue
            points = svc.twin.history_since(last_seq)
            if points:
                last_seq = points[-1]["seq"]
            await ws.send_json({"type": "update", "snapshot": svc.snapshot(), "points": points})
    except (WebSocketDisconnect, RuntimeError):
        pass


# --- Built frontend (production) ----------------------------------------------------

_dist = Path(os.getenv("FRONTEND_DIST", Path(__file__).resolve().parents[2] / "frontend" / "dist"))
if _dist.is_dir():
    app.mount("/", StaticFiles(directory=_dist, html=True), name="frontend")
