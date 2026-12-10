"""Intrusion detection: every connection checked against what the device is for.

Each device kind has a behaviour profile in the spirit of MUD (Manufacturer Usage
Description, RFC 8520): which destinations and ports it needs, and how much it
may send to the internet. The firewall already enforces the zone policy; the
detector adds what a firewall cannot see:

  blocked       the firewall had to stop something the device tried (normal
                devices never trigger the firewall), and a sweep of many targets
                is a port scan
  camera_wan    a camera tried to reach the internet
  new_dest      an *allowed* connection the device's profile does not explain,
                e.g. a robot vacuum talking to an unknown server over HTTPS
  volume        more upload to the internet than the device can plausibly need
  unknown       a device the house does not know joined a network

The detector is stateless per minute; the twin turns findings into alerts and
clears them when the device has been quiet for a while.
"""
from __future__ import annotations

from dataclasses import dataclass

from .devices import DEVICE_BY_ID, DeviceSpec
from .network import PORTS

P = PORTS
ANY = None
Profile = list[tuple[str, tuple[int, ...] | None]]  # (destination pattern, ports)

# Upload to the internet above this is suspicious, by kind (kbps averaged over a minute).
DEFAULT_IOT_WAN_KBPS = 50.0
WAN_KBPS_CAP = {"tv": 20_000.0, "ev_charger": 100.0}
SCAN_TARGETS = 8  # distinct (host, port) pairs blocked in one minute that make a scan


def profile(spec: DeviceSpec) -> Profile:
    """Where this device is expected to connect to."""
    k = spec.kind
    rules: Profile = []
    if spec.zone == "iot":
        rules.append(("home_hub", (P["mqtt"], P["mqtts"])))
        if spec.cloud:
            rules.append(("wan:vendor-cloud", (P["https"],)))
    if k == "camera":
        rules.append(("home_hub", (P["mqtt"], P["mqtts"])))
    elif k == "tv":
        rules.append(("wan:streaming", (P["https"],)))
    elif k in ("pc", "laptop", "phone"):  # general-purpose computers browse anywhere
        rules.append(("wan:*", ANY))
        if k == "laptop":
            rules += [("home_hub", (P["dashboard"], P["https"], P["ssh"])), ("ai_server", (P["ollama"],)),
                      ("nas", (P["smb"], P["ssh"])), ("router", (P["https"],))]
        if k == "phone":
            rules += [("nas", (P["smb"],)), ("home_hub", (P["dashboard"], P["https"]))]
        if k == "pc":
            rules += [("ai_server", (P["ollama"],)), ("nas", (P["smb"],))]
    elif k == "hub":
        rules.append(("wan:updates", (P["https"], P["ntp"])))
    elif k == "nas":
        rules += [("wan:updates", (P["https"], P["ntp"])), ("kind:camera", (P["rtsp"],))]
    elif k == "ai_server":
        rules.append(("nas", (P["smb"],)))
    elif k in ("router", "access_point"):
        rules.append(("wan:ntp", (P["ntp"],)))
    if spec.zone == "servers":
        rules.append(("zone:servers", ANY))
    return rules


def _matches(pattern: str, dst: str) -> bool:
    if pattern == "wan:*":
        return dst.startswith("wan:")
    if pattern.startswith("kind:"):
        return dst in DEVICE_BY_ID and DEVICE_BY_ID[dst].kind == pattern[5:]
    if pattern.startswith("zone:"):
        return dst in DEVICE_BY_ID and DEVICE_BY_ID[dst].zone == pattern[5:]
    return pattern == dst


def explained(src: str, dst: str, port: int) -> bool:
    spec = DEVICE_BY_ID.get(src)
    if spec is None:
        return src.startswith("guest:") and dst.startswith("wan:")
    return any(_matches(pat, dst) and (ports is None or port in ports) for pat, ports in profile(spec))


def wan_cap_kbps(spec: DeviceSpec) -> float | None:
    if spec.kind in WAN_KBPS_CAP:
        return WAN_KBPS_CAP[spec.kind]
    if spec.zone in ("iot", "cameras"):
        return DEFAULT_IOT_WAN_KBPS
    return None


@dataclass
class Finding:
    device: str  # the source of the traffic ("router" for devices the house does not know)
    rule: str  # blocked | scan | camera_wan | new_dest | volume | unknown
    severity: str
    title: str
    detail: str


def _label(dst: str, port: int) -> str:
    name = DEVICE_BY_ID[dst].name if dst in DEVICE_BY_ID else dst.replace("wan:", "internet host ")
    return f"{name}:{port}"


def inspect(flows: list[dict], span_s: float = 60.0) -> list[Finding]:
    """Check one minute of the router's connection log."""
    by_src: dict[str, list[dict]] = {}
    for f in flows:
        by_src.setdefault(f["src"], []).append(f)

    out: list[Finding] = []
    for src, fs in by_src.items():
        spec = DEVICE_BY_ID.get(src)
        if spec is None:
            if src.startswith("guest:"):
                continue
            targets = sorted({_label(f["dst"], f["port"]) for f in fs})
            out.append(Finding("router", "unknown", "critical", "Unknown device on the network",
                               f"{src.split(':', 1)[-1]} is not one of the house's devices; it connected to "
                               f"{', '.join(targets[:4])} ({len(fs)} connections in a minute)."))
            continue

        denied = [f for f in fs if f["action"] == "deny"]
        if spec.kind == "camera" and any(f["dst"].startswith("wan:") for f in fs):
            host = next(f["dst"] for f in fs if f["dst"].startswith("wan:"))
            out.append(Finding(src, "camera_wan", "critical", "Camera tried to reach the internet",
                               f"{spec.name} tried {host.replace('wan:', '')}; cameras are local-only, "
                               "the firewall blocked it. Possible compromised firmware."))
        targets = {(f["dst"], f["port"]) for f in denied if not f["dst"].startswith("wan:")}
        if len(targets) >= SCAN_TARGETS:
            ports = sorted({p for _, p in targets})
            out.append(Finding(src, "scan", "critical", "Port scan from a device",
                               f"{spec.name} probed {len(targets)} host:port pairs "
                               f"(ports {', '.join(map(str, ports[:8]))}) in a minute; all blocked."))
        elif denied and spec.kind != "camera":
            sample = sorted({_label(f["dst"], f["port"]) for f in denied})
            out.append(Finding(src, "blocked", "warning", "Blocked connection attempts",
                               f"{spec.name} tried {', '.join(sample[:4])}: not allowed by the firewall."))

        unexplained = [f for f in fs if f["action"] == "allow" and not explained(src, f["dst"], f["port"])]
        if unexplained:
            sample = sorted({_label(f["dst"], f["port"]) for f in unexplained})
            out.append(Finding(src, "new_dest", "warning", "Unexpected destination",
                               f"{spec.name} connected to {', '.join(sample[:3])}, which its profile does not "
                               "need. The firewall allowed it; the twin did not expect it."))

        cap = wan_cap_kbps(spec)
        wan_kbps = sum(f["bytes"] for f in fs if f["action"] == "allow" and f["dst"].startswith("wan:")) \
            * 8 / span_s / 1000
        if cap is not None and wan_kbps > cap:
            out.append(Finding(src, "volume", "critical", "Possible data exfiltration",
                               f"{spec.name} uploaded {wan_kbps / 1000:.1f} Mbps to the internet "
                               f"(its profile allows up to {cap:.0f} kbps)."))
    return out
