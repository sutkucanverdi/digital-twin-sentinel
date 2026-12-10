# Smart Home Digital Twin

A live digital twin of a 6-room house. A physics-based simulation plays the part of the real building
and its IoT sensors. The twin mirrors the house from sensor data alone, detects hidden faults, forecasts
temperatures and energy, and sends HVAC commands back, so it works in both directions.

No hardware needed: everything runs on a laptop.

```
 ┌──────────────────┐          ┌────────────────┐          ┌──────────────────────┐  WebSocket  ┌─────────────┐
 │  House node      │ ───────▶ │  MQTT broker   │ ───────▶ │  Twin service        │ ──────────▶ │  Dashboard  │
 │  physics sim,    │ telemetry│  (Mosquitto)   │          │  RC model + observer │             │  React+SVG  │
 │  noisy sensors,  │          │                │          │  anomaly detection   │             │  what-if UI │
 │  hidden faults   │ ◀─────── │                │ ◀─────── │  forecasting, API    │ ◀────────── │             │
 └──────────────────┘ commands └────────────────┘          └──────────────────────┘    REST     └─────────────┘
       process 1                   container                     process 2
```

## What it does

- **Real IoT messaging.** The house and the twin are separate processes that share nothing but MQTT
  topics on a Mosquitto broker. Sensor readings flow in, and thermostat commands flow back. The house
  announces itself with a retained status message and a *last will*, so the twin knows when the house
  goes offline. If the house restarts, the twin re-initialises cleanly.
- **State estimation.** Each room runs a Luenberger observer over a lumped RC thermal model. It estimates
  the temperature and the *unexplained heat flow*: the watts the model cannot account for.
- **Fault detection.** If the unexplained heat flow stays beyond ±350 W for 10 minutes, the twin raises an
  alert. In the Scenario Lab you can secretly open a window or degrade a heat pump. The twin is never told,
  and it catches these faults in about 15–30 simulated minutes.
- **Forecast and what-if.** The twin runs its model 3 hours ahead. Move a setpoint slider to preview the
  result (time to reach the setpoint, extra kWh) before applying it to the house.
- **Realistic physics.** Heat flows through walls, windows, infiltration and shared interior walls. The
  model includes solar gains by window orientation, occupancy schedules, appliance and stove loads,
  moisture from people, showers and cooking, heat pump COP, and random weather.
- **An honest model gap.** The twin's parameters are deliberately off from the truth (thermal mass +8%,
  envelope −7%, and so on), and it only knows *whether* a room is occupied, not how many people are in it,
  just like with a real building.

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

The tests run the house headless for days of simulated time. They check that the twin raises no false
alarms over 48 h (across several random seeds), tracks the true temperature, detects a hidden open window
and a degraded heat pump, drives the house over the control topics, recovers from a house restart, and
that the what-if forecast responds sensibly. If a broker is reachable on `localhost:1883`, they also do a
full round trip through it; otherwise that test is skipped.

## MQTT topics

| Topic | Direction | Payload |
|---|---|---|
| `house/<room>/telemetry` | house → twin | temperature, humidity, occupancy, HVAC state and power (every simulated minute) |
| `house/outdoor/telemetry` | house → twin | outdoor temperature, humidity, solar irradiance |
| `house/<room>/cmd` | twin → house | `{hvac_mode, setpoint}` |
| `house/<room>/state` | house → twin | thermostat acknowledgement |
| `house/status` | house → all | `{online}`, retained, with a last will |
| `sim/status` | house → all | simulation speed + injected faults (ground truth), retained |
| `sim/control/speed` | dashboard → house | `{speed}` |
| `sim/control/scenario` | dashboard → house | inject or clear hidden faults |

## Project layout

```
backend/app/
  house.py     building geometry, equipment, occupancy schedules
  thermal.py   shared physics: RC heat balance, HVAC controller, psychrometrics
  weather.py   outdoor temperature / sun / humidity (baseline = the twin's "forecast")
  bus.py       transport: InMemoryBus and MqttBus (paho-mqtt), same interface
  physical.py  ground-truth house + IoT gateway, fault injection
  house_node.py  the house as a standalone MQTT node (sim clock, control topics)
  twin.py      the digital twin: observer, anomaly detection, forecasting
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

- Swap one simulated room for a real ESP32 + DHT22 sensor publishing to the same topics.
- Broker authentication and TLS.
- Persist time series (SQLite / InfluxDB).
- Online parameter calibration: let the twin learn its own thermal parameters.
- Model-predictive control: pre-heat using the forecast and electricity prices.
- 3D view (Three.js).
