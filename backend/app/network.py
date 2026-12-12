"""The home network: zones, the firewall policy between them, and the traffic.

The design follows a simple rule: nothing that runs vendor firmware sits on the
same network as the family's laptops and phones, and cameras never reach the
internet.

  main     family phones, laptops, the gaming PC (WPA3 SSID "Home")
  iot      smart plugs, appliances, lock, garage door ... on a separate SSID.
           On a router with a guest network this is the *guest* SSID with client
           isolation on; on one without, a second router fed by an Ethernet cable
           from the main one makes the same split (see ``IOT_ISOLATION``).
  cameras  its own VLAN/SSID, no internet at all; only the NAS pulls the streams
  servers  the garage rack: home hub (MQTT + twin), NAS, local AI server
  infra    router and mesh access points, managed from the admin laptop only
  guest    visitors: internet only

The router is the enforcement point. In the simulation it applies ``POLICY`` to
every connection and logs it; the twin reads that log and checks it against the
same policy and against what each device is for (see ``ids``).
"""
from __future__ import annotations

from dataclasses import dataclass

IOT_ISOLATION = {
    "mode": "guest_ssid",  # or "second_router"
    "options": {
        "guest_ssid": "the router's guest network with client (AP) isolation: IoT devices reach the "
                      "internet and the hub, never each other or the home network",
        "second_router": "a second router behind the main one (WAN port fed by Ethernet); the IoT "
                         "network lives behind it, so the home network is unreachable from it",
    },
}

ZONES = [
    {"id": "main", "name": "Home", "ssid": "Home", "vlan": 10, "security": "WPA3-Personal",
     "purpose": "family phones, laptops, gaming PC"},
    {"id": "iot", "name": "IoT", "ssid": "Home-IoT", "vlan": 20, "security": "WPA2/WPA3 + client isolation",
     "purpose": "appliances and smart devices (guest SSID or second router)"},
    {"id": "cameras", "name": "Cameras", "ssid": "Home-Cam", "vlan": 30, "security": "WPA3, hidden, no internet",
     "purpose": "security cameras, local only"},
    {"id": "servers", "name": "Servers", "ssid": None, "vlan": 40, "security": "wired only",
     "purpose": "garage rack: hub, NAS, local AI"},
    {"id": "infra", "name": "Infrastructure", "ssid": None, "vlan": 99, "security": "management VLAN",
     "purpose": "router, mesh access points"},
    {"id": "guest", "name": "Guests", "ssid": "Home-Guest", "vlan": 50, "security": "WPA3 + client isolation",
     "purpose": "visitors: internet only"},
]
ZONE_IDS = [z["id"] for z in ZONES]
ISOLATED_ZONES = ("iot", "cameras", "guest")  # devices in these zones cannot see each other

# Well-known service ports used in the simulation
PORTS = {"https": 443, "mqtt": 1883, "mqtts": 8883, "rtsp": 554, "smb": 445, "ssh": 22, "dns": 53,
         "ntp": 123, "ollama": 11434, "dashboard": 8000}


@dataclass(frozen=True)
class Rule:
    src: str  # zone
    dst: str  # zone or "wan"
    ports: tuple[int, ...] | None  # None = any
    note: str
    to_devices: tuple[str, ...] | None = None  # restrict to these destination devices
    from_devices: tuple[str, ...] | None = None  # restrict to these source devices
    cloud_only: bool = False  # only devices whose vendor app needs the cloud


P = PORTS
POLICY: list[Rule] = [
    Rule("main", "wan", None, "family devices browse the internet"),
    Rule("main", "servers", (P["https"], P["dashboard"]), "dashboard on the hub",
         to_devices=("home_hub",)),
    Rule("main", "servers", (P["smb"],), "files and camera recordings on the NAS", to_devices=("nas",)),
    Rule("main", "servers", (P["ollama"],), "local AI assistant", to_devices=("ai_server",)),
    Rule("main", "servers", (P["ssh"],), "admin SSH (keys only) from the admin laptop",
         from_devices=("laptop",)),
    Rule("main", "infra", (P["https"],), "router admin page from the admin laptop", from_devices=("laptop",)),
    Rule("iot", "servers", (P["mqtt"], P["mqtts"]), "devices talk to the home hub only", to_devices=("home_hub",)),
    Rule("iot", "wan", (P["https"], P["ntp"]), "vendor cloud, only for devices that need it", cloud_only=True),
    Rule("cameras", "servers", (P["mqtt"], P["mqtts"]), "motion events to the hub", to_devices=("home_hub",)),
    Rule("servers", "cameras", (P["rtsp"],), "NAS records the camera streams", from_devices=("nas",)),
    Rule("servers", "wan", (P["https"], P["ntp"]), "updates for the hub and NAS (the AI server stays offline)",
         from_devices=("home_hub", "nas")),
    Rule("servers", "servers", None, "the rack talks to itself"),
    Rule("guest", "wan", None, "visitors get internet only"),
    Rule("infra", "wan", (P["https"], P["dns"], P["ntp"]), "firmware updates, DNS, time"),
]
# Everything not allowed above is denied, including: iot <-> iot (client isolation),
# iot/cameras/guest -> main, cameras -> wan, wan -> anything (no port forwarding;
# remote access goes through a WireGuard VPN into the main zone).
SECURITY_CONTROLS = [
    {"id": "segmentation", "name": "Network segmentation (6 zones)", "status": "simulated",
     "detail": "IoT, cameras, servers and guests are separated from the family network."},
    {"id": "firewall", "name": "Default-deny firewall between zones", "status": "simulated",
     "detail": "the router allows only the flows in the policy and logs every connection."},
    {"id": "camera_offline", "name": "Cameras have no internet", "status": "simulated",
     "detail": "streams go to the NAS only; vendor cloud features are off."},
    {"id": "no_port_forward", "name": "No open ports; remote access over VPN", "status": "simulated",
     "detail": "nothing on the internet can open a connection into the house."},
    {"id": "mqtt_tls", "name": "MQTT over TLS 1.3 only (8883)", "status": "active",
     "detail": "the broker has a certificate from the house's own CA and refuses plain connections "
               "(Docker setup; local dev runs can use the plain broker)."},
    {"id": "mqtt_acl", "name": "Per-device MQTT accounts and topic ACLs", "status": "active",
     "detail": "29 accounts; a device can publish only its own topics and read only its own commands. "
               "The same ACL is enforced by the broker and by the in-memory bus."},
    {"id": "payload_signing", "name": "Signed commands for the lock and garage door", "status": "active",
     "detail": "HMAC-SHA256 with a per-device key and an increasing counter: forged or replayed "
               "commands are refused and reported."},
    {"id": "ids", "name": "Intrusion detection in the twin", "status": "active",
     "detail": "every connection is checked against the device's behaviour profile (MUD-style): "
               "scans, blocked attempts, unknown devices, unexpected destinations, upload volume."},
    {"id": "recording_encryption", "name": "Encrypted recordings at rest", "status": "active",
     "detail": "every camera clip is sealed on the NAS with AES-256-GCM under its own data key, which is "
               "wrapped by the NAS master key (envelope encryption); camera and time are bound to the clip."},
]


def zone_of(device_id: str) -> str:
    from .devices import DEVICE_BY_ID
    if device_id.startswith("wan:"):
        return "wan"
    if device_id.startswith("guest:"):
        return "guest"
    if device_id.startswith("unknown:"):
        return "iot"  # an unknown client that got onto the IoT Wi-Fi
    return DEVICE_BY_ID[device_id].zone


def decide(src: str, dst: str, port: int) -> tuple[bool, str]:
    """Apply the firewall policy to one connection: (allowed, reason)."""
    from .devices import DEVICE_BY_ID
    sz, dz = zone_of(src), zone_of(dst)
    if sz == dz and sz in ISOLATED_ZONES:
        return False, f"client isolation: {sz} devices cannot reach each other"
    if sz == dz and sz not in ("servers",):
        return True, "same zone"
    for r in POLICY:
        if r.src != sz or r.dst != dz:
            continue
        if r.ports is not None and port not in r.ports:
            continue
        if r.to_devices is not None and dst not in r.to_devices:
            continue
        if r.from_devices is not None and src not in r.from_devices:
            continue
        if r.cloud_only and not (src in DEVICE_BY_ID and DEVICE_BY_ID[src].cloud):
            continue
        return True, r.note
    return False, f"default deny ({sz} -> {dz}:{port})"


def policy_matrix() -> dict:
    """Zone-to-zone summary for the dashboard: allowed services per pair."""
    cols = ZONE_IDS + ["wan"]
    matrix = {}
    for s in ZONE_IDS:
        row = {}
        for d in cols:
            rules = [r for r in POLICY if r.src == s and r.dst == d]
            if s == d and s != "servers":
                isolated = s in ISOLATED_ZONES
                row[d] = {"allow": not isolated, "services": [] if isolated else ["any"],
                          "note": "client isolation" if isolated else "same zone"}
            elif rules:
                services = []
                for r in rules:
                    services += ["any"] if r.ports is None else [_port_name(p) for p in r.ports]
                row[d] = {"allow": True, "services": sorted(set(services)), "note": "; ".join(r.note for r in rules)}
            else:
                row[d] = {"allow": False, "services": [], "note": "deny"}
        matrix[s] = row
    return {"rows": ZONE_IDS, "cols": cols, "cells": matrix}


def _port_name(port: int) -> str:
    for name, p in PORTS.items():
        if p == port:
            return name
    return str(port)


def describe() -> dict:
    from .devices import DEVICES
    return {
        "zones": ZONES,
        "iot_isolation": IOT_ISOLATION,
        "policy": [{"src": r.src, "dst": r.dst, "ports": list(r.ports) if r.ports else None, "note": r.note,
                    "to_devices": list(r.to_devices) if r.to_devices else None,
                    "from_devices": list(r.from_devices) if r.from_devices else None,
                    "cloud_only": r.cloud_only} for r in POLICY],
        "matrix": policy_matrix(),
        "controls": SECURITY_CONTROLS,
        "devices": {z: [d.id for d in DEVICES if d.zone == z] for z in ZONE_IDS},
    }
