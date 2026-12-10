"""Transport tests: topic matching, control topics, and a real-broker round trip.

The MQTT test needs a broker on MQTT_TEST_HOST:MQTT_TEST_PORT (default
localhost:1883, e.g. ``docker compose up broker``) and is skipped otherwise.
"""
from __future__ import annotations

import os
import socket
import time
import uuid

import pytest

from app.bus import InMemoryBus, MqttBus, topic_matches
from app.house_node import HouseNode
from app.twin import DigitalTwin


def test_topic_matching():
    assert topic_matches("house/+/telemetry", "house/bedroom/telemetry")
    assert not topic_matches("house/+/telemetry", "house/bedroom/cmd")
    assert not topic_matches("house/+", "house/bedroom/telemetry")
    assert topic_matches("house/#", "house/bedroom/telemetry")
    assert topic_matches("sim/status", "sim/status")


def test_control_topics_drive_the_house():
    bus = InMemoryBus()
    status: list[dict] = []
    bus.subscribe("sim/status", lambda t, m: status.append(m))
    node = HouseNode(bus, speed=60)

    bus.publish("sim/control/speed", {"speed": 300})
    assert node.speed == 300 and status[-1]["speed"] == 300

    bus.publish("sim/control/speed", {"speed": 7})  # invalid: ignored
    assert node.speed == 300

    bus.publish("sim/control/scenario", {"action": "inject", "room": "master", "kind": "window_open"})
    assert status[-1]["faults"] == {"master": ["window_open"]}
    bus.publish("sim/control/scenario", {"action": "inject", "room": "garage", "kind": "window_open"})
    bus.publish("sim/control/scenario", {"action": "clear", "room": None})
    assert status[-1]["faults"] == {}


def test_twin_restarts_cleanly_when_house_clock_goes_back():
    bus = InMemoryBus()
    twin = DigitalTwin(bus)
    HouseNode(bus).house.advance(3 * 3600)
    epoch = twin.epoch
    HouseNode(bus).house.advance(600)  # a new house process: clock starts over
    assert twin.epoch == epoch + 1
    first = twin.rooms["living"].history[0]["ts"]
    assert all(p["ts"] >= first for p in twin.rooms["living"].history)


def _broker() -> tuple[str, int] | None:
    host = os.getenv("MQTT_TEST_HOST", "localhost")
    port = int(os.getenv("MQTT_TEST_PORT", "1883"))
    try:
        with socket.create_connection((host, port), timeout=0.5):
            return host, port
    except OSError:
        return None


@pytest.mark.skipif(_broker() is None, reason="no MQTT broker reachable")
def test_round_trip_through_real_broker():
    host, port = _broker()
    run = uuid.uuid4().hex[:6]
    house_bus = MqttBus(host, port, client_id=f"test-house-{run}")
    twin_bus = MqttBus(host, port, client_id=f"test-twin-{run}")
    try:
        twin = DigitalTwin(twin_bus)
        node = HouseNode(house_bus, speed=600)
        assert house_bus.wait_connected(5) and twin_bus.wait_connected(5)
        time.sleep(0.3)  # let subscriptions settle on the broker

        def pump(seconds: float, until=lambda: False) -> None:
            end = time.monotonic() + seconds
            while time.monotonic() < end and not until():
                node.tick(0.1)
                twin_bus.poll()
                time.sleep(0.02)

        # telemetry: house -> broker -> twin
        pump(10, until=lambda: all(len(rt.history) >= 3 for rt in twin.rooms.values()))
        assert all(len(rt.history) >= 3 for rt in twin.rooms.values())

        # command: twin -> broker -> house -> ack -> twin
        twin.command_hvac("bedroom2", "heat", 23.5)
        pump(5, until=lambda: node.house.rooms["bedroom2"].setpoint == 23.5
             and twin.rooms["bedroom2"].telemetry.get("setpoint") == 23.5)
        assert node.house.rooms["bedroom2"].setpoint == 23.5
        assert twin.rooms["bedroom2"].telemetry["setpoint"] == 23.5
    finally:
        house_bus.close()
        twin_bus.close()
