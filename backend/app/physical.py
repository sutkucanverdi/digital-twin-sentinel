"""The "physical" house: ground truth that stands in for real hardware.

It integrates the building physics in small time steps and behaves like a house
full of smart devices: every simulated minute it publishes noisy, quantised
readings on the bus (room sensors, TRV valve positions, per-room electricity
sub-meters, every device's state, the boiler's gas meter, a weather station and
the router's connection log), and it obeys commands that arrive on the bus.

Faults (an open window, air trapped in a radiator) can be injected here. They are
*hidden*: nothing about them is published, so the twin has to notice them from
the sensor data alone.
"""
from __future__ import annotations

import os
import random
from dataclasses import dataclass, field

from .bus import Bus
from .devices import DEVICES, Context, DeviceSim, make_devices
from .house import ROOMS, RoomSpec, scheduled_occupancy
from .network import decide
from .recordings import RecordingVault
from .security import SIGNED_KINDS, CommandVerifier, load_secrets
from .thermal import (
    BOILER_ELECTRIC_W,
    BOILER_EFFICIENCY,
    BOILER_KW,
    GARAGE_DOOR_OPEN_UA,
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

# Attack scenarios for the Scenario Lab. Like faults they are hidden: the house only
# produces the traffic and the commands an attacker would; the twin has to notice.
ATTACKS = {
    "port_scan": {"name": "Compromised TV scans the network", "device": "tv",
                  "detail": "malware on the TV probes every host for SSH, SMB, RTSP, MQTT and web ports"},
    "camera_phone_home": {"name": "Camera phones home", "device": "cam_door",
                          "detail": "doorbell camera firmware tries to upload to an unknown server"},
    "exfiltration": {"name": "Vacuum uploads data", "device": "vacuum",
                     "detail": "the robot vacuum sends ~2 Mbps over HTTPS to a server that is not its vendor's"},
    "rogue_device": {"name": "Unknown device joins the IoT Wi-Fi", "device": "router",
                     "detail": "someone with the IoT Wi-Fi password guesses MQTT logins on the hub"},
    "lateral_movement": {"name": "Vacuum attacks the lock", "device": "vacuum",
                         "detail": "the compromised vacuum tries the lock and the laptop directly, and publishes "
                                   "'unlock' on the lock's MQTT topic with its own account"},
    "command_replay": {"name": "Replayed unlock command", "device": "lock",
                       "detail": "an attacker with broker access replays a captured signed 'unlock' "
                                 "(or forges one without the key)"},
}
ATTACK_KINDS = tuple(ATTACKS)
ROGUE_MAC = "unknown:3c:71:bf:9a:10:22"
SCAN_PORTS = (22, 23, 80, 443, 445, 554, 1883, 8883, 8000)
AIR_LOCKED_FACTOR = 0.3  # an air-locked radiator only gets warm at the bottom
SETPOINTS = {"bathroom": 22.0, "ensuite": 22.0, "hall": 19.0, "landing": 19.0, "wc": 19.0, "gym": 18.0,
             "master": 20.0, "bedroom2": 20.5, "bedroom3": 20.5}
SHOWER_ROOMS = ("bathroom", "ensuite")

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
    devices: list[DeviceSim] = field(default_factory=list)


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
            heated = spec.radiator_w > 0
            temp = (19.0 if heated else 9.0) + self.rng.uniform(-0.5, 0.5)
            self.rooms[spec.id] = RoomState(spec=spec, temperature=temp, abs_humidity=absolute_humidity(45.0, temp),
                                            hvac_mode="heat" if heated else "off",
                                            setpoint=SETPOINTS.get(spec.id, 21.0))
        self.attacks: set[str] = set()
        self._attack_timer = 0.0
        self._captured: dict | None = None  # last signed lock command, for the replay scenario
        self.verifiers = {d.id: CommandVerifier(d.id) for d in DEVICES if d.kind in SIGNED_KINDS}
        self.devices = make_devices(self.rng)
        self.vault = RecordingVault.from_hex(load_secrets().get("nas_master_key"))
        self._recording_since: dict[str, float] = {}
        self.devices["nas"].state.update(self.vault.summary())
        for d in self.devices.values():
            if d.spec.room:
                self.rooms[d.spec.room].devices.append(d)
        self._dev_acc_j = {i: 0.0 for i in self.devices}
        self._flows: dict[tuple[str, str, int], int] = {}
        self.gas_m3_total = 0.0
        self._acc_heat_j = 0.0
        self._acc_firing_s = 0.0
        self._acc_s = 0.0
        self._carry = 0.0
        self._next_publish = t0 + TELEMETRY_PERIOD_S
        bus.subscribe("house/+/cmd", self._on_command)
        bus.subscribe("devices/+/set", self._on_device_command)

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

    def set_attack(self, kind: str, active: bool) -> None:
        if kind not in ATTACK_KINDS:
            raise ValueError(f"unknown attack {kind}")
        self.attacks.add(kind) if active else self.attacks.discard(kind)

    def clear_faults(self, room_id: str | None = None) -> None:
        if room_id is None:
            self.attacks.clear()
        for rid, state in self.rooms.items():
            if room_id is None or rid == room_id:
                state.faults.clear()

    def faults(self) -> dict[str, list[str]]:
        out = {rid: sorted(s.faults) for rid, s in self.rooms.items() if s.faults}
        if self.attacks:
            out["network"] = sorted(self.attacks)
        return out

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

        for s in self.rooms.values():
            self._update_occupancy(s, hour, dt)
        ctx = Context(self.t, hour, {rid: s.people for rid, s in self.rooms.items()}, self.outdoor.temperature)
        for d in self.devices.values():
            self._dev_acc_j[d.spec.id] += d.step(ctx, dt, self.rng) * dt
            for src, dst, port, nbytes in d.traffic(ctx, dt, self.rng):
                key = (src, dst, port)
                self._flows[key] = self._flows.get(key, 0) + nbytes
            self._flush_events(d)
        self._seal_finished_clips()
        if self.attacks:
            self._attack_step(dt)

        new_temps: dict[str, float] = {}
        for rid, s in self.rooms.items():
            spec, params = s.spec, self.model[rid]
            cooking = any(d.spec.kind == "cooktop" and d.state.get("on") for d in s.devices)
            showering = rid in SHOWER_ROOMS and s.people > 0 and scheduled_occupancy(spec.profile, hour) > 0
            appliance_w = sum(d.power_w for d in s.devices)  # what the room's sub-meter sees
            appliance_heat = sum(d.power_w * d.spec.heat_fraction for d in s.devices)

            window_open = "window_open" in s.faults
            extra_ua = window_open_ua(params.volume) if window_open else 0.0
            if rid == "garage" and self.devices["garage_door"].state["open"]:
                extra_ua += GARAGE_DOOR_OPEN_UA
            q = passive_heat_flow(
                s.temperature, temps, self.outdoor.temperature, self.outdoor.irradiance,
                hour, spec, params, extra_ua,
            )
            q += s.people * PERSON_W + appliance_heat + heat[rid]
            new_temps[rid] = s.temperature + dt * q / params.capacity

            # moisture balance (g/m3)
            ach = params.ach + (8.0 if window_open else 0.0)
            if rid == "garage" and self.devices["garage_door"].state["open"]:
                ach += 20.0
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

    # --- attacks ----------------------------------------------------------------------

    def _flow(self, src: str, dst: str, port: int, nbytes: int) -> None:
        key = (src, dst, port)
        self._flows[key] = self._flows.get(key, 0) + nbytes

    def _attack_step(self, dt: float) -> None:
        a, rng = self.attacks, self.rng
        if "port_scan" in a:
            for target in rng.sample([d.id for d in DEVICES if d.id != "tv"], 6):
                self._flow("tv", target, rng.choice(SCAN_PORTS), 60)
        if "camera_phone_home" in a:
            self._flow("cam_door", "wan:203.0.113.77", 443, int(dt * 2_000))
        if "exfiltration" in a:
            self._flow("vacuum", "wan:198.51.100.23", 443, int(dt * 250_000))
        if "rogue_device" in a:
            self._flow(ROGUE_MAC, "home_hub", 8883, int(dt * 400))  # login attempts
            self._flow(ROGUE_MAC, "home_hub", 22, 120)
        if "lateral_movement" in a:
            self._flow("vacuum", "lock", 443, 300)
            self._flow("vacuum", "laptop", 445, 300)

        # MQTT-level attacks, once a simulated minute
        self._attack_timer += dt
        if self._attack_timer < TELEMETRY_PERIOD_S:
            return
        self._attack_timer = 0.0
        if "lateral_movement" in a:
            # the vacuum's own (valid) account: the broker's ACL drops it
            self.bus.publish_as("vacuum", "devices/lock/set", {"action": "unlock"})
        if "command_replay" in a:
            forged = {"action": "unlock", "ctr": 1, "sig": "0" * 64}
            self.bus.publish_as("twin", "devices/lock/set", self._captured or forged)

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

        # Devices first: the twin needs each device's power to read the room sub-meters.
        for d in self.devices.values():
            self._publish_device(d, self._dev_acc_j[d.spec.id] / TELEMETRY_PERIOD_S)
            self._dev_acc_j[d.spec.id] = 0.0

        for rid, s in self.rooms.items():
            span = s.acc_s or 1.0
            valve = s.acc_valve_s / span
            rh = relative_humidity(s.abs_humidity, s.temperature)
            self.bus.publish(f"house/{rid}/telemetry", {
                "ts": self.t,
                "temperature": round(s.temperature + self.rng.gauss(0, 0.05), 1),
                "humidity": round((rh + self.rng.gauss(0, 0.4)) * 2) / 2,
                "occupancy": s.people > 0,
                "people": s.people,  # mmWave presence sensor counts people
                "hvac_mode": s.hvac_mode,
                "setpoint": s.setpoint,
                "valve": round(valve * 100, 1),  # TRV reports its average opening, %
                "power_w": round(s.acc_electric_j / span),  # smart plugs / sub-meter
            })
            s.acc_valve_s = s.acc_electric_j = s.acc_s = 0.0

        flows = []
        for (src, dst, port), nbytes in sorted(self._flows.items()):
            allowed, reason = decide(src, dst, port)
            flows.append({"src": src, "dst": dst, "port": port, "bytes": nbytes,
                          "action": "allow" if allowed else "deny", "reason": reason})
        self._flows.clear()
        self.bus.publish("house/network/flows", {"ts": self.t, "flows": flows})

    def _publish_device(self, d: DeviceSim, power_w: float | None = None) -> None:
        payload = {"ts": self.t, "power_w": round(d.power_w if power_w is None else power_w, 1)}
        payload.update({k: v for k, v in d.state.items() if not k.startswith("_")})
        self.bus.publish(f"devices/{d.spec.id}/state", payload)

    def _seal_finished_clips(self) -> None:
        """When a camera stops recording, the NAS stores the clip encrypted (see recordings.py)."""
        for d in self.devices.values():
            if d.spec.kind != "camera":
                continue
            cid = d.spec.id
            if d.state.get("recording"):
                self._recording_since.setdefault(cid, self.t)
            elif cid in self._recording_since:
                start = self._recording_since.pop(cid)
                payload = f"{cid}|{start:.0f}|{self.t:.0f}|".encode() + os.urandom(256)  # stand-in for video
                self.vault.store(cid, start, self.t, payload)
                self.devices["nas"].state.update(self.vault.summary())

    def _flush_events(self, d: DeviceSim) -> None:
        for _, event in d.events:
            self.bus.publish(f"devices/{d.spec.id}/event", {"ts": self.t, **event})
        d.events.clear()

    def _on_device_command(self, topic: str, msg: dict) -> None:
        d = self.devices.get(topic.split("/")[1])
        if d is None or not isinstance(msg, dict):
            return
        if d.spec.id in self.verifiers:
            refused = self.verifiers[d.spec.id].check(msg)
            if refused:
                d.events.append(("event", {"event": "command_rejected", "reason": refused,
                                           "action": msg.get("action")}))
                self._flush_events(d)
                return
            if d.spec.kind == "lock":
                self._captured = dict(msg)
        ctx = Context(self.t, hour_of_day(self.t), {rid: s.people for rid, s in self.rooms.items()},
                      self.outdoor.temperature)
        d.command(msg, ctx)
        self._flush_events(d)
        self._publish_device(d)  # acknowledge with the new state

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
