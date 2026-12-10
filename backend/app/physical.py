"""The "physical" flat: ground truth that stands in for real hardware.

It integrates the building physics in small time steps and behaves like a flat
with smart-home sensors: every simulated minute it publishes noisy, quantised
readings on the bus (room sensors, TRV valve positions, smart plugs, the boiler's
gas meter, a weather station), and it obeys commands that arrive on the bus.

Faults (an open window, air trapped in a radiator) can be injected here. They are
*hidden*: nothing about them is published, so the twin has to notice them from
the sensor data alone.
"""
from __future__ import annotations

import random
from dataclasses import dataclass, field

from .bus import Bus
from .house import ROOMS, RoomSpec, scheduled_occupancy
from .thermal import (
    BOILER_ELECTRIC_W,
    BOILER_EFFICIENCY,
    BOILER_KW,
    GAS_KWH_PER_M3,
    PERSON_W,
    absolute_humidity,
    build_thermal_model,
    flow_temperature,
    mean_water_temperature,
    passive_heat_flow,
    radiator_output,
    relative_humidity,
    trv_valve,
    window_open_ua,
)
from .weather import WeatherProcess, hour_of_day

STEP_S = 10.0
TELEMETRY_PERIOD_S = 60.0
FAULT_KINDS = ("window_open", "radiator_air")
AIR_LOCKED_FACTOR = 0.3  # an air-locked radiator only gets warm at the bottom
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
    acc_valve_s: float = 0.0
    acc_electric_j: float = 0.0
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
            setpoint = {"bathroom": 22.0, "hall": 19.0, "bedroom": 20.0}.get(spec.id, 21.0)
            self.rooms[spec.id] = RoomState(spec=spec, temperature=temp,
                                            abs_humidity=absolute_humidity(45.0, temp), setpoint=setpoint)
        self.gas_m3_total = 0.0
        self._acc_heat_j = 0.0
        self._acc_firing_s = 0.0
        self._acc_s = 0.0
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
        t_water = mean_water_temperature(self.outdoor.temperature)
        w_out = absolute_humidity(self.outdoor.humidity, self.outdoor.temperature)
        temps = {rid: s.temperature for rid, s in self.rooms.items()}

        valves = {rid: trv_valve(s.hvac_mode, s.setpoint, s.temperature) for rid, s in self.rooms.items()}
        heat = {}
        for rid, s in self.rooms.items():
            q = radiator_output(self.model[rid].radiator_w, valves[rid], t_water, s.temperature)
            if "radiator_air" in s.faults:
                q *= AIR_LOCKED_FACTOR
            heat[rid] = q
        demand = sum(heat.values())
        if demand > BOILER_KW * 1000:  # boiler saturates: everyone gets a bit less
            heat = {rid: q * BOILER_KW * 1000 / demand for rid, q in heat.items()}
            demand = BOILER_KW * 1000

        new_temps: dict[str, float] = {}
        for rid, s in self.rooms.items():
            spec, params = s.spec, self.model[rid]
            self._update_occupancy(s, hour, dt)

            cooking = rid == "kitchen" and s.people > 0
            showering = rid == "bathroom" and s.people > 0 and 6.5 <= hour < 7.25
            appliance_w = spec.base_load_w + (STOVE_W if cooking else 0.0)

            window_open = "window_open" in s.faults
            extra_ua = window_open_ua(params.volume) if window_open else 0.0
            q = passive_heat_flow(
                s.temperature, temps, self.outdoor.temperature, self.outdoor.irradiance,
                hour, spec, params, extra_ua,
            )
            q += s.people * PERSON_W + appliance_w + heat[rid]
            new_temps[rid] = s.temperature + dt * q / params.capacity

            # moisture balance (g/m3)
            ach = params.ach + (8.0 if window_open else 0.0)
            source_g_h = s.people * PERSON_MOISTURE
            source_g_h += SHOWER_MOISTURE if showering else 0.0
            source_g_h += COOKING_MOISTURE if cooking else 0.0
            s.abs_humidity += dt * (ach / 3600 * (w_out - s.abs_humidity) + source_g_h / 3600 / params.volume)
            s.abs_humidity = max(0.5, s.abs_humidity)

            s.acc_valve_s += valves[rid] * dt
            s.acc_electric_j += appliance_w * dt
            s.acc_s += dt

        for rid, temp in new_temps.items():
            self.rooms[rid].temperature = temp

        self._acc_heat_j += demand * dt
        self._acc_firing_s += dt if demand > 0 else 0.0
        self._acc_s += dt
        self.gas_m3_total += demand * dt / BOILER_EFFICIENCY / 3.6e6 / GAS_KWH_PER_M3

    def _update_occupancy(self, s: RoomState, hour: float, dt: float) -> None:
        target = scheduled_occupancy(s.spec.profile, hour)
        if s.people != target and self.rng.random() < dt / 240:
            s.people = target
        elif target == 0 and s.people == 0 and self.rng.random() < dt / (3 * 3600):
            s.people = 1  # someone pops in for a few minutes

    # --- smart-home gateway -------------------------------------------------------

    def publish_telemetry(self) -> None:
        o = self.outdoor
        self.bus.publish("house/outdoor/telemetry", {
            "ts": self.t,
            "temperature": round(o.temperature + self.rng.gauss(0, 0.1), 1),
            "humidity": round(o.humidity),
            "irradiance": round(o.irradiance),
        })

        span = self._acc_s or 1.0
        firing = self._acc_firing_s / span
        heat_w = self._acc_heat_j / span
        self.bus.publish("house/boiler/telemetry", {
            "ts": self.t,
            "firing": firing > 0.5,
            "flow_temp": round(flow_temperature(o.temperature), 1),
            "gas_kw": round(heat_w / BOILER_EFFICIENCY / 1000, 2),  # gas input power
            "gas_m3_total": round(self.gas_m3_total, 3),  # the gas meter
            "electric_w": round(BOILER_ELECTRIC_W * firing),
        })
        self._acc_heat_j = self._acc_firing_s = self._acc_s = 0.0

        for rid, s in self.rooms.items():
            span = s.acc_s or 1.0
            valve = s.acc_valve_s / span
            rh = relative_humidity(s.abs_humidity, s.temperature)
            self.bus.publish(f"house/{rid}/telemetry", {
                "ts": self.t,
                "temperature": round(s.temperature + self.rng.gauss(0, 0.05), 1),
                "humidity": round((rh + self.rng.gauss(0, 0.4)) * 2) / 2,
                "occupancy": s.people > 0,
                "hvac_mode": s.hvac_mode,
                "setpoint": s.setpoint,
                "valve": round(valve * 100, 1),  # TRV reports its average opening, %
                "power_w": round(s.acc_electric_j / span),  # smart plugs / sub-meter
            })
            s.acc_valve_s = s.acc_electric_j = s.acc_s = 0.0

    def _on_command(self, topic: str, msg: dict) -> None:
        rid = topic.split("/")[1]
        s = self.rooms.get(rid)
        if s is None:
            return
        if msg.get("hvac_mode") in ("off", "heat"):
            s.hvac_mode = msg["hvac_mode"]
        if isinstance(msg.get("setpoint"), (int, float)):
            s.setpoint = float(min(28.0, max(10.0, msg["setpoint"])))
        # Acknowledge, like a real TRV reporting its new state.
        self.bus.publish(f"house/{rid}/state", {
            "ts": self.t, "hvac_mode": s.hvac_mode, "setpoint": s.setpoint,
        })
