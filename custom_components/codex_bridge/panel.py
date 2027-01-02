from contextlib import suppress
import gzip
import hashlib
import logging
import os
from pathlib import Path
from typing import TYPE_CHECKING
import zlib

from homeassistant.components import frontend, panel_custom
from homeassistant.const import EVENT_HOMEASSISTANT_STOP
from homeassistant.core import Event, HomeAssistant

if TYPE_CHECKING:
    from homeassistant.components.http.server import StaticPathConfig
else:
    # Every supported release re-exports it here; HA 2026.9 moved its definition.
    from homeassistant.components.http import StaticPathConfig

from .const import (
    DATA_STATIC_REGISTERED,
    DOMAIN,
    PANEL_COMPONENT_NAME,
    PANEL_ICON,
    PANEL_MODULE_URL,
    PANEL_URL_PATH,
    STATIC_URL_BASE,
)

_LOGGER = logging.getLogger(__name__)

FRONTEND_PATH = Path(__file__).parent / "frontend"
PANEL_SCRIPT = "codex-bridge-panel.js"
_NO_FOLLOW: int = getattr(os, "O_NOFOLLOW", 0)


def _gzip_copy_is_current(copy: Path, content: bytes) -> bool:
    """Return whether the gzip copy holds exactly the script's bytes."""
    try:
        return gzip.decompress(copy.read_bytes()) == content
    except (OSError, EOFError, zlib.error):
        return False


def _refresh_gzip_copy(script: Path, content: bytes) -> None:
    """Keep `<script>.gz` beside the script, or keep no copy at all.

    Home Assistant's static handler sends that file in place of the script to
    any browser that accepts gzip, and never compares the two. A copy left over
    from another release would therefore run the wrong panel, so one that does
    not match is replaced, and removed if it cannot be.
    """
    copy = script.with_name(f"{script.name}.gz")
    if _gzip_copy_is_current(copy, content):
        return
    temporary = copy.with_name(f"{copy.name}.tmp")
    try:
        descriptor = os.open(
            temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | _NO_FOLLOW, 0o644
        )
        with os.fdopen(descriptor, "wb") as file:
            file.write(gzip.compress(content, compresslevel=6, mtime=0))
        os.replace(temporary, copy)
    except OSError as error:
        for leftover in (temporary, copy):
            with suppress(OSError):
                leftover.unlink(missing_ok=True)
        if os.path.lexists(copy):
            _LOGGER.warning(
                "The compressed copy of %s is out of date and could not be replaced "
                "or removed (%s). Browsers may load an older panel until it is deleted",
                script.name,
                error,
            )
        else:
            _LOGGER.debug(
                "Serving %s uncompressed; its compressed copy could not be written (%s)",
                script.name,
                error,
            )


def _prepare_assets(frontend_path: Path) -> str:
    """Refresh each script's gzip copy and return the panel script's fingerprint.

    The static path is served with a month-long cache lifetime, so the panel
    URL has to change whenever the script does. Builds between releases share
    one version, which is why the URL also carries this fingerprint. It covers
    the script's modification time too: the files on disk can change while the
    running Integration still advertises the old URL, and a browser that caches
    that response must never meet the same URL again after a reinstall or a
    rollback.
    """
    fingerprint = ""
    for script in sorted(frontend_path.glob("*.js")):
        try:
            content = script.read_bytes()
            modified = script.stat().st_mtime_ns
        except OSError as error:
            _LOGGER.debug("Could not read %s (%s)", script.name, error)
            continue
        if script.name == PANEL_SCRIPT:
            digest = hashlib.sha256(content)
            digest.update(str(modified).encode())
            fingerprint = digest.hexdigest()[:12]
        _refresh_gzip_copy(script, content)
    return fingerprint


def _remove_gzip_copies(frontend_path: Path) -> None:
    """Leave no copy on disk while Home Assistant is stopped.

    Releases before the copies existed serve them without checking them, so a
    copy that outlived a downgrade would replace that release's own panel.
    """
    for copy in frontend_path.glob("*.js.gz"):
        with suppress(OSError):
            copy.unlink()


async def async_register_panel(hass: HomeAssistant, sidebar_title: str) -> None:
    frontend_path = FRONTEND_PATH
    fingerprint = await hass.async_add_executor_job(_prepare_assets, frontend_path)
    domain_data = hass.data.setdefault(DOMAIN, {})
    if not domain_data.get(DATA_STATIC_REGISTERED):
        # The route outlives a reload, and a second registration is accepted but
        # never reached, so register it and its clean-up once for the process.
        try:
            await hass.http.async_register_static_paths(
                [
                    StaticPathConfig(
                        STATIC_URL_BASE,
                        str(frontend_path),
                        True,
                    )
                ]
            )
        except RuntimeError:
            # Nothing will serve the copies, or remove them at stop.
            await hass.async_add_executor_job(_remove_gzip_copies, frontend_path)
        else:

            async def _remove_copies(_event: Event) -> None:
                await hass.async_add_executor_job(_remove_gzip_copies, frontend_path)

            hass.bus.async_listen_once(EVENT_HOMEASSISTANT_STOP, _remove_copies)
            domain_data[DATA_STATIC_REGISTERED] = True

    await panel_custom.async_register_panel(
        hass,
        webcomponent_name=PANEL_COMPONENT_NAME,
        frontend_url_path=PANEL_URL_PATH,
        module_url=f"{PANEL_MODULE_URL}-{fingerprint}" if fingerprint else PANEL_MODULE_URL,
        sidebar_title=sidebar_title,
        sidebar_icon=PANEL_ICON,
        config={"panel_path": PANEL_URL_PATH},
        require_admin=True,
    )


def async_remove_panel(hass: HomeAssistant) -> None:
    frontend.async_remove_panel(hass, PANEL_URL_PATH)
