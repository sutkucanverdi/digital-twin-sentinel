"""Smart-home devices: the catalogue and how each one behaves.

Every device has a network zone (see ``network.py``), a place on the plan, an
electrical profile and a ``heat_fraction`` (how much of its power ends up as heat
in the room; an EV charger puts almost all of it into the car battery).

``DeviceSim`` advances a device's state given the time of day and what the
people in the house are doing. The house publishes each device's state on
``devices/<id>/state`` and obeys commands on ``devices/<id>/set``.
"""
from __future__ import annotations

import random
from dataclasses import dataclass, field

ZONES = ("main", "iot", "cameras", "servers", "infra")


@dataclass(frozen=True)
class DeviceSpec:
    id: str
    name: str
    kind: str
    zone: str
    room: str | None  # None = outdoors
    floor: int
    x: float
    y: float
    cloud: bool = False  # does the vendor app need the internet?
    heat_fraction: float = 1.0

    def to_dict(self) -> dict:
        return {
            "id": self.id, "name": self.name, "kind": self.kind, "zone": self.zone, "room": self.room,
            "floor": self.floor, "x": self.x, "y": self.y, "cloud": self.cloud,
        }


def _lights() -> list[DeviceSpec]:
    from .house import ROOMS
    return [DeviceSpec(f"lights_{r.id}", f"{r.name} lights", "light", "iot", r.id, r.floor,
                       r.x + 0.5, r.y + 0.5, cloud=False) for r in ROOMS]


DEVICES: list[DeviceSpec] = [
    # --- garage server corner ---
    DeviceSpec("router", "Router / firewall", "router", "infra", "garage", 0, 5.4, 6.2),
    DeviceSpec("home_hub", "Home hub (MQTT broker + twin)", "hub", "servers", "garage", 0, 4.6, 6.2),
    DeviceSpec("nas", "NAS (encrypted camera storage)", "nas", "servers", "garage", 0, 3.8, 6.2),
    DeviceSpec("ai_server", "Local AI server (GPU)", "ai_server", "servers", "garage", 0, 3.0, 6.2),
    DeviceSpec("ev_charger", "EV charger", "ev_charger", "iot", "garage", 0, 0.5, 3.5, cloud=True, heat_fraction=0.05),
    DeviceSpec("garage_door", "Garage door opener", "garage_door", "iot", "garage", 0, 3.0, 0.5),
    DeviceSpec("co_garage", "CO / smoke detector", "smoke", "iot", "garage", 0, 5.5, 0.6),
    # --- mesh access points ---
    DeviceSpec("ap_ground", "Mesh AP (ground)", "access_point", "infra", "hall", 0, 10.6, 3.4),
    DeviceSpec("ap_upper", "Mesh AP (upper)", "access_point", "infra", "landing", 1, 10.6, 3.4),
    # --- cameras: local only, no internet ---
    DeviceSpec("cam_door", "Doorbell camera", "camera", "cameras", None, 0, 12.8, -0.4),
    DeviceSpec("cam_drive", "Driveway camera", "camera", "cameras", None, 0, 0.3, -0.4),
    DeviceSpec("cam_garden", "Garden camera", "camera", "cameras", None, 0, 17.6, 10.4),
    DeviceSpec("cam_terrace", "Terrace camera", "camera", "cameras", None, 1, 0.4, 6.6),
    DeviceSpec("cam_living", "Living room camera (privacy mode)", "camera", "cameras", "living", 0, 17.5, 4.5),
    # --- kitchen ---
    DeviceSpec("coffee", "Filter coffee maker", "coffee_maker", "iot", "kitchen", 0, 17.3, 0.7),
    DeviceSpec("fridge", "Fridge", "fridge", "iot", "kitchen", 0, 14.1, 0.6, cloud=True),
    DeviceSpec("dishwasher", "Dishwasher", "dishwasher", "iot", "kitchen", 0, 15.3, 0.6, cloud=True),
    DeviceSpec("hob", "Induction hob + oven", "cooktop", "iot", "kitchen", 0, 16.5, 0.6),
    DeviceSpec("smoke_kitchen", "Smoke detector", "smoke", "iot", "kitchen", 0, 17.5, 3.4),
    # --- living / hall ---
    DeviceSpec("tv", "TV", "tv", "iot", "living", 0, 13.0, 4.4, cloud=True),
    DeviceSpec("vacuum", "Robot vacuum", "vacuum", "iot", "living", 0, 10.6, 9.4, cloud=True),
    DeviceSpec("lock", "Smart lock", "lock", "iot", "hall", 0, 11.7, 0.4),
    DeviceSpec("smoke_hall", "Smoke detector", "smoke", "iot", "hall", 0, 10.5, 0.6),
    # --- study / gym / laundry ---
    DeviceSpec("gaming_pc", "Gaming PC", "pc", "main", "study", 0, 7.0, 0.8),
    DeviceSpec("laptop", "Work laptop", "laptop", "main", "study", 0, 8.6, 0.8),
    DeviceSpec("treadmill", "Treadmill", "treadmill", "iot", "gym", 0, 6.5, 6.4, cloud=True),
    DeviceSpec("washer", "Washing machine", "washer", "iot", "wc", 0, 9.2, 9.3, cloud=True),
    DeviceSpec("leak_wc", "Leak sensor", "leak", "iot", "wc", 0, 8.6, 9.6),
    # --- upper floor ---
    DeviceSpec("leak_bath", "Leak sensor", "leak", "iot", "bathroom", 1, 17.4, 3.5),
    DeviceSpec("leak_ensuite", "Leak sensor", "leak", "iot", "ensuite", 1, 17.4, 9.4),
    DeviceSpec("scale", "Smart scale", "scale", "iot", "ensuite", 1, 15.6, 9.2, cloud=True),
    # --- outdoors ---
    DeviceSpec("irrigation", "Garden irrigation", "irrigation", "iot", None, 0, 9.0, 13.0),
    # --- phones (presence) ---
    DeviceSpec("phone_p1", "Parent 1's phone", "phone", "main", None, 0, 0, 0, cloud=True),
    DeviceSpec("phone_p2", "Parent 2's phone", "phone", "main", None, 0, 0, 0, cloud=True),
    DeviceSpec("phone_k1", "Kid 1's phone", "phone", "main", None, 0, 0, 0, cloud=True),
    DeviceSpec("phone_k2", "Kid 2's phone", "phone", "main", None, 0, 0, 0, cloud=True),
] + _lights()
DEVICE_BY_ID = {d.id: d for d in DEVICES}

# Who is away when (weekday): phone id -> (leave hour, return hour)
AWAY = {"phone_p1": (8.0, 17.75), "phone_k1": (7.5, 16.0), "phone_k2": (7.5, 16.5)}

COFFEE_BREW_S = 6 * 60
COFFEE_WARM_S = 40 * 60
COFFEE_SCHEDULE_H = 6.75  # 06:45
COFFEE_WATER_PER_BREW = 0.5  # of the tank
GARAGE_DOOR_OPEN_S = 150


@dataclass
class Context:
    t: float
    hour: float
    occupied: dict[str, int]  # people per room
    outdoor_temp: float


@dataclass
class DeviceSim:
    spec: DeviceSpec
    state: dict = field(default_factory=dict)
    power_w: float = 0.0
    events: list = field(default_factory=list)  # (topic suffix, payload) raised this step

    def command(self, msg: dict, ctx: Context) -> None:
        k, s, a = self.spec.kind, self.state, msg.get("action")
        if k == "coffee_maker":
            if a == "brew" and s["phase"] == "idle":
                self._start_brew(ctx, by="app")
            elif a == "brew":
                self.events.append(("event", {"event": "brew_refused", "reason": "there is already coffee in the pot",
                                              "by": "app"}))
            elif a == "refill":
                s["water_pct"], s["beans_pct"] = 100, 100
            elif a == "set_schedule" and isinstance(msg.get("enabled"), bool):
                s["schedule_enabled"] = msg["enabled"]
        elif k == "lock" and a in ("lock", "unlock"):
            s["locked"] = a == "lock"
            s["changed_at"] = ctx.t
            self.events.append(("event", {"event": a + "ed", "by": "app"}))
        elif k == "garage_door" and a in ("open", "close"):
            s["open"] = a == "open"
            s["changed_at"] = ctx.t
        elif k == "light" and a in ("on", "off"):
            s["override"] = a
            s["override_until"] = ctx.t + 3600
        elif k == "ev_charger" and a in ("start", "stop"):
            s["paused"] = a == "stop"
        elif k == "camera" and a in ("privacy_on", "privacy_off"):
            s["privacy"] = a == "privacy_on"

    # --- behaviour --------------------------------------------------------------------

    def init(self, rng: random.Random) -> None:
        k = self.spec.kind
        init = {
            "coffee_maker": {"phase": "idle", "water_pct": 100, "beans_pct": 100, "schedule_enabled": True,
                             "schedule": "06:45", "phase_since": 0.0, "brewed_today": False},
            "lock": {"locked": True, "changed_at": 0.0},
            "garage_door": {"open": False, "changed_at": 0.0},
            "ev_charger": {"car_home": True, "soc_pct": 55.0, "charging": False, "paused": False},
            "camera": {"privacy": self.spec.id == "cam_living", "recording": False, "last_motion": None,
                       "internet": False},
            "nas": {"used_gb": 1840.0, "encrypted": True},
            "ai_server": {"task": "idle"},
            "vacuum": {"phase": "docked", "battery_pct": 100},
            "smoke": {"alarm": False, "battery_pct": rng.randint(70, 100), "co_ppm": 0},
            "leak": {"wet": False, "battery_pct": rng.randint(70, 100)},
            "irrigation": {"phase": "paused (frost)"},
            "phone": {"home": True, "battery_pct": rng.randint(60, 100)},
            "light": {"on": False},
            "washer": {"phase": "idle"},
            "dishwasher": {"phase": "idle"},
        }.get(k, {})
        self.state.update(init)
        self.state["online"] = True

    def _start_brew(self, ctx: Context, by: str) -> None:
        s = self.state
        if s["water_pct"] < COFFEE_WATER_PER_BREW * 100 or s["beans_pct"] < 10:
            self.events.append(("event", {"event": "brew_refused", "reason": "refill water/beans", "by": by}))
            return
        s["phase"], s["phase_since"] = "brewing", ctx.t
        s["water_pct"] -= COFFEE_WATER_PER_BREW * 100
        s["beans_pct"] -= 8
        self.events.append(("event", {"event": "brew_started", "by": by}))

    def step(self, ctx: Context, dt: float, rng: random.Random) -> float:
        """Advance one step and return the electrical power (W)."""
        k, s, h = self.spec.kind, self.state, ctx.hour
        room_people = ctx.occupied.get(self.spec.room or "", 0)
        p = 0.0
        if k == "router":
            p = 14
        elif k == "access_point":
            p = 8
        elif k == "hub":
            p = 15
        elif k == "nas":
            p = 42
            s["used_gb"] += dt * 0.00005  # motion clips, ~4 GB a day; old ones roll off
        elif k == "ai_server":
            s["task"] = "nightly camera-clip indexing" if 2 <= h < 3 else "idle"
            p = 420 if s["task"] != "idle" else 90
        elif k == "camera":
            p = 5
            if s["privacy"] and self.spec.id == "cam_living":
                p = 2
            outdoor = self.spec.room is None
            busy = room_people > 0 or (outdoor and rng.random() < dt / (2 * 3600))
            if busy and not s["privacy"] and rng.random() < dt / 300:
                s["last_motion"] = ctx.t
                s["recording"] = True
                self.events.append(("event", {"event": "motion"}))
            if s["recording"] and s["last_motion"] is not None and ctx.t - s["last_motion"] > 60:
                s["recording"] = False
        elif k == "coffee_maker":
            day = int(ctx.t // 86400)
            if s.get("day") != day:
                s["day"], s["brewed_today"] = day, False
            if (s["schedule_enabled"] and not s["brewed_today"] and s["phase"] == "idle"
                    and COFFEE_SCHEDULE_H <= h < COFFEE_SCHEDULE_H + 0.25):
                s["brewed_today"] = True
                self._start_brew(ctx, by="schedule")
            if s["phase"] == "brewing":
                p = 1000
                if ctx.t - s["phase_since"] >= COFFEE_BREW_S:
                    s["phase"], s["phase_since"] = "keep_warm", ctx.t
                    self.events.append(("event", {"event": "coffee_ready", "cups": 4}))
            elif s["phase"] == "keep_warm":
                p = 60
                if ctx.t - s["phase_since"] >= COFFEE_WARM_S:
                    s["phase"] = "idle"
            else:
                p = 0.5
            if 21 <= h < 21.1 and s["water_pct"] < 60 and rng.random() < dt / 300:
                s["water_pct"] = 100  # someone fills it for tomorrow (most evenings)
        elif k == "cooktop":
            s["on"] = room_people > 0 and (6.75 <= h < 7.5 or 12.5 <= h < 13.25 or 18.5 <= h < 19.5)
            p = 1200 if s["on"] else 1
        elif k == "fridge":
            p = 120 if (ctx.t % 1800) < 600 else 2  # compressor duty cycle
        elif k == "dishwasher":
            if 20 <= h < 21.5:
                s["phase"] = "heating" if h < 20.4 else "washing"
                p = 1800 if s["phase"] == "heating" else 90
            else:
                s["phase"], p = "idle", 0.5
        elif k == "washer":
            if 10 <= h < 11.5 and room_people > 0 or (10.1 <= h < 11.5 and s["phase"] != "idle"):
                s["phase"] = "heating" if h < 10.35 else "spinning" if h > 11.3 else "washing"
                p = {"heating": 2000, "washing": 150, "spinning": 450}[s["phase"]]
            else:
                s["phase"], p = "idle", 0.5
        elif k == "tv":
            s["on"] = room_people > 0 and h >= 19.5
            p = 110 if s["on"] else 1
        elif k == "pc":
            gaming = room_people > 0 and h >= 20
            s["mode"] = "gaming" if gaming else "office" if room_people > 0 else "sleep"
            p = 450 if gaming else 70 if room_people > 0 else 3
        elif k == "laptop":
            p = 30 if room_people > 0 and h < 18 else 0
        elif k == "treadmill":
            s["running"] = room_people > 0
            p = 700 if s["running"] else 1
        elif k == "vacuum":
            nobody_down = all(ctx.occupied.get(r, 0) == 0 for r in ("living", "kitchen", "hall"))
            if 10 <= h < 11 and nobody_down and s["battery_pct"] > 30:
                s["phase"] = "cleaning"
                s["battery_pct"] = max(0, s["battery_pct"] - dt / 60)
                p = 3
            else:
                s["phase"] = "docked"
                s["battery_pct"] = min(100, s["battery_pct"] + dt / 90)
                p = 25 if s["battery_pct"] < 100 else 3
        elif k == "lock":
            if not s["locked"] and ctx.t - s["changed_at"] > 120:
                s["locked"], s["changed_at"] = True, ctx.t
                self.events.append(("event", {"event": "locked", "by": "auto-lock"}))
            p = 0.1
        elif k == "garage_door":
            leaving = 8.0 <= h < 8.0 + dt / 3600
            arriving = 17.75 <= h < 17.75 + dt / 3600
            if (leaving or arriving) and not s["open"]:
                s["open"], s["changed_at"] = True, ctx.t
                self.events.append(("event", {"event": "opened", "by": "car remote"}))
            if s["open"] and ctx.t - s["changed_at"] > GARAGE_DOOR_OPEN_S:
                s["open"], s["changed_at"] = False, ctx.t
                self.events.append(("event", {"event": "closed", "by": "auto-close"}))
            p = 300 if ctx.t - s["changed_at"] < 15 else 3
        elif k == "ev_charger":
            s["car_home"] = not (8.0 <= h < 17.75)
            if not s["car_home"]:
                s["soc_pct"] = max(20.0, s["soc_pct"] - dt / 3600 * 3)  # driving
            want = s["car_home"] and (h >= 22 or h < 6) and s["soc_pct"] < 80 and not s["paused"]
            s["charging"] = want
            if want:
                p = 7400
                s["soc_pct"] = min(100.0, s["soc_pct"] + 7.4 * dt / 3600 / 0.6)  # 60 kWh pack
            else:
                p = 2
        elif k == "smoke":
            car_running = self.spec.room == "garage" and (8.0 <= h < 8.03 or 17.75 <= h < 17.78)
            s["co_ppm"] = 12 if car_running else 0
            p = 0.05
        elif k == "leak":
            p = 0.02
        elif k == "irrigation":
            s["phase"] = "paused (frost)" if ctx.outdoor_temp < 5 else "idle"
            p = 2
        elif k == "phone":
            away = AWAY.get(self.spec.id)
            s["home"] = not (away and away[0] <= h < away[1])
            s["battery_pct"] = max(5, min(100, s["battery_pct"] + dt / 3600 * (15 if h >= 23 or h < 6 else -4)))
            p = 0.0
        elif k == "light":
            from .house import ROOM_BY_ID
            room = ROOM_BY_ID[self.spec.room]
            dark = h < 8 or h >= 16.5 or not room.window_m2
            want = room_people > 0 and dark
            if s.get("override") and ctx.t < s.get("override_until", 0):
                want = s["override"] == "on"
            s["on"] = want
            p = 6 * max(1.0, room.area / 6) if want else 0.3
        elif k == "scale":
            p = 0.01
        self.power_w = p
        return p


    def traffic(self, ctx: Context, dt: float, rng: random.Random) -> list[tuple[str, str, int, int]]:
        """Connections this device makes during the step: (src, dst, port, bytes)."""
        k, s, i, h = self.spec.kind, self.state, self.spec.id, ctx.hour
        f: list[tuple[str, str, int, int]] = []
        if not s.get("online", True):
            return f
        if self.spec.zone == "iot":
            f.append((i, "home_hub", 1883, int(dt * 8)))  # state reports over MQTT
            if self.spec.cloud:
                f.append((i, "wan:vendor-cloud", 443, int(dt * 30)))
        if k == "camera":
            if not s["privacy"]:
                f.append(("nas", i, 554, int(dt * (250_000 if s["recording"] else 60_000))))
            f.append((i, "home_hub", 1883, int(dt * 4)))
        elif k == "tv" and s.get("on"):
            f.append((i, "wan:streaming", 443, int(dt * 900_000)))
        elif k == "pc" and s.get("mode") == "gaming":
            f.append((i, "wan:game-servers", 443, int(dt * 60_000)))
        elif k == "pc" and s.get("mode") == "office":
            f.append((i, "wan:web", 443, int(dt * 20_000)))
        elif k == "laptop" and self.power_w > 0:
            f.append((i, "wan:web", 443, int(dt * 40_000)))
            f.append((i, "home_hub", 8000, int(dt * 2_000)))  # the twin dashboard
            if rng.random() < dt / 1800:
                f.append((i, "ai_server", 11434, 200_000))  # asks the local assistant something
        elif k == "phone" and s["home"]:
            f.append((i, "wan:apps", 443, int(dt * (30_000 if 7 <= h < 23 else 1_000))))
            if 19.5 <= h < 22 and rng.random() < dt / 3600:
                f.append((i, "nas", 445, 3_000_000))  # browsing camera clips
        elif k == "hub":
            f.append((i, "wan:updates", 443, int(dt * 200)))
        elif k == "nas" and 3 <= h < 3.1:
            f.append((i, "wan:updates", 443, int(dt * 50_000)))
        elif k == "ai_server" and s["task"] != "idle":
            f.append((i, "nas", 445, int(dt * 2_000_000)))
        elif k in ("router", "access_point"):
            f.append((i, "wan:ntp", 123, int(dt * 2)))
        return f


def make_devices(rng: random.Random) -> dict[str, DeviceSim]:
    sims = {}
    for spec in DEVICES:
        sim = DeviceSim(spec)
        sim.init(rng)
        sims[spec.id] = sim
    return sims
