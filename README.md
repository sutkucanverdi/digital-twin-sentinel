# Smart Home Digital Twin

A live digital twin of a 6-room house. A physics-based simulation plays the part of the real building
and its IoT sensors. The twin mirrors the house from sensor data alone, detects hidden faults, forecasts
temperatures and energy, and sends HVAC commands back, so it works in both directions.

No hardware needed: everything runs on a laptop.

```
 ┌──────────────────────┐   house/<room>/telemetry   ┌────────────────────────┐   WebSocket   ┌────────────────┐
 │  Physical house      │ ─────────────────────────▶ │  Digital twin          │ ────────────▶ │  Dashboard     │
 │  (ground truth sim)  │                            │  RC model + observer   │               │  React + SVG   │
 │  noisy sensors,      │ ◀───────────────────────── │  anomaly detection     │ ◀──────────── │  what-if UI    │
 │  hidden faults       │      house/<room>/cmd      │  forecasting           │    REST       │                │
 └──────────────────────┘                            └────────────────────────┘               └────────────────┘
```

## What it does

- **Two-way twin.** Sensor readings flow in over an MQTT-style topic bus. Thermostat commands flow back
  and the simulated house reacts.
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

Requirements: Python 3.11+ and Node 18+.

```powershell
# backend
cd backend
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt

# frontend (build once; the backend serves it)
cd ..\frontend
npm install
npm run build

# start
cd ..\backend
.\.venv\Scripts\python -m uvicorn app.main:app --port 8000
```

Open http://localhost:8000.

For frontend development with hot reload, keep the backend running and use `npm run dev` in `frontend/`
(http://localhost:5173, which proxies `/api` and `/ws` to the backend).

### Tests

```powershell
cd backend
.\.venv\Scripts\python -m pytest -q
```

The tests run the house headless for days of simulated time. They check that the twin raises no false
alarms over 48 h (across several random seeds), tracks the true temperature, detects a hidden open window
and a degraded heat pump, round-trips commands over the bus, and that the what-if forecast responds
sensibly.

## Project layout

```
backend/app/
  house.py     building geometry, equipment, occupancy schedules
  thermal.py   shared physics: RC heat balance, HVAC controller, psychrometrics
  weather.py   outdoor temperature / sun / humidity (baseline = the twin's "forecast")
  bus.py       in-process pub/sub with MQTT topic semantics
  physical.py  ground-truth house + IoT gateway, fault injection
  twin.py      the digital twin: observer, anomaly detection, forecasting
  main.py      FastAPI: simulation clock, REST API, WebSocket stream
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
| POST | `/api/scenario` | inject or clear hidden faults |
| POST | `/api/sim/speed` | 0 (pause), 1, 10, 60, 300, 900 × real time |
| WS | `/ws` | init + live updates every 0.5 s |

## Roadmap

- Replace the in-process bus with a real MQTT broker (Mosquitto), then swap one simulated room for an
  ESP32 + DHT22 sensor.
- Persist time series (SQLite / InfluxDB).
- Online parameter calibration: let the twin learn its own thermal parameters.
- Model-predictive control: pre-heat using the forecast and electricity prices.
- 3D view (Three.js).
