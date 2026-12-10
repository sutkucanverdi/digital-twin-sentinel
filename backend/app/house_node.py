"""The house as a standalone IoT node.

Runs the physical simulation and its clock, and talks to the outside world only
over the bus:

    publishes   house/<room>/telemetry   sensor readings, every simulated minute
                house/<room>/state       thermostat acknowledgements
                house/outdoor/telemetry  weather station
                house/status             {"online": ...}, retained, with a last will
                sim/status               {"speed", "faults", "ts"}, retained
    subscribes  house/<room>/cmd         HVAC commands
                sim/control/speed        simulation speed
                sim/control/scenario     inject / clear hidden faults

Run against a broker:  python -m app.house_node --host localhost --port 1883
"""
from __future__ import annotations

import argparse
import logging
import os
import threading
import time
from datetime import datetime, timezone

from .bus import MqttBus, _BaseBus
from .house import ROOM_BY_ID
from .physical import FAULT_KINDS, PhysicalHouse

SIM_START = datetime(2026, 1, 15, 6, 0, tzinfo=timezone.utc).timestamp()
SPEEDS = (0, 1, 10, 60, 300, 900)
STATUS_PERIOD_S = 1.0
MAX_CATCH_UP_S = 1.0  # a suspended laptop shouldn't simulate hours in one go

log = logging.getLogger("house")


class HouseNode:
    def __init__(self, bus: _BaseBus, t0: float = SIM_START, speed: int = 60, seed: int = 7):
        self.bus = bus
        self.speed = speed
        self.house = PhysicalHouse(bus, t0, seed=seed)
        self._last_status = 0.0
        bus.subscribe("sim/control/speed", self._on_speed)
        bus.subscribe("sim/control/scenario", self._on_scenario)

    def announce(self) -> None:
        """Called on (re)connect: tell everyone we're here and what state we're in."""
        self.bus.publish("house/status", {"online": True}, retain=True, qos=1)
        self.publish_status()

    def tick(self, real_dt: float) -> None:
        self.bus.poll()
        if self.speed:
            self.house.advance(min(real_dt, MAX_CATCH_UP_S) * self.speed)
        now = time.monotonic()
        if now - self._last_status >= STATUS_PERIOD_S:
            self.publish_status()

    def publish_status(self) -> None:
        self._last_status = time.monotonic()
        self.bus.publish("sim/status", {
            "ts": self.house.t,
            "speed": self.speed,
            "faults": self.house.faults(),  # ground truth, for the Scenario Lab only
        }, retain=True)

    def _on_speed(self, topic: str, msg: dict) -> None:
        if msg.get("speed") in SPEEDS:
            self.speed = msg["speed"]
            self.publish_status()

    def _on_scenario(self, topic: str, msg: dict) -> None:
        room = msg.get("room")
        if room is not None and room not in ROOM_BY_ID:
            return
        if msg.get("action") == "clear":
            self.house.clear_faults(room)
        elif msg.get("action") == "inject" and room and msg.get("kind") in FAULT_KINDS:
            self.house.set_fault(room, msg["kind"], True)
        self.publish_status()


def main() -> None:
    parser = argparse.ArgumentParser(description="Simulated smart house, publishing over MQTT")
    parser.add_argument("--host", default=os.getenv("MQTT_HOST", "localhost"))
    parser.add_argument("--port", type=int, default=int(os.getenv("MQTT_PORT", "1883")))
    parser.add_argument("--speed", type=int, default=60, choices=SPEEDS)
    parser.add_argument("--seed", type=int, default=7)
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")

    # paho calls on_connect from its network thread; only raise a flag there and
    # let the main loop do the announcing, so all house code stays on one thread.
    need_announce = threading.Event()
    bus = MqttBus(args.host, args.port, client_id="house-node",
                  will=("house/status", {"online": False}),
                  on_connect=need_announce.set)
    node = HouseNode(bus, speed=args.speed, seed=args.seed)
    log.info("house node starting, broker %s:%s", args.host, args.port)

    last = time.perf_counter()
    try:
        while True:
            time.sleep(0.1)
            now = time.perf_counter()
            if need_announce.is_set():
                need_announce.clear()
                node.announce()
            if bus.connected:
                node.tick(now - last)
            last = now
    except KeyboardInterrupt:
        pass
    finally:
        bus.publish("house/status", {"online": False}, retain=True, qos=1)
        time.sleep(0.2)
        bus.close()


if __name__ == "__main__":
    main()
