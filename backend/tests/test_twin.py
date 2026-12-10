"""Headless tests: the twin must stay quiet on a normal day, catch hidden faults
in every room, tell an open window from a faulty radiator, drive the devices and
keep the network inside its policy."""
from __future__ import annotations

import pytest

from app.bus import Bus
from app.house import ROOMS
from app.house_node import SIM_START
from app.physical import PhysicalHouse
from app.twin import DigitalTwin

HOUR = 3600.0
HEATED_ROOMS_WITH_WINDOWS = [r.id for r in ROOMS if r.window_m2 > 0 and r.radiator_w > 0]
ROOMS_WITH_RADIATORS = [r.id for r in ROOMS if r.radiator_w > 0]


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
    assert twin.security["findings"] == 0  # the intrusion detector stays quiet too


def test_garage_door_left_open_is_noticed():
    _, twin, house = make_world()
    house.advance(8 * HOUR)  # 14:00, nobody in the garage
    house.set_fault("garage", "window_open", True)  # the garage has no radiator: only the absolute detector works
    assert run_until_alert(twin, house, "garage", max_minutes=30) is not None


def test_twin_tracks_measured_temperature():
    _, twin, house = make_world()
    house.advance(6 * HOUR)
    for rid, rt in twin.rooms.items():
        assert abs(rt.t_hat - house.rooms[rid].temperature) < 0.3, rid


@pytest.mark.parametrize("room", HEATED_ROOMS_WITH_WINDOWS)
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


@pytest.mark.parametrize("room", ROOMS_WITH_RADIATORS)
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


# --- devices -------------------------------------------------------------------------

def test_coffee_maker_brews_on_schedule_and_on_command():
    _, twin, house = make_world()
    house.advance(0.8 * HOUR)  # 06:48: the 06:45 schedule has started a brew
    coffee = twin.devices["coffee"]
    assert coffee["phase"] == "brewing" and coffee["power_w"] > 900
    house.advance(1.5 * HOUR)  # keep-warm over
    assert twin.devices["coffee"]["phase"] == "idle"
    twin.command_device("coffee", {"action": "brew"})
    assert twin.devices["coffee"]["phase"] == "brewing"
    assert any(e["event"] == "brew_started" and e["by"] == "app" for e in twin.device_events)


def test_lock_command_and_auto_lock():
    _, twin, house = make_world()
    house.advance(0.1 * HOUR)
    twin.command_device("lock", {"action": "unlock"})
    assert twin.devices["lock"]["locked"] is False
    house.advance(0.1 * HOUR)
    assert twin.devices["lock"]["locked"] is True
    assert [e["by"] for e in twin.device_events if e["device"] == "lock"][-1] == "auto-lock"


def test_ev_charger_charges_at_night_without_fooling_the_thermal_model():
    _, twin, house = make_world()
    house.advance(17 * HOUR)  # 23:00
    ev = twin.devices["ev_charger"]
    assert ev["charging"] and ev["power_w"] > 7000
    assert abs(twin.rooms["garage"].q_dist_smooth) < 300


# --- network -------------------------------------------------------------------------

def test_normal_day_stays_inside_the_network_policy():
    _, twin, house = make_world()
    house.advance(24 * HOUR)
    net = twin.network_view()
    assert net["allowed"] > 0
    assert net["denied"] == 0 and net["policy_mismatch"] == 0
    assert "cameras>wan" not in net["pairs_total_mb"]  # cameras never reach the internet
    assert "iot>main" not in net["pairs_total_mb"]


def test_firewall_policy_decisions():
    from app.network import decide
    assert decide("fridge", "wan:vendor-cloud", 443)[0]  # cloud appliance may reach its vendor
    assert not decide("coffee", "wan:vendor-cloud", 443)[0]  # the coffee maker needs no cloud
    assert not decide("cam_door", "wan:anything", 443)[0]  # cameras never reach the internet
    assert not decide("cam_door", "cam_drive", 554)[0]  # nor each other
    assert not decide("tv", "laptop", 22)[0]  # IoT can't reach the family network
    assert not decide("tv", "nas", 445)[0]  # nor the NAS
    assert not decide("ai_server", "wan:updates", 443)[0]  # the local AI stays offline
    assert decide("laptop", "ai_server", 22)[0]  # admin SSH from the admin laptop only...
    assert not decide("gaming_pc", "ai_server", 22)[0]  # ...not from the gaming PC
    assert decide("nas", "cam_door", 554)[0]  # the NAS records the cameras
