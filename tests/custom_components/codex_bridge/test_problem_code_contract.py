"""Every problem code the App can send must survive the Integration's parser.

The parser replaces a code it does not know with its status default, so a branch
or message keyed on that code can never match. These tests read the App's source
for each code it can put in a problem response and send every one through the
parser, so a code added to the App alone fails here instead of arriving renamed.
"""

import ast
from contextlib import asynccontextmanager
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import aiohttp
from aiohttp import web
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
import pytest

import codex_bridge_service
from codex_bridge_service.automations import ScheduleValidationError
from codex_bridge_service.routes import automations as app_automation_routes
from codex_bridge_service.routes.status import router as app_status_router
from codex_bridge_service.routes.terminal import router as app_terminal_router
from custom_components.codex_bridge.bridge_api import BridgeApiClient
from custom_components.codex_bridge.const import DOMAIN
from custom_components.codex_bridge.protocol import ProblemRecord
from custom_components.codex_bridge.websocket_api import (
    _FEATURE_ERROR_MESSAGES,
    ws_consume_reset_credit,
    ws_terminal,
)
from test_websocket_api import _Connection, _Hass, _runtime

APP_SOURCE = Path(codex_bridge_service.__file__).parent
# These speak JSON-RPC to Codex and to stdio workers. Their codes are numbers
# that the App answers for itself; none reaches the Integration.
_JSON_RPC_MODULES = frozenset({"codex_app_server.py", "mcp_stdio_protocol.py"})
# Codes the App defines but never sends, each with the reason. They stay on the
# status default, and a test below checks that the reason still holds.
_NEVER_SENT = {
    "automation_invalid_schedule": "the automation routes answer automation_invalid for every invalid schedule",
}


def _fixed(node: ast.AST) -> set[str] | None:
    """Return the strings an expression can be, or None if the source does not fix them."""
    if isinstance(node, ast.Constant):
        return {node.value} if isinstance(node.value, str) else set()
    if isinstance(node, ast.IfExp):
        first, second = _fixed(node.body), _fixed(node.orelse)
        return None if first is None or second is None else first | second
    return None


def _called(node: ast.Call) -> str:
    return getattr(node.func, "id", None) or getattr(node.func, "attr", "")


def _is_code_key(key: ast.AST | None) -> bool:
    return isinstance(key, ast.Constant) and key.value == "code"


def _prefixed(value: ast.AST) -> tuple[str, str] | None:
    """Match ``"prefix_" + self.name`` and return the prefix and the name."""
    if (
        isinstance(value, ast.BinOp)
        and isinstance(value.op, ast.Add)
        and isinstance(value.left, ast.Constant)
        and isinstance(value.left.value, str)
        and isinstance(value.right, ast.Attribute)
        and isinstance(value.right.value, ast.Name)
        and value.right.value.id == "self"
    ):
        return value.left.value, value.right.attr
    return None


class _AppCodes:
    """Each code the App's source can put in a problem response, and where it is written."""

    def __init__(self) -> None:
        self.where: dict[str, set[str]] = {}
        self.forms: dict[str, set[str]] = {}
        # Expressions this scan cannot follow to a fixed string. None is allowed.
        self.unfollowed: list[str] = []
        # An error class that is built with its code: name -> (parameter, position, prefix).
        self._carriers: dict[str, tuple[str, int | None, str]] = {}
        trees = {
            path.relative_to(APP_SOURCE).as_posix(): ast.parse(path.read_text(encoding="utf-8"))
            for path in sorted(APP_SOURCE.rglob("*.py"))
            if path.name not in _JSON_RPC_MODULES
        }
        for module, tree in trees.items():
            for node in ast.walk(tree):
                if isinstance(node, ast.ClassDef):
                    self._read_class(module, node)
        for module, tree in trees.items():
            self._read_responses(module, tree, tree)
            for node in ast.walk(tree):
                if isinstance(node, ast.Call):
                    self._read_call(module, node)

    def _add(self, form: str, module: str, node: ast.AST, codes: set[str] | None, prefix: str = "") -> None:
        if codes is None:
            self.unfollowed.append(f"{module}:{node.lineno}: {ast.unparse(node)}")
            return
        for code in codes:
            self.where.setdefault(prefix + code, set()).add(f"{module}:{node.lineno}")
            self.forms.setdefault(form, set()).add(prefix + code)

    def _read_class(self, module: str, node: ast.ClassDef) -> None:
        for item in node.body:
            if isinstance(item, ast.Assign) and any(
                isinstance(target, ast.Name) and target.id == "code" for target in item.targets
            ):
                self._add("class attribute", module, item, _fixed(item.value))
        init = next(
            (item for item in node.body if isinstance(item, ast.FunctionDef) and item.name == "__init__"),
            None,
        )
        if init is None:
            # A subclass without its own constructor is built the way its base is.
            for base in node.bases:
                if getattr(base, "id", None) in self._carriers:
                    self._carriers[node.name] = self._carriers[base.id]
            return
        positional = [parameter.arg for parameter in init.args.args[1:]]
        defaults = dict(zip(reversed(positional), reversed(init.args.defaults)))
        for parameter, default in zip(init.args.kwonlyargs, init.args.kw_defaults):
            if default is not None:
                defaults[parameter.arg] = default
        # The constructor arguments the error keeps under their own names.
        kept = {
            target.attr
            for item in ast.walk(init)
            if isinstance(item, ast.Assign)
            for target in item.targets
            if isinstance(target, ast.Attribute)
            and isinstance(item.value, ast.Name)
            and target.attr == item.value.id
        }
        # What the error sends as its code: ``self.code``, or a prefix joined to another argument.
        sent = {"code": ""}
        for item in ast.walk(node):
            if isinstance(item, ast.Dict):
                for key, value in zip(item.keys, item.values):
                    joined = _prefixed(value) if _is_code_key(key) else None
                    if joined is not None:
                        sent[joined[1]] = joined[0]
        for name in sorted(kept & sent.keys()):
            position = positional.index(name) if name in positional else None
            self._carriers[node.name] = (name, position, sent[name])
            if name in defaults:
                self._add("constructor default", module, init, _fixed(defaults[name]), sent[name])

    def _read_call(self, module: str, node: ast.Call) -> None:
        carrier = self._carriers.get(_called(node))
        if carrier is None:
            for keyword in node.keywords:
                # Other ``code=`` arguments carry numbers and objects; only a fixed string is a problem code.
                if keyword.arg == "code":
                    self._add("keyword", module, node, _fixed(keyword.value) or set())
            return
        parameter, position, prefix = carrier
        value = next((keyword.value for keyword in node.keywords if keyword.arg == parameter), None)
        if value is None and position is not None and len(node.args) > position:
            value = node.args[position]
        if value is not None:
            self._add("constructor argument", module, node, _fixed(value), prefix)

    def _read_responses(self, module: str, scope: ast.AST, node: ast.AST) -> None:
        """Read each ``{"code": ...}`` together with the function it is written in."""
        for child in ast.iter_child_nodes(node):
            if isinstance(child, ast.Dict):
                for key, value in zip(child.keys, child.values):
                    if _is_code_key(key):
                        self._read_response(module, scope, value)
            inner = child if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)) else scope
            self._read_responses(module, inner, child)

    def _read_response(self, module: str, scope: ast.AST, value: ast.AST) -> None:
        if _fixed(value) is not None:
            self._add("response", module, value, _fixed(value))
        elif isinstance(value, ast.Attribute) and value.attr == "code":
            pass  # An error's own code: a class attribute or a constructor argument, read with its class.
        elif _prefixed(value) is not None:
            pass  # Joined from a constructor argument, read with its class.
        elif isinstance(value, ast.Name):
            # A variable chosen earlier in the same function: every choice must be a fixed string.
            chosen = [
                _fixed(item.value)
                for item in ast.walk(scope)
                if isinstance(item, ast.Assign)
                and any(isinstance(target, ast.Name) and target.id == value.id for target in item.targets)
            ]
            fixed = None if not chosen or None in chosen else set().union(*chosen)
            self._add("variable", module, value, fixed)
        elif (
            isinstance(value, ast.Call)
            and _called(value) == "getattr"
            and len(value.args) == 3
            and _fixed(value.args[1]) == {"code"}
        ):
            self._add("getattr default", module, value, _fixed(value.args[2]))
        else:
            self._add("response", module, value, None)


_APP = _AppCodes()


def test_the_scan_follows_every_way_the_app_names_a_code() -> None:
    """A code the scan cannot follow, or a form it stops seeing, fails here instead of passing unseen."""
    assert _APP.unfollowed == [], "teach _AppCodes to read these before trusting this contract"
    one_code_in_each_form = {
        "response": "terminal_unavailable",
        "class attribute": "mcp_credential_binding_conflict",
        "variable": "runtime_queue_full",
        "getattr default": "agents_unavailable",
        "constructor argument": "git_timeout",
        "constructor default": "subagents_unavailable",
        "keyword": "stale_context",
    }
    unseen = {form for form, code in one_code_in_each_form.items() if code not in _APP.forms.get(form, ())}
    assert unseen == set(), "the scan no longer reads these forms"
    # ``"chat_context_" + self.state`` is one code for each state the App builds the error with,
    # and the bare prefix is not a code.
    assert {"chat_context_changed", "chat_context_deleted", "chat_context_expired"} <= _APP.forms["constructor argument"]
    assert "chat_context_" not in _APP.where


@pytest.mark.parametrize("code", sorted(set(_APP.where) - set(_NEVER_SENT)))
def test_every_app_problem_code_keeps_its_code_through_the_parser(code: str) -> None:
    """A code the parser does not know arrives as its status default, which no branch on the code matches."""
    problem = ProblemRecord.from_payload(500, {"detail": {"code": code}})
    written = ", ".join(sorted(_APP.where[code])[:3])
    assert problem.code == code, f"add {code} to _KNOWN_PROBLEM_CODES; the App writes it at {written}"


def test_a_code_left_on_the_status_default_is_one_the_app_never_sends() -> None:
    assert set(_NEVER_SENT) <= set(_APP.where), "remove an exemption the App no longer defines"

    def invalid_schedule():
        raise ScheduleValidationError("automation schedule is invalid")

    with pytest.raises(HTTPException) as refusal:
        app_automation_routes._invoke(invalid_schedule)
    assert refusal.value.detail["code"] == "automation_invalid"


# The contract above reads source. The tests below send the two refusals that the
# Integration has its own message for through the App's route, HTTP, the real
# client and the parser, to the WebSocket command an administrator's panel calls.

_BRIDGE_TOKEN = "synthetic-private-bridge-token-0123456789abcdef"
_READY_FIXTURE = Path(__file__).parents[2] / "fixtures" / "ready_v1.json"


async def _run_in_place(func, *args, **_options):
    """Run the App's route without a worker thread, which Home Assistant's test cleanup rejects."""
    return func(*args)


@asynccontextmanager
async def _client_over_app_route(bridge_server_factory, router, capability, **state):
    """Give a real Integration client one of the App's real routes over HTTP."""
    app = FastAPI()
    app.include_router(router)
    app.state.auth_token = _BRIDGE_TOKEN
    app.state.storage = SimpleNamespace(runtime_profile="home_assistant")
    for name, value in state.items():
        setattr(app.state, name, value)
    ready = json.loads(_READY_FIXTURE.read_text(encoding="utf-8"))
    ready["capabilities"].append(capability)

    async def handler(request):
        if request.path == "/ready":
            return web.json_response(ready)
        sent = {key: request.headers[key] for key in ("Authorization", "Content-Type", "X-Codex-Bridge-Api")
                if key in request.headers}
        answer = TestClient(app).request(request.method, request.path, content=await request.read(), headers=sent)
        kind = answer.headers.get("content-type")
        return web.Response(status=answer.status_code, body=answer.content,
                            headers={"Content-Type": kind} if kind else None)

    server = await bridge_server_factory(handler)
    with patch("anyio.to_thread.run_sync", _run_in_place):
        async with aiohttp.ClientSession() as session:
            client = BridgeApiClient(session, str(server.make_url("")), _BRIDGE_TOKEN)
            await client.async_ready()
            yield client


@pytest.mark.parametrize(("code", "router", "capability", "state", "command", "message"), [
    # The App has no terminal manager to hand the request to.
    pytest.param(
        "terminal_unavailable", app_terminal_router, "workspace_terminal_v1", {"workspace_terminal": None},
        ws_terminal, {"type": f"{DOMAIN}/terminal", "operation": "open", "thread_id": "chat"},
        id="terminal_unavailable",
    ),
    # The Integration still holds a capability that the App no longer offers.
    pytest.param(
        "capability_unavailable", app_status_router, "reset_credits_v1", {"feature_capabilities": ()},
        ws_consume_reset_credit, {"type": f"{DOMAIN}/consume_reset_credit", "credit_id": "credit-one",
                                  "idempotency_key": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"},
        id="capability_unavailable",
    ),
])
async def test_an_app_refusal_with_its_own_message_reaches_the_websocket_over_the_real_wire(
    bridge_server_factory, code, router, capability, state, command, message,
):
    runtime, _broker = _runtime()
    connection = _Connection()
    async with _client_over_app_route(bridge_server_factory, router, capability, **state) as client:
        runtime.client = client
        hass = _Hass(runtime)
        command(hass, connection, {"id": 7, **message})
        await hass.finish()
    assert connection.errors == [(7, code, _FEATURE_ERROR_MESSAGES[code])]
    assert connection.results == []
