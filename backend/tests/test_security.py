"""Phase 2: who may say what on the bus, signed commands, attacks and their detection."""
from __future__ import annotations

import json
import subprocess
import sys

import pytest

from app.bus import InMemoryBus, topic_matches
from app.devices import DEVICES
from app.house_node import SIM_START
from app.physical import ATTACKS, PhysicalHouse
from app.security import (
    ACCOUNTS,
    ACL,
    CommandVerifier,
    account_for_topic,
    allowed,
    device_account,
    fan_out,
    render_mosquitto_acl,
    sign_command,
)
from app.twin import DigitalTwin

HOUR = 3600.0
KEY = "11" * 32


def secure_world(seed: int = 7):
    bus = InMemoryBus(acl=allowed)
    twin = DigitalTwin(bus)
    house = PhysicalHouse(bus, SIM_START, seed=seed)
    house.publish_telemetry()
    return bus, twin, house


# --- ACL --------------------------------------------------------------------------------

def test_every_ip_device_has_its_own_account():
    wifi = {d.id for d in DEVICES if device_account(d.id) == d.id}
    assert {"vacuum", "lock", "garage_door", "tv", "cam_door", "nas"} <= wifi
    assert device_account("lights_kitchen") == "zigbee" and device_account("phone_p1") == "router"
    assert len(ACCOUNTS) == len(set(ACCOUNTS)) == len(ACL)


def test_acl_is_least_privilege():
    assert allowed("vacuum", "devices/vacuum/state", "write")
    assert allowed("vacuum", "devices/vacuum/set", "read")
    assert not allowed("vacuum", "devices/lock/set", "write")  # cannot command the lock
    assert not allowed("vacuum", "devices/lock/set", "read")  # cannot even see its commands
    assert not allowed("vacuum", "devices/lock/state", "write")  # cannot fake the lock's state
    assert not allowed("vacuum", "sim/control/scenario", "write")
    assert not allowed("cam_door", "house/living/telemetry", "write")
    assert not allowed("zigbee", "devices/lock/set", "write")
    assert allowed("twin", "devices/lock/set", "write")
    assert not allowed("twin", "devices/lock/state", "write")  # the twin cannot fake readings
    for account in ACCOUNTS:
        if account != "twin":
            assert not allowed(account, "devices/garage_door/set", "write"), account
    acl = render_mosquitto_acl()
    assert "user vacuum\ntopic write devices/vacuum/state" in acl


def test_house_and_twin_need_nothing_outside_their_acl():
    published: list[str] = []
    bus = InMemoryBus(acl=allowed)
    orig = bus.publish

    def spy(topic, payload, retain=False, qos=0):
        published.append(topic)
        orig(topic, payload, retain, qos)

    bus.publish = spy
    twin = DigitalTwin(bus)
    house = PhysicalHouse(bus, SIM_START)
    house.advance(6 * HOUR)
    twin.command_device("lock", {"action": "unlock"})
    twin.command_device("coffee", {"action": "brew"})
    twin.command_hvac("master", "heat", 21.0)
    for topic in set(published):
        owner = "twin" if topic.endswith(("/set", "/cmd")) else account_for_topic(topic)
        assert allowed(owner, topic, "write"), (owner, topic)
    for pattern in ("devices/+/set", "house/+/cmd", "sim/control/speed", "sim/control/scenario"):
        for account, concrete in fan_out(pattern):
            assert allowed(account, concrete, "read"), (account, concrete)
    for pattern in ("house/+/telemetry", "devices/+/state", "devices/+/event", "house/network/flows"):
        assert allowed("twin", pattern, "read")


# --- signed commands ---------------------------------------------------------------------

def test_signed_commands():
    v = CommandVerifier("lock", KEY)
    good = sign_command("lock", {"action": "unlock"}, KEY)
    assert v.check(good) is None
    assert v.check(good) == "replayed or stale command"  # the same message again
    assert v.check({"action": "unlock"}) == "unsigned command"
    tampered = sign_command("lock", {"action": "lock"}, KEY) | {"action": "unlock"}
    assert v.check(tampered) == "bad signature"
    other_key = sign_command("lock", {"action": "unlock"}, "22" * 32)
    assert v.check(other_key) == "bad signature"
    for_garage = sign_command("garage_door", {"action": "open"}, KEY)  # same key, other device
    assert CommandVerifier("lock", KEY).check(for_garage) == "bad signature"
    assert v.check(sign_command("lock", {"action": "lock"}, KEY)) is None


def test_lock_ignores_unsigned_commands_on_the_bus():
    bus, twin, house = secure_world()
    house.advance(600)
    bus.publish("devices/lock/set", {"action": "unlock"})  # e.g. someone with broker access
    assert twin.devices["lock"]["locked"] is True
    assert twin.device_events[-1]["event"] == "command_rejected"
    assert any(a.kind == "forged_command" for a in twin.alerts)
    twin.command_device("lock", {"action": "unlock"})  # the twin signs
    assert twin.devices["lock"]["locked"] is False


# --- attacks and intrusion detection -----------------------------------------------------

EXPECTED = {
    "port_scan": ("tv", "ids_scan"),
    "camera_phone_home": ("cam_door", "ids_camera_wan"),
    "exfiltration": ("vacuum", "ids_volume"),
    "rogue_device": ("router", "ids_unknown"),
    "lateral_movement": ("vacuum", "ids_blocked"),
    "command_replay": ("lock", "forged_command"),
}


@pytest.mark.parametrize("attack", list(ATTACKS))
def test_attack_is_detected_and_clears(attack):
    bus, twin, house = secure_world()
    house.advance(HOUR)
    twin.command_device("lock", {"action": "unlock"})  # gives the replay attacker something to capture
    house.advance(600)
    assert twin.security["findings"] == 0

    house.set_attack(attack, True)
    for minute in range(1, 6):
        house.advance(60)
        if EXPECTED[attack] in twin._device_alerts:
            break
    else:
        pytest.fail(f"{attack} not detected in 5 minutes")
    assert twin.devices["lock"]["locked"] is True  # no attack opens the door
    if attack == "lateral_movement":
        assert ("vacuum", "devices/lock/set") in bus.refused  # dropped by the ACL
    alert = twin._device_alerts[EXPECTED[attack]]
    assert alert.severity in ("warning", "critical") and alert.detail

    house.set_attack(attack, False)
    house.advance(20 * 60)
    assert not [k for k in twin._device_alerts if k[1].startswith("ids_") or k[1] == "forged_command"]
    assert alert.resolved_at is not None


# --- secrets ---------------------------------------------------------------------------

def test_security_setup_creates_ca_certificate_and_accounts(tmp_path):
    pytest.importorskip("cryptography")
    from cryptography import x509

    out = tmp_path / "secrets"
    run = [sys.executable, "-m", "app.security_setup", "--out", str(out)]
    subprocess.run(run, check=True, capture_output=True)
    data = json.loads((out / "mqtt_accounts.json").read_text())
    assert set(data["mqtt"]) == set(ACCOUNTS)
    assert set(data["command_keys"]) == {"lock", "garage_door"}

    ca = x509.load_pem_x509_certificate((out / "certs" / "ca.crt").read_bytes())
    cert = x509.load_pem_x509_certificate((out / "certs" / "server.crt").read_bytes())
    cert.verify_directly_issued_by(ca)
    names = cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value.get_values_for_type(x509.DNSName)
    assert "broker" in names and "localhost" in names

    passwd = (out / "broker" / "passwd").read_text().splitlines()
    assert len(passwd) == len(ACCOUNTS) + 1  # + the health-check account
    assert "user twin" in (out / "broker" / "acl").read_text()

    subprocess.run(run, check=True, capture_output=True)  # a rerun keeps the keys
    assert json.loads((out / "mqtt_accounts.json").read_text()) == data


def test_topic_matching_on_acl_patterns():
    assert topic_matches("devices/+/set", "devices/lock/set")
    assert not topic_matches("devices/vacuum/set", "devices/lock/set")
