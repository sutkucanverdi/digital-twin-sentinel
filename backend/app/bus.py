"""Message transport between the house and the twin, with MQTT topic semantics.

Two interchangeable implementations:

* ``InMemoryBus``: same-process pub/sub. Handy for tests and single-process demos.
* ``MqttBus``: a real MQTT client (paho-mqtt) talking to a broker such as Mosquitto.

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


class InMemoryBus(_BaseBus):
    transport = "memory"

    def publish(self, topic: str, payload: dict, retain: bool = False, qos: int = 0) -> None:
        # Serialise like a real broker would, so no object references leak across.
        self.sent += 1
        self._dispatch(topic, json.loads(json.dumps(payload)))


Bus = InMemoryBus  # default


class MqttBus(_BaseBus):
    transport = "mqtt"

    def __init__(self, host: str, port: int = 1883, client_id: str = "",
                 will: tuple[str, dict] | None = None, on_connect: Callable[[], None] | None = None) -> None:
        super().__init__()
        import paho.mqtt.client as mqtt

        self.host, self.port = host, port
        self._queue: queue.Queue[tuple[str, dict]] = queue.Queue()
        self._connected = threading.Event()
        self._on_connect_cb = on_connect
        self._client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=client_id)
        self._client.reconnect_delay_set(min_delay=1, max_delay=10)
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
