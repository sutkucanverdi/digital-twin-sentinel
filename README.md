# Smart Home Digital Twin

A live digital twin of a typical Turkish **2+1 flat** (two bedrooms + living room, ~94 m², middle floor),
heated by a gas combi boiler (*kombi*) with a radiator and a smart thermostatic valve (TRV) in every room.
A physics-based simulation plays the part of the real flat and its smart-home sensors. The twin mirrors
the flat from sensor data alone, detects and **diagnoses** hidden faults, forecasts temperatures and gas
use, and sends thermostat commands back, so it works in both directions.

No hardware needed: everything runs on a laptop.

```
 ┌──────────────────┐          ┌────────────────┐          ┌──────────────────────┐  WebSocket  ┌─────────────┐
 │  Flat node       │ ───────▶ │  MQTT broker   │ ───────▶ │  Twin service        │ ──────────▶ │  Dashboard  │
 │  physics sim,    │ telemetry│  (Mosquitto)   │          │  RC model + observer │             │  React+SVG  │
 │  sensors, TRVs,  │          │                │          │  fault detection +   │             │  what-if UI │
 │  gas meter       │ ◀─────── │                │ ◀─────── │  diagnosis, forecast │ ◀────────── │             │
 └──────────────────┘ commands └────────────────┘          └──────────────────────┘    REST     └─────────────┘
       process 1                   container                     process 2
```

```
        N
 ┌──────────┬──────┬────────┐
 │ Bedroom  │ Bath │ Kids'  │
 ├──────────┴──────┴────────┤◀ entrance
 │          Hall            │
 ├─────────────┬────────────┤
 │ Living Room │  Kitchen   │
 └─────────────┴────────────┘
 │   Balcony   │
```

## What it does

- **Real IoT messaging.** The flat and the twin are separate processes that share nothing but MQTT
  topics on a Mosquitto broker. Room sensors, TRV valve positions, smart plugs and the boiler's gas meter
  flow in; thermostat commands flow back. The flat announces itself with a retained status message and a
  *last will*, so the twin knows when it goes offline. If the flat restarts, the twin re-initialises cleanly.
- **State estimation.** Each room runs a Luenberger observer over a lumped RC thermal model. It estimates
  the temperature and the *unexplained heat flow*: the watts the model cannot account for.
- **Two fault detectors.**
  - *Absolute:* the unexplained heat flow stays beyond ±350 W for 10 minutes (e.g. an open window).
  - *Efficiency:* while a TRV is open, the room gets less than 55% of the heat its radiator should
    deliver (EN 442 radiator curve × valve position × water temperature). This one catches faults in small
    rooms whose heat demand is too low for the absolute detector.
- **Diagnosis, not just an alarm.** An air-locked radiator can at most withhold its own output. An open
  window loses *more* than the whole radiator can give and lets dry outdoor air in. The twin uses both
  facts to label each alert. It ignores humidity drops right after a shower or cooking, when steam is just
  clearing.
- **Forecast and what-if.** The twin runs its model 3 hours ahead, including the faults it has learned
  about. Move a setpoint slider to preview the result (time to reach the setpoint, extra gas in m³) before
  applying it to the flat.
- **Realistic physics.** Heat flows through walls, windows, infiltration, shared interior walls, the slabs
  to the flats above and below, and the unheated stairwell. The model includes a weather-compensated boiler
  flow temperature, solar gains by window orientation, a family-of-three occupancy schedule, appliance and
  stove loads, moisture from people, showers and cooking, and random weather.
- **An honest model gap.** The twin's parameters are deliberately off from the truth (thermal mass +8%,
  envelope −7%, radiators +5%, and so on), and it only knows *whether* a room is occupied, not how many
  people are in it, just like with a real building.

### Detection results

Simulated by the test suite and a sweep over four times of day (06:00 start, faults injected 2, 8, 14 and
20 h later):

| Fault | Rooms | Detected | Diagnosis |
|---|---|---|---|
| Window / door left open | all 6 | 12–21 min | correct in every room with a window; the windowless hall reports "front door open?" |
| Air in radiator | 5 of 6 | 18–60 min (up to ~3 h on mild afternoons, when little heat is needed) | correct in all 20 runs |
| False alarms | 48 h × 4 random seeds | none | – |

A radiator fault in the **hall** goes undetected: the hall is warmed by the rooms around it, so its radiator
barely runs and a fault there has no measurable effect. That is a physical limit, not a bug.

## Run it

### Option A: everything in Docker (broker + house + twin)

```powershell
docker compose up --build
```

Open http://localhost:8000. Watch the raw traffic with:

```powershell
docker compose exec broker mosquitto_sub -t "house/#" -v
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

Try stopping the house process: the dashboard shows *house offline*. Start it again and the twin picks
it back up.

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

The tests run the flat headless for days of simulated time. They check that the twin raises no false
alarms over 48 h (across several random seeds), tracks the true temperature, detects **and correctly
diagnoses** an open window and an air-locked radiator in every room, drives the flat over the control
topics, recovers from a restart, and that the what-if forecast and the gas accounting respond sensibly. If a broker is reachable on `localhost:1883`, they also do a
full round trip through it; otherwise that test is skipped.

## MQTT topics

| Topic | Direction | Payload |
|---|---|---|
| `house/<room>/telemetry` | flat → twin | temperature, humidity, occupancy, TRV setpoint and valve %, smart-plug power (every simulated minute) |
| `house/boiler/telemetry` | flat → twin | firing, flow temperature, gas input (kW), gas meter (m³), boiler electricity |
| `house/outdoor/telemetry` | house → twin | outdoor temperature, humidity, solar irradiance |
| `house/<room>/cmd` | twin → flat | `{hvac_mode: off\|heat, setpoint}` |
| `house/<room>/state` | house → twin | thermostat acknowledgement |
| `house/status` | house → all | `{online}`, retained, with a last will |
| `sim/status` | house → all | simulation speed + injected faults (ground truth), retained |
| `sim/control/speed` | dashboard → house | `{speed}` |
| `sim/control/scenario` | dashboard → flat | inject or clear hidden faults (`window_open`, `radiator_air`) |

## Project layout

```
backend/app/
  house.py     the 2+1 flat: geometry, radiators, occupancy schedules
  thermal.py   shared physics: RC heat balance, radiators, TRVs, boiler, psychrometrics
  weather.py   outdoor temperature / sun / humidity (baseline = the twin's "forecast")
  bus.py       transport: InMemoryBus and MqttBus (paho-mqtt), same interface
  physical.py  ground-truth house + IoT gateway, fault injection
  house_node.py  the house as a standalone MQTT node (sim clock, control topics)
  twin.py      the digital twin: observer, fault detection + diagnosis, forecasting
  main.py      twin service: FastAPI REST API + WebSocket stream
frontend/src/
  components/  FloorPlan (SVG), RoomPanel, Charts, AlertsPanel, ScenarioLab, Header
  useTwin.ts   WebSocket state hook
```

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/house` | rooms and floor-plan geometry |
| GET | `/api/state` | latest twin snapshot |
| GET | `/api/history` | per-minute history (last 24 h) |
| POST | `/api/rooms/{id}/hvac` | `{hvac_mode, setpoint}`: command the real house |
| GET | `/api/forecast?room=&hvac_mode=&setpoint=` | baseline + what-if forecast |
| POST | `/api/scenario` | inject or clear hidden faults (published to `sim/control/scenario`) |
| POST | `/api/sim/speed` | 0 (pause), 1, 10, 60, 300, 900 × real time (published to `sim/control/speed`) |
| WS | `/ws` | init + live updates every 0.5 s |

## Roadmap

- Swap one simulated room for a real ESP32 + DHT22/BME280 sensor publishing to the same topics.
- Load a real floor plan (the layout lives in `house.py`).
- Broker authentication and TLS.
- Persist time series (SQLite / InfluxDB).
- Online parameter calibration: let the twin learn its own thermal parameters.
- Model-predictive control: pre-heat using the forecast and electricity prices.
- 3D view (Three.js).
