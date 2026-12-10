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
from .devices import DEVICE_BY_ID, DEVICES
from .house import EXTRAS, HOUSE, ROOM_BY_ID, ROOMS
from .network import describe as describe_network
from .physical import ATTACK_KINDS, ATTACKS
from .security import ACCOUNTS, ACL, SIGNED_KINDS, allowed, load_secrets
from .house_node import SIM_START, SPEEDS, HouseNode
from .twin import DigitalTwin

__all__ = ["app", "SIM_START"]

TICK_S = 0.05
BROADCAST_S = 0.5
HvacMode = Literal["off", "heat"]


class TwinService:
    def __init__(self, transport: str) -> None:
        self.bus: _BaseBus
        if transport == "mqtt":
            creds = {}
            if os.getenv("MQTT_SECRETS"):  # TLS + the twin's own account
                creds = {"username": "twin", "password": load_secrets()["mqtt"]["twin"], "ca_file": os.getenv("MQTT_CA")}
            self.bus = MqttBus(os.getenv("MQTT_HOST", "localhost"), int(os.getenv("MQTT_PORT", "1883")),
                               client_id=f"twin-service-{os.getpid()}", **creds)
        else:
            self.bus = InMemoryBus(acl=allowed)  # same ACL as the broker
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
            "secure": self.bus.secure,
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
    setpoint: float | None = Field(default=None, ge=10, le=28)


class ScenarioRequest(BaseModel):
    action: Literal["inject", "clear", "stop"]
    room: str | None = None
    kind: str | None = None


class SpeedRequest(BaseModel):
    speed: int


# What the dashboard may ask each kind of device to do.
DEVICE_ACTIONS = {
    "coffee_maker": {"brew", "refill", "set_schedule"},
    "lock": {"lock", "unlock"},
    "garage_door": {"open", "close"},
    "light": {"on", "off"},
    "ev_charger": {"start", "stop"},
    "camera": {"privacy_on", "privacy_off"},
}


class DeviceCommand(BaseModel):
    action: str
    enabled: bool | None = None


def _room_or_404(room_id: str) -> None:
    if room_id not in ROOM_BY_ID:
        raise HTTPException(404, f"unknown room '{room_id}'")


def _require_link() -> None:
    if not svc.bus.connected:
        raise HTTPException(503, "not connected to the MQTT broker")


@app.get("/api/house")
def get_house() -> dict:
    return {**HOUSE, "rooms": [r.to_dict() for r in ROOMS], "extras": EXTRAS,
            "devices": [d.to_dict() for d in DEVICES], "device_actions": {k: sorted(v) for k, v in DEVICE_ACTIONS.items()},
            "network": describe_network(), "attacks": ATTACKS, "security": SECURITY_INFO}


SECURITY_INFO = {
    "accounts": len(ACCOUNTS),
    "acl": {a: [{"access": acc, "topic": t} for acc, t in rules] for a, rules in ACL.items()},
    "signed_devices": [d.id for d in DEVICES if d.kind in SIGNED_KINDS],
}


@app.get("/api/security")
def get_security() -> dict:
    return {**SECURITY_INFO, "secure_transport": svc.bus.secure, "live": svc.twin.security_view()}


@app.get("/api/devices")
def get_devices() -> dict:
    return {"catalogue": [d.to_dict() for d in DEVICES], "state": svc.twin.devices}


@app.post("/api/devices/{device_id}")
def command_device(device_id: str, cmd: DeviceCommand) -> dict:
    spec = DEVICE_BY_ID.get(device_id)
    if spec is None:
        raise HTTPException(404, f"unknown device '{device_id}'")
    if cmd.action not in DEVICE_ACTIONS.get(spec.kind, set()):
        raise HTTPException(422, f"{spec.kind} does not accept '{cmd.action}'")
    _require_link()
    svc.twin.command_device(device_id, cmd.model_dump(exclude_none=True))
    return {"ok": True}


@app.get("/api/network")
def get_network() -> dict:
    return {**describe_network(), "live": svc.twin.network_view()}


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
    attack = req.kind in ATTACK_KINDS
    if req.kind is not None and not attack and req.kind not in ("window_open", "radiator_air"):
        raise HTTPException(422, f"unknown scenario '{req.kind}'")
    if req.action == "inject" and not attack and (req.room is None or req.kind is None):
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
