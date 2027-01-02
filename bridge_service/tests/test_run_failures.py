"""Every failed run names its cause, in the chat and in the App log (issue 429)."""

from __future__ import annotations

import errno
from importlib import resources
import json
from pathlib import Path
import re

import pytest

from codex_bridge_service import run_failure_log, runtime_broker
from codex_bridge_service.codex_app_server import (
    AppServerRemoteError,
    AppServerTimeoutError,
    AppServerUnavailableError,
)
from codex_bridge_service.models import RunMode
from codex_bridge_service.run_failure_log import (
    QUOTED_CODEX_ERRORS,
    redact_wording,
    start_error_detail,
    turn_error_detail,
)
from codex_bridge_service.runtime_policy import (
    RuntimeProtocolMismatchError,
    mode_policy,
    validate_thread_result,
)

from test_runtime_broker import (
    ValidatorBackedAppServer,
    _active_ids,
    _broker,
    _complete,
    _requests,
    _storage_and_thread,
    _turn,
    _wait_until,
)

PANEL_SOURCE = Path(__file__).parents[2] / "frontend/src/run-activity.js"
# These can quote a command's output or the chat, so the log only names them.
NAMED_ONLY = {
    "activeTurnNotSteerable",
    "bioPolicy",
    "contextWindowExceeded",
    "cyberPolicy",
    "inferenceHookDenied",
    "misalignmentPolicyViolation",
    "sandboxError",
    "sessionBudgetExceeded",
    "threadRollbackFailed",
    "tooManyDenials",
}


def _codex_error_kinds() -> set[str]:
    schema = json.loads(
        resources.files("codex_bridge_service")
        .joinpath("codex_app_server_protocol.v2.schema.json")
        .read_text("utf-8")
    )
    return _kinds_in(schema["definitions"]["CodexErrorInfo"])


def _kinds_in(union: dict[str, object]) -> set[str]:
    assert set(union) <= {"anyOf", "description"}, "the error union has a new shape"
    kinds: set[str] = set()
    for option in union["anyOf"]:  # type: ignore[attr-defined]
        if option == {"type": ["string", "object"]}:
            continue  # The Bridge's own allowance for kinds it doesn't know yet.
        found = option.get("enum") or option.get("required")
        assert found, f"unfamiliar kind of Codex error: {option}"
        kinds.update(found)
    return kinds


@pytest.mark.parametrize("option", [{"const": "brandNew"}, {"$ref": "#/definitions/New"}])
def test_an_error_kind_in_an_unfamiliar_form_is_not_skipped(option: dict[str, str]) -> None:
    with pytest.raises(AssertionError, match="unfamiliar kind"):
        _kinds_in({"anyOf": [option]})


def _all_failures() -> list[runtime_broker._SafeFailure]:
    return [
        *runtime_broker._TURN_FAILURES.values(),
        *runtime_broker._START_FAILURES.values(),
        *runtime_broker._BRIDGE_FAILURES.values(),
    ]


def test_every_codex_error_in_the_bundled_schema_has_its_own_failure() -> None:
    """A Codex update that adds an error fails here until it gets a message."""

    kinds = _codex_error_kinds()
    assert {"other", "modelNotFound", "httpConnectionFailed", "inferenceHookDenied"} <= kinds
    assert kinds == set(runtime_broker._TURN_FAILURES)
    assert kinds == QUOTED_CODEX_ERRORS | NAMED_ONLY
    assert not QUOTED_CODEX_ERRORS & NAMED_ONLY
    types = [failure.failure_type for failure in _all_failures()]
    assert len(types) == len(set(types))


def test_the_panel_shows_the_bridge_message_for_every_failure() -> None:
    table = PANEL_SOURCE.read_text("utf-8").split("const SAFE_FAILURE_MESSAGES", 1)[1]
    messages = {
        key.strip('"'): json.loads(text)
        for key, text in re.findall(
            r'^  ("[\w.]+"|\w+): ("(?:[^"\\]|\\.)*"),$', table.split("});", 1)[0], re.M
        )
    }
    assert messages == messages | {
        failure.failure_type: failure.message for failure in _all_failures()
    }
    assert {"stale_goal", "stale_context", "host_access.unavailable"} <= set(messages)


@pytest.fixture
def log_lines(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    lines: list[str] = []
    monkeypatch.setattr(run_failure_log, "queue_line", lines.append)
    return lines


def _without_time(line: str) -> str:
    return re.sub(r"after \d+\.\d seconds", "after N seconds", line)


def _start_error(name: str) -> Exception:
    if name == "timeout":
        return AppServerTimeoutError("thread/start")
    if name == "rejected":
        return AppServerRemoteError(
            method="thread/start",
            code=-32600,
            wording="failed to load /data/codex-home/config.toml: unknown variant `fast`",
        )
    if name == "unavailable":
        return AppServerUnavailableError()
    error = RuntimeError("private /data/path")
    error.__cause__ = OSError(errno.ENOSPC, "private /data/path")
    return error


@pytest.mark.parametrize(
    ("name", "failure_type", "detail"),
    [
        ("timeout", "start.timed_out", "AppServerTimeoutError, thread/start"),
        (
            "rejected",
            "start.rejected",
            "AppServerRemoteError, thread/start, code -32600; "
            'Codex said: "failed to load [path]: unknown variant `fast`"',
        ),
        ("unavailable", "start.unavailable", "AppServerUnavailableError"),
        ("unexpected", "start.failed", "RuntimeError from OSError ENOSPC"),
    ],
)
def test_a_run_codex_never_started_says_why(
    tmp_path: Path, log_lines: list[str], name: str, failure_type: str, detail: str
) -> None:
    storage, thread = _storage_and_thread(tmp_path)
    client = ValidatorBackedAppServer()
    client.script("thread/start", _start_error(name))
    broker = _broker(storage, client)
    try:
        broker.submit_prompt(thread.thread_id, "Hello", client_request_id="start-failure")
        _wait_until(lambda: bool(log_lines))
        _wait_until(lambda: storage.load_thread(thread.thread_id).status == "error")
        events = storage.list_thread_events(thread.thread_id)
        failure = next(event for event in events if event.event_type == "run.failed")
        expected = next(f for f in _all_failures() if f.failure_type == failure_type)
        assert failure.payload == {
            "run_id": failure.payload["run_id"],
            "error": expected.message,
            "failure_type": failure_type,
        }
        assert [_without_time(line) for line in log_lines] == [
            "Codex run failed after N seconds while starting Codex for the chat: "
            f"{failure_type} ({detail})"
        ]
        saved = json.dumps([event.model_dump(mode="json") for event in events])
        assert "/data" not in saved + log_lines[0]
        assert "unknown variant" not in saved
    finally:
        broker.close()


def test_a_start_with_other_settings_names_them(
    tmp_path: Path, log_lines: list[str]
) -> None:
    class OtherModel(ValidatorBackedAppServer):
        def request(self, method, params=None, **kwargs):  # type: ignore[no-untyped-def]
            result = super().request(method, params, **kwargs)
            return {**result, "model": "private-model"} if method == "thread/start" else result

    storage, thread = _storage_and_thread(tmp_path)
    broker = _broker(storage, OtherModel())
    try:
        broker.submit_prompt(thread.thread_id, "Hello", client_request_id="other-model")
        _wait_until(lambda: bool(log_lines))
        assert log_lines[0].endswith(
            "start.unexpected_settings (RuntimeProtocolMismatchError, unexpected model)"
        )
        assert "private-model" not in log_lines[0]
    finally:
        broker.close()


def test_every_changed_start_setting_is_named(tmp_path: Path) -> None:
    with pytest.raises(RuntimeProtocolMismatchError) as error:
        validate_thread_result(
            {"thread": {"id": "chat"}, "instructionSources": ["/private/AGENTS.md"]},
            expected_cwd=tmp_path,
            expected_model="gpt",
            policy=mode_policy(RunMode.OBSERVE, tmp_path),
        )
    assert error.value.mismatched == (
        "working folder", "model", "model provider", "approval policy",
        "approvals reviewer", "permission profile", "sandbox", "chat environment",
        "instruction sources",
    )
    assert "/private" not in start_error_detail(error.value)


@pytest.mark.parametrize(
    ("info", "expected"),
    [
        (
            "other",
            'run.failed (Codex error: other; Codex said: "The reason for [removed]")',
        ),
        (None, 'run.failed (Codex error: not given; Codex said: "The reason for [removed]")'),
        (
            {"httpConnectionFailed": {"httpStatusCode": 403}},
            "network.http_connection_failed (Codex error: httpConnectionFailed, HTTP 403; "
            'Codex said: "The reason for [removed]")',
        ),
        ("sandboxError", "sandbox.error (Codex error: sandboxError)"),
        ("aFutureError", "run.failed (Codex error: aFutureError)"),
        ("not a code\nforged line", "run.failed (Codex error: unrecognised)"),
    ],
)
def test_a_failed_turn_says_why(
    tmp_path: Path, log_lines: list[str], info: object, expected: str
) -> None:
    storage, thread = _storage_and_thread(tmp_path)
    client = ValidatorBackedAppServer()
    broker = _broker(storage, client)
    try:
        broker.submit_prompt(thread.thread_id, "Hello", client_request_id="turn-failure")
        _wait_until(lambda: len(_requests(client, "turn/start")) == 1)
        _run_id, remote_thread_id, turn_id = _active_ids(storage, thread.thread_id)
        client.emit_notification("turn/completed", {
            "threadId": remote_thread_id,
            "turn": {**_turn(turn_id, status="failed"), "error": {
                "message": "The reason for private@example.test",
                "codexErrorInfo": info,
            }},
        })
        _wait_until(lambda: bool(log_lines))
        assert [_without_time(line) for line in log_lines] == [
            f"Codex run failed after N seconds while Codex was working: {expected}"
        ]
        events = storage.list_thread_events(thread.thread_id)
        saved = json.dumps([event.model_dump(mode="json") for event in events])
        assert "The reason for" not in saved
    finally:
        broker.close()


def test_a_completed_run_logs_nothing(tmp_path: Path, log_lines: list[str]) -> None:
    storage, thread = _storage_and_thread(tmp_path)
    client = ValidatorBackedAppServer()
    broker = _broker(storage, client)
    try:
        broker.submit_prompt(thread.thread_id, "Hello", client_request_id="completed")
        _wait_until(lambda: len(_requests(client, "turn/start")) == 1)
        _run_id, remote_thread_id, turn_id = _active_ids(storage, thread.thread_id)
        _complete(client, remote_thread_id=remote_thread_id, turn_id=turn_id)
        _wait_until(lambda: storage.load_thread(thread.thread_id).status == "idle")
    finally:
        broker.close()
    assert log_lines == []


def test_a_broken_log_never_changes_how_a_run_ends(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(_line: str) -> None:
        raise OSError("log closed")

    monkeypatch.setattr(run_failure_log, "queue_line", broken)
    storage, thread = _storage_and_thread(tmp_path)
    client = ValidatorBackedAppServer()
    client.script("thread/start", AppServerTimeoutError("thread/start"))
    broker = _broker(storage, client)
    try:
        broker.submit_prompt(thread.thread_id, "Hello", client_request_id="broken-log")
        _wait_until(lambda: storage.load_thread(thread.thread_id).status == "error")
        _wait_until(lambda: broker.gate.snapshot().active_turns == 0)
    finally:
        broker.close()


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        # What a reader needs survives.
        (
            '{"detail":"The \'gpt-5.1-codex-max-2026-01-01\' model is not supported when using Codex with a ChatGPT account."}',
            '{"detail":"The \'gpt-5.1-codex-max-2026-01-01\' model is not supported when using Codex with a ChatGPT account."}',
        ),
        (
            '{"error":{"code":"invalid_request_error","param":"reasoning.effort"}}',
            '{"error":{"code":"invalid_request_error","param":"reasoning.effort"}}',
        ),
        (
            "stream disconnected before completion: error sending request for url (https://user:pw@chatgpt.com/backend-api/codex/responses?token=abc)",
            "stream disconnected before completion: error sending request for url (https://chatgpt.com",
        ),
        ("timed out at 12:34:56", "timed out at 12:34:56"),
        # Private values do not.
        ("Authorization: Bearer abc.def", "Authorization: [removed]"),
        ('{"n": 1, "access_token": "abc", "m": 2}', '{"n": 1, "access_token: [removed]'),
        ('{"error":"{\\"password\\": \\"my pass word\\"}"}', '{"error":"{\\"password: [removed]'),
        (r'"password": "ab\"cd ef"', '"password: [removed]'),
        ('password = """hunter2 secret"""\nnext', "password: [removed]"),
        ('{"cookie":\n"session=abc"}', '{"cookie: [removed]'),
        ('{"client_secret"\n  :\n\n  "abc def"\n}', '{"client_secret: [removed]'),
        ('password = """\nhunter2\nsecret"""', "password: [removed]"),
        ("passphrase          = hunter2", "passphrase: [removed]"),
        ("private_key: |\n  abc\n  def", "private_key: [removed]"),
        ("Authorization: Token abcdef xyz", "Authorization: [removed]"),
        ("Cookie: a=b;\n session=c", "Cookie: [removed]"),
        ("Your access token expired.\nSign in again.", "Your access token expired. Sign in again."),
        ("Incorrect API key provided: sk-proj-abc123456", "Incorrect API key provided: [removed]"),
        ("jwt eyJhbGciOiJIUzI1NiJ9.e30.abc", "jwt [removed]"),
        ("user private.person@example.test denied", "user [removed] denied"),
        ("request id: 123e4567-e89b-12d3-a456-426614174000", "request id: [removed]"),
        ("org-AbCdEf0123456789GhIjKl over limit", "[removed] over limit"),
        ("ray 8c1f2a3b4c5d6e7f", "ray [removed]"),
        ("open /data/codex-home/auth.json: denied", "open [path]: denied"),
        ("cwd:/data/x file:/data/y ./private/z ../a", "cwd:[path] file:[path] [path] [path]"),
        ("in /config/workspaces/Someone's Private Plan/a.txt failed", "in [path]"),
        ("in /share/Private Folder/a.txt\nnext", "in [path] next"),
        ("in ~/Private Folder/a.txt", "in [path]"),
        (r"at C:\Users\Someone Private\x", "at [path]"),
        (
            'TOML parse error at line 5, column 3\n  |\n5 | note = "Private words"\n  |   ^^^^\nunknown field `note`',
            "TOML parse error at line 5, column 3 unknown field `note`",
        ),
        (
            "from 192.168.1.20:443, 2001:db8:1:2::5, fe80::1 and [fd00::5]",
            "from [address]:443, [address], [address] and [[address]]",
        ),
        (
            "http://private-nas:8123/x http://nas.home.arpa private-nas.local http://localhost:1/x",
            "http://[address] http://[address] [address] http://localhost:1",
        ),
        # One bounded line, whatever arrives.
        ("a\x1b[31mred\x1b[0m\r\nCodex run failed\u202e\x00 b", "ared Codex run failed b"),
        ("word " * 200, ("word " * 80).rstrip() + "..."),
        (None, ""),
    ],
)
def test_codex_wording_is_redacted(text: object, expected: str) -> None:
    assert redact_wording(text) == expected


def test_redaction_stays_fast_on_hostile_text() -> None:
    import time

    started = time.monotonic()
    for piece in ("a", "token", "/a", "1:", "a@", "a-", "a.", "eyJ", "http://", "\x1b["):
        redact_wording(piece * 50_000)
    assert time.monotonic() - started < 5


def test_additional_details_are_quoted_once() -> None:
    error = {"message": "no", "additionalDetails": "no", "codexErrorInfo": "other"}
    assert turn_error_detail(error) == 'Codex error: other; Codex said: "no"'
    assert turn_error_detail({**error, "additionalDetails": "why"}).endswith('"no / why"')
    assert turn_error_detail(None) == "Codex gave no reason"
