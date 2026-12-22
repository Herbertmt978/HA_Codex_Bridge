"""Native planning and permission profiles are narrow opt-ins to the pinned experimental contract."""

import importlib.util
import json
from pathlib import Path

import pytest

import codex_bridge_service
from codex_bridge_service.codex_app_server_contract import (
    AppServerProtocolValidator,
    ProtocolContractError,
    load_bundled_protocol_contract,
)


def _generator():
    path = Path(__file__).resolve().parents[2] / "scripts/generate_codex_app_server_contract.py"
    spec = importlib.util.spec_from_file_location("plan_schema_generator", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _write_schemas(tmp_path, permissions):
    stable = tmp_path / "stable"
    experimental = tmp_path / "experimental"
    stable.mkdir()
    experimental.mkdir()
    dependencies = {name: {"type": "object"} for name in ("CollaborationMode", "ModeKind", "Settings", "ReasoningEffort")}
    for filename, nested in (("codex_app_server_protocol.schemas.json", True), ("codex_app_server_protocol.v2.schemas.json", False)):
        base = {**dependencies, "TurnStartParams": {"properties": {"threadId": {"type": "string"}}}}
        new = {**dependencies, "TurnStartParams": {"properties": {"threadId": {"type": "string"}, "collaborationMode": {"type": "object"}, **permissions, "unrelatedExperimental": {"type": "string"}}}, "UnrelatedRequest": {"type": "object"}}
        (stable / filename).write_text(json.dumps({"definitions": {"v2": base} if nested else base}))
        (experimental / filename).write_text(json.dumps({"definitions": {"v2": new} if nested else new}))
    return stable, experimental


def test_projection_imports_only_native_planning_and_permission_fields(tmp_path):
    permissions = {"type": ["string", "null"]}
    stable, experimental = _write_schemas(tmp_path, {"permissions": permissions})
    _generator()._project_turn_schema(stable, experimental)
    projected = json.loads((stable / "codex_app_server_protocol.v2.schemas.json").read_text())["definitions"]
    assert set(projected["TurnStartParams"]["properties"]) == {"threadId", "collaborationMode", "permissions"}
    assert projected["TurnStartParams"]["properties"]["permissions"] == permissions
    assert "UnrelatedRequest" not in projected


@pytest.mark.parametrize("permissions", [{}, {"permissions": {"type": "object"}}])
def test_projection_stops_when_codex_changes_the_permission_field(tmp_path, permissions):
    stable, experimental = _write_schemas(tmp_path, permissions)
    with pytest.raises(ProtocolContractError, match="permission profile"):
        _generator()._project_turn_schema(stable, experimental)


def test_native_plan_request_is_validated_against_pinned_schema():
    validator = AppServerProtocolValidator(load_bundled_protocol_contract())
    request = {
        "id": 1, "method": "turn/start",
        "params": {
            "threadId": "test-thread",
            "input": [{"type": "text", "text": "Plan the change", "text_elements": []}],
            "collaborationMode": {"mode": "plan", "settings": {"model": "test-model", "reasoning_effort": "high", "developer_instructions": None}},
        },
    }
    validator.validate_client_request(request)
    request["params"]["collaborationMode"]["mode"] = "invented-mode"
    with pytest.raises(ProtocolContractError):
        validator.validate_client_request(request)


def test_turn_permission_profile_is_validated_against_pinned_schema():
    validator = AppServerProtocolValidator(load_bundled_protocol_contract())
    request = {
        "id": 1, "method": "turn/start",
        "params": {
            "threadId": "test-thread",
            "input": [{"type": "text", "text": "Hello", "text_elements": []}],
            "permissions": "ha_bridge",
        },
    }
    validator.validate_client_request(request)
    request["params"]["permissions"] = {"type": "workspaceWrite"}
    with pytest.raises(ProtocolContractError):
        validator.validate_client_request(request)


def _write_tool_call_schema(tmp_path, change):
    schema = json.loads(
        (Path(codex_bridge_service.__file__).parent / "codex_app_server_protocol.schema.json").read_text(encoding="utf-8")
    )
    change(schema["definitions"])
    (tmp_path / "codex_app_server_protocol.schemas.json").write_text(json.dumps(schema), encoding="utf-8")
    return tmp_path


def test_tool_call_check_accepts_the_pinned_schema(tmp_path):
    _generator()._require_known_tool_call_fields(_write_tool_call_schema(tmp_path, lambda _: None))


@pytest.mark.parametrize(
    "change",
    [
        lambda d: d["DynamicToolCallParams"]["properties"].update(newField={"type": "string"}),
        lambda d: d["DynamicToolCallParams"]["properties"].pop("namespace"),
        lambda d: d["DynamicToolCallParams"]["required"].append("supportedResultFormat"),
        lambda d: d["DynamicToolResultFormat"]["enum"].append("newFormat"),
        lambda d: d.pop("DynamicToolCallParams"),
    ],
)
def test_tool_call_check_stops_when_codex_changes_the_callback(tmp_path, change):
    with pytest.raises(ProtocolContractError, match="tool call"):
        _generator()._require_known_tool_call_fields(_write_tool_call_schema(tmp_path, change))
