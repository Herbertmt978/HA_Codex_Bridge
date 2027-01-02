import json
from pathlib import Path

import pytest

from codex_bridge_service import mcp_manager as app_mcp_manager
from codex_bridge_service.routes.mcp import _problem as app_mcp_problem
from custom_components.codex_bridge.protocol import (
    ApiIncompatibleError,
    ApiRange,
    DiscoveryRecord,
    EndpointError,
    ProblemRecord,
    ReadyRecord,
    negotiate_api,
    validate_bridge_url,
)


FIXTURES = Path(__file__).parents[2] / "fixtures"
DISCOVERY_TOKEN = "discovery-token-0123456789abcdef0123456789"
DISCOVERY_UUID = "0123456789abcdef0123456789abcdef"


def _fixture(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def test_negotiates_v1_and_keeps_the_explicit_v0_compatibility_path() -> None:
    assert negotiate_api(ApiRange(1, 1)) == 1
    assert negotiate_api(ApiRange(0, 0), allow_legacy_v0=True) == 0


@pytest.mark.parametrize("api_range", [ApiRange(2, 2), ApiRange(0, 0)])
def test_rejects_non_overlapping_api_ranges_without_legacy_opt_in(
    api_range: ApiRange,
) -> None:
    with pytest.raises(ApiIncompatibleError) as error:
        negotiate_api(api_range)

    assert error.value.code == "api_incompatible"
    assert error.value.retryable is False


def test_parses_a_typed_immutable_v1_ready_record() -> None:
    ready = ReadyRecord.from_payload(_fixture("ready_v1.json"))

    assert ready.api == ApiRange(1, 1)
    assert ready.bridge_version == "0.6.0"
    assert ready.app_version == "0.6.0"
    assert ready.codex_version == "0.144.1"
    assert ready.image_revision == "a" * 40
    assert ready.architecture == "amd64"
    assert ready.is_v1 is True
    assert ready.capabilities == (
        "api_v1",
        "legacy_v0",
        "interactions_v2",
        "automations_v1",
        "mcp_admin_v1",
        "skills_v1",
        "plugins_v1",
        "agents_v1",
    )
    assert ready.readiness_state == "ready"
    assert ready.readiness_reasons == ()
    with pytest.raises(AttributeError):
        ready.bridge_version = "changed"  # type: ignore[misc]


def test_retains_verified_provider_feature_capabilities() -> None:
    payload = _fixture("ready_v1.json")
    payload["capabilities"].extend(["web_search_v1", "image_generation_v1"])

    ready = ReadyRecord.from_payload(payload)

    assert ready.capabilities[-2:] == ("web_search_v1", "image_generation_v1")


def test_chat_operations_capability_is_accepted_only_when_advertised() -> None:
    payload = _fixture("ready_v1.json")
    assert "chat_operations_v1" not in ReadyRecord.from_payload(payload).capabilities
    payload["capabilities"].append("chat_operations_v1")
    assert "chat_operations_v1" in ReadyRecord.from_payload(payload).capabilities


def test_assist_mcp_selection_capability_is_accepted_only_when_advertised() -> None:
    payload = _fixture("ready_v1.json")
    assert "assist_mcp_selection_v1" not in ReadyRecord.from_payload(payload).capabilities
    payload["capabilities"].append("assist_mcp_selection_v1")
    assert "assist_mcp_selection_v1" in ReadyRecord.from_payload(payload).capabilities


def test_retains_optional_browser_capability_without_enabling_it_for_older_apps() -> None:
    payload = _fixture("ready_v1.json")
    assert "browser_v1" not in ReadyRecord.from_payload(payload).capabilities
    payload["capabilities"].append("browser_v1")
    assert "browser_v1" in ReadyRecord.from_payload(payload).capabilities


def test_text_edits_require_explicit_support_separate_from_legacy_proposals() -> None:
    payload = _fixture("ready_v1.json")
    payload["capabilities"].append("automation_proposals_v1")
    assert "automation_text_edits_v1" not in ReadyRecord.from_payload(payload).capabilities
    payload["capabilities"].append("automation_text_edits_v1")
    ready = ReadyRecord.from_payload(payload)
    assert "automation_proposals_v1" in ready.capabilities
    assert "automation_text_edits_v1" in ready.capabilities


def test_retains_isolated_stdio_capability_only_when_advertised() -> None:
    payload = _fixture("ready_v1.json")
    assert "mcp_stdio_v1" not in ReadyRecord.from_payload(payload).capabilities
    payload["capabilities"].append("mcp_stdio_v1")
    assert "mcp_stdio_v1" in ReadyRecord.from_payload(payload).capabilities


def test_parses_legacy_v0_ready_only_with_explicit_compatibility() -> None:
    ready = ReadyRecord.from_payload(
        _fixture("ready_legacy_v0.json"), allow_legacy_v0=True
    )

    assert ready.api == ApiRange(0, 0)
    assert ready.is_v1 is False


def test_parses_an_immutable_redacted_discovery_record() -> None:
    discovery = DiscoveryRecord.from_payload(
        {
            "source": "hassio",
            "service": "codex_bridge",
            "slug": "codex_bridge",
            "uuid": DISCOVERY_UUID,
            "host": "172.30.32.5",
            "port": 8766,
            "token": DISCOVERY_TOKEN,
            "api": {"minimum": 1, "maximum": 1},
        }
    )

    assert discovery.base_url == "http://172.30.32.5:8766"
    assert discovery.api == ApiRange(1, 1)
    assert DISCOVERY_TOKEN not in repr(discovery)
    with pytest.raises(AttributeError):
        discovery.port = 9999  # type: ignore[misc]


@pytest.mark.parametrize(
    "payload",
    [
        {"source": "hassio"},
        {
            "source": "hassio",
            "service": "codex_bridge",
            "slug": "local_codex_bridge",
            "uuid": DISCOVERY_UUID,
            "host": "8.8.8.8",
            "port": 8766,
            "token": DISCOVERY_TOKEN,
            "api": {"minimum": 1, "maximum": 1},
        },
    ],
)
def test_rejects_malformed_or_public_discovery_without_echoing_token(
    payload: dict,
) -> None:
    with pytest.raises(EndpointError) as error:
        DiscoveryRecord.from_payload(payload)

    assert DISCOVERY_TOKEN not in repr(error.value)


@pytest.mark.parametrize(
    "host",
    ["127.0.0.1", "localhost", "local_codex_bridge", "169.254.1.1", "192.0.2.1"],
)
def test_rejects_non_app_supervisor_discovery_hosts(host: str) -> None:
    with pytest.raises(EndpointError):
        DiscoveryRecord.from_payload(
            {
                "source": "hassio",
                "service": "codex_bridge",
                "slug": "local_codex_bridge",
                "uuid": DISCOVERY_UUID,
                "host": host,
                "port": 8766,
                "token": DISCOVERY_TOKEN,
                "api": {"minimum": 1, "maximum": 1},
            }
        )


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("uuid", "bridge-instance-1"),
        ("slug", "evilcodex_bridge"),
        ("service", "other_service"),
        ("source", "user"),
    ],
)
def test_rejects_untrusted_discovery_identity(field: str, value: str) -> None:
    payload = {
        "source": "hassio",
        "service": "codex_bridge",
        "slug": "local_codex_bridge",
        "uuid": DISCOVERY_UUID,
        "host": "172.30.32.5",
        "port": 8766,
        "token": DISCOVERY_TOKEN,
        "api": {"minimum": 1, "maximum": 1},
    }
    payload[field] = value

    with pytest.raises(EndpointError):
        DiscoveryRecord.from_payload(payload)


def test_rejects_future_incompatible_ready_contract() -> None:
    with pytest.raises(ApiIncompatibleError):
        ReadyRecord.from_payload(_fixture("ready_future_incompatible.json"))


def test_rejects_malformed_ready_payload_without_echoing_it() -> None:
    with pytest.raises(EndpointError) as error:
        ReadyRecord.from_payload({"status": "broken", "detail": "bridge-token"})

    assert "bridge-token" not in repr(error.value)


@pytest.mark.parametrize(
    "url",
    [
        "not a url",
        "https://bridge.example.test/path",
        "http://8.8.8.8:8766",
        "http://0.0.0.0:8766",
        "http://224.0.0.1:8766",
        "https://evil.example.com",
        "http://bad host:8766",
        " http://127.0.0.1:8766",
        "http://user:password@127.0.0.1:8766",
    ],
)
def test_rejects_malformed_or_public_bridge_endpoints(url: str) -> None:
    with pytest.raises(EndpointError):
        validate_bridge_url(url)


def test_accepts_a_private_bridge_endpoint_without_rewriting_it() -> None:
    assert validate_bridge_url("http://127.0.0.1:8766/") == "http://127.0.0.1:8766"
    assert (
        validate_bridge_url("http://local_codex_bridge:8766")
        == "http://local_codex_bridge:8766"
    )
    assert validate_bridge_url("https://bridge.home.arpa") == "https://bridge.home.arpa"


@pytest.mark.parametrize(
    "token",
    [
        "short",
        "x" * 31,
        "x" * 31 + "\n",
        "replace-this-with-a-long-random-token",
        "x" * 513,
    ],
)
def test_rejects_short_or_control_character_discovery_tokens(token: str) -> None:
    with pytest.raises(EndpointError) as error:
        DiscoveryRecord.from_payload(
            {
                "source": "hassio",
                "service": "codex_bridge",
                "slug": "codex_bridge",
                "uuid": DISCOVERY_UUID,
                "host": "172.30.32.5",
                "port": 8766,
                "token": token,
                "api": {"minimum": 1, "maximum": 1},
            }
        )

    assert token not in repr(error.value)


def test_ready_record_rejects_hostile_version_and_reason_text_without_retaining_it() -> (
    None
):
    payload = _fixture("ready_v1.json")
    payload["bridge"]["version"] = "secret-token"
    payload["readiness"]["reasons"] = ["private-prompt"]

    with pytest.raises(EndpointError) as error:
        ReadyRecord.from_payload(payload)

    assert "secret-token" not in repr(error.value)
    assert "private-prompt" not in repr(error.value)


def test_problem_record_keeps_only_safe_cursor_recovery_metadata() -> None:
    problem = ProblemRecord.from_payload(
        410,
        {
            "detail": {
                "code": "event_cursor_expired",
                "retryable": False,
                "minimum_cursor": 42,
                "message": "secret-token",
                "snapshot": {
                    "required": True,
                    "cursor": 41,
                    "scope": "auth",
                    "thread_id": "thread_123",
                    "private": "secret-token",
                },
            }
        },
    )

    assert problem.code == "event_cursor_expired"
    assert problem.minimum_cursor == 42
    assert problem.snapshot_cursor == 41
    assert problem.scope == "auth"
    assert problem.thread_id == "thread_123"
    assert "secret-token" not in repr(problem)


def test_problem_record_preserves_web_search_queue_code_without_private_details() -> None:
    problem = ProblemRecord.from_payload(409, {"detail": {
        "code": "web_search_requires_queue", "retryable": False,
        "message": "private-token-sentinel", "token": "private-token-sentinel",
    }})
    assert problem.code == "web_search_requires_queue"
    assert problem.status == 409
    assert problem.retryable is False
    assert "private-token-sentinel" not in repr(problem)


def test_problem_record_redacts_unknown_remote_codes_and_untrusted_fields() -> None:
    problem = ProblemRecord.from_payload(
        409,
        {
            "detail": {
                "code": "secret-token",
                "retryable": "secret-token",
                "resource": "secret-token",
            }
        },
    )

    assert problem.code == "conflict"
    assert problem.retryable is False
    assert problem.resource is None
    assert "secret-token" not in repr(problem)


def test_problem_record_preserves_assist_policy_rejection_without_details() -> None:
    problem = ProblemRecord.from_payload(
        409,
        {"detail": {
            "code": "assist_policy_invalid",
            "retryable": False,
            "message": "private-provider-detail",
        }},
    )

    assert problem.code == "assist_policy_invalid"
    assert problem.retryable is False
    assert "private-provider-detail" not in repr(problem)


def test_problem_record_preserves_assist_selection_changed_code() -> None:
    problem = ProblemRecord.from_payload(
        409,
        {"detail": {"code": "assist_selection_changed", "retryable": False}},
    )

    assert problem.code == "assist_selection_changed"
    assert problem.retryable is False


def test_problem_record_preserves_account_reauthentication_code_without_details() -> None:
    problem = ProblemRecord.from_payload(
        409,
        {"detail": {
            "code": "account_profile_reauthentication_required",
            "retryable": False,
            "message": "private-provider-detail",
        }},
    )

    assert problem.code == "account_profile_reauthentication_required"
    assert problem.retryable is False
    assert "private-provider-detail" not in repr(problem)


def test_problem_record_preserves_safe_mcp_elicitation_unavailable_code() -> None:
    problem = ProblemRecord.from_payload(
        503,
        {
            "detail": {
                "code": "mcp_elicitation_unavailable",
                "retryable": True,
                "message": "private-provider-detail",
            }
        },
    )

    assert problem.code == "mcp_elicitation_unavailable"
    assert problem.retryable is True
    assert "private-provider-detail" not in repr(problem)


def test_problem_record_preserves_community_binding_conflict_without_details() -> None:
    problem = ProblemRecord.from_payload(409, {"detail": {
        "code": "community_mcp_connection_changed", "retryable": False,
        "message": "private-provider-detail",
    }})
    assert problem.code == "community_mcp_connection_changed"
    assert problem.retryable is False
    assert "private-provider-detail" not in repr(problem)


def test_problem_record_preserves_credential_binding_conflict_without_details() -> None:
    problem = ProblemRecord.from_payload(409, {"detail": {
        "code": "mcp_credential_binding_conflict", "retryable": False,
        "message": "private-provider-detail",
    }})
    assert problem.code == "mcp_credential_binding_conflict"
    assert problem.retryable is False
    assert "private-provider-detail" not in repr(problem)


_APP_MCP_ERRORS = sorted(
    (value for value in vars(app_mcp_manager).values()
     if isinstance(value, type) and issubclass(value, app_mcp_manager.McpManagerError)),
    key=lambda error: error.__name__,
)


@pytest.mark.parametrize("error", _APP_MCP_ERRORS, ids=lambda error: error.__name__)
def test_every_app_mcp_refusal_keeps_its_code_through_the_parser(error) -> None:
    """The Integration branches on these codes, so none may fall back to a status default."""
    sent = app_mcp_problem(error())
    problem = ProblemRecord.from_payload(sent.status_code, {"detail": sent.detail})
    assert problem.code == error.code
    assert problem.retryable is error.retryable
