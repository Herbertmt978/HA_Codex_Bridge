"""One App log line for each Codex run that fails.

Chats and events only ever hold fixed text, so this line is the only place that
says what went wrong: how far the run got, how long it took, and the kind of
error. The Bridge never adds identifiers, prompts or answers to it.

Codex's own wording is added only for start-up errors and for errors from the
service, where it explains the cause, and only after redact_wording has removed
what it recognises as private. That wording can still repeat part of a setting
or a request. Other kinds of error can quote a command's output or the chat
itself, so for those only the kind is logged.
"""

from __future__ import annotations

import errno
import ipaddress
import re
import unicodedata

from .app_log import queue_line

_MAX_INPUT = 4_000
_MAX_WORDING = 400
_REMOVED = "[removed]"

# The kinds whose wording comes from the service or the connection to it.
QUOTED_CODEX_ERRORS = frozenset({
    "apiKeySpendLimitExceeded",
    "badRequest",
    "flexUnavailable",
    "gatewaySpendLimitExceeded",
    "httpConnectionFailed",
    "internalServerError",
    "modelNotFound",
    "organizationSpendLimitExceeded",
    "other",
    "policyCapacityUnavailable",
    "projectSpendLimitExceeded",
    "rateLimitExceeded",
    "responseStreamConnectionFailed",
    "responseStreamDisconnected",
    "responseTooManyFailedAttempts",
    "serverOverloaded",
    "unauthorized",
    "usageLimitExceeded",
})

_ANSI = re.compile(r"\x1b\[[0-9;?]{0,32}[ -/]{0,4}[@-~]")
_URL = re.compile(r"\b([A-Za-z][A-Za-z0-9+.-]{1,15})://([^\s\"'<>\\]+)")
# A settings error shows the line it could not read, as in `5 | name = "value"`.
_SOURCE_LINE = re.compile(r"(?m)^[ \t]{0,8}\d{0,6}[ \t]{0,8}\|[^\n]*$")
_AUTH_SCHEME = re.compile(r"(?i)\b(?:bearer|basic|digest)\s{1,4}[^\s\"',;}]+")
# Quoting can be nested or broken and a value can start on a later line, so
# everything after the name goes.
_NAMED_SECRET = re.compile(
    r"(?is)([\w-]{0,40}(?:token|secret|password|passwd|passphrase|pwd|"
    r"(?:api|private)[-_ ]?key|capability|cookie|credential|authorization)"
    r"[\w-]{0,40})[\\\"'\s]*[:=].*"
)
_KEY_PREFIX = re.compile(
    r"\b(?:sk|pk|rk|sess|gh[a-z]|github_pat|xox[a-z])[-_][A-Za-z0-9_*.\-]{6,}"
)
_JWT = re.compile(r"\beyJ[A-Za-z0-9_\-]{6,}(?:\.[A-Za-z0-9_\-]*){0,4}")
_EMAIL = re.compile(r"[\w.+\-]{1,64}@[\w\-]{1,63}(?:\.[\w\-]{1,63}){1,8}")
# People name these folders, and a name can hold spaces and quotes, so the whole
# rest of the line goes.
_NAMED_FOLDER = re.compile(
    r"(?:(?<![\w/])(?:~|/(?:config/workspaces|home|media|mnt|share|Users)\b)"
    r"|\b[A-Za-z]:\\)[^\n]*"
)
_PATH = re.compile(r"(?<![\w./])\.{0,2}/[\w.~\-][^\s\"'`<>|,;:)\]}]*")
_IPV4 = re.compile(r"\b\d{1,3}(?:\.\d{1,3}){3}\b")
_IPV6 = re.compile(r"(?i)(?<![\w:.])[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}(?![\w:])")
_HOME_HOST = re.compile(
    r"(?i)(?<![\w.-])[\w-]{1,63}(?:\.[\w-]{1,63}){0,4}"
    r"\.(?:home\.arpa|internal|lan|local|localdomain)\b"
)
_UUID = re.compile(r"(?i)\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b")
_HEX = re.compile(r"(?i)\b(?=[a-f]*\d)[0-9a-f]{16,}\b")
_LONG_RUN = re.compile(r"[A-Za-z0-9_+/=\-]{20,}")
# Model names and error codes are short lower-case words joined together.
_JOINED_WORDS = re.compile(r"(?:[a-z0-9]{1,14}[-_/])*[a-z0-9]{1,14}")
_CODE = re.compile(r"[A-Za-z][A-Za-z0-9_]{0,63}")


def redact_wording(text: object) -> str:
    """Return untrusted error text as one short line without private values."""

    if not isinstance(text, str):
        return ""
    value = _ANSI.sub("", text[:_MAX_INPUT])
    value = "".join(
        character
        if character == "\n" or not unicodedata.category(character).startswith("C")
        else " "
        for character in value
    )
    value = _SOURCE_LINE.sub("", value)
    value = _URL.sub(_host_only, value)
    value = _NAMED_SECRET.sub(rf"\1: {_REMOVED}", value)
    value = _AUTH_SCHEME.sub(_REMOVED, value)
    for pattern in (_KEY_PREFIX, _JWT, _EMAIL, _UUID):
        value = pattern.sub(_REMOVED, value)
    for pattern in (_NAMED_FOLDER, _PATH):
        value = pattern.sub("[path]", value)
    for pattern in (_IPV4, _HOME_HOST):
        value = pattern.sub("[address]", value)
    value = _IPV6.sub(_without_ipv6, value)
    value = _HEX.sub(_REMOVED, value)
    value = _LONG_RUN.sub(_keep_joined_words, value)
    value = " ".join(value.split())
    if len(value) > _MAX_WORDING:
        value = value[:_MAX_WORDING].rstrip() + "..."
    return value


def turn_error_detail(error: object) -> str:
    """Describe the error Codex reported for a turn that it had started."""

    if not isinstance(error, dict):
        return "Codex gave no reason"
    info = error.get("codexErrorInfo")
    kind, status = _kind_and_status(info)
    detail = f"Codex error: {kind or 'not given'}"
    if status is not None:
        detail += f", HTTP {status}"
    if info is None or kind in QUOTED_CODEX_ERRORS:
        detail += _said(error.get("message"), error.get("additionalDetails"))
    return detail


def start_error_detail(error: BaseException) -> str:
    """Describe an exception that stopped a run before Codex accepted it."""

    names = []
    current: BaseException | None = error
    while current is not None and len(names) < 4:
        name = type(current).__name__
        if isinstance(current, OSError) and current.errno in errno.errorcode:
            name += f" {errno.errorcode[current.errno]}"
        names.append(name)
        current = current.__cause__
    parts = [" from ".join(names)]
    method = getattr(error, "method", None)
    if isinstance(method, str) and re.fullmatch(r"[A-Za-z/]{1,64}", method):
        parts.append(method)
    code = getattr(error, "code", None)
    if type(code) is int:
        parts.append(f"code {code}")
    mismatched = getattr(error, "mismatched", ())
    if mismatched:
        parts.append("unexpected " + ", ".join(mismatched))
    return ", ".join(parts) + _said(getattr(error, "log_wording", None))


def report_run_failure(
    *, stage: str, elapsed_seconds: float | None, failure_type: str, detail: str
) -> None:
    """Queue the line for the App log without blocking or raising."""

    try:
        after = (
            f" after {max(0.0, elapsed_seconds):.1f} seconds"
            if elapsed_seconds is not None
            else ""
        )
        line = f"Codex run failed{after} while {stage}: {failure_type}"
        queue_line(f"{line} ({detail})" if detail else line)
    except Exception:  # noqa: BLE001 - logging must never affect a run
        pass


def _said(*wording: object) -> str:
    said = [text for text in map(redact_wording, wording) if text]
    return f'; Codex said: "{" / ".join(dict.fromkeys(said))}"' if said else ""


def _kind_and_status(info: object) -> tuple[str, int | None]:
    status: object = None
    kind: object = info
    if isinstance(info, dict):
        # Current unions use one key for the kind; older ones used `type`.
        kind = info.get("type") or next(iter(info), None)
        fields = info.get(kind) if isinstance(kind, str) else None
        if isinstance(fields, dict):
            status = fields.get("httpStatusCode")
    if info is None:
        return "", None
    if not isinstance(kind, str) or not _CODE.fullmatch(kind):
        return "unrecognised", None
    if type(status) is not int or not 100 <= status <= 599:
        status = None
    return kind, status


def _host_only(match: re.Match[str]) -> str:
    host = re.split(r"[/?#]", match[2], maxsplit=1)[0].rpartition("@")[2]
    # A name without a dot can only be a machine on the home network.
    public = "." in host or host.partition(":")[0] == "localhost"
    return f"{match[1]}://{host if public else '[address]'}"


def _without_ipv6(match: re.Match[str]) -> str:
    try:
        ipaddress.IPv6Address(match[0])
    except ValueError:
        return match[0]
    return "[address]"


def _keep_joined_words(match: re.Match[str]) -> str:
    return match[0] if _JOINED_WORDS.fullmatch(match[0]) else _REMOVED
