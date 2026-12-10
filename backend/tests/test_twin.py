"""Headless tests: the twin must stay quiet on a normal day, catch hidden faults
in every room, and tell an open window from a faulty radiator."""
from __future__ import annotations

import pytest

from app.bus import Bus
from app.house import ROOMS
from app.house_node import SIM_START
from app.physical import PhysicalHouse
from app.twin import DigitalTwin

HOUR = 3600.0
ROOMS_WITH_WINDOWS = [r.id for r in ROOMS if r.window_m2 > 0]
# The hall's radiator barely runs (it is warmed by the rooms around it), so a
# fault there has no measurable effect; it is excluded on purpose.
ROOMS_WITH_WORKING_RADIATORS = [r.id for r in ROOMS if r.id != "hall"]


def make_world(seed: int = 7):
    bus = Bus()
    twin = DigitalTwin(bus)
    house = PhysicalHouse(bus, SIM_START, seed=seed)
    house.publish_telemetry()
    return bus, twin, house


def heat_alerts(twin: DigitalTwin, room: str | None = None):
    return [a for a in twin.alerts
            if a.kind in ("heat_loss", "heat_gain") and (room is None or a.room == room)]


def run_until_alert(twin, house, room, max_minutes=240) -> int | None:
    for minute in range(1, max_minutes + 1):
        house.advance(60)
        if heat_alerts(twin, room):
            return minute
    return None


@pytest.mark.parametrize("seed", [1, 7, 42])
def test_no_false_alarms_over_two_days(seed):
    _, twin, house = make_world(seed)
    house.advance(48 * HOUR)
    assert heat_alerts(twin) == []


def test_twin_tracks_measured_temperature():
    _, twin, house = make_world()
    house.advance(6 * HOUR)
    for rid, rt in twin.rooms.items():
        assert abs(rt.t_hat - house.rooms[rid].temperature) < 0.3, rid


@pytest.mark.parametrize("room", ROOMS_WITH_WINDOWS)
def test_open_window_detected_and_diagnosed(room):
    _, twin, house = make_world()
    house.advance(8 * HOUR)  # 14:00
    house.set_fault(room, "window_open", True)
    minutes = run_until_alert(twin, house, room, max_minutes=30)
    assert minutes is not None, f"open window in {room} not detected within 30 min"
    house.advance(0.3 * HOUR)
    alert = heat_alerts(twin, room)[0]
    assert alert.diagnosis == "window"
    assert heat_alerts(twin) == [alert], "another room was blamed"

    house.clear_faults()
    house.advance(2 * HOUR)
    assert alert.resolved_at is not None


@pytest.mark.parametrize("room", ROOMS_WITH_WORKING_RADIATORS)
def test_air_in_radiator_detected_and_diagnosed(room):
    _, twin, house = make_world()
    house.advance(20 * HOUR)  # 02:00, radiators working hard
    house.set_fault(room, "radiator_air", True)
    minutes = run_until_alert(twin, house, room, max_minutes=60)
    assert minutes is not None, f"air in {room} radiator not detected within 60 min"
    house.advance(0.3 * HOUR)
    alert = heat_alerts(twin, room)[0]
    assert alert.diagnosis == "radiator"
    assert alert.title == "Radiator not delivering heat"


def test_command_round_trip_through_bus():
    _, twin, house = make_world()
    house.advance(0.2 * HOUR)
    twin.command_hvac("bedroom2", "heat", 23.0)
    assert house.rooms["bedroom2"].setpoint == 23.0
    assert twin.rooms["bedroom2"].telemetry["setpoint"] == 23.0


def test_whatif_higher_setpoint_burns_more_gas():
    _, twin, house = make_world()
    house.advance(3 * HOUR)
    base = twin.forecast(hours=3)
    warmer = twin.forecast(hours=3, overrides={"living": {"setpoint": 24.0}})
    assert warmer["gas_m3"] > base["gas_m3"]
    assert warmer["rooms"]["living"][-1] > base["rooms"]["living"][-1] + 1.5


def test_boiler_gas_matches_radiator_heat():
    _, twin, house = make_world()
    house.advance(6 * HOUR)
    snap = twin.snapshot()
    boiler = snap["boiler"]
    assert boiler["gas_m3"] > 0
    # The twin's expectation of gas use should be in the right ballpark of the meter.
    if boiler["gas_kw"] > 0.5:
        assert 0.6 < boiler["expected_gas_kw"] / boiler["gas_kw"] < 1.6
