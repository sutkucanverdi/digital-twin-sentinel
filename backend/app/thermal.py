"""Building physics shared by the physical simulation and the digital twin.

Each room is a lumped thermal capacitance (an RC network):

    C dT/dt = UA_ext (T_out - T) + UA_ground (T_ground - T) + sum_j UA_ij (T_j - T)
              + Q_solar + Q_internal + Q_radiator

UA_ext covers exterior walls, windows, infiltration and any roof; UA_ground the
slab on the ground; UA_ij the walls between rooms on a floor, the slabs between
floors and the open stairwell.

Heating is a gas combi boiler with one radiator per room. A smart thermostatic
radiator valve (TRV) opens the valve in proportion to how far the room is below
its setpoint. Radiator output follows the EN 442 characteristic:

    Q = Q_nominal * valve * ((T_water_mean - T_room) / 50) ^ 1.3

The physical simulation uses the "true" parameters. The twin builds the same
structure with deliberately imperfect parameters, the way a calibrated model of a
real building never matches it exactly.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

from .house import (
    CEILING_M,
    STAIR_LINKS,
    RoomSpec,
    exterior_wall_length,
    ground_area,
    roof_area,
    shared_wall_length,
    slab_area,
)

AIR_RHO_CP = 1.2 * 1005.0  # J/(m3 K)
THERMAL_MASS_FACTOR = 8.0  # furniture + inner wall layers, relative to air alone
U_WALL = 0.5  # W/(m2 K), exterior wall with 5 cm EPS insulation
U_WINDOW = 2.4  # W/(m2 K), PVC double glazing
U_INTERNAL = 1.8  # W/(m2 K), interior partition
U_SLAB = 1.2  # W/(m2 K), floor/ceiling between the two floors
U_ROOF = 0.25  # W/(m2 K), insulated roof / terrace slab
U_GROUND = 0.35  # W/(m2 K), ground-floor slab
GROUND_TEMP = 10.0  # soil under the house in winter
SHGC = 0.5
GARAGE_DOOR_OPEN_UA = 150.0  # W/K while the sectional door is up
PERSON_W = 100.0
WINDOW_OPEN_ACH = 8.0

# Heating system
RADIATOR_EXPONENT = 1.3
TRV_BAND_K = 1.0  # valve fully open 1 K below setpoint
TRV_MIN_OPENING = 0.05
FROST_SETPOINT = 7.0  # TRV "off" still protects against freezing
BOILER_KW = 24.0
BOILER_EFFICIENCY = 0.93  # condensing combi at low return temperatures
BOILER_ELECTRIC_W = 85.0  # pump + fan while firing
GAS_KWH_PER_M3 = 10.64  # natural gas, gross calorific value


@dataclass
class RoomThermal:
    capacity: float  # J/K
    ua_ext: float  # W/K, walls, windows, roof, infiltration
    ua_ground: float  # W/K, slab on the ground
    ua_int: dict[str, float]  # W/K to each neighbouring room
    solar_aperture: float  # m2, window area x SHGC
    radiator_w: float  # rating at ΔT 50 K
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
        ua_ext = ((r.wall_u or U_WALL) * wall_area + U_WINDOW * r.window_m2
                  + U_ROOF * roof_area(r, rooms) + ua_infiltration) * s("ua_ext")
        ua_int = {}
        for o in rooms:
            if o.id == r.id:
                continue
            ua = U_INTERNAL * shared_wall_length(r, o) * CEILING_M + U_SLAB * slab_area(r, o)
            for a, b, link in STAIR_LINKS:
                if {a, b} == {r.id, o.id}:
                    ua += link
            if ua > 0:
                ua_int[o.id] = ua * s("ua_int")
        model[r.id] = RoomThermal(
            capacity=r.volume * AIR_RHO_CP * THERMAL_MASS_FACTOR * s("capacity"),
            ua_ext=ua_ext,
            ua_ground=U_GROUND * ground_area(r) * s("ua_ground"),
            ua_int=ua_int,
            solar_aperture=r.window_m2 * SHGC * s("solar"),
            radiator_w=r.radiator_w * s("radiator"),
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
    if facing == "N":
        return 0.2  # diffuse light only
    return 0.0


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
    """Heat flow (W) into a room from envelope, ground, neighbouring rooms and sun."""
    q = (params.ua_ext + extra_ua) * (t_out - temp)
    q += params.ua_ground * (GROUND_TEMP - temp)
    for other, ua in params.ua_int.items():
        q += ua * (neighbour_temps.get(other, temp) - temp)
    q += params.solar_aperture * irradiance * facing_factor(room.window_facing, hour)
    return q


# --- Heating -------------------------------------------------------------------

def flow_temperature(t_out: float) -> float:
    """Weather-compensated boiler flow temperature (heating curve)."""
    return max(45.0, min(70.0, 45.0 + 1.1 * (15.0 - t_out)))


def mean_water_temperature(t_out: float) -> float:
    return flow_temperature(t_out) - 5.0  # 10 K drop across the radiators


def trv_valve(mode: str, setpoint: float, temp: float) -> float:
    """Valve opening 0..1 of a proportional smart TRV."""
    target = setpoint if mode == "heat" else FROST_SETPOINT
    opening = max(0.0, min(1.0, (target - temp) / TRV_BAND_K))
    return opening if opening >= TRV_MIN_OPENING else 0.0


def radiator_output(rating_w: float, valve: float, t_water: float, t_room: float) -> float:
    if valve <= 0:
        return 0.0
    dt = max(0.0, t_water - t_room)
    return rating_w * valve * (dt / 50.0) ** RADIATOR_EXPONENT


def gas_m3(heat_j: float) -> float:
    """Gas burnt to deliver ``heat_j`` joules of heat."""
    return heat_j / BOILER_EFFICIENCY / 3.6e6 / GAS_KWH_PER_M3


# --- Psychrometrics -----------------------------------------------------------

def saturation_vapour_density(t_c: float) -> float:
    """g/m3 of water vapour in saturated air (Magnus formula)."""
    es = 6.112 * math.exp(17.62 * t_c / (243.12 + t_c))  # hPa
    return 216.7 * es / (t_c + 273.15)


def relative_humidity(abs_g_m3: float, t_c: float) -> float:
    return max(0.0, min(100.0, 100.0 * abs_g_m3 / saturation_vapour_density(t_c)))


def absolute_humidity(rh: float, t_c: float) -> float:
    return rh / 100.0 * saturation_vapour_density(t_c)
