"""Panel registration and the static files the panel loads."""

from __future__ import annotations

import gzip
import hashlib
import logging
import os
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest

from homeassistant.const import EVENT_HOMEASSISTANT_STOP
from homeassistant.setup import async_setup_component

from custom_components.codex_bridge import panel
from custom_components.codex_bridge.const import PANEL_MODULE_URL, STATIC_URL_BASE

PANEL_SOURCE = b"export const panel = 'current';\n" * 64
WORKER_SOURCE = b"export const worker = 'current';\n" * 64
WORKER_SCRIPT = "codex-bridge-pdf-worker.js"
LICENCE = "xterm-LICENSE.txt"
MODIFIED_NS = 1_700_000_000_000_000_000
FINGERPRINT = hashlib.sha256(PANEL_SOURCE + str(MODIFIED_NS).encode()).hexdigest()[:12]


@pytest.fixture
def frontend_path(tmp_path: Path) -> Path:
    folder = tmp_path / "frontend"
    folder.mkdir()
    (folder / panel.PANEL_SCRIPT).write_bytes(PANEL_SOURCE)
    os.utime(folder / panel.PANEL_SCRIPT, ns=(MODIFIED_NS, MODIFIED_NS))
    (folder / WORKER_SCRIPT).write_bytes(WORKER_SOURCE)
    (folder / LICENCE).write_text("licence", encoding="utf-8")
    return folder


def _names(folder: Path) -> set[str]:
    return {path.name for path in folder.iterdir()}


def test_each_script_gets_a_gzip_copy_and_the_panel_script_a_fingerprint(
    frontend_path: Path,
) -> None:
    assert panel._prepare_assets(frontend_path) == FINGERPRINT

    assert _names(frontend_path) == {
        panel.PANEL_SCRIPT,
        f"{panel.PANEL_SCRIPT}.gz",
        WORKER_SCRIPT,
        f"{WORKER_SCRIPT}.gz",
        LICENCE,
    }
    panel_copy = (frontend_path / f"{panel.PANEL_SCRIPT}.gz").read_bytes()
    assert gzip.decompress(panel_copy) == PANEL_SOURCE
    assert len(panel_copy) < len(PANEL_SOURCE)
    assert (
        gzip.decompress((frontend_path / f"{WORKER_SCRIPT}.gz").read_bytes())
        == WORKER_SOURCE
    )


@pytest.mark.parametrize(
    "stale",
    [
        gzip.compress(b"export const panel = 'older';\n"),
        gzip.compress(PANEL_SOURCE)[:-9],
        b"not gzip at all",
        b"",
    ],
    ids=["older release", "truncated", "not gzip", "empty"],
)
def test_a_copy_that_does_not_match_its_script_is_replaced(
    frontend_path: Path, stale: bytes
) -> None:
    copy = frontend_path / f"{panel.PANEL_SCRIPT}.gz"
    copy.write_bytes(stale)

    with patch.object(panel.os, "replace", wraps=os.replace) as replaced:
        panel._prepare_assets(frontend_path)

    assert gzip.decompress(copy.read_bytes()) == PANEL_SOURCE
    # Written beside the copy and moved into place, so no request meets part of a file.
    replaced.assert_any_call(frontend_path / f"{panel.PANEL_SCRIPT}.gz.tmp", copy)
    assert not (frontend_path / f"{panel.PANEL_SCRIPT}.gz.tmp").exists()


def test_the_fingerprint_is_new_for_each_installation(frontend_path: Path) -> None:
    script = frontend_path / panel.PANEL_SCRIPT
    # A restart leaves the URL alone, so browsers keep the copy they hold.
    assert panel._prepare_assets(frontend_path) == FINGERPRINT
    assert panel._prepare_assets(frontend_path) == FINGERPRINT

    # The same build installed again must not come back under a URL that a
    # browser may hold another response for.
    later = MODIFIED_NS + 1_000_000_000
    os.utime(script, ns=(later, later))
    reinstalled = panel._prepare_assets(frontend_path)

    script.write_bytes(PANEL_SOURCE + b"// rebuilt\n")
    os.utime(script, ns=(MODIFIED_NS, MODIFIED_NS))
    rebuilt = panel._prepare_assets(frontend_path)

    assert len({FINGERPRINT, reinstalled, rebuilt}) == 3
    for value in (reinstalled, rebuilt):
        assert len(value) == 12
        int(value, 16)


def test_a_current_copy_is_left_alone(frontend_path: Path) -> None:
    panel._prepare_assets(frontend_path)

    with (
        patch.object(panel.os, "open", wraps=os.open) as opened,
        patch.object(panel.os, "replace", wraps=os.replace) as replaced,
    ):
        assert panel._prepare_assets(frontend_path) == FINGERPRINT

    opened.assert_not_called()
    replaced.assert_not_called()


def test_a_stale_copy_that_cannot_be_replaced_is_removed(
    frontend_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    copy = frontend_path / f"{panel.PANEL_SCRIPT}.gz"
    copy.write_bytes(gzip.compress(b"export const panel = 'older';\n"))

    with (
        caplog.at_level(logging.DEBUG, logger=panel.__name__),
        patch.object(panel.os, "open", side_effect=OSError(30, "Read-only file system")),
    ):
        assert panel._prepare_assets(frontend_path) == FINGERPRINT

    # The script is still served, uncompressed, and nothing stale is left to serve.
    assert _names(frontend_path) == {panel.PANEL_SCRIPT, WORKER_SCRIPT, LICENCE}
    assert {record.levelno for record in caplog.records} == {logging.DEBUG}


def test_a_stale_copy_that_cannot_be_removed_is_reported(
    frontend_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    copy = frontend_path / f"{panel.PANEL_SCRIPT}.gz"
    stale = gzip.compress(b"export const panel = 'older';\n")
    copy.write_bytes(stale)

    with (
        caplog.at_level(logging.DEBUG, logger=panel.__name__),
        patch.object(panel.os, "open", side_effect=OSError(30, "Read-only file system")),
        patch.object(Path, "unlink", side_effect=OSError(30, "Read-only file system")),
    ):
        assert panel._prepare_assets(frontend_path) == FINGERPRINT

    assert copy.read_bytes() == stale
    warnings = [record for record in caplog.records if record.levelno == logging.WARNING]
    assert len(warnings) == 1
    assert panel.PANEL_SCRIPT in warnings[0].getMessage()
    assert "out of date" in warnings[0].getMessage()


@pytest.mark.skipif(not hasattr(os, "O_NOFOLLOW"), reason="needs O_NOFOLLOW")
def test_the_temporary_file_is_never_written_through_a_link(
    frontend_path: Path, tmp_path: Path
) -> None:
    elsewhere = tmp_path / "elsewhere.txt"
    elsewhere.write_text("keep", encoding="utf-8")
    temporary = frontend_path / f"{panel.PANEL_SCRIPT}.gz.tmp"
    temporary.symlink_to(elsewhere)

    panel._prepare_assets(frontend_path)

    assert elsewhere.read_text(encoding="utf-8") == "keep"
    assert not os.path.lexists(temporary)
    # The link is cleared, so the next start writes the copy normally.
    panel._prepare_assets(frontend_path)
    copy = frontend_path / f"{panel.PANEL_SCRIPT}.gz"
    assert gzip.decompress(copy.read_bytes()) == PANEL_SOURCE


async def test_static_path_serves_the_gzip_copy_with_a_cache_lifetime(
    hass, hass_client_no_auth, frontend_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(panel, "FRONTEND_PATH", frontend_path)
    assert await async_setup_component(hass, "http", {})
    with patch.object(
        panel.panel_custom, "async_register_panel", new=AsyncMock()
    ) as register:
        await panel.async_register_panel(hass, "Codex")

    # The fingerprint makes the long cache lifetime safe between releases.
    registered = register.await_args.kwargs
    assert registered["module_url"] == f"{PANEL_MODULE_URL}-{FINGERPRINT}"
    assert registered["require_admin"] is True

    client = await hass_client_no_auth()
    for script, source in (
        (panel.PANEL_SCRIPT, PANEL_SOURCE),
        (WORKER_SCRIPT, WORKER_SOURCE),
    ):
        url = f"{STATIC_URL_BASE}/{script}"
        compressed = await client.get(url, headers={"Accept-Encoding": "gzip"})
        assert compressed.status == 200
        assert compressed.headers["Content-Encoding"] == "gzip"
        assert "Accept-Encoding" in compressed.headers["Vary"]
        assert compressed.headers["Cache-Control"] == "public, max-age=2678400"
        assert "javascript" in compressed.headers["Content-Type"]
        assert int(compressed.headers["Content-Length"]) < len(source)
        assert await compressed.read() == source

        plain = await client.get(url, headers={"Accept-Encoding": "identity"})
        assert plain.status == 200
        assert "Content-Encoding" not in plain.headers
        assert plain.headers["Cache-Control"] == "public, max-age=2678400"
        assert int(plain.headers["Content-Length"]) == len(source)
        assert await plain.read() == source


def test_removing_the_copies_leaves_the_scripts_and_other_files(
    frontend_path: Path,
) -> None:
    panel._prepare_assets(frontend_path)

    panel._remove_gzip_copies(frontend_path)

    assert _names(frontend_path) == {panel.PANEL_SCRIPT, WORKER_SCRIPT, LICENCE}
    # Nothing to remove is not an error.
    panel._remove_gzip_copies(frontend_path)


async def test_copies_exist_only_while_home_assistant_runs(
    hass, frontend_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(panel, "FRONTEND_PATH", frontend_path)
    assert await async_setup_component(hass, "http", {})
    with (
        patch.object(panel.panel_custom, "async_register_panel", new=AsyncMock()),
        patch.object(
            hass.http,
            "async_register_static_paths",
            wraps=hass.http.async_register_static_paths,
        ) as register_static,
    ):
        await panel.async_register_panel(hass, "Codex")
        stop_listeners = hass.bus.async_listeners()[EVENT_HOMEASSISTANT_STOP]
        # A reload registers the panel again in the same process. Home Assistant
        # would accept a second route without complaint, so count the calls.
        await panel.async_register_panel(hass, "Codex")
    assert register_static.await_count == 1
    assert hass.bus.async_listeners()[EVENT_HOMEASSISTANT_STOP] == stop_listeners
    assert f"{panel.PANEL_SCRIPT}.gz" in _names(frontend_path)

    hass.bus.async_fire(EVENT_HOMEASSISTANT_STOP)
    await hass.async_block_till_done()

    # A release that does not check the copies must never find one.
    assert _names(frontend_path) == {panel.PANEL_SCRIPT, WORKER_SCRIPT, LICENCE}


async def test_no_copy_is_left_when_the_static_path_cannot_be_registered(
    hass, frontend_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(panel, "FRONTEND_PATH", frontend_path)
    assert await async_setup_component(hass, "http", {})
    stop_listeners = hass.bus.async_listeners().get(EVENT_HOMEASSISTANT_STOP, 0)
    with (
        patch.object(
            panel.panel_custom, "async_register_panel", new=AsyncMock()
        ) as register,
        patch.object(
            hass.http,
            "async_register_static_paths",
            new=AsyncMock(side_effect=RuntimeError("router is frozen")),
        ) as register_static,
    ):
        await panel.async_register_panel(hass, "Codex")
        # Nothing would remove a copy at stop, so none is left behind.
        assert _names(frontend_path) == {panel.PANEL_SCRIPT, WORKER_SCRIPT, LICENCE}
        # A reload tries the registration again.
        await panel.async_register_panel(hass, "Codex")

    assert register_static.await_count == 2
    assert register.await_count == 2
    assert hass.bus.async_listeners().get(EVENT_HOMEASSISTANT_STOP, 0) == stop_listeners
    assert _names(frontend_path) == {panel.PANEL_SCRIPT, WORKER_SCRIPT, LICENCE}


async def test_panel_keeps_the_versioned_url_when_its_script_cannot_be_read(
    hass, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    empty = tmp_path / "frontend"
    empty.mkdir()
    monkeypatch.setattr(panel, "FRONTEND_PATH", empty)
    assert await async_setup_component(hass, "http", {})
    with patch.object(
        panel.panel_custom, "async_register_panel", new=AsyncMock()
    ) as register:
        await panel.async_register_panel(hass, "Codex")

    assert register.await_args.kwargs["module_url"] == PANEL_MODULE_URL
    assert _names(empty) == set()
