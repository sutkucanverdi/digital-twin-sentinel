"""Message transport between the house and the twin, with MQTT topic semantics.

Two interchangeable implementations:

* ``InMemoryBus``: same-process pub/sub. Handy for tests and single-process demos.
* ``MqttBus``: a real MQTT client (paho-mqtt) talking to a broker such as Mosquitto,
  optionally over TLS with a username and password.
* ``IdentityBus``: many MQTT connections behind one interface, one per account, so a
  process that simulates a whole house still talks to the broker as each device.

Both have the same interface. Incoming MQTT messages are queued by paho's network
thread and only dispatched when the owner calls ``poll()``, so all handler code
runs on the owner's own loop and needs no locking.
"""
from __future__ import annotations

import json
import logging
import queue
import threading
import time
from typing import Callable

Handler = Callable[[str, dict], None]
log = logging.getLogger(__name__)


def topic_matches(pattern: str, topic: str) -> bool:
    p_parts, t_parts = pattern.split("/"), topic.split("/")
    for i, part in enumerate(p_parts):
        if part == "#":
            return True
        if i >= len(t_parts) or (part != "+" and part != t_parts[i]):
            return False
    return len(p_parts) == len(t_parts)


class _BaseBus:
    transport = "base"
    secure = False

    def __init__(self) -> None:
        self._subs: list[tuple[str, Handler]] = []
        self.received = 0
        self.sent = 0

    @property
    def connected(self) -> bool:
        return True

    def subscribe(self, pattern: str, handler: Handler) -> None:
        self._subs.append((pattern, handler))

    def _dispatch(self, topic: str, payload: dict) -> None:
        self.received += 1
        for pattern, handler in list(self._subs):
            if topic_matches(pattern, topic):
                try:
                    handler(topic, payload)
                except Exception:  # one bad message must not kill the loop
                    log.exception("handler for %s failed on %s", pattern, topic)

    def poll(self) -> int:
        return 0

    def close(self) -> None:
        pass

    def publish(self, topic: str, payload: dict, retain: bool = False, qos: int = 0) -> None:
        raise NotImplementedError

    def publish_as(self, account: str, topic: str, payload: dict) -> bool:
        """Publish with a particular account's credentials (used to simulate attackers)."""
        self.publish(topic, payload)
        return True


class InMemoryBus(_BaseBus):
    """Same-process bus. With ``acl`` it refuses what the broker's ACL would refuse."""
    transport = "memory"

    def __init__(self, acl: Callable[[str, str, str], bool] | None = None) -> None:
        super().__init__()
        self.acl = acl
        self.refused: list[tuple[str, str]] = []

    def publish_as(self, account: str, topic: str, payload: dict) -> bool:
        if self.acl and not self.acl(account, topic, "write"):
            self.refused.append((account, topic))  # a broker drops it and logs "denied PUBLISH"
            return False
        self.publish(topic, payload)
        return True

    def publish(self, topic: str, payload: dict, retain: bool = False, qos: int = 0) -> None:
        # Serialise like a real broker would, so no object references leak across.
        self.sent += 1
        self._dispatch(topic, json.loads(json.dumps(payload)))


Bus = InMemoryBus  # default


class MqttBus(_BaseBus):
    transport = "mqtt"

    def __init__(self, host: str, port: int = 1883, client_id: str = "",
                 will: tuple[str, dict] | None = None, on_connect: Callable[[], None] | None = None,
                 username: str | None = None, password: str | None = None, ca_file: str | None = None) -> None:
        super().__init__()
        import paho.mqtt.client as mqtt

        self.host, self.port = host, port
        self._queue: queue.Queue[tuple[str, dict]] = queue.Queue()
        self._connected = threading.Event()
        self._on_connect_cb = on_connect
        self._client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=client_id)
        self._client.reconnect_delay_set(min_delay=1, max_delay=10)
        self.secure = ca_file is not None
        if username:
            self._client.username_pw_set(username, password)
        if ca_file:
            import ssl
            self._client.tls_set(ca_certs=ca_file, tls_version=ssl.PROTOCOL_TLS_CLIENT)  # verifies the broker's name
        if will:
            self._client.will_set(will[0], json.dumps(will[1]), qos=1, retain=True)
        self._client.on_connect = self._handle_connect
        self._client.on_disconnect = self._handle_disconnect
        self._client.on_message = self._handle_message
        self._client.connect_async(host, port, keepalive=15)
        self._client.loop_start()

    @property
    def connected(self) -> bool:
        return self._connected.is_set()

    def wait_connected(self, timeout: float = 10.0) -> bool:
        return self._connected.wait(timeout)

    def subscribe(self, pattern: str, handler: Handler) -> None:
        super().subscribe(pattern, handler)
        if self.connected:
            self._client.subscribe(pattern, qos=0)

    def publish(self, topic: str, payload: dict, retain: bool = False, qos: int = 0) -> None:
        self.sent += 1
        self._client.publish(topic, json.dumps(payload), qos=qos, retain=retain)

    def poll(self, max_messages: int = 5000) -> int:
        n = 0
        while n < max_messages:
            try:
                topic, payload = self._queue.get_nowait()
            except queue.Empty:
                break
            self._dispatch(topic, payload)
            n += 1
        return n

    def close(self) -> None:
        self._client.disconnect()
        self._client.loop_stop()

    # --- paho callbacks (network thread) ---------------------------------------------

    def _handle_connect(self, client, userdata, flags, reason_code, properties) -> None:
        if reason_code.is_failure:
            log.warning("MQTT connect to %s:%s refused: %s", self.host, self.port, reason_code)
            return
        log.info("MQTT connected to %s:%s", self.host, self.port)
        for pattern in {p for p, _ in self._subs}:  # (re)subscribe after every reconnect
            client.subscribe(pattern, qos=0)
        self._connected.set()
        if self._on_connect_cb:
            self._on_connect_cb()

    def _handle_disconnect(self, client, userdata, flags, reason_code, properties) -> None:
        self._connected.clear()
        log.warning("MQTT disconnected (%s), retrying", reason_code)

    def _handle_message(self, client, userdata, msg) -> None:
        try:
            payload = json.loads(msg.payload)
        except (ValueError, UnicodeDecodeError):
            log.warning("dropping non-JSON message on %s", msg.topic)
            return
        if isinstance(payload, dict):
            self._queue.put((msg.topic, payload))


class IdentityBus(_BaseBus):
    """One MQTT connection per account; ``route(topic)`` says which account publishes a topic.

    ``subscriptions`` maps a subscription pattern to the (account, concrete pattern)
    pairs that should carry it, e.g. "devices/+/set" becomes one subscription per
    device on that device's own connection: a device only ever hears its own commands.
    """
    transport = "mqtt"

    def __init__(self, factory: Callable[[str], MqttBus], route: Callable[[str], str],
                 fan_out: Callable[[str], list[tuple[str, str]]]) -> None:
        super().__init__()
        self._factory, self._route, self._fan_out = factory, route, fan_out
        self.clients: dict[str, MqttBus] = {}
        self.secure = False

    def _client(self, account: str) -> MqttBus:
        if account not in self.clients:
            self.clients[account] = self._factory(account)
            self.secure = self.clients[account].secure
        return self.clients[account]

    @property
    def connected(self) -> bool:
        return bool(self.clients) and all(c.connected for c in self.clients.values())

    def wait_connected(self, timeout: float = 10.0) -> bool:
        end = time.monotonic() + timeout
        return all(c.wait_connected(max(0.1, end - time.monotonic())) for c in self.clients.values())

    def subscribe(self, pattern: str, handler: Handler) -> None:
        for account, concrete in self._fan_out(pattern):
            self._client(account).subscribe(concrete, lambda t, m, h=handler: self._count(h, t, m))

    def _count(self, handler: Handler, topic: str, msg: dict) -> None:
        self.received += 1
        handler(topic, msg)

    def publish(self, topic: str, payload: dict, retain: bool = False, qos: int = 0) -> None:
        self.sent += 1
        self._client(self._route(topic)).publish(topic, payload, retain=retain, qos=qos)

    def publish_as(self, account: str, topic: str, payload: dict) -> bool:
        self._client(account).publish(topic, payload)  # the broker decides
        return True

    def poll(self, max_messages: int = 5000) -> int:
        return sum(c.poll(max_messages) for c in list(self.clients.values()))

    def close(self) -> None:
        for c in self.clients.values():
            c.close()


class RateMeter:
    """Messages per second over a sliding window."""

    def __init__(self, window_s: float = 5.0) -> None:
        self.window_s = window_s
        self._samples: list[tuple[float, int]] = []

    def update(self, count: int) -> float:
        now = time.monotonic()
        self._samples.append((now, count))
        while self._samples and now - self._samples[0][0] > self.window_s:
            self._samples.pop(0)
        t0, c0 = self._samples[0]
        return (count - c0) / (now - t0) if now > t0 else 0.0
