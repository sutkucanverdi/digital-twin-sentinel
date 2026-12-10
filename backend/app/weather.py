"""Outdoor conditions: a deterministic winter-day baseline plus random weather.

The baseline doubles as the "weather forecast" the twin is allowed to use; the
physical simulation adds random deviations on top, so forecasts are never exact.
"""
from __future__ import annotations

import math
import random
from dataclasses import dataclass

DAY = 86400.0


def hour_of_day(t: float) -> float:
    return (t % DAY) / 3600.0


def baseline_outdoor_temp(t: float) -> float:
    h = hour_of_day(t)
    return 4.0 + 5.0 * math.sin(2 * math.pi * (h - 9) / 24)  # min ~03:00, max ~15:00


def clear_sky_irradiance(t: float) -> float:
    h = hour_of_day(t)
    if 7.5 < h < 16.5:
        return 450.0 * math.sin(math.pi * (h - 7.5) / 9)
    return 0.0


@dataclass
class Outdoor:
    temperature: float
    humidity: float  # %RH
    irradiance: float  # W/m2


class WeatherProcess:
    """Ornstein-Uhlenbeck deviations around the baseline."""

    def __init__(self, rng: random.Random):
        self.rng = rng
        self.temp_anomaly = 0.0
        self.cloud = 0.6
        self.rh = 78.0

    def _ou(self, x: float, mean: float, tau: float, sigma: float, dt: float) -> float:
        return x + (mean - x) * dt / tau + sigma * math.sqrt(2 * dt / tau) * self.rng.gauss(0, 1)

    def step(self, t: float, dt: float) -> Outdoor:
        self.temp_anomaly = self._ou(self.temp_anomaly, 0.0, 3 * 3600, 1.0, dt)
        self.cloud = min(1.0, max(0.1, self._ou(self.cloud, 0.6, 3600, 0.2, dt)))
        self.rh = min(98.0, max(40.0, self._ou(self.rh, 78.0, 2 * 3600, 6.0, dt)))
        return self.current(t)

    def current(self, t: float) -> Outdoor:
        return Outdoor(
            temperature=baseline_outdoor_temp(t) + self.temp_anomaly,
            humidity=self.rh,
            irradiance=clear_sky_irradiance(t) * self.cloud,
        )
