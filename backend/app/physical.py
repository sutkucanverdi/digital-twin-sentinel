"""The "physical" house: ground truth that stands in for real hardware.

It integrates the building physics in small time steps and behaves like a house
with an IoT gateway: every simulated minute it publishes noisy, quantised sensor
readings on the bus, and it obeys HVAC commands that arrive on the bus.

Faults (an open window, a degraded heat pump) can be injected here. They are
*hidden*: nothing about them is published, so the twin has to notice them from
the sensor data alone.
"""
from __future__ import annotations

import random
from dataclasses import dataclass, field

from .bus import Bus
from .house import ROOMS, RoomSpec, scheduled_occupancy
from .thermal import (
    PERSON_W,
    absolute_humidity,
    build_thermal_model,
    hvac_electric_power,
    hvac_thermal_output,
    passive_heat_flow,
    relative_humidity,
    window_open_ua,
)
from .weather import WeatherProcess, hour_of_day

STEP_S = 10.0
TELEMETRY_PERIOD_S = 60.0
FAULT_KINDS = ("window_open", "hvac_degraded")
HVAC_DEGRADED_FACTOR = 0.35  # unit draws full power but delivers 35% of the heat
STOVE_W = 1200.0

# Moisture sources, g/h
PERSON_MOISTURE = 55.0
SHOWER_MOISTURE = 900.0
COOKING_MOISTURE = 350.0


@dataclass
class RoomState:
    spec: RoomSpec
    temperature: float
    abs_humidity: float  # g/m3
    people: int = 0
    hvac_mode: str = "heat"
    setpoint: float = 21.0
    faults: set[str] = field(default_factory=set)
    # accumulators for the current telemetry interval
    acc_hvac_j: float = 0.0
    acc_hvac_thermal_j: float = 0.0
    acc_total_j: float = 0.0
    acc_s: float = 0.0


class PhysicalHouse:
    def __init__(self, bus: Bus, t0: float, seed: int = 7):
        self.bus = bus
        self.rng = random.Random(seed)
        self.t = t0
        self.model = build_thermal_model(ROOMS)
        self.weather = WeatherProcess(self.rng)
        self.outdoor = self.weather.current(t0)
        self.rooms: dict[str, RoomState] = {}
        for spec in ROOMS:
            temp = 19.0 + self.rng.uniform(-0.5, 0.5)
            self.rooms[spec.id] = RoomState(
                spec=spec,
                temperature=temp,
                abs_humidity=absolute_humidity(45.0, temp),
                setpoint=22.0 if spec.id == "bathroom" else 21.0,
            )
        self._carry = 0.0
        self._next_publish = t0 + TELEMETRY_PERIOD_S
        bus.subscribe("house/+/cmd", self._on_command)

    # --- public API -----------------------------------------------------------

    def advance(self, seconds: float) -> None:
        self._carry += seconds
        while self._carry >= STEP_S:
            self._carry -= STEP_S
            self._step(STEP_S)
            if self.t >= self._next_publish:
                self.publish_telemetry()
                self._next_publish += TELEMETRY_PERIOD_S

    def set_fault(self, room_id: str, kind: str, active: bool) -> None:
        if kind not in FAULT_KINDS:
            raise ValueError(f"unknown fault {kind}")
        faults = self.rooms[room_id].faults
        faults.add(kind) if active else faults.discard(kind)

    def clear_faults(self, room_id: str | None = None) -> None:
        for rid, state in self.rooms.items():
            if room_id is None or rid == room_id:
                state.faults.clear()

    def faults(self) -> dict[str, list[str]]:
        return {rid: sorted(s.faults) for rid, s in self.rooms.items() if s.faults}

    # --- simulation -----------------------------------------------------------

    def _step(self, dt: float) -> None:
        self.t += dt
        hour = hour_of_day(self.t)
        self.outdoor = self.weather.step(self.t, dt)
        w_out = absolute_humidity(self.outdoor.humidity, self.outdoor.temperature)
        temps = {rid: s.temperature for rid, s in self.rooms.items()}

        new_temps: dict[str, float] = {}
        for rid, s in self.rooms.items():
            spec, params = s.spec, self.model[rid]
            self._update_occupancy(s, hour, dt)

            cooking = rid == "kitchen" and s.people > 0
            showering = rid == "bathroom" and s.people > 0 and 6.5 <= hour < 7.25
            appliance_w = spec.base_load_w + (STOVE_W if cooking else 0.0)

            q_hvac = hvac_thermal_output(s.hvac_mode, s.setpoint, s.temperature, spec.hvac_capacity_w)
            p_hvac = hvac_electric_power(q_hvac)
            if "hvac_degraded" in s.faults:
                q_hvac *= HVAC_DEGRADED_FACTOR

            window_open = "window_open" in s.faults
            extra_ua = window_open_ua(params.volume) if window_open else 0.0
            q = passive_heat_flow(
                s.temperature, temps, self.outdoor.temperature, self.outdoor.irradiance,
                hour, spec, params, extra_ua,
            )
            q += s.people * PERSON_W + appliance_w + q_hvac
            new_temps[rid] = s.temperature + dt * q / params.capacity

            # moisture balance (g/m3)
            ach = params.ach + (8.0 if window_open else 0.0)
            source_g_h = s.people * PERSON_MOISTURE
            source_g_h += SHOWER_MOISTURE if showering else 0.0
            source_g_h += COOKING_MOISTURE if cooking else 0.0
            if q_hvac < 0:  # cooling coil condenses some water
                source_g_h -= abs(q_hvac) / 1000 * 300
            s.abs_humidity += dt * (ach / 3600 * (w_out - s.abs_humidity) + source_g_h / 3600 / params.volume)
            s.abs_humidity = max(0.5, s.abs_humidity)

            s.acc_hvac_j += p_hvac * dt
            s.acc_hvac_thermal_j += q_hvac * dt
            s.acc_total_j += (p_hvac + appliance_w) * dt
            s.acc_s += dt

        for rid, temp in new_temps.items():
            self.rooms[rid].temperature = temp

    def _update_occupancy(self, s: RoomState, hour: float, dt: float) -> None:
        target = scheduled_occupancy(s.spec.profile, hour)
        if s.people != target and self.rng.random() < dt / 240:
            s.people = target
        elif target == 0 and s.people == 0 and self.rng.random() < dt / (4 * 3600):
            s.people = 1  # someone pops in for a few minutes

    # --- IoT gateway ------------------------------------------------------------

    def publish_telemetry(self) -> None:
        o = self.outdoor
        self.bus.publish("house/outdoor/telemetry", {
            "ts": self.t,
            "temperature": round(o.temperature + self.rng.gauss(0, 0.1), 1),
            "humidity": round(o.humidity),
            "irradiance": round(o.irradiance),
        })
        for rid, s in self.rooms.items():
            span = s.acc_s or 1.0
            hvac_w = s.acc_hvac_j / span
            thermal_w = s.acc_hvac_thermal_j / span
            rh = relative_humidity(s.abs_humidity, s.temperature)
            self.bus.publish(f"house/{rid}/telemetry", {
                "ts": self.t,
                "temperature": round(s.temperature + self.rng.gauss(0, 0.05), 1),
                "humidity": round((rh + self.rng.gauss(0, 0.4)) * 2) / 2,
                "occupancy": s.people > 0,
                "hvac_mode": s.hvac_mode,
                "setpoint": s.setpoint,
                "hvac_state": "heating" if thermal_w > 1 else "cooling" if thermal_w < -1 else "idle",
                "hvac_power_w": round(hvac_w),
                "power_w": round(s.acc_total_j / span),
            })
            s.acc_hvac_j = s.acc_hvac_thermal_j = s.acc_total_j = s.acc_s = 0.0

    def _on_command(self, topic: str, msg: dict) -> None:
        rid = topic.split("/")[1]
        s = self.rooms.get(rid)
        if s is None:
            return
        if msg.get("hvac_mode") in ("off", "heat", "cool", "auto"):
            s.hvac_mode = msg["hvac_mode"]
        if isinstance(msg.get("setpoint"), (int, float)):
            s.setpoint = float(min(30.0, max(10.0, msg["setpoint"])))
        # Acknowledge, like a real thermostat reporting its new state.
        self.bus.publish(f"house/{rid}/state", {
            "ts": self.t, "hvac_mode": s.hvac_mode, "setpoint": s.setpoint,
        })
