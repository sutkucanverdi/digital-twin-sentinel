# Smart Home Digital Twin

A live digital twin of a **detached duplex with a garage**: 3 bedrooms (the master with an ensuite), a
study that doubles as the gaming room, a gym, a garden and a roof terrace over the garage. The garage holds
the house's **server corner**: the home hub (MQTT broker + twin), an encrypted NAS for the camera recordings
and a local AI server that never talks to the internet.

The house runs on a gas combi boiler with a radiator and a smart thermostatic valve (TRV) in every heated
room, and has **49 smart devices**: five cameras, a filter coffee maker that brews on its own every
morning, a smart lock, a garage door, an EV charger, smoke/CO and leak sensors, a robot vacuum, appliances,
lights, phones and more. They sit on a **segmented network** (six zones, default-deny firewall). IoT devices
are kept off the family network, and the cameras can't reach the internet at all.

A physics-based simulation plays the part of the real house. The twin mirrors it from sensor, device and
router data alone. It detects and **diagnoses** hidden faults, checks every connection against the network
policy, forecasts temperatures and gas use, and sends commands back (thermostats, coffee maker, lock, garage
door…), so it works in both directions.

No hardware needed: everything runs on a laptop.

```
 ┌──────────────────┐          ┌────────────────┐          ┌──────────────────────┐  WebSocket  ┌──────────────┐
 │  House node      │ ───────▶ │  MQTT broker   │ ───────▶ │  Twin service        │ ──────────▶ │  Dashboard   │
 │  physics sim,    │ telemetry│  (Mosquitto)   │          │  RC model + observer │             │  plan, devs, │
 │  49 devices,     │          │                │          │  device registry,    │             │  network,    │
 │  router log      │ ◀─────── │                │ ◀─────── │  network policy      │ ◀────────── │  what-if     │
 └──────────────────┘ commands └────────────────┘          └──────────────────────┘    REST     └──────────────┘
       process 1                   container                     process 2
```

```
  GROUND FLOOR                                     UPPER FLOOR                         N ↑
  ┌──────────┬────────┬───────┬────────┐            ┌ ─ ─ ─ ─ ─┬────────┬───────┬────────┐
  │          │ Study/ │ Hall ▤│Kitchen │            │  Roof    │Bedroom │Landing│Bathroom│
  │  Garage  │ Gaming │ stairs│        │            │ terrace  │   2    │▤stairs│        │
  │  + rack  ├────────┼───────┴────────┤            │ (over    ├────────┼───────┴──┬─────┤
  │          │  Gym   │                │            │  garage) │Bedroom │  Master  │En-  │
  ├──────────┼────────┤  Living Room   │            └ ─ ─ ─ ─ ─┤   3    │ Bedroom  │suite│
             │WC/Laun.│                │                       │        │          │     │
             └────────┴────────────────┘                       └────────┴──────────┴─────┘
                        Garden
```

## What it does

### Building physics and the thermal twin

- **Two floors, one model.** Each room is a lumped RC node. Heat flows through exterior walls (the
  garage's are uninsulated), windows, infiltration, interior walls, the slab between the floors, the roof,
  the ground slab, the open stairwell between hall and landing, and the open garage door. The model also
  has a weather-compensated boiler, the EN 442 radiator curve, proportional TRVs, solar gains by window
  orientation, a family of four with daily routines, and moisture from people, showers and cooking.
- **State estimation.** Each room runs a Luenberger observer that estimates the temperature and the
  *unexplained heat flow*: the watts the model cannot account for.
- **Devices are part of the heat balance.** Every room has an electricity sub-meter, and the twin knows
  from the device catalogue how much of each device's power ends up as heat. When the EV charger draws
  7.4 kW in the garage at night, the twin knows almost all of it goes into the car battery, not the room.
- **Two fault detectors, plus diagnosis.**
  - *Absolute:* the unexplained heat flow stays beyond ±350 W for 10 min (e.g. an open window).
  - *Efficiency:* while a TRV is open, the room gets less than 55% of the heat its radiator should
    deliver (catches air-locked radiators in small rooms).
  - An air-locked radiator can at most withhold its own output. An open window loses *more* than the
    whole radiator can give and lets dry outdoor air in. The twin uses both facts to label each alert.
- **Forecast and what-if.** A 3-hour forecast that includes what the twin has learned about faults. Move a
  setpoint to preview the time to reach it and the extra gas (m³) before applying it.
- **An honest model gap.** The twin's parameters are deliberately off from the truth (thermal mass +8%,
  envelope −7%, radiators +5%, …), as with any real building.

### Devices

| Area | Devices |
|---|---|
| Garage | router/firewall, home hub, NAS, local AI server (GPU), EV charger, garage door, CO detector |
| Kitchen | **filter coffee maker** (brews at 06:45, tracks water and beans, keeps warm 40 min), fridge, dishwasher, induction hob, smoke detector |
| Living / hall | TV, robot vacuum, smart lock (auto-locks after 2 min), indoor camera with privacy mode, smoke detector, mesh AP |
| Study / gym / laundry | gaming PC, work laptop, treadmill, washing machine, leak sensor |
| Upper floor | leak sensors in both bathrooms, smart scale, mesh AP |
| Outdoors | doorbell, driveway, garden and terrace cameras, garden irrigation (paused below 5 °C) |
| Everywhere | lights in every room, four family phones (presence) |

Each device publishes its state every simulated minute and events as they happen (`coffee_ready`,
`brew_refused`, `motion`, `unlocked`, `opened`…). The twin keeps a registry and raises **device alerts**:
coffee maker water too low for tomorrow's brew, smoke/CO, water leak, garage door left open, NAS almost full,
device offline.

### Network and security

| Zone | SSID / VLAN | What's on it | May reach |
|---|---|---|---|
| Home (main) | "Home", 10, WPA3 | phones, laptop, gaming PC | internet; hub dashboard, NAS, local AI; SSH only from the admin laptop |
| IoT | "Home-IoT", 20 | appliances, lock, garage door, sensors, lights | the hub over MQTT; vendor cloud only for devices that need it |
| Cameras | "Home-Cam", 30 | 5 cameras | the hub (motion events). **No internet.** The NAS pulls the streams |
| Servers | wired, 40 | hub, NAS, local AI | updates for hub and NAS; the AI server stays offline |
| Infrastructure | mgmt, 99 | router, mesh APs | firmware updates, DNS, time |
| Guests | "Home-Guest", 50 | visitors | internet only |

- **IoT isolation, two ways.** If the router has a guest network, the IoT SSID *is* the guest network with
  client isolation on: IoT devices can't see each other or the home network. If it doesn't, a second router
  fed by Ethernet from the main one does the same split. Cameras and guests are isolated the same way.
- **Default deny.** Anything not in the policy is blocked, including IoT → home, cameras → internet and
  anything inbound from the internet (no port forwarding; remote access goes over a VPN).
- **The router logs every connection** (`house/network/flows`). The twin aggregates traffic per zone pair
  and per device, lists blocked connections, and re-checks each of the router's decisions against the
  intended policy (*policy mismatches*).
- **Phase 2 (planned, shown as such in the dashboard):** MQTT over TLS, per-device broker accounts with
  topic ACLs, signed commands for the lock and garage door, encrypted recordings at rest, and an intrusion
  detector that learns each device's normal traffic, tested against simulated attacks.

### Detection results

From the test suite and a sweep at different times of day:

| Fault | Rooms | Detected | Diagnosis |
|---|---|---|---|
| Window / door left open | all 12 heated rooms | 13–19 min | correct in every room |
| Open garage (no radiator) | garage | ~18 min | flagged as unexplained heat loss |
| Air in radiator | all 12 heated rooms | 14–30 min at night | correct in every room |
| False alarms | 48 h × 3 random seeds (EV charging, cooking, showers, 4 people) | none | – |
| Network policy violations on a normal day | 24 h, ~80 000 connections | none | – |

## Run it

### Option A: everything in Docker (broker + house + twin)

```powershell
docker compose up --build
```

Open http://localhost:8000. Watch the raw traffic with:

```powershell
docker compose exec broker mosquitto_sub -t "#" -v
```

### Option B: local processes against a broker

Requirements: Python 3.11+, Node 18+ and Docker (for the broker only).

```powershell
# one-time setup
cd backend
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
cd ..\frontend
npm install
npm run build
cd ..

# 1) broker
docker compose up -d broker

# 2) the house (terminal 1)
cd backend
.\.venv\Scripts\python -m app.house_node --host localhost

# 3) the twin service (terminal 2)
cd backend
$env:TWIN_TRANSPORT = "mqtt"
.\.venv\Scripts\python -m uvicorn app.main:app --port 8000
```

Stop the house process and the dashboard shows *house offline*. Start it again and the twin picks it back up.

### Option C: single process, no broker

```powershell
cd backend
.\.venv\Scripts\python -m uvicorn app.main:app --port 8000
```

Here the house runs inside the twin service on an in-memory bus, using the same topics and code paths.

For frontend development with hot reload, keep a backend running and use `npm run dev` in `frontend/`
(http://localhost:5173, which proxies `/api` and `/ws` to the backend).

### Tests

```powershell
cd backend
.\.venv\Scripts\python -m pytest -q
```

The tests run the house headless for days of simulated time. They check that there are no false alarms,
that the twin tracks the true temperatures, and that it detects and correctly diagnoses open windows and
air-locked radiators in every room. They also cover the coffee maker (schedule and remote brew), the lock's
auto-lock, the EV charger staying out of the heat balance, the firewall decisions, a normal day staying
inside the network policy, and control over the bus. With a broker on `localhost:1883` they also do a full
round trip through it.

## MQTT topics

| Topic | Direction | Payload |
|---|---|---|
| `house/<room>/telemetry` | house → twin | temperature, humidity, occupancy + people count, TRV setpoint and valve %, sub-meter power |
| `house/boiler/telemetry` | house → twin | firing, flow temperature, gas input (kW), gas meter (m³), boiler electricity |
| `house/outdoor/telemetry` | house → twin | outdoor temperature, humidity, solar irradiance |
| `house/network/flows` | router → twin | last minute's connections: src, dst, port, bytes, allow/deny + reason |
| `devices/<id>/state` | device → twin | power + device-specific state, every minute and after each command |
| `devices/<id>/event` | device → twin | events as they happen |
| `devices/<id>/set` | twin → device | `{action, …}` e.g. `brew`, `unlock`, `open`, `privacy_on` |
| `house/<room>/cmd` | twin → house | `{hvac_mode: off\|heat, setpoint}` |
| `house/<room>/state` | house → twin | thermostat acknowledgement |
| `house/status` | house → all | `{online}`, retained, with a last will |
| `sim/status` | house → all | simulation speed + injected faults (ground truth), retained |
| `sim/control/speed` | dashboard → house | `{speed}` |
| `sim/control/scenario` | dashboard → house | inject or clear hidden faults (`window_open`, `radiator_air`) |

## Project layout

```
backend/app/
  house.py     the duplex: rooms on two floors, radiators, outdoor spaces, routines
  devices.py   the device catalogue and how each device behaves (power, state, traffic)
  network.py   zones, firewall policy, security controls
  thermal.py   shared physics: RC heat balance, slabs/roof/ground, radiators, TRVs, boiler
  weather.py   outdoor temperature / sun / humidity (baseline = the twin's "forecast")
  bus.py       transport: InMemoryBus and MqttBus (paho-mqtt), same interface
  physical.py  ground-truth house: physics, devices, router log, fault injection
  house_node.py  the house as a standalone MQTT node (sim clock, control topics)
  twin.py      the digital twin: observer, detection + diagnosis, device registry, network view, forecast
  main.py      twin service: FastAPI REST API + WebSocket stream
frontend/src/
  components/  FloorPlan (SVG, two floors, device icons), RoomPanel, DevicePanel, DevicesView,
               NetworkView, Charts, AlertsPanel, ScenarioLab, Header
  useTwin.ts   WebSocket state hook
```

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/house` | rooms, floors, device catalogue, network description |
| GET | `/api/state` | latest twin snapshot (rooms, devices, network, alerts) |
| GET | `/api/history` | per-minute room history (last 24 h) |
| GET | `/api/devices` | device catalogue + latest states |
| POST | `/api/devices/{id}` | `{action}`: command a device (only actions its kind accepts) |
| GET | `/api/network` | zones, policy matrix, controls + live traffic |
| POST | `/api/rooms/{id}/hvac` | `{hvac_mode, setpoint}`: command a thermostat |
| GET | `/api/forecast?room=&hvac_mode=&setpoint=` | baseline + what-if forecast |
| POST | `/api/scenario` | inject or clear hidden faults |
| POST | `/api/sim/speed` | 0 (pause), 1, 10, 60, 300, 900 × real time |
| WS | `/ws` | init + live updates every 0.5 s |

## Roadmap

1. ~~House, devices and network zones~~ (this version)
2. **Security:** Mosquitto with TLS, per-device accounts and ACLs, signed commands, encrypted recordings,
   attack simulation (a compromised smart plug scanning the network, a camera trying to phone home) and an
   intrusion detector in the twin.
3. **3D prototype** of the duplex (Three.js) driven by the same live data.
4. **Local AI in the garage:** an offline LLM on the AI server that answers questions about the house and
   proposes actions through the twin.
