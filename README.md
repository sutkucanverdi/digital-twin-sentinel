# Digital Twin Sentinel

**A security-first, cyber-physical digital twin of a smart home, with a live 3D interface.**
A simulated house (physics, 49 devices, a segmented network) talks to a twin over TLS MQTT; the twin
mirrors it, finds hidden faults, checks every connection, catches attacks, and shows it all in a 3D model
you can click through. Everything runs locally, with no hardware and no cloud services.

![Smart Home mode: the duplex as a live 3D model](docs/screenshots/smart-home.jpg)

| Network & Security | Scenario Lab |
|---|---|
| ![Every connection flows through the firewall shield; a compromised TV's port scan in red](docs/screenshots/network-security.jpg) | ![An attack in progress with the triggered / defence / detected story strip](docs/screenshots/scenario-lab.jpg) |

![A room's live panel: sensor vs. twin estimate, TRV, forecast and the unexplained heat flow](docs/screenshots/room-panel.jpg)

**Highlights**

- **Cyber-physical twin:** RC thermal model + Luenberger observers detect and *diagnose* open windows and
  air-locked radiators in every room (13–30 min), with zero false alarms over 48 h × 3 seeds.
- **Secured like a real house:** TLS 1.3-only MQTT, 29 per-device broker accounts with least-privilege
  ACLs, HMAC-signed commands with replay protection for the lock and garage door, encrypted camera
  recordings at rest (AES-256-GCM envelope encryption), and a MUD-style intrusion detector.
- **Attack lab:** six scenarios (port scan, camera phoning home, data exfiltration, rogue device, lateral
  movement, replayed unlock); all detected in the first simulated minute, the door never opens.
- **3D interface:** React Three Fiber model of the duplex with three work modes, live data flows through a
  firewall shield, animated devices, and a step-by-step attack story; tuned to draw a frame in 6–7 ms on an
  integrated laptop GPU.
- **Tested:** 60 backend tests, including runs against the real TLS broker.

**Stack:** Python 3.13 · FastAPI · WebSocket · paho-mqtt · Mosquitto (TLS) · cryptography · pure-Python
physics · React 19 · TypeScript · Vite · three.js · React Three Fiber · drei · Docker Compose.

## The house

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

**The interface is the house itself:** a 3D cutaway scale model in the browser. Rooms glow with their
state, radiators warm up, lights switch on, people move between rooms, and every network connection flows
through the firewall as a stream of light. The house is also **secured like a real one should be**: TLS-only
MQTT, one broker account per device with least-privilege topic ACLs, signed commands for the lock and
garage door, and an intrusion detector in the twin. A Scenario Lab lets you attack it.

No hardware needed: everything runs on a laptop.

```
 ┌──────────────────┐ TLS 1.3  ┌────────────────┐ TLS 1.3  ┌──────────────────────┐  WebSocket  ┌──────────────┐
 │  House node      │ ───────▶ │  MQTT broker   │ ───────▶ │  Twin service        │ ──────────▶ │  3D house    │
 │  physics sim,    │ one login│  (Mosquitto)   │          │  RC model + observer │             │  (Three.js)  │
 │  49 devices,     │ per      │  29 accounts,  │          │  device registry,    │             │  live flows, │
 │  router log,     │ device   │  topic ACL     │          │  firewall check, IDS │             │  panels,     │
 │  attacker        │ ◀─────── │                │ ◀─────── │  signs commands      │ ◀────────── │  attack lab  │
 └──────────────────┘ commands └────────────────┘          └──────────────────────┘    REST     └──────────────┘
       container                   container                     container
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

## The interface

The whole UI is the house: a React Three Fiber model of the duplex with glass exterior walls, low-poly
furniture, a garden and roof terrace, real floor materials and image-based light, and floating glass
panels around it. Three work modes keep it uncluttered:

- **Smart Home:** the physical house. Room states, overlays, people, lights, the car, the coffee
  machine steaming, the robot vacuum cleaning, the EV charging.
- **Network & Security:** a darker blueprint view. Every connection is a curved arc from the device
  through the firewall shield over the router; filter by zone, by device or "blocked only"; open the policy,
  the intrusion detector's findings and the ACL explorer.
- **Scenario Lab:** inject a fault or start an attack. A three-step story strip follows it: *triggered →
  defence → twin detects*, with the time it took, and the camera flies to the device involved.

- **Ground floor, upper floor, or both** (exploded view). Click a room or a device: the camera flies to it
  and a panel opens with its live data, charts, forecast and controls.
- **Live state in the model:** overlays for temperature, humidity, power and the twin's model residual;
  rooms with an alert pulse; radiators glow with their valve; lights, people, the car and the garage door
  follow the simulation; the sun moves with the simulated clock.
- **Data flows:** the router's connection log is animated as particles: device → firewall → destination
  or the internet. Blocked connections stop at the firewall in red; traffic from a device under attack
  turns red; an unknown device appears at the front door.
- **Scenario Lab:** break the house (open a window, air-lock a radiator) or attack it (six scenarios),
  then watch the twin work it out.

Built to be picked up without a manual:

- **First visit:** a short welcome card explains the three modes, and a five-step tour points at the real
  controls. The **?** button in the top bar brings both back.
- **Plain words first:** every panel opens with one status line ("All good — 20.2 °C, heating to 21 °C",
  "Port scan from a device — the firewall blocked 40 connections"), three key numbers, and the details in
  sections that fold away. Every toolbar control has a tooltip in plain language.
- **Readable pins:** device pins carry an icon and a state ring; hovering one shows what the device is
  doing. Pins that would overlap group into one numbered pin, and pins step aside from room labels.
- **Keyboard:** `1` `2` `3` switch modes, `G` `U` `B` pick a floor, `Space` pauses the simulation,
  `Esc` closes a panel, `?` opens the guide.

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

### Security

- **TLS 1.3 only.** `app.security_setup` creates a private CA and the broker's certificate (EC P-256). The
  broker listens on 8883 only and refuses anonymous clients; clients verify the broker's name.
- **One broker account per device.** Every Wi-Fi device logs in with its own password; non-IP devices go
  through their gateway's account (Zigbee coordinator, router, boiler gateway, weather station). 29
  accounts. The house node really opens one TLS connection per account.
- **Least-privilege topic ACL.** A device may publish only its own `state`/`event` topics and read only its
  own `set` topic; only the twin may send commands and only the house may publish readings. The same ACL
  is rendered for Mosquitto and enforced by the in-memory bus, and tests prove e.g. that the robot vacuum
  can neither command nor even see the lock's commands, against the real broker as well.
- **Signed commands.** The lock and the garage door accept only commands with an HMAC-SHA256 signature
  (per-device key) and an increasing counter, so a captured command cannot be replayed and a forged one
  is refused. Refusals are reported to the twin.
- **Intrusion detection** (`app.ids`). Each device kind has a behaviour profile in the spirit of MUD
  (RFC 8520): which destinations and ports it needs and how much it may upload. Every connection the router
  logs is checked against it. Findings become alerts that clear once the device is quiet again.
- **Encrypted recordings at rest** (`app.recordings`). Every camera clip is sealed on the NAS with
  AES-256-GCM under its own random data key; the data key is wrapped with the NAS master key (envelope
  encryption), and the camera and time are bound to the clip as associated data. Tampering, relabelling a
  clip or the wrong master key all fail the tag check. The twin raises an alert if anything is ever stored
  in plain text.
- **Secrets stay local.** Everything is generated into `./secrets` (git-ignored) and kept across restarts.

### Attack scenarios

| Scenario | What the attacker does | What stops / catches it | Detected |
|---|---|---|---|
| Compromised TV scans the network | probes every host for SSH, SMB, RTSP, MQTT, web | firewall blocks; IDS: *port scan* | 1st minute |
| Camera phones home | doorbell camera tries an unknown server | firewall (cameras have no internet); IDS: *camera → internet* | 1st minute |
| Vacuum uploads data | ~2 Mbps over HTTPS to a non-vendor server | **firewall allows it** (HTTPS to the internet); IDS: *unexpected destination* + *exfiltration* | 1st minute |
| Unknown device joins the IoT Wi-Fi | guesses MQTT logins on the hub | broker auth; IDS: *unknown device* | 1st minute |
| Vacuum attacks the lock | connects to the lock and the laptop, publishes `unlock` on the lock's topic with its own account | client isolation, broker ACL; IDS: *blocked attempts* | 1st minute |
| Replayed unlock | replays a captured signed `unlock` (or forges one) | lock refuses (counter / signature); twin: *forged command* | 1st minute |

In every scenario the door stays locked. Over 48 simulated hours × 3 seeds of normal life the detector
raises nothing.

### Detection results

From the test suite and a sweep at different times of day:

| Fault | Rooms | Detected | Diagnosis |
|---|---|---|---|
| Window / door left open | all 12 heated rooms | 13–19 min | correct in every room |
| Open garage (no radiator) | garage | ~18 min | flagged as unexplained heat loss |
| Air in radiator | all 12 heated rooms | 14–30 min at night | correct in every room |
| False alarms | 48 h × 3 random seeds (EV charging, cooking, showers, 4 people) | none | – |
| Network policy violations on a normal day | 24 h, ~80 000 connections | none | – |
| Intrusion-detector false alarms | 48 h × 3 seeds | none | – |

## Run it

### Option A: everything in Docker (secrets + secured broker + house + twin)

```powershell
docker compose up --build
```

The first run creates `./secrets` (CA, broker certificate, account passwords, signing keys, ACL). Open
http://localhost:8000. Watch the traffic as the twin sees it, over TLS with the twin's account:

```powershell
$pw = (Get-Content secrets\mqtt_accounts.json | ConvertFrom-Json).mqtt.twin
docker compose exec broker mosquitto_sub -h localhost -p 8883 --cafile /tmp/mosq/ca.crt -u twin -P $pw -t "house/#" -v
```

Rotate every secret with `docker compose run --rm secrets python -m app.security_setup --out /secrets --force`,
then `docker compose up -d --force-recreate`.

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

# 1) secrets + the secured broker
docker compose up -d broker

# 2) the house (terminal 1)
cd backend
$env:MQTT_PORT = "8883"; $env:MQTT_CA = "..\secrets\certs\ca.crt"; $env:MQTT_SECRETS = "..\secrets\mqtt_accounts.json"
.\.venv\Scripts\python -m app.house_node --host localhost

# 3) the twin service (terminal 2), same three variables
cd backend
$env:MQTT_PORT = "8883"; $env:MQTT_CA = "..\secrets\certs\ca.crt"; $env:MQTT_SECRETS = "..\secrets\mqtt_accounts.json"
$env:TWIN_TRANSPORT = "mqtt"
.\.venv\Scripts\python -m uvicorn app.main:app --port 8000
```

Stop the house process and the dashboard shows *house offline*. Start it again and the twin picks it back up.

### Option C: single process, no broker

```powershell
cd backend
.\.venv\Scripts\python -m uvicorn app.main:app --port 8000
```

Here the house runs inside the twin service on an in-memory bus, using the same topics, the same ACL and
the same signed commands. (`mosquitto/mosquitto.dev.conf` is a plain, anonymous broker for quick
experiments; never expose it.)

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
inside the network policy, and control over the bus. The security tests check the ACL (least privilege,
and that the house and twin need nothing outside it), signatures (tampering, replay, wrong key, wrong
device), the secrets generator (the certificate chains to the CA and names the broker), and that each of the
six attacks is detected, keeps the door locked and clears afterwards. With the Docker stack running they
also test the real broker: plain MQTT, wrong passwords and anonymous logins are refused, and the vacuum's
account can neither publish nor read the lock's commands.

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
| `sim/control/scenario` | dashboard → house | inject or clear hidden faults (`window_open`, `radiator_air`) and start/stop attacks |

Each topic can be written only by its owner's account (see `ACL` in `backend/app/security.py`). Commands to
the lock and garage door carry `ctr` and `sig` fields.

## Project layout

```
backend/app/
  house.py     the duplex: rooms on two floors, radiators, outdoor spaces, routines
  devices.py   the device catalogue and how each device behaves (power, state, traffic)
  network.py   zones, firewall policy, security controls
  security.py  MQTT accounts, topic ACL, signed commands
  security_setup.py  creates the CA, broker certificate, passwords, signing keys, NAS key, ACL
  recordings.py  encrypted camera recordings at rest (envelope encryption)
  ids.py       intrusion detection: per-device behaviour profiles
  thermal.py   shared physics: RC heat balance, slabs/roof/ground, radiators, TRVs, boiler
  weather.py   outdoor temperature / sun / humidity (baseline = the twin's "forecast")
  bus.py       transport: InMemoryBus (with ACL), MqttBus (TLS + login), IdentityBus (one login per device)
  physical.py  ground-truth house: physics, devices, router log, fault and attack injection
  house_node.py  the house as a standalone MQTT node (sim clock, control topics)
  twin.py      the digital twin: observer, detection + diagnosis, device registry, network view, IDS, forecast
  main.py      twin service: FastAPI REST API + WebSocket stream
frontend/src/
  three/       House3D (scene, camera, floors, rooms, pins, mode tones), Furniture + models (GLB),
               Flows (curved traffic arcs), Firewall (shield), materials (PBR floors), mergeStatic
               (static geometry batching), geometry, placement, PerfProbe (frame-cost probe)
  components/  Header (modes), StoryBar, Legend, RoomPanel, DevicePanel, DevicesView, NetworkView
               (+ intrusion detection, ACL explorer), Charts, AlertsPanel, ScenarioLab
frontend/public/  CC0 models, textures and HDRI (sources in ASSETS.md)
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
| GET | `/api/security` | accounts, ACL, signed devices, transport + live IDS findings |
| POST | `/api/rooms/{id}/hvac` | `{hvac_mode, setpoint}`: command a thermostat |
| GET | `/api/forecast?room=&hvac_mode=&setpoint=` | baseline + what-if forecast |
| POST | `/api/scenario` | inject or clear hidden faults, start or stop attacks |
| POST | `/api/sim/speed` | 0 (pause), 1, 10, 60, 300, 900 × real time |
| WS | `/ws` | init + live updates every 0.5 s |

## Performance

The 3D view is built to stay smooth on ordinary laptops. Static furniture, walls and garden are merged by
material at load, shadows are re-rendered only when something that casts one moves, room lights are faked
with additive light pools instead of real point lights, labels are memoised, and the pixel ratio adapts to
the GPU. Frame cost measured on an integrated Intel UHD GPU at 1600×1000:

| | Before | After |
|---|---|---|
| Draw calls | 472 | ~130 |
| Smart Home | 11.1 ms | ~6.3 ms |
| Network & Security | 14.0 ms | ~7.0 ms |

"Before" is the box-furniture model without textures; "after" already includes the textured floors, the
image-based light, the 3D models and the device animations.

Add `?fps` to the URL for a live frame-rate meter; in development, `await window.__twinPerf(40)` in the
console returns the frame cost, draw calls and shadow casters.

## Roadmap

1. ~~House, devices and network zones~~
2. ~~The 3D house as the interface~~
3. ~~Security: TLS, per-device accounts and ACLs, signed commands, attack simulation, intrusion detection~~
4. ~~Three work modes, attack story, curved flows and firewall shield, 3D models, textures, image-based
   light, live device animations~~
5. ~~Encrypted recordings at rest on the NAS~~
6. **Real homes:** a Home Assistant adapter, the house described in a config file, self-calibration of the
   thermal model from the first weeks of data, and real router / DNS logs (OpenWrt, pfSense, Pi-hole) for
   the intrusion detector.
7. **Local AI in the garage:** an offline LLM on the AI server that answers questions about the house and
   proposes actions through the twin.

## Credits

3D models: [Kenney](https://kenney.nl) (Furniture Kit, Car Kit, Nature Kit). Textures and HDRI:
[Poly Haven](https://polyhaven.com). All CC0; details in `frontend/public/ASSETS.md`.

## License

The code is released under the [MIT License](LICENSE). The third-party models, textures and HDRI keep
their own CC0 license (see `frontend/public/ASSETS.md`).
