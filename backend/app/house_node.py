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

With ``MQTT_SECRETS`` and ``MQTT_CA`` set (the Docker setup), the house opens one
TLS connection per account (each Wi-Fi device, the Zigbee coordinator, the router,
the boiler gateway, the weather station), so the broker's ACL applies to every
device separately.
"""
from __future__ import annotations

import argparse
import logging
import os
import threading
import time
from datetime import datetime, timezone

from .bus import IdentityBus, MqttBus, _BaseBus
from .house import ROOM_BY_ID
from .physical import ATTACK_KINDS, FAULT_KINDS, PhysicalHouse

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
        room, kind = msg.get("room"), msg.get("kind")
        if room is not None and room not in ROOM_BY_ID:
            return
        if msg.get("action") == "clear":
            self.house.clear_faults(room)
        elif msg.get("action") == "inject" and room and kind in FAULT_KINDS:
            self.house.set_fault(room, kind, True)
        elif msg.get("action") in ("inject", "stop") and kind in ATTACK_KINDS:
            self.house.set_attack(kind, msg["action"] == "inject")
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
    will = ("house/status", {"online": False})
    bus: _BaseBus
    if os.getenv("MQTT_SECRETS"):
        from .security import ACCOUNTS, account_for_topic, fan_out, load_secrets
        passwords, ca = load_secrets()["mqtt"], os.getenv("MQTT_CA")

        def connect(account: str) -> MqttBus:
            sim = account == "sim"
            return MqttBus(args.host, args.port, client_id=f"house-{account}", username=account,
                           password=passwords[account], ca_file=ca,
                           will=will if sim else None, on_connect=need_announce.set if sim else None)

        bus = IdentityBus(connect, account_for_topic, fan_out)
        for account in ACCOUNTS:
            if account != "twin":
                bus._client(account)  # connect every device up front
        log.info("house node: %d device connections, TLS=%s", len(bus.clients), bool(ca))
    else:
        bus = MqttBus(args.host, args.port, client_id="house-node", will=will, on_connect=need_announce.set)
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
