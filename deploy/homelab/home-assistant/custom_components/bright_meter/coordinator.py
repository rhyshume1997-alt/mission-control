"""Fetches readings every hour and writes them into Home Assistant's long-term energy history.

Smart meter readings arrive late, sometimes by a day or more. So they are stored against the hour they belong to,
and the last days are checked again each time, instead of counting only what has arrived so far today.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from homeassistant.components.recorder import get_instance
from homeassistant.components.recorder.models import StatisticData, StatisticMeanType, StatisticMetaData
from homeassistant.components.recorder.statistics import (
    async_add_external_statistics,
    get_last_statistics,
    statistics_during_period,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryAuthFailed
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed
from homeassistant.util import dt as dt_util

from .api import BrightClient, BrightError, BrightLoginError
from .const import DOMAIN, FIRST_IMPORT_DAYS, RECHECK_DAYS, SERIES, UPDATE_EVERY
from .readings import by_hour, on_day, running_total

_LOGGER = logging.getLogger(__name__)
NAMES = {key: (name, unit) for key, name, unit in SERIES.values()}


@dataclass
class MeterData:
    """What the sensors show."""

    today: dict[str, float | None] = field(default_factory=dict)
    yesterday: dict[str, float | None] = field(default_factory=dict)
    latest: dict[str, datetime] = field(default_factory=dict)


class BrightCoordinator(DataUpdateCoordinator[MeterData]):
    """Keeps one Bright account up to date."""

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry, client: BrightClient) -> None:
        super().__init__(hass, _LOGGER, config_entry=entry, name="Bright smart meter", update_interval=UPDATE_EVERY)
        self.client = client
        self.series: dict[str, str] = {}

    async def _async_update_data(self) -> MeterData:
        try:
            # Looked up every time, so a gas meter that Bright adds later is not missed.
            self.series = await self.client.find_series() or self.series
            if not self.series:
                raise UpdateFailed("Bright has no meter on this account yet")
            for key in ("electricity_usage", "gas_usage"):
                if key in self.series:
                    await self.client.ask_for_newer(self.series[key])
        except BrightLoginError as err:
            raise ConfigEntryAuthFailed(str(err)) from err
        except BrightError as err:
            raise UpdateFailed(str(err)) from err

        data = MeterData()
        failed: list[str] = []
        for key, resource_id in self.series.items():
            try:
                await self._update_one(key, resource_id, data)
            except BrightLoginError as err:
                raise ConfigEntryAuthFailed(str(err)) from err
            except BrightError as err:
                failed.append(f"{key}: {err}")
        if len(failed) == len(self.series):
            raise UpdateFailed("; ".join(failed))
        if failed:
            _LOGGER.warning("Some readings could not be fetched and will be tried again in an hour: %s", "; ".join(failed))
        return data

    async def _update_one(self, key: str, resource_id: str, data: MeterData) -> None:
        name, unit = NAMES[key]
        statistic_id = f"{DOMAIN}:{key}"
        now = dt_util.utcnow()
        this_hour = now.replace(minute=0, second=0, microsecond=0)
        recorder = get_instance(self.hass)

        last = await recorder.async_add_executor_job(
            get_last_statistics, self.hass, 1, statistic_id, False, {"sum"}
        )
        last_row = last.get(statistic_id, [None])[0]
        earliest = this_hour - timedelta(days=FIRST_IMPORT_DAYS)
        start = earliest
        if last_row:
            behind = dt_util.utc_from_timestamp(last_row["start"]) - timedelta(days=1)
            start = max(earliest, min(this_hour - timedelta(days=RECHECK_DAYS), behind))

        fresh = await self.client.readings(resource_id, start, now)
        if fresh:
            data.latest[key] = dt_util.utc_from_timestamp(max(fresh) + 1800)
        zone = dt_util.get_default_time_zone()
        today = dt_util.now().date()
        data.today[key] = on_day(fresh, today, zone)
        data.yesterday[key] = on_day(fresh, today - timedelta(days=1), zone)
        if not fresh:
            return

        saved = await recorder.async_add_executor_job(
            statistics_during_period, self.hass, start, None, {statistic_id}, "hour", None, {"state", "sum"}
        )
        rows = running_total(
            [(int(r["start"]), r["state"] or 0.0, r["sum"] or 0.0) for r in saved.get(statistic_id, [])],
            by_hour(fresh),
            (last_row or {}).get("sum") or 0.0,
        )
        async_add_external_statistics(
            self.hass,
            StatisticMetaData(
                mean_type=StatisticMeanType.NONE,
                has_sum=True,
                name=name,
                source=DOMAIN,
                statistic_id=statistic_id,
                unit_class="energy" if unit == "kWh" else None,
                unit_of_measurement=unit,
            ),
            [StatisticData(start=dt_util.utc_from_timestamp(w), state=used, sum=total) for w, used, total in rows],
        )
