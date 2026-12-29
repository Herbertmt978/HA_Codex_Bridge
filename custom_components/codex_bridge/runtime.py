import asyncio
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from time import monotonic
from typing import TYPE_CHECKING, Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceInfo

from .bridge_api import BridgeApiClient, BridgeApiError
from .protocol import ReadyRecord
from .const import (
    CONNECTION_TYPE_SUPERVISOR,
    DOMAIN,
    WEB_SEARCH_CAPABILITY,
    WEB_SEARCH_MODE_DISABLED,
    WEB_SEARCH_MODE_LIVE,
)
from .event_broker import EventBroker
from .automation_scheduler import AutomationScheduler
from .automation_notifications import AutomationNotificationCoordinator

if TYPE_CHECKING:
    from .account_allowance_coordinator import AccountAllowanceCoordinator
    from .ha_mcp_shortcut import HaMcpShortcut
    from .entity_coordinator import BridgeEntityCoordinator
    from .task_events import TaskEventForwarder
    from .question_notifications import QuestionNotificationCoordinator


_CAPABILITY_REFRESH_INTERVAL_SECONDS = 5.0


@dataclass(slots=True)
class CodexBridgeRuntime:
    entry_id: str
    title: str
    client: BridgeApiClient
    connection_type: str
    discovery_uuid: str | None
    api_version: int
    event_broker: EventBroker | None = None
    task_event_forwarder: TaskEventForwarder | None = None
    automation_scheduler: AutomationScheduler | None = None
    automation_notifications: AutomationNotificationCoordinator | None = None
    question_notifications: QuestionNotificationCoordinator | None = None
    question_notification_settings: dict[str, Any] = field(default_factory=lambda: {
        "enabled": False, "persistent": True, "preview": False, "mobile_targets": [],
    }, repr=False)
    entity_coordinator: BridgeEntityCoordinator | None = None
    account_allowance_coordinator: AccountAllowanceCoordinator | None = None
    ha_mcp_shortcut: HaMcpShortcut | None = None
    capabilities: tuple[str, ...] = ()
    web_search_mode: str = WEB_SEARCH_MODE_DISABLED
    device_info: DeviceInfo | None = None
    device_id: str | None = None
    software_version: str | None = None
    # Lets setup keep the device's App release current after an App update.
    on_ready_refreshed: Callable[[ReadyRecord], None] | None = field(
        default=None, repr=False
    )
    _capability_refresh_lock: asyncio.Lock = field(
        default_factory=asyncio.Lock,
        init=False,
        repr=False,
    )
    _capability_refreshed_at: float = field(default=0.0, init=False, repr=False)
    _capability_auth_ready: bool | None = field(default=None, init=False, repr=False)
    _closed: bool = field(default=False, init=False, repr=False)

    @property
    def closed(self) -> bool:
        """Return whether every owned service finished closing."""

        return self._closed

    def supports_capability(self, capability: str) -> bool:
        return capability in self.capabilities

    def web_search_payload(self) -> dict[str, str]:
        """Return the capability-gated Bridge field for a prompt-producing call."""

        if self.supports_capability(WEB_SEARCH_CAPABILITY):
            return {"web_search": self.web_search_mode}
        return {}

    async def async_refresh_capabilities(self, *, force: bool = False) -> bool:
        """Refresh App capabilities after an upgrade or authentication change."""

        if self.connection_type != CONNECTION_TYPE_SUPERVISOR:
            return False
        now = monotonic()
        if (
            not force
            and self._capability_refreshed_at
            and now - self._capability_refreshed_at
            < _CAPABILITY_REFRESH_INTERVAL_SECONDS
        ):
            return False
        async with self._capability_refresh_lock:
            now = monotonic()
            if (
                not force
                and self._capability_refreshed_at
                and now - self._capability_refreshed_at
                < _CAPABILITY_REFRESH_INTERVAL_SECONDS
            ):
                return False
            try:
                ready = await self.client.async_refresh_ready()
            except BridgeApiError:
                return False
            self.capabilities = tuple(ready.capabilities)
            self.api_version = self.client.negotiated_api_version or self.api_version
            self._capability_refreshed_at = monotonic()
            if self.on_ready_refreshed is not None:
                self.on_ready_refreshed(ready)
            if self.automation_scheduler is not None:
                self.automation_scheduler.web_search_mode = (
                    self.web_search_mode
                    if self.supports_capability(WEB_SEARCH_CAPABILITY)
                    else None
                )
            if (
                self.automation_notifications is not None
                and self.supports_capability("automation_notifications_v1")
            ):
                await self.automation_notifications.async_start()
            if self.question_notifications is not None:
                if self.supports_capability("interactions_v2"):
                    await self.question_notifications.async_start()
                else:
                    await self.question_notifications.async_refresh()
            return True

    def capability_refresh_is_urgent(self, status: object) -> bool:
        """Detect the one status transition that must bypass refresh throttling."""

        if not isinstance(status, Mapping):
            return False
        auth = status.get("auth")
        if not isinstance(auth, Mapping):
            return False
        authenticated = (
            auth.get("state") == "ok"
            and auth.get("auth_mode") == "chatgpt"
            and auth.get("auth_required") is False
        )
        was_authenticated = self._capability_auth_ready
        self._capability_auth_ready = authenticated
        return authenticated and was_authenticated is not True

    async def async_close(self) -> None:
        """Provide a lifecycle seam without taking ownership of HA's session."""

        # A failed setup closes its runtime before HA can remove the entry. An
        # interrupted close stays open so removal can finish draining it.
        if self._closed:
            return
        try:
            if self.ha_mcp_shortcut is not None:
                await self.ha_mcp_shortcut.async_close()
            if self.task_event_forwarder is not None:
                await self.task_event_forwarder.async_close()
            if self.account_allowance_coordinator is not None:
                await self.account_allowance_coordinator.async_close()
            if self.entity_coordinator is not None:
                await self.entity_coordinator.async_close()
            if self.automation_scheduler is not None:
                await self.automation_scheduler.async_close()
            if self.automation_notifications is not None:
                await self.automation_notifications.async_close()
            if self.question_notifications is not None:
                await self.question_notifications.async_close()
            if self.event_broker is not None:
                await self.event_broker.async_close()
        finally:
            close = getattr(self.client, "async_close", None)
            if close is not None:
                result: Any = close()
                if hasattr(result, "__await__"):
                    await result
        self._closed = True


type CodexBridgeConfigEntry = ConfigEntry[CodexBridgeRuntime]


def async_get_runtime(hass: HomeAssistant) -> CodexBridgeRuntime:
    """Return the one loaded connection for domain-wide views and actions."""

    for entry in hass.config_entries.async_loaded_entries(DOMAIN):
        runtime: CodexBridgeRuntime = entry.runtime_data
        return runtime
    raise RuntimeError("Codex Bridge is not configured")


def normalize_web_search_mode(
    value: object,
    *,
    connection_type: str,
    capabilities: tuple[str, ...],
) -> str:
    """Constrain the preference while allowing post-login capability recovery."""

    if connection_type != CONNECTION_TYPE_SUPERVISOR:
        return WEB_SEARCH_MODE_DISABLED
    if value is None or value == WEB_SEARCH_MODE_LIVE:
        return WEB_SEARCH_MODE_LIVE
    return WEB_SEARCH_MODE_DISABLED
