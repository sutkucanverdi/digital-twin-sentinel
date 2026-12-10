"""Static description of the building: rooms, geometry, equipment, schedules.

Coordinates are in metres on a 12 m x 9 m floor plan, with y = 0 on the north side.
Shared walls and exterior walls are derived from the geometry, so changing the
layout here is enough to change the physics.
"""
from __future__ import annotations

from dataclasses import dataclass

CEILING_M = 2.7
EPS = 1e-6


@dataclass(frozen=True)
class RoomSpec:
    id: str
    name: str
    x: float
    y: float
    w: float
    h: float
    window_m2: float
    window_facing: str  # "N" | "S" | "E" | "W"
    hvac_capacity_w: float  # max thermal output of the room's heat pump unit
    base_load_w: float  # always-on electrical load (fridge, router, standby...)
    ach: float  # air changes per hour (infiltration + ventilation)
    profile: str  # occupancy schedule key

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
            "x": self.x,
            "y": self.y,
            "w": self.w,
            "h": self.h,
            "area_m2": round(self.area, 1),
            "window_m2": self.window_m2,
            "window_facing": self.window_facing,
            "hvac_capacity_w": self.hvac_capacity_w,
        }


ROOMS: list[RoomSpec] = [
    RoomSpec("bedroom", "Bedroom", 0, 0, 4, 4, 2.0, "N", 2000, 10, 0.4, "bedroom"),
    RoomSpec("office", "Office", 4, 0, 3, 4, 1.5, "N", 1500, 60, 0.4, "office"),
    RoomSpec("bathroom", "Bathroom", 7, 0, 2, 5, 0.6, "N", 1200, 20, 1.0, "bathroom"),
    RoomSpec("kids", "Kids' Room", 9, 0, 3, 5, 1.8, "E", 1800, 15, 0.4, "kids"),
    RoomSpec("living", "Living Room", 0, 4, 7, 5, 6.0, "S", 3500, 80, 0.5, "living"),
    RoomSpec("kitchen", "Kitchen", 7, 5, 5, 4, 2.5, "S", 2500, 150, 0.7, "kitchen"),
]
ROOM_BY_ID = {r.id: r for r in ROOMS}


def shared_wall_length(a: RoomSpec, b: RoomSpec) -> float:
    """Length of the wall two axis-aligned rooms share (0 if not adjacent)."""
    if abs(a.x + a.w - b.x) < EPS or abs(b.x + b.w - a.x) < EPS:
        return max(0.0, min(a.y + a.h, b.y + b.h) - max(a.y, b.y))
    if abs(a.y + a.h - b.y) < EPS or abs(b.y + b.h - a.y) < EPS:
        return max(0.0, min(a.x + a.w, b.x + b.w) - max(a.x, b.x))
    return 0.0


def exterior_wall_length(room: RoomSpec, rooms: list[RoomSpec]) -> float:
    perimeter = 2 * (room.w + room.h)
    shared = sum(shared_wall_length(room, o) for o in rooms if o.id != room.id)
    return max(0.0, perimeter - shared)


# Occupancy schedules: (start hour, end hour, people present).
SCHEDULES: dict[str, list[tuple[float, float, int]]] = {
    "bedroom": [(0, 7, 2), (22.5, 24, 2)],
    "kids": [(0, 7.5, 1), (15, 17, 1), (19.5, 24, 1)],
    "living": [(7, 8, 1), (17.5, 22.5, 3)],
    "kitchen": [(6.75, 7.5, 2), (12, 13, 1), (18, 19.5, 2)],
    "office": [(9, 12, 1), (13, 17.5, 1)],
    "bathroom": [(6.5, 7.25, 1), (22, 22.5, 1)],
}


def scheduled_occupancy(profile: str, hour: float) -> int:
    for start, end, people in SCHEDULES.get(profile, []):
        if start <= hour < end:
            return people
    return 0
