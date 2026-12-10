"""Static description of the building: a detached duplex with an attached garage.

Ground floor: garage (with the home server corner), study / gaming room, entrance
hall with the stairs, kitchen, gym, WC + laundry and a large living room that
opens onto the south garden. Upper floor: master bedroom with ensuite, two more
bedrooms, a family bathroom and the landing. The garage roof is a terrace.

Heating: a gas combi boiler with one radiator per room, each with a smart
thermostatic radiator valve (TRV). The garage has no radiator; the servers keep
it above freezing.

Coordinates are in metres, y = 0 on the north (street) side; every floor uses
the same origin. Shared walls (same floor), floor/ceiling slabs (overlap between
floors), exterior walls, ground contact and roofs are all derived from the
geometry, so editing this file is enough to model a different house.
"""
from __future__ import annotations

from dataclasses import dataclass

CEILING_M = 2.8
EPS = 1e-6

HOUSE = {
    "name": "Dream duplex",
    "description": "detached duplex · 3 bedrooms · garage with server corner · garden & terrace",
    "width_m": 18.0,
    "depth_m": 10.0,
    "floors": [{"level": 0, "name": "Ground floor"}, {"level": 1, "name": "Upper floor"}],
}


@dataclass(frozen=True)
class RoomSpec:
    id: str
    name: str
    floor: int
    x: float
    y: float
    w: float
    h: float
    window_m2: float
    window_facing: str  # "N" | "S" | "E" | "W" | "" (no window)
    radiator_w: float  # radiator rating at ΔT 50 K (EN 442); 0 = unheated
    ach: float  # air changes per hour (infiltration + ventilation)
    profile: str  # occupancy schedule key
    wall_u: float | None = None  # override of the exterior wall U-value (e.g. the garage)

    @property
    def area(self) -> float:
        return self.w * self.h

    @property
    def volume(self) -> float:
        return self.area * CEILING_M

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "name": self.name,
            "floor": self.floor,
            "x": self.x,
            "y": self.y,
            "w": self.w,
            "h": self.h,
            "area_m2": round(self.area, 1),
            "window_m2": self.window_m2,
            "window_facing": self.window_facing,
            "radiator_w": self.radiator_w,
        }


ROOMS: list[RoomSpec] = [
    # --- ground floor ---
    RoomSpec("garage", "Garage", 0, 0.0, 0.0, 6.0, 7.0, 1.0, "W", 0, 1.2, "garage", wall_u=0.9),
    RoomSpec("study", "Study / Gaming", 0, 6.0, 0.0, 4.0, 4.0, 2.0, "N", 1400, 0.4, "study"),
    RoomSpec("hall", "Entrance Hall", 0, 10.0, 0.0, 3.5, 4.0, 0.8, "N", 1000, 0.8, "transit"),
    RoomSpec("kitchen", "Kitchen", 0, 13.5, 0.0, 4.5, 4.0, 2.0, "E", 1500, 0.7, "kitchen"),
    RoomSpec("gym", "Gym", 0, 6.0, 4.0, 4.0, 3.0, 1.5, "W", 1000, 0.6, "gym"),
    RoomSpec("wc", "WC & Laundry", 0, 6.0, 7.0, 4.0, 3.0, 0.6, "S", 700, 1.0, "wc"),
    RoomSpec("living", "Living Room", 0, 10.0, 4.0, 8.0, 6.0, 9.0, "S", 3500, 0.5, "living"),
    # --- upper floor ---
    RoomSpec("bedroom2", "Bedroom 2", 1, 6.0, 0.0, 4.0, 4.0, 2.0, "N", 1400, 0.4, "kid1"),
    RoomSpec("landing", "Landing", 1, 10.0, 0.0, 3.5, 4.0, 1.0, "N", 800, 0.5, "transit"),
    RoomSpec("bathroom", "Bathroom", 1, 13.5, 0.0, 4.5, 4.0, 1.2, "E", 1500, 1.0, "bathroom"),
    RoomSpec("bedroom3", "Bedroom 3", 1, 6.0, 4.0, 4.0, 6.0, 2.4, "W", 1700, 0.4, "kid2"),
    RoomSpec("master", "Master Bedroom", 1, 10.0, 4.0, 5.0, 6.0, 4.0, "S", 2200, 0.4, "master"),
    RoomSpec("ensuite", "Ensuite", 1, 15.0, 4.0, 3.0, 6.0, 1.0, "E", 1400, 1.0, "ensuite"),
]
ROOM_BY_ID = {r.id: r for r in ROOMS}

# Rooms joined by an open stairwell exchange air, not just heat through a slab.
STAIR_LINKS: list[tuple[str, str, float]] = [("hall", "landing", 80.0)]  # W/K

# Outdoor spaces, drawn on the plan only; not part of the thermal model.
EXTRAS = [
    {"kind": "garden", "floor": 0, "x": 0.0, "y": 10.0, "w": 18.0, "h": 6.0},
    {"kind": "driveway", "floor": 0, "x": 0.0, "y": -3.0, "w": 6.0, "h": 3.0},
    {"kind": "terrace", "floor": 1, "x": 0.0, "y": 0.0, "w": 6.0, "h": 7.0},
    {"kind": "entrance", "floor": 0, "x": 11.0, "y": 0.0, "w": 1.4, "h": 0.0},
    {"kind": "garage_door", "floor": 0, "x": 1.0, "y": 0.0, "w": 4.0, "h": 0.0},
    {"kind": "stairs", "floor": 0, "x": 12.3, "y": 0.6, "w": 1.0, "h": 3.0},
    {"kind": "stairs", "floor": 1, "x": 12.3, "y": 0.6, "w": 1.0, "h": 3.0},
]


def _same_floor(a: RoomSpec, b: RoomSpec) -> bool:
    return a.floor == b.floor


def shared_wall_length(a: RoomSpec, b: RoomSpec) -> float:
    """Length of the wall two axis-aligned rooms on the same floor share."""
    if not _same_floor(a, b):
        return 0.0
    if abs(a.x + a.w - b.x) < EPS or abs(b.x + b.w - a.x) < EPS:
        return max(0.0, min(a.y + a.h, b.y + b.h) - max(a.y, b.y))
    if abs(a.y + a.h - b.y) < EPS or abs(b.y + b.h - a.y) < EPS:
        return max(0.0, min(a.x + a.w, b.x + b.w) - max(a.x, b.x))
    return 0.0


def overlap_area(a: RoomSpec, b: RoomSpec) -> float:
    """Plan-view overlap of two rooms (used for slabs between floors)."""
    w = min(a.x + a.w, b.x + b.w) - max(a.x, b.x)
    h = min(a.y + a.h, b.y + b.h) - max(a.y, b.y)
    return max(0.0, w) * max(0.0, h)


def slab_area(a: RoomSpec, b: RoomSpec) -> float:
    """Floor/ceiling area two rooms on adjacent floors share."""
    return overlap_area(a, b) if abs(a.floor - b.floor) == 1 else 0.0


def exterior_wall_length(room: RoomSpec, rooms: list[RoomSpec]) -> float:
    perimeter = 2 * (room.w + room.h)
    shared = sum(shared_wall_length(room, o) for o in rooms if o.id != room.id)
    return max(0.0, perimeter - shared)


def roof_area(room: RoomSpec, rooms: list[RoomSpec]) -> float:
    """Ceiling area with no heated room above it (roof or terrace)."""
    above = sum(overlap_area(room, o) for o in rooms if o.floor == room.floor + 1)
    return max(0.0, room.area - above)


def ground_area(room: RoomSpec) -> float:
    return room.area if room.floor == 0 else 0.0


# Occupancy schedules for a family of four (two parents, two kids):
# (start hour, end hour, people present). Weekday pattern.
SCHEDULES: dict[str, list[tuple[float, float, int]]] = {
    "master": [(0, 6.5, 2), (23, 24, 2)],
    "kid1": [(0, 7, 1), (16, 18, 1), (21.5, 24, 1)],
    "kid2": [(0, 7, 1), (16.5, 18.5, 1), (21, 24, 1)],
    "study": [(9, 12.5, 1), (13.5, 17.5, 1), (20.5, 23, 1)],  # home office by day, gaming at night
    "gym": [(6.5, 7.25, 1), (18.5, 19.25, 1)],
    "kitchen": [(6.75, 7.5, 3), (12.5, 13.25, 1), (18.5, 19.5, 4)],
    "living": [(7.5, 8, 2), (19.5, 23, 4)],
    "bathroom": [(6.75, 7.25, 1), (21, 21.5, 1)],
    "ensuite": [(6.25, 6.75, 1), (22.5, 23, 1)],
    "wc": [(10, 10.5, 1)],  # laundry
    "garage": [(8, 8.25, 1), (17.75, 18, 1)],  # leaving and coming home by car
    "transit": [],
}


def scheduled_occupancy(profile: str, hour: float) -> int:
    for start, end, people in SCHEDULES.get(profile, []):
        if start <= hour < end:
            return people
    return 0
