"""Live updates must follow the App's real event journal when it restarts lower."""

from __future__ import annotations

import asyncio
import logging
from pathlib import Path
import shutil

import aiohttp
from aiohttp import web
from fastapi import HTTPException
from homeassistant.core import callback
import pytest
import pytest_asyncio

from codex_bridge_service.event_store import (
    BridgeEventStore,
    EventCursorExpiredError,
)
from codex_bridge_service.routes import runtime_events
from custom_components.codex_bridge.bridge_api import BridgeApiClient
from custom_components.codex_bridge.const import DOMAIN
from custom_components.codex_bridge.event_broker import EventBroker, EventSubscription
from custom_components.codex_bridge.task_events import TaskEventForwarder
from test_bridge_api import TOKEN, _fixture

TASK_ID = "a" * 32
RESTARTED = {
    "type": "snapshot_required",
    "reason": "journal_restarted",
    "scope": "global",
}


class _App:
    """Serve a real event journal that a test can back up, restore or replace."""

    def __init__(self, directory: Path) -> None:
        self._path = directory / "events.sqlite3"
        self._store: BridgeEventStore | None = None
        self._written = 0
        self.reads: list[tuple[str, dict[str, str]]] = []
        self.start()

    @property
    def store(self) -> BridgeEventStore:
        assert self._store is not None
        return self._store

    def start(self) -> None:
        self._store = BridgeEventStore(self._path)

    def stop(self) -> None:
        if self._store is not None:
            self._store.close()
            self._store = None

    def back_up(self, name: str = "older") -> Path:
        self.stop()
        backup = self._path.with_suffix(f".{name}")
        shutil.copyfile(self._path, backup)
        self.start()
        return backup

    async def restart(self) -> None:
        self.stop()
        await asyncio.sleep(0.05)
        self.start()

    async def restore(self, backup: Path | None) -> None:
        """Restart the App with a backup's data, or with none at all."""

        self.stop()
        await asyncio.sleep(0.05)
        for path in self._path.parent.glob(f"{self._path.name}*"):
            path.unlink()
        if backup is not None:
            shutil.copyfile(backup, self._path)
        self.start()

    def newest(self) -> int:
        return self.store.replay(
            after_cursor=0, scopes=("thread",), thread_ids=("none",)
        ).next_cursor

    async def waited_on(self) -> None:
        """Return once Home Assistant has caught up and waits for new events."""

        async with asyncio.timeout(2):
            while not any(path == "/events/wait" for path, _query in self.reads):
                await asyncio.sleep(0.01)

    def write(
        self, count: int = 1, *, thread_id: str = "thr_1", task_run: str | None = None
    ) -> int:
        """Append chat updates, or one task result, and return the last cursor."""

        cursor = 0
        for _ in range(count):
            self._written += 1
            cursor = self.store.append(
                operation_key=f"test:{self._written}",
                scope="thread",
                thread_id=thread_id,
                event_type="task.result" if task_run else "message.created",
                payload=(
                    {"task_id": TASK_ID, "run_id": task_run, "status": "completed"}
                    if task_run
                    else {"text": f"update {self._written}"}
                ),
            ).cursor
        return cursor

    async def handle(self, request: web.Request) -> web.StreamResponse:
        if request.path == "/ready":
            return web.json_response(_fixture("ready_v1.json"))
        self.reads.append((request.path, dict(request.query)))
        for _ in range(50):
            if self._store is None:
                break
            status, payload = self._read(request)
            if status != 200 or payload["events"] or request.path == "/events/replay":
                return web.json_response(payload, status=status)
            await asyncio.sleep(0.01)
        else:
            return web.json_response(payload)
        assert request.transport is not None
        request.transport.abort()
        return web.Response()

    def _read(self, request: web.Request) -> tuple[int, dict]:
        scopes, thread_ids = runtime_events._normalize_filters(
            request.query.getall("scope", None), request.query.getall("thread_id", None)
        )
        arguments = {
            "after_cursor": int(request.query["after"]),
            "scopes": scopes,
            "thread_ids": thread_ids,
            "limit": int(request.query["limit"]),
        }
        try:
            batch = (
                self.store.replay(**arguments)
                if request.path == "/events/replay"
                else self.store.wait(**arguments, timeout_seconds=0)
            )
        except EventCursorExpiredError as error:
            problem: HTTPException = runtime_events._cursor_expired(error)
            return problem.status_code, {"detail": problem.detail}
        return 200, runtime_events._project_batch(batch).model_dump(mode="json")


class _Store:
    """Home Assistant's saved cursor, which outlives a reload."""

    def __init__(self) -> None:
        self.saved: dict | None = None
        self.failures = 0

    async def async_load(self) -> dict | None:
        return self.saved

    async def async_save(self, data: dict) -> None:
        if self.failures:
            self.failures -= 1
            raise OSError("storage unavailable")
        self.saved = dict(data)


class _HomeAssistant:
    """The Integration's stream and task events, with both saved cursors."""

    def __init__(self, hass, client: BridgeApiClient) -> None:
        self._hass = hass
        self._client = client
        self.stream_store = _Store()
        self.task_store = _Store()
        self.task_runs: list[str] = []
        self.broker: EventBroker | None = None
        self._forwarder: TaskEventForwarder | None = None
        hass.bus.async_listen(
            f"{DOMAIN}_task_result",
            callback(lambda event: self.task_runs.append(event.data["run_id"])),
        )

    async def start(self) -> None:
        self.broker = EventBroker(
            self._client, store=self.stream_store, reconnect_delay=lambda _: 0.01
        )
        self._forwarder = TaskEventForwarder(self._hass, self.broker, self.task_store)
        await self._forwarder.async_start()
        await self.broker.async_start()

    async def stop(self) -> None:
        if self.broker is not None and self._forwarder is not None:
            await self.broker.async_close()
            await self._forwarder.async_close()
            self.broker = self._forwarder = None

    def subscribe(self, after: int | None = None) -> EventSubscription:
        assert self.broker is not None
        return self.broker.subscribe(after=self.cursor if after is None else after)

    @property
    def cursor(self) -> int:
        assert self.broker is not None
        return self.broker.connection_status["cursor"]

    async def reach(self, cursor: int) -> None:
        async with asyncio.timeout(2):
            while (
                self.cursor != cursor
                or self.stream_store.saved is None
                or (self.stream_store.saved["cursor"] != cursor)
            ):
                await asyncio.sleep(0.01)
        await self._hass.async_block_till_done()


@pytest.fixture
def app(tmp_path):
    app = _App(tmp_path)
    yield app
    app.stop()


@pytest_asyncio.fixture
async def ha(hass, app, bridge_server_factory):
    server = await bridge_server_factory(app.handle)
    async with aiohttp.ClientSession() as session:
        client = BridgeApiClient(session, str(server.make_url("")), TOKEN)
        await client.async_ready()
        ha = _HomeAssistant(hass, client)
        yield ha
        await ha.stop()


async def _next(subscription: EventSubscription, kind: str) -> dict:
    async with asyncio.timeout(2):
        while True:
            envelope = await subscription.get()
            if envelope["type"] == kind:
                return envelope


def _task_cursor(ha: _HomeAssistant) -> int:
    assert ha.task_store.saved is not None
    return ha.task_store.saved["cursor"]


async def _saved_ahead_of_backup(app: _App, ha: _HomeAssistant) -> Path:
    """Leave both saved cursors at 9 and return an App backup that ends at 3."""

    app.write(2)
    app.write(task_run="run_before_backup")
    backup = app.back_up()
    app.write(5)
    app.write(task_run="run_after_backup")
    await ha.start()
    await ha.reach(9)
    assert ha.task_runs == ["run_before_backup", "run_after_backup"]
    assert ha.task_store.saved == {"cursor": 9}
    return backup


@pytest.mark.parametrize("ha_restarts", [False, True])
@pytest.mark.parametrize("written_before_reconnect", [0, 5, 6, 9])
async def test_restored_backup_resumes_live_updates_and_task_events(
    app, ha, caplog, ha_restarts, written_before_reconnect
) -> None:
    backup = await _saved_ahead_of_backup(app, ha)
    page = ha.subscribe()
    if ha_restarts:
        await ha.stop()
    await app.restore(backup)
    # The App can keep working before Home Assistant returns, so its restored
    # journal can end below, at or above the saved cursor.
    newest = app.write(written_before_reconnect) or 3
    if ha_restarts:
        await ha.start()
        page = ha.subscribe(after=9)

    assert await _next(page, "snapshot_required") == {**RESTARTED, "cursor": newest}
    await ha.reach(newest)
    assert _task_cursor(ha) == newest

    page = ha.subscribe()
    app.write(task_run="run_after_restore")
    assert (await _next(page, "event"))["event"].cursor == newest + 1
    await ha.reach(newest + 1)
    assert _task_cursor(ha) == newest + 1
    # Task results that the backup brought back are not announced again.
    assert ha.task_runs == [
        "run_before_backup",
        "run_after_backup",
        "run_after_restore",
    ]
    assert [
        record.levelno
        for record in caplog.records
        if "event history restarted" in record.getMessage()
    ] == [logging.WARNING]


async def test_new_empty_journal_resumes_from_its_first_event(app, ha) -> None:
    await _saved_ahead_of_backup(app, ha)
    page = ha.subscribe()
    await app.restore(None)

    assert await _next(page, "snapshot_required") == {**RESTARTED, "cursor": 0}
    await ha.reach(0)
    app.write(task_run="run_1")
    await ha.reach(1)

    assert ha.task_runs[-1] == "run_1"
    assert _task_cursor(ha) == 1


@pytest.mark.parametrize("ha_restarts", [False, True])
@pytest.mark.parametrize("first_start", ["empty", "used", "older_backup"])
async def test_second_restore_does_not_announce_old_task_results_again(
    app, ha, first_start, ha_restarts
) -> None:
    """A reinstalled App, or the wrong backup, can come before the right backup."""

    older = await _saved_ahead_of_backup(app, ha)
    newer = app.back_up("newer")
    await app.restore(older if first_start == "older_backup" else None)
    position = app.write(2) if first_start == "used" else app.newest()
    await ha.reach(position)
    if ha_restarts:
        await ha.stop()
    await app.restore(newer)
    if ha_restarts:
        await ha.start()
    await ha.reach(9)
    app.write(task_run="run_after_restore")
    await ha.reach(10)

    assert ha.task_runs == [
        "run_before_backup",
        "run_after_backup",
        "run_after_restore",
    ]


async def test_cursor_saved_by_an_earlier_version_recovers(app, ha) -> None:
    backup = await _saved_ahead_of_backup(app, ha)
    await ha.stop()
    ha.stream_store.saved = {"cursor": 9}
    await app.restore(backup)
    await ha.start()

    assert (await _next(ha.subscribe(after=9), "snapshot_required"))["cursor"] == 3
    app.write(task_run="run_after_restore")
    await ha.reach(4)
    assert ha.task_runs[-1] == "run_after_restore"


async def test_healthy_journal_keeps_its_position_and_records_its_event(
    app, ha
) -> None:
    await _saved_ahead_of_backup(app, ha)
    await ha.stop()
    saved = ha.stream_store.saved
    assert saved is not None and saved["event_id"]
    ha.stream_store.saved = {"cursor": 9}
    app.reads.clear()
    await ha.start()
    page = ha.subscribe()
    await app.waited_on()

    assert ha.stream_store.saved == saved
    assert app.reads[:2] == [
        ("/events/replay", {"after": "8", "limit": "1"}),
        ("/events/replay", {"after": "9", "limit": "256"}),
    ]
    app.write()
    assert (await _next(page, "event"))["event"].cursor == 10
    assert not page.closed


async def test_deleting_the_newest_chat_is_not_a_restart(app, ha) -> None:
    app.write(2)
    app.write(2, thread_id="thr_deleted")
    await ha.start()
    await ha.reach(4)
    page = ha.subscribe()
    await app.restart()
    app.store.purge_thread("thr_deleted")
    app.reads.clear()
    await app.waited_on()
    app.write()

    assert (await _next(page, "event"))["event"].cursor == 5
    await ha.reach(5)
    assert not page.closed


async def test_task_cursor_is_saved_before_the_stream_moves(app, ha) -> None:
    backup = await _saved_ahead_of_backup(app, ha)
    page = ha.subscribe()
    ha.task_store.failures = 2
    await app.restore(backup)

    assert (await _next(page, "snapshot_required"))["cursor"] == 3
    assert ha.task_store.failures == 0
    app.write(task_run="run_after_restore")
    await ha.reach(4)
    assert _task_cursor(ha) == 4
    assert ha.task_runs[-1] == "run_after_restore"


async def test_recovered_journal_is_not_reset_again(app, ha, caplog) -> None:
    await app.restore(await _saved_ahead_of_backup(app, ha))
    await ha.reach(3)
    page = ha.subscribe()
    app.write()
    await ha.reach(4)
    for _ in range(2):
        await app.restart()
        app.reads.clear()
        await app.waited_on()
        # One check and one read for each reconnection, then the normal wait.
        assert [path for path, _query in app.reads[:3]] == [
            "/events/replay",
            "/events/replay",
            "/events/wait",
        ]
    app.write()

    assert [(await _next(page, "event"))["event"].cursor for _ in range(2)] == [4, 5]
    assert caplog.text.count("event history restarted") == 1


async def test_page_with_a_cursor_from_before_the_restart_is_resynced(app, ha) -> None:
    await app.restore(await _saved_ahead_of_backup(app, ha))
    await ha.reach(3)
    stale_page = ha.subscribe(after=9)
    current_page = ha.subscribe()

    envelope = await _next(stale_page, "snapshot_required")
    assert envelope == {**RESTARTED, "cursor": 3}
    assert not current_page.closed


async def test_page_that_read_ahead_of_the_stream_is_not_resynced(app, ha) -> None:
    app.write(3)
    await ha.start()
    await ha.reach(3)
    # The page reads the App directly, so it can be first to see an event.
    newest = app.write(2)
    page = ha.subscribe(after=newest)
    await ha.reach(newest)
    app.write()

    assert (await _next(page, "event"))["event"].cursor == newest + 1
    assert not page.closed
