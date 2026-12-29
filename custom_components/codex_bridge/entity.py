"""Shared registry identity for Codex Bridge status entities."""

from __future__ import annotations

from typing import Any

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import CONNECTION_TYPE_SUPERVISOR, DOMAIN
from .entity_coordinator import BridgeEntityCoordinator
from .host_access import SUPERVISOR_SLUG_KEY
from .runtime import CodexBridgeConfigEntry, CodexBridgeRuntime

# Supervisor registers each installed App as a device under this domain.
SUPERVISOR_DOMAIN = "hassio"


def bridge_device_identifier(runtime: CodexBridgeRuntime) -> tuple[str, str]:
    return (DOMAIN, runtime.discovery_uuid or runtime.entry_id)


def bridge_device_info(
    hass: HomeAssistant,
    entry: CodexBridgeConfigEntry,
    runtime: CodexBridgeRuntime,
    *,
    sw_version: str | None,
) -> DeviceInfo:
    """Describe the connected App or external Bridge as one service device."""

    slug = entry.data.get(SUPERVISOR_SLUG_KEY)
    # Left out rather than None, so an existing link is never cleared.
    app_link: dict[str, Any] = {}
    if runtime.connection_type == CONNECTION_TYPE_SUPERVISOR and isinstance(slug, str):
        # Show the connection under the App that serves it. An App device that
        # Supervisor has not registered yet is linked on the next setup.
        apps = dr.async_get(hass).async_get_devices(
            identifiers={(SUPERVISOR_DOMAIN, slug)}
        )
        if apps:
            app_link["via_device_id"] = apps[0].id
    return DeviceInfo(
        identifiers={bridge_device_identifier(runtime)},
        name=entry.title,
        manufacturer="Codex Bridge",
        model=(
            "Home Assistant App"
            if runtime.connection_type == CONNECTION_TYPE_SUPERVISOR
            else "External Bridge"
        ),
        sw_version=sw_version,
        entry_type=DeviceEntryType.SERVICE,
        **app_link,
    )


@callback
def async_register_bridge_device(
    hass: HomeAssistant, entry: CodexBridgeConfigEntry, info: DeviceInfo
) -> dr.DeviceEntry:
    """Register the Bridge device on every supported Home Assistant version."""

    registry = dr.async_get(hass)
    if hasattr(registry, "async_get_or_create_from_info"):
        return registry.async_get_or_create_from_info(
            config_entry_id=entry.entry_id, device_info=info
        )
    # Before Home Assistant 2026.11, DeviceInfo is a dictionary and the registry
    # takes its fields as arguments.
    return registry.async_get_or_create(config_entry_id=entry.entry_id, **info)


class BridgeEntity(CoordinatorEntity[BridgeEntityCoordinator]):
    _attr_has_entity_name = True

    def __init__(
        self, coordinator: BridgeEntityCoordinator, runtime: CodexBridgeRuntime, key: str
    ) -> None:
        super().__init__(coordinator)
        self._attr_unique_id = f"{runtime.entry_id}_{key}"
        self._attr_translation_key = key
        self._attr_device_info = runtime.device_info
