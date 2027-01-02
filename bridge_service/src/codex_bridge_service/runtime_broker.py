from __future__ import annotations

import hashlib
import json
import os
from collections.abc import Callable, Mapping
from contextlib import contextmanager, nullcontext
from copy import deepcopy
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from threading import Event, RLock, Thread, current_thread
from time import monotonic, sleep
from typing import Any, Iterator, Literal, Protocol, cast
from uuid import uuid4

from .activity_display import command_preview
from .child_agents import ChildAgents, ChildAgentError, ChildOwner
from .assist_mcp import private_execution_directory
from .assist_timing import AssistTimer

from .codex_app_server import (
    DEFERRED_RESPONSE,
    AppServerNotification,
    AppServerRemoteError,
    AppServerRequest,
    AppServerTimeoutError,
    CodexAppServerError,
)
from .codex_app_server_contract import (
    DYNAMIC_TOOL_CALL_FIELDS,
    DYNAMIC_TOOL_RESULT_FORMAT_FIELD,
    DYNAMIC_TOOL_RESULT_FORMATS,
    load_bundled_protocol_contract,
)
from .browser_broker import BrowserBroker, BrowserInvocationContext
from .browser_contract import browser_dynamic_tool_spec
from .host_access import HostAccessError, HostAccessManager, HostLease
from .host_access_contract import HostResult, host_dynamic_tool_spec
from .mcp_elicitation import parse_elicitation, validate_form_content
from .mcp_manager import McpManager
from .event_store import (
    DurableOperationTooLargeError,
    EventDraft,
    EventPayloadTooLargeError,
    EventStoreAdmissionError,
    EventStoreError,
    OutboxWrite,
    StoredEventRecord,
    ThreadEventSequenceExpiredError,
)
from .generated_images import validate_generated_image_result
from .models import (
    ContextUsageRecord,
    ArtifactRecord,
    InteractionResultRecord,
    PendingInteractionRecord,
    ProjectKind,
    QueuedPromptRecord,
    RunMode,
    RunRecord,
    RuntimeProfile,
    ThreadRecord,
)
from .resource_limits import ResourceLimitError, ResourceLimits
from .goals import GoalSnapshotStale, goal_context_text
from .run_failure_log import (
    report_run_failure,
    start_error_detail,
    turn_error_detail,
)
from .runtime_gate import (
    RuntimeGate,
    RuntimeGateSnapshot,
    RuntimeLease,
    RuntimeLeaseCancelledError,
    RuntimeLeaseTimeoutError,
    RuntimeMutationConflictError,
)
from .runtime_policy import (
    RuntimeProtocolMismatchError,
    approval_display,
    approval_workspace_paths,
    bounded_raw_text,
    bounded_text,
    interaction_correlation,
    mode_policy,
    normalize_workspace_path,
    question_display,
    validate_steer_result,
    validate_thread_result,
    validate_turn_result,
)
from .runtime_state import (
    RuntimeInteractionState,
    RuntimeRequestOutcome,
    RuntimeRunState,
    RuntimeStateCommitUnknownError,
    RuntimeStateCorruptError,
    RuntimeStateError,
    RuntimeStateRecord,
    RuntimeStateStore,
    runtime_fingerprint,
)
from .storage import (
    BridgeStorage,
    DurableMutationPendingError,
    ProjectMutationError,
    ThreadNotFoundError,
)
from .workspace import WorkspaceBoundary, WorkspaceBoundaryError
from .chat_context import (ChatContextReference, ChatContextError, capture_chat_context, append_chat_context, reference_of)
from .usage_history import DurationBudget, UsageHistory, UsageHistoryError, UsageRun
from .workspace_context import (
    MAX_WORKSPACE_CONTEXTS,
    WorkspaceContextAttachment,
    WorkspaceContextLimitError,
    WorkspaceContextReference,
    WorkspaceContextStaleError,
    capture_workspace_context,
    visible_prompt,
)


class _AppServer(Protocol):
    @property
    def generation(self) -> int: ...

    def request(
        self,
        method: str,
        params: object = None,
        *,
        timeout_seconds: float | None = None,
    ) -> object: ...

    def respond(
        self,
        request: AppServerRequest,
        *,
        result: object,
    ) -> None: ...

    def register_notification_handler(self, method: str, handler: object) -> None: ...

    def register_request_handler(self, method: str, handler: object) -> None: ...

    def discard_server_request(
        self,
        request_id: str | int,
        expected_generation: int,
    ) -> bool: ...

    def abort_generation(self, expected_generation: int) -> bool: ...


class _ImageGenerationAuthority(Protocol):
    def authorize_image_generation(self, expected_generation: int) -> int | None: ...

    def is_image_generation_authorized(
        self,
        expected_generation: int,
        expected_revision: int,
    ) -> bool: ...

    def acquire_image_generation_publication_lease(
        self,
        expected_generation: int,
        expected_revision: int,
    ) -> object | None: ...


class RuntimeBrokerError(RuntimeError):
    code = "runtime_error"
    status_code = 409
    retryable = False

    def __init__(self, message: str) -> None:
        super().__init__(message)

    def public_detail(self) -> dict[str, object]:
        return {"code": self.code, "retryable": self.retryable}


class RuntimeRequestConflictError(RuntimeBrokerError):
    code = "runtime_request_conflict"

    def __init__(self) -> None:
        super().__init__("The client request ID was already used for different input.")


class RuntimeWorkspaceContextStaleError(RuntimeBrokerError):
    code = "stale_context"
    status_code = 409

    def __init__(self) -> None:
        super().__init__(
            "A selected workspace file changed or moved. Refresh its excerpt before sending again."
        )

    def public_detail(self) -> dict[str, object]:
        return {
            "code": self.code,
            "retryable": False,
            "message": str(self),
        }


class RuntimeWorkspaceContextLimitError(RuntimeBrokerError):
    code = "workspace_context_limit_exceeded"
    status_code = 413

    def __init__(self) -> None:
        super().__init__("The selected workspace excerpts exceed their size limit.")


class AssistPolicyError(RuntimeBrokerError):
    code = "assist_policy_invalid"

    def __init__(self) -> None:
        super().__init__("Assist turns must keep their restricted task policy.")


class RuntimeUnavailableError(RuntimeBrokerError):
    code = "app_server_unavailable"
    status_code = 503
    retryable = True

    def __init__(self) -> None:
        super().__init__("The Codex app server is unavailable.")


class RuntimeAuthenticationRequiredError(RuntimeBrokerError):
    code = "authentication_required"

    def __init__(self) -> None:
        super().__init__(
            "ChatGPT sign-in must be verified before Codex can start a turn."
        )


class RuntimeThreadOperationConflictError(RuntimeBrokerError):
    code = "runtime_thread_operation_conflict"

    def __init__(self) -> None:
        super().__init__("The chat cannot be forked in its current state.")


class RuntimeThreadOperationUnknownError(RuntimeBrokerError):
    code = "runtime_thread_operation_unknown"
    status_code = 503

    def __init__(self) -> None:
        super().__init__("Codex fork state could not be verified; refresh the chat before retrying.")


class RuntimeClosedError(RuntimeBrokerError):
    code = "runtime_closed"
    status_code = 503

    def __init__(self) -> None:
        super().__init__("The Codex runtime broker is closed.")


class RuntimeSteerOutcomeUnknownError(RuntimeBrokerError):
    code = "steer_outcome_unknown"

    def __init__(self) -> None:
        super().__init__(
            "Codex may have received the follow-up; it will not be replayed."
        )


class InteractionNotFoundError(RuntimeBrokerError):
    code = "interaction_not_found"
    status_code = 404

    def __init__(self) -> None:
        super().__init__("The Codex interaction was not found.")


class InteractionStaleError(RuntimeBrokerError):
    code = "interaction_stale"
    status_code = 410

    def __init__(self) -> None:
        super().__init__("The Codex interaction is no longer active.")


class InteractionResolvedError(RuntimeBrokerError):
    code = "interaction_already_resolved"

    def __init__(self) -> None:
        super().__init__("The Codex interaction has already been resolved.")


class InteractionOutcomeUnknownError(RuntimeBrokerError):
    code = "interaction_outcome_unknown"

    def __init__(self) -> None:
        super().__init__(
            "Codex may have received the interaction response before restart."
        )


class TurnChangedError(RuntimeBrokerError):
    code = "turn_changed"

    def __init__(self) -> None:
        super().__init__("The active Codex turn has changed.")


class TurnCancellingError(RuntimeBrokerError):
    code = "turn_cancelling"

    def __init__(self) -> None:
        super().__init__("The active Codex turn is being cancelled.")


class RuntimePromptPendingError(RuntimeBrokerError):
    code = "thread_prompt_pending"
    retryable = True

    def __init__(self) -> None:
        super().__init__("This chat already has a Codex prompt waiting to start.")


class QueuedPromptNotFoundError(RuntimeBrokerError):
    code = "queued_prompt_not_found"

    def __init__(self) -> None:
        super().__init__("The prompt is no longer queued.")


class QueuedPromptRevisionConflictError(RuntimeBrokerError):
    code = "queued_prompt_revision_conflict"

    def __init__(self) -> None:
        super().__init__("The queued prompt changed; refresh the queue and try again.")


class RuntimeCollaborationModeUnavailableError(RuntimeBrokerError):
    code = "capabilities_unavailable"
    status_code = 422

    def __init__(self) -> None:
        super().__init__("The locked Codex runtime does not support Plan mode.")


class RuntimeCollaborationModeConflictError(RuntimeBrokerError):
    code = "collaboration_mode_requires_queue"

    def __init__(self) -> None:
        super().__init__("Changing collaboration mode requires a queued turn.")


class RuntimeWebSearchModeConflictError(RuntimeBrokerError):
    code = "web_search_requires_queue"

    def __init__(self) -> None:
        super().__init__(
            "Choose Queue or wait for the active response to finish to change web search."
        )


class RuntimeThreadBusyError(RuntimeBrokerError):
    code = "runtime_thread_busy"
    retryable = True

    def __init__(self) -> None:
        super().__init__(
            "A chat cannot be deleted while Codex owns an active or queued turn."
        )


class RuntimeAttachmentsUnavailableError(RuntimeBrokerError):
    code = "runtime_attachments_not_ready"

    def __init__(self) -> None:
        super().__init__(
            "Attachments require the resumable, checksum-bound runtime transport."
        )


class RuntimeStateCapacityError(RuntimeBrokerError):
    code = "runtime_idempotency_capacity"
    status_code = 503

    def __init__(self) -> None:
        super().__init__(
            "The Codex request history is full; remove an old chat before retrying."
        )


class RuntimeEventPayloadTooLargeError(RuntimeBrokerError):
    code = "runtime_event_payload_too_large"
    status_code = 413

    def __init__(self) -> None:
        super().__init__("The prompt is too large for the durable event journal.")


class _RuntimeTotalDeadlineExceeded(RuntimeError):
    pass


_TERMINAL_RUN_STATES = {"completed", "cancelled", "failed", "interrupted"}
_BUNDLED_PROTOCOL_CONTRACT = load_bundled_protocol_contract()
_MANAGED_WEB_SEARCH_DEFAULT = "cached"
_LIVE_WEB_SEARCH_GUIDANCE = (
    "Application web-search policy: Live web search is available. "
    "When the request depends on current, recent, changing, scheduled, price, "
    "weather, news, rules, or other time-sensitive information, use the native "
    "web-search tool before answering unless the user explicitly asks you not to. "
    "Use the native tool rather than shell commands for network access. "
    "Do not include credentials, private workspace contents, or unrelated personal "
    "data in search queries."
)
_PENDING_INTERACTION_STATES = {"pending", "responding"}
_MAX_REQUEST_OUTCOMES = 50_000
_MAX_TERMINAL_RUNS = 1024
_MAX_TERMINAL_INTERACTIONS = 2048
_MAX_PRE_RESPONSE_CALLBACKS = 16
_SAFE_ITEM_STATUSES = frozenset(
    {"inProgress", "completed", "succeeded", "failed", "declined"}
)
_SAFE_COMMAND_ACTION_TYPES = frozenset({"read", "listFiles", "search", "unknown"})
_SAFE_WEB_SEARCH_ACTION_TYPES = frozenset({"search", "openPage", "findInPage", "other"})
_SAFE_CHANGE_KINDS = frozenset({"add", "delete", "update"})
_SAFE_COLLAB_AGENT_OPERATIONS = frozenset(
    {"spawnAgent", "sendInput", "resumeAgent", "wait", "closeAgent"}
)
_SAFE_COLLAB_AGENT_STATES = frozenset(
    {
        "pendingInit",
        "running",
        "interrupted",
        "completed",
        "errored",
        "shutdown",
        "notFound",
    }
)
_SAFE_SUB_AGENT_ACTIVITY_KINDS = frozenset({"started", "interacted", "interrupted"})
_MAX_ITEM_ACTIVITY_DURATION_MS = 86_400_000
_MAX_SAFE_AGENT_STATE_COUNT = 9_007_199_254_740_991
_BROWSER_DYNAMIC_TOOLS = frozenset(
    {
        "open",
        "navigate",
        "inspect",
        "click",
        "type",
        "select",
        "wait",
        "screenshot",
        "pdf",
        "close",
    }
)
_MAX_BROWSER_DYNAMIC_TEXT_BYTES = 32 * 1024
_MAX_BROWSER_DYNAMIC_IMAGE_URL_BYTES = 6 * 1024 * 1024
_MAX_BROWSER_DYNAMIC_ARGUMENT_BYTES = 32 * 1024
_MAX_BROWSER_TOOL_REPLAYS_PER_TURN = 128
_PLAN_BROWSER_READ_TOOLS = frozenset(
    {"open", "navigate", "inspect", "wait", "screenshot", "pdf", "close"}
)
_NOTIFICATIONS = (
    "thread/tokenUsage/updated",
    "turn/started",
    "item/agentMessage/delta",
    "item/reasoning/summaryPartAdded",
    "item/reasoning/summaryTextDelta",
    "item/reasoning/textDelta",
    "item/plan/delta",
    "turn/plan/updated",
    "turn/diff/updated",
    "item/fileChange/patchUpdated",
    "item/started",
    "item/completed",
    "turn/completed",
    "error",
    "serverRequest/resolved",
)
_REQUESTS = (
    "item/tool/call",
    "item/commandExecution/requestApproval",
    "item/fileChange/requestApproval",
    "item/permissions/requestApproval",
    "item/tool/requestUserInput",
    "execCommandApproval",
    "applyPatchApproval",
)


@dataclass(frozen=True, slots=True)
class _GeneratedImagePublication:
    run_id: str
    thread_id: str
    generation: int
    codex_thread_id: str
    turn_id: str
    item_id: str
    status: str | None
    result: object
    mime_type: str | None
    payload: dict[str, object]
    authorized: bool
    authority_lease: object | None


@dataclass(frozen=True, slots=True)
class _SafeFailure:
    """A fixed public failure projection for untrusted Codex error data."""

    message: str
    failure_type: str
    blocked: bool = False
    auth_required: bool = False


# Every kind in Codex's bundled schema needs an entry here, and every failure type
# needs a message in the panel's run-activity.js. test_run_failures.py checks both.
_TURN_FAILURES = {
    "usageLimitExceeded": _SafeFailure(
        "Codex usage limits have been reached.",
        "limits.exhausted",
        blocked=True,
    ),
    "apiKeySpendLimitExceeded": _SafeFailure(
        "The API key has reached its spend limit.",
        "limits.api_key_spend",
    ),
    "projectSpendLimitExceeded": _SafeFailure(
        "The API project has reached its spend limit.",
        "limits.project_spend",
    ),
    "organizationSpendLimitExceeded": _SafeFailure(
        "The API organisation has reached its spend limit.",
        "limits.organization_spend",
    ),
    "gatewaySpendLimitExceeded": _SafeFailure(
        "The gateway has reached its spend limit.",
        "limits.gateway_spend",
    ),
    "rateLimitExceeded": _SafeFailure(
        "Codex is receiving too many requests. Wait a moment, then try again.",
        "limits.rate",
    ),
    "unauthorized": _SafeFailure(
        "Codex sign-in expired. Start a new sign-in from Home Assistant.",
        "auth.expired",
        auth_required=True,
    ),
    "contextWindowExceeded": _SafeFailure(
        "The Codex conversation context is full.",
        "context.window_exceeded",
    ),
    "sessionBudgetExceeded": _SafeFailure(
        "The Codex session budget has been reached.",
        "session.budget_exhausted",
    ),
    "modelNotFound": _SafeFailure(
        "The selected Codex model was not found. Choose another model.",
        "model.not_found",
    ),
    "serverOverloaded": _SafeFailure(
        "The Codex service is temporarily overloaded.",
        "service.overloaded",
    ),
    "policyCapacityUnavailable": _SafeFailure(
        "Codex has no capacity for this kind of request right now. Try again later.",
        "service.policy_capacity_unavailable",
    ),
    "flexUnavailable": _SafeFailure(
        "Codex has no flex capacity right now. Try again later.",
        "service.flex_unavailable",
    ),
    "sandboxError": _SafeFailure(
        "The Codex sandbox could not complete the turn.",
        "sandbox.error",
    ),
    "cyberPolicy": _SafeFailure(
        "Codex could not complete this request because of its safety policy.",
        "policy.cyber",
    ),
    "bioPolicy": _SafeFailure(
        "Codex could not complete this request because of its biology safety policy.",
        "policy.bio",
    ),
    "misalignmentPolicyViolation": _SafeFailure(
        "Codex stopped because a safety check flagged what it was doing.",
        "policy.misalignment",
    ),
    "inferenceHookDenied": _SafeFailure(
        "Your ChatGPT workspace's rules refused this request.",
        "policy.inference_hook_denied",
    ),
    "tooManyDenials": _SafeFailure(
        "Codex stopped because too many of its actions were refused.",
        "policy.too_many_denials",
    ),
    "internalServerError": _SafeFailure(
        "The Codex service encountered an internal error.",
        "service.internal_error",
    ),
    "badRequest": _SafeFailure(
        "Codex could not process this request.",
        "request.invalid",
    ),
    "threadRollbackFailed": _SafeFailure(
        "Codex could not restore the conversation after the turn failed.",
        "thread.rollback_failed",
    ),
    "other": _SafeFailure("Codex could not complete the turn.", "run.failed"),
    "httpConnectionFailed": _SafeFailure(
        "Codex could not connect to the service.",
        "network.http_connection_failed",
    ),
    "responseStreamConnectionFailed": _SafeFailure(
        "Codex could not connect to the response stream.",
        "network.response_stream_connection_failed",
    ),
    "responseStreamDisconnected": _SafeFailure(
        "The Codex response stream disconnected before completion.",
        "network.response_stream_disconnected",
    ),
    "responseTooManyFailedAttempts": _SafeFailure(
        "Codex could not recover the response stream after several attempts.",
        "network.response_stream_retry_exhausted",
    ),
    "activeTurnNotSteerable": _SafeFailure(
        "The active Codex turn cannot accept this follow-up yet.",
        "turn.not_steerable",
    ),
}
# Codex never accepted the run.
_START_FAILURES = {
    "timed_out": _SafeFailure(
        "Codex took too long to start. Try again. The App log has the details.",
        "start.timed_out",
    ),
    "rejected": _SafeFailure(
        "Codex refused to start the turn. The App log has the reason.",
        "start.rejected",
    ),
    "unexpected_settings": _SafeFailure(
        "Codex did not start with the settings the Bridge asked for, so the run was stopped. The App log names them.",
        "start.unexpected_settings",
    ),
    "unavailable": _SafeFailure(
        "Codex was not available to start the turn. Try again. The App log has the details.",
        "start.unavailable",
    ),
    "failed": _SafeFailure(
        "Codex could not start the turn. The App log has the details.",
        "start.failed",
    ),
}
# The Bridge ended the run itself.
_BRIDGE_FAILURES = {
    "timed_out": _SafeFailure("The Codex turn timed out.", "run.timed_out"),
    "too_many_callbacks": _SafeFailure(
        "Codex sent too many callbacks before the turn was identified.",
        "run.too_many_callbacks",
    ),
    "response_undelivered": _SafeFailure(
        "Codex could not receive a required response.",
        "run.response_undelivered",
    ),
    "question_expired": _SafeFailure(
        "A Codex approval or question timed out.",
        "interaction.expired",
    ),
    "mcp_question_ended": _SafeFailure(
        "An MCP question expired or its server or account changed.",
        "interaction.mcp_ended",
    ),
}


@dataclass(frozen=True, slots=True)
class _BrowserThreadAuthority:
    """Ephemeral proof that one fresh Codex thread received our tool namespace."""

    generation: int
    codex_thread_id: str


@dataclass(slots=True)
class _BrowserToolReplay:
    """At-most-once record for one app-server dynamic-tool callback."""

    fingerprint: str
    result: dict[str, object] | None = None


class PromptAdmission:
    """Opaque one-shot ownership of one exact prompt admission decision."""

    __slots__ = (
        "_broker",
        "_client_request_id",
        "_fingerprint",
        "_lease",
        "_replay_run",
        "_state",
        "_unattended",
        "_web_search",
    )

    def __init__(
        self,
        broker: RuntimeBroker,
        *,
        client_request_id: str,
        fingerprint: str,
        unattended: bool,
        web_search: Literal["live", "disabled"] | None,
        lease: RuntimeLease | None,
        replay_run: RunRecord | None = None,
    ) -> None:
        self._broker = broker
        self._client_request_id = client_request_id
        self._fingerprint = fingerprint
        self._unattended = unattended
        self._web_search = web_search
        self._lease = lease
        self._replay_run = replay_run
        self._state: Literal["reserved", "replay", "transferred", "released"] = (
            "replay" if replay_run is not None else "reserved"
        )

    @property
    def replay_run(self) -> RunRecord | None:
        if self._replay_run is None:
            return None
        return self._replay_run.model_copy(deep=True)

    def __repr__(self) -> str:
        return f"PromptAdmission(state={self._state!r})"


class RuntimeBroker:
    """Durable, bounded broker for the single supervised Codex app-server."""

    def __init__(
        self,
        storage: BridgeStorage,
        app_server: _AppServer,
        runtime_gate: RuntimeGate,
        *,
        resource_limits: ResourceLimits | None = None,
        queue_wait_timeout_seconds: float | None = None,
        control_request_timeout_seconds: float = 30.0,
        watchdog_interval_seconds: float = 0.25,
        turn_timeout_seconds: float | None = None,
        cancel_grace_seconds: float | None = None,
        interaction_timeout_seconds: float | None = None,
        run_terminal_listener: Callable[[str, str, str, bool], None] | None = None,
        image_generation_authority: _ImageGenerationAuthority | None = None,
        browser_broker: BrowserBroker | None = None,
        browser_dynamic_tools_enabled: bool = False,
        host_access: HostAccessManager | None = None,
        provider_admission_check: Callable[[], bool] | None = None,
        provider_account_owner_marker: Callable[[], str | None] | None = None,
        provider_account_label: Callable[[], str | None] | None = None,
        auth_failure_listener: Callable[[int], None] | None = None,
        mcp_manager: McpManager | None = None,
    ) -> None:
        if type(browser_dynamic_tools_enabled) is not bool:
            raise ValueError("browser dynamic tool state must be a boolean")
        self.storage = storage
        self.app_server = app_server
        self.gate = runtime_gate
        self.limits = resource_limits or storage.resource_limits or ResourceLimits()
        if self.limits.max_active_turns != 1:
            raise ValueError("RuntimeBroker requires exactly one active turn.")
        if runtime_gate.limits != self.limits:
            raise ValueError(
                "RuntimeBroker and runtime gate require identical resource limits."
            )
        self.queue_wait_timeout_seconds = (
            self.limits.run_total_timeout_seconds
            if queue_wait_timeout_seconds is None
            else _positive_timeout(queue_wait_timeout_seconds)
        )
        self.control_request_timeout_seconds = _positive_timeout(
            control_request_timeout_seconds
        )
        self.watchdog_interval_seconds = _positive_timeout(watchdog_interval_seconds)
        self.turn_timeout_seconds = (
            self.limits.run_total_timeout_seconds
            if turn_timeout_seconds is None
            else _positive_timeout(turn_timeout_seconds)
        )
        self.cancel_grace_seconds = (
            self.limits.cancel_grace_seconds
            if cancel_grace_seconds is None
            else _positive_timeout(cancel_grace_seconds)
        )
        self.interaction_timeout_seconds = (
            self.limits.run_idle_timeout_seconds
            if interaction_timeout_seconds is None
            else _positive_timeout(interaction_timeout_seconds)
        )
        self._run_terminal_listener = run_terminal_listener
        self._auth_failure_listener = auth_failure_listener
        self._assist_mcp_manager = mcp_manager
        # An acknowledged ID is unavailable after a lost/invalid thread/start
        # response. Keep the live dispatch fence until validation has finished;
        # a Bridge restart already replaces the entire native generation.
        self._assist_loading_runs: set[str] = set()
        # In-memory only: step timings for the App log, never persisted.
        self._assist_timers: dict[str, AssistTimer] = {}
        self._mcp_manager = mcp_manager if mcp_manager is not None and mcp_manager.enabled else None
        self._image_generation_authority = image_generation_authority
        self._browser_broker = browser_broker
        self._host_access = host_access
        self._host_pending: dict[str, HostLease] = {}
        self._host_turns: dict[str, tuple[BrowserInvocationContext, HostLease]] = {}
        self._host_replays: dict[str, dict[str, _BrowserToolReplay]] = {}
        self._host_thread_grants: dict[str, tuple[int, str]] = {}
        # This has no durable representation. A restored runtime cannot regain
        # access to client-owned tools that were registered on a prior Codex
        # app-server generation.
        self._browser_dynamic_tools_enabled = browser_dynamic_tools_enabled
        self._provider_admission_check = provider_admission_check
        self._provider_account_owner_marker = provider_account_owner_marker
        self._provider_account_label = provider_account_label
        self._deferred_recovered_queue_ids: set[str] = set()
        self._recovering_queue_ids: set[str] = set()
        self._browser_pending_thread_authorities: dict[
            str, _BrowserThreadAuthority
        ] = {}
        self._browser_turn_authorities: dict[str, BrowserInvocationContext] = {}
        self._browser_tool_replays: dict[str, dict[str, _BrowserToolReplay]] = {}
        self._store = RuntimeStateStore(
            storage.root,
            durable_outbox=storage.durable_outbox,
        )
        self._recovered_corrupt_state = False
        try:
            self._state = self._store.load()
        except RuntimeStateCorruptError:
            self._store.quarantine_corrupt()
            self._state = RuntimeStateRecord()
            self._recovered_corrupt_state = True
        self._lock = RLock()
        self.child_agents = ChildAgents(storage.root, app_server,
                                        request=self._request_child_agents_locked,
                                        active_authority=self._child_control_authority_locked)
        self.usage_history: UsageHistory | None = None
        self._usage_unavailable = False
        try:
            self.usage_history = UsageHistory(storage.root)
        except (UsageHistoryError, WorkspaceBoundaryError, OSError):
            # Optional observations must not prevent execution. Preserve the
            # original confined file; no empty replacement or inferred zero.
            self._usage_unavailable = True
        self._leases: dict[str, RuntimeLease] = {}
        self._pending_prompt_admissions: dict[str, PromptAdmission] = {}
        self._completion_events: dict[str, Event] = {}
        self._server_requests: dict[str, AppServerRequest] = {}
        self._item_paths: dict[tuple[str, str], list[str]] = {}
        self._pre_response_callbacks: dict[
            str, list[AppServerNotification | AppServerRequest]
        ] = {}
        self._pre_response_request_owners: dict[tuple[int, str | int], str] = {}
        self._callback_replays_in_progress: set[str] = set()
        self._inflight_publications: dict[str, int] = {}
        self._inflight_image_items: set[tuple[str, str]] = set()
        self._workers: set[Thread] = set()
        self._pending_artifact_reconciliations: dict[str, int] = {}
        self._artifact_reconciliation_worker: Thread | None = None
        self._activity: dict[str, float] = {}
        self._started = False
        self._closed = False
        self._fatal_error = False
        for method in _NOTIFICATIONS:
            app_server.register_notification_handler(method, self._on_notification)
        for method in _REQUESTS:
            app_server.register_request_handler(method, self._on_server_request)
        if self._mcp_manager is not None:
            app_server.register_request_handler("mcpServer/elicitation/request", self._on_server_request)

    @property
    def supports_assist_mcp_selection(self) -> bool:
        return (
            getattr(self.app_server, "thread_unload_delay_seconds", None) == 0
            and type(getattr(self.app_server, "thread_unload_delay_seconds", None)) is int
            and callable(getattr(self._assist_mcp_manager, "assist_thread_config", None))
        )

    def start(self, *, defer_recovered_queued_runs: bool = False) -> None:
        if type(defer_recovered_queued_runs) is not bool:
            raise ValueError("deferred queue recovery state must be a boolean")
        with self._lock:
            if self._closed:
                raise RuntimeUnavailableError()
            if self._started:
                return
            if self._recovered_corrupt_state:
                self._repair_thread_projections_after_state_reset_locked()
            generation = self.app_server.generation
            self._reconcile_generation_locked(generation, reason="bridge restarted")
            self._repair_orphaned_thread_projections_locked()
            self._started = True
            queued = sorted(
                (
                    run
                    for run in self._state.runs.values()
                    if run.status == "queued" and run.prompt is not None
                ),
                key=lambda run: (run.created_at, run.run_id),
            )
            for run in queued:
                if defer_recovered_queued_runs:
                    self._deferred_recovered_queue_ids.add(run.run_id)
                    continue
                lease = self.gate.reserve_prompt(
                    client_request_id=run.client_request_id
                )
                self._leases[run.run_id] = lease
                self._completion_events[run.run_id] = Event()
                self._spawn_worker_locked(run.run_id)

    def resume_recovered_queued_runs(self) -> None:
        """Claim restart-safe queued prompts after account binding settles."""

        with self._lock:
            self._require_started_locked()
            run_ids = sorted(
                self._deferred_recovered_queue_ids,
                key=lambda run_id: (
                    self._state.runs[run_id].created_at,
                    run_id,
                ) if run_id in self._state.runs else ("", run_id),
            )
        for run_id in run_ids:
            with self._lock:
                if self._closed or run_id in self._recovering_queue_ids:
                    continue
                run = self._state.runs.get(run_id)
                if (
                    run is None
                    or run.status != "queued"
                    or run.follow_up_mode != "queue"
                    or run.turn_start_dispatched
                    or run.prompt is None
                ):
                    self._deferred_recovered_queue_ids.discard(run_id)
                    continue
                try:
                    self._remaining_total_budget_locked(run)
                except (RuntimeStateError, _RuntimeTotalDeadlineExceeded):
                    self._terminalize_locked(
                        run, "cancelled", "The queued prompt expired."
                    )
                    self._deferred_recovered_queue_ids.discard(run_id)
                    continue
                self._recovering_queue_ids.add(run_id)
                worker = Thread(
                    target=self._recover_deferred_queued_run,
                    args=(run_id,),
                    name=f"CodexQueueRecovery-{run_id}",
                    daemon=True,
                )
                self._workers.add(worker)
                worker.start()

    def _recover_deferred_queued_run(self, run_id: str) -> None:
        """Wait lease-free for auth readiness, then claim one queued turn."""

        try:
            while True:
                with self._lock:
                    run = self._state.runs.get(run_id)
                    if (
                        self._closed
                        or run is None
                        or run.status != "queued"
                        or run.follow_up_mode != "queue"
                        or run.turn_start_dispatched
                        or run.prompt is None
                    ):
                        return
                    try:
                        remaining = self._remaining_total_budget_locked(run)
                    except (RuntimeStateError, _RuntimeTotalDeadlineExceeded):
                        self._terminalize_locked(
                            run, "cancelled", "The queued prompt expired."
                        )
                        return
                    expected_owner_marker = run.account_owner_marker

                owner_marker = self._current_provider_account_owner_marker()
                if (
                    owner_marker is None
                    or expected_owner_marker is None
                    or owner_marker != expected_owner_marker
                ):
                    self._cancel_deferred_recovered_queue(
                        run_id,
                        "The queued prompt’s ChatGPT account could not be verified. Send it again after signing in.",
                    )
                    return

                if not self._provider_admission_allowed():
                    sleep(min(0.05, remaining))
                    continue

                with self._lock:
                    run = self._state.runs.get(run_id)
                    if (
                        self._closed
                        or run is None
                        or run.status != "queued"
                        or run.follow_up_mode != "queue"
                        or run.turn_start_dispatched
                        or run.prompt is None
                    ):
                        return
                    try:
                        remaining = self._remaining_total_budget_locked(run)
                    except (RuntimeStateError, _RuntimeTotalDeadlineExceeded):
                        self._terminalize_locked(
                            run, "cancelled", "The queued prompt expired."
                        )
                        return
                    try:
                        lease = self.gate.reserve_prompt(
                            client_request_id=run.client_request_id
                        )
                    except RuntimeMutationConflictError:
                        lease = None

                if lease is None:
                    # Auth reconciliation can briefly own the gate during the
                    # same-account startup read. Recheck the owner before
                    # waiting again; a real owner change is cancelled above.
                    sleep(min(0.05, remaining))
                    continue

                current_owner_marker = self._current_provider_account_owner_marker()
                admission_ready = self._provider_admission_allowed()
                with self._lock:
                    run = self._state.runs.get(run_id)
                    if (
                        self._closed
                        or run is None
                        or run.status != "queued"
                        or run.follow_up_mode != "queue"
                        or run.turn_start_dispatched
                        or run.prompt is None
                    ):
                        lease.release()
                        return
                    if (
                        current_owner_marker is None
                        or run.account_owner_marker is None
                        or current_owner_marker != run.account_owner_marker
                    ):
                        lease.release()
                        self._terminalize_locked(
                            run,
                            "cancelled",
                            "The queued prompt’s ChatGPT account could not be verified. Send it again after signing in.",
                        )
                        return
                    try:
                        self._remaining_total_budget_locked(run)
                    except (RuntimeStateError, _RuntimeTotalDeadlineExceeded):
                        lease.release()
                        self._terminalize_locked(
                            run, "cancelled", "The queued prompt expired."
                        )
                        return
                    if not admission_ready:
                        lease.release()
                        continue
                    self._leases[run.run_id] = lease
                    self._completion_events[run.run_id] = Event()
                    self._deferred_recovered_queue_ids.discard(run_id)
                    self._spawn_worker_locked(run.run_id)
                    return
        finally:
            with self._lock:
                self._recovering_queue_ids.discard(run_id)
                self._deferred_recovered_queue_ids.discard(run_id)
                self._workers.discard(current_thread())

    def _cancel_deferred_recovered_queue(
        self,
        run_id: str,
        message: str,
    ) -> None:
        with self._lock:
            run = self._state.runs.get(run_id)
            if run is not None and run.status == "queued":
                self._terminalize_locked(run, "cancelled", message)
            self._deferred_recovered_queue_ids.discard(run_id)

    def _current_provider_account_owner_marker(self) -> str | None:
        if self._provider_account_owner_marker is None:
            return None
        try:
            marker = self._provider_account_owner_marker()
        except Exception:
            return None
        if (
            not isinstance(marker, str)
            or len(marker) != 64
            or any(character not in "0123456789abcdef" for character in marker)
        ):
            return None
        return marker

    def _usage_account_label(self) -> str | None:
        if self._provider_account_label is None:
            return None
        try:
            label = self._provider_account_label()
        except Exception:
            return None
        return label if isinstance(label, str) and 0 < len(label) <= 160 else None

    @property
    def supports_subagents(self) -> bool:
        contract = getattr(self.app_server, "protocol_contract", None)
        return bool(self.child_agents.available and contract is not None
                    and contract == _BUNDLED_PROTOCOL_CONTRACT
                    and all(contract.permits("clientRequests", method)
                            for method in ("thread/read", "turn/interrupt")))

    def _child_owner_locked(self, thread_id: str) -> ChildOwner | None:
        thread = self.storage.load_thread(thread_id)
        if thread.assist_origin or thread.archived_at:
            return None
        runs = [run for run in self._state.runs.values()
                if run.thread_id == thread_id and run.codex_thread_id == thread.codex_thread_id]
        if not runs:
            return None
        run = max(runs, key=lambda r: r.created_at)
        if not run.codex_thread_id or run.generation != self.app_server.generation:
            return None
        lease = self._leases.get(run.run_id)
        return ChildOwner(
            thread_id=thread_id, run_id=run.run_id, native_parent=run.codex_thread_id,
            workspace=str(self.storage.resolve_workspace_path(run.workspace_path)),
            account=self._current_provider_account_owner_marker(), generation=run.generation,
            active=bool(run.status == "running" and lease is not None and lease.state == "active"
                        and self.app_server.ready and self._provider_admission_allowed()
                        and run.account_owner_marker is not None
                        and run.account_owner_marker == self._current_provider_account_owner_marker()),
        )

    def list_child_agents(self, thread_id: str) -> dict[str, Any]:
        with self._lock:
            owner = self._child_owner_locked(thread_id)
            return self.child_agents.list(thread_id, owner)

    def refresh_child_agent(self, thread_id: str, child_id: str) -> dict[str, Any]:
        with self._lock:
            owner = self._child_owner_locked(thread_id)
            if owner is None or not self.supports_subagents:
                raise ChildAgentError("child_stale")
            self.child_agents.refresh(owner, child_id)
            row = self.child_agents._row(owner, child_id)
            return self.child_agents.public(row, self._child_owner_locked(thread_id))

    def stop_child_agent(self, thread_id: str, child_id: str, revision: int,
                         client_request_id: str) -> dict[str, Any]:
        with self._lock:
            owner = self._child_owner_locked(thread_id)
            if owner is None or not self.supports_subagents:
                raise ChildAgentError("child_stale")
            result = self.child_agents.stop(owner, child_id, revision, client_request_id)
            row = self.child_agents._row(owner, child_id)
            result["child"] = self.child_agents.public(row, self._child_owner_locked(thread_id))
            return result

    def _request_child_agents_locked(self, method: str, params: dict[str, Any], *,
                                     owner: ChildOwner, expected_revision: int) -> Any:
        """Release the lifecycle lock during IO, then revalidate the exact owner.

        Publication ownership excludes workspace/delete mutations. The retained
        revision prevents callback or concurrent refresh changes being overwritten.
        No timeout/error path cancels the parent or aborts its runtime generation.
        """
        if method == "turn/interrupt" and not self._child_control_authority_locked(owner):
            raise ChildAgentError("child_stale")
        self._begin_publication_locked(owner.thread_id)
        self._lock.release()
        try:
            result = self.app_server.request(method, params, timeout_seconds=5.0)
        finally:
            self._lock.acquire()
            self._finish_publication_locked(owner.thread_id)
        current = self._child_owner_locked(owner.thread_id)
        row = next((row for row in self.child_agents.state.children
                    if row.thread_id == owner.thread_id
                    and row.native_child == params.get("threadId")), None)
        if (current is None or row is None
                or (method == "thread/read" and row.revision != expected_revision)
                or current.run_id != owner.run_id or current.native_parent != owner.native_parent
                or current.workspace != owner.workspace or current.account != owner.account
                or current.generation != owner.generation):
            raise ChildAgentError("child_stale")
        return result

    def _child_control_authority_locked(self, owner: ChildOwner) -> bool:
        current = self._child_owner_locked(owner.thread_id)
        return bool(current is not None and current.active
                    and current.run_id == owner.run_id and current.native_parent == owner.native_parent
                    and current.workspace == owner.workspace and current.account == owner.account
                    and current.generation == owner.generation)

    @property
    def supports_plan_mode(self) -> bool:
        return (
            getattr(self.app_server, "enable_experimental_api", False) is True
            and getattr(self.app_server, "supports_collaboration_mode", False) is True
        )

    def delete_thread(self, thread_id: str) -> None:
        """Delete an idle chat and its retained private runtime history."""
        with self.storage.admit_thread_deletion(thread_id):
            with self._lock:
                self._require_started_locked()
                self._assert_threads_deletable_locked({thread_id})
                self._purge_threads_locked({thread_id})
                self.storage.delete_thread(thread_id)

    def fork_thread(self, thread_id: str):
        """Fork only a verified, idle native thread in the current account generation."""
        try:
            lease = self.gate.acquire_auth_mutation()
        except Exception as exc:
            raise RuntimeThreadOperationConflictError() from exc
        generation = self.app_server.generation
        forked_id: str | None = None
        try:
            if self._provider_admission_check is None or not self._provider_admission_check():
                raise RuntimeAuthenticationRequiredError()
            source = self.storage.load_thread(thread_id)
            if (
                source.assist_origin
                or not source.codex_thread_id
                or source.status != "idle"
                or source.active_run_id
                or source.active_turn_id
                or source.pending_prompts
                or source.archived_at is not None
            ):
                raise RuntimeThreadOperationConflictError()
            cwd = str(self.storage.resolve_workspace_path(source.workspace_path))
            response = self.app_server.request(
                "thread/fork",
                {"threadId": source.codex_thread_id, "cwd": cwd, "config": {"features.goals": False}},
                timeout_seconds=self.control_request_timeout_seconds,
            )
            if generation != self.app_server.generation:
                raise RuntimeThreadOperationUnknownError()
            if (
                not isinstance(response, dict)
                or not isinstance(response.get("thread"), dict)
                or not isinstance(response.get("cwd"), str)
            ):
                raise RuntimeThreadOperationUnknownError()
            native_thread = response["thread"]
            native_id = native_thread.get("id")
            native_cwd = native_thread.get("cwd")
            if (
                not isinstance(native_id, str)
                or not native_id.strip()
                or len(native_id) > 512
                or native_id == source.codex_thread_id
                or not isinstance(native_cwd, str)
            ):
                raise RuntimeThreadOperationUnknownError()
            canonical_cwd = os.path.normcase(os.path.realpath(cwd))
            if (
                os.path.normcase(os.path.realpath(native_cwd)) != canonical_cwd
                or os.path.normcase(os.path.realpath(response["cwd"])) != canonical_cwd
            ):
                raise RuntimeThreadOperationUnknownError()
            if any(
                thread.codex_thread_id == native_id
                for thread in self.storage.list_threads(include_archived=True)
            ):
                raise RuntimeThreadOperationUnknownError()
            forked_id = native_id
            if generation != self.app_server.generation or not self._provider_admission_check():
                raise RuntimeThreadOperationUnknownError()
            return self.storage.clone_thread_for_fork(thread_id, native_id)
        except Exception as exc:
            if (
                forked_id is not None
                and generation == self.app_server.generation
                and not isinstance(exc, DurableMutationPendingError)
            ):
                try:
                    self.app_server.request(
                        "thread/delete", {"threadId": forked_id},
                        timeout_seconds=self.control_request_timeout_seconds,
                    )
                except Exception:
                    raise RuntimeThreadOperationUnknownError() from None
            raise
        finally:
            lease.release()

    def move_thread_project(
        self,
        thread_id: str,
        project_id: str,
        navigation_revision: int,
        workspace_artifact_ids: tuple[str, ...] = (),
    ):
        """Native-fork to the destination cwd, then atomically rebind the local chat."""
        try:
            lease = self.gate.acquire_auth_mutation()
        except Exception as exc:
            raise RuntimeThreadOperationConflictError() from exc
        generation = self.app_server.generation
        forked_id: str | None = None
        try:
            if self._provider_admission_check is None or not self._provider_admission_check():
                raise RuntimeAuthenticationRequiredError()
            source = self.storage.load_thread(thread_id)
            if (
                source.assist_origin
                or not source.codex_thread_id
                or source.project_id == project_id
                or source.status != "idle"
                or source.active_run_id
                or source.active_turn_id
                or source.pending_prompts
                or source.archived_at is not None
                or source.navigation_revision != navigation_revision
            ):
                raise RuntimeThreadOperationConflictError()
            with self.storage.project_mutation_guard():
                self.storage.validate_workspace_artifact_selection(
                    thread_id, workspace_artifact_ids
                )
                destination = self.storage.load_project(project_id)
                if destination.archived_at is not None or destination.kind is not ProjectKind.PROJECT:
                    raise RuntimeThreadOperationConflictError()
                cwd = str(self.storage.resolve_workspace_path(destination.root_path))
                response = self.app_server.request(
                    "thread/fork",
                    {"threadId": source.codex_thread_id, "cwd": cwd, "config": {"features.goals": False}},
                    timeout_seconds=self.control_request_timeout_seconds,
                )
                if generation != self.app_server.generation:
                    raise RuntimeThreadOperationUnknownError()
                if (
                    not isinstance(response, dict)
                    or not isinstance(response.get("thread"), dict)
                    or not isinstance(response.get("cwd"), str)
                ):
                    raise RuntimeThreadOperationUnknownError()
                native_thread = response["thread"]
                native_id = native_thread.get("id")
                native_cwd = native_thread.get("cwd")
                if (
                    not isinstance(native_id, str)
                    or not native_id.strip()
                    or len(native_id) > 512
                    or native_id == source.codex_thread_id
                    or not isinstance(native_cwd, str)
                ):
                    raise RuntimeThreadOperationUnknownError()
                canonical_cwd = os.path.normcase(os.path.realpath(cwd))
                if (
                    os.path.normcase(os.path.realpath(native_cwd)) != canonical_cwd
                    or os.path.normcase(os.path.realpath(response["cwd"])) != canonical_cwd
                ):
                    raise RuntimeThreadOperationUnknownError()
                if any(
                    thread.codex_thread_id == native_id
                    for thread in self.storage.list_threads(include_archived=True)
                ):
                    raise RuntimeThreadOperationUnknownError()
                forked_id = native_id
                if generation != self.app_server.generation or not self._provider_admission_check():
                    raise RuntimeThreadOperationUnknownError()
                return self.storage.move_thread_to_project(
                    thread_id,
                    project_id,
                    native_id,
                    expected_navigation_revision=navigation_revision,
                    workspace_artifact_ids=workspace_artifact_ids,
                )
        except Exception as exc:
            if (
                forked_id is not None
                and generation == self.app_server.generation
                and not isinstance(exc, DurableMutationPendingError)
            ):
                try:
                    self.app_server.request(
                        "thread/delete", {"threadId": forked_id},
                        timeout_seconds=self.control_request_timeout_seconds,
                    )
                except Exception:
                    raise RuntimeThreadOperationUnknownError() from None
            raise
        finally:
            lease.release()

    def delete_project(self, project_id: str) -> None:
        """Delete a project only when none of its chats has runtime ownership."""
        with self.storage.admit_project_deletion(project_id) as project:
            with self._lock:
                self._require_started_locked()
                if project.kind is not ProjectKind.PROJECT:
                    raise ProjectMutationError("only normal projects can be deleted")
                thread_ids = {
                    thread.thread_id
                    for thread in self.storage.list_threads(include_archived=True)
                    if thread.project_id == project_id
                }
                self._assert_threads_deletable_locked(thread_ids)
                self._purge_threads_locked(thread_ids)
                self.storage.delete_project(project_id)

    @contextmanager
    def admit_prompt(
        self,
        prompt: str,
        *,
        client_request_id: str,
        unattended: bool = False,
        web_search: Literal["live", "disabled"] | None = None,
    ) -> Iterator[PromptAdmission]:
        """Reserve prompt capacity before a caller mutates its target.

        Exact durable replays carry no live lease. Fresh admissions own one
        exact RuntimeGate lease until ``submit_prompt`` atomically transfers
        it into the accepted run, or this context releases it on every failure.
        """

        if type(unattended) is not bool:
            raise ValueError("unattended must be a boolean")
        if web_search is not None and (
            type(web_search) is not str or web_search not in {"live", "disabled"}
        ):
            raise ValueError("web_search must be live or disabled")
        normalized_prompt = _prompt(prompt)
        request_id = _identifier(
            client_request_id, limit=256, label="client request id"
        )
        _require_message_event_capacity(
            prompt=normalized_prompt,
            client_request_id=request_id,
            maximum_bytes=self.limits.max_event_payload_bytes,
        )
        fingerprint = _fingerprint(normalized_prompt)

        with self._lock:
            self._require_started_locked()
            replay = self._prompt_admission_replay_locked(
                request_id,
                fingerprint=fingerprint,
                unattended=unattended,
                web_search=web_search,
            )
            if replay is not None:
                admission = PromptAdmission(
                    self,
                    client_request_id=request_id,
                    fingerprint=fingerprint,
                    unattended=unattended,
                    web_search=web_search,
                    lease=None,
                    replay_run=replay,
                )
            else:
                self._raise_for_pending_prompt_admission_locked(
                    request_id,
                    fingerprint=fingerprint,
                    unattended=unattended,
                    web_search=web_search,
                )
                self._ensure_request_capacity_locked()
                admission = None

        if admission is None:
            # The authoritative account read may bind storage, so it must run
            # without the broker lock and before this caller mutates a target.
            if not self._provider_admission_allowed():
                raise RuntimeAuthenticationRequiredError()
            with self._lock:
                self._require_started_locked()
                replay = self._prompt_admission_replay_locked(
                    request_id,
                    fingerprint=fingerprint,
                    unattended=unattended,
                    web_search=web_search,
                )
                if replay is not None:
                    admission = PromptAdmission(
                        self,
                        client_request_id=request_id,
                        fingerprint=fingerprint,
                        unattended=unattended,
                        web_search=web_search,
                        lease=None,
                        replay_run=replay,
                    )
                else:
                    self._raise_for_pending_prompt_admission_locked(
                        request_id,
                        fingerprint=fingerprint,
                        unattended=unattended,
                        web_search=web_search,
                    )
                    self._ensure_request_capacity_locked()
                    lease = self.gate.reserve_prompt(client_request_id=request_id)
                    try:
                        # Once this lease exists, an account bind cannot race
                        # target preparation or provider-continuity capture.
                        if not self._provider_admission_allowed():
                            raise RuntimeAuthenticationRequiredError()
                        admission = PromptAdmission(
                            self,
                            client_request_id=request_id,
                            fingerprint=fingerprint,
                            unattended=unattended,
                            web_search=web_search,
                            lease=lease,
                        )
                        self._pending_prompt_admissions[request_id] = admission
                    except BaseException:
                        lease.release()
                        raise

        assert admission is not None
        try:
            yield admission
        finally:
            self._release_prompt_admission(admission)

    def submit_prompt(
        self,
        thread_id: str,
        prompt: str,
        *,
        client_request_id: str | None = None,
        unattended: bool = False,
        host_unattended_approved: bool = False,
        web_search: Literal["live", "disabled"] | None = None,
        follow_up_mode: Literal["auto", "queue", "steer"] = "auto",
        collaboration_mode: Literal["default", "plan"] | None = None,
        admission: PromptAdmission | None = None,
        assist: bool = False,
        workspace_context: list[WorkspaceContextReference] | tuple[WorkspaceContextReference, ...] = (),
        chat_context: list[ChatContextReference] | tuple[ChatContextReference, ...] = (),
        max_duration_seconds: int | None = None,
    ) -> RunRecord:
        if max_duration_seconds is not None:
            DurationBudget(max_duration_seconds=max_duration_seconds)
            if max_duration_seconds > min(self.limits.run_total_timeout_seconds, self.turn_timeout_seconds):
                raise ValueError("Elapsed-time limit exceeds the runtime ceiling.")
            if admission is not None:
                raise ValueError("Prepared admissions do not support elapsed-time limits.")
        if type(unattended) is not bool:
            raise ValueError("unattended must be a boolean")
        if type(assist) is not bool:
            raise ValueError("assist must be a boolean")
        if web_search is not None and (
            type(web_search) is not str or web_search not in {"live", "disabled"}
        ):
            raise ValueError("web_search must be live or disabled")
        if follow_up_mode not in {"auto", "queue", "steer"}:
            raise ValueError("follow_up_mode must be auto, queue, or steer")
        request_id = client_request_id or f"req_{uuid4().hex}"
        prompt = _prompt(prompt)
        request_id = _identifier(request_id, limit=256, label="client request id")
        references = tuple(
            WorkspaceContextReference.model_validate(reference)
            for reference in workspace_context
        )
        if len(references) > MAX_WORKSPACE_CONTEXTS:
            raise RuntimeWorkspaceContextLimitError()
        if references and admission is not None:
            raise RuntimeWorkspaceContextLimitError()
        chat_references = tuple(ChatContextReference.model_validate(item) for item in chat_context)
        if chat_references and (admission is not None or unattended or assist):
            raise ChatContextError("destination_unavailable")
        if chat_references and len(chat_references) + len(references) > 8:
            raise ChatContextError("limit_exceeded")
        request_fingerprint = _context_fingerprint(prompt, references, chat_references, max_duration_seconds)
        _require_message_event_capacity(
            prompt=prompt,
            client_request_id=request_id,
            maximum_bytes=self.limits.max_event_payload_bytes,
        )
        thread = self.storage.get_thread(thread_id)
        selected_collaboration_mode = (
            collaboration_mode
            if collaboration_mode is not None
            else (thread.collaboration_mode if not unattended else "default")
        )
        if selected_collaboration_mode not in {"default", "plan"}:
            raise ValueError("collaboration_mode must be default or plan")
        if selected_collaboration_mode == "plan" and not self.supports_plan_mode:
            raise RuntimeCollaborationModeUnavailableError()
        if thread.assist_origin != assist or (assist and (
            thread.mode is not RunMode.OBSERVE or not unattended
            or web_search != "disabled"
        )):
            raise AssistPolicyError()
        self.storage.resolve_workspace_path(thread.workspace_path)
        if thread.mode is RunMode.HAOS_FULL_ACCESS:
            if self._host_access is None:
                raise HostAccessError("Host Access is unavailable on this Bridge.")
            if unattended and host_unattended_approved is not True:
                raise HostAccessError("This scheduled task has no unattended host access acknowledgement.")
            self._host_access.validate_selection(thread.host_access_grant)

        with self._lock:
            self._require_started_locked()
            self._validate_prompt_admission_locked(
                admission,
                request_id=request_id,
                fingerprint=request_fingerprint,
                unattended=unattended,
                web_search=web_search,
            )
            if admission is None:
                self._raise_for_pending_prompt_admission_locked(
                    request_id,
                    fingerprint=request_fingerprint,
                    unattended=unattended,
                    web_search=web_search,
                )
            # Broker-owned deletion holds this same lock. Revalidate here so a
            # submit that resolved metadata before deletion cannot resurrect
            # runtime ownership after the chat has been removed.
            current_thread = self.storage.load_thread(thread_id)
            if current_thread.assist_origin != assist or (assist and (
                current_thread.mode is not RunMode.OBSERVE or not unattended
                or web_search != "disabled"
            )):
                raise AssistPolicyError()
            existing_outcome = self._state.request_idempotency.get(request_id)
            if existing_outcome is not None:
                existing = self._state.runs.get(existing_outcome.run_id)
                if (
                    existing_outcome.thread_id != thread_id
                    or existing_outcome.fingerprint != request_fingerprint
                    or existing_outcome.unattended != unattended
                    or existing_outcome.web_search != web_search
                    or existing_outcome.follow_up_mode != follow_up_mode
                    or existing_outcome.collaboration_mode != selected_collaboration_mode
                ):
                    raise RuntimeRequestConflictError()
                if existing_outcome.status == "uncertain":
                    raise RuntimeSteerOutcomeUnknownError()
                return (
                    _run_record(existing)
                    if existing is not None
                    else _outcome_record(existing_outcome)
                )

        # An accepted idempotent retry returned above without touching files.
        # New submissions capture precisely the previewed bytes before they can
        # reserve queue ownership or publish any user message.
        attachments = self._capture_workspace_context(thread, references)
        chat_attachments = capture_chat_context(self.storage, thread_id, chat_references)
        goals = getattr(self.storage, "goals", None)
        goal_snapshot = (
            goals.capture(thread_id)
            if goals is not None and not unattended and not assist and not thread.assist_origin
            else None
        )
        try:
            visible_user_prompt = _context_prompt(prompt, attachments, chat_attachments)
            if goal_snapshot is not None:
                visible_user_prompt += goal_context_text(goal_snapshot)
        except WorkspaceContextLimitError:
            raise RuntimeWorkspaceContextLimitError() from None
        _require_message_event_capacity(
            prompt=visible_user_prompt,
            client_request_id=request_id,
            maximum_bytes=self.limits.max_event_payload_bytes,
        )

        # Auth reconciliation can bind account ownership through storage locks
        # that broker-owned deletion acquires before ``self._lock``. Never run
        # that potentially mutating reconciliation while holding the broker
        # lock; repeat every admission-sensitive broker check after it returns.
        if admission is None:
            if not self._provider_admission_allowed():
                raise RuntimeAuthenticationRequiredError()
            thread = self.storage.get_thread(thread_id)
            self.storage.resolve_workspace_path(thread.workspace_path)

        with self._lock:
            self._require_started_locked()
            self._validate_prompt_admission_locked(
                admission,
                request_id=request_id,
                fingerprint=request_fingerprint,
                unattended=unattended,
                web_search=web_search,
            )
            if admission is None:
                self._raise_for_pending_prompt_admission_locked(
                    request_id,
                    fingerprint=request_fingerprint,
                    unattended=unattended,
                    web_search=web_search,
                )
            # A delete or concurrent idempotent submission can complete while
            # the authoritative auth read runs without the broker lock.
            current_thread = self.storage.load_thread(thread_id)
            if current_thread.assist_origin != assist or (assist and (
                current_thread.mode is not RunMode.OBSERVE or not unattended
                or web_search != "disabled"
            )):
                raise AssistPolicyError()
            existing_outcome = self._state.request_idempotency.get(request_id)
            if existing_outcome is not None:
                existing = self._state.runs.get(existing_outcome.run_id)
                if (
                    existing_outcome.thread_id != thread_id
                    or existing_outcome.fingerprint != request_fingerprint
                    or existing_outcome.unattended != unattended
                    or existing_outcome.web_search != web_search
                    or existing_outcome.follow_up_mode != follow_up_mode
                    or existing_outcome.collaboration_mode != selected_collaboration_mode
                ):
                    raise RuntimeRequestConflictError()
                if existing_outcome.status == "uncertain":
                    raise RuntimeSteerOutcomeUnknownError()
                return (
                    _run_record(existing)
                    if existing is not None
                    else _outcome_record(existing_outcome)
                )

            # Auth reconciliation ran outside the broker lock. A source can
            # change there; refuse before reserving any new prompt ownership.
            if chat_references and capture_chat_context(self.storage, thread_id, chat_references) != chat_attachments:
                raise ChatContextError("changed")
            self._ensure_request_capacity_locked(
                reserved_request_id=(request_id if admission is not None else None)
            )

            if any(
                run.thread_id == thread_id and run.status == "cancelling"
                for run in self._state.runs.values()
            ):
                raise TurnCancellingError()

            if follow_up_mode != "queue" and any(
                run.thread_id == thread_id and run.status == "queued"
                for run in self._state.runs.values()
            ):
                raise RuntimePromptPendingError()

            active = self._active_run_for_thread_locked(thread_id)
            if active is not None and follow_up_mode != "queue" and max_duration_seconds is not None:
                raise RuntimeRequestConflictError()
            if (
                active is not None
                and follow_up_mode != "queue"
                and active.collaboration_mode != selected_collaboration_mode
            ):
                raise RuntimeCollaborationModeConflictError()
            if (
                active is not None
                and follow_up_mode != "queue"
                and (active.web_search or _MANAGED_WEB_SEARCH_DEFAULT)
                != (web_search or _MANAGED_WEB_SEARCH_DEFAULT)
            ):
                # Native turn/steer accepts input only. Search configuration is
                # applied when starting/resuming a thread for a new turn.
                raise RuntimeWebSearchModeConflictError()
            if active is not None and follow_up_mode != "queue":
                # The authoritative account can fail closed after the
                # pre-lock check. An active run already owns a prompt lease,
                # so this final check cannot reconcile account ownership; it
                # only fences the steer before any local or provider acceptance.
                if not self._provider_admission_allowed():
                    raise RuntimeAuthenticationRequiredError()
                if unattended or active.unattended:
                    raise RuntimePromptPendingError()
                if not active.codex_thread_id or not active.codex_turn_id:
                    raise RuntimePromptPendingError()
                self._state.request_idempotency[request_id] = RuntimeRequestOutcome(
                    run_id=active.run_id,
                    thread_id=thread_id,
                    kind="steer",
                    unattended=False,
                    web_search=web_search,
                    fingerprint=request_fingerprint,
                    follow_up_mode=follow_up_mode,
                    collaboration_mode=selected_collaboration_mode,
                    status="uncertain",
                    run_status=active.status,
                )
                self._persist_locked()
                self._begin_publication_locked(thread_id)
                steer = (
                    active.codex_thread_id,
                    active.codex_turn_id,
                    active.run_id,
                    active.generation,
                )
            else:
                steer = None

            if steer is None:
                # Reserve prompt ownership before the final admission check and
                # provider-continuity read. The prompt lease excludes account
                # binding, so an account update cannot detach the stored Codex
                # thread after it is captured into this run.
                lease = (
                    admission._lease
                    if admission is not None
                    else self.gate.reserve_prompt(client_request_id=request_id)
                )
                if lease is None:
                    raise RuntimeRequestConflictError()
                run: RuntimeRunState | None = None
                try:
                    if admission is None and not self._provider_admission_allowed():
                        raise RuntimeAuthenticationRequiredError()
                    thread = self.storage.get_thread(thread_id)
                    self.storage.resolve_workspace_path(thread.workspace_path)
                    accepted_at = datetime.now(UTC)
                    now = accepted_at.isoformat()
                    # Immediate runs need the same acceptance-time owner proof
                    # as queued runs for later child inspection and control.
                    account_owner_marker = (
                        self._current_provider_account_owner_marker()
                        if self._provider_account_owner_marker is not None
                        else None
                    )
                    if (
                        lease.state == "queued"
                        and self._provider_account_owner_marker is not None
                        and account_owner_marker is None
                    ):
                        raise RuntimeAuthenticationRequiredError()
                    run = RuntimeRunState(
                        run_id=f"run_{uuid4().hex[:16]}",
                        client_request_id=request_id,
                        thread_id=thread_id,
                        unattended=unattended,
                        web_search=web_search,
                        follow_up_mode=follow_up_mode,
                        collaboration_mode=selected_collaboration_mode,
                        prompt=prompt,
                        prompt_fingerprint=request_fingerprint,
                        workspace_context=attachments,
                        chat_context=chat_attachments,
                        goal_context=goal_snapshot,
                        account_owner_marker=account_owner_marker,
                        account_usage_label=self._usage_account_label() if account_owner_marker else None,
                        max_duration_seconds=max_duration_seconds,
                        mode=thread.mode,
                        host_access_grant=thread.host_access_grant,
                        model=thread.effective_model,
                        effort=thread.effective_thinking_level,
                        workspace_path=thread.workspace_path,
                        # Stored uploads are deliberately inert unless a future
                        # explicit, checksum-bound attachment-selection API opts
                        # into them.  A text-only prompt must never leak every
                        # historical upload merely because it belongs to a thread.
                        attachment_ids=[],
                        attachment_manifest_fingerprint=_attachment_manifest([]),
                        codex_thread_id=thread.codex_thread_id,
                        status="starting",
                        created_at=now,
                        total_deadline_at=(
                            accepted_at
                            + timedelta(seconds=self.limits.run_total_timeout_seconds)
                        ).isoformat(),
                        last_activity_at=now,
                    )
                    if lease.state == "queued":
                        run.status = "queued"
                    self._state.runs[run.run_id] = run
                    self._state.request_idempotency[request_id] = RuntimeRequestOutcome(
                        run_id=run.run_id,
                        thread_id=thread_id,
                        kind="prompt",
                        unattended=unattended,
                        web_search=web_search,
                        follow_up_mode=follow_up_mode,
                        collaboration_mode=selected_collaboration_mode,
                        fingerprint=request_fingerprint,
                        status="accepted",
                        run_status=run.status,
                    )
                    self._leases[run.run_id] = lease
                    self._completion_events[run.run_id] = Event()
                    if admission is not None:
                        self._transfer_prompt_admission_locked(admission)
                except BaseException:
                    if run is None:
                        if admission is None:
                            lease.release()
                        else:
                            self._release_prompt_admission_locked(admission)
                    else:
                        self._rollback_submission_locked(run, lease)
                    raise
                try:
                    initial_events = [
                        EventDraft(
                            scope="thread",
                            thread_id=thread_id,
                            event_type="message.created",
                            payload={
                                "run_id": run.run_id,
                                "role": "user",
                                "text": visible_user_prompt,
                                "client_request_id": request_id,
                            },
                        )
                    ]
                    if lease.state == "queued":
                        initial_events.append(
                            EventDraft(
                                scope="thread",
                                thread_id=thread_id,
                                event_type="run.queued",
                                payload={"run_id": run.run_id},
                            )
                        )
                    stored_events = self._persist_locked(
                        events=tuple(initial_events)
                    )
                    run.message_sequence = next(
                        (
                            event.scope_sequence
                            for event in stored_events
                            if event.event_type == "message.created"
                            and event.payload.get("run_id") == run.run_id
                        ),
                        None,
                    )
                    if run.message_sequence is not None:
                        self._persist_locked()
                    if not (
                        lease.state == "queued"
                        and self._active_run_for_thread_locked(thread_id) is not None
                    ):
                        self._set_thread_projection_locked(run)
                    if assist:
                        self._assist_timers[run.run_id] = AssistTimer()
                    self._spawn_worker_locked(run.run_id)
                except RuntimeStateCommitUnknownError:
                    # The outbox may already own the accepted run and events.
                    # Fatal-state handling has released local capacity; a
                    # rollback write here could overwrite recoverable truth.
                    raise
                except BaseException:
                    self._rollback_submission_locked(run, lease)
                    raise
                return _run_record(run)

        codex_thread_id, turn_id, run_id, generation = steer
        assert codex_thread_id is not None
        try:
            steered_thread = self.storage.get_thread(thread_id)
            steered_attachments = self._capture_workspace_context(
                steered_thread, references
            )
            steered_chat_attachments = capture_chat_context(self.storage, thread_id, chat_references)
        except (RuntimeWorkspaceContextStaleError, RuntimeWorkspaceContextLimitError, ChatContextError):
            with self._lock:
                outcome = self._state.request_idempotency.get(request_id)
                if outcome is not None and outcome.run_id == run_id and outcome.status == "uncertain":
                    self._state.request_idempotency.pop(request_id, None)
                    self._persist_locked()
                self._finish_publication_locked(thread_id)
            raise
        steered_prompt = _context_prompt(prompt, steered_attachments, steered_chat_attachments)
        try:
            try:
                result = self.app_server.request(
                    "turn/steer",
                    {
                        "threadId": codex_thread_id,
                        "expectedTurnId": turn_id,
                        "input": self._prompt_input(steered_prompt, web_search),
                        "clientUserMessageId": request_id,
                    },
                    timeout_seconds=self.control_request_timeout_seconds,
                )
                validate_steer_result(result, turn_id)
            except Exception as exc:
                with self._lock:
                    # Serialize the generation abort with terminal persistence.
                    # Otherwise the watchdog can observe the new generation and
                    # publish run.interrupted before this path can pair it with
                    # run.steer_outcome_unknown in the same durable operation.
                    if generation is not None:
                        self.app_server.abort_generation(generation)
                    uncertain_event = EventDraft(
                        scope="thread",
                        thread_id=thread_id,
                        event_type="run.steer_outcome_unknown",
                        payload={
                            "run_id": run_id,
                            "error": "Codex may have received the follow-up.",
                        },
                    )
                    if generation is not None:
                        self._clear_queued_locked(
                            "follow-up outcome was unknown; app-server generation aborted"
                        )
                    current = self._state.runs.get(run_id)
                    if (
                        current is not None
                        and current.status not in _TERMINAL_RUN_STATES
                    ):
                        self._terminalize_locked(
                            current,
                            "interrupted",
                            "The Codex runtime restarted after a follow-up outcome became unknown.",
                            preceding_events=(uncertain_event,),
                        )
                    else:
                        self._persist_locked(events=(uncertain_event,))
                raise RuntimeSteerOutcomeUnknownError() from exc
            with self._lock:
                outcome = self._state.request_idempotency.get(request_id)
                if outcome is None or outcome.run_id != run_id:
                    raise RuntimeSteerOutcomeUnknownError()
                outcome.status = "accepted"
                current = self._state.runs.get(run_id)
                if current is not None:
                    outcome.run_status = current.status
                self._persist_locked(
                    events=(
                        EventDraft(
                            scope="thread",
                            thread_id=thread_id,
                            event_type="message.created",
                            payload={
                                "run_id": run_id,
                                "role": "user",
                                "text": steered_prompt,
                                "client_request_id": request_id,
                                "steered": True,
                            },
                        ),
                    )
                )
                return (
                    _run_record(current)
                    if current is not None
                    else _outcome_record(outcome)
                )
        finally:
            with self._lock:
                self._finish_publication_locked(thread_id)

    def list_queued_prompts(self, thread_id: str) -> list[QueuedPromptRecord]:
        """Return a FIFO snapshot of prompts that have not started."""
        self.storage.load_thread(thread_id)
        with self._lock:
            self._require_started_locked()
            queued = sorted(
                (
                    run
                    for run in self._state.runs.values()
                    if run.thread_id == thread_id
                    and run.status == "queued"
                    and run.prompt is not None
                ),
                key=lambda run: (run.created_at, run.run_id),
            )
            return [
                QueuedPromptRecord(
                    run_id=run.run_id,
                    prompt=run.prompt or "",
                    created_at=run.created_at,
                    revision=run.queue_revision,
                    position=position,
                    collaboration_mode=run.collaboration_mode,
                    workspace_context=list(run.workspace_context),
                    chat_context=list(run.chat_context),
                )
                for position, run in enumerate(queued, start=1)
            ]

    def update_queued_prompt(
        self,
        thread_id: str,
        run_id: str,
        prompt: str,
        *,
        expected_revision: int,
    ) -> QueuedPromptRecord:
        """Edit only a prompt that remains queued at the revision reviewed."""
        normalized = _prompt(prompt)
        if type(expected_revision) is not int or expected_revision < 1:
            raise ValueError("expected_revision must be a positive integer")
        self.storage.load_thread(thread_id)
        with self._lock:
            self._require_started_locked()
            run = self._state.runs.get(run_id)
            if run is None or run.thread_id != thread_id or run.status != "queued":
                raise QueuedPromptNotFoundError()
            if run.queue_revision != expected_revision:
                raise QueuedPromptRevisionConflictError()
            if run.chat_context:
                if capture_chat_context(self.storage, thread_id, tuple(reference_of(item) for item in run.chat_context)) != run.chat_context:
                    raise ChatContextError("changed")
            fingerprint = _context_fingerprint(
                normalized,
                tuple(
                    WorkspaceContextReference(
                        path=item.path,
                        start_line=item.start_line,
                        end_line=item.end_line,
                        content_revision=item.content_revision,
                    )
                    for item in run.workspace_context
                ),
                tuple(reference_of(item) for item in run.chat_context),
                run.max_duration_seconds,
            )
            try:
                visible_user_prompt = _context_prompt(normalized, run.workspace_context, run.chat_context)
                if run.goal_context is not None:
                    visible_user_prompt += goal_context_text(run.goal_context)
            except WorkspaceContextLimitError:
                raise RuntimeWorkspaceContextLimitError() from None
            _require_message_event_capacity(
                prompt=visible_user_prompt,
                client_request_id=run.client_request_id,
                maximum_bytes=self.limits.max_event_payload_bytes,
            )
            outcome = self._state.request_idempotency.get(run.client_request_id)
            if outcome is None or outcome.run_id != run_id:
                raise RuntimeUnavailableError()
            previous_prompt = run.prompt
            previous_fingerprint = run.prompt_fingerprint
            previous_revision = run.queue_revision
            previous_outcome_fingerprint = outcome.fingerprint
            run.prompt = normalized
            run.prompt_fingerprint = fingerprint
            run.queue_revision += 1
            outcome.fingerprint = fingerprint
            message_sequence = run.message_sequence
            if message_sequence is None:
                try:
                    message_sequence = next(
                        (
                            event.sequence
                            for event in self.storage.list_thread_events(thread_id)
                            if event.event_type == "message.created"
                            and event.payload.get("run_id") == run_id
                        ),
                        None,
                    )
                except ThreadEventSequenceExpiredError:
                    message_sequence = None
            queue_events = [
                EventDraft(
                    scope="thread",
                    thread_id=thread_id,
                    event_type="run.queue_item_updated",
                    payload={
                        "run_id": run_id,
                        "prompt": normalized,
                        "revision": run.queue_revision,
                    },
                )
            ]
            if message_sequence is not None:
                queue_events.append(
                    EventDraft(
                        scope="thread",
                        thread_id=thread_id,
                        event_type="message.updated",
                        payload={
                            "run_id": run_id,
                            "message_sequence": message_sequence,
                            "role": "user",
                            "text": visible_user_prompt,
                        },
                    )
                )
            try:
                self._persist_locked(events=tuple(queue_events))
            except (DurableOperationTooLargeError, EventPayloadTooLargeError, EventStoreAdmissionError):
                run.prompt = previous_prompt
                run.prompt_fingerprint = previous_fingerprint
                run.queue_revision = previous_revision
                outcome.fingerprint = previous_outcome_fingerprint
                raise
            queued = sorted(
                (
                    item
                    for item in self._state.runs.values()
                    if item.thread_id == thread_id
                    and item.status == "queued"
                    and item.prompt is not None
                ),
                key=lambda item: (item.created_at, item.run_id),
            )
            position = next(
                index
                for index, item in enumerate(queued, start=1)
                if item.run_id == run_id
            )
            return QueuedPromptRecord(
                run_id=run_id,
                prompt=normalized,
                created_at=run.created_at,
                revision=run.queue_revision,
                position=position,
                collaboration_mode=run.collaboration_mode,
                workspace_context=list(run.workspace_context),
                chat_context=list(run.chat_context),
            )

    def cancel_queued_prompt(self, thread_id: str, run_id: str) -> RunRecord:
        """Remove one queued item atomically before its worker claims it."""
        self.storage.load_thread(thread_id)
        with self._lock:
            self._require_started_locked()
            run = self._state.runs.get(run_id)
            if run is None or run.thread_id != thread_id or run.status != "queued":
                raise QueuedPromptNotFoundError()
            message_sequence = run.message_sequence
            if message_sequence is None:
                try:
                    message_sequence = next(
                        (
                            event.sequence
                            for event in self.storage.list_thread_events(thread_id)
                            if event.event_type == "message.created"
                            and event.payload.get("run_id") == run_id
                        ),
                        None,
                    )
                except ThreadEventSequenceExpiredError:
                    message_sequence = None
            preceding_events = (
                (
                    EventDraft(
                        scope="thread",
                        thread_id=thread_id,
                        event_type="message.removed",
                        payload={
                            "run_id": run_id,
                            "message_sequence": message_sequence,
                        },
                    ),
                )
                if message_sequence is not None
                else ()
            )
            self._terminalize_locked(
                run,
                "cancelled",
                "The queued prompt was cancelled.",
                preceding_events=preceding_events,
            )
            return _run_record(run)

    def cancel_run(
        self,
        thread_id: str,
        *,
        run_id: str | None = None,
        budget_stop: bool = False,
    ) -> RunRecord:
        if budget_stop and run_id is None:
            raise ValueError("An elapsed-time stop requires the exact run.")
        self.storage.load_thread(thread_id)
        abort_without_turn = False
        with self._lock:
            run = self._find_cancellable_run_locked(thread_id, run_id)
            if run is None:
                stopped = self._state.runs.get(run_id) if budget_stop and run_id else None
                if stopped is not None and stopped.thread_id == thread_id and stopped.stop_reason == "elapsed_time_limit" and stopped.status in _TERMINAL_RUN_STATES:
                    return _run_record(stopped)
                raise TurnChangedError()
            if budget_stop and run.stop_reason == "elapsed_time_limit":
                return _run_record(run)
            if budget_stop and (not run.codex_thread_id or not run.codex_turn_id):
                raise TurnChangedError()
            if run.status == "queued":
                lease = self._leases.get(run.run_id)
                if lease is not None:
                    lease.cancel()
                self._terminalize_locked(
                    run, "cancelled", "The queued prompt was cancelled."
                )
                return _run_record(run)
            if not budget_stop:
                self._cancel_queued_for_thread_locked(thread_id, except_run_id=run.run_id)
            else:
                run.stop_reason = "elapsed_time_limit"
                try:
                    if self._usage_unavailable or self.usage_history is None:
                        raise UsageHistoryError("Usage history is unavailable.")
                    self.usage_history.request_budget_stop(
                        run.run_id, elapsed_seconds=run.max_duration_seconds or 0,
                        requested_at=_now(),
                    )
                except (UsageHistoryError, WorkspaceBoundaryError, OSError):
                    self._usage_unavailable = True
            run.status = "cancelling"
            self._revoke_browser_turn_locked(run.run_id)
            run.cancellation_requested_at = _now()
            interaction_events = self._expire_run_interactions_locked(run)
            if not run.codex_thread_id or not run.codex_turn_id:
                generation = run.generation
                self._persist_locked(events=interaction_events)
                if generation is None:
                    return _run_record(run)
                abort_without_turn = True
                codex_thread_id = None
                turn_id = None
            else:
                generation = run.generation
                codex_thread_id = run.codex_thread_id
                turn_id = run.codex_turn_id
                self._persist_locked(events=interaction_events)
            self._begin_publication_locked(thread_id)
        try:
            if abort_without_turn:
                assert generation is not None
                self.app_server.abort_generation(generation)
                with self._lock:
                    self._clear_queued_locked("cancelled start aborted the app-server")
                    current = self._state.runs.get(run.run_id)
                    if (
                        current is not None
                        and current.status not in _TERMINAL_RUN_STATES
                    ):
                        self._terminalize_locked(
                            current,
                            "cancelled",
                            "The Codex turn was cancelled before it started.",
                        )
                    return _run_record(current or run)
            assert codex_thread_id is not None
            assert turn_id is not None
            try:
                self.app_server.request(
                    "turn/interrupt",
                    {"threadId": codex_thread_id, "turnId": turn_id},
                )
            except Exception:
                if generation is not None and not budget_stop:
                    self.app_server.abort_generation(generation)
                    with self._lock:
                        self._clear_queued_locked("app-server generation aborted")
            with self._lock:
                return _run_record(self._state.runs.get(run.run_id) or run)
        finally:
            with self._lock:
                self._finish_publication_locked(thread_id)

    def get_usage_history(self, *, thread_id: str | None = None,
                          project_id: str | None = None) -> dict[str, object]:
        with self._lock:
            if self._usage_unavailable or self.usage_history is None:
                raise UsageHistoryError("Usage history is unavailable.")
            view = self.usage_history.view(thread_id=thread_id, project_id=project_id)
            for item in view["items"]:
                run = self._state.runs.get(item["run_id"])
                item["budget_stop_state"] = (
                    "unconfirmed" if run and run.budget_stop_unconfirmed
                    else "requested" if run and run.stop_reason and run.status not in _TERMINAL_RUN_STATES
                    else "finished" if item["budget_stop_requested_at"] else None
                )
            view["max_duration_seconds"] = min(86_400, int(self.limits.run_total_timeout_seconds), int(self.turn_timeout_seconds))
            return view

    def get_task_action_run(self, action_id: str) -> RunRecord | None:
        """Read the durable run admitted with a Home Assistant action key."""

        if len(action_id) != 32 or any(char not in "0123456789abcdef" for char in action_id):
            raise ValueError("task action id is invalid")
        with self._lock:
            outcome = self._state.request_idempotency.get(f"ha-action:{action_id}")
            if outcome is None:
                return None
            run = self._state.runs.get(outcome.run_id)
            return _run_record(run) if run is not None else _outcome_record(outcome)

    def list_pending_interactions(
        self,
        *,
        thread_id: str | None = None,
    ) -> tuple[PendingInteractionRecord, ...]:
        if not self._provider_admission_allowed():
            self.cancel_mcp_interactions()
        with self._lock:
            self._expire_due_interactions_locked()
            values = [
                _public_interaction(
                    item,
                    authorization_url=(
                        self._server_requests[item.interaction_id].params.get("url")
                        if thread_id is not None and item.kind == "mcp_url"
                        and item.interaction_id in self._server_requests
                        and isinstance(self._server_requests[item.interaction_id].params, dict)
                        else None
                    ),
                )
                for item in self._state.interactions.values()
                if item.status == "pending"
                and (thread_id is None or item.thread_id == thread_id)
            ]
        return tuple(
            sorted(values, key=lambda item: (item.event_id, item.interaction_id))
        )

    def pending_interactions(
        self,
        thread_id: str,
    ) -> tuple[PendingInteractionRecord, ...]:
        return self.list_pending_interactions(thread_id=thread_id)

    def decide_approval(
        self,
        interaction_id: str,
        *,
        thread_id: str,
        decision: str,
        client_request_id: str,
    ) -> InteractionResultRecord:
        if decision not in {"accept", "decline", "cancel"}:
            raise ValueError("approval decision is invalid")
        with self._lock:
            candidate = self._state.interactions.get(interaction_id)
            is_mcp = candidate is not None and candidate.kind in {"mcp_form", "mcp_url"}
            if is_mcp and decision not in candidate.allowed_actions:
                raise ValueError("MCP decision is invalid")
        if is_mcp:
            return self.respond_mcp(
                interaction_id, thread_id=thread_id, action=decision,
                content=None, client_request_id=client_request_id,
            )
        request_id = _identifier(
            client_request_id, limit=256, label="client request id"
        )
        response_fingerprint = _fingerprint(["decision", decision])
        with self._lock:
            interaction, request = self._claim_interaction_locked(
                interaction_id,
                thread_id=thread_id,
                client_request_id=request_id,
                response_fingerprint=response_fingerprint,
                expected_kinds={"command_approval", "file_change_approval"},
            )
            if interaction.status != "responding":
                return _interaction_result(interaction, request_id)
            self._begin_publication_locked(thread_id)
        try:
            try:
                self.app_server.respond(request, result={"decision": decision})
            except Exception as exc:
                with self._lock:
                    try:
                        self._mark_interaction_outcome_unknown_locked(
                            interaction_id,
                            client_request_id=request_id,
                            response_fingerprint=response_fingerprint,
                        )
                        if decision == "cancel":
                            current = self._state.interactions.get(interaction_id)
                            if current is not None:
                                self._mark_run_cancelling_for_interaction_locked(
                                    current
                                )
                    except RuntimeStateError:
                        pass
                raise InteractionOutcomeUnknownError() from exc
            with self._lock:
                interaction = self._state.interactions.get(interaction_id)
                if interaction is None:
                    raise InteractionOutcomeUnknownError()
                if interaction.status != "responding":
                    self._mark_interaction_outcome_unknown_locked(
                        interaction_id,
                        client_request_id=request_id,
                        response_fingerprint=response_fingerprint,
                    )
                    if decision == "cancel":
                        self._mark_run_cancelling_for_interaction_locked(interaction)
                    raise InteractionOutcomeUnknownError()
                terminal = {
                    "accept": "accepted",
                    "decline": "declined",
                    "cancel": "cancelled",
                }[decision]
                interaction.status = terminal  # type: ignore[assignment]
                interaction.display = None
                self._server_requests.pop(interaction_id, None)
                if decision == "cancel":
                    self._mark_run_cancelling_for_interaction_locked(interaction)
                self._compact_terminal_state_locked()
                try:
                    self._emit_interaction_resolved_locked(interaction)
                except RuntimeStateError as exc:
                    raise InteractionOutcomeUnknownError() from exc
                return _interaction_result(interaction, request_id)
        finally:
            with self._lock:
                self._finish_publication_locked(thread_id)

    def answer_user_input(
        self,
        interaction_id: str,
        *,
        thread_id: str,
        answers: list[dict[str, object]] | dict[str, list[str]],
        client_request_id: str,
    ) -> InteractionResultRecord:
        request_id = _identifier(
            client_request_id, limit=256, label="client request id"
        )
        response_fingerprint: str
        with self._lock:
            candidate = self._state.interactions.get(interaction_id)
            if candidate is None:
                raise InteractionNotFoundError()
            normalized = _normalize_answers(answers, candidate)
            response_fingerprint = _fingerprint(["answer", normalized])
            interaction, request = self._claim_interaction_locked(
                interaction_id,
                thread_id=thread_id,
                client_request_id=request_id,
                response_fingerprint=response_fingerprint,
                expected_kinds={"user_input"},
            )
            if interaction.status != "responding":
                return _interaction_result(interaction, request_id)
            result = {
                "answers": {
                    question_id: {"answers": values}
                    for question_id, values in normalized.items()
                }
            }
            self._begin_publication_locked(thread_id)
        try:
            try:
                self.app_server.respond(request, result=result)
            except Exception as exc:
                with self._lock:
                    try:
                        self._mark_interaction_outcome_unknown_locked(
                            interaction_id,
                            client_request_id=request_id,
                            response_fingerprint=response_fingerprint,
                        )
                    except RuntimeStateError:
                        pass
                raise InteractionOutcomeUnknownError() from exc
            with self._lock:
                interaction = self._state.interactions.get(interaction_id)
                if interaction is None:
                    raise InteractionOutcomeUnknownError()
                if interaction.status != "responding":
                    self._mark_interaction_outcome_unknown_locked(
                        interaction_id,
                        client_request_id=request_id,
                        response_fingerprint=response_fingerprint,
                    )
                    raise InteractionOutcomeUnknownError()
                interaction.status = "answered"
                interaction.display = None
                self._server_requests.pop(interaction_id, None)
                self._compact_terminal_state_locked()
                try:
                    self._emit_interaction_resolved_locked(interaction)
                except RuntimeStateError as exc:
                    raise InteractionOutcomeUnknownError() from exc
                return _interaction_result(interaction, request_id)
        finally:
            with self._lock:
                self._finish_publication_locked(thread_id)

    def respond_mcp(
        self,
        interaction_id: str,
        *,
        thread_id: str,
        action: str,
        content: dict[str, object] | None,
        client_request_id: str,
    ) -> InteractionResultRecord:
        if action not in {"accept", "decline", "cancel"}:
            raise ValueError("MCP action is invalid")
        # Auth can become temporarily unverifiable while an account-change
        # notification waits for the active turn to release its runtime lease.
        # Never send an answer to that turn while its account is in doubt.
        if not self._provider_admission_allowed():
            self.cancel_mcp_interactions()
            raise InteractionStaleError()
        request_id = _identifier(client_request_id, limit=256, label="client request id")
        with self._lock:
            candidate = self._state.interactions.get(interaction_id)
            if candidate is None:
                raise InteractionNotFoundError()
            if candidate.kind not in {"mcp_form", "mcp_url"}:
                raise TurnChangedError()
            if action == "accept" and candidate.kind == "mcp_form":
                if candidate.display is not None:
                    content = validate_form_content(content, candidate.display.mcp_fields)
            elif content is not None or action not in candidate.allowed_actions:
                raise ValueError("MCP response is invalid")
            if candidate.status == "pending" and (
                self._mcp_manager is None
                or candidate.mcp_server_name is None
                or not self._mcp_manager.is_active_server(candidate.mcp_server_name)
            ):
                raise InteractionStaleError()
            original = self._server_requests.get(interaction_id)
            if original is not None and (
                not isinstance(original.params, dict)
                or original.params.get("serverName") != candidate.mcp_server_name
                or original.params.get("threadId") != candidate.codex_thread_id
                or original.params.get("turnId") != candidate.turn_id
            ):
                raise InteractionStaleError()
            fingerprint = _fingerprint(["mcp", action, content])
            interaction, request = self._claim_interaction_locked(
                interaction_id, thread_id=thread_id,
                client_request_id=request_id, response_fingerprint=fingerprint,
                expected_kinds={"mcp_form", "mcp_url"},
            )
            if interaction.status != "responding":
                return _interaction_result(interaction, request_id)
            result: dict[str, object] = {"action": action}
            if action == "accept" and content is not None:
                result["content"] = content
            self._begin_publication_locked(thread_id)
        try:
            try:
                self.app_server.respond(request, result=result)
            except Exception as exc:
                with self._lock:
                    self._mark_interaction_outcome_unknown_locked(
                        interaction_id, client_request_id=request_id,
                        response_fingerprint=fingerprint,
                    )
                raise InteractionOutcomeUnknownError() from exc
            with self._lock:
                interaction = self._state.interactions.get(interaction_id)
                if interaction is None or interaction.status != "responding":
                    self._mark_interaction_outcome_unknown_locked(
                        interaction_id, client_request_id=request_id,
                        response_fingerprint=fingerprint,
                    )
                    raise InteractionOutcomeUnknownError()
                interaction.status = {
                    "accept": "accepted", "decline": "declined", "cancel": "cancelled",
                }[action]
                interaction.display = None
                self._server_requests.pop(interaction_id, None)
                self._compact_terminal_state_locked()
                try:
                    self._emit_interaction_resolved_locked(interaction)
                except RuntimeStateError as exc:
                    raise InteractionOutcomeUnknownError() from exc
                return _interaction_result(interaction, request_id)
        finally:
            with self._lock:
                self._finish_publication_locked(thread_id)

    def close(self) -> None:
        browser_broker = self._browser_broker
        with self._lock:
            if self._closed:
                return
            self._closed = True
            for admission in tuple(self._pending_prompt_admissions.values()):
                self._release_prompt_admission_locked(admission)
            generations: set[int] = set()
            for run in self._state.runs.values():
                if run.status in _TERMINAL_RUN_STATES:
                    continue
                if run.status == "queued" and run.follow_up_mode == "queue":
                    # A queued prompt has not been dispatched to Codex. Keep
                    # its durable identity and text so a new broker can safely
                    # re-admit it after process restart.
                    lease = self._leases.pop(run.run_id, None)
                    if lease is not None:
                        if run.turn_start_dispatched:
                            lease.cancel()
                        else:
                            # cancel() intentionally retains active ownership;
                            # an undispatched queued run has no provider turn
                            # to protect, so release its slot during shutdown.
                            lease.release()
                    # The old broker must stop owning its in-memory worker
                    # even though this queued run remains durable. A worker
                    # may already have passed lease admission and be about to
                    # observe that the broker is closed in _start_turn().
                    event = self._completion_events.pop(run.run_id, None)
                    if event is not None:
                        event.set()
                    continue
                if run.generation is not None:
                    generations.add(run.generation)
                try:
                    self._terminalize_locked(
                        run,
                        "interrupted",
                        "The Codex runtime stopped before the turn completed.",
                    )
                except RuntimeUnavailableError:
                    continue
            self._expire_all_interactions_locked()
            workers = tuple(self._workers)
        for generation in generations:
            self.app_server.abort_generation(generation)
        owner = current_thread()
        for worker in workers:
            if worker is not owner:
                worker.join(timeout=min(0.25, self.watchdog_interval_seconds * 2))
        if browser_broker is not None:
            try:
                browser_broker.close()
            except BaseException:
                pass
        if self.usage_history is not None:
            self.usage_history.close()

    def _run_worker(self, run_id: str) -> None:
        try:
            with self._lock:
                lease = self._leases.get(run_id)
                run = self._state.runs.get(run_id)
                if run is None:
                    return
                queue_wait_timeout = min(
                    self.queue_wait_timeout_seconds,
                    self._remaining_total_budget_locked(run),
                )
            if lease is None:
                return
            lease.wait_until_active(timeout_seconds=queue_wait_timeout)
            self._mark_assist(run_id, "worker")
            with self._lock:
                if any(row.budget_stop_unconfirmed for row in self._state.runs.values()
                       if row.status not in _TERMINAL_RUN_STATES):
                    # Retain explicit queued input and its original authority.
                    # A fresh broker must revalidate it before provider dispatch.
                    run = self._state.runs.get(run_id)
                    if run is not None:
                        run.status = "queued"
                        self._deferred_recovered_queue_ids.add(run_id)
                        self._leases.pop(run_id, None)
                        lease.release()
                        self._persist_locked()
                    return
            if not self._provider_admission_allowed():
                with self._lock:
                    run = self._state.runs.get(run_id)
                    if self._preserve_queued_prompt_during_shutdown_locked(run):
                        return
                    if run is not None and run.status not in _TERMINAL_RUN_STATES:
                        self._terminalize_locked(
                            run,
                            "cancelled",
                            "The prompt was stopped while the ChatGPT account was changing.",
                        )
                return
            self._start_turn(run_id)
            with self._lock:
                if self._state.runs.get(run_id) and self._state.runs[run_id].status == "queued":
                    return
            self._watch_turn(run_id)
        except (RuntimeLeaseCancelledError, RuntimeLeaseTimeoutError):
            with self._lock:
                run = self._state.runs.get(run_id)
                if run is not None and run.status == "queued" and self._budget_admission_blocked_locked():
                    self._deferred_recovered_queue_ids.add(run_id)
                    self._leases.pop(run_id, None)
                    self._persist_locked()
                    return
                if self._preserve_queued_prompt_during_shutdown_locked(run):
                    return
                if run is not None and run.status not in _TERMINAL_RUN_STATES:
                    self._terminalize_locked(
                        run, "cancelled", "The queued prompt expired."
                    )
        except _RuntimeTotalDeadlineExceeded:
            generation_to_abort: int | None = None
            with self._lock:
                expired = self._state.runs.get(run_id)
                if self._preserve_queued_prompt_during_shutdown_locked(expired):
                    return
                if (
                    expired is not None
                    and expired.status not in _TERMINAL_RUN_STATES
                    and expired.turn_start_dispatched
                ):
                    generation_to_abort = expired.generation
            if generation_to_abort is not None:
                self.app_server.abort_generation(generation_to_abort)
            with self._lock:
                if generation_to_abort is not None:
                    self._clear_queued_locked("app-server generation aborted")
                run = self._state.runs.get(run_id)
                if self._preserve_queued_prompt_during_shutdown_locked(run):
                    return
                if run is not None and run.status not in _TERMINAL_RUN_STATES:
                    queued = run.status == "queued"
                    cancelling = run.status == "cancelling"
                    if queued or cancelling:
                        self._terminalize_locked(
                            run,
                            "cancelled",
                            (
                                "The queued prompt expired."
                                if queued
                                else "The Codex turn was cancelled."
                            ),
                        )
                    else:
                        self._fail_run_locked(run, _BRIDGE_FAILURES["timed_out"])
        except ChatContextError as context_error:
            with self._lock:
                run = self._state.runs.get(run_id)
                if self._preserve_queued_prompt_during_shutdown_locked(run):
                    return
                if run is not None and run.status not in _TERMINAL_RUN_STATES:
                    explanation = "Previous chat context is no longer valid (" + context_error.state.replace("_", " ") + "). Review or remove it and send again."
                    self._fail_run_locked(run, _SafeFailure(explanation, "chat_context_" + context_error.state))
        except GoalSnapshotStale:
            with self._lock:
                run = self._state.runs.get(run_id)
                if self._preserve_queued_prompt_during_shutdown_locked(run):
                    return
                if run is not None and run.status not in _TERMINAL_RUN_STATES:
                    message = "The accepted goal changed or was paused/cancelled before this turn started. Review the goal and send the retained prompt again."
                    self._fail_run_locked(run, _SafeFailure(message, "stale_goal"))
        except RuntimeWorkspaceContextStaleError:
            with self._lock:
                run = self._state.runs.get(run_id)
                if self._preserve_queued_prompt_during_shutdown_locked(run):
                    return
                if run is not None and run.status not in _TERMINAL_RUN_STATES:
                    self._fail_run_locked(
                        run,
                        _SafeFailure(
                            "A selected workspace file changed or moved before dispatch. Refresh the excerpt and send again.",
                            "stale_context",
                        ),
                    )
        except Exception as start_error:
            with self._lock:
                expired = self._state.runs.get(run_id)
                elapsed_expired = (
                    expired is not None
                    and expired.status not in _TERMINAL_RUN_STATES
                    and self._elapsed_budget_remaining_locked(expired) <= 0
                    and (expired.turn_start_dispatched or expired.run_id not in self._assist_loading_runs)
                )
            if elapsed_expired:
                self._stop_expired_start(run_id)
                self._watch_turn(run_id)
                return
            generation_to_abort: int | None = None
            with self._lock:
                failed = self._state.runs.get(run_id)
                if self._preserve_queued_prompt_during_shutdown_locked(failed):
                    return
                if (
                    failed is not None
                    and failed.status not in _TERMINAL_RUN_STATES
                    and failed.turn_start_dispatched
                ):
                    generation_to_abort = failed.generation
            if generation_to_abort is not None:
                self.app_server.abort_generation(generation_to_abort)
            with self._lock:
                if generation_to_abort is not None:
                    self._clear_queued_locked(
                        "turn start outcome was unknown; app-server generation aborted"
                    )
                run = self._state.runs.get(run_id)
                if self._preserve_queued_prompt_during_shutdown_locked(run):
                    return
                if run is not None and run.status not in _TERMINAL_RUN_STATES:
                    # Aborting a start/resume request can wake this worker
                    # before cancel_run reacquires the lock. Preserve the
                    # cancellation already recorded by the broker.
                    if run.status == "cancelling":
                        self._terminalize_locked(
                            run,
                            "cancelled",
                            "The Codex turn was cancelled before it started.",
                        )
                    else:
                        self._fail_run_locked(
                            run,
                            _start_failure(start_error),
                            detail=start_error_detail(start_error),
                        )
        finally:
            with self._lock:
                self._workers.discard(current_thread())

    def _preserve_queued_prompt_during_shutdown_locked(
        self,
        run: RuntimeRunState | None,
    ) -> bool:
        return (
            self._closed
            and run is not None
            and run.status == "queued"
            and run.follow_up_mode == "queue"
            and not run.turn_start_dispatched
        )

    def _provider_admission_allowed(self) -> bool:
        if self._provider_admission_check is None:
            return True
        try:
            return self._provider_admission_check() is True
        except Exception:
            return False

    def _prompt_admission_replay_locked(
        self,
        request_id: str,
        *,
        fingerprint: str,
        unattended: bool,
        web_search: Literal["live", "disabled"] | None,
    ) -> RunRecord | None:
        outcome = self._state.request_idempotency.get(request_id)
        if outcome is None:
            return None
        if (
            outcome.fingerprint != fingerprint
            or outcome.unattended != unattended
            or outcome.web_search != web_search
        ):
            raise RuntimeRequestConflictError()
        if outcome.status == "uncertain":
            raise RuntimeSteerOutcomeUnknownError()
        run = self._state.runs.get(outcome.run_id)
        return _run_record(run) if run is not None else _outcome_record(outcome)

    def _raise_for_pending_prompt_admission_locked(
        self,
        request_id: str,
        *,
        fingerprint: str,
        unattended: bool,
        web_search: Literal["live", "disabled"] | None,
    ) -> None:
        pending = self._pending_prompt_admissions.get(request_id)
        if pending is None:
            return
        if (
            pending._fingerprint != fingerprint
            or pending._unattended != unattended
            or pending._web_search != web_search
        ):
            raise RuntimeRequestConflictError()
        raise RuntimePromptPendingError()

    def _validate_prompt_admission_locked(
        self,
        admission: PromptAdmission | None,
        *,
        request_id: str,
        fingerprint: str,
        unattended: bool,
        web_search: Literal["live", "disabled"] | None,
    ) -> None:
        if admission is None:
            return
        if (
            admission._broker is not self
            or admission._state != "reserved"
            or self._pending_prompt_admissions.get(request_id) is not admission
            or admission._client_request_id != request_id
            or admission._fingerprint != fingerprint
            or admission._unattended != unattended
            or admission._web_search != web_search
            or admission._lease is None
            or admission._lease.state not in {"active", "queued"}
        ):
            raise RuntimeRequestConflictError()

    def _transfer_prompt_admission_locked(
        self,
        admission: PromptAdmission,
    ) -> None:
        if (
            admission._state != "reserved"
            or self._pending_prompt_admissions.get(admission._client_request_id)
            is not admission
        ):
            raise RuntimeRequestConflictError()
        self._pending_prompt_admissions.pop(admission._client_request_id, None)
        admission._state = "transferred"

    def _release_prompt_admission(self, admission: PromptAdmission) -> None:
        with self._lock:
            self._release_prompt_admission_locked(admission)

    def _release_prompt_admission_locked(
        self,
        admission: PromptAdmission,
    ) -> None:
        if admission._state != "reserved":
            return
        if (
            self._pending_prompt_admissions.get(admission._client_request_id)
            is admission
        ):
            self._pending_prompt_admissions.pop(admission._client_request_id, None)
        admission._state = "released"
        lease = admission._lease
        if lease is not None:
            # ``release`` is atomic for active and queued RuntimeGate leases;
            # unlike cancel it also closes an active owner that promoted while
            # cleanup raced the queue.
            lease.release()

    def _start_turn(self, run_id: str) -> None:
        with self._lock:
            run = self._state.runs[run_id]
            if run.status in _TERMINAL_RUN_STATES or self._closed:
                return
            if self._budget_admission_blocked_locked():
                run.status = "queued"
                self._deferred_recovered_queue_ids.add(run_id)
                held_lease = self._leases.pop(run_id, None)
                if held_lease is not None:
                    held_lease.release()
                self._persist_locked()
                return
            if run.status == "cancelling":
                self._terminalize_locked(
                    run,
                    "cancelled",
                    "The queued turn was cancelled before it started.",
                )
                return
            run.status = "starting"
            run.started_at = _now()
            if run.max_duration_seconds is not None:
                run.budget_deadline_at = DurationBudget(
                    max_duration_seconds=run.max_duration_seconds,
                ).deadline(run.started_at)
            run.last_activity_at = run.started_at
            run.generation = self.app_server.generation
            generation = run.generation
            thread_request_timeout = self._start_request_timeout_locked(run)
            self._activity[run_id] = monotonic()
            self._persist_locked()
            thread = self.storage.get_thread(run.thread_id)
            workspace = self.storage.resolve_workspace_path(run.workspace_path)
            policy = mode_policy(
                RunMode.OBSERVE if run.collaboration_mode == "plan" else run.mode,
                workspace,
            )
            attachments_by_id = {
                attachment.attachment_id: attachment
                for attachment in thread.attachments
            }
            selected_attachments = [
                attachments_by_id[attachment_id]
                for attachment_id in run.attachment_ids
                if attachment_id in attachments_by_id
            ]
            if (
                len(selected_attachments) != len(run.attachment_ids)
                or _attachment_manifest(selected_attachments)
                != run.attachment_manifest_fingerprint
            ):
                raise WorkspaceBoundaryError()
            if selected_attachments:
                raise RuntimeAttachmentsUnavailableError()
            self._turn_input(run)

        image_generation_authority_revision: int | None = None
        authority = self._image_generation_authority
        if authority is not None and not thread.assist_origin:
            try:
                candidate_revision = authority.authorize_image_generation(
                    generation
                )
                if type(candidate_revision) is int and candidate_revision > 0:
                    image_generation_authority_revision = candidate_revision
            except (RuntimeError, OSError, ValueError, TypeError, AttributeError):
                image_generation_authority_revision = None
        with self._lock:
            run = self._state.runs[run_id]
            if generation != self.app_server.generation:
                raise RuntimeUnavailableError()
            if run.status in _TERMINAL_RUN_STATES:
                return
            run.image_generation_authority_generation = (
                generation
                if image_generation_authority_revision is not None
                else None
            )
            run.image_generation_authority_revision = (
                image_generation_authority_revision
            )
            self._persist_locked()

        thread_config: dict[str, object] = {
            # Stable native goals default on and can launch idle turns outside
            # Bridge admission. Bridge goals guide deliberate bounded turns only.
            "features.goals": False,
            "features.default_mode_request_user_input": not (
                run.unattended or thread.assist_origin
            ),
            "default_permissions": policy.permission_profile,
            # Codex keeps thread configuration when resuming. Always send the
            # managed default so a prior live/disabled override cannot leak
            # into a request whose web_search is None.
            "web_search": run.web_search or _MANAGED_WEB_SEARCH_DEFAULT,
        }
        thread_params: dict[str, object] = {
            "cwd": str(workspace),
            "model": run.model,
            "approvalPolicy": policy.approval_policy,
            "approvalsReviewer": "user",
            "config": thread_config,
        }
        native_cwd = workspace
        if thread.assist_origin and thread.assist_mcp_servers is not None:
            manager = self._assist_mcp_manager
            if manager is None or not self.supports_assist_mcp_selection:
                raise RuntimeUnavailableError()
            native_cwd = private_execution_directory(self.storage.root, workspace)
            thread_params["cwd"] = str(native_cwd)
            thread_config.update(manager.assist_thread_config(
                workspace, thread.assist_mcp_servers, execution_cwd=native_cwd,
            ))
            self._mark_assist(run.run_id, "config")
        # Apply last: no other configuration owner can revive native goals.
        thread_config["features.goals"] = False
        host_lease = None
        if (
            run.mode is RunMode.HAOS_FULL_ACCESS
            and run.collaboration_mode != "plan"
        ):
            if self._host_access is None or getattr(self.app_server, "enable_experimental_api", False) is not True:
                raise HostAccessError("The runtime cannot provide host access tools.")
            host_lease = self._host_access.authorise(run.run_id, run.host_access_grant)
            with self._lock:
                if run.status in _TERMINAL_RUN_STATES or run.status == "cancelling":
                    self._host_access.close_run(run.run_id)
                    return
                self._host_pending[run.run_id] = host_lease
                if self._host_thread_grants.get(run.codex_thread_id) != (generation, run.host_access_grant):
                    # Never revive a provider handle whose tool registration
                    # and consent this process did not witness.
                    run.codex_thread_id = None
        browser_tools_advertised = False
        fresh_usage_thread = run.codex_thread_id is None
        if run.codex_thread_id:
            # Codex 0.157.1 ignores resume settings while the thread is loaded.
            # Detach our idle provider thread and confirm it has unloaded before
            # cold-resuming the same history with this accepted run's settings.
            # Other subscribers keep it loaded, so uncertain teardown cannot
            # reach turn/start or bypass the strict returned-policy checks.
            with self._lock:
                if generation != self.app_server.generation or run.status != "starting":
                    raise RuntimeUnavailableError()
                thread_request_timeout = self._start_request_timeout_locked(run)
            self._unload_provider_thread(
                run.codex_thread_id, generation,
                timeout_seconds=thread_request_timeout,
                starting_run=run,
            )
            with self._lock:
                if generation != self.app_server.generation or run.status != "starting":
                    raise RuntimeUnavailableError()
                thread_request_timeout = self._start_request_timeout_locked(run)
                if thread.assist_origin and thread.assist_mcp_servers is not None:
                    self._assist_loading_runs.add(run.run_id)
            thread_params["threadId"] = run.codex_thread_id
            thread_result = self.app_server.request(
                "thread/resume",
                thread_params,
                timeout_seconds=thread_request_timeout,
            )
            self._mark_assist(run.run_id, "thread", resumed=True)
        else:
            thread_params["ephemeral"] = False
            # Client-owned namespace tools are attached at thread creation.
            # Codex does not retrofit them onto resumed threads, and doing so
            # would let restored durable state regain a browser authority that
            # was not recreated by this process.
            if not run.unattended and self._browser_tools_ready():
                thread_params["dynamicTools"] = [browser_dynamic_tool_spec()]
                browser_tools_advertised = True
            if host_lease is not None:
                thread_params.setdefault("dynamicTools", []).append(host_dynamic_tool_spec())
            with self._lock:
                if self._closed or run.status in _TERMINAL_RUN_STATES:
                    return
                if generation != self.app_server.generation or run.status != "starting":
                    raise RuntimeUnavailableError()
                thread_request_timeout = self._start_request_timeout_locked(run)
                if thread.assist_origin and thread.assist_mcp_servers is not None:
                    self._assist_loading_runs.add(run.run_id)
            thread_result = self.app_server.request(
                "thread/start",
                thread_params,
                timeout_seconds=thread_request_timeout,
            )
            self._mark_assist(run.run_id, "thread")
        codex_thread_id = validate_thread_result(
            thread_result,
            expected_cwd=native_cwd,
            expected_model=run.model,
            policy=policy,
        )
        with self._lock:
            run = self._state.runs[run_id]
            if generation != self.app_server.generation:
                raise RuntimeUnavailableError()
            if run.status in _TERMINAL_RUN_STATES:
                return
            if run.codex_thread_id and run.codex_thread_id != codex_thread_id:
                raise RuntimeProtocolMismatchError("chat ID")
            run.codex_thread_id = codex_thread_id
            self._assist_loading_runs.discard(run.run_id)
            if host_lease is not None:
                if not self._host_access.active(host_lease):
                    raise HostAccessError("Host access was revoked before the task started.")
                self._host_thread_grants[codex_thread_id] = (generation, host_lease.grant_id)
                if len(self._host_thread_grants) > 1024:
                    self._host_thread_grants.pop(next(iter(self._host_thread_grants)))
            if run.status == "cancelling":
                self._terminalize_locked(
                    run,
                    "cancelled",
                    "The Codex turn was cancelled before it started.",
                )
                return
            if browser_tools_advertised and self._browser_tools_ready():
                self._browser_pending_thread_authorities[run.run_id] = (
                    _BrowserThreadAuthority(
                        generation=generation,
                        codex_thread_id=codex_thread_id,
                    )
                )
            self._persist_locked()
            self._set_thread_projection_locked(run)

        with self._lock:
            run = self._state.runs[run_id]
            if run.status in _TERMINAL_RUN_STATES:
                return
            if generation != self.app_server.generation:
                raise RuntimeUnavailableError()

        # The thread start/resume above carries no user prompt. Revalidate the
        # selected excerpts immediately before committing and dispatching the
        # actual turn input.
        goals = getattr(self.storage, "goals", None)
        guard = goals.dispatch_guard(run.thread_id, run.goal_context) if goals is not None else nullcontext()
        with guard:
            latest_inputs = self._turn_input(run)
            with self._lock:
                run = self._state.runs[run_id]
                if run.status in _TERMINAL_RUN_STATES or run.status == "cancelling":
                    return
                if generation != self.app_server.generation:
                    raise RuntimeUnavailableError()
                turn_request_timeout = self._start_request_timeout_locked(run, elapsed_cap=True)
                # Pause/cancel after this boundary affects future starts. The
                # existing Stop action still owns this dispatched bounded turn.
                run.turn_start_dispatched = True
                self._persist_locked()

        turn_params: dict[str, object] = {
            "threadId": codex_thread_id,
            "input": latest_inputs,
            "clientUserMessageId": run.client_request_id,
            "cwd": str(native_cwd),
            "model": run.model,
            "effort": run.effort,
            "approvalPolicy": policy.approval_policy,
            "approvalsReviewer": "user",
        }
        # Codex retains turn overrides. Queue admission cannot predict which
        # policy will precede this dispatch, including after durable recovery.
        # Apply this run's accepted scope on every turn instead of inheriting
        # the previous turn's sandbox or a submission-time restoration flag.
        # Select the managed profile by name. A legacy sandboxPolicy replaces it
        # with a broad-read built-in profile, which the App's requirements
        # forbid and Codex 0.176.0 and later reject.
        # Assist starts/resumes with its immutable named permission profile.
        # A generic read-only turn override would replace that restricted grant.
        if not (thread.assist_origin and thread.assist_mcp_servers is not None):
            turn_params["permissions"] = policy.permission_profile
        if self.supports_plan_mode:
            turn_params["collaborationMode"] = {
                "mode": run.collaboration_mode,
                "settings": {
                    "model": run.model,
                    "reasoning_effort": run.effort,
                    # Null selects Codex's built-in instructions for this mode.
                    "developer_instructions": None,
                },
            }
        turn_result = self.app_server.request(
            "turn/start",
            turn_params,
            timeout_seconds=turn_request_timeout,
        )
        self._mark_assist(run_id, "turn")
        turn_id, turn_status, turn = validate_turn_result(turn_result)
        with self._lock:
            run = self._state.runs[run_id]
            if run.status in _TERMINAL_RUN_STATES:
                return
            if generation != self.app_server.generation:
                raise RuntimeUnavailableError()
            if run.codex_turn_id and run.codex_turn_id != turn_id:
                raise RuntimeProtocolMismatchError("turn ID")
            run.codex_turn_id = turn_id
            try:
                if self._usage_unavailable or self.usage_history is None:
                    raise UsageHistoryError("Usage history is unavailable.")
                self.usage_history.start(UsageRun(
                    run_id=run.run_id, thread_id=run.thread_id,
                    project_id=self.storage.load_thread(run.thread_id).project_id,
                    account_marker=run.account_owner_marker,
                    account_label=run.account_usage_label or "Account not reported",
                    native_thread_id=codex_thread_id, native_turn_id=turn_id,
                    started_at=run.started_at or run.created_at,
                    budget=(DurationBudget(max_duration_seconds=run.max_duration_seconds)
                            if run.max_duration_seconds is not None else None),
                ), fresh_native_thread=fresh_usage_thread)
            except (UsageHistoryError, WorkspaceBoundaryError, OSError):
                self._usage_unavailable = True
            # The public user message retains the exact visible excerpt; the
            # private checkpoint only needs it while queued or pre-dispatch.
            run.workspace_context = ()
            run.chat_context = ()
            elapsed_expired = self._elapsed_budget_remaining_locked(run) <= 0
            if not elapsed_expired:
                self._authorize_browser_turn_locked(run)
            pending_host = self._host_pending.pop(run.run_id, None)
            if pending_host is not None and not elapsed_expired and self._host_access.active(pending_host):
                self._host_turns[run.run_id] = (
                    BrowserInvocationContext(
                        run_id=run.run_id, thread_id=run.thread_id,
                        codex_thread_id=codex_thread_id, turn_id=turn_id, generation=generation,
                    ), pending_host,
                )
                self._host_replays[run.run_id] = {}
            buffered_callbacks = self._pre_response_callbacks.pop(run_id, [])
            if turn_status != "inProgress":
                items = turn.get("items")
                if isinstance(items, list):
                    for item in items:
                        self._emit_safe_item_locked(
                            run,
                            "item/completed",
                            {
                                "threadId": codex_thread_id,
                                "turnId": turn_id,
                                "item": item,
                            },
                        )
                self._handle_turn_completed_locked(run, turn)
            else:
                if run.status != "cancelling":
                    run.status = "running"
                run.last_activity_at = _now()
                self._activity[run_id] = monotonic()
                self._persist_locked()
                self._set_thread_projection_locked(run)
                self._emit_once_locked(
                    run,
                    "run.started",
                    {"run_id": run.run_id},
                )
                self._mark_assist(run_id, "started")
            self._callback_replays_in_progress.add(run_id)

        if elapsed_expired and turn_status == "inProgress":
            # Bind only the authoritative response identity, and latch/revoke
            # before replaying callbacks which may be slow or request tools.
            self._stop_expired_start(run_id, callbacks=buffered_callbacks)
        self._replay_pre_response_callbacks(
            run_id,
            expected_turn_id=turn_id,
            callbacks=buffered_callbacks,
        )
        with self._lock:
            current = self._state.runs.get(run_id)
            if current is None or current.status in _TERMINAL_RUN_STATES:
                return
            elapsed_expired = current.stop_reason is None and self._elapsed_budget_remaining_locked(current) <= 0
            interrupt_after_start = current.status == "cancelling" and current.stop_reason != "elapsed_time_limit"
        if elapsed_expired:
            self._stop_expired_start(run_id)
        elif interrupt_after_start:
            try:
                self.app_server.request(
                    "turn/interrupt",
                    {"threadId": codex_thread_id, "turnId": turn_id},
                )
            except Exception:
                self.app_server.abort_generation(generation)

    def _watch_turn(self, run_id: str) -> None:
        with self._lock:
            event = self._completion_events.get(run_id)
        if event is None:
            return
        started = monotonic()
        turn_deadline = started + self.turn_timeout_seconds
        with self._lock:
            run = self._state.runs.get(run_id)
            deadline = _parse_time(run.budget_deadline_at) if run else None
        budget_deadline_monotonic = (
            started + max(0.0, (deadline - datetime.now(UTC)).total_seconds())
            if deadline else float("inf")
        )
        while True:
            with self._lock:
                run = self._state.runs.get(run_id)
                if run is None or run.status in _TERMINAL_RUN_STATES:
                    return
                total_remaining = self._total_budget_remaining_locked(run)
                # This deadline is a one-shot interrupt trigger. Once latched,
                # waiting must use the watchdog/global ceilings, not a zero wait.
                budget_remaining = (
                    budget_deadline_monotonic - monotonic()
                    if run.stop_reason is None else float("inf")
                )
            wait_seconds = max(
                0.0,
                min(
                    self.watchdog_interval_seconds,
                    turn_deadline - monotonic(),
                    total_remaining,
                    budget_remaining,
                ),
            )
            if event.wait(wait_seconds):
                return
            if not self._provider_admission_allowed():
                # Account updates can be deferred until this turn releases its
                # runtime lease. End any MCP question before that handoff.
                self.cancel_mcp_interactions()
            with self._lock:
                self._expire_due_interactions_locked()
                run = self._state.runs.get(run_id)
                if run is None or run.status in _TERMINAL_RUN_STATES:
                    return
                generation = run.generation
                last_activity = self._activity.get(run_id, started)
                cancelling = run.status == "cancelling"
                waiting_for_user = any(
                    interaction.run_id == run_id
                    and interaction.is_blocking
                    and interaction.status in _PENDING_INTERACTION_STATES
                    for interaction in self._state.interactions.values()
                )
                cancel_at = _parse_time(run.cancellation_requested_at)
                total_timed_out = self._total_budget_remaining_locked(run) <= 0
                stop_for_budget = run.stop_reason is None and monotonic() >= budget_deadline_monotonic
            now = monotonic()
            if stop_for_budget:
                try:
                    self.cancel_run(run.thread_id, run_id=run.run_id, budget_stop=True)
                except TurnChangedError:
                    pass
                continue
            if generation is not None and generation != self.app_server.generation:
                with self._lock:
                    self._reconcile_generation_locked(
                        self.app_server.generation,
                        reason="app-server generation changed",
                    )
                return
            timed_out = now >= turn_deadline or total_timed_out
            idle = (
                not waiting_for_user
                and now - last_activity >= self.limits.run_idle_timeout_seconds
            )
            cancel_expired = (
                cancelling
                and cancel_at is not None
                and datetime.now(UTC) - cancel_at
                >= timedelta(seconds=self.cancel_grace_seconds)
            )
            if cancel_expired and run.stop_reason == "elapsed_time_limit":
                with self._lock:
                    if not run.budget_stop_unconfirmed:
                        run.budget_stop_unconfirmed = True
                        self._persist_locked()
                # Do not kill a shared generation or release uncertain authority.
                # The existing global resource ceiling remains authoritative.
                cancel_expired = False
            if generation is not None and (timed_out or idle or cancel_expired):
                self.app_server.abort_generation(generation)
                with self._lock:
                    self._clear_queued_locked("app-server generation aborted")
                    current = self._state.runs.get(run_id)
                    if (
                        current is not None
                        and current.status not in _TERMINAL_RUN_STATES
                    ):
                        if current.status == "cancelling":
                            self._terminalize_locked(
                                current, "cancelled", "The Codex turn was cancelled."
                            )
                        else:
                            self._fail_run_locked(
                                current,
                                _BRIDGE_FAILURES["timed_out"],
                                detail="no activity" if idle and not timed_out else "",
                            )
                return

    def _total_budget_remaining_locked(self, run: RuntimeRunState) -> float:
        deadline = _parse_time(run.total_deadline_at)
        if deadline is None:
            raise RuntimeStateError("The runtime deadline is missing or invalid.")
        return (deadline - datetime.now(UTC)).total_seconds()

    def _elapsed_budget_remaining_locked(self, run: RuntimeRunState) -> float:
        deadline = _parse_time(run.budget_deadline_at)
        return (deadline - datetime.now(UTC)).total_seconds() if deadline else float("inf")

    def _start_request_timeout_locked(self, run: RuntimeRunState, *, elapsed_cap: bool = False) -> float:
        total_remaining = self._remaining_total_budget_locked(run)
        elapsed_remaining = self._elapsed_budget_remaining_locked(run)
        if elapsed_remaining <= 0:
            raise TimeoutError("The elapsed-time limit expired before turn dispatch.")
        timeout = min(self.control_request_timeout_seconds, total_remaining)
        # Thread preparation can load an Assist/MCP session whose identity is
        # unknown until the response. Keep its existing control/global bound;
        # only actual model dispatch uses the additional elapsed response cap.
        return min(timeout, elapsed_remaining) if elapsed_cap else timeout

    def _stop_expired_start(self, run_id: str, *, callbacks: list[AppServerNotification | AppServerRequest] | None = None) -> None:
        """Reuse cancellation/terminal owners without guessing a native turn."""
        with self._lock:
            run = self._state.runs.get(run_id)
            if run is None or run.status in _TERMINAL_RUN_STATES or self._closed:
                return
            if run.generation != self.app_server.generation:
                self._reconcile_generation_locked(self.app_server.generation, reason="app-server generation changed")
                return
            if not run.turn_start_dispatched:
                run.stop_reason = "elapsed_time_limit"
                self._terminalize_locked(run, "cancelled", None)
                return
            if not run.codex_turn_id:
                # An RPC timeout can mean native work started. Keep its lease
                # and queue authority until existing generation/global recovery;
                # buffered callbacks are not an authoritative start response.
                run.stop_reason = "elapsed_time_limit"
                run.status = "cancelling"
                run.cancellation_requested_at = run.cancellation_requested_at or _now()
                run.budget_stop_unconfirmed = True
                self._revoke_browser_turn_locked(run.run_id)
                events = self._expire_run_interactions_locked(run)
                self._persist_locked(events=events)
                self._set_thread_projection_locked(run)
                return
            if any(
                isinstance(callback, AppServerNotification)
                and callback.method == "turn/completed"
                and isinstance(callback.params, dict)
                and isinstance(callback.params.get("turn"), dict)
                and callback.params["turn"].get("status") in {"completed", "failed", "interrupted"}
                and self._correlated_run_locked(callback.generation, callback.params.get("threadId"), callback.params["turn"].get("id")) is run
                for callback in [*(callbacks or []), *self._pre_response_callbacks.get(run_id, [])]
            ):
                # Replay already received output and definitive completion in
                # order; the validated response has now authorised correlation.
                return
            thread_id = run.thread_id
        try:
            self.cancel_run(thread_id, run_id=run_id, budget_stop=True)
        except TurnChangedError:
            # Concurrent definitive completion already owns terminal cleanup.
            pass

    def _remaining_total_budget_locked(self, run: RuntimeRunState) -> float:
        remaining = self._total_budget_remaining_locked(run)
        if remaining <= 0:
            raise _RuntimeTotalDeadlineExceeded()
        return remaining

    def _on_notification(
        self,
        notification: AppServerNotification,
        *,
        replaying: bool = False,
    ) -> None:
        if notification.method == "serverRequest/resolved":
            if not replaying:
                with self._lock:
                    owner = self._pre_response_resolution_owner_locked(notification)
                    if owner is not None:
                        self._buffer_pre_response_callback_locked(
                            owner,
                            notification,
                        )
                        return
            self._on_server_request_resolved(notification)
            return
        params = notification.params
        if not isinstance(params, dict):
            return
        codex_thread_id = params.get("threadId")
        turn_id = params.get("turnId")
        turn = params.get("turn")
        if isinstance(turn, dict):
            turn_id = turn.get("id")
        image_publication: _GeneratedImagePublication | None = None
        with self._lock:
            run = self._correlated_run_locked(
                notification.generation,
                codex_thread_id,
                turn_id,
            )
            if run is None:
                self._buffer_pre_response_notification_locked(
                    notification,
                    codex_thread_id=codex_thread_id,
                    turn_id=turn_id,
                )
                return
            assert isinstance(turn_id, str)
            if not replaying and run.run_id in self._callback_replays_in_progress:
                self._buffer_pre_response_callback_locked(run, notification)
                return
            if notification.method == "item/completed":
                image_publication = self._begin_generated_image_publication_locked(
                    run,
                    params,
                    generation=notification.generation,
                    turn_id=turn_id,
                )
                item = params.get("item")
                if isinstance(item, dict) and item.get("type") == "imageGeneration":
                    if image_publication is None:
                        return
                else:
                    self._handle_correlated_notification_locked(
                        run, notification, turn_id
                    )
                    return
            else:
                self._handle_correlated_notification_locked(run, notification, turn_id)
                return
        assert image_publication is not None
        self._publish_generated_image_completion(image_publication)

    def _handle_correlated_notification_locked(
        self,
        run: RuntimeRunState,
        notification: AppServerNotification,
        turn_id: str,
    ) -> None:
        params = notification.params
        if not isinstance(params, dict):
            return
        run.last_activity_at = _now()
        self._activity[run.run_id] = monotonic()
        if notification.method == "turn/started":
            if run.codex_turn_id != turn_id:
                return
            if run.status != "cancelling":
                run.status = "running"
            self._persist_locked()
            self._set_thread_projection_locked(run)
            self._emit_once_locked(
                run,
                "run.started",
                {"run_id": run.run_id},
            )
            return
        if notification.method == "turn/completed":
            turn = params.get("turn")
            self._handle_turn_completed_locked(run, turn)
            return
        self._emit_runtime_notification_locked(run, notification.method, params)

    def _begin_generated_image_publication_locked(
        self,
        run: RuntimeRunState,
        params: dict[str, Any],
        *,
        generation: int,
        turn_id: str,
    ) -> _GeneratedImagePublication | None:
        item = params.get("item")
        if not isinstance(item, dict) or item.get("type") != "imageGeneration":
            return None
        item_id = item.get("id")
        if not isinstance(item_id, str) or not item_id or len(item_id) > 256:
            return None
        key = (run.run_id, item_id)
        if item_id in run.completed_item_ids or key in self._inflight_image_items:
            return None
        if not isinstance(run.codex_thread_id, str):
            return None
        run.last_activity_at = _now()
        self._activity[run.run_id] = monotonic()
        payload: dict[str, object] = {
            "run_id": run.run_id,
            "item_id": item_id,
            "item_type": "imageGeneration",
        }
        payload.update(_safe_item_activity_metadata(item))
        self._inflight_image_items.add(key)
        self._begin_publication_locked(run.thread_id)
        status = item.get("status")
        if not isinstance(status, str) or len(status) > 32:
            status = None
        mime_type = item.get("mimeType", item.get("mime_type"))
        if not isinstance(mime_type, str) or len(mime_type) > 64:
            mime_type = None
        authorized = False
        authority_lease: object | None = None
        authority = self._image_generation_authority
        if (
            authority is not None
            and run.image_generation_authority_generation == generation
            and run.image_generation_authority_revision is not None
        ):
            try:
                acquire_lease = getattr(
                    authority,
                    "acquire_image_generation_publication_lease",
                    None,
                )
                if callable(acquire_lease):
                    candidate_lease = acquire_lease(
                        generation,
                        run.image_generation_authority_revision,
                    )
                    ensure_active = getattr(candidate_lease, "ensure_active", None)
                    release = getattr(candidate_lease, "release", None)
                    if callable(ensure_active) and callable(release):
                        authority_lease = candidate_lease
                        authorized = True
                else:
                    # Compatibility for constrained test/dummy authorities.
                    # Production uses the revocable lease above.
                    authorized = authority.is_image_generation_authorized(
                        generation,
                        run.image_generation_authority_revision,
                    )
            except (RuntimeError, OSError, ValueError, TypeError, AttributeError):
                authorized = False
        return _GeneratedImagePublication(
            run_id=run.run_id,
            thread_id=run.thread_id,
            generation=generation,
            codex_thread_id=run.codex_thread_id,
            turn_id=turn_id,
            item_id=item_id,
            status=status,
            result=item.get("result"),
            mime_type=mime_type,
            payload=payload,
            authorized=authorized,
            authority_lease=authority_lease,
        )

    def _publish_generated_image_completion(
        self,
        publication: _GeneratedImagePublication,
    ) -> None:
        artifact: ArtifactRecord | None = None
        rejected = (
            not publication.authorized
            or publication.status not in {"completed", "succeeded"}
        )
        failure: BaseException | None = None
        lease = publication.authority_lease
        ensure_active = getattr(lease, "ensure_active", None)
        release = getattr(lease, "release", None)
        try:
            if not rejected:
                try:
                    validate_generated_image_result(
                        publication.result,
                        publication.mime_type,
                    )
                    if callable(ensure_active):
                        ensure_active()
                    kwargs: dict[str, object] = {
                        "thread_id": publication.thread_id,
                        "item_id": publication.item_id,
                        "result": publication.result,
                        "mime_type": publication.mime_type,
                    }
                    if callable(ensure_active):
                        kwargs["persistence_guard"] = ensure_active
                    artifact = self.storage.save_generated_image(**kwargs)
                except (
                    WorkspaceBoundaryError,
                    OSError,
                    ValueError,
                    ResourceLimitError,
                    RuntimeError,
                ):
                    rejected = True
                except BaseException as exc:
                    failure = exc
        finally:
            if callable(release):
                release()

        with self._lock:
            try:
                if failure is None:
                    self._finish_generated_image_publication_locked(
                        publication,
                        artifact=artifact,
                        rejected=rejected,
                    )
            finally:
                self._inflight_image_items.discard(
                    (publication.run_id, publication.item_id)
                )
                self._finish_publication_locked(publication.thread_id)
        if failure is not None:
            raise failure

    def _finish_generated_image_publication_locked(
        self,
        publication: _GeneratedImagePublication,
        *,
        artifact: ArtifactRecord | None,
        rejected: bool,
    ) -> None:
        if self._closed or self._fatal_error:
            return
        run = self._state.runs.get(publication.run_id)
        if (
            run is None
            or run.thread_id != publication.thread_id
            or run.generation != publication.generation
            or run.codex_thread_id != publication.codex_thread_id
            or run.codex_turn_id != publication.turn_id
            or publication.item_id in run.completed_item_ids
        ):
            return
        payload = dict(publication.payload)
        if rejected or artifact is None:
            payload["status"] = "failed"
            payload["error"] = "image_result_rejected"
        else:
            payload.update(
                {
                    "artifact_id": artifact.artifact_id,
                    "mime_type": artifact.mime_type,
                    "size_bytes": artifact.size_bytes,
                }
            )
        if len(run.completed_item_ids) >= 4096:
            del run.completed_item_ids[0]
        run.completed_item_ids.append(publication.item_id)
        self._emit_once_locked(
            run,
            "item.completed",
            payload,
            source=payload,
        )

    def _buffer_pre_response_notification_locked(
        self,
        notification: AppServerNotification,
        *,
        codex_thread_id: object,
        turn_id: object,
    ) -> None:
        if not isinstance(codex_thread_id, str) or not isinstance(turn_id, str):
            return
        candidate = self._pre_response_candidate_locked(
            notification.generation,
            codex_thread_id,
        )
        if candidate is None:
            return
        self._buffer_pre_response_callback_locked(candidate, notification)

    def _pre_response_candidate_locked(
        self,
        generation: int,
        codex_thread_id: str,
    ) -> RuntimeRunState | None:
        return next(
            (
                run
                for run in self._state.runs.values()
                if run.status not in _TERMINAL_RUN_STATES
                and run.generation == generation
                and run.codex_thread_id == codex_thread_id
                and run.codex_turn_id is None
                and run.turn_start_dispatched
            ),
            None,
        )

    def _pre_response_resolution_owner_locked(
        self,
        notification: AppServerNotification,
    ) -> RuntimeRunState | None:
        params = notification.params
        if not isinstance(params, dict):
            return None
        request_id = params.get("requestId")
        codex_thread_id = params.get("threadId")
        if not isinstance(request_id, (str, int)) or not isinstance(
            codex_thread_id,
            str,
        ):
            return None
        key = (notification.generation, request_id)
        run_id = self._pre_response_request_owners.get(key)
        run = self._state.runs.get(run_id) if run_id is not None else None
        if (
            run is None
            or run.status in _TERMINAL_RUN_STATES
            or run.codex_thread_id != codex_thread_id
        ):
            if run is None or run.status in _TERMINAL_RUN_STATES:
                self._pre_response_request_owners.pop(key, None)
            return None
        return run

    def _buffer_pre_response_callback_locked(
        self,
        run: RuntimeRunState,
        callback: AppServerNotification | AppServerRequest,
    ) -> bool:
        buffered = self._pre_response_callbacks.setdefault(run.run_id, [])
        if len(buffered) < _MAX_PRE_RESPONSE_CALLBACKS:
            buffered.append(callback)
            if isinstance(callback, AppServerRequest):
                self._pre_response_request_owners[
                    (callback.generation, callback.request_id)
                ] = run.run_id
            return True
        generation = run.generation
        self._discard_pre_response_callbacks_locked(run.run_id)
        if generation is not None:
            self.app_server.abort_generation(generation)
        self._clear_queued_locked("ambiguous callback buffer overflow")
        self._fail_run_locked(run, _BRIDGE_FAILURES["too_many_callbacks"])
        return False

    def _discard_pre_response_callbacks_locked(self, run_id: str) -> None:
        callbacks = self._pre_response_callbacks.pop(run_id, [])
        for callback in callbacks:
            if isinstance(callback, AppServerRequest):
                self._pre_response_request_owners.pop(
                    (callback.generation, callback.request_id),
                    None,
                )
                try:
                    self.app_server.discard_server_request(
                        callback.request_id,
                        callback.generation,
                    )
                except Exception:
                    pass
        self._discard_pre_response_request_owners_locked(run_id)

    def _discard_pre_response_request_owners_locked(self, run_id: str) -> None:
        for key, owner_run_id in tuple(self._pre_response_request_owners.items()):
            if owner_run_id == run_id:
                self._pre_response_request_owners.pop(key, None)

    def _replay_pre_response_callbacks(
        self,
        run_id: str,
        *,
        expected_turn_id: str,
        callbacks: list[AppServerNotification | AppServerRequest],
    ) -> None:
        pending = callbacks
        try:
            while True:
                for callback in pending:
                    if isinstance(callback, AppServerNotification):
                        if (
                            callback.method == "serverRequest/resolved"
                            or _notification_turn_id(callback.params)
                            == expected_turn_id
                        ):
                            self._on_notification(callback, replaying=True)
                        continue
                    try:
                        result = self._on_server_request(callback, replaying=True)
                    finally:
                        with self._lock:
                            self._pre_response_request_owners.pop(
                                (callback.generation, callback.request_id),
                                None,
                            )
                    if result is DEFERRED_RESPONSE:
                        continue
                    try:
                        self.app_server.respond(callback, result=result)
                    except Exception:
                        self.app_server.abort_generation(callback.generation)
                        with self._lock:
                            self._clear_queued_locked("buffered response write failed")
                            run = self._state.runs.get(run_id)
                            if (
                                run is not None
                                and run.status not in _TERMINAL_RUN_STATES
                            ):
                                self._fail_run_locked(
                                    run, _BRIDGE_FAILURES["response_undelivered"]
                                )
                        return
                with self._lock:
                    pending = self._pre_response_callbacks.pop(run_id, [])
                    if not pending:
                        self._callback_replays_in_progress.discard(run_id)
                        return
        finally:
            with self._lock:
                self._callback_replays_in_progress.discard(run_id)
                self._discard_pre_response_callbacks_locked(run_id)

    def _emit_runtime_notification_locked(
        self,
        run: RuntimeRunState,
        method: str,
        params: dict[str, Any],
    ) -> None:
        if (method == "item/completed" and isinstance(params.get("item"), dict)
                and params["item"].get("type") == "collabAgentToolCall"):
            if run.codex_thread_id and run.generation:
                try:
                    self.child_agents.observe(ChildOwner(
                        thread_id=run.thread_id, run_id=run.run_id,
                        native_parent=run.codex_thread_id,
                        workspace=str(self.storage.resolve_workspace_path(run.workspace_path)),
                        account=run.account_owner_marker, generation=run.generation,
                        active=run.status == "running",
                    ), params["item"])
                except (ChildAgentError, OSError, ValueError):
                    # A failed optional projection must not interrupt the parent.
                    self.child_agents.available = False
        if method == "thread/tokenUsage/updated":
            usage = params.get("tokenUsage")
            try:
                if self._usage_unavailable or self.usage_history is None:
                    raise UsageHistoryError("Usage history is unavailable.")
                self.usage_history.observe(
                    run.run_id, native_thread_id=run.codex_thread_id or "",
                    native_turn_id=run.codex_turn_id or "",
                    token_usage=usage, observed_at=_now(),
                )
            except (UsageHistoryError, WorkspaceBoundaryError, OSError):
                self._usage_unavailable = True
            last = usage.get("last") if isinstance(usage, dict) else None
            used = last.get("totalTokens") if isinstance(last, dict) else None
            window = usage.get("modelContextWindow") if isinstance(usage, dict) else None
            maximum = 9_007_199_254_740_991
            if type(used) is not int or not 0 <= used <= maximum:
                return
            if window is not None and (type(window) is not int or not 0 < window <= maximum):
                return
            assert run.codex_thread_id is not None
            self.storage.update_context_usage(
                run.thread_id, run.codex_thread_id,
                ContextUsageRecord(used_tokens=used, context_window=window, updated_at=_now()),
            )
            return
        mapping = {
            "item/agentMessage/delta": ("message.delta", "delta", False),
            "item/reasoning/summaryPartAdded": (
                "reasoning.summary_part",
                None,
                True,
            ),
            "item/reasoning/summaryTextDelta": (
                "reasoning.summary_delta",
                "delta",
                False,
            ),
            "item/reasoning/textDelta": ("reasoning.delta", "delta", False),
            "item/plan/delta": ("plan.delta", "delta", False),
        }
        if method in mapping:
            event_type, field, deduplicate = mapping[method]
            if event_type == "message.delta":
                self._mark_assist(run.run_id, "first_output")
            payload: dict[str, object] = {"run_id": run.run_id}
            if field is not None:
                value = params.get(field)
                if not isinstance(value, str):
                    return
            for name in ("itemId", "summaryIndex", "contentIndex"):
                value = params.get(name)
                if isinstance(value, (str, int)):
                    payload[_snake(name)] = value
            if field is None:
                self._emit_once_locked(run, event_type, payload, source=params)
                return
            output_field = "text" if event_type == "message.delta" else field
            byte_offset = 0
            for chunk_index, chunk in enumerate(_raw_chunks(params[field])):
                chunk_payload = {
                    **payload,
                    output_field: chunk,
                    "chunk_index": chunk_index,
                    "byte_offset": byte_offset,
                }
                self._emit_once_locked(
                    run,
                    event_type,
                    chunk_payload,
                    source=params,
                    deduplicate=deduplicate,
                )
                byte_offset += len(chunk.encode("utf-8"))
            return
        if method == "turn/plan/updated":
            plan = params.get("plan")
            if not isinstance(plan, list) or len(plan) > 128:
                return
            safe_plan = []
            for item in plan:
                if not isinstance(item, dict):
                    return
                step = bounded_text(item.get("step"), 2048)
                status = item.get("status")
                if step is None or status not in {"pending", "inProgress", "completed"}:
                    return
                safe_plan.append({"step": step, "status": status})
            self._emit_once_locked(
                run,
                "plan.updated",
                {"run_id": run.run_id, "plan": safe_plan},
                source=params,
            )
            return
        if method == "turn/diff/updated":
            diff = bounded_raw_text(
                params.get("diff"), self.limits.max_event_payload_bytes // 2
            )
            if diff:
                self._emit_once_locked(
                    run,
                    "diff.updated",
                    {"run_id": run.run_id, "diff": diff},
                    source=params,
                )
            return
        if method == "item/fileChange/patchUpdated":
            self._emit_safe_patch_locked(run, params)
            return
        if method in {"item/started", "item/completed"}:
            self._emit_safe_item_locked(run, method, params)
            return
        if method == "error":
            self._emit_once_locked(
                run,
                "run.warning",
                {"run_id": run.run_id, "message": "Codex reported a runtime error."},
                source=params,
            )

    def _browser_tools_ready(self) -> bool:
        if not self._browser_dynamic_tools_enabled:
            return False
        broker = self._browser_broker
        if broker is None or not callable(getattr(broker, "close_owner", None)):
            return False
        try:
            return broker.ready is True
        except BaseException:
            return False

    def _authorize_browser_turn_locked(self, run: RuntimeRunState) -> None:
        pending = self._browser_pending_thread_authorities.pop(run.run_id, None)
        if (
            pending is None
            or not self._browser_tools_ready()
            or run.generation != pending.generation
            or run.codex_thread_id != pending.codex_thread_id
            or not isinstance(run.codex_turn_id, str)
        ):
            return
        self._browser_turn_authorities[run.run_id] = BrowserInvocationContext(
            run_id=run.run_id,
            thread_id=run.thread_id,
            codex_thread_id=pending.codex_thread_id,
            turn_id=run.codex_turn_id,
            generation=pending.generation,
        )
        self._browser_tool_replays[run.run_id] = {}

    def _revoke_browser_turn_locked(self, run_id: str) -> None:
        self._host_pending.pop(run_id, None)
        self._host_turns.pop(run_id, None)
        self._host_replays.pop(run_id, None)
        if self._host_access is not None:
            self._host_access.close_run(run_id)
        self._browser_pending_thread_authorities.pop(run_id, None)
        self._browser_tool_replays.pop(run_id, None)
        authority = self._browser_turn_authorities.pop(run_id, None)
        if authority is None:
            return
        broker = self._browser_broker
        close_owner = None if broker is None else getattr(broker, "close_owner", None)
        if not callable(close_owner):
            return
        try:
            close_owner(authority)
        except BaseException:
            # Authority is revoked even if a dead local worker cannot confirm
            # profile deletion. The worker's process lifecycle performs final
            # cleanup on exit.
            return

    def _on_server_request(
        self,
        request: AppServerRequest,
        *,
        replaying: bool = False,
    ) -> object:
        if request.method == "mcpServer/elicitation/request":
            return self._on_mcp_elicitation(request, replaying=replaying)
        # Dynamic tool calls have their own exact correlation shape. Do this
        # before the approval parser: a browser callback has no itemId and may
        # never enter the deferred user-interaction state machine.
        if request.method == "item/tool/call":
            if isinstance(request.params, dict) and request.params.get("namespace") == "ha_host":
                return self._on_host_tool_call(request)
            return self._on_browser_tool_call(request)
        if request.method in {"execCommandApproval", "applyPatchApproval"}:
            return {"decision": "denied"}
        params = request.params
        correlation = interaction_correlation(params)
        if not isinstance(params, dict) or correlation is None:
            return _automatic_denial(request.method, params)
        codex_thread_id, turn_id, item_id = correlation
        with self._lock:
            run = self._correlated_run_locked(
                request.generation,
                codex_thread_id,
                turn_id,
            )
            if run is None:
                candidate = self._pre_response_candidate_locked(
                    request.generation,
                    codex_thread_id,
                )
                if candidate is not None and self._buffer_pre_response_callback_locked(
                    candidate,
                    request,
                ):
                    return DEFERRED_RESPONSE
                return _automatic_denial(request.method, params)
            if not replaying and run.run_id in self._callback_replays_in_progress:
                if self._buffer_pre_response_callback_locked(run, request):
                    return DEFERRED_RESPONSE
                return _automatic_denial(request.method, params)
            if run.status != "running":
                return _automatic_denial(request.method, params)
            if run.unattended:
                if run.client_request_id.startswith("ha-action:"):
                    self._emit_once_locked(
                        run,
                        "task.interaction_needed",
                        {
                            "task_id": run.client_request_id.removeprefix("ha-action:"),
                            "run_id": run.run_id,
                            "kind": (
                                "question" if request.method == "item/tool/requestUserInput"
                                else "approval"
                            ),
                        },
                        source={"method": request.method, "item_id": item_id},
                    )
                return _automatic_denial(request.method, params)
            workspace = self.storage.resolve_workspace_path(run.workspace_path)
            if request.method == "item/permissions/requestApproval":
                return {"permissions": {}, "scope": "turn"}
            if request.method == "item/tool/requestUserInput":
                if sum(
                    item.run_id == run.run_id
                    and item.kind == "user_input"
                    and item.status in _PENDING_INTERACTION_STATES
                    for item in self._state.interactions.values()
                ) >= 4:
                    return _empty_answers(params)
                display = question_display(params)
                if display is None:
                    return _empty_answers(params)
                kind: Literal[
                    "command_approval",
                    "file_change_approval",
                    "user_input",
                ] = "user_input"
                allowed_actions: list[
                    Literal["accept", "decline", "cancel", "answer"]
                ] = ["answer"]
            else:
                if (
                    run.collaboration_mode == "plan"
                    or run.mode in {RunMode.FULL_AUTO, RunMode.HAOS_FULL_ACCESS}
                ):
                    return _automatic_denial(request.method, params)
                projected = approval_display(
                    request.method,
                    params,
                    expected_cwd=workspace,
                )
                if projected is None:
                    return _automatic_denial(request.method, params)
                kind, display = projected
                if run.mode is RunMode.OBSERVE and kind == "file_change_approval":
                    return {"decision": "decline"}
                if kind == "file_change_approval":
                    paths = self._item_paths.get((run.run_id, item_id), [])
                    if not paths:
                        return {"decision": "decline"}
                    display.workspace_paths = paths
                else:
                    display.workspace_paths = approval_workspace_paths(
                        params,
                        workspace=workspace,
                    )
                allowed_actions = ["accept", "decline", "cancel"]
            run.last_activity_at = _now()
            self._activity[run.run_id] = monotonic()
            now = datetime.now(UTC)
            interaction = RuntimeInteractionState(
                interaction_id=f"int_{uuid4().hex[:16]}",
                kind=kind,
                thread_id=run.thread_id,
                run_id=run.run_id,
                codex_thread_id=codex_thread_id,
                turn_id=turn_id,
                item_id=item_id,
                generation=request.generation,
                app_request_id=request.request_id,
                is_blocking=not (
                    kind == "user_input" and params.get("isBlocking") is False
                ),
                display=display,
                allowed_actions=allowed_actions,
                created_at=now.isoformat(),
                expires_at=(
                    now + timedelta(seconds=(
                        min(60.0, self.interaction_timeout_seconds)
                        if kind == "user_input" and params.get("isBlocking") is False
                        else self.interaction_timeout_seconds
                    ))
                ).isoformat(),
            )
            self._state.interactions[interaction.interaction_id] = interaction
            self._server_requests[interaction.interaction_id] = request
            events = self._persist_locked(
                events=(
                    EventDraft(
                        scope="thread",
                        thread_id=run.thread_id,
                        event_type="interaction.created",
                        payload=_public_interaction(interaction).model_dump(
                            mode="json"
                        ),
                    ),
                )
            )
            interaction.event_id = events[0].scope_sequence
            self._persist_locked()
            return DEFERRED_RESPONSE

    def _on_mcp_elicitation(
        self, request: AppServerRequest, *, replaying: bool = False,
    ) -> object:
        decline = {"action": "decline"}
        params = request.params
        if not isinstance(params, dict) or self._mcp_manager is None:
            return decline
        codex_thread_id = params.get("threadId")
        turn_id = params.get("turnId")
        if (
            not isinstance(codex_thread_id, str) or not codex_thread_id
            or not isinstance(turn_id, str) or not turn_id
        ):
            # A nullable turnId is legal in app-server's schema, but cannot be
            # safely bound to one attended Bridge turn.
            return decline
        spec = parse_elicitation(params)
        if spec is None or not self._mcp_manager.is_active_server(spec.server_name):
            return decline
        if not self._provider_admission_allowed():
            return decline
        with self._lock:
            run = self._correlated_run_locked(
                request.generation, codex_thread_id, turn_id,
            )
            if run is None:
                candidate = self._pre_response_candidate_locked(
                    request.generation, codex_thread_id,
                )
                if candidate is not None and self._buffer_pre_response_callback_locked(
                    candidate, request,
                ):
                    return DEFERRED_RESPONSE
                return decline
            if not replaying and run.run_id in self._callback_replays_in_progress:
                if self._buffer_pre_response_callback_locked(run, request):
                    return DEFERRED_RESPONSE
                return decline
            if run.status != "running":
                return decline
            if run.unattended:
                try:
                    self._persist_locked(events=(EventDraft(
                        scope="thread", thread_id=run.thread_id,
                        event_type="mcp.elicitation_declined",
                        payload={
                            "run_id": run.run_id, "server_name": spec.server_name,
                            "reason": "unattended",
                        },
                    ),))
                except RuntimeStateError:
                    pass
                return decline
            if sum(
                item.run_id == run.run_id and item.status == "pending"
                and item.kind in {"mcp_form", "mcp_url"}
                for item in self._state.interactions.values()
            ) >= 4:
                return decline
            now = datetime.now(UTC)
            run.last_activity_at = _now()
            self._activity[run.run_id] = monotonic()
            interaction = RuntimeInteractionState(
                interaction_id=f"int_{uuid4().hex[:16]}",
                kind=spec.kind,
                thread_id=run.thread_id,
                run_id=run.run_id,
                codex_thread_id=codex_thread_id,
                turn_id=turn_id,
                item_id=f"mcp_{uuid4().hex}",
                mcp_server_name=spec.server_name,
                generation=request.generation,
                app_request_id=request.request_id,
                display=spec.display,
                allowed_actions=(
                    ["accept", "decline", "cancel"]
                    if spec.kind == "mcp_url" else ["answer", "decline", "cancel"]
                ),
                created_at=now.isoformat(),
                expires_at=(
                    now + timedelta(seconds=self.interaction_timeout_seconds)
                ).isoformat(),
            )
            self._state.interactions[interaction.interaction_id] = interaction
            self._server_requests[interaction.interaction_id] = request
            events = self._persist_locked(events=(
                EventDraft(
                    scope="thread", thread_id=run.thread_id,
                    event_type="interaction.created",
                    # A signed, one-time URL stays only in the live request.
                    payload=_public_interaction(interaction).model_dump(mode="json"),
                ),
            ))
            interaction.event_id = events[0].scope_sequence
            self._persist_locked()
            return DEFERRED_RESPONSE

    def cancel_host_runs(self) -> None:
        with self._lock:
            targets = [run.thread_id for run in self._state.runs.values()
                       if run.mode is RunMode.HAOS_FULL_ACCESS
                       and run.collaboration_mode != "plan"
                       and run.status not in _TERMINAL_RUN_STATES]
        for thread_id in targets:
            try:
                self.cancel_run(thread_id)
            except RuntimeBrokerError:
                continue

    def _on_host_tool_call(self, request: AppServerRequest) -> dict[str, object]:
        parsed = _dynamic_tool_call_params(
            request.params, namespace="ha_host", tools={"execute"}, maximum_bytes=160 * 1024,
        )
        rejection = {"success": False, "contentItems": [{
            "type": "inputText", "text": "Host action rejected: access was not granted or is no longer current.",
        }]}
        if parsed is None or self._host_access is None:
            return rejection
        codex_thread_id, turn_id, call_id, _tool, arguments, fingerprint = parsed
        with self._lock:
            run = self._correlated_run_locked(request.generation, codex_thread_id, turn_id)
            authority = self._host_turns.get(run.run_id) if run is not None else None
            if (
                run is None or authority is None or run.status != "running"
                or run.mode is not RunMode.HAOS_FULL_ACCESS
                or run.collaboration_mode == "plan"
                or authority[0].generation != request.generation
                or authority[0].codex_thread_id != codex_thread_id
                or authority[0].turn_id != turn_id
                or not self._host_access.active(authority[1])
            ):
                return rejection
            replays = self._host_replays[run.run_id]
            replay = replays.get(call_id)
            if replay is not None:
                return deepcopy(replay.result) if replay.fingerprint == fingerprint and replay.result else rejection
            if len(replays) >= _MAX_BROWSER_TOOL_REPLAYS_PER_TURN:
                return rejection
            replays[call_id] = _BrowserToolReplay(fingerprint=fingerprint)
            audit = {"run_id": run.run_id, "item_id": f"host_{uuid4().hex}", "item_type": "haHostCommand"}
            self._emit_once_locked(run, "item.started", audit, source=audit)
        started = monotonic()
        outcome = "failed"
        try:
            value = HostResult.model_validate(self._host_access.invoke(authority[1], arguments))
            outcome = value.status
            result = {"success": value.status == "completed", "contentItems": [{
                "type": "inputText", "text": value.model_dump_json(),
            }]}
        except Exception:
            result = rejection
        with self._lock:
            current = self._state.runs.get(run.run_id)
            if current is not None:
                # Retain the outcome even if Stop/Revoke won the race. Never
                # copy shell arguments, credentials or output into the journal.
                completed = {**audit, "host_outcome": outcome, "duration_ms": max(0, int((monotonic() - started) * 1000))}
                self._emit_once_locked(current, "item.completed", completed, source=completed)
            if (
                current is None or current.status != "running"
                or current.generation != request.generation
                or self._host_turns.get(run.run_id) != authority
                or not self._host_access.active(authority[1])
            ):
                return rejection
            replays[call_id].result = deepcopy(result)
            current.last_activity_at = _now()
            self._activity[current.run_id] = monotonic()
        return result

    def _on_browser_tool_call(self, request: AppServerRequest) -> dict[str, object]:
        parsed = _browser_tool_call_params(request.params)
        if parsed is None:
            return _browser_tool_rejection()
        codex_thread_id, turn_id, call_id, tool, arguments, fingerprint = parsed
        with self._lock:
            run = self._correlated_run_locked(
                request.generation,
                codex_thread_id,
                turn_id,
            )
            authority = None if run is None else self._browser_turn_authorities.get(
                run.run_id
            )
            if (
                run is None
                or authority is None
                or authority.generation != request.generation
                or authority.codex_thread_id != codex_thread_id
                or authority.turn_id != turn_id
                or run.status != "running"
                or run.unattended
                or (
                    run.collaboration_mode == "plan"
                    and tool not in _PLAN_BROWSER_READ_TOOLS
                )
                or not self._browser_tools_ready()
            ):
                return _browser_tool_rejection()
            broker = self._browser_broker
            if broker is None:
                return _browser_tool_rejection()
            replays = self._browser_tool_replays.get(run.run_id)
            if replays is None:
                return _browser_tool_rejection()
            replay = replays.get(call_id)
            if replay is not None:
                if replay.fingerprint != fingerprint or replay.result is None:
                    return _browser_tool_rejection()
                return deepcopy(replay.result)
            if len(replays) >= _MAX_BROWSER_TOOL_REPLAYS_PER_TURN:
                return _browser_tool_rejection()
            # Reserve the call ID before releasing the runtime lock. If the
            # worker crashes after a side effect, a retry must not execute it
            # again merely because the first response was lost.
            replays[call_id] = _BrowserToolReplay(fingerprint=fingerprint)

        # Browser actions can wait for a page response. Never retain the
        # global runtime lock while the private worker is active.
        try:
            result = _safe_browser_tool_result(
                broker.invoke(authority, tool, arguments)
            )
        except BaseException:
            result = _browser_tool_rejection()

        with self._lock:
            current = self._state.runs.get(authority.run_id)
            if (
                current is None
                or current.status != "running"
                or current.unattended
                or current.generation != request.generation
                or current.codex_thread_id != codex_thread_id
                or current.codex_turn_id != turn_id
                or self._browser_turn_authorities.get(authority.run_id) != authority
            ):
                return _browser_tool_rejection()
            replay = self._browser_tool_replays.get(authority.run_id, {}).get(call_id)
            if replay is None or replay.fingerprint != fingerprint:
                return _browser_tool_rejection()
            replay.result = deepcopy(result)
            current.last_activity_at = _now()
            self._activity[current.run_id] = monotonic()
        return deepcopy(result)

    def _on_server_request_resolved(self, notification: AppServerNotification) -> None:
        params = notification.params
        if not isinstance(params, dict):
            return
        request_id = params.get("requestId")
        codex_thread_id = params.get("threadId")
        if not isinstance(request_id, (str, int)) or not isinstance(
            codex_thread_id, str
        ):
            return
        with self._lock:
            for interaction in self._state.interactions.values():
                if (
                    interaction.generation == notification.generation
                    and interaction.app_request_id == request_id
                    and interaction.codex_thread_id == codex_thread_id
                    and interaction.status in _PENDING_INTERACTION_STATES
                ):
                    interaction.status = (
                        "outcome_unknown"
                        if interaction.status == "responding"
                        else "expired"
                    )
                    interaction.display = None
                    self._server_requests.pop(interaction.interaction_id, None)
                    self.app_server.discard_server_request(
                        request_id,
                        notification.generation,
                    )
                    self._persist_locked(
                        events=(
                            EventDraft(
                                scope="thread",
                                thread_id=interaction.thread_id,
                                event_type=(
                                    "interaction.outcome_unknown"
                                    if interaction.status == "outcome_unknown"
                                    else "interaction.expired"
                                ),
                                payload={"interaction_id": interaction.interaction_id},
                            ),
                        )
                    )
                    return

    def _claim_interaction_locked(
        self,
        interaction_id: str,
        *,
        thread_id: str,
        client_request_id: str,
        response_fingerprint: str,
        expected_kinds: set[str] | None = None,
    ) -> tuple[RuntimeInteractionState, AppServerRequest]:
        interaction = self._state.interactions.get(interaction_id)
        if interaction is None:
            raise InteractionNotFoundError()
        if interaction.thread_id != thread_id:
            raise TurnChangedError()
        if expected_kinds is not None and interaction.kind not in expected_kinds:
            raise TurnChangedError()
        if interaction.response_client_request_id is not None:
            if (
                interaction.response_client_request_id == client_request_id
                and interaction.response_fingerprint == response_fingerprint
            ):
                if interaction.status in {"responding", "outcome_unknown"}:
                    raise InteractionOutcomeUnknownError()
                return interaction, self._server_requests.get(
                    interaction_id,
                    AppServerRequest(
                        request_id=interaction.app_request_id,
                        method="item/tool/requestUserInput",
                        params={},
                        generation=interaction.generation,
                    ),
                )
            if interaction.response_client_request_id == client_request_id:
                raise RuntimeRequestConflictError()
            raise InteractionResolvedError()
        run = self._state.runs.get(interaction.run_id)
        if run is None or run.status != "running":
            raise InteractionStaleError()
        self._expire_due_interactions_locked()
        if interaction.status != "pending":
            if interaction.status == "expired":
                raise InteractionStaleError()
            if interaction.status == "outcome_unknown":
                raise InteractionOutcomeUnknownError()
            raise InteractionResolvedError()
        if interaction.generation != self.app_server.generation:
            raise InteractionStaleError()
        request = self._server_requests.get(interaction_id)
        if request is None:
            raise InteractionStaleError()
        run.last_activity_at = _now()
        self._activity[run.run_id] = monotonic()
        interaction.status = "responding"
        interaction.response_client_request_id = client_request_id
        interaction.response_fingerprint = response_fingerprint
        self._persist_locked()
        return interaction, request

    def _mark_interaction_outcome_unknown_locked(
        self,
        interaction_id: str,
        *,
        client_request_id: str,
        response_fingerprint: str,
    ) -> None:
        interaction = self._state.interactions.get(interaction_id)
        if interaction is None:
            return
        if (
            interaction.response_client_request_id != client_request_id
            or interaction.response_fingerprint != response_fingerprint
        ):
            return
        interaction.status = "outcome_unknown"
        interaction.display = None
        self._server_requests.pop(interaction_id, None)
        self._compact_terminal_state_locked()
        self._persist_locked()

    def _reconcile_generation_locked(self, generation: int, *, reason: str) -> None:
        previous = self._state.observed_app_server_generation
        self._state.observed_app_server_generation = generation
        if (
            previous == generation
            and not any(
                run.status not in _TERMINAL_RUN_STATES
                for run in self._state.runs.values()
            )
            and not any(
                interaction.status in _PENDING_INTERACTION_STATES
                for interaction in self._state.interactions.values()
            )
        ):
            self._persist_locked()
            return
        interrupted = [
            run
            for run in self._state.runs.values()
            if run.status not in _TERMINAL_RUN_STATES
        ]
        self._expire_all_interactions_locked(reason=reason)
        for run in interrupted:
            was_queued = run.status == "queued"
            if (
                was_queued
                and run.follow_up_mode == "queue"
                and not run.turn_start_dispatched
                and run.prompt is not None
            ):
                # The broker persists queued prompts before dispatch. They are
                # safe to resume because Codex has never received their input.
                continue
            if run.status not in _TERMINAL_RUN_STATES:
                preceding_events = (
                    (
                        EventDraft(
                            scope="thread",
                            thread_id=run.thread_id,
                            event_type="run.queue_cleared",
                            payload={"run_id": run.run_id, "reason": reason},
                        ),
                    )
                    if was_queued
                    else ()
                )
                self._terminalize_locked(
                    run,
                    "cancelled" if run.status == "cancelling" else "interrupted",
                    (
                        "The Codex turn was cancelled."
                        if run.status == "cancelling"
                        else "The Codex runtime restarted before the turn completed."
                    ),
                    preceding_events=preceding_events,
                )
        self._persist_locked()

    def _handle_turn_completed_locked(
        self,
        run: RuntimeRunState,
        turn: object,
    ) -> None:
        if not isinstance(turn, dict):
            return
        status = turn.get("status")
        if status == "completed":
            self._terminalize_locked(run, "completed", None)
        elif status == "interrupted":
            terminal = "cancelled" if run.status == "cancelling" else "interrupted"
            self._terminalize_locked(run, terminal, "The Codex turn was interrupted.")
        elif status == "failed":
            info = turn.get("error")
            classification = (
                info.get("codexErrorInfo") if isinstance(info, dict) else None
            )
            self._fail_run_locked(
                run, _safe_failure(classification), detail=turn_error_detail(info)
            )

    def _unload_provider_thread(
        self, thread_id: str, generation: int, *, timeout_seconds: float,
        starting_run: RuntimeRunState | None = None,
    ) -> None:
        deadline = monotonic() + timeout_seconds
        while True:
            remaining = deadline - monotonic()
            if remaining <= 0 or generation != self.app_server.generation:
                raise RuntimeUnavailableError()
            with self._lock:
                if starting_run is not None and starting_run.status != "starting":
                    raise RuntimeUnavailableError()
            detached = self.app_server.request(
                "thread/unsubscribe", {"threadId": thread_id}, timeout_seconds=remaining,
            )
            with self._lock:
                if generation != self.app_server.generation:
                    raise RuntimeUnavailableError()
                if starting_run is not None and starting_run.status != "starting":
                    raise RuntimeUnavailableError()
            status = detached.get("status") if isinstance(detached, Mapping) else None
            if (
                not isinstance(detached, Mapping)
                or set(detached) != {"status"}
                or not isinstance(status, str)
                or status not in {"unsubscribed", "notSubscribed", "notLoaded"}
            ):
                raise RuntimeUnavailableError()
            if status == "notLoaded":
                return
            sleep(min(0.1, max(0, deadline - monotonic())))

    def _mark_assist(self, run_id: str, step: str, *, latest: bool = False, resumed: bool = False) -> None:
        timer = self._assist_timers.get(run_id)
        if timer is not None:
            timer.mark(step, latest=latest)
            timer.resumed = timer.resumed or resumed

    def _close_assist_mcp_before_release_locked(self, run: RuntimeRunState) -> None:
        """No idle Assist connection may retain a revoked public MCP binding."""

        loading = run.run_id in self._assist_loading_runs
        self._assist_loading_runs.discard(run.run_id)
        if run.generation != self.app_server.generation:
            return
        if loading:
            # A lost or invalid control response may have created a session
            # whose ID/configuration we cannot trust. Unloading an old ID is
            # insufficient: retire the whole generation before admission frees.
            self._abort_assist_generation_locked(run)
            return
        if run.codex_thread_id is None:
            return
        try:
            thread = self.storage.load_thread(run.thread_id)
        except ThreadNotFoundError:
            return
        if not thread.assist_origin or thread.assist_mcp_servers is None:
            return
        try:
            self._unload_provider_thread(
                run.codex_thread_id, run.generation,
                timeout_seconds=min(5.0, self.control_request_timeout_seconds),
            )
        except Exception:
            # The prompt lease still excludes MCP/auth mutations. Kill the
            # generation before freeing it if session shutdown is uncertain.
            self._abort_assist_generation_locked(run)

    def _abort_assist_generation_locked(self, run: RuntimeRunState) -> None:
        try:
            aborted = self.app_server.abort_generation(run.generation)
            if aborted is not True and run.generation == self.app_server.generation:
                self._fatal_error = True
                self.gate.close()
        except Exception:
            self._fatal_error = True
            self.gate.close()

    def _fail_run_locked(
        self, run: RuntimeRunState, failure: _SafeFailure, *, detail: str = ""
    ) -> None:
        """End a run as failed. ``detail`` is for the App log only."""

        self._terminalize_locked(
            run, "failed", failure.message, failure=failure, log_detail=detail
        )

    def _terminalize_locked(
        self,
        run: RuntimeRunState,
        status: str,
        message: str | None,
        *,
        failure: _SafeFailure | None = None,
        log_detail: str = "",
        preceding_events: tuple[EventDraft, ...] = (),
    ) -> None:
        if run.status in _TERMINAL_RUN_STATES:
            return
        self._mark_assist(run.run_id, "turn_completed")
        self._revoke_browser_turn_locked(run.run_id)
        self._close_assist_mcp_before_release_locked(run)
        self._mark_assist(run.run_id, "unloaded")
        was_budget_unconfirmed = run.budget_stop_unconfirmed
        run.budget_stop_unconfirmed = False
        run.status = status  # type: ignore[assignment]
        run.prompt = None
        run.goal_context = None
        run.workspace_context = ()
        run.chat_context = ()
        run.terminal_message = message
        if run.stop_reason == "elapsed_time_limit":
            message = "The elapsed-time limit requested a stop. Partial results are retained."
            run.terminal_message = message
        run.last_activity_at = _now()
        try:
            if self._usage_unavailable or self.usage_history is None:
                raise UsageHistoryError("Usage history is unavailable.")
            self.usage_history.finish(run.run_id, status=status, finished_at=run.last_activity_at)
        except (UsageHistoryError, WorkspaceBoundaryError, OSError):
            self._usage_unavailable = True
        for outcome in self._state.request_idempotency.values():
            if outcome.run_id == run.run_id:
                outcome.run_status = run.status
        for interaction in self._state.interactions.values():
            if (
                interaction.run_id == run.run_id
                and interaction.status in _PENDING_INTERACTION_STATES
            ):
                interaction.status = (
                    "outcome_unknown"
                    if interaction.status == "responding"
                    else "expired"
                )
                interaction.display = None
                request = self._server_requests.pop(interaction.interaction_id, None)
                if request is not None:
                    self.app_server.discard_server_request(
                        request.request_id,
                        request.generation,
                    )
        event_type = {
            "completed": "run.completed",
            "cancelled": "run.cancelled",
            "interrupted": "run.interrupted",
            "failed": "run.failed",
        }[status]
        if run.client_request_id.startswith("ha-action:"):
            preceding_events = (
                *preceding_events,
                EventDraft(
                    scope="thread",
                    thread_id=run.thread_id,
                    event_type="task.result",
                    payload={
                        "task_id": run.client_request_id.removeprefix("ha-action:"),
                        "run_id": run.run_id,
                        "status": status,
                    },
                ),
            )
        payload: dict[str, object] = {"run_id": run.run_id}
        if message:
            payload["error" if status == "failed" else "message"] = message
        if status == "failed" and failure is not None:
            payload["failure_type"] = failure.failure_type
            if failure.blocked:
                payload["blocked"] = True
            if failure.auth_required:
                payload["auth_required"] = True
        run.emitted_signatures = []
        run.completed_item_ids = []
        self._compact_terminal_state_locked()
        persistence_error: RuntimeStateError | None = None
        # Persist auth rejection before the terminal event and before releasing
        # the lease. A restart between the two writes must remain auth-blocked.
        auth_projection_failed = False
        if (
            failure is not None
            and failure.auth_required
            and run.generation is not None
            and self._auth_failure_listener is not None
        ):
            try:
                self._auth_failure_listener(run.generation)
            except Exception:
                auth_projection_failed = True
                self._fatal_error = True
        with self.storage._thread_mutation_lock:
            projection = self._thread_projection_record_locked(run)
            projection_payloads = (
                (
                    (
                        f"threads/{projection.thread_id}.json",
                        projection.model_dump(mode="json"),
                    ),
                )
                if projection is not None
                else ()
            )
            try:
                # Runtime ownership, the terminal UI projection, and the
                # public event recover as one operation after a crash.
                self._emit_once_locked(
                    run,
                    event_type,
                    payload,
                    preceding_events=preceding_events,
                    state_payloads=projection_payloads,
                )
            except RuntimeStateError as exc:
                persistence_error = exc
        timer = self._assist_timers.pop(run.run_id, None)
        if timer is not None:
            timer.mark("completed")
        # Capacity becomes observable as free before the terminal thread
        # projection is published. Consumers must never see a terminal run
        # while the global gate still counts it as active.
        lease = self._leases.pop(run.run_id, None)
        if lease is not None:
            lease.release()
        self._schedule_terminal_home_assistant_artifact_reconciliation_locked(
            run.thread_id
        )
        event = self._completion_events.pop(run.run_id, None)
        if event is not None:
            event.set()
        if timer is not None:
            # Best-effort and non-blocking: queued only after cleanup is signalled.
            timer.report(status)
        if status == "failed":
            started_at = _parse_time(run.started_at)
            report_run_failure(
                stage=(
                    "Codex was working"
                    if run.codex_turn_id
                    else "sending the prompt to Codex"
                    if run.turn_start_dispatched
                    else "starting Codex for the chat"
                ),
                elapsed_seconds=(
                    (datetime.now(UTC) - started_at).total_seconds()
                    if started_at is not None
                    else None
                ),
                failure_type=failure.failure_type if failure is not None else "run.failed",
                detail=log_detail,
            )
        self._activity.pop(run.run_id, None)
        self._discard_pre_response_callbacks_locked(run.run_id)
        for key in [key for key in self._item_paths if key[0] == run.run_id]:
            self._item_paths.pop(key, None)
        if persistence_error is not None:
            self._fatal_error = True
            if run.generation is not None:
                self.app_server.abort_generation(run.generation)
            raise RuntimeUnavailableError() from persistence_error

        if was_budget_unconfirmed and not self._closed and not self._fatal_error and not self._budget_admission_blocked_locked():
            # Reuse the existing authority-checked recovery owner for deliberately
            # queued prompts held behind the uncertainty fence.
            self.resume_recovered_queued_runs()

        if auth_projection_failed:
            raise RuntimeUnavailableError()

        if status == "failed" and failure is not None and failure.blocked:
            try:
                self.storage.mark_limits_blocked(failure.message)
            except Exception:
                # A secondary limits projection must not erase the durable
                # terminal turn result or turn an account-limit response into
                # a raw storage error.
                pass

        if self._run_terminal_listener is not None:
            try:
                self._run_terminal_listener(
                    run.run_id,
                    status,
                    run.client_request_id,
                    run.unattended,
                )
            except Exception:
                # Automation bookkeeping must never compromise the canonical
                # runtime terminal transition or expose its private failure.
                pass

    def _schedule_terminal_home_assistant_artifact_reconciliation_locked(
        self,
        thread_id: str,
    ) -> None:
        if (
            self._closed
            or self.storage.runtime_profile is not RuntimeProfile.HOME_ASSISTANT
        ):
            return
        self._pending_artifact_reconciliations[thread_id] = (
            self._pending_artifact_reconciliations.get(thread_id, 0) + 1
        )
        if self._artifact_reconciliation_worker is not None:
            return
        worker = Thread(
            target=self._reconcile_terminal_home_assistant_artifacts,
            name="CodexArtifactReconcile",
            daemon=True,
        )
        self._artifact_reconciliation_worker = worker
        self._workers.add(worker)
        worker.start()

    def _reconcile_terminal_home_assistant_artifacts(self) -> None:
        """Persist terminal workspace outputs without changing run outcome."""
        try:
            # The caller holds this lock while terminalizing.  Cross this
            # barrier before scanning so up to 20,000 workspace entries never
            # stall prompt admission or notification handling.
            with self._lock:
                if self._closed:
                    self._pending_artifact_reconciliations.clear()
                    self._artifact_reconciliation_worker = None
                    self._workers.discard(current_thread())
                    return
            while True:
                with self._lock:
                    if self._closed:
                        self._pending_artifact_reconciliations.clear()
                        self._artifact_reconciliation_worker = None
                        self._workers.discard(current_thread())
                        return
                    try:
                        thread_id, revision = next(
                            iter(self._pending_artifact_reconciliations.items())
                        )
                    except StopIteration:
                        self._artifact_reconciliation_worker = None
                        self._workers.discard(current_thread())
                        return
                try:
                    self.storage.sync_thread_artifacts(thread_id)
                except (
                    ThreadNotFoundError,
                    WorkspaceBoundaryError,
                    ResourceLimitError,
                    OSError,
                ):
                    # The terminal event and lease release have already
                    # committed. A later artifact-list retry safely reconciles
                    # transient storage contention without turning a
                    # successful chat into a runtime connection failure.
                    pass
                with self._lock:
                    if (
                        self._pending_artifact_reconciliations.get(thread_id)
                        == revision
                    ):
                        self._pending_artifact_reconciliations.pop(thread_id, None)
        finally:
            with self._lock:
                if self._artifact_reconciliation_worker is current_thread():
                    self._artifact_reconciliation_worker = None
                self._workers.discard(current_thread())

    def _thread_projection_record_locked(
        self,
        run: RuntimeRunState,
    ) -> ThreadRecord | None:
        if run.status == "queued" or run.status in _TERMINAL_RUN_STATES:
            active_run = self._active_run_for_thread_locked(run.thread_id)
            if active_run is not None and active_run.run_id != run.run_id:
                run = active_run
        try:
            record = self.storage.load_thread(run.thread_id)
        except (ThreadNotFoundError, WorkspaceBoundaryError):
            return None
        if record.codex_thread_id != run.codex_thread_id:
            record.context_usage = None
        record.codex_thread_id = run.codex_thread_id
        record.collaboration_mode = run.collaboration_mode
        record.active_turn_id = (
            run.codex_turn_id if run.status not in _TERMINAL_RUN_STATES else None
        )
        record.pending_prompts = []
        if run.status == "queued":
            record.status = "queued"
            record.active_run_id = None
        elif run.status in {"starting", "running", "cancelling"}:
            record.status = "running"
            record.active_run_id = run.run_id
        elif run.status in {"failed", "interrupted"}:
            record.status = "error"
            record.active_run_id = None
            record.last_error = run.terminal_message or "The Codex turn failed."
        else:
            record.status = "idle"
            record.active_run_id = None
            record.last_error = None
        return record

    def _set_thread_projection_locked(self, run: RuntimeRunState) -> None:
        record = self._thread_projection_record_locked(run)
        if record is None:
            return
        self.storage.save_thread(record)

    def _emit_once_locked(
        self,
        run: RuntimeRunState,
        event_type: str,
        payload: dict[str, object],
        *,
        source: object | None = None,
        deduplicate: bool = True,
        preceding_events: tuple[EventDraft, ...] = (),
        state_payloads: tuple[tuple[str, dict[str, object]], ...] = (),
    ) -> None:
        signature: str | None = None
        if deduplicate:
            signature_payload = source if source is not None else payload
            signature = hashlib.sha256(
                json.dumps(
                    [event_type, signature_payload],
                    sort_keys=True,
                    default=str,
                    separators=(",", ":"),
                ).encode("utf-8")
            ).hexdigest()
            if signature in run.emitted_signatures:
                return
            run.emitted_signatures.append(signature)
            if len(run.emitted_signatures) > 2048:
                del run.emitted_signatures[: len(run.emitted_signatures) - 2048]
        try:
            self._persist_locked(
                events=(
                    *preceding_events,
                    EventDraft(
                        scope="thread",
                        thread_id=run.thread_id,
                        event_type=event_type,
                        payload=payload,
                    ),
                ),
                state_payloads=state_payloads,
            )
        except BaseException:
            if signature is not None and signature in run.emitted_signatures:
                run.emitted_signatures.remove(signature)
            raise

    def _emit_safe_patch_locked(
        self,
        run: RuntimeRunState,
        params: dict[str, Any],
    ) -> None:
        changes = params.get("changes")
        if not isinstance(changes, list) or len(changes) > 256:
            return
        workspace = self.storage.resolve_workspace_path(run.workspace_path)
        safe = []
        for change in changes:
            if not isinstance(change, dict):
                return
            path = normalize_workspace_path(change.get("path"), workspace)
            diff = bounded_raw_text(change.get("diff"), 64 * 1024)
            kind = change.get("kind")
            kind_type = kind.get("type") if isinstance(kind, dict) else None
            if (
                path is None
                or diff is None
                or kind_type
                not in {
                    "add",
                    "delete",
                    "update",
                }
            ):
                return
            safe_change: dict[str, object] = {
                "path": path,
                "diff": diff,
                "kind": kind_type,
            }
            move_path = kind.get("move_path") if isinstance(kind, dict) else None
            if move_path is not None:
                normalized_move = normalize_workspace_path(move_path, workspace)
                if normalized_move is None:
                    return
                safe_change["move_path"] = normalized_move
            safe.append(safe_change)
        item_id = params.get("itemId")
        if isinstance(item_id, str):
            approval_paths: list[str] = []
            for change in safe:
                for field in ("path", "move_path"):
                    path = change.get(field)
                    if isinstance(path, str) and path not in approval_paths:
                        approval_paths.append(path)
            self._item_paths[(run.run_id, item_id)] = approval_paths
        payloads = _partition_patch_payloads(
            run_id=run.run_id,
            changes=safe,
            maximum_bytes=self.limits.max_event_payload_bytes,
        )
        if not payloads:
            return
        signature = hashlib.sha256(
            json.dumps(
                ["patch.updated", params],
                sort_keys=True,
                default=str,
                separators=(",", ":"),
            ).encode("utf-8")
        ).hexdigest()
        if signature in run.emitted_signatures:
            return
        run.emitted_signatures.append(signature)
        try:
            self._persist_locked(
                events=tuple(
                    EventDraft(
                        scope="thread",
                        thread_id=run.thread_id,
                        event_type="patch.updated",
                        payload=payload,
                    )
                    for payload in payloads
                )
            )
        except BaseException:
            if signature in run.emitted_signatures:
                run.emitted_signatures.remove(signature)
            raise
        if len(run.emitted_signatures) > 2048:
            del run.emitted_signatures[: len(run.emitted_signatures) - 2048]

    def _emit_safe_item_locked(
        self,
        run: RuntimeRunState,
        method: str,
        params: dict[str, Any],
    ) -> None:
        item = params.get("item")
        if not isinstance(item, dict):
            return
        item_id = item.get("id")
        item_type = item.get("type")
        if not isinstance(item_id, str) or not isinstance(item_type, str):
            return
        if method == "item/completed" and item_id in run.completed_item_ids:
            return
        payload: dict[str, object] = {
            "run_id": run.run_id,
            "item_id": item_id,
            "item_type": item_type,
        }
        payload.update(_safe_item_activity_metadata(item))
        if item_type == "agentMessage":
            text = bounded_raw_text(
                item.get("text"), self.limits.max_event_payload_bytes // 2
            )
            if text is not None:
                payload["role"] = "assistant"
                payload["text"] = text
        if method == "item/completed":
            if len(run.completed_item_ids) >= 4096:
                del run.completed_item_ids[0]
            run.completed_item_ids.append(item_id)
        if method == "item/started":
            event_type = "item.started"
        elif item_type == "agentMessage":
            event_type = "message.completed"
            # A turn may send interim messages before tools; time the last one.
            self._mark_assist(run.run_id, "answer", latest=True)
        else:
            event_type = "item.completed"
        self._emit_once_locked(
            run,
            event_type,
            payload,
            source=payload,
        )

    def _emit_interaction_resolved_locked(
        self,
        interaction: RuntimeInteractionState,
    ) -> None:
        self._persist_locked(
            events=(
                EventDraft(
                    scope="thread",
                    thread_id=interaction.thread_id,
                    event_type="interaction.resolved",
                    payload={
                        "interaction_id": interaction.interaction_id,
                        "status": interaction.status,
                    },
                ),
            )
        )

    def _turn_input(
        self,
        run: RuntimeRunState,
    ) -> list[dict[str, object]]:
        if run.prompt is None:
            raise RuntimeStateError("The queued Codex prompt is unavailable.")
        attachments = self._revalidate_run_workspace_context(run)
        chat_attachments = capture_chat_context(self.storage, run.thread_id, tuple(reference_of(item) for item in run.chat_context))
        if chat_attachments != run.chat_context:
            raise ChatContextError("changed")
        prompt = _context_prompt(run.prompt, attachments, chat_attachments)
        if run.goal_context is not None:
            goals = getattr(self.storage, "goals", None)
            if goals is None:
                raise GoalSnapshotStale("Goal ownership is unavailable.")
            goals.validate_snapshot(run.thread_id, run.goal_context)
            prompt += goal_context_text(run.goal_context)
        return self._prompt_input(prompt, run.web_search)

    def _capture_workspace_context(
        self,
        thread: ThreadRecord,
        references: tuple[WorkspaceContextReference, ...],
    ) -> tuple[WorkspaceContextAttachment, ...]:
        if not references:
            return ()
        boundary = getattr(self.storage, "workspace_boundary", None)
        if not isinstance(boundary, WorkspaceBoundary):
            raise RuntimeWorkspaceContextStaleError()
        try:
            return capture_workspace_context(
                boundary, thread.workspace_path, references
            )
        except WorkspaceContextStaleError:
            raise RuntimeWorkspaceContextStaleError() from None
        except WorkspaceContextLimitError:
            raise RuntimeWorkspaceContextLimitError() from None

    def _revalidate_run_workspace_context(
        self,
        run: RuntimeRunState,
    ) -> tuple[WorkspaceContextAttachment, ...]:
        if not run.workspace_context:
            return ()
        try:
            thread = self.storage.get_thread(run.thread_id)
        except ThreadNotFoundError:
            raise RuntimeWorkspaceContextStaleError() from None
        if thread.workspace_path != run.workspace_path:
            raise RuntimeWorkspaceContextStaleError()
        references = tuple(
            WorkspaceContextReference(
                path=item.path,
                start_line=item.start_line,
                end_line=item.end_line,
                content_revision=item.content_revision,
            )
            for item in run.workspace_context
        )
        return self._capture_workspace_context(thread, references)

    @staticmethod
    def _prompt_input(
        prompt: str,
        web_search: Literal["live", "disabled"] | None,
    ) -> list[dict[str, object]]:
        inputs: list[dict[str, object]] = []
        if web_search == "live":
            inputs.append({"type": "text", "text": _LIVE_WEB_SEARCH_GUIDANCE})
        inputs.append({"type": "text", "text": prompt})
        return inputs

    def _correlated_run_locked(
        self,
        generation: int,
        codex_thread_id: object,
        turn_id: object,
    ) -> RuntimeRunState | None:
        if not isinstance(codex_thread_id, str):
            return None
        for run in self._state.runs.values():
            if run.status in _TERMINAL_RUN_STATES:
                continue
            if run.generation != generation or run.codex_thread_id != codex_thread_id:
                continue
            if isinstance(turn_id, str) and run.codex_turn_id == turn_id:
                return run
        return None

    def _active_run_for_thread_locked(self, thread_id: str) -> RuntimeRunState | None:
        return next(
            (
                run
                for run in self._state.runs.values()
                if run.thread_id == thread_id
                and run.status in {"starting", "running", "cancelling"}
            ),
            None,
        )

    def _assert_threads_deletable_locked(self, thread_ids: set[str]) -> None:
        if not thread_ids:
            return
        has_owned_run = any(
            run.thread_id in thread_ids and run.status not in _TERMINAL_RUN_STATES
            for run in self._state.runs.values()
        )
        has_pending_interaction = any(
            interaction.thread_id in thread_ids
            and interaction.status in _PENDING_INTERACTION_STATES
            for interaction in self._state.interactions.values()
        )
        has_inflight_publication = any(
            self._inflight_publications.get(thread_id, 0) > 0
            for thread_id in thread_ids
        )
        if has_owned_run or has_pending_interaction or has_inflight_publication:
            raise RuntimeThreadBusyError()

    def _begin_publication_locked(self, thread_id: str) -> None:
        self._inflight_publications[thread_id] = (
            self._inflight_publications.get(thread_id, 0) + 1
        )

    def _finish_publication_locked(self, thread_id: str) -> None:
        owners = self._inflight_publications.get(thread_id, 0)
        if owners <= 1:
            self._inflight_publications.pop(thread_id, None)
        else:
            self._inflight_publications[thread_id] = owners - 1

    def _purge_threads_locked(self, thread_ids: set[str]) -> None:
        if not thread_ids:
            return
        try:
            self.child_agents.purge(thread_ids)
        except ChildAgentError:
            # Do not claim a chat deletion removed unreadable private history.
            raise RuntimeUnavailableError() from None
        run_ids = {
            run_id
            for run_id, run in self._state.runs.items()
            if run.thread_id in thread_ids
        }
        interaction_ids = {
            interaction_id
            for interaction_id, interaction in self._state.interactions.items()
            if interaction.thread_id in thread_ids or interaction.run_id in run_ids
        }
        request_ids = {
            request_id
            for request_id, outcome in self._state.request_idempotency.items()
            if outcome.thread_id in thread_ids or outcome.run_id in run_ids
        }
        if not run_ids and not interaction_ids and not request_ids:
            return

        self._state.runs = {
            run_id: run
            for run_id, run in self._state.runs.items()
            if run_id not in run_ids
        }
        self._state.interactions = {
            interaction_id: interaction
            for interaction_id, interaction in self._state.interactions.items()
            if interaction_id not in interaction_ids
        }
        self._state.request_idempotency = {
            request_id: outcome
            for request_id, outcome in self._state.request_idempotency.items()
            if request_id not in request_ids
        }
        for run_id in run_ids:
            self._revoke_browser_turn_locked(run_id)
            self._leases.pop(run_id, None)
            self._completion_events.pop(run_id, None)
            self._activity.pop(run_id, None)
            self._discard_pre_response_callbacks_locked(run_id)
        for interaction_id in interaction_ids:
            self._server_requests.pop(interaction_id, None)
        self._item_paths = {
            key: paths
            for key, paths in self._item_paths.items()
            if key[0] not in run_ids
        }
        # Persist private history removal before deleting public metadata. A
        # failed checkpoint enters the broker's fatal state and leaves the chat
        # intact; cross-file atomicity is owned by the durable journal task.
        self._persist_locked()

    def _find_cancellable_run_locked(
        self,
        thread_id: str,
        run_id: str | None,
    ) -> RuntimeRunState | None:
        candidates = [
            run
            for run in self._state.runs.values()
            if run.thread_id == thread_id and run.status not in _TERMINAL_RUN_STATES
        ]
        if run_id is not None:
            candidates = [run for run in candidates if run.run_id == run_id]
        return next(
            (run for run in reversed(candidates) if run.status != "queued"),
            candidates[-1] if candidates else None,
        )

    def _expire_run_interactions_locked(
        self,
        run: RuntimeRunState,
    ) -> tuple[EventDraft, ...]:
        events: list[EventDraft] = []
        for interaction in self._state.interactions.values():
            if (
                interaction.run_id != run.run_id
                or interaction.status not in _PENDING_INTERACTION_STATES
            ):
                continue
            request = self._server_requests.pop(interaction.interaction_id, None)
            if request is not None:
                self.app_server.discard_server_request(
                    request.request_id,
                    request.generation,
                )
            interaction.status = (
                "outcome_unknown" if interaction.status == "responding" else "expired"
            )
            interaction.display = None
            events.append(
                EventDraft(
                    scope="thread",
                    thread_id=interaction.thread_id,
                    event_type=(
                        "interaction.outcome_unknown"
                        if interaction.status == "outcome_unknown"
                        else "interaction.expired"
                    ),
                    payload={
                        "interaction_id": interaction.interaction_id,
                        "reason": "turn cancelling",
                    },
                )
            )
        return tuple(events)

    def _clear_queued_locked(self, reason: str) -> None:
        queued = [run for run in self._state.runs.values() if run.status == "queued"]
        for run in queued:
            lease = self._leases.get(run.run_id)
            if lease is not None:
                lease.cancel()
            self._terminalize_locked(
                run,
                "interrupted",
                "The Codex runtime restarted before the queued turn began.",
                preceding_events=(
                    EventDraft(
                        scope="thread",
                        thread_id=run.thread_id,
                        event_type="run.queue_cleared",
                        payload={"run_id": run.run_id, "reason": reason},
                    ),
                ),
            )

    def _cancel_queued_for_thread_locked(
        self,
        thread_id: str,
        *,
        except_run_id: str,
    ) -> None:
        queued = [
            candidate
            for candidate in self._state.runs.values()
            if candidate.thread_id == thread_id
            and candidate.run_id != except_run_id
            and candidate.status == "queued"
        ]
        for candidate in queued:
            lease = self._leases.get(candidate.run_id)
            if lease is not None:
                lease.cancel()
            self._terminalize_locked(
                candidate,
                "cancelled",
                "The queued follow-up was cleared when the turn was cancelled.",
            )

    def _expire_all_interactions_locked(
        self, *, reason: str = "runtime stopped"
    ) -> None:
        events: list[EventDraft] = []
        for interaction in self._state.interactions.values():
            if interaction.status not in _PENDING_INTERACTION_STATES:
                continue
            interaction.status = (
                "outcome_unknown" if interaction.status == "responding" else "expired"
            )
            interaction.display = None
            request = self._server_requests.pop(interaction.interaction_id, None)
            if request is not None:
                self.app_server.discard_server_request(
                    request.request_id,
                    request.generation,
                )
            events.append(
                EventDraft(
                    scope="thread",
                    thread_id=interaction.thread_id,
                    event_type=(
                        "interaction.outcome_unknown"
                        if interaction.status == "outcome_unknown"
                        else "interaction.expired"
                    ),
                    payload={
                        "interaction_id": interaction.interaction_id,
                        "reason": reason,
                    },
                )
            )
        if events:
            self._compact_terminal_state_locked()
            self._persist_locked(events=tuple(events))

    def _expire_due_interactions_locked(self) -> None:
        now = datetime.now(UTC)
        changed = False
        affected_runs: set[str] = set()
        affected_mcp_runs: set[str] = set()
        affected_generations: set[int] = set()
        events: list[EventDraft] = []
        for interaction in self._state.interactions.values():
            if interaction.status not in _PENDING_INTERACTION_STATES:
                continue
            expires_at = _parse_time(interaction.expires_at)
            server_removed = (
                interaction.kind in {"mcp_form", "mcp_url"}
                and (
                    self._mcp_manager is None
                    or interaction.mcp_server_name is None
                    or not self._mcp_manager.is_active_server(interaction.mcp_server_name)
                )
            )
            if not server_removed and (expires_at is None or expires_at > now):
                continue
            request = self._server_requests.pop(interaction.interaction_id, None)
            if request is not None:
                if (
                    not interaction.is_blocking
                    and interaction.kind == "user_input"
                    and interaction.status == "pending"
                ):
                    # Optional input expires without aborting this or another
                    # turn. Empty answers let the native tool continue; they
                    # are not an inferred selection or approval.
                    try:
                        self.app_server.respond(request, result=_empty_answers(request.params))
                    except Exception:
                        self.app_server.discard_server_request(
                            request.request_id, request.generation,
                        )
                else:
                    self.app_server.discard_server_request(
                        request.request_id,
                        request.generation,
                    )
            interaction.status = (
                "outcome_unknown" if interaction.status == "responding" else "expired"
            )
            interaction.display = None
            if interaction.is_blocking:
                affected_runs.add(interaction.run_id)
                if interaction.kind in {"mcp_form", "mcp_url"}:
                    affected_mcp_runs.add(interaction.run_id)
                affected_generations.add(interaction.generation)
            events.append(
                EventDraft(
                    scope="thread",
                    thread_id=interaction.thread_id,
                    event_type=(
                        "interaction.outcome_unknown"
                        if interaction.status == "outcome_unknown"
                        else "interaction.expired"
                    ),
                    payload={"interaction_id": interaction.interaction_id},
                )
            )
            changed = True
        if changed:
            self._compact_terminal_state_locked()
            self._persist_locked(events=tuple(events))
            for generation in affected_generations:
                self.app_server.abort_generation(generation)
            if affected_generations:
                self._clear_queued_locked("interaction timeout aborted the app-server")
            for run_id in affected_runs:
                run = self._state.runs.get(run_id)
                if run is not None and run.status not in _TERMINAL_RUN_STATES:
                    self._fail_run_locked(
                        run,
                        _BRIDGE_FAILURES[
                            "mcp_question_ended"
                            if run_id in affected_mcp_runs
                            else "question_expired"
                        ],
                    )

    def cancel_mcp_interactions(self) -> None:
        """End questions for a changed account without retaining their answers."""

        with self._lock:
            now = _now()
            for interaction in self._state.interactions.values():
                if interaction.kind in {"mcp_form", "mcp_url"} and interaction.status == "pending":
                    interaction.expires_at = now
            self._expire_due_interactions_locked()

    def _mark_run_cancelling_for_interaction_locked(
        self,
        interaction: RuntimeInteractionState,
    ) -> None:
        run = self._state.runs.get(interaction.run_id)
        if run is None or run.status in _TERMINAL_RUN_STATES:
            return
        self._cancel_queued_for_thread_locked(run.thread_id, except_run_id=run.run_id)
        run.status = "cancelling"
        if run.cancellation_requested_at is None:
            run.cancellation_requested_at = _now()
        interaction_events = self._expire_run_interactions_locked(run)
        self._persist_locked(events=interaction_events)
        self._set_thread_projection_locked(run)

    def _spawn_worker_locked(self, run_id: str) -> None:
        worker = Thread(
            target=self._run_worker,
            args=(run_id,),
            name=f"CodexRuntime-{run_id[-8:]}",
            daemon=True,
        )
        self._workers.add(worker)
        worker.start()

    def _rollback_submission_locked(
        self,
        run: RuntimeRunState,
        lease: RuntimeLease,
    ) -> None:
        self._state.runs.pop(run.run_id, None)
        outcome = self._state.request_idempotency.get(run.client_request_id)
        if outcome is not None and outcome.run_id == run.run_id:
            self._state.request_idempotency.pop(run.client_request_id, None)
        self._leases.pop(run.run_id, None)
        self._completion_events.pop(run.run_id, None)
        if lease.state == "queued":
            lease.cancel()
        else:
            lease.release()
        try:
            self._persist_locked()
        except RuntimeStateError:
            pass
        try:
            record = self.storage.load_thread(run.thread_id)
            if record.active_run_id == run.run_id or record.status == "queued":
                record.active_run_id = None
                record.active_turn_id = None
                record.status = "idle"
                record.last_error = None
                self.storage.save_thread(record)
        except (ThreadNotFoundError, WorkspaceBoundaryError, OSError):
            pass

    def _ensure_request_capacity_locked(
        self,
        *,
        reserved_request_id: str | None = None,
    ) -> None:
        pending = len(self._pending_prompt_admissions)
        if (
            reserved_request_id is not None
            and self._pending_prompt_admissions.get(reserved_request_id) is not None
        ):
            pending -= 1
        if (
            len(self._state.request_idempotency) + pending
            < _MAX_REQUEST_OUTCOMES
        ):
            return
        missing_threads: set[str] = set()
        for thread_id in {
            outcome.thread_id for outcome in self._state.request_idempotency.values()
        }:
            try:
                self.storage.load_thread(thread_id)
            except ThreadNotFoundError:
                missing_threads.add(thread_id)
        if missing_threads:
            self._state.request_idempotency = {
                request_id: outcome
                for request_id, outcome in self._state.request_idempotency.items()
                if outcome.thread_id not in missing_threads
            }
            self._state.runs = {
                run_id: run
                for run_id, run in self._state.runs.items()
                if run.thread_id not in missing_threads
            }
            self._state.interactions = {
                interaction_id: interaction
                for interaction_id, interaction in self._state.interactions.items()
                if interaction.thread_id not in missing_threads
            }
            self._persist_locked()
        if (
            len(self._state.request_idempotency) + pending
            >= _MAX_REQUEST_OUTCOMES
        ):
            raise RuntimeStateCapacityError()

    def _compact_terminal_state_locked(self) -> None:
        terminal_runs = sorted(
            (
                run
                for run in self._state.runs.values()
                if run.status in _TERMINAL_RUN_STATES
            ),
            key=lambda run: (run.created_at, run.run_id),
            reverse=True,
        )
        retained_run_ids = {run.run_id for run in terminal_runs[:_MAX_TERMINAL_RUNS]}
        self._state.runs = {
            run_id: run
            for run_id, run in self._state.runs.items()
            if run.status not in _TERMINAL_RUN_STATES or run_id in retained_run_ids
        }
        terminal_interactions = sorted(
            (
                interaction
                for interaction in self._state.interactions.values()
                if interaction.status not in _PENDING_INTERACTION_STATES
            ),
            key=lambda interaction: (
                interaction.created_at,
                interaction.interaction_id,
            ),
            reverse=True,
        )
        retained_interaction_ids = {
            interaction.interaction_id
            for interaction in terminal_interactions[:_MAX_TERMINAL_INTERACTIONS]
        }
        self._state.interactions = {
            interaction_id: interaction
            for interaction_id, interaction in self._state.interactions.items()
            if interaction.status in _PENDING_INTERACTION_STATES
            or interaction_id in retained_interaction_ids
        }

    def _repair_thread_projections_after_state_reset_locked(self) -> None:
        for view in self.storage.list_threads(include_archived=True):
            if view.status not in {"queued", "running"}:
                continue
            record = self.storage.load_thread(view.thread_id)
            record.status = "error"
            record.active_run_id = None
            record.active_turn_id = None
            record.pending_prompts = []
            record.last_error = (
                "Codex runtime ownership was reset after an invalid checkpoint."
            )
            self.storage._save_thread_with_events(
                record,
                EventDraft(
                    scope="thread",
                    thread_id=record.thread_id,
                    event_type="runtime.state_recovered",
                    payload={"reason": "invalid private runtime checkpoint"},
                ),
            )
        self._recovered_corrupt_state = False

    def _repair_orphaned_thread_projections_locked(self) -> None:
        """Clear stale busy thread state without disturbing owned runtime work.

        Thread records are a public projection of the private runtime
        checkpoint.  A checkpoint can legitimately be absent after an
        interrupted first write, so startup must not leave its old projection
        permanently busy merely because there was no corrupt file to
        quarantine.  Conversely, never clear a projection belonging to a
        non-terminal run the in-memory checkpoint still owns.
        """
        owned_projections = {
            run.thread_id: (
                "queued" if run.status == "queued" else "running",
                None if run.status == "queued" else run.run_id,
                run.codex_turn_id,
                run.codex_thread_id,
            )
            for run in self._state.runs.values()
            if run.status not in _TERMINAL_RUN_STATES
        }
        self.storage.recover_orphaned_runtime_projections(
            owned_projections=owned_projections,
        )

    def _persist_locked(
        self,
        *,
        events: tuple[EventDraft, ...] = (),
        state_payloads: tuple[tuple[str, dict[str, object]], ...] = (),
    ) -> tuple[StoredEventRecord, ...]:
        self._state.revision += 1
        try:
            if events or state_payloads:
                additional_writes = tuple(
                    OutboxWrite(
                        relative_path=relative_path,
                        state_revision=(
                            self.storage.durable_outbox.next_state_revision(
                                relative_path
                            )
                        ),
                        state_payload=payload,
                    )
                    for relative_path, payload in state_payloads
                )
                if additional_writes:
                    return self._store.save_with_events(
                        self._state,
                        events=events,
                        additional_writes=additional_writes,
                    )
                return self._store.save_with_events(self._state, events=events)
            self._store.save(self._state)
            return ()
        except (
            DurableOperationTooLargeError,
            EventPayloadTooLargeError,
            EventStoreAdmissionError,
        ):
            # These failures occur before the outbox can replace canonical
            # state. Keep the broker available and let the public resource
            # handler report a safe 413/507 response.
            self._state.revision -= 1
            raise
        except EventStoreError:
            self._enter_fatal_state_locked()
            raise RuntimeStateError(
                "The private Codex runtime state could not be saved."
            ) from None
        except RuntimeStateError:
            self._enter_fatal_state_locked()
            raise

    def _enter_fatal_state_locked(self) -> None:
        if self._fatal_error:
            return
        self._fatal_error = True
        # A persistence failure makes native session ownership uncertain. Stop
        # all admissions before teardown, including MCP/auth configuration.
        self.gate.close()
        generations = {
            run.generation for run in self._state.runs.values()
            if run.status not in _TERMINAL_RUN_STATES and run.generation is not None
        }
        for generation in generations:
            try:
                self.app_server.abort_generation(generation)
            except Exception:
                # The closed gate remains the boundary if teardown is uncertain.
                pass
        self._assist_loading_runs.clear()
        self._assist_timers.clear()
        for admission in tuple(self._pending_prompt_admissions.values()):
            self._release_prompt_admission_locked(admission)
        for run_id in tuple(self._pre_response_callbacks):
            self._discard_pre_response_callbacks_locked(run_id)
        self._pre_response_request_owners.clear()
        self._callback_replays_in_progress.clear()
        for interaction in self._state.interactions.values():
            if interaction.status not in _PENDING_INTERACTION_STATES:
                continue
            interaction.status = (
                "outcome_unknown" if interaction.status == "responding" else "expired"
            )
            interaction.display = None
        for interaction_id, request in tuple(self._server_requests.items()):
            try:
                self.app_server.discard_server_request(
                    request.request_id,
                    request.generation,
                )
            except Exception:
                pass
            self._server_requests.pop(interaction_id, None)
        for run in self._state.runs.values():
            if run.status in _TERMINAL_RUN_STATES:
                continue
            self._revoke_browser_turn_locked(run.run_id)
            run.status = "interrupted"
            run.prompt = None
            run.goal_context = None
            run.terminal_message = "The private Codex runtime state is unavailable."
            run.last_activity_at = _now()
            lease = self._leases.pop(run.run_id, None)
            if lease is not None:
                if lease.state == "queued":
                    lease.cancel()
                else:
                    lease.release()
            event = self._completion_events.pop(run.run_id, None)
            if event is not None:
                event.set()
            self._activity.pop(run.run_id, None)
            for outcome in self._state.request_idempotency.values():
                if outcome.run_id == run.run_id:
                    outcome.run_status = "interrupted"
            try:
                self._set_thread_projection_locked(run)
            except (OSError, ValueError):
                pass

    def _budget_admission_blocked_locked(self) -> bool:
        return any(row.budget_stop_unconfirmed for row in self._state.runs.values()
                   if row.status not in _TERMINAL_RUN_STATES)

    def _require_started_locked(self) -> None:
        if self._closed:
            raise RuntimeClosedError()
        if not self._started or self._fatal_error or self._budget_admission_blocked_locked():
            raise RuntimeUnavailableError()

    def runtime_snapshot(self) -> RuntimeGateSnapshot:
        return self.gate.snapshot()


def _public_interaction(
    interaction: RuntimeInteractionState,
    *,
    authorization_url: str | None = None,
) -> PendingInteractionRecord:
    if interaction.display is None:
        raise InteractionStaleError()
    return PendingInteractionRecord(
        interaction_id=interaction.interaction_id,
        kind=interaction.kind,
        thread_id=interaction.thread_id,
        event_id=interaction.event_id,
        is_blocking=interaction.is_blocking,
        expires_at=interaction.expires_at,
        display=interaction.display,
        authorization_url=authorization_url,
        allowed_actions=interaction.allowed_actions,
    )


def _interaction_result(
    interaction: RuntimeInteractionState,
    request_id: str,
) -> InteractionResultRecord:
    if interaction.status not in {"accepted", "declined", "cancelled", "answered"}:
        raise InteractionResolvedError()
    status = cast(
        Literal["accepted", "declined", "cancelled", "answered"],
        interaction.status,
    )
    return InteractionResultRecord(
        interaction_id=interaction.interaction_id,
        thread_id=interaction.thread_id,
        status=status,
        client_request_id=request_id,
    )


def _normalize_answers(
    answers: list[dict[str, object]] | dict[str, list[str]],
    interaction: RuntimeInteractionState,
) -> dict[str, list[str]]:
    if isinstance(answers, dict):
        normalized = answers
    else:
        raw_normalized: dict[str, object] = {}
        for item in answers:
            question_id = item.get("question_id")
            values = item.get("values")
            if not isinstance(question_id, str) or question_id in raw_normalized:
                raise ValueError("question answers are invalid")
            if not isinstance(values, list):
                raise ValueError("question answers are invalid")
            raw_normalized[question_id] = values
        normalized = {}
        for question_id, values in raw_normalized.items():
            if not isinstance(values, list) or any(
                not isinstance(value, str) for value in values
            ):
                raise ValueError("question answers are invalid")
            normalized[question_id] = cast(list[str], values)
    questions = (
        {question.question_id: question for question in interaction.display.questions}
        if interaction.display is not None
        else {}
    )
    if interaction.display is not None and set(normalized) != set(questions):
        raise ValueError("question answers do not match the request")
    for question_id, values in normalized.items():
        if not isinstance(values, list) or not 1 <= len(values) <= 32:
            raise ValueError("question answers are invalid")
        if any(
            not isinstance(value, str) or not value or len(value) > 4096
            for value in values
        ):
            raise ValueError("question answers are invalid")
        question = questions.get(question_id)
        if question is None:
            continue
        if not question.multiple and len(values) != 1:
            raise ValueError("question accepts exactly one answer")
        if not question.allow_free_text:
            allowed = {option.label for option in question.options}
            if any(value not in allowed for value in values):
                raise ValueError("question answer is not an offered option")
    return normalized


def _automatic_denial(method: str, params: object) -> object:
    if method in {
        "item/commandExecution/requestApproval",
        "item/fileChange/requestApproval",
    }:
        return {"decision": "decline"}
    if method == "item/permissions/requestApproval":
        return {"permissions": {}, "scope": "turn"}
    if method == "item/tool/requestUserInput":
        return _empty_answers(params)
    return {"decision": "denied"}


def _empty_answers(params: object) -> dict[str, object]:
    questions = params.get("questions") if isinstance(params, dict) else None
    answers: dict[str, object] = {}
    if isinstance(questions, list):
        for question in questions[:3]:
            question_id = question.get("id") if isinstance(question, dict) else None
            if isinstance(question_id, str) and question_id:
                answers[question_id] = {"answers": []}
    return {"answers": answers}


def _browser_tool_call_params(
    params: object,
) -> tuple[str, str, str, str, dict[str, object], str] | None:
    return _dynamic_tool_call_params(
        params, namespace="ha_browser", tools=_BROWSER_DYNAMIC_TOOLS,
        maximum_bytes=_MAX_BROWSER_DYNAMIC_ARGUMENT_BYTES,
    )


def _dynamic_tool_call_params(
    params: object, *, namespace: str, tools: set[str] | frozenset[str], maximum_bytes: int,
) -> tuple[str, str, str, str, dict[str, object], str] | None:
    """Validate the full client-owned browser callback envelope.

    ``item/tool/call`` is intentionally not fed through the generic approval
    correlation parser: it has no item ID, and accepting optional or unknown
    envelope fields would weaken the ownership contract at the model boundary.
    """

    if (
        not isinstance(params, dict)
        or set(params) - {DYNAMIC_TOOL_RESULT_FORMAT_FIELD} != DYNAMIC_TOOL_CALL_FIELDS
    ):
        return None
    # Codex names a result format that it can also accept. Bridge tools always
    # answer with ``contentItems``, so a known value is checked and then ignored.
    if params.get(DYNAMIC_TOOL_RESULT_FORMAT_FIELD) not in (
        None,
        *DYNAMIC_TOOL_RESULT_FORMATS,
    ):
        return None
    thread_id = params.get("threadId")
    turn_id = params.get("turnId")
    call_id = params.get("callId")
    requested_namespace = params.get("namespace")
    tool = params.get("tool")
    arguments = params.get("arguments")
    identifiers = (thread_id, turn_id, call_id, tool)
    if any(
        not isinstance(value, str)
        or not value
        or value != value.strip()
        or len(value.encode("utf-8")) > 256
        for value in identifiers
    ):
        return None
    if requested_namespace != namespace or tool not in tools:
        return None
    if not isinstance(arguments, dict) or len(arguments) > 16:
        return None
    try:
        canonical_arguments = json.dumps(
            arguments,
            ensure_ascii=False,
            allow_nan=False,
            sort_keys=True,
            separators=(",", ":"),
        )
    except (TypeError, ValueError):
        return None
    if len(canonical_arguments.encode("utf-8")) > maximum_bytes:
        return None
    fingerprint = hashlib.sha256(
        f"{tool}\0{canonical_arguments}".encode("utf-8")
    ).hexdigest()
    return thread_id, turn_id, call_id, tool, dict(arguments), fingerprint


def _browser_tool_rejection() -> dict[str, object]:
    return {
        "success": False,
        "contentItems": [
            {
                "type": "inputText",
                "text": "Browser action rejected by Home Assistant policy.",
            }
        ],
    }


def _safe_browser_tool_result(value: object) -> dict[str, object]:
    """Keep a compromised helper from returning an unbounded tool payload."""

    if not isinstance(value, dict) or set(value) != {"success", "contentItems"}:
        return _browser_tool_rejection()
    success = value.get("success")
    content_items = value.get("contentItems")
    if type(success) is not bool or not isinstance(content_items, list):
        return _browser_tool_rejection()
    if not 1 <= len(content_items) <= 2:
        return _browser_tool_rejection()
    safe_items: list[dict[str, str]] = []
    for item in content_items:
        if not isinstance(item, dict):
            return _browser_tool_rejection()
        item_type = item.get("type")
        if item_type == "inputText" and set(item) == {"type", "text"}:
            text = item.get("text")
            if (
                not isinstance(text, str)
                or not text
                or len(text.encode("utf-8")) > _MAX_BROWSER_DYNAMIC_TEXT_BYTES
            ):
                return _browser_tool_rejection()
            safe_items.append({"type": "inputText", "text": text})
            continue
        if item_type == "inputImage" and set(item) == {"type", "imageUrl"}:
            image_url = item.get("imageUrl")
            if (
                not isinstance(image_url, str)
                or not image_url.startswith((
                    "data:image/png;base64,",
                    "data:image/jpeg;base64,",
                ))
            ):
                return _browser_tool_rejection()
            try:
                encoded = image_url.encode("ascii")
            except UnicodeEncodeError:
                return _browser_tool_rejection()
            if len(encoded) > _MAX_BROWSER_DYNAMIC_IMAGE_URL_BYTES:
                return _browser_tool_rejection()
            safe_items.append({"type": "inputImage", "imageUrl": image_url})
            continue
        return _browser_tool_rejection()
    return {"success": success, "contentItems": safe_items}


def _safe_failure(value: object) -> _SafeFailure:
    """Map Codex's versioned failure union onto a fixed public contract.

    Provider messages, details, HTTP codes, paths, and payload values are all
    intentionally ignored.  Codex uses both string and tagged-object variants
    for this union, so recognize only known discriminants.
    """

    other = _TURN_FAILURES["other"]
    if isinstance(value, str):
        return _TURN_FAILURES.get(value, other)
    if isinstance(value, dict):
        # `type` is retained for a safe compatibility projection of older
        # runtimes.  Current tagged unions use their sole key instead.
        for kind in (value.get("type"), *value):
            if isinstance(kind, str) and kind in _TURN_FAILURES:
                return _TURN_FAILURES[kind]
    return other


def _start_failure(error: Exception) -> _SafeFailure:
    """Name why Codex never accepted a run, without exposing the exception."""

    if isinstance(error, HostAccessError):
        return _SafeFailure(str(error), "host_access.unavailable")
    if isinstance(error, AppServerTimeoutError):
        return _START_FAILURES["timed_out"]
    if isinstance(error, AppServerRemoteError):
        return _START_FAILURES["rejected"]
    if isinstance(error, RuntimeProtocolMismatchError):
        return _START_FAILURES["unexpected_settings"]
    if isinstance(error, (CodexAppServerError, RuntimeUnavailableError)):
        return _START_FAILURES["unavailable"]
    return _START_FAILURES["failed"]


def _fingerprint(value: object) -> str:
    return runtime_fingerprint(value)


def _context_prompt(prompt, workspace_items, chat_items):
    if not chat_items:
        return visible_prompt(prompt, workspace_items)
    return append_chat_context(prompt, chat_items, workspace_items=workspace_items)


def _context_fingerprint(prompt, workspace_references, chat_references, max_duration_seconds=None):
    if not chat_references:
        return _workspace_prompt_fingerprint(prompt, workspace_references, max_duration_seconds)
    return _fingerprint({"workspace_prompt": _workspace_prompt_fingerprint(prompt, workspace_references, max_duration_seconds),
                         "chat_context": [item.model_dump() for item in chat_references]})


def _workspace_prompt_fingerprint(
    prompt: str,
    references: tuple[WorkspaceContextReference, ...],
    max_duration_seconds: int | None = None,
) -> str:
    if max_duration_seconds is not None:
        return _fingerprint({
            "prompt_fingerprint": _workspace_prompt_fingerprint(prompt, references),
            "max_duration_seconds": max_duration_seconds,
        })
    if not references:
        # Preserve existing idempotency keys and recovered v1 state for regular
        # prompt submissions.
        return _fingerprint(prompt)
    return _fingerprint({
        "prompt": prompt,
        "workspace_context": [
            {
                "path": item.path,
                "start_line": item.start_line,
                "end_line": item.end_line,
                "content_revision": item.content_revision,
            }
            for item in references
        ],
    })


def _attachment_manifest(attachments: list[Any]) -> str:
    return _fingerprint(
        [
            {
                "attachment_id": attachment.attachment_id,
                "filename": attachment.filename,
                "mime_type": attachment.mime_type,
                "stored_path": attachment.stored_path,
                "relative_path": attachment.relative_path,
                "size_bytes": attachment.size_bytes,
                "sha256": attachment.sha256,
            }
            for attachment in attachments
        ]
    )


def _raw_chunks(value: object, *, max_bytes: int = 64 * 1024) -> tuple[str, ...]:
    if not isinstance(value, str):
        return ()
    encoded = value.encode("utf-8")
    if not encoded:
        return ("",)
    chunks: list[str] = []
    offset = 0
    while offset < len(encoded):
        end = min(len(encoded), offset + max_bytes)
        while end > offset:
            try:
                chunk = encoded[offset:end].decode("utf-8")
                break
            except UnicodeDecodeError:
                end -= 1
        if end == offset:
            raise RuntimeProtocolMismatchError()
        chunks.append(chunk)
        offset = end
    return tuple(chunks)


def _run_record(run: RuntimeRunState) -> RunRecord:
    return RunRecord(
        run_id=run.run_id,
        thread_id=run.thread_id,
        status=run.status,
        collaboration_mode=run.collaboration_mode,
    )


def _outcome_record(outcome: RuntimeRequestOutcome) -> RunRecord:
    return RunRecord(
        run_id=outcome.run_id,
        thread_id=outcome.thread_id,
        status=outcome.run_status,
        collaboration_mode=outcome.collaboration_mode,
    )


def _prompt(value: object) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError("prompt must not be blank")
    if len(value.encode("utf-8")) > 1024 * 1024:
        raise ValueError("prompt exceeds its limit")
    return value


def _require_message_event_capacity(
    *,
    prompt: str,
    client_request_id: str,
    maximum_bytes: int,
) -> None:
    # Reserve for the longest accepted runtime identifier and the steer marker.
    # This preflight runs before either a runtime lease or remote turn is mutated.
    payload = {
        "run_id": "r" * 128,
        "role": "user",
        "text": prompt,
        "client_request_id": client_request_id,
        "steered": True,
    }
    if _event_payload_bytes(payload) > maximum_bytes:
        raise RuntimeEventPayloadTooLargeError()


def _partition_patch_payloads(
    *,
    run_id: str,
    changes: list[dict[str, object]],
    maximum_bytes: int,
) -> tuple[dict[str, object], ...]:
    if not changes:
        payload = {"run_id": run_id, "changes": []}
        return (payload,) if _event_payload_bytes(payload) <= maximum_bytes else ()

    groups: list[list[dict[str, object]]] = []
    current: list[dict[str, object]] = []
    # Use the largest possible chunk metadata while grouping so replacing it
    # with the real values can never push a serialized event over the limit.
    reserved_metadata = {"chunk_index": 255, "chunk_count": 256}
    for change in changes:
        candidate = [*current, change]
        payload = {
            "run_id": run_id,
            "changes": candidate,
            **reserved_metadata,
        }
        if _event_payload_bytes(payload) <= maximum_bytes:
            current = candidate
            continue
        if not current:
            # A protocol update that cannot fit even one bounded change is
            # ignored rather than converting a notification into fatal state.
            return ()
        groups.append(current)
        current = [change]
        payload = {
            "run_id": run_id,
            "changes": current,
            **reserved_metadata,
        }
        if _event_payload_bytes(payload) > maximum_bytes:
            return ()
    groups.append(current)

    if len(groups) == 1:
        payload = {"run_id": run_id, "changes": groups[0]}
        return (payload,) if _event_payload_bytes(payload) <= maximum_bytes else ()
    chunk_count = len(groups)
    return tuple(
        {
            "run_id": run_id,
            "changes": group,
            "chunk_index": index,
            "chunk_count": chunk_count,
        }
        for index, group in enumerate(groups)
    )


def _event_payload_bytes(payload: dict[str, object]) -> int:
    return len(
        json.dumps(
            payload,
            sort_keys=True,
            ensure_ascii=False,
            allow_nan=False,
            separators=(",", ":"),
        ).encode("utf-8")
    )


def _safe_item_activity_metadata(item: dict[str, Any]) -> dict[str, object]:
    """Project item lifecycle metadata without forwarding provider content.

    Commands may include a bounded administrator display preview. Recognised
    credential-bearing commands are omitted before durable event storage.
    Environment, working directory, output and other tool arguments stay private.
    """

    metadata: dict[str, object] = {}
    status = item.get("status")
    if isinstance(status, str) and status in _SAFE_ITEM_STATUSES:
        metadata["status"] = status

    duration = item.get("durationMs")
    if type(duration) is int and 0 <= duration <= _MAX_ITEM_ACTIVITY_DURATION_MS:
        metadata["duration_ms"] = duration

    item_type = item.get("type")
    if item_type == "commandExecution":
        preview = command_preview(item.get("command"))
        if preview is not None:
            metadata["command_preview"] = preview
        actions = item.get("commandActions")
        if isinstance(actions, list):
            action_types: list[str] = []
            for action in actions[:16]:
                if not isinstance(action, dict):
                    continue
                action_type = action.get("type")
                if (
                    isinstance(action_type, str)
                    and action_type in _SAFE_COMMAND_ACTION_TYPES
                    and action_type not in action_types
                ):
                    action_types.append(action_type)
            if action_types:
                metadata["action_types"] = action_types
    elif item_type == "webSearch":
        action = item.get("action")
        if isinstance(action, dict):
            action_type = action.get("type")
            if (
                isinstance(action_type, str)
                and action_type in _SAFE_WEB_SEARCH_ACTION_TYPES
            ):
                metadata["action_type"] = action_type
    elif item_type == "fileChange":
        changes = item.get("changes")
        if isinstance(changes, list):
            change_kinds: list[str] = []
            for change in changes[:256]:
                if not isinstance(change, dict):
                    continue
                kind = change.get("kind")
                change_type = kind.get("type") if isinstance(kind, dict) else None
                if (
                    isinstance(change_type, str)
                    and change_type in _SAFE_CHANGE_KINDS
                    and change_type not in change_kinds
                ):
                    change_kinds.append(change_type)
            if change_kinds:
                metadata["change_kinds"] = change_kinds
    elif item_type == "collabAgentToolCall":
        # A collab item carries agent IDs, thread IDs, prompt, model, and per-agent
        # messages. Project only its fixed operation enum and aggregate state totals.
        operation = item.get("tool")
        if (
            isinstance(operation, str)
            and operation in _SAFE_COLLAB_AGENT_OPERATIONS
        ):
            metadata["operation"] = operation
        agent_states = item.get("agentsStates")
        if isinstance(agent_states, dict):
            counts: dict[str, int] = {}
            for state in agent_states.values():
                if not isinstance(state, dict):
                    continue
                status = state.get("status")
                if (
                    isinstance(status, str)
                    and status in _SAFE_COLLAB_AGENT_STATES
                ):
                    # Keep the durable JSON payload within JavaScript's exact
                    # integer range even if an untrusted provider map is extreme.
                    counts[status] = min(
                        counts.get(status, 0) + 1,
                        _MAX_SAFE_AGENT_STATE_COUNT,
                    )
            if counts:
                metadata["agent_state_counts"] = counts
    elif item_type == "subAgentActivity":
        # agentPath and agentThreadId can identify local workspace layout or
        # internal agent topology, so retain only the protocol-defined kind.
        kind = item.get("kind")
        if (
            isinstance(kind, str)
            and kind in _SAFE_SUB_AGENT_ACTIVITY_KINDS
        ):
            metadata["kind"] = kind
    return metadata


def _identifier(value: object, *, limit: int, label: str) -> str:
    if (
        not isinstance(value, str)
        or not value
        or value != value.strip()
        or len(value.encode("utf-8")) > limit
    ):
        raise ValueError(f"{label} is invalid")
    return value


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _notification_turn_id(params: object) -> str | None:
    if not isinstance(params, dict):
        return None
    turn = params.get("turn")
    value = turn.get("id") if isinstance(turn, dict) else params.get("turnId")
    return value if isinstance(value, str) else None


def _parse_time(value: str | None) -> datetime | None:
    if value is None:
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)


def _snake(value: str) -> str:
    result = []
    for character in value:
        if character.isupper():
            result.append("_")
            result.append(character.lower())
        else:
            result.append(character)
    return "".join(result)


def _positive_timeout(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError("runtime timeout must be positive")
    result = float(value)
    if result <= 0:
        raise ValueError("runtime timeout must be positive")
    return result
