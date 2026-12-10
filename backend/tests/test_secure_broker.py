"""End-to-end checks against the real, secured broker (``docker compose up``).

Skipped unless the generated secrets exist and the broker answers on 8883:
    MQTT_TEST_SECRETS=../secrets pytest tests/test_secure_broker.py
"""
from __future__ import annotations

import json
import os
import socket
import ssl
import time
import uuid
from pathlib import Path

import pytest

SECRETS = Path(os.getenv("MQTT_TEST_SECRETS", Path(__file__).resolve().parents[2] / "secrets"))
HOST, PORT = os.getenv("MQTT_TEST_HOST", "localhost"), 8883


def _ready() -> bool:
    if not (SECRETS / "mqtt_accounts.json").exists():
        return False
    try:
        with socket.create_connection((HOST, PORT), timeout=0.5):
            return True
    except OSError:
        return False


pytestmark = pytest.mark.skipif(not _ready(), reason="secured broker not running")


def _passwords() -> dict:
    return json.loads((SECRETS / "mqtt_accounts.json").read_text())["mqtt"]


def _client(user: str | None, password: str | None, tls: bool = True):
    import paho.mqtt.client as mqtt
    c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"test-{user}-{uuid.uuid4().hex[:6]}")
    if user:
        c.username_pw_set(user, password)
    if tls:
        c.tls_set(ca_certs=str(SECRETS / "certs" / "ca.crt"), tls_version=ssl.PROTOCOL_TLS_CLIENT)
    result: dict = {}
    c.on_connect = lambda cl, ud, fl, rc, pr: result.setdefault("rc", rc)
    c.on_message = lambda cl, ud, msg: result.setdefault("msgs", []).append((msg.topic, msg.payload))
    return c, result


def _connect(user, password, tls=True, wait=5.0):
    c, result = _client(user, password, tls)
    try:
        c.connect(HOST, PORT, keepalive=10)
    except (OSError, ssl.SSLError) as e:
        return None, {"error": e}
    c.loop_start()
    end = time.monotonic() + wait
    while "rc" not in result and time.monotonic() < end:
        time.sleep(0.05)
    return c, result


def _close(c):
    if c is not None:
        c.disconnect()
        c.loop_stop()


def test_plain_mqtt_is_refused():
    c, result = _connect("twin", _passwords()["twin"], tls=False, wait=2)
    try:
        assert "rc" not in result or result["rc"].is_failure
    finally:
        _close(c)


def test_wrong_password_and_anonymous_are_refused():
    for user, pw in (("twin", "not-the-password"), (None, None)):
        c, result = _connect(user, pw)
        try:
            assert result.get("rc") is not None and result["rc"].is_failure, user
        finally:
            _close(c)


def test_broker_enforces_the_topic_acl():
    pw = _passwords()
    lock, lr = _connect("lock", pw["lock"])
    vacuum, vr = _connect("vacuum", pw["vacuum"])
    twin, tr = _connect("twin", pw["twin"])
    try:
        assert not lr["rc"].is_failure and not vr["rc"].is_failure and not tr["rc"].is_failure
        lock.subscribe("devices/lock/set", qos=1)
        vacuum.subscribe("devices/lock/set", qos=1)  # not allowed to read it either
        time.sleep(0.5)
        marker = uuid.uuid4().hex
        vacuum.publish("devices/lock/set", json.dumps({"action": "noop", "test": marker}), qos=1)
        time.sleep(1.0)
        assert not any(marker.encode() in p for _, p in lr.get("msgs", [])), "ACL let the vacuum command the lock"

        twin.publish("devices/lock/set", json.dumps({"action": "noop", "test": marker}), qos=1)
        end = time.monotonic() + 3
        while time.monotonic() < end and not any(marker.encode() in p for _, p in lr.get("msgs", [])):
            time.sleep(0.05)
        assert any(marker.encode() in p for _, p in lr.get("msgs", [])), "the twin's command did not arrive"
        assert not any(marker.encode() in p for _, p in vr.get("msgs", [])), "the vacuum could read lock commands"
    finally:
        for c in (lock, vacuum, twin):
            _close(c)
