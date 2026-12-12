"""The digital twin.

It knows the house only through:
  * its own (imperfect) physics model of the house,
  * the device catalogue and network policy (what is installed where), and
  * the sensor, device and router telemetry arriving on the bus.

For every room it runs a state observer with two states: the estimated
temperature and an *unexplained heat flow* Q_d (watts the model cannot account
for). Two detectors watch it:

  * absolute: Q_d stays beyond a few hundred watts (a big loss, e.g. an open window);
  * efficiency: while the TRV is open, the room gets much less heat than its
    radiator should deliver (e.g. air in the radiator). This catches faults in
    small rooms whose heat demand is too low for the absolute detector.

When an alert fires, the twin diagnoses it. An air-locked radiator can at most
withhold its own output; an open window loses more than the whole radiator can
give, and lets dry outdoor air in.

The same model runs forward in time to forecast temperatures, gas and
electricity use, including "what-if" thermostat settings.
"""
from __future__ import annotations

import math
from collections import deque
from dataclasses import asdict, dataclass, field

from .bus import Bus
from .devices import DEVICE_BY_ID, DEVICES
from .house import ROOMS, RoomSpec
from .ids import inspect as ids_inspect
from .network import ZONE_IDS, decide, zone_of
from .security import SIGNED_KINDS, sign_command
from .thermal import (
    BOILER_EFFICIENCY,
    BOILER_ELECTRIC_W,
    GARAGE_DOOR_OPEN_UA,
    RoomThermal,
    absolute_humidity,
    build_thermal_model,
    gas_m3,
    mean_water_temperature,
    passive_heat_flow,
    radiator_output,
    trv_valve,
)
from .weather import baseline_outdoor_temp, clear_sky_irradiance, hour_of_day

# The twin's model of the house is "calibrated" but not perfect.
MODEL_MISMATCH = {"capacity": 1.08, "ua_ext": 0.93, "ua_int": 1.10, "ua_ground": 1.1, "solar": 0.9, "radiator": 1.05}
ASSUMED_OCCUPANT_W = 110.0  # per person counted by the presence sensor

OBSERVER_PERIOD_S = 1800.0
OBSERVER_DAMPING = 0.8
QD_SMOOTHING_S = 300.0
EFFICIENCY_SMOOTHING_S = 900.0

HEAT_ALERT_W = 350.0
HEAT_CLEAR_W = 175.0
EFFICIENCY_MIN_RADIATOR_W = 300.0  # only judge a radiator that should be giving real heat
EFFICIENCY_ALERT = 0.55  # room gets < 55 % of the radiator's expected heat
EFFICIENCY_CLEAR = 0.75
HEAT_TRIGGER_S = 600.0
HEAT_CLEAR_S = 600.0
HUMIDITY_ALERT_RH = 75.0
HUMIDITY_TRIGGER_S = 45 * 60.0
HUMIDITY_CLEAR_RH = 68.0

# Diagnosis
WINDOW_MAX_SHARE = 0.1  # losing (almost) all of the radiator's output means it isn't the radiator
WINDOW_HUMIDITY_DROP = 0.3  # fraction of the indoor/outdoor moisture gap closed quickly...
WINDOW_HUMIDITY_DROP_G = 0.8  # ...and by at least this many g/m3
MOISTURE_QUIET_S = 90 * 60.0  # ignore humidity drops this soon after someone used the room
RADIATOR_MIN_VALVE = 0.4

HISTORY_POINTS = 24 * 60  # one day at one point per minute

# Devices
DEVICE_OFFLINE_S = 5 * 60.0
GARAGE_DOOR_ALERT_S = 10 * 60.0
COFFEE_WATER_LOW_PCT = 50
BLOCKED_LOG = 40
IDS_QUIET_S = 5 * 60.0  # an intrusion alert clears after this long without new evidence
FORGED_QUIET_S = 10 * 60.0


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
    diagnosis: str | None = None  # window | radiator | unknown
    device: str | None = None  # set for device alerts


@dataclass
class RoomTwin:
    spec: RoomSpec
    model: RoomThermal
    t_hat: float | None = None
    q_dist: float = 0.0
    q_dist_smooth: float = 0.0
    q_dist_slow: float = 0.0
    radiator_expected: float = 0.0  # W, this interval
    radiator_slow: float = 0.0  # W, slow average
    valve_slow: float = 0.0  # 0..1
    last_ts: float | None = None
    last_occupied_ts: float | None = None
    telemetry: dict = field(default_factory=dict)
    innovations: deque = field(default_factory=lambda: deque(maxlen=60))
    moisture: deque = field(default_factory=lambda: deque(maxlen=40))  # (ts, g/m3)
    history: deque = field(default_factory=lambda: deque(maxlen=HISTORY_POINTS))
    timers: dict = field(default_factory=lambda: {"loss": 0.0, "gain": 0.0, "clear": 0.0, "hum": 0.0, "hum_clear": 0.0})
    active: dict = field(default_factory=dict)  # kind -> Alert

    @property
    def delivery_ratio(self) -> float | None:
        """Share of the radiator's expected heat the room actually seems to get."""
        if self.radiator_slow < EFFICIENCY_MIN_RADIATOR_W:
            return None
        return max(0.0, (self.radiator_slow + self.q_dist_slow) / self.radiator_slow)


class DigitalTwin:
    def __init__(self, bus: Bus, rooms: list[RoomSpec] = ROOMS):
        self.bus = bus
        self.model = build_thermal_model(rooms, MODEL_MISMATCH)
        self.rooms = {r.id: RoomTwin(spec=r, model=self.model[r.id]) for r in rooms}
        self.outdoor: dict = {}
        self.boiler: dict = {}
        self.alerts: deque[Alert] = deque(maxlen=50)
        self.electricity_kwh = 0.0
        self.devices: dict[str, dict] = {}
        self.device_events: deque[dict] = deque(maxlen=60)
        self._device_alerts: dict[tuple[str, str], Alert] = {}
        self._ids_seen: dict[tuple[str, str], float] = {}  # (device, alert kind) -> last evidence
        self.security = self._empty_security()
        self.net = self._empty_net()
        self._gas_start: float | None = None
        self._boiler_ts: float | None = None
        self.seq = 0
        self.epoch = 0
        self._alert_seq = 0
        bus.subscribe("house/outdoor/telemetry", self._on_outdoor)
        bus.subscribe("house/boiler/telemetry", self._on_boiler)
        bus.subscribe("house/+/telemetry", self._on_room_telemetry)
        bus.subscribe("house/+/state", self._on_room_state)
        bus.subscribe("devices/+/state", self._on_device_state)
        bus.subscribe("devices/+/event", self._on_device_event)
        bus.subscribe("house/network/flows", self._on_flows)

    # --- commands -----------------------------------------------------------------

    def command_hvac(self, room_id: str, mode: str | None = None, setpoint: float | None = None) -> None:
        payload: dict = {}
        if mode is not None:
            payload["hvac_mode"] = mode
        if setpoint is not None:
            payload["setpoint"] = setpoint
        self.bus.publish(f"house/{room_id}/cmd", payload)

    def command_device(self, device_id: str, payload: dict) -> None:
        spec = DEVICE_BY_ID.get(device_id)
        if spec is not None and spec.kind in SIGNED_KINDS:
            payload = sign_command(device_id, payload)  # the lock and garage door check this
        self.bus.publish(f"devices/{device_id}/set", payload)

    # --- ingestion ----------------------------------------------------------------

    def _on_outdoor(self, topic: str, msg: dict) -> None:
        self.outdoor = msg

    def _on_boiler(self, topic: str, msg: dict) -> None:
        if self._boiler_ts is not None and msg["ts"] > self._boiler_ts:
            self.electricity_kwh += msg["electric_w"] * (msg["ts"] - self._boiler_ts) / 3.6e6
        if self._gas_start is None or (self._boiler_ts is not None and msg["ts"] < self._boiler_ts):
            self._gas_start = msg["gas_m3_total"]
        self._boiler_ts = msg["ts"]
        self.boiler = msg

    # --- devices and network -------------------------------------------------------

    @staticmethod
    def _empty_net() -> dict:
        return {"ts": None, "pairs": {}, "pairs_last": {}, "allowed": 0, "denied": 0, "mismatch": 0,
                "device_bytes": {}, "device_bytes_last": {}, "blocked": deque(maxlen=BLOCKED_LOG)}

    def _on_device_state(self, topic: str, msg: dict) -> None:
        did = topic.split("/")[1]
        if did not in DEVICE_BY_ID:
            return
        prev = self.devices.get(did)
        if prev and msg["ts"] > prev["ts"]:
            self.electricity_kwh += msg["power_w"] * (msg["ts"] - prev["ts"]) / 3.6e6
        self.devices[did] = msg
        self._check_device(did, msg)

    def _on_device_event(self, topic: str, msg: dict) -> None:
        did = topic.split("/")[1]
        spec = DEVICE_BY_ID.get(did)
        if spec is None:
            return
        self.device_events.append({"device": did, "name": spec.name, **msg})
        if msg.get("event") == "command_rejected":
            self.security["rejected_commands"] += 1
            self._ids_seen[(did, "forged_command")] = msg["ts"]
            self._log_security(msg["ts"], did, "forged_command", f"{spec.name} refused '{msg.get('action')}': "
                               f"{msg.get('reason')}")
            detail = (f"{spec.name} refused a '{msg.get('action')}' command ({msg.get('reason')}). "
                      "Someone is publishing on its topic without the signing key.")
            self._device_alert(did, "forged_command", True, msg["ts"], "Forged or replayed command refused",
                               detail, "critical")
            self._device_alerts[(did, "forged_command")].detail = detail

    @staticmethod
    def _empty_security() -> dict:
        return {"findings": 0, "rejected_commands": 0, "log": deque(maxlen=40)}

    def _log_security(self, ts: float, did: str, rule: str, text: str) -> None:
        self.security["log"].append({"ts": ts, "device": did, "rule": rule, "text": text})

    def _run_ids(self, flows: list[dict], ts: float) -> None:
        for f in ids_inspect(flows):
            key = (f.device, f"ids_{f.rule}")
            self.security["findings"] += 1
            if key not in self._device_alerts:
                self._log_security(ts, f.device, f.rule, f"{f.title}: {f.detail}")
            self._ids_seen[key] = ts
            self._device_alert(f.device, key[1], True, ts, f.title, f.detail, f.severity)
            alert = self._device_alerts.get(key)
            if alert is not None:
                alert.detail = f.detail  # keep the latest evidence
        for key, seen in list(self._ids_seen.items()):
            quiet = FORGED_QUIET_S if key[1] == "forged_command" else IDS_QUIET_S
            if ts - seen > quiet:
                self._ids_seen.pop(key)
                self._device_alert(key[0], key[1], False, ts)

    def security_view(self) -> dict:
        active = [asdict(a) for a in self._device_alerts.values()
                  if a.kind.startswith("ids_") or a.kind == "forged_command"]
        return {"active": active, "findings": self.security["findings"],
                "rejected_commands": self.security["rejected_commands"],
                "log": list(reversed(self.security["log"]))}

    def _device_alert(self, did: str, kind: str, active: bool, ts: float, title: str = "", detail: str = "",
                      severity: str = "warning") -> None:
        key = (did, kind)
        if active and key not in self._device_alerts:
            self._alert_seq += 1
            spec = DEVICE_BY_ID[did]
            alert = Alert(self._alert_seq, spec.room or "outdoor", kind, severity, title, detail, ts, device=did)
            self._device_alerts[key] = alert
            self.alerts.append(alert)
        elif not active and key in self._device_alerts:
            self._device_alerts.pop(key).resolved_at = ts

    def _check_device(self, did: str, m: dict) -> None:
        spec, ts = DEVICE_BY_ID[did], m["ts"]
        if spec.kind == "coffee_maker":
            self._device_alert(did, "coffee_water", m["water_pct"] < COFFEE_WATER_LOW_PCT, ts,
                               "Coffee maker needs water",
                               f"The tank is at {m['water_pct']:.0f}%: not enough for tomorrow's scheduled brew.")
        elif spec.kind == "smoke":
            self._device_alert(did, "smoke", bool(m["alarm"]), ts, "Smoke alarm",
                               f"{spec.name} in the {spec.room} is sounding.", "critical")
            self._device_alert(did, "co", m["co_ppm"] >= 50, ts, "Carbon monoxide",
                               f"CO at {m['co_ppm']} ppm in the {spec.room}: ventilate now.", "critical")
        elif spec.kind == "leak":
            self._device_alert(did, "leak", bool(m["wet"]), ts, "Water leak",
                               f"{spec.name} in the {spec.room} is wet.", "critical")
        elif spec.kind == "garage_door":
            since = ts - m.get("changed_at", ts)
            self._device_alert(did, "garage_open", m["open"] and since > GARAGE_DOOR_ALERT_S, ts,
                               "Garage door left open", f"Open for {since / 60:.0f} min.")
        elif spec.kind == "nas":
            self._device_alert(did, "nas_full", m["used_gb"] > 7000, ts, "NAS almost full",
                               f"{m['used_gb']:.0f} GB of 8000 GB used.")
            plain = m.get("clips_plaintext", 0)
            self._device_alert(did, "recordings_unencrypted", (not m.get("encrypted", True)) or plain > 0, ts,
                               "Camera recordings stored unencrypted",
                               f"{plain} clip(s) on the NAS are not encrypted at rest.")

    def _check_offline(self, ts: float) -> None:
        for did, m in self.devices.items():
            spec = DEVICE_BY_ID[did]
            if spec.kind == "phone":
                continue
            silent = ts - m["ts"] > DEVICE_OFFLINE_S or not m.get("online", True)
            self._device_alert(did, "offline", silent, ts, "Device offline",
                               f"{spec.name} has not reported for {(ts - m['ts']) / 60:.0f} min.")

    def _on_flows(self, topic: str, msg: dict) -> None:
        net, ts = self.net, msg["ts"]
        if net["ts"] is not None and ts < net["ts"]:
            self.net = net = self._empty_net()
        net["ts"] = ts
        pairs_last: dict[str, int] = {}
        dev_last: dict[str, int] = {}
        net["flows_last"] = [{k: f[k] for k in ("src", "dst", "port", "bytes", "action")} for f in msg["flows"]]
        for f in msg["flows"]:
            src, dst = f["src"], f["dst"]
            try:
                pair = f"{zone_of(src)}>{zone_of(dst)}"
            except KeyError:
                pair = "unknown"
            allowed = f["action"] == "allow"
            if allowed:
                net["allowed"] += 1
                pairs_last[pair] = pairs_last.get(pair, 0) + f["bytes"]
                for d in (src, dst):
                    if d in DEVICE_BY_ID:
                        dev_last[d] = dev_last.get(d, 0) + f["bytes"]
            else:
                net["denied"] += 1
                net["blocked"].append({"ts": ts, **{k: f[k] for k in ("src", "dst", "port", "reason")}})
            # The twin checks the router's decisions against the intended policy.
            expected, _ = decide(src, dst, f["port"]) if (src in DEVICE_BY_ID or ":" in src) else (False, "")
            if expected != allowed:
                net["mismatch"] += 1
        net["pairs_last"], net["device_bytes_last"] = pairs_last, dev_last
        for k, v in pairs_last.items():
            net["pairs"][k] = net["pairs"].get(k, 0) + v
        for k, v in dev_last.items():
            net["device_bytes"][k] = net["device_bytes"].get(k, 0) + v
        self._check_offline(ts)
        self._run_ids(msg["flows"], ts)

    def network_view(self) -> dict:
        net = self.net
        span = 60.0
        return {
            "ts": net["ts"],
            "pairs_kbps": {k: round(v * 8 / span / 1000, 1) for k, v in net["pairs_last"].items()},
            "pairs_total_mb": {k: round(v / 1e6, 1) for k, v in net["pairs"].items()},
            "device_kbps": {k: round(v * 8 / span / 1000, 1) for k, v in net["device_bytes_last"].items()},
            "allowed": net["allowed"],
            "denied": net["denied"],
            "policy_mismatch": net["mismatch"],
            "blocked": list(reversed(net["blocked"])),
            # last minute's connections, biggest first (the 3D view animates them)
            "flows": [{"src": f["src"], "dst": f["dst"], "port": f["port"], "action": f["action"],
                       "kbps": round(f["bytes"] * 8 / span / 1000, 2)}
                      for f in sorted(net.get("flows_last", []), key=lambda f: -f["bytes"])[:120]],
            "zones": {z: [d.id for d in DEVICES if d.zone == z] for z in ZONE_IDS},
        }

    def _device_heat_correction(self, room_id: str) -> float:
        """Metered power that does *not* heat the room (e.g. the EV charger fills the car battery)."""
        corr = 0.0
        for d in DEVICES:
            if d.room == room_id and d.heat_fraction < 1.0 and d.id in self.devices:
                corr += self.devices[d.id]["power_w"] * (1.0 - d.heat_fraction)
        return corr

    def _on_room_state(self, topic: str, msg: dict) -> None:
        rt = self.rooms.get(topic.split("/")[1])
        if rt and rt.telemetry:
            rt.telemetry.update(hvac_mode=msg["hvac_mode"], setpoint=msg["setpoint"])

    def _on_room_telemetry(self, topic: str, msg: dict) -> None:
        rid = topic.split("/")[1]
        if rid not in self.rooms:
            return  # outdoor station, boiler
        rt = self.rooms[rid]
        ts, measured = msg["ts"], msg["temperature"]

        if rt.last_ts is not None and ts < rt.last_ts:
            self._reset(ts)  # the house restarted with a fresh clock
        elif rt.last_ts is not None and ts - rt.last_ts > 3600:
            rt.t_hat = None  # long outage: re-initialise from the sensor

        rt.moisture.append((ts, absolute_humidity(msg["humidity"], measured)))
        if msg["occupancy"]:
            rt.last_occupied_ts = ts
        if rt.t_hat is None or rt.last_ts is None:
            rt.t_hat = measured
        else:
            dt = ts - rt.last_ts
            if dt <= 0:
                return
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
            "valve": msg["valve"],
            "setpoint": msg["setpoint"],
            "hvac_mode": msg["hvac_mode"],
            "q_dist_w": round(rt.q_dist_smooth),
        })

    def _reset(self, ts: float) -> None:
        """Start the twin over (all rooms); bumps ``epoch`` so clients reload."""
        for key in list(self._device_alerts):
            self._device_alerts.pop(key).resolved_at = ts
        self.devices.clear()
        self.device_events.clear()
        self.net = self._empty_net()
        self.security = self._empty_security()
        self._ids_seen.clear()
        for rt in self.rooms.values():
            rt.t_hat, rt.last_ts, rt.last_occupied_ts = None, None, None
            rt.q_dist = rt.q_dist_smooth = rt.q_dist_slow = 0.0
            rt.radiator_expected = rt.radiator_slow = rt.valve_slow = 0.0
            rt.history.clear()
            rt.innovations.clear()
            rt.moisture.clear()
            rt.timers = {k: 0.0 for k in rt.timers}
            for kind in list(rt.active):
                self._resolve(rt, kind, ts)
        self.electricity_kwh = 0.0
        self._gas_start = None
        self._boiler_ts = None
        self.epoch += 1

    # --- state estimation -----------------------------------------------------------

    def _t_out(self, ts: float) -> float:
        return self.outdoor.get("temperature", baseline_outdoor_temp(ts))

    def _water_temp(self, ts: float) -> float:
        if "flow_temp" in self.boiler:
            return self.boiler["flow_temp"] - 5.0
        return mean_water_temperature(self._t_out(ts))

    def _modelled_heat(self, rt: RoomTwin, temp: float, msg: dict) -> tuple[float, float]:
        """(total modelled heat flow, expected radiator output) in W."""
        neighbours = {rid: self._room_temp(rid) for rid in rt.model.ua_int}
        extra_ua = 0.0
        if rt.spec.id == "garage" and self.devices.get("garage_door", {}).get("open"):
            extra_ua = GARAGE_DOOR_OPEN_UA * MODEL_MISMATCH["ua_ext"]
        q = passive_heat_flow(
            temp, neighbours, self._t_out(msg["ts"]), self.outdoor.get("irradiance", 0.0),
            hour_of_day(msg["ts"]), rt.spec, rt.model, extra_ua,
        )
        q += msg["power_w"] - self._device_heat_correction(rt.spec.id)  # appliances end up as heat
        q += ASSUMED_OCCUPANT_W * msg.get("people", 1 if msg["occupancy"] else 0)
        q_rad = radiator_output(rt.model.radiator_w, msg["valve"] / 100, self._water_temp(msg["ts"]), temp)
        return q + q_rad, q_rad

    def _observe(self, rt: RoomTwin, msg: dict, dt: float) -> None:
        """Luenberger observer on the augmented state [T, Q_d]."""
        c = rt.model.capacity
        q_model, q_rad = self._modelled_heat(rt, rt.t_hat, msg)
        t_pred = rt.t_hat + dt * (q_model + rt.q_dist) / c
        innovation = msg["temperature"] - t_pred

        wn = 2 * math.pi / OBSERVER_PERIOD_S
        rt.t_hat = t_pred + 2 * OBSERVER_DAMPING * wn * dt * innovation
        rt.q_dist += c * wn * wn * dt * innovation
        rt.innovations.append(innovation)

        fast = min(1.0, dt / QD_SMOOTHING_S)
        slow = min(1.0, dt / EFFICIENCY_SMOOTHING_S)
        rt.q_dist_smooth += fast * (rt.q_dist - rt.q_dist_smooth)
        rt.q_dist_slow += slow * (rt.q_dist - rt.q_dist_slow)
        rt.radiator_expected = q_rad
        rt.radiator_slow += slow * (q_rad - rt.radiator_slow)
        rt.valve_slow += slow * (msg["valve"] / 100 - rt.valve_slow)

    def _room_temp(self, rid: str) -> float:
        rt = self.rooms[rid]
        if rt.telemetry:
            return rt.telemetry["temperature"]
        return rt.t_hat if rt.t_hat is not None else 20.0

    # --- anomaly detection ----------------------------------------------------------------

    def _detect(self, rt: RoomTwin, msg: dict, dt: float, ts: float) -> None:
        q, timers = rt.q_dist_smooth, rt.timers
        ratio = rt.delivery_ratio
        underdelivering = ratio is not None and ratio < EFFICIENCY_ALERT
        losing = q < -HEAT_ALERT_W or underdelivering
        healthy = abs(q) < HEAT_CLEAR_W and (ratio is None or ratio > EFFICIENCY_CLEAR)

        timers["loss"] = timers["loss"] + dt if losing else 0.0
        timers["gain"] = timers["gain"] + dt if q > HEAT_ALERT_W else 0.0
        timers["clear"] = timers["clear"] + dt if healthy else 0.0

        if timers["loss"] >= HEAT_TRIGGER_S and "heat_loss" not in rt.active:
            self._raise(rt, "heat_loss", ts)
        if timers["gain"] >= HEAT_TRIGGER_S and "heat_gain" not in rt.active:
            self._raise(rt, "heat_gain", ts)
        for kind in ("heat_loss", "heat_gain"):
            alert = rt.active.get(kind)
            if alert:
                alert.magnitude_w = round(abs(q))
                alert.severity = "critical" if abs(q) > 3 * HEAT_ALERT_W else "warning"
                if kind == "heat_loss":
                    self._diagnose(rt, alert)
                if timers["clear"] >= HEAT_CLEAR_S:
                    self._resolve(rt, kind, ts)

        rh = msg["humidity"]
        timers["hum"] = timers["hum"] + dt if rh > HUMIDITY_ALERT_RH else 0.0
        timers["hum_clear"] = timers["hum_clear"] + dt if rh < HUMIDITY_CLEAR_RH else 0.0
        if timers["hum"] >= HUMIDITY_TRIGGER_S and "humidity" not in rt.active:
            self._raise(rt, "humidity", ts)
        if "humidity" in rt.active and timers["hum_clear"] >= 600:
            self._resolve(rt, "humidity", ts)

    def _humidity_drop(self, rt: RoomTwin) -> tuple[float, float, float]:
        """(drop as a share of the indoor/outdoor gap, peak g/m3, now g/m3) over the last 30 min."""
        if len(rt.moisture) < 5 or not self.outdoor:
            return 0.0, 0.0, 0.0
        now_ts, now_w = rt.moisture[-1]
        peak = max(w for t, w in rt.moisture if now_ts - t <= 1800)
        w_out = absolute_humidity(self.outdoor["humidity"], self.outdoor["temperature"])
        return (peak - now_w) / max(peak - w_out, 0.5), peak, now_w

    def _diagnose(self, rt: RoomTwin, alert: Alert) -> None:
        """Tell an open window from a faulty radiator.

        An air-locked radiator can at most withhold its own output, so the room
        still gets a share of the expected heat. An open window loses more than the
        whole radiator can give, which pushes that share to about zero. A quick
        drop in air moisture (outdoor air coming in) also points at a window.
        """
        name = rt.spec.name
        loss = -rt.q_dist_smooth
        expected = rt.radiator_slow
        share = rt.delivery_ratio  # slow averages: robust to the observer's transients

        # Steam clearing after a shower or cooking also lowers humidity, so only
        # trust the moisture signal if nobody has been in the room for a while.
        recently_used = (rt.last_occupied_ts is not None and rt.last_ts is not None
                         and rt.last_ts - rt.last_occupied_ts < MOISTURE_QUIET_S)
        drop, peak, now = self._humidity_drop(rt)
        humid_signature = (not recently_used and drop > WINDOW_HUMIDITY_DROP
                           and peak - now > WINDOW_HUMIDITY_DROP_G)

        if humid_signature or (share is not None and share < WINDOW_MAX_SHARE):
            if alert.diagnosis != "window" or humid_signature:
                evidence = (f"its air moisture fell from {peak:.1f} to {now:.1f} g/m³" if humid_signature else
                            f"more than its radiator could supply ({expected / 1000:.1f} kW at the current valve)")
                door = {"living": " and the garden door", "hall": " and the front door",
                        "garage": " and the garage door"}.get(rt.spec.id, "")
                alert.detail = (f"{name} is losing about {loss / 1000:.1f} kW more heat than the model predicts, "
                                f"{evidence}. Fresh outdoor air is coming in: check the windows{door}.")
            alert.diagnosis, alert.title = "window", "Window or door open"
        elif share is not None and rt.valve_slow > RADIATOR_MIN_VALVE:
            alert.diagnosis, alert.title = "radiator", "Radiator not delivering heat"
            alert.detail = (f"The TRV in {name} is {rt.valve_slow * 100:.0f}% open, but the room only gets about "
                            f"{max(share, 0.0) * 100:.0f}% of the heat this radiator should give. Likely air trapped "
                            "in the radiator (bleed it) or a sticking valve.")
        elif alert.diagnosis is None:
            alert.diagnosis, alert.title = "unknown", "Unexplained heat loss"
            alert.detail = f"{name} is losing heat the model cannot explain."
            if rt.spec.window_m2 == 0:
                alert.detail += " It has no windows: is the front door left open?"

    def _raise(self, rt: RoomTwin, kind: str, ts: float) -> None:
        self._alert_seq += 1
        name = rt.spec.name
        alert = Alert(self._alert_seq, rt.spec.id, kind, "warning", "", "", ts)
        if kind == "heat_loss":
            alert.magnitude_w = round(abs(rt.q_dist_smooth))
            self._diagnose(rt, alert)
        elif kind == "heat_gain":
            alert.magnitude_w = round(abs(rt.q_dist_smooth))
            alert.title = "Unexplained heat gain"
            alert.detail = (f"{name} is warmer than the model predicts. Possibly a plug-in heater, "
                            "more people than usual, or cooking.")
        else:
            alert.title = "High humidity"
            alert.detail = (f"Humidity in {name} has been above {HUMIDITY_ALERT_RH:.0f}% for 45 min. "
                            "Ventilate to avoid condensation and mould.")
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
            return {"t": [], "rooms": {}, "electricity_kwh": 0.0, "gas_m3": 0.0, "time_to_setpoint_min": {}}

        t0 = max(rt.last_ts for rt in ready)
        temps = {rid: rt.t_hat for rid, rt in self.rooms.items()}
        settings = {}
        for rid, rt in self.rooms.items():
            s = {"hvac_mode": rt.telemetry["hvac_mode"], "setpoint": rt.telemetry["setpoint"]}
            s.update({k: v for k, v in overrides.get(rid, {}).items() if v is not None})
            settings[rid] = s
        appliances = {rid: rt.telemetry["power_w"] - self._device_heat_correction(rid) for rid in self.rooms}
        base_electric_w = sum(m["power_w"] for m in self.devices.values())
        people = {rid: ASSUMED_OCCUPANT_W * rt.telemetry.get("people", 0) for rid, rt in self.rooms.items()}
        # Keep what the twin has learned about each room. A faulty radiator scales
        # with its output, so carry that as a ratio; anything else as watts.
        ratios = {rid: rt.delivery_ratio for rid, rt in self.rooms.items()}
        faulty = {rid: r is not None and r < EFFICIENCY_ALERT for rid, r in ratios.items()}
        losses = {rid: 0.0 if faulty[rid] else rt.q_dist_smooth for rid, rt in self.rooms.items()}

        clear = clear_sky_irradiance(t0)
        cloud = min(1.0, self.outdoor["irradiance"] / clear) if clear > 50 else 0.6
        temp_offset = self.outdoor["temperature"] - baseline_outdoor_temp(t0)

        times: list[float] = []
        series: dict[str, list[float]] = {rid: [] for rid in self.rooms}
        reached: dict[str, float | None] = {rid: None for rid in self.rooms}
        heat_j = electric_j = 0.0
        steps = int(hours * 3600 / step_s)
        for k in range(1, steps + 1):
            t = t0 + k * step_s
            t_out = baseline_outdoor_temp(t) + temp_offset * math.exp(-(t - t0) / 10800)
            t_water = mean_water_temperature(t_out)
            irradiance = clear_sky_irradiance(t) * cloud
            hour = hour_of_day(t)
            new_temps = {}
            firing = False
            for rid, rt in self.rooms.items():
                s = settings[rid]
                valve = trv_valve(s["hvac_mode"], s["setpoint"], temps[rid])
                q_rad = radiator_output(rt.model.radiator_w, valve, t_water, temps[rid])
                if faulty[rid]:
                    q_rad *= ratios[rid]
                firing = firing or q_rad > 0
                q = passive_heat_flow(temps[rid], temps, t_out, irradiance, hour, rt.spec, rt.model)
                q += appliances[rid] + people[rid] + q_rad + losses[rid]
                new_temps[rid] = temps[rid] + step_s * q / rt.model.capacity
                heat_j += q_rad * step_s
                if (reached[rid] is None and s["hvac_mode"] == "heat"
                        and abs(new_temps[rid] - s["setpoint"]) < 0.3):
                    reached[rid] = round((t - t0) / 60)
            electric_j += (base_electric_w + (BOILER_ELECTRIC_W if firing else 0.0)) * step_s
            temps = new_temps
            if k % sample_every == 0:
                times.append(t)
                for rid in self.rooms:
                    series[rid].append(round(temps[rid], 2))

        return {
            "t": times,
            "rooms": series,
            "electricity_kwh": round(electric_j / 3.6e6, 3),
            "gas_m3": round(gas_m3(heat_j), 3),
            "time_to_setpoint_min": reached,
        }

    # --- views --------------------------------------------------------------------------

    def snapshot(self) -> dict:
        rooms = {}
        electric_w = float(self.boiler.get("electric_w", 0)) + sum(m["power_w"] for m in self.devices.values())
        expected_heat = 0.0
        for rid, rt in self.rooms.items():
            if not rt.telemetry:
                continue
            m = rt.telemetry
            expected_heat += rt.radiator_expected
            rmse = (math.sqrt(sum(e * e for e in rt.innovations) / len(rt.innovations))
                    if rt.innovations else None)
            status = "ok"
            if rt.active:
                status = "alert" if any(a.severity == "critical" for a in rt.active.values()) else "warning"
            ratio = rt.delivery_ratio
            rooms[rid] = {
                "temperature": m["temperature"],
                "twin_temperature": round(rt.t_hat, 2),
                "humidity": m["humidity"],
                "occupancy": m["occupancy"],
                "people": m.get("people", int(m["occupancy"])),
                "hvac_mode": m["hvac_mode"],
                "setpoint": m["setpoint"],
                "valve": m["valve"],
                "heating": m["valve"] > 2,
                "radiator_expected_w": round(rt.radiator_expected),
                "heat_delivery_pct": round(ratio * 100) if ratio is not None else None,
                "power_w": m["power_w"],
                "q_dist_w": round(rt.q_dist_smooth),
                "fidelity_rmse": round(rmse, 3) if rmse is not None else None,
                "status": status,
            }
        ts = max((rt.last_ts for rt in self.rooms.values() if rt.last_ts), default=None)
        boiler = None
        if self.boiler:
            boiler = {
                "firing": self.boiler["firing"],
                "flow_temp": self.boiler["flow_temp"],
                "gas_kw": self.boiler["gas_kw"],
                "gas_m3": round(self.boiler["gas_m3_total"] - (self._gas_start or 0.0), 2),
                "expected_gas_kw": round(expected_heat / BOILER_EFFICIENCY / 1000, 2),
            }
        return {
            "ts": ts,
            "outdoor": self.outdoor,
            "boiler": boiler,
            "rooms": rooms,
            "totals": {"power_w": round(electric_w), "electricity_kwh": round(self.electricity_kwh, 2)},
            "alerts": [asdict(a) for a in reversed(self.alerts)],
            "devices": self.devices,
            "device_events": list(reversed(self.device_events))[:30],
            "network": self.network_view(),
            "security": self.security_view(),
        }

    def history_since(self, seq: int) -> list[dict]:
        points = [p for rt in self.rooms.values() for p in rt.history if p["seq"] > seq]
        points.sort(key=lambda p: p["seq"])
        return points
