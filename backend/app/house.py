"""Static description of the building: a typical Turkish 2+1 flat.

~94 m² gross, on a middle floor of an apartment block: two bedrooms, a living
room opening onto a south balcony, a separate kitchen, a bathroom and an
entrance hall. Heating is a gas combi boiler ("kombi") feeding one radiator per
room, each with a smart thermostatic radiator valve (TRV).

Coordinates are in metres, y = 0 on the north side. Shared walls and exterior
walls are derived from the geometry, so editing this file is enough to model a
different flat.
"""
from __future__ import annotations

from dataclasses import dataclass

CEILING_M = 2.7
EPS = 1e-6

FLAT = {
    "name": "2+1 flat",
    "description": "2 bedrooms + living room · ~94 m² · middle floor",
    "width_m": 9.6,
    "depth_m": 9.8,
}


@dataclass(frozen=True)
class RoomSpec:
    id: str
    name: str
    x: float
    y: float
    w: float
    h: float
    window_m2: float
    window_facing: str  # "N" | "S" | "E" | "W" | "" (no window)
    radiator_w: float  # radiator rating at ΔT 50 K (EN 442)
    base_load_w: float  # always-on electrical load (fridge, router, standby...)
    ach: float  # air changes per hour (infiltration + ventilation)
    profile: str  # occupancy schedule key
    exterior: str = "outdoor"  # what the exterior walls face: "outdoor" | "stairwell"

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
            "radiator_w": self.radiator_w,
        }


ROOMS: list[RoomSpec] = [
    RoomSpec("bedroom", "Bedroom", 0.0, 0.0, 4.2, 3.8, 2.2, "N", 1600, 10, 0.4, "bedroom"),
    RoomSpec("bathroom", "Bathroom", 4.2, 0.0, 2.0, 3.8, 0.5, "N", 700, 20, 1.0, "bathroom"),
    RoomSpec("bedroom2", "Kids' Room", 6.2, 0.0, 3.4, 3.8, 1.8, "E", 1300, 15, 0.4, "kids"),
    RoomSpec("hall", "Hall", 0.0, 3.8, 9.6, 1.4, 0.0, "", 600, 15, 0.6, "hall", exterior="stairwell"),
    RoomSpec("living", "Living Room", 0.0, 5.2, 5.8, 4.6, 5.0, "S", 2800, 80, 0.5, "living"),
    RoomSpec("kitchen", "Kitchen", 5.8, 5.2, 3.8, 4.6, 2.0, "S", 1400, 150, 0.7, "kitchen"),
]
ROOM_BY_ID = {r.id: r for r in ROOMS}

# Drawn on the plan only; not part of the thermal model.
EXTRAS = [
    {"kind": "balcony", "x": 0.0, "y": 9.8, "w": 5.8, "h": 1.3},
    {"kind": "entrance", "x": 9.6, "y": 3.95, "w": 0.0, "h": 1.1},
]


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


# Occupancy schedules for a family of three: (start hour, end hour, people present).
SCHEDULES: dict[str, list[tuple[float, float, int]]] = {
    "bedroom": [(0, 7, 2), (23, 24, 2)],
    "kids": [(0, 7.5, 1), (15.5, 17.5, 1), (21, 24, 1)],
    "living": [(7.5, 8, 2), (17.5, 23, 3)],
    "kitchen": [(7, 7.5, 3), (12.5, 13, 1), (18.5, 19.5, 3)],
    "bathroom": [(6.5, 7.25, 1), (22, 22.5, 1)],
    "hall": [],
}


def scheduled_occupancy(profile: str, hour: float) -> int:
    for start, end, people in SCHEDULES.get(profile, []):
        if start <= hour < end:
            return people
    return 0
