"""Small numbers for dashboard cards. The Energy page uses the hourly history, not these.

They have no state_class on purpose: Home Assistant would otherwise build a second, wrong history from them.
"""

from __future__ import annotations

from datetime import datetime

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN
from .coordinator import NAMES, BrightCoordinator


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback
) -> None:
    coordinator: BrightCoordinator = entry.runtime_data
    sensors: list[SensorEntity] = []
    for key in coordinator.series:
        sensors += [DaySensor(coordinator, key, "today"), DaySensor(coordinator, key, "yesterday")]
        if key.endswith("_usage"):
            sensors.append(LatestSensor(coordinator, key))
    async_add_entities(sensors)


class BrightSensor(CoordinatorEntity[BrightCoordinator], SensorEntity):
    """Shared parts."""

    _attr_has_entity_name = True
    _attr_attribution = "Readings from Bright (Hildebrand)"

    def __init__(self, coordinator: BrightCoordinator, key: str, what: str) -> None:
        super().__init__(coordinator)
        self._key = key
        self._what = what
        self._attr_unique_id = f"{DOMAIN}_{key}_{what}"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, DOMAIN)}, name="Smart meter", entry_type=DeviceEntryType.SERVICE
        )


class DaySensor(BrightSensor):
    """Used, or spent, today so far or yesterday. Unknown until a reading for that day has arrived."""

    def __init__(self, coordinator: BrightCoordinator, key: str, what: str) -> None:
        super().__init__(coordinator, key, what)
        name, unit = NAMES[key]
        self._attr_name = f"{name} {what}"
        self._attr_native_unit_of_measurement = unit
        self._attr_device_class = SensorDeviceClass.ENERGY if unit == "kWh" else SensorDeviceClass.MONETARY
        self._attr_suggested_display_precision = 2

    @property
    def native_value(self) -> float | None:
        return getattr(self.coordinator.data, self._what).get(self._key)


class LatestSensor(BrightSensor):
    """When the newest reading ends, so a delay is plain to see."""

    _attr_device_class = SensorDeviceClass.TIMESTAMP

    def __init__(self, coordinator: BrightCoordinator, key: str) -> None:
        super().__init__(coordinator, key, "latest")
        self._attr_name = f"{NAMES[key][0].split()[0]} readings up to"

    @property
    def native_value(self) -> datetime | None:
        return self.coordinator.data.latest.get(self._key)
