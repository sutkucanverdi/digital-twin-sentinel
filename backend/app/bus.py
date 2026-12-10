"""A tiny in-process message bus with MQTT-style topics.

The physical house and the twin talk to each other *only* through this bus, using
JSON payloads and topics such as ``house/<room>/telemetry`` and
``house/<room>/cmd``. Swapping it for a real MQTT broker (e.g. Mosquitto via
paho-mqtt) means replacing this class, not the simulation or the twin.
"""
from __future__ import annotations

import json
from typing import Callable

Handler = Callable[[str, dict], None]


def topic_matches(pattern: str, topic: str) -> bool:
    p_parts, t_parts = pattern.split("/"), topic.split("/")
    for i, part in enumerate(p_parts):
        if part == "#":
            return True
        if i >= len(t_parts) or (part != "+" and part != t_parts[i]):
            return False
    return len(p_parts) == len(t_parts)


class Bus:
    def __init__(self) -> None:
        self._subs: list[tuple[str, Handler]] = []
        self.message_count = 0

    def subscribe(self, pattern: str, handler: Handler) -> None:
        self._subs.append((pattern, handler))

    def publish(self, topic: str, payload: dict) -> None:
        # Serialise like a real broker would, so no object references leak across.
        raw = json.dumps(payload)
        self.message_count += 1
        for pattern, handler in list(self._subs):
            if topic_matches(pattern, topic):
                handler(topic, json.loads(raw))
