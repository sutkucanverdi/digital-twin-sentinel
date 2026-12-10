"""Headless tests: the twin must stay quiet on a normal day and catch hidden faults."""
from __future__ import annotations

from app.bus import Bus
from app.main import SIM_START
from app.physical import PhysicalHouse
from app.twin import DigitalTwin

HOUR = 3600.0


def make_world(seed: int = 7):
    bus = Bus()
    twin = DigitalTwin(bus)
    house = PhysicalHouse(bus, SIM_START, seed=seed)
    house.publish_telemetry()
    return bus, twin, house


def heat_alerts(twin: DigitalTwin, room: str | None = None):
    return [a for a in twin.alerts
            if a.kind in ("heat_loss", "heat_gain") and (room is None or a.room == room)]


def test_no_false_alarms_over_two_days():
    for seed in (1, 7, 42):
        _, twin, house = make_world(seed)
        house.advance(48 * HOUR)
        assert heat_alerts(twin) == [], f"seed {seed}: {heat_alerts(twin)}"


def test_twin_tracks_measured_temperature():
    _, twin, house = make_world()
    house.advance(6 * HOUR)
    for rid, rt in twin.rooms.items():
        true_temp = house.rooms[rid].temperature
        assert abs(rt.t_hat - true_temp) < 0.3, rid


def test_detects_hidden_open_window():
    _, twin, house = make_world()
    house.advance(2 * HOUR)
    house.set_fault("bedroom", "window_open", True)
    house.advance(0.5 * HOUR)
    alerts = heat_alerts(twin, "bedroom")
    assert alerts and alerts[0].kind == "heat_loss"
    assert heat_alerts(twin) == alerts  # no other room blamed

    house.clear_faults()
    house.advance(1.5 * HOUR)
    assert alerts[0].resolved_at is not None


def test_detects_degraded_heat_pump():
    _, twin, house = make_world()
    house.advance(2 * HOUR)
    house.set_fault("living", "hvac_degraded", True)
    house.advance(1.5 * HOUR)
    alerts = heat_alerts(twin, "living")
    assert alerts and alerts[0].kind == "heat_loss"


def test_command_round_trip_through_bus():
    _, twin, house = make_world()
    house.advance(0.2 * HOUR)
    twin.command_hvac("office", "heat", 24.0)
    assert house.rooms["office"].setpoint == 24.0
    assert twin.rooms["office"].telemetry["setpoint"] == 24.0


def test_whatif_higher_setpoint_costs_more_energy():
    _, twin, house = make_world()
    house.advance(3 * HOUR)
    base = twin.forecast(hours=3)
    warmer = twin.forecast(hours=3, overrides={"living": {"setpoint": 24.0}})
    assert warmer["hvac_energy_kwh"] > base["hvac_energy_kwh"]
    assert warmer["rooms"]["living"][-1] > base["rooms"]["living"][-1] + 1.5
