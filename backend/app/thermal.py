"""Building physics shared by the physical simulation and the digital twin.

Each room is a lumped thermal capacitance (an RC network):

    C * dT/dt = UA_ext (T_out - T) + sum_j UA_ij (T_j - T) + Q_solar + Q_internal + Q_hvac

The physical simulation uses the "true" parameters. The twin builds the same
structure with deliberately imperfect parameters, the way a calibrated model of a
real building never matches it exactly.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

from .house import CEILING_M, RoomSpec, exterior_wall_length, shared_wall_length

AIR_RHO_CP = 1.2 * 1005.0  # J/(m3 K)
THERMAL_MASS_FACTOR = 8.0  # furniture + inner wall layers, relative to air alone
U_WALL = 0.45  # W/(m2 K), insulated exterior wall
U_WINDOW = 2.6  # W/(m2 K), double glazing
U_INTERNAL = 1.8  # W/(m2 K), interior partition
SHGC = 0.5  # solar heat gain coefficient of glazing
COP_HEAT = 3.2
COP_COOL = 3.0
FAN_W = 25.0
PROP_BAND_K = 0.8  # proportional band of the room controller
AUTO_DEADBAND_K = 0.3
PERSON_W = 100.0
WINDOW_OPEN_ACH = 8.0


@dataclass
class RoomThermal:
    capacity: float  # J/K
    ua_ext: float  # W/K, envelope conduction + infiltration
    ua_int: dict[str, float]  # W/K to each neighbouring room
    solar_aperture: float  # m2, window area x SHGC
    volume: float
    ach: float


def build_thermal_model(rooms: list[RoomSpec], scale: dict[str, float] | None = None) -> dict[str, RoomThermal]:
    scale = scale or {}

    def s(key: str) -> float:
        return scale.get(key, 1.0)

    model: dict[str, RoomThermal] = {}
    for r in rooms:
        wall_area = max(exterior_wall_length(r, rooms) * CEILING_M - r.window_m2, 0.0)
        ua_infiltration = r.ach * r.volume / 3600 * AIR_RHO_CP
        ua_ext = (U_WALL * wall_area + U_WINDOW * r.window_m2 + ua_infiltration) * s("ua_ext")
        ua_int = {}
        for o in rooms:
            if o.id == r.id:
                continue
            length = shared_wall_length(r, o)
            if length > 0:
                ua_int[o.id] = U_INTERNAL * length * CEILING_M * s("ua_int")
        model[r.id] = RoomThermal(
            capacity=r.volume * AIR_RHO_CP * THERMAL_MASS_FACTOR * s("capacity"),
            ua_ext=ua_ext,
            ua_int=ua_int,
            solar_aperture=r.window_m2 * SHGC * s("solar"),
            volume=r.volume,
            ach=r.ach,
        )
    return model


def window_open_ua(volume: float) -> float:
    return WINDOW_OPEN_ACH * volume / 3600 * AIR_RHO_CP


def facing_factor(facing: str, hour: float) -> float:
    if facing == "S":
        return 1.0
    if facing == "E":
        return 1.0 if hour < 12 else 0.3
    if facing == "W":
        return 0.3 if hour < 12 else 1.0
    return 0.2  # north: diffuse light only


def passive_heat_flow(
    temp: float,
    neighbour_temps: dict[str, float],
    t_out: float,
    irradiance: float,
    hour: float,
    room: RoomSpec,
    params: RoomThermal,
    extra_ua: float = 0.0,
) -> float:
    """Heat flow (W) into a room from envelope, neighbours and sun."""
    q = (params.ua_ext + extra_ua) * (t_out - temp)
    for other, ua in params.ua_int.items():
        q += ua * (neighbour_temps.get(other, temp) - temp)
    q += params.solar_aperture * irradiance * facing_factor(room.window_facing, hour)
    return q


# --- HVAC -------------------------------------------------------------------

def hvac_thermal_output(mode: str, setpoint: float, temp: float, capacity_w: float) -> float:
    """Proportional room controller. Positive = heating, negative = cooling (W)."""
    err = setpoint - temp
    if mode == "heat":
        frac = max(0.0, min(1.0, err / PROP_BAND_K))
    elif mode == "cool":
        frac = max(-1.0, min(0.0, err / PROP_BAND_K))
    elif mode == "auto":
        if abs(err) <= AUTO_DEADBAND_K:
            return 0.0
        err = err - math.copysign(AUTO_DEADBAND_K, err)
        frac = max(-1.0, min(1.0, err / PROP_BAND_K))
    else:
        return 0.0
    if abs(frac) < 0.05:
        return 0.0
    return frac * capacity_w


def hvac_electric_power(q_thermal: float) -> float:
    if q_thermal == 0:
        return 0.0
    cop = COP_HEAT if q_thermal > 0 else COP_COOL
    return abs(q_thermal) / cop + FAN_W


def hvac_thermal_from_electric(power_w: float, state: str) -> float:
    """What the twin can infer from the unit's power meter."""
    if power_w <= 0 or state == "idle":
        return 0.0
    if state == "heating":
        return max(power_w - FAN_W, 0.0) * COP_HEAT
    return -max(power_w - FAN_W, 0.0) * COP_COOL


# --- Psychrometrics -----------------------------------------------------------

def saturation_vapour_density(t_c: float) -> float:
    """g/m3 of water vapour in saturated air (Magnus formula)."""
    es = 6.112 * math.exp(17.62 * t_c / (243.12 + t_c))  # hPa
    return 216.7 * es / (t_c + 273.15)


def relative_humidity(abs_g_m3: float, t_c: float) -> float:
    return max(0.0, min(100.0, 100.0 * abs_g_m3 / saturation_vapour_density(t_c)))


def absolute_humidity(rh: float, t_c: float) -> float:
    return rh / 100.0 * saturation_vapour_density(t_c)
