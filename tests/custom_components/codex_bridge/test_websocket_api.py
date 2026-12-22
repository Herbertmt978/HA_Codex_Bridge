"""Safe Home Assistant WebSocket contracts for the v1 event broker."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import aiohttp
import probatio
import pytest
from aiohttp import web

from custom_components.codex_bridge.bridge_api import (
    BridgeApiClient,
    BridgeApiConflictError,
    BridgeApiError,
    BridgeApiGoneError,
    BridgeApiMcpDisabledError,
    BridgeApiProblemError,
)
from custom_components.codex_bridge.const import DOMAIN
from custom_components.codex_bridge.event_broker import EventBroker, EventRecord
from custom_components.codex_bridge.runtime import CodexBridgeRuntime
from custom_components.codex_bridge.protocol import ProblemRecord
from custom_components.codex_bridge.websocket_api import (
    ws_add_stdio_mcp,
    ws_answer_interaction,
    ws_answer_mcp_form,
    ws_decide_interaction,
    ws_get_config,
    ws_get_event_status,
    ws_get_events,
    ws_get_automation,
    ws_get_status,
    ws_git_review,
    ws_consume_reset_credit,
    ws_create_automation,
    ws_login_mcp,
    ws_list_stdio_packages,
    ws_list_artifacts,
    ws_preview_artifact,
    ws_run_automation,
    ws_rollback_stdio_mcp,
    ws_send_prompt,
    ws_search_transcript,
    ws_start_auth_login,
    ws_subscribe_events,
    ws_unsubscribe_events,
    ws_update_stdio_mcp,
    ws_update_thread,
    ws_fork_thread,
    ws_move_thread_project,
    ws_create_chat_section,
    ws_update_chat_section,
    ws_delete_chat_section,
)

FIXTURES = Path(__file__).parents[2] / "fixtures"


def _event(
    cursor: int,
    *,
    scope: str = "auth",
    thread_id: str | None = None,
) -> EventRecord:
    return EventRecord.from_payload(
        {
            "cursor": cursor,
            "event_id": f"evt_{cursor}",
            "scope": scope,
            "thread_id": thread_id,
            "event_type": f"{scope}.updated",
            "payload": {"state": "pending"},
            "timestamp": "2026-07-13T12:00:00Z",
        }
    )


def _long_assistant_event(cursor: int = 1) -> tuple[EventRecord, str]:
    code = 'Set(varStatus, "Status.Value"); // λ🧪\n' * 7_000
    text = f"```powerfx\n{code}Run completed ✅\n```\nEND_OF_LONG_REPLY"
    event = EventRecord.from_payload(
        {
            "cursor": cursor,
            "event_id": f"evt_{cursor}",
            "scope": "thread",
            "thread_id": "thr_1",
            "event_type": "message.completed",
            "payload": {"run_id": "run_long", "role": "assistant", "text": text},
            "timestamp": "2026-10-05T12:00:00Z",
        }
    )
    return event, text


class _Connection:
    def __init__(self) -> None:
        self.subscriptions = {}
        self.results: list[tuple[int, object]] = []
        self.errors: list[tuple[int, str, str]] = []
        self.events: list[tuple[int, object]] = []

    def send_result(self, message_id: int, result=None) -> None:
        self.results.append((message_id, result))

    def send_error(self, message_id: int, code: str, message: str) -> None:
        self.errors.append((message_id, code, message))

    def send_event(self, message_id: int, event: object) -> None:
        self.events.append((message_id, event))


class _Hass:
    def __init__(self, runtime: CodexBridgeRuntime) -> None:
        loaded = [SimpleNamespace(runtime_data=runtime)]
        self.config_entries = SimpleNamespace(async_loaded_entries=lambda _domain: loaded)
        self.tasks: list[asyncio.Task[None]] = []

    def async_create_task(self, target) -> asyncio.Task[None]:
        task = asyncio.create_task(target)
        self.tasks.append(task)
        return task

    def async_create_background_task(
        self, target, _name, *, eager_start=True
    ) -> asyncio.Task[None]:
        return self.async_create_task(target)

    async def finish(self) -> None:
        await asyncio.gather(*self.tasks, return_exceptions=True)


def _runtime(*, queue_size: int = 256) -> tuple[CodexBridgeRuntime, EventBroker]:
    client = AsyncMock()
    client.async_refresh_ready.return_value = SimpleNamespace(capabilities=())
    client.negotiated_api_version = 1
    broker = EventBroker(client, initial_cursor=0, queue_size=queue_size)
    return (
        CodexBridgeRuntime("entry", "Codex", client, "supervisor", "a" * 32, 1, broker),
        broker,
    )


@pytest.mark.parametrize(
    ("error_code", "status", "safe_message"),
    [
        (
            "git_base_ref_required",
            400,
            "Choose a base branch before reviewing branch changes",
        ),
        (
            "git_state_changed",
            409,
            "Git changed while you were opening the diff. Refresh the file list and try again",
        ),
        (
            "git_unavailable",
            503,
            "Git review is unavailable in this App",
        ),
    ],
)
async def test_git_review_preserves_known_bridge_problem_through_websocket(
    error_code: str,
    status: int,
    safe_message: str,
    bridge_server_factory,
) -> None:
    ready = json.loads((FIXTURES / "ready_v1.json").read_text(encoding="utf-8"))
    if "git_review_v1" not in ready["capabilities"]:
        ready["capabilities"].append("git_review_v1")

    async def handler(request: web.Request) -> web.Response:
        if request.path == "/ready":
            return web.json_response(ready)
        return web.json_response(
            {"detail": {"code": error_code, "message": "private-token-sentinel"}},
            status=status,
        )

    server = await bridge_server_factory(handler)
    runtime, _broker = _runtime()
    async with aiohttp.ClientSession() as session:
        client = BridgeApiClient(
            session,
            str(server.make_url("")),
            "bridge-token-0123456789abcdef0123456789",
        )
        await client.async_ready()
        runtime.client = client
        hass = _Hass(runtime)
        connection = _Connection()

        ws_git_review(
            hass,
            connection,
            {
                "id": 98,
                "type": f"{DOMAIN}/git_review",
                "thread_id": "thread-safe",
                "scope": "unstaged",
            },
        )
        await hass.finish()

    assert connection.errors == [(98, error_code, safe_message)]
    assert connection.results == []
    assert "private-token-sentinel" not in repr(connection.errors)


@pytest.mark.parametrize(
    "search_request",
    json.loads(
        (Path(__file__).resolve().parents[2] / "fixtures" / "transcript_search_requests.json")
        .read_text(encoding="utf-8")
    ).values(),
)
async def test_panel_transcript_search_contract_is_accepted_and_forwarded(search_request) -> None:
    """Validate the same initial and paginated requests asserted by the panel tests."""
    runtime, _broker = _runtime()
    hass = _Hass(runtime)
    connection = _Connection()
    runtime.client.async_search_transcript.return_value = {"results": []}
    message = ws_search_transcript._ws_schema(
        {"id": 92, "type": f"{DOMAIN}/search_transcript", **search_request}
    )

    ws_search_transcript(hass, connection, message)
    await hass.finish()

    runtime.client.async_search_transcript.assert_awaited_once_with(
        search_request["query"],
        include_archived=search_request["include_archived"],
        limit=search_request["limit"],
        before_cursor=search_request.get("before_cursor"),
    )
    assert connection.errors == []
    assert connection.results == [(92, {"results": []})]
    with pytest.raises(probatio.Invalid):
        ws_search_transcript._ws_schema(
            {"id": 92, "type": f"{DOMAIN}/search_transcript", "q": search_request["query"]}
        )


async def test_v1_subscription_acknowledges_and_forwards_auth_without_a_chat() -> None:
    runtime, broker = _runtime()
    hass = _Hass(runtime)
    connection = _Connection()

    ws_subscribe_events(
        hass,
        connection,
        {
            "id": 5,
            "type": f"{DOMAIN}/subscribe_events",
            "after": 0,
            "scopes": ["auth"],
        },
    )
    await asyncio.sleep(0)
    broker._publish_event(_event(1))
    await asyncio.sleep(0)
    connection.subscriptions[5]()
    await hass.finish()

    assert connection.results == [(5, {"subscription_id": 5, "api_version": 1})]
    assert connection.events == [
        (
            5,
            {
                "type": "event",
                "event": {
                    "cursor": 1,
                    "event_id": "evt_1",
                    "scope": "auth",
                    "thread_id": None,
                    "event_type": "auth.updated",
                    "payload": {"state": "pending"},
                    "timestamp": "2026-07-13T12:00:00Z",
                },
            },
        )
    ]


async def test_chat_navigation_websocket_forwards_revision_and_enforces_limits() -> None:
    runtime, _broker = _runtime()
    hass = _Hass(runtime)
    connection = _Connection()
    runtime.client.async_update_thread.return_value = {"thread_id": "thr_safe"}

    ws_update_thread(
        hass,
        connection,
        {
            "id": 91,
            "type": f"{DOMAIN}/update_thread",
            "thread_id": "thr_safe",
            "pinned": True,
            "unread": False,
            "section_id": "sec_research",
            "navigation_revision": 7,
        },
    )
    await hass.finish()

    runtime.client.async_update_thread.assert_awaited_once_with(
        "thr_safe",
        {
            "pinned": True,
            "unread": False,
            "section_id": "sec_research",
            "navigation_revision": 7,
        },
    )
    assert connection.results == [(91, {"thread_id": "thr_safe"})]
    with pytest.raises(probatio.Invalid):
        ws_update_thread._ws_schema(
            {
                "type": f"{DOMAIN}/update_thread",
                "thread_id": "thr_safe",
                "section_id": "x" * 129,
                "navigation_revision": 7,
            }
        )
    with pytest.raises(probatio.Invalid):
        ws_update_thread._ws_schema(
            {
                "type": f"{DOMAIN}/update_thread",
                "thread_id": "thr_safe",
                "pinned": True,
                "navigation_revision": 0,
            }
        )
    with pytest.raises(probatio.Invalid):
        ws_create_chat_section._ws_schema(
            {"type": f"{DOMAIN}/create_chat_section", "name": ""}
        )
    with pytest.raises(probatio.Invalid):
        ws_update_chat_section._ws_schema(
            {
                "type": f"{DOMAIN}/update_chat_section",
                "section_id": "sec_research",
                "name": "Research",
                "revision": 0,
            }
        )
    with pytest.raises(probatio.Invalid):
        ws_delete_chat_section._ws_schema(
            {
                "type": f"{DOMAIN}/delete_chat_section",
                "section_id": "sec_research",
                "revision": 0,
            }
        )


@pytest.mark.parametrize(
    ("handler", "method", "payload", "error_code", "status", "safe_message"),
    [
        (ws_update_thread, "async_update_thread", {"thread_id": "thr_safe", "pinned": True, "navigation_revision": 7}, "navigation_revision_conflict", 409, "This chat changed; refresh and try again"),
        (ws_update_thread, "async_update_thread", {"thread_id": "thr_safe", "section_id": "sec_removed", "navigation_revision": 7}, "chat_section_not_found", 404, "The selected section no longer exists"),
        (ws_update_thread, "async_update_thread", {"thread_id": "thr_safe", "pinned": True, "navigation_revision": 7}, "chat_operations_unavailable", 409, "This App version does not support chat organisation. Update it and try again"),
        (ws_create_chat_section, "async_create_chat_section", {"name": "Research"}, "chat_section_conflict", 409, "The section could not be changed. Refresh and try again"),
        (ws_delete_chat_section, "async_delete_chat_section", {"section_id": "sec_busy", "revision": 2}, "chat_section_conflict", 409, "The section could not be changed. Refresh and try again"),
        (ws_update_chat_section, "async_update_chat_section", {"section_id": "sec_safe", "name": "Research", "revision": 2}, "section_revision_conflict", 409, "This section changed; refresh and try again"),
        (ws_delete_chat_section, "async_delete_chat_section", {"section_id": "sec_safe", "revision": 2}, "section_revision_conflict", 409, "This section changed; refresh and try again"),
        (ws_update_chat_section, "async_update_chat_section", {"section_id": "sec_removed", "name": "Research", "revision": 2}, "chat_section_not_found", 404, "The selected section no longer exists"),
    ],
)
async def test_chat_navigation_public_websocket_preserves_known_rejection_codes(
    handler, method: str, payload: dict, error_code: str, status: int, safe_message: str
) -> None:
    runtime, _broker = _runtime()
    problem = ProblemRecord.from_payload(status, {"detail": {"code": error_code, "message": "private-token-sentinel"}})
    getattr(runtime.client, method).side_effect = BridgeApiProblemError(problem=problem)
    hass = _Hass(runtime)
    connection = _Connection()

    handler(hass, connection, {"id": 94, "type": f"{DOMAIN}/{method.removeprefix('async_')}", **payload})
    await hass.finish()

    assert connection.errors == [(94, error_code, safe_message)]
    assert connection.results == []
    assert getattr(runtime.client, method).await_count == 1
    assert "private-token-sentinel" not in repr(connection.errors)


@pytest.mark.parametrize(
    ("handler", "method", "payload"),
    [
        (ws_update_thread, "async_update_thread", {"thread_id": "thr_safe", "pinned": True, "navigation_revision": 7}),
        (ws_create_chat_section, "async_create_chat_section", {"name": "Research"}),
        (ws_update_chat_section, "async_update_chat_section", {"section_id": "sec_safe", "name": "Research", "revision": 2}),
        (ws_delete_chat_section, "async_delete_chat_section", {"section_id": "sec_safe", "revision": 2}),
    ],
)
async def test_chat_navigation_public_websocket_redacts_unknown_errors(
    handler, method: str, payload: dict
) -> None:
    runtime, _broker = _runtime()
    getattr(runtime.client, method).side_effect = BridgeApiError("private-token-sentinel")
    hass = _Hass(runtime)
    connection = _Connection()

    handler(hass, connection, {"id": 95, "type": f"{DOMAIN}/{method.removeprefix('async_')}", **payload})
    await hass.finish()

    assert connection.errors == [(95, "bridge_error", "Bridge request failed")]
    assert connection.results == []
    assert "private-token-sentinel" not in repr(connection.errors)


@pytest.mark.parametrize(
    ("operation", "error_code", "status", "safe_message"),
    [
        (
            "fork",
            "not_found",
            404,
            "The requested chat or project no longer exists",
        ),
        (
            "move",
            "not_found",
            404,
            "The requested chat or project no longer exists",
        ),
        (
            "move",
            "runtime_thread_operation_unknown",
            503,
            "Codex could not confirm the chat operation. Refresh before retrying",
        ),
    ],
)
async def test_chat_operation_websocket_preserves_definitive_and_unknown_errors(
    operation: str,
    error_code: str,
    status: int,
    safe_message: str,
) -> None:
    runtime, _broker = _runtime()
    hass = _Hass(runtime)
    connection = _Connection()
    problem = ProblemRecord.from_payload(
        status, {"detail": {"code": error_code}}
    )
    if operation == "fork":
        runtime.client.async_fork_thread.side_effect = BridgeApiProblemError(
            problem=problem
        )
        ws_fork_thread(
            hass,
            connection,
            {
                "id": 92,
                "type": f"{DOMAIN}/fork_thread",
                "thread_id": "thr_missing",
            },
        )
    else:
        runtime.client.async_move_thread_project.side_effect = BridgeApiProblemError(
            problem=problem
        )
        ws_move_thread_project(
            hass,
            connection,
            {
                "id": 92,
                "type": f"{DOMAIN}/move_thread_project",
                "thread_id": "thr_missing",
                "project_id": "prj_missing",
                "navigation_revision": 4,
                "workspace_artifact_ids": [],
            },
        )
    await hass.finish()

    assert connection.errors == [(92, error_code, safe_message)]
    assert connection.results == []


async def test_start_auth_login_defaults_to_non_destructive_mode() -> None:
    runtime, _broker = _runtime()
    hass = _Hass(runtime)
    connection = _Connection()
    runtime.client.async_start_auth_login = AsyncMock(
        return_value={"state": "login_starting"}
    )

    ws_start_auth_login(
        hass,
        connection,
        {"id": 4, "type": f"{DOMAIN}/start_auth_login"},
    )
    await asyncio.sleep(0)

    runtime.client.async_start_auth_login.assert_awaited_once_with(False)
    assert connection.results == [(4, {"state": "login_starting"})]


@pytest.mark.parametrize(
    ("remote_code", "expected_code", "expected_message"),
    [
        ("assist_policy_invalid", "assist_policy_invalid", "Messages in this conversation are managed by Assist. Continue in Assist, or start a new chat."),
        ("runtime_error", "bridge_error", "Bridge request failed"),
        ("private-token-sentinel", "bridge_error", "Bridge request failed"),
    ],
)
async def test_prompt_websocket_projects_only_known_assist_rejections(
    remote_code: str, expected_code: str, expected_message: str
) -> None:
    runtime, _broker = _runtime()
    problem = ProblemRecord.from_payload(
        409,
        {"detail": {"code": remote_code, "retryable": False, "message": "private-token-sentinel"}},
    )
    runtime.client.async_send_prompt = AsyncMock(side_effect=BridgeApiConflictError(problem=problem))
    hass = _Hass(runtime)
    connection = _Connection()

    ws_send_prompt(hass, connection, {
        "id": 40, "type": f"{DOMAIN}/send_prompt",
        "thread_id": "thr_assist", "prompt": "Keep my draft", "client_request_id": "request-safe",
    })
    await hass.finish()

    assert connection.errors == [(40, expected_code, expected_message)]
    assert connection.results == []
    runtime.client.async_send_prompt.assert_awaited_once_with(
        "thr_assist", "Keep my draft", client_request_id="request-safe",
    )
    assert "private-token-sentinel" not in repr(connection.errors)


async def test_web_search_mode_is_forwarded_server_side_for_prompts_and_manual_runs() -> None:
    runtime, _broker = _runtime()
    runtime.capabilities = ("web_search_v1",)
    runtime.web_search_mode = "live"
    runtime.client.async_send_prompt = AsyncMock(return_value={"run_id": "run_1"})
    runtime.client.async_run_automation = AsyncMock(
        return_value={"automation_run_id": "autrun_1"}
    )
    hass = _Hass(runtime)
    connection = _Connection()

    ws_send_prompt(
        hass,
        connection,
        {
            "id": 41,
            "type": f"{DOMAIN}/send_prompt",
            "thread_id": "thr_1",
            "prompt": "Find current information",
        },
    )
    ws_run_automation(
        hass,
        connection,
        {
            "id": 42,
            "type": f"{DOMAIN}/run_automation",
            "automation_id": "aut_1",
        },
    )
    await asyncio.sleep(0)

    runtime.client.async_send_prompt.assert_awaited_once_with(
        "thr_1",
        "Find current information",
        client_request_id=None,
        web_search="live",
    )
    runtime.client.async_run_automation.assert_awaited_once_with(
        "aut_1", web_search="live"
    )
    assert connection.results == [
        (41, {"run_id": "run_1"}),
        (42, {"automation_run_id": "autrun_1"}),
    ]


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("follow_up_mode", "queue"),
        ("follow_up_mode", "steer"),
        ("collaboration_mode", "plan"),
        ("collaboration_mode", "default"),
        ("web_search", "live"),
        ("web_search", "disabled"),
    ],
)
async def test_send_prompt_rejects_explicit_semantics_without_capability(
    field: str, value: str
) -> None:
    runtime, _broker = _runtime()
    runtime.client.async_send_prompt = AsyncMock(return_value={"run_id": "run_1"})
    hass = _Hass(runtime)
    connection = _Connection()

    ws_send_prompt(
        hass,
        connection,
        {
            "id": 43,
            "type": f"{DOMAIN}/send_prompt",
            "thread_id": "thr_1",
            "prompt": "Review",
            field: value,
        },
    )
    await hass.finish()

    assert connection.results == []
    assert connection.errors == [
        (43, "capabilities_unavailable", "Codex capabilities are temporarily unavailable")
    ]
    runtime.client.async_send_prompt.assert_not_awaited()


@pytest.mark.parametrize("configured,override", [("live", "disabled"), ("disabled", "live")])
async def test_prompt_web_search_override_replaces_configured_mode(configured, override):
    runtime, _broker = _runtime()
    runtime.capabilities = ("web_search_v1",)
    runtime.web_search_mode = configured
    runtime.client.async_send_prompt = AsyncMock(return_value={"run_id": "run_1"})
    hass = _Hass(runtime)
    connection = _Connection()
    ws_send_prompt(hass, connection, {
        "id": 44, "type": f"{DOMAIN}/send_prompt", "thread_id": "thr_1",
        "prompt": "Review", "web_search": override,
    })
    await hass.finish()
    runtime.client.async_send_prompt.assert_awaited_once_with(
        "thr_1", "Review", client_request_id=None, web_search=override,
    )
    assert connection.results == [(44, {"run_id": "run_1"})]
    assert connection.errors == []


async def test_prompt_web_search_conflict_preserves_code_and_safe_queue_guidance():
    runtime, _broker = _runtime()
    runtime.capabilities = ("web_search_v1", "prompt_queue_v1")
    runtime.client.async_send_prompt = AsyncMock(side_effect=BridgeApiProblemError(
        problem=ProblemRecord.from_payload(409, {"detail": {
            "code": "web_search_requires_queue", "retryable": False,
            "message": "private-token-sentinel",
        }}),
    ))
    hass = _Hass(runtime)
    connection = _Connection()
    ws_send_prompt(hass, connection, {
        "id": 44, "type": f"{DOMAIN}/send_prompt", "thread_id": "thr_1",
        "prompt": "Review", "web_search": "disabled", "follow_up_mode": "steer",
    })
    await hass.finish()
    assert connection.results == []
    assert connection.errors == [(44, "web_search_requires_queue",
        "Choose Queue or wait for the active response to finish to change web search")]
    runtime.client.async_send_prompt.assert_awaited_once_with(
        "thr_1", "Review", client_request_id=None,
        web_search="disabled", follow_up_mode="steer",
    )
    assert "private-token-sentinel" not in repr(connection.errors)


@pytest.mark.parametrize(
    ("capabilities", "mode", "expected_mode"),
    [
        (("web_search_v1",), "live", "live"),
        ((), "live", "live"),
        (("web_search_v1",), "disabled", "disabled"),
    ],
)
async def test_get_config_returns_persisted_web_search_preference(
    capabilities, mode, expected_mode
) -> None:
    runtime, _broker = _runtime()
    runtime.capabilities = capabilities
    runtime.web_search_mode = mode
    hass = _Hass(runtime)
    connection = _Connection()

    ws_get_config(
        hass,
        connection,
        {"id": 55, "type": f"{DOMAIN}/get_config"},
    )
    await asyncio.sleep(0)

    assert connection.results == [
        (
            55,
            {
                "panel_title": "Codex",
                "connection_type": "supervisor",
                "api_version": 1,
                "capabilities": list(capabilities),
                "web_search_mode": expected_mode,
            },
        )
    ]


async def test_status_poll_recovers_live_search_after_login_without_reload() -> None:
    runtime, _broker = _runtime()
    runtime.web_search_mode = "live"
    runtime.client.async_get_status.return_value = {
        "auth": {
            "state": "logged_out",
            "auth_mode": None,
            "auth_required": True,
        },
        "provider_capabilities": {"web_search": False},
    }
    runtime.client.async_refresh_ready.return_value = SimpleNamespace(
        capabilities=("api_v1", "automations_v1")
    )
    runtime.automation_scheduler = SimpleNamespace(web_search_mode=None)
    hass = _Hass(runtime)
    connection = _Connection()

    ws_get_status(hass, connection, {"id": 56, "type": f"{DOMAIN}/get_status"})
    await hass.finish()

    assert not runtime.supports_capability("web_search_v1")
    assert runtime._capability_refreshed_at > 0

    runtime.client.async_get_status.return_value = {
        "auth": {
            "state": "ok",
            "auth_mode": "chatgpt",
            "auth_required": False,
        },
        "provider_capabilities": {"web_search": True},
    }
    runtime.client.async_refresh_ready.return_value = SimpleNamespace(
        capabilities=("api_v1", "automations_v1", "web_search_v1")
    )
    runtime.client.async_send_prompt.return_value = {"run_id": "run_1"}
    runtime.client.async_run_automation.return_value = {
        "automation_run_id": "autrun_1"
    }
    ws_get_status(hass, connection, {"id": 59, "type": f"{DOMAIN}/get_status"})
    await hass.finish()

    assert runtime.supports_capability("web_search_v1")
    assert runtime.web_search_payload() == {"web_search": "live"}
    assert runtime.automation_scheduler.web_search_mode == "live"
    assert runtime.client.async_refresh_ready.await_count == 2

    ws_send_prompt(
        hass,
        connection,
        {
            "id": 57,
            "type": f"{DOMAIN}/send_prompt",
            "thread_id": "thr_1",
            "prompt": "Find today's weather",
        },
    )
    ws_run_automation(
        hass,
        connection,
        {
            "id": 58,
            "type": f"{DOMAIN}/run_automation",
            "automation_id": "aut_1",
        },
    )
    await hass.finish()

    runtime.client.async_send_prompt.assert_awaited_once_with(
        "thr_1",
        "Find today's weather",
        client_request_id=None,
        web_search="live",
    )
    runtime.client.async_run_automation.assert_awaited_once_with(
        "aut_1", web_search="live"
    )


async def test_create_automation_refreshes_the_local_scheduler() -> None:
    runtime, _broker = _runtime()
    runtime.client.async_create_automation = AsyncMock(
        return_value={"automation_id": "aut_1", "revision": 1}
    )
    refresh = AsyncMock()
    runtime.automation_scheduler = SimpleNamespace(async_refresh=refresh)
    hass = _Hass(runtime)
    connection = _Connection()

    ws_create_automation(
        hass,
        connection,
        {
            "id": 51,
            "type": f"{DOMAIN}/create_automation",
            "name": "Daily check",
            "prompt": "Check the workspace",
            "target": {"workspace_path": "C:/work"},
            "schedule": {"kind": "interval", "seconds": 3600},
        },
    )
    await asyncio.sleep(0)

    runtime.client.async_create_automation.assert_awaited_once_with(
        {
            "name": "Daily check",
            "prompt": "Check the workspace",
            "target": {"workspace_path": "C:/work"},
            "schedule": {"kind": "interval", "seconds": 3600},
            "mode": "observe",
        }
    )
    refresh.assert_awaited_once()
    assert connection.results == [(51, {"automation_id": "aut_1", "revision": 1})]


async def test_reset_credit_redeems_only_the_selected_credit_and_attempt() -> None:
    runtime, _broker = _runtime()
    runtime.client.async_consume_reset_credit = AsyncMock(return_value={"outcome": "reset"})
    hass = _Hass(runtime)
    connection = _Connection()
    ws_consume_reset_credit(hass, connection, {
        "id": 59, "type": f"{DOMAIN}/consume_reset_credit",
        "credit_id": "credit-one", "idempotency_key": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    })
    await hass.finish()
    runtime.client.async_consume_reset_credit.assert_awaited_once_with("credit-one", "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
    assert connection.results == [(59, {"outcome": "reset"})]


@pytest.mark.parametrize(
    "refresh_error",
    [BridgeApiError("bridge_busy", retryable=True), ValueError("invalid snapshot")],
)
async def test_automation_mutation_refresh_failure_arms_bounded_reconciliation(
    refresh_error: Exception,
) -> None:
    runtime, _broker = _runtime()
    runtime.client.async_create_automation = AsyncMock(
        return_value={"automation_id": "aut_1", "revision": 1}
    )
    refresh = AsyncMock(side_effect=refresh_error)
    reconcile = Mock()
    runtime.automation_scheduler = SimpleNamespace(
        async_refresh=refresh,
        schedule_reconciliation=reconcile,
    )
    hass = _Hass(runtime)
    connection = _Connection()

    ws_create_automation(
        hass,
        connection,
        {
            "id": 55,
            "type": f"{DOMAIN}/create_automation",
            "name": "Daily check",
            "prompt": "Check the workspace",
            "target": {"workspace_path": "C:/work"},
            "schedule": {"kind": "interval", "seconds": 3600},
        },
    )
    await asyncio.sleep(0)

    refresh.assert_awaited_once()
    reconcile.assert_called_once_with()
    assert connection.results == [(55, {"automation_id": "aut_1", "revision": 1})]


async def test_mcp_elicitation_failure_uses_a_fixed_safe_websocket_message() -> None:
    runtime, _broker = _runtime()
    runtime.client.async_login_mcp = AsyncMock(
        side_effect=BridgeApiError("mcp_elicitation_unavailable", retryable=True)
    )
    hass = _Hass(runtime)
    connection = _Connection()

    ws_login_mcp(
        hass,
        connection,
        {"id": 56, "type": f"{DOMAIN}/login_mcp", "name": "remote_mcp"},
    )
    await asyncio.sleep(0)

    assert connection.errors == [
        (
            56,
            "mcp_elicitation_unavailable",
            "MCP configuration is unavailable until server prompts can be safely declined",
        )
    ]


async def test_get_automation_forwards_the_bounded_identifier() -> None:
    runtime, _broker = _runtime()
    runtime.client.async_get_automation = AsyncMock(
        return_value={"automation_id": "aut_1", "revision": 2}
    )
    hass = _Hass(runtime)
    connection = _Connection()

    ws_get_automation(
        hass,
        connection,
        {"id": 53, "type": f"{DOMAIN}/get_automation", "automation_id": "aut_1"},
    )
    await asyncio.sleep(0)

    runtime.client.async_get_automation.assert_awaited_once_with("aut_1")
    assert connection.results == [(53, {"automation_id": "aut_1", "revision": 2})]


async def test_feature_commands_project_known_safe_problem_codes() -> None:
    runtime, _broker = _runtime()
    runtime.client.async_create_automation = AsyncMock(
        side_effect=BridgeApiConflictError(
            problem=ProblemRecord.from_payload(
                409,
                {
                    "detail": {
                        "code": "automation_revision_conflict",
                        "retryable": False,
                    }
                },
            )
        )
    )
    hass = _Hass(runtime)
    connection = _Connection()

    ws_create_automation(
        hass,
        connection,
        {
            "id": 54,
            "type": f"{DOMAIN}/create_automation",
            "name": "Changed schedule",
            "prompt": "Check the workspace",
            "target": {"kind": "standalone", "project_id": "prj_one"},
            "schedule": {"kind": "once", "at": "2026-07-15T12:00:00Z"},
        },
    )
    await hass.finish()

    assert connection.errors == [
        (
            54,
            "automation_revision_conflict",
            "The automation changed; refresh and try again",
        )
    ]


async def test_mcp_login_returns_the_one_time_url_only_in_the_direct_response() -> None:
    runtime, _broker = _runtime()
    runtime.client.async_login_mcp = AsyncMock(
        return_value={"authorization_url": "https://auth.example.invalid/one-time"}
    )
    hass = _Hass(runtime)
    connection = _Connection()

    ws_login_mcp(
        hass,
        connection,
        {"id": 52, "type": f"{DOMAIN}/login_mcp", "name": "remote_mcp"},
    )
    await asyncio.sleep(0)

    runtime.client.async_login_mcp.assert_awaited_once_with("remote_mcp")
    assert connection.results == [
        (52, {"authorization_url": "https://auth.example.invalid/one-time"})
    ]


async def test_disabled_mcp_reports_the_app_option_instead_of_an_outdated_app() -> None:
    runtime, _broker = _runtime()
    runtime.client.async_login_mcp = AsyncMock(side_effect=BridgeApiMcpDisabledError())
    hass = _Hass(runtime)
    connection = _Connection()

    ws_login_mcp(
        hass,
        connection,
        {"id": 52, "type": f"{DOMAIN}/login_mcp", "name": "remote_mcp"},
    )
    await asyncio.sleep(0)

    assert connection.errors == [
        (
            52,
            "mcp_disabled",
            "Enable MCP in the Codex Bridge App configuration and restart",
        )
    ]


async def test_long_assistant_message_survives_v1_and_current_panel_live_websockets() -> None:
    runtime, broker = _runtime()
    hass = _Hass(runtime)
    connection = _Connection()
    event, expected_text = _long_assistant_event()

    ws_subscribe_events(
        hass,
        connection,
        {
            "id": 30,
            "type": f"{DOMAIN}/subscribe_events",
            "after": 0,
            "scopes": ["thread"],
            "thread_ids": ["thr_1"],
        },
    )
    ws_subscribe_events(
        hass,
        connection,
        {
            "id": 31,
            "type": f"{DOMAIN}/subscribe_events",
            "after": 0,
            "thread_id": "thr_1",
        },
    )
    await asyncio.sleep(0)
    broker._publish_event(event)
    await asyncio.sleep(0)
    connection.subscriptions[30]()
    connection.subscriptions[31]()
    await hass.finish()

    assert len(expected_text) > 200_000
    assert expected_text.endswith("Run completed ✅\n```\nEND_OF_LONG_REPLY")
    events_by_subscription = {
        message_id: value for message_id, value in connection.events
    }
    v1_event = events_by_subscription[30]["event"]
    legacy_event = events_by_subscription[31]
    assert v1_event["payload"]["text"] == expected_text
    assert legacy_event["payload"]["text"] == expected_text


async def test_singular_thread_filter_preserves_the_retiring_panel_contract() -> None:
    runtime, broker = _runtime()
    hass = _Hass(runtime)
    connection = _Connection()

    ws_subscribe_events(
        hass,
        connection,
        {
            "id": 6,
            "type": f"{DOMAIN}/subscribe_events",
            "after": 0,
            "thread_id": "thr_1",
        },
    )
    await asyncio.sleep(0)
    broker._publish_event(_event(1))
    broker._publish_event(_event(2, scope="thread", thread_id="thr_2"))
    broker._publish_event(_event(3, scope="thread", thread_id="thr_1"))
    await asyncio.sleep(0)
    connection.subscriptions[6]()
    await hass.finish()

    assert connection.events == [
        (
            6,
            {
                "event_id": "evt_3",
                "sequence": 3,
                "event_type": "thread.updated",
                "payload": {"state": "pending"},
                "timestamp": "2026-07-13T12:00:00Z",
            },
        )
    ]


async def test_v1_slow_websocket_receives_explicit_snapshot_signal() -> None:
    runtime, broker = _runtime(queue_size=1)
    hass = _Hass(runtime)
    connection = _Connection()

    ws_subscribe_events(
        hass,
        connection,
        {"id": 7, "type": f"{DOMAIN}/subscribe_events", "after": 0},
    )
    await asyncio.sleep(0)
    broker._publish_event(_event(1))
    broker._cursor = 2
    broker._publish_event(_event(2))
    await asyncio.sleep(0)
    await hass.finish()

    assert connection.events == [
        (
            7,
            {
                "type": "snapshot_required",
                "cursor": 2,
                "reason": "subscriber_overflow",
                "scope": "global",
            },
        )
    ]


async def test_legacy_panel_receives_cursor_advancing_snapshot_after_overflow() -> None:
    runtime, broker = _runtime(queue_size=1)
    hass = _Hass(runtime)
    connection = _Connection()

    ws_subscribe_events(
        hass,
        connection,
        {
            "id": 18,
            "type": f"{DOMAIN}/subscribe_events",
            "after": 0,
            "thread_id": "thr_1",
        },
    )
    await asyncio.sleep(0)
    broker._publish_event(_event(1, scope="thread", thread_id="thr_1"))
    broker._cursor = 2
    broker._publish_event(_event(2, scope="thread", thread_id="thr_1"))
    await asyncio.sleep(0)
    await hass.finish()

    assert connection.events == [
        (
            18,
            {
                "event_id": "snapshot_2",
                "sequence": 2,
                "event_type": "bridge.snapshot_required",
                "payload": {
                    "code": "snapshot_required",
                    "scope": "thread",
                    "reason": "subscriber_overflow",
                    "thread_id": "thr_1",
                },
                "timestamp": "",
            },
        )
    ]


async def test_legacy_panel_receives_safe_error_when_broker_stops() -> None:
    runtime, broker = _runtime()
    hass = _Hass(runtime)
    connection = _Connection()

    ws_subscribe_events(
        hass,
        connection,
        {
            "id": 19,
            "type": f"{DOMAIN}/subscribe_events",
            "after": 0,
            "thread_id": "thr_1",
        },
    )
    await asyncio.sleep(0)
    broker._set_status(
        "authentication_failed", phase="stopped", retry_count=0, notify=True
    )
    await asyncio.sleep(0)
    await hass.finish()

    assert connection.events == [
        (
            19,
            {
                "event_type": "bridge.error",
                "payload": {
                    "code": "authentication_failed",
                    "error": "Bridge live updates stopped; polling will retry.",
                },
            },
        )
    ]


async def test_v1_get_events_returns_validated_batch_and_filters() -> None:
    runtime, _broker = _runtime()
    runtime.client.async_replay_events = AsyncMock(
        return_value={
            "events": [_event(1, scope="thread", thread_id="thr_1").as_dict()],
            "next_cursor": 1,
            "minimum_cursor": 0,
            "has_more": False,
            "heartbeat": False,
        }
    )
    hass = _Hass(runtime)
    connection = _Connection()

    ws_get_events(
        hass,
        connection,
        {
            "id": 8,
            "type": f"{DOMAIN}/get_events",
            "after": 0,
            "scopes": ["thread"],
            "thread_ids": ["thr_1"],
        },
    )
    await hass.finish()

    runtime.client.async_replay_events.assert_awaited_once_with(
        after=0, scopes=frozenset({"thread"}), thread_ids=frozenset({"thr_1"})
    )
    assert connection.results[0][1]["events"][0]["cursor"] == 1


async def test_singular_get_events_returns_legacy_list_for_current_panel() -> None:
    runtime, _broker = _runtime()
    runtime.client.async_replay_events = AsyncMock(
        return_value={
            "events": [_event(2, scope="thread", thread_id="thr_1").as_dict()],
            "next_cursor": 2,
            "minimum_cursor": 0,
            "has_more": False,
            "heartbeat": False,
        }
    )
    hass = _Hass(runtime)
    connection = _Connection()

    ws_get_events(
        hass,
        connection,
        {
            "id": 9,
            "type": f"{DOMAIN}/get_events",
            "after": 0,
            "thread_id": "thr_1",
        },
    )
    await hass.finish()

    assert connection.results[0][1] == [
        {
            "event_id": "evt_2",
            "sequence": 2,
            "event_type": "thread.updated",
            "payload": {"state": "pending"},
            "timestamp": "2026-07-13T12:00:00Z",
        }
    ]


async def test_long_assistant_message_survives_v1_and_current_panel_event_replay() -> None:
    runtime, _broker = _runtime()
    event, expected_text = _long_assistant_event()
    batch = {
        "events": [event.as_dict()],
        "next_cursor": event.cursor,
        "minimum_cursor": 0,
        "has_more": False,
        "heartbeat": False,
    }
    runtime.client.async_replay_events = AsyncMock(return_value=batch)
    hass = _Hass(runtime)
    connection = _Connection()

    ws_get_events(
        hass,
        connection,
        {
            "id": 32,
            "type": f"{DOMAIN}/get_events",
            "after": 0,
            "scopes": ["thread"],
            "thread_ids": ["thr_1"],
        },
    )
    ws_get_events(
        hass,
        connection,
        {
            "id": 33,
            "type": f"{DOMAIN}/get_events",
            "after": 0,
            "thread_id": "thr_1",
        },
    )
    await hass.finish()

    assert len(expected_text) > 200_000
    results = dict(connection.results)
    assert results[32]["events"][0]["payload"]["text"] == expected_text
    assert results[33][0]["payload"]["text"] == expected_text


async def test_event_status_and_config_never_expose_private_origin_or_errors() -> None:
    runtime, broker = _runtime()
    runtime.client.base_url = "http://secret.internal:8766"
    broker._status = {"state": "reconnecting", "phase": "wait", "retry_count": 2}
    hass = _Hass(runtime)
    connection = _Connection()

    ws_get_config(hass, connection, {"id": 10, "type": f"{DOMAIN}/get_config"})
    ws_get_event_status(
        hass, connection, {"id": 11, "type": f"{DOMAIN}/get_event_status"}
    )
    await hass.finish()

    assert connection.results == [
        (
            10,
            {
                "panel_title": "Codex",
                "connection_type": "supervisor",
                "api_version": 1,
                "capabilities": [],
                "web_search_mode": "disabled",
            },
        ),
        (
            11,
            {"state": "reconnecting", "phase": "wait", "retry_count": 2, "cursor": 0},
        ),
    ]
    assert "secret.internal" not in repr(connection.results)


async def test_upstream_exception_details_are_not_sent_to_browser() -> None:
    runtime, _broker = _runtime()
    runtime.client.async_get_status = AsyncMock(
        side_effect=BridgeApiError("private-token-sentinel")
    )
    hass = _Hass(runtime)
    connection = _Connection()

    ws_get_status(hass, connection, {"id": 12, "type": f"{DOMAIN}/get_status"})
    await hass.finish()

    assert connection.errors == [(12, "bridge_error", "Bridge request failed")]
    assert "private-token-sentinel" not in repr(connection.errors)


async def test_stdio_admin_commands_forward_only_approved_package_fields() -> None:
    runtime, _broker = _runtime()
    runtime.client.async_list_stdio_packages = AsyncMock(return_value=[{"package_id": "probe"}])
    runtime.client.async_add_stdio_mcp = AsyncMock(return_value={"name": "probe", "enabled": False})
    runtime.client.async_update_stdio_mcp = AsyncMock(return_value={"name": "probe", "enabled": False})
    runtime.client.async_rollback_stdio_mcp = AsyncMock(return_value={"name": "probe", "enabled": False})
    hass = _Hass(runtime)
    connection = _Connection()
    ws_list_stdio_packages(hass, connection, {"id": 41, "type": f"{DOMAIN}/list_stdio_packages"})
    ws_add_stdio_mcp(hass, connection, {"id": 42, "type": f"{DOMAIN}/add_stdio_mcp", "name": "probe",
        "package_id": "safe-probe", "revision": "1.0.0", "acknowledged": True})
    ws_update_stdio_mcp(hass, connection, {"id": 43, "type": f"{DOMAIN}/update_stdio_mcp", "name": "probe",
        "revision": "1.1.0", "expected_revision": "b" * 64, "acknowledged": True})
    ws_rollback_stdio_mcp(hass, connection, {"id": 44, "type": f"{DOMAIN}/rollback_stdio_mcp", "name": "probe", "expected_revision": "b" * 64})
    await hass.finish()
    runtime.client.async_add_stdio_mcp.assert_awaited_once_with({"name": "probe", "package_id": "safe-probe", "revision": "1.0.0", "acknowledged": True})
    runtime.client.async_update_stdio_mcp.assert_awaited_once_with("probe", {"revision": "1.1.0", "expected_revision": "b" * 64, "acknowledged": True})
    runtime.client.async_rollback_stdio_mcp.assert_awaited_once_with("probe", "b" * 64)
    assert len(connection.results) == 4


async def test_list_artifacts_exposes_only_the_safe_reservation_conflict_code() -> None:
    runtime, _broker = _runtime()
    runtime.client.async_list_artifacts = AsyncMock(
        side_effect=BridgeApiConflictError(
            problem=ProblemRecord.from_payload(
                409,
                {"detail": {"code": "reservation_conflict", "retryable": True}},
            )
        )
    )
    hass = _Hass(runtime)
    connection = _Connection()

    ws_list_artifacts(
        hass,
        connection,
        {"id": 121, "type": f"{DOMAIN}/list_artifacts", "thread_id": "thr_1"},
    )
    await hass.finish()

    assert connection.errors == [
        (
            121,
            "reservation_conflict",
            "Workspace files are temporarily unavailable while Codex is working",
        )
    ]


async def test_list_artifacts_redacts_unrecognized_busy_errors() -> None:
    runtime, _broker = _runtime()
    runtime.client.async_list_artifacts = AsyncMock(
        side_effect=BridgeApiConflictError(
            problem=ProblemRecord.from_payload(
                409,
                {"detail": {"code": "private_workspace_conflict", "retryable": True}},
            )
        )
    )
    hass = _Hass(runtime)
    connection = _Connection()

    ws_list_artifacts(
        hass,
        connection,
        {"id": 122, "type": f"{DOMAIN}/list_artifacts", "thread_id": "thr_1"},
    )
    await hass.finish()

    assert connection.errors == [(122, "bridge_error", "Bridge request failed")]
    assert "private_workspace_conflict" not in repr(connection.errors)


async def test_office_preview_forwards_only_the_requested_owned_artifact() -> None:
    runtime, _broker = _runtime()
    runtime.client.async_preview_artifact = AsyncMock(
        return_value={"kind": "document", "paragraphs": ["Hello"], "truncated": False}
    )
    hass = _Hass(runtime)
    connection = _Connection()

    ws_preview_artifact(
        hass,
        connection,
        {"id": 123, "type": f"{DOMAIN}/preview_artifact", "thread_id": "thr_1", "artifact_id": "art_1"},
    )
    await hass.finish()

    runtime.client.async_preview_artifact.assert_awaited_once_with("thr_1", "art_1")
    assert connection.results == [(123, {"kind": "document", "paragraphs": ["Hello"], "truncated": False})]


async def test_answer_interaction_forwards_exact_bounded_values_contract() -> None:
    runtime, _broker = _runtime()
    runtime.client.async_answer_interaction = AsyncMock(
        return_value={"status": "answered"}
    )
    hass = _Hass(runtime)
    connection = _Connection()
    message = {
        "id": 13,
        "type": f"{DOMAIN}/answer_interaction",
        "interaction_id": "int_1",
        "thread_id": "thr_1",
        "answers": [{"question_id": "question_1", "values": ["yes"]}],
        "client_request_id": "answer-1",
    }

    ws_answer_interaction(hass, connection, message)
    await hass.finish()

    runtime.client.async_answer_interaction.assert_awaited_once_with(
        "int_1",
        thread_id="thr_1",
        answers=[{"question_id": "question_1", "values": ["yes"]}],
        client_request_id="answer-1",
    )


async def test_mcp_form_preserves_typed_values_through_admin_websocket() -> None:
    runtime, _broker = _runtime()
    runtime.client.async_answer_mcp_form = AsyncMock(return_value={"status": "accepted"})
    hass = _Hass(runtime)
    connection = _Connection()
    ws_answer_mcp_form(hass, connection, {
        "id": 14, "type": f"{DOMAIN}/answer_mcp_form",
        "interaction_id": "int_1", "thread_id": "thr_1",
        "content": {"choice": "yes", "enabled": False, "count": 2},
        "client_request_id": "mcp-answer-1",
    })
    await hass.finish()
    runtime.client.async_answer_mcp_form.assert_awaited_once_with(
        "int_1", thread_id="thr_1",
        content={"choice": "yes", "enabled": False, "count": 2},
        client_request_id="mcp-answer-1",
    )


async def test_mcp_form_validation_error_is_safe_and_actionable() -> None:
    runtime, _broker = _runtime()
    runtime.client.async_answer_mcp_form = AsyncMock(side_effect=BridgeApiProblemError(
        problem=ProblemRecord.from_payload(422, {
            "detail": {"code": "mcp_request_invalid", "retryable": False},
        }),
    ))
    hass = _Hass(runtime)
    connection = _Connection()
    ws_answer_mcp_form(hass, connection, {
        "id": 14, "type": f"{DOMAIN}/answer_mcp_form",
        "interaction_id": "int_1", "thread_id": "thr_1",
        "content": {"choice": "wrong"}, "client_request_id": "mcp-invalid",
    })
    await hass.finish()
    assert connection.errors == [
        (14, "mcp_request_invalid", "Review the MCP answer and try again")
    ]


async def test_interaction_commands_preserve_only_actionable_safe_problem_codes() -> (
    None
):
    runtime, _broker = _runtime()
    runtime.client.async_decide_interaction = AsyncMock(
        side_effect=BridgeApiGoneError(
            problem=ProblemRecord.from_payload(
                410,
                {"detail": {"code": "interaction_stale", "retryable": False}},
            )
        )
    )
    runtime.client.async_answer_interaction = AsyncMock(
        side_effect=BridgeApiConflictError(
            problem=ProblemRecord.from_payload(
                409,
                {
                    "detail": {
                        "code": "interaction_outcome_unknown",
                        "retryable": False,
                    }
                },
            )
        )
    )
    hass = _Hass(runtime)
    connection = _Connection()

    ws_decide_interaction(
        hass,
        connection,
        {
            "id": 31,
            "type": f"{DOMAIN}/decide_interaction",
            "interaction_id": "int_1",
            "thread_id": "thr_1",
            "run_id": "run_1",
            "turn_id": "turn_1",
            "item_id": "item_1",
            "decision": "decline",
            "client_request_id": "decision-1",
        },
    )
    ws_answer_interaction(
        hass,
        connection,
        {
            "id": 32,
            "type": f"{DOMAIN}/answer_interaction",
            "interaction_id": "int_2",
            "thread_id": "thr_1",
            "run_id": "run_1",
            "turn_id": "turn_1",
            "item_id": "item_2",
            "answers": [{"question_id": "question_1", "values": ["yes"]}],
            "client_request_id": "answer-1",
        },
    )
    await hass.finish()

    assert connection.errors == [
        (31, "interaction_stale", "This Codex request is no longer active"),
        (
            32,
            "interaction_outcome_unknown",
            "The response outcome could not be confirmed",
        ),
    ]


async def test_interaction_commands_still_redact_unrecognized_bridge_errors() -> None:
    runtime, _broker = _runtime()
    runtime.client.async_decide_interaction = AsyncMock(
        side_effect=BridgeApiError("private-interaction-sentinel")
    )
    hass = _Hass(runtime)
    connection = _Connection()

    ws_decide_interaction(
        hass,
        connection,
        {
            "id": 33,
            "type": f"{DOMAIN}/decide_interaction",
            "interaction_id": "int_1",
            "thread_id": "thr_1",
            "run_id": "run_1",
            "turn_id": "turn_1",
            "item_id": "item_1",
            "decision": "cancel",
            "client_request_id": "decision-2",
        },
    )
    await hass.finish()

    assert connection.errors == [(33, "bridge_error", "Bridge request failed")]
    assert "private-interaction-sentinel" not in repr(connection.errors)


async def test_explicit_unsubscribe_invokes_and_removes_subscription_callback() -> None:
    runtime, _broker = _runtime()
    hass = _Hass(runtime)
    connection = _Connection()
    called = 0

    def unsubscribe() -> None:
        nonlocal called
        called += 1

    connection.subscriptions[44] = unsubscribe
    ws_unsubscribe_events(
        hass,
        connection,
        {
            "id": 14,
            "type": f"{DOMAIN}/unsubscribe_events",
            "subscription_id": 44,
        },
    )
    await hass.finish()

    assert called == 1
    assert 44 not in connection.subscriptions
    assert connection.results == [(14, {"unsubscribed": True})]


async def test_compacted_journal_returns_snapshot_for_v1_and_advances_legacy_panel() -> (
    None
):
    runtime, _broker = _runtime()
    problem = ProblemRecord(
        status=410,
        code="event_cursor_expired",
        retryable=False,
        minimum_cursor=7,
        snapshot_required=True,
        snapshot_cursor=11,
        scope="thread",
        thread_id="thr_1",
    )
    runtime.client.async_replay_events = AsyncMock(
        side_effect=[
            BridgeApiGoneError(problem=problem),
            BridgeApiGoneError(problem=problem),
        ]
    )
    hass = _Hass(runtime)
    connection = _Connection()

    ws_get_events(
        hass,
        connection,
        {
            "id": 15,
            "type": f"{DOMAIN}/get_events",
            "after": 0,
            "scopes": ["thread"],
            "thread_ids": ["thr_1"],
        },
    )
    ws_get_events(
        hass,
        connection,
        {
            "id": 16,
            "type": f"{DOMAIN}/get_events",
            "after": 0,
            "thread_id": "thr_1",
        },
    )
    await hass.finish()

    assert connection.results[0][1]["snapshot_required"] == {
        "cursor": 11,
        "minimum_cursor": 7,
        "scope": "thread",
        "thread_id": "thr_1",
    }
    assert connection.results[1][1] == [
        {
            "event_id": "snapshot_11",
            "sequence": 11,
            "event_type": "bridge.snapshot_required",
            "payload": {
                "code": "snapshot_required",
                "scope": "thread",
                "thread_id": "thr_1",
            },
            "timestamp": "",
        }
    ]


async def test_thread_ids_without_thread_scope_are_rejected_before_subscribing() -> (
    None
):
    runtime, broker = _runtime()
    hass = _Hass(runtime)
    connection = _Connection()

    ws_subscribe_events(
        hass,
        connection,
        {
            "id": 17,
            "type": f"{DOMAIN}/subscribe_events",
            "after": 0,
            "scopes": ["auth"],
            "thread_ids": ["thr_1"],
        },
    )
    await hass.finish()

    assert connection.errors == [
        (17, "invalid_event_filter", "Event subscription is invalid")
    ]
    assert not broker._subscribers


async def test_attention_inbox_websocket_forwards_without_read_or_ack_mutation() -> None:
    from custom_components.codex_bridge.websocket_api import ws_attention_inbox

    runtime, _broker = _runtime()
    hass = _Hass(runtime)
    connection = _Connection()
    expected = {"items": [{"kind": "interaction", "thread_id": "waiting"}], "truncated": False}
    runtime.client.async_attention_inbox = AsyncMock(return_value=expected)
    message = {"id": 93, "type": f"{DOMAIN}/attention_inbox"}
    ws_attention_inbox(hass, connection, message)
    await hass.finish()
    runtime.client.async_attention_inbox.assert_awaited_once_with()
    assert connection.results == [(93, expected)]
    assert connection.errors == []


async def test_attention_inbox_client_requires_capability_before_private_request() -> None:
    from custom_components.codex_bridge.bridge_api import BridgeApiCapabilityError

    client = BridgeApiClient(
        Mock(), "http://127.0.0.1:8766", "bridge-token-0123456789abcdef0123456789"
    )
    client._api_version = 1
    client._capabilities = frozenset()
    client._async_json = AsyncMock(return_value={"items": [], "truncated": False})
    with pytest.raises(BridgeApiCapabilityError):
        await client.async_attention_inbox()
    client._async_json.assert_not_awaited()
    client._capabilities = frozenset({"attention_inbox_v1"})
    assert await client.async_attention_inbox() == {"items": [], "truncated": False}
    client._async_json.assert_awaited_once_with("GET", "/attention")
