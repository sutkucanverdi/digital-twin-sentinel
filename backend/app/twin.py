"""The digital twin.

It knows the building only through:
  * its own (imperfect) physics model of the house, and
  * the sensor telemetry arriving on the bus.

For every room it runs a state observer with two states: the estimated
temperature and an *unexplained heat flow* Q_d (watts the model cannot account
for). When Q_d stays large, something is happening in the real house that the
model does not know about (an open window, a failing heat pump, an unreported
heater), and the twin raises an alert. The same model runs forward in time to
forecast temperatures and energy use, including "what-if" HVAC settings.
"""
from __future__ import annotations

import math
from collections import deque
from dataclasses import asdict, dataclass, field

from .bus import Bus
from .house import ROOMS, RoomSpec
from .thermal import (
    RoomThermal,
    build_thermal_model,
    hvac_electric_power,
    hvac_thermal_from_electric,
    hvac_thermal_output,
    passive_heat_flow,
)
from .weather import baseline_outdoor_temp, clear_sky_irradiance, hour_of_day

# The twin's model of the house is "calibrated" but not perfect.
MODEL_MISMATCH = {"capacity": 1.08, "ua_ext": 0.93, "ua_int": 1.10, "solar": 0.9}
ASSUMED_OCCUPANT_W = 120.0  # motion sensor says "someone is here", not how many

OBSERVER_PERIOD_S = 1800.0
OBSERVER_DAMPING = 0.8
QD_SMOOTHING_S = 300.0

HEAT_ALERT_W = 350.0
HEAT_CLEAR_W = 175.0
HEAT_TRIGGER_S = 600.0
HEAT_CLEAR_S = 600.0
HUMIDITY_ALERT_RH = 75.0
HUMIDITY_TRIGGER_S = 45 * 60.0
HUMIDITY_CLEAR_RH = 68.0

HISTORY_POINTS = 24 * 60  # one day at one point per minute


@dataclass
class Alert:
    id: int
    room: str
    kind: str  # heat_loss | heat_gain | humidity
    severity: str  # warning | critical
    title: str
    detail: str
    started_at: float
    resolved_at: float | None = None
    magnitude_w: float | None = None


@dataclass
class RoomTwin:
    spec: RoomSpec
    model: RoomThermal
    t_hat: float | None = None
    q_dist: float = 0.0
    q_dist_smooth: float = 0.0
    last_ts: float | None = None
    telemetry: dict = field(default_factory=dict)
    innovations: deque = field(default_factory=lambda: deque(maxlen=60))
    history: deque = field(default_factory=lambda: deque(maxlen=HISTORY_POINTS))
    timers: dict = field(default_factory=lambda: {"loss": 0.0, "gain": 0.0, "clear": 0.0, "hum": 0.0, "hum_clear": 0.0})
    active: dict = field(default_factory=dict)  # kind -> Alert


class DigitalTwin:
    def __init__(self, bus: Bus, rooms: list[RoomSpec] = ROOMS):
        self.bus = bus
        self.model = build_thermal_model(rooms, MODEL_MISMATCH)
        self.rooms = {r.id: RoomTwin(spec=r, model=self.model[r.id]) for r in rooms}
        self.outdoor: dict = {}
        self.alerts: deque[Alert] = deque(maxlen=50)
        self.energy_kwh = 0.0
        self.seq = 0
        self.epoch = 0
        self._alert_seq = 0
        bus.subscribe("house/outdoor/telemetry", self._on_outdoor)
        bus.subscribe("house/+/telemetry", self._on_room_telemetry)
        bus.subscribe("house/+/state", self._on_room_state)

    # --- commands -----------------------------------------------------------------

    def command_hvac(self, room_id: str, mode: str | None = None, setpoint: float | None = None) -> None:
        payload: dict = {}
        if mode is not None:
            payload["hvac_mode"] = mode
        if setpoint is not None:
            payload["setpoint"] = setpoint
        self.bus.publish(f"house/{room_id}/cmd", payload)

    # --- ingestion ----------------------------------------------------------------

    def _on_outdoor(self, topic: str, msg: dict) -> None:
        self.outdoor = msg

    def _on_room_state(self, topic: str, msg: dict) -> None:
        rt = self.rooms.get(topic.split("/")[1])
        if rt and rt.telemetry:
            rt.telemetry.update(hvac_mode=msg["hvac_mode"], setpoint=msg["setpoint"])

    def _on_room_telemetry(self, topic: str, msg: dict) -> None:
        rid = topic.split("/")[1]
        if rid not in self.rooms:
            return  # e.g. the outdoor station
        rt = self.rooms[rid]
        ts, measured = msg["ts"], msg["temperature"]

        if rt.last_ts is not None and ts < rt.last_ts:
            self._reset(ts)  # the house restarted with a fresh clock
        elif rt.last_ts is not None and ts - rt.last_ts > 3600:
            rt.t_hat = None  # long outage: re-initialise from the sensor

        if rt.t_hat is None or rt.last_ts is None:
            rt.t_hat = measured
        else:
            dt = ts - rt.last_ts
            if dt <= 0:
                return
            self.energy_kwh += msg["power_w"] * dt / 3.6e6
            self._observe(rt, msg, dt)
            self._detect(rt, msg, dt, ts)

        rt.last_ts = ts
        rt.telemetry = msg
        self.seq += 1
        rt.history.append({
            "seq": self.seq,
            "ts": ts,
            "room": rid,
            "temperature": measured,
            "twin_temperature": round(rt.t_hat, 2),
            "humidity": msg["humidity"],
            "power_w": msg["power_w"],
            "setpoint": msg["setpoint"],
            "hvac_mode": msg["hvac_mode"],
            "q_dist_w": round(rt.q_dist_smooth),
        })

    def _reset(self, ts: float) -> None:
        """Start the twin over (all rooms); bumps ``epoch`` so clients reload."""
        for rt in self.rooms.values():
            rt.t_hat, rt.last_ts, rt.q_dist, rt.q_dist_smooth = None, None, 0.0, 0.0
            rt.history.clear()
            rt.innovations.clear()
            rt.timers = {k: 0.0 for k in rt.timers}
            for kind in list(rt.active):
                self._resolve(rt, kind, ts)
        self.energy_kwh = 0.0
        self.epoch += 1

    # --- state estimation -----------------------------------------------------------

    def _modelled_heat(self, rt: RoomTwin, temp: float, msg: dict, hour: float) -> float:
        neighbours = {rid: self._room_temp(rid) for rid in rt.model.ua_int}
        q = passive_heat_flow(
            temp, neighbours,
            self.outdoor.get("temperature", baseline_outdoor_temp(msg["ts"])),
            self.outdoor.get("irradiance", 0.0),
            hour, rt.spec, rt.model,
        )
        q += max(msg["power_w"] - msg["hvac_power_w"], 0)  # appliances end up as heat
        q += ASSUMED_OCCUPANT_W if msg["occupancy"] else 0.0
        q += hvac_thermal_from_electric(msg["hvac_power_w"], msg["hvac_state"])
        return q

    def _observe(self, rt: RoomTwin, msg: dict, dt: float) -> None:
        """Luenberger observer on the augmented state [T, Q_d]."""
        c = rt.model.capacity
        q_model = self._modelled_heat(rt, rt.t_hat, msg, hour_of_day(msg["ts"]))
        t_pred = rt.t_hat + dt * (q_model + rt.q_dist) / c
        innovation = msg["temperature"] - t_pred

        wn = 2 * math.pi / OBSERVER_PERIOD_S
        rt.t_hat = t_pred + 2 * OBSERVER_DAMPING * wn * dt * innovation
        rt.q_dist += c * wn * wn * dt * innovation
        alpha = min(1.0, dt / QD_SMOOTHING_S)
        rt.q_dist_smooth += alpha * (rt.q_dist - rt.q_dist_smooth)
        rt.innovations.append(innovation)

    def _room_temp(self, rid: str) -> float:
        rt = self.rooms[rid]
        if rt.telemetry:
            return rt.telemetry["temperature"]
        return rt.t_hat if rt.t_hat is not None else 20.0

    # --- anomaly detection ----------------------------------------------------------------

    def _detect(self, rt: RoomTwin, msg: dict, dt: float, ts: float) -> None:
        q, timers = rt.q_dist_smooth, rt.timers
        timers["loss"] = timers["loss"] + dt if q < -HEAT_ALERT_W else 0.0
        timers["gain"] = timers["gain"] + dt if q > HEAT_ALERT_W else 0.0
        timers["clear"] = timers["clear"] + dt if abs(q) < HEAT_CLEAR_W else 0.0

        name = rt.spec.name
        if timers["loss"] >= HEAT_TRIGGER_S and "heat_loss" not in rt.active:
            self._raise(rt, "heat_loss", ts, "Unexplained heat loss",
                        f"{name} is losing heat the model cannot explain. "
                        "Likely an open window or door, or a heat pump delivering less heat than it draws power for.")
        if timers["gain"] >= HEAT_TRIGGER_S and "heat_gain" not in rt.active:
            self._raise(rt, "heat_gain", ts, "Unexplained heat gain",
                        f"{name} is warmer than the model predicts. "
                        "Possibly an unmetered heater, more people than usual, or strong sun.")
        for kind in ("heat_loss", "heat_gain"):
            alert = rt.active.get(kind)
            if alert:
                alert.magnitude_w = round(abs(q))
                alert.severity = "critical" if abs(q) > 3 * HEAT_ALERT_W else "warning"
                if timers["clear"] >= HEAT_CLEAR_S:
                    self._resolve(rt, kind, ts)

        rh = msg["humidity"]
        timers["hum"] = timers["hum"] + dt if rh > HUMIDITY_ALERT_RH else 0.0
        timers["hum_clear"] = timers["hum_clear"] + dt if rh < HUMIDITY_CLEAR_RH else 0.0
        if timers["hum"] >= HUMIDITY_TRIGGER_S and "humidity" not in rt.active:
            self._raise(rt, "humidity", ts, "High humidity",
                        f"Humidity in {name} has been above {HUMIDITY_ALERT_RH:.0f}% for 45 min. "
                        "Ventilate to avoid condensation and mould.")
        if "humidity" in rt.active and timers["hum_clear"] >= 600:
            self._resolve(rt, "humidity", ts)

    def _raise(self, rt: RoomTwin, kind: str, ts: float, title: str, detail: str) -> None:
        self._alert_seq += 1
        alert = Alert(self._alert_seq, rt.spec.id, kind, "warning", title, detail, ts,
                      magnitude_w=round(abs(rt.q_dist_smooth)) if kind != "humidity" else None)
        rt.active[kind] = alert
        self.alerts.append(alert)

    def _resolve(self, rt: RoomTwin, kind: str, ts: float) -> None:
        alert = rt.active.pop(kind)
        alert.resolved_at = ts

    # --- forecasting ------------------------------------------------------------------

    def forecast(self, hours: float = 3.0, step_s: float = 60.0,
                 overrides: dict[str, dict] | None = None, sample_every: int = 5) -> dict:
        """Run the twin's model forward from its current estimated state."""
        overrides = overrides or {}
        ready = [rt for rt in self.rooms.values() if rt.t_hat is not None and rt.telemetry]
        if len(ready) != len(self.rooms) or not self.outdoor:
            return {"t": [], "rooms": {}, "energy_kwh": 0.0, "hvac_energy_kwh": 0.0, "time_to_setpoint_min": {}}

        t0 = max(rt.last_ts for rt in ready)
        temps = {rid: rt.t_hat for rid, rt in self.rooms.items()}
        settings = {}
        for rid, rt in self.rooms.items():
            s = {"hvac_mode": rt.telemetry["hvac_mode"], "setpoint": rt.telemetry["setpoint"]}
            s.update({k: v for k, v in overrides.get(rid, {}).items() if v is not None})
            settings[rid] = s
        appliances = {rid: max(rt.telemetry["power_w"] - rt.telemetry["hvac_power_w"], 0) for rid, rt in self.rooms.items()}
        people = {rid: ASSUMED_OCCUPANT_W if rt.telemetry["occupancy"] else 0.0 for rid, rt in self.rooms.items()}
        disturbance = {rid: rt.q_dist_smooth for rid, rt in self.rooms.items()}

        clear = clear_sky_irradiance(t0)
        cloud = min(1.0, self.outdoor["irradiance"] / clear) if clear > 50 else 0.6
        temp_offset = self.outdoor["temperature"] - baseline_outdoor_temp(t0)

        times: list[float] = []
        series: dict[str, list[float]] = {rid: [] for rid in self.rooms}
        reached: dict[str, float | None] = {rid: None for rid in self.rooms}
        energy_j = hvac_j = 0.0
        t = t0
        steps = int(hours * 3600 / step_s)
        for k in range(1, steps + 1):
            t = t0 + k * step_s
            t_out = baseline_outdoor_temp(t) + temp_offset * math.exp(-(t - t0) / 10800)
            irradiance = clear_sky_irradiance(t) * cloud
            hour = hour_of_day(t)
            new_temps = {}
            for rid, rt in self.rooms.items():
                s = settings[rid]
                q_hvac = hvac_thermal_output(s["hvac_mode"], s["setpoint"], temps[rid], rt.spec.hvac_capacity_w)
                p_hvac = hvac_electric_power(q_hvac)
                q = passive_heat_flow(temps[rid], temps, t_out, irradiance, hour, rt.spec, rt.model)
                q += appliances[rid] + people[rid] + q_hvac + disturbance[rid]
                new_temps[rid] = temps[rid] + step_s * q / rt.model.capacity
                energy_j += (p_hvac + appliances[rid]) * step_s
                hvac_j += p_hvac * step_s
                if (reached[rid] is None and s["hvac_mode"] != "off"
                        and abs(new_temps[rid] - s["setpoint"]) < 0.3):
                    reached[rid] = round((t - t0) / 60)
            temps = new_temps
            if k % sample_every == 0:
                times.append(t)
                for rid in self.rooms:
                    series[rid].append(round(temps[rid], 2))

        return {
            "t": times,
            "rooms": series,
            "energy_kwh": round(energy_j / 3.6e6, 3),
            "hvac_energy_kwh": round(hvac_j / 3.6e6, 3),
            "time_to_setpoint_min": reached,
        }

    # --- views --------------------------------------------------------------------------

    def snapshot(self) -> dict:
        rooms = {}
        total_power = 0.0
        for rid, rt in self.rooms.items():
            if not rt.telemetry:
                continue
            m = rt.telemetry
            total_power += m["power_w"]
            rmse = (math.sqrt(sum(e * e for e in rt.innovations) / len(rt.innovations))
                    if rt.innovations else None)
            status = "ok"
            if rt.active:
                status = "alert" if any(a.severity == "critical" for a in rt.active.values()) else "warning"
            rooms[rid] = {
                "temperature": m["temperature"],
                "twin_temperature": round(rt.t_hat, 2),
                "humidity": m["humidity"],
                "occupancy": m["occupancy"],
                "hvac_mode": m["hvac_mode"],
                "setpoint": m["setpoint"],
                "hvac_state": m["hvac_state"],
                "hvac_power_w": m["hvac_power_w"],
                "power_w": m["power_w"],
                "q_dist_w": round(rt.q_dist_smooth),
                "fidelity_rmse": round(rmse, 3) if rmse is not None else None,
                "status": status,
            }
        ts = max((rt.last_ts for rt in self.rooms.values() if rt.last_ts), default=None)
        return {
            "ts": ts,
            "outdoor": self.outdoor,
            "rooms": rooms,
            "totals": {"power_w": round(total_power), "energy_kwh": round(self.energy_kwh, 2)},
            "alerts": [asdict(a) for a in reversed(self.alerts)],
        }

    def history_since(self, seq: int) -> list[dict]:
        points = [p for rt in self.rooms.values() for p in rt.history if p["seq"] > seq]
        points.sort(key=lambda p: p["seq"])
        return points
