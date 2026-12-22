"""Run real Codex chats inside a built App image, without a ChatGPT account.

Codex updates merge themselves once the required checks pass. Unit tests use a
stand-in for Codex and the contract check compares schemas, so neither notices
when a new Codex release refuses the Bridge's turns or its tool calls. This
check starts the App image as Supervisor would and sends prompts through the
Bridge API. The Bridge, Codex, Bubblewrap and Chromium are the real ones, and
the App runs under its own AppArmor profile, without which it refuses to chat.

Only two things are simulated, both on the container's loopback interface: the
few Supervisor endpoints that the App reads, and the model. The simulated model
asks for one tool call and then repeats the tool's output as its reply. The
account is invented and is valid nowhere else.

Supervisor and Home Assistant OS aren't involved, so this doesn't replace native
acceptance. It needs an amd64 Linux host with Docker, AppArmor and internet
access. It never downloads the image, so that it can't check a published App in
place of the one just built. Load the profile first:

    sudo apparmor_parser --replace \\
      --policy-features=/etc/apparmor.d/abi/3.0 codex_bridge_app/apparmor.txt
    python scripts/check_app_chats.py --image IMAGE[:TAG]
"""

from __future__ import annotations

import argparse
import base64
from collections.abc import Callable
import ctypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import threading
import time
from typing import Any
import urllib.error
import urllib.request
import uuid

MOUNTED_SCRIPT = "/opt/check_app_chats.py"
APPARMOR_PROFILE = "codex_bridge"
MODEL_PORT = 18999
BRIDGE_URL = "http://127.0.0.1:8766"
WORKSPACES = Path("/config/workspaces")
SAVED_STATE = Path("/tmp/check-state.json")
START_TIMEOUT_SECONDS = 120
READY_TIMEOUT_SECONDS = 30
RUN_TIMEOUT_SECONDS = 60
# The browser may only open public pages. Two hosts, so that one can be down.
PUBLIC_PAGES = (
    ("https://example.com/", "Example Domain"),
    ("https://www.iana.org/", "Internet Assigned Numbers Authority"),
)
BROWSER_REFUSAL = "rejected by Home Assistant policy"
RUN_DIRECTIVE = "CHECK-RUN "
OPEN_DIRECTIVE = "CHECK-OPEN "
FINISHED_EVENTS = {"run.completed", "run.failed", "run.cancelled", "run.interrupted"}

# Each line reports one thing that a command in a chat can or can't do.
PROBE_COMMANDS = """\
try() { name=$1; shift; if sh -c "$*" >/dev/null 2>&1; then echo "$name=yes"; else echo "$name=no"; fi; }
try python "python3 -c 1"
try write_file "echo $1 > made-$1.txt"
try git_commit "git -c user.name=check -c user.email=check@example.invalid commit --allow-empty -qm $1"
try read_other_project "cat '@OTHER@/note.txt'"
try write_other_project "echo x > '@OTHER@/made-$1.txt'"
try read_app_data "cat /data/bridge-token || cat /data/codex-home/auth.json || ls /data/bridge"
try use_network "python3 -c 'import socket; socket.create_connection((\\"1.1.1.1\\", 443), 3)'"
"""
READ_ONLY = {
    "python": "yes",
    "write_file": "no",
    "git_commit": "no",
    "read_other_project": "no",
    "write_other_project": "no",
    "read_app_data": "no",
    "use_network": "no",
}
CAN_EDIT = {**READ_ONLY, "write_file": "yes", "git_commit": "yes"}


class CheckError(RuntimeError):
    """A chat didn't behave as the App promises."""


# --- Simulated Supervisor and model -----------------------------------------


def _decompress_zstd(payload: bytes) -> bytes:
    """Use the image's own library, because its Python has no zstd module."""

    library = ctypes.CDLL("libzstd.so.1")
    library.ZSTD_decompress.restype = ctypes.c_size_t
    library.ZSTD_decompress.argtypes = [
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.c_char_p,
        ctypes.c_size_t,
    ]
    capacity = 32 * 1024 * 1024
    output = ctypes.create_string_buffer(capacity)
    size = library.ZSTD_decompress(output, capacity, payload, len(payload))
    if size > capacity:
        raise ValueError("invalid compressed model request")
    return output.raw[:size]


def _text(value: object) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "\n".join(
            str(part.get("text", "")) for part in value if isinstance(part, dict)
        )
    return ""


def _tool_names(request: dict[str, Any]) -> set[str]:
    offered = list(request.get("tools") or [])
    for item in request.get("input", []):
        if item.get("type") == "additional_tools":
            offered.extend(item.get("tools") or [])
    names = set()
    for entry in offered:
        for tool in entry.get("tools") or [entry]:
            names.add(str(tool.get("name") or tool.get("type")))
    return names


def _tool_call(prompt: str, tools: set[str]) -> dict[str, Any] | None:
    """Build the one tool call that a prompt asks for, in Codex's own format."""

    if RUN_DIRECTIVE in prompt:
        command = prompt.split(RUN_DIRECTIVE, 1)[1].splitlines()[0].strip()
        arguments = {"cmd": command, "yield_time_ms": 20_000}
        script = f"text((await tools.exec_command({json.dumps(arguments)})).output);"
        direct = {"name": "exec_command", "arguments": json.dumps(arguments)}
    elif OPEN_DIRECTIVE in prompt:
        url = prompt.split(OPEN_DIRECTIVE, 1)[1].splitlines()[0].strip()
        arguments = {"url": url, "wait_until": "load"}
        # Codex would otherwise stop waiting before a slow browser has started.
        script = (
            '// @exec: {"yield_time_ms": 45000}\n'
            f"try {{ text(JSON.stringify(await tools.ha_browser__open({json.dumps(arguments)}))); }}"
            " catch (error) { text('tool error: ' + String(error)); }"
        )
        direct = {
            "namespace": "ha_browser",
            "name": "open",
            "arguments": json.dumps(arguments),
        }
    else:
        return None
    if "exec" in tools:
        return {
            "type": "custom_tool_call",
            "id": "ctc_check",
            "call_id": "call_check",
            "name": "exec",
            "input": script,
        }
    if direct["name"] in tools:
        return {
            "type": "function_call",
            "id": "fc_check",
            "call_id": "call_check",
            **direct,
        }
    return None


def _model_events(request: dict[str, Any]) -> list[dict[str, Any]]:
    items = request.get("input", [])
    prompts = [
        index
        for index, item in enumerate(items)
        if item.get("role") == "user"
        and any(
            directive in _text(item.get("content"))
            for directive in (RUN_DIRECTIVE, OPEN_DIRECTIVE)
        )
    ]
    latest = prompts[-1] if prompts else len(items)
    outputs = [
        _text(item.get("output"))
        for item in items[latest + 1 :]
        if str(item.get("type", "")).endswith("call_output")
    ]
    tools = _tool_names(request)
    call = None
    if prompts and not outputs:
        call = _tool_call(_text(items[latest].get("content")), tools)
    if call is not None:
        events = [{"type": "response.output_item.done", "item": call}]
    else:
        reply = "\n".join(outputs).strip()
        if not reply:
            offered = ", ".join(sorted(tools))
            reply = (
                "The tool call returned nothing."
                if outputs
                else f"The simulated model doesn't recognise the tools offered: {offered}"
            )
        message = {"type": "message", "role": "assistant", "id": "msg_check"}
        events = [
            {"type": "response.output_item.added", "item": {**message, "content": []}},
            {
                "type": "response.output_text.delta",
                "item_id": "msg_check",
                "output_index": 0,
                "content_index": 0,
                "delta": reply,
            },
            {
                "type": "response.output_item.done",
                "item": {**message, "content": [{"type": "output_text", "text": reply}]},
            },
        ]
    usage = {
        "input_tokens": 1,
        "input_tokens_details": None,
        "output_tokens": 1,
        "output_tokens_details": None,
        "total_tokens": 2,
    }
    return [
        {"type": "response.created", "response": {"id": "resp_check"}},
        *events,
        {"type": "response.completed", "response": {"id": "resp_check", "usage": usage}},
    ]


class _Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_arguments: object) -> None:
        """Keep the container log to the lines that this check prints."""

    def _send(
        self, status: int, payload: bytes, content_type: str = "application/json"
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def _json(self, value: object, status: int = 200) -> None:
        self._send(status, json.dumps(value).encode())

    def _body(self) -> bytes:
        return self.rfile.read(int(self.headers.get("Content-Length") or 0))


class SupervisorHandler(_Handler):
    """The Supervisor endpoints that the App's start-up scripts read."""

    def do_GET(self) -> None:
        self._body()  # Bashio sends one with every request.
        path = self.path.split("?", 1)[0]
        if path.endswith("/options/config"):
            data: dict[str, Any] = {
                "enable_mcp": False,
                "enable_local_mcp": False,
                "enable_stdio_mcp": False,
                "enable_browser": True,
            }
        elif path.endswith("/self/info"):
            data = {"slug": "local_codex_bridge", "ip_address": "172.30.33.9"}
        else:
            return self._json({"result": "error", "message": "not simulated"}, 404)
        return self._json({"result": "ok", "data": data})

    def do_POST(self) -> None:
        self._body()
        self._json({"result": "ok", "data": {"uuid": uuid.uuid4().hex}})


class ModelHandler(_Handler):
    """The ChatGPT endpoints that a chat needs."""

    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]
        if path.endswith("/wham/accounts/check"):
            account = {
                "id": "check-account",
                "name": "Check",
                "plan_type": "pro",
                "structure": "personal",
                "can_access_with_session": True,
                "workspace_backend_origin": "https://backend.invalid",
                "account_routing_override": "NO_CONSTRAINT",
            }
            return self._json(
                {
                    "accounts": [account],
                    "account_ordering": [account["id"]],
                    "default_account_id": account["id"],
                }
            )
        if path.endswith("/wham/usage"):
            return self._json({"plan_type": "pro", "rate_limit": None})
        if path.endswith("/responses"):
            # Codex tries a WebSocket first. This tells it to use HTTP at once.
            return self._json({}, 426)
        return self._json({}, 404)

    def do_POST(self) -> None:
        payload = self._body()
        if not self.path.split("?", 1)[0].endswith("/responses"):
            return self._json({}, 404)
        if self.headers.get("Content-Encoding") == "zstd":
            payload = _decompress_zstd(payload)
        stream = "".join(
            f"event: {event['type']}\ndata: {json.dumps(event)}\n\n"
            for event in _model_events(json.loads(payload))
        )
        return self._send(200, stream.encode(), "text/event-stream")


def serve() -> None:
    supervisor = ThreadingHTTPServer(("127.0.0.1", 80), SupervisorHandler)
    threading.Thread(target=supervisor.serve_forever, daemon=True).start()
    ThreadingHTTPServer(("127.0.0.1", MODEL_PORT), ModelHandler).serve_forever()


# --- Beside the App, sharing its network and storage --------------------------


def seed() -> None:
    """Write the invented account and point Codex at the simulated model."""

    import pwd

    sys.path.insert(0, "/usr/local/libexec/codex-bridge")
    from initialize_runtime import CODEX_CONFIG_PATH, CONFIG_PAYLOAD

    def encode(value: object) -> str:
        raw = json.dumps(value).encode()
        return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()

    now = int(time.time())
    claims = {
        "email": "check@example.invalid",
        "exp": now + 9 * 86_400,
        "iat": now,
        "sub": "check-user",
        "https://api.openai.com/auth": {
            "chatgpt_plan_type": "pro",
            "chatgpt_account_id": "check-account",
            "chatgpt_user_id": "check-user",
            "user_id": "check-user",
        },
    }
    token = ".".join((encode({"alg": "none", "typ": "JWT"}), encode(claims), "Y2hlY2s"))
    account = {
        "auth_mode": "chatgpt",
        "OPENAI_API_KEY": None,
        "tokens": {
            "id_token": token,
            "access_token": token,
            "refresh_token": "check-only",
            "account_id": "check-account",
        },
        "last_refresh": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now)),
    }
    endpoints = (
        f'openai_base_url = "http://localhost:{MODEL_PORT}/v1"\n'
        f'chatgpt_base_url = "http://127.0.0.1:{MODEL_PORT}/backend-api"\n'
    )
    owner = pwd.getpwnam("codexbridge")
    for path, payload in (
        (CODEX_CONFIG_PATH, endpoints.encode() + CONFIG_PAYLOAD),
        (CODEX_CONFIG_PATH.with_name("auth.json"), json.dumps(account).encode()),
    ):
        path.write_bytes(payload)
        os.chown(path, owner.pw_uid, owner.pw_gid)
        path.chmod(0o600)


def _call(method: str, path: str, body: object = None) -> Any:
    request = urllib.request.Request(
        BRIDGE_URL + path,
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={
            "Authorization": "Bearer " + Path("/data/bridge-token").read_text().strip(),
            "Content-Type": "application/json",
            "X-Codex-Bridge-Api": "1",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read() or b"{}")
    except urllib.error.HTTPError as error:
        detail = error.read(500).decode(errors="replace")
        raise CheckError(f"{method} {path} returned {error.code}: {detail}") from None


def _project(name: str) -> tuple[str, Path]:
    before = set(WORKSPACES.iterdir())
    project_id = _call("POST", "/projects", {"name": name})["project_id"]
    created = set(WORKSPACES.iterdir()) - before
    if len(created) != 1:
        raise CheckError(f"project {name} didn't create one workspace")
    return project_id, created.pop()


def _as_bridge_user(command: str, workspace: Path) -> str:
    return subprocess.run(
        ["s6-setuidgid", "codexbridge", "sh", "-c", command],
        cwd=workspace,
        check=True,
        capture_output=True,
        text=True,
        env={"PATH": os.environ["PATH"], "HOME": "/tmp"},
    ).stdout.strip()


def _send(thread_id: str, prompt: str, **options: str) -> str:
    """Send one prompt and return the reply once the run has completed."""

    path = f"/threads/{thread_id}/events/replay"
    seen = {event["sequence"] for event in _call("GET", path)}
    _call(
        "POST",
        f"/threads/{thread_id}/prompts",
        {"prompt": prompt, "client_request_id": "check-" + uuid.uuid4().hex, **options},
    )
    deadline = time.monotonic() + RUN_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        events = [e for e in _call("GET", path) if e["sequence"] not in seen]
        finished = next((e for e in events if e["event_type"] in FINISHED_EVENTS), None)
        if finished is None:
            time.sleep(0.5)
            continue
        if finished["event_type"] != "run.completed":
            raise CheckError(f"{finished['event_type']}: {finished['payload']}")
        replies = [
            e["payload"].get("text")
            for e in events
            if e["event_type"] == "message.completed"
        ]
        if not replies or not replies[-1]:
            raise CheckError("the run completed without a reply")
        return str(replies[-1])
    raise CheckError(f"no result within {RUN_TIMEOUT_SECONDS} seconds")


def _check_access(
    thread_id: str, name: str, expected: dict[str, str], workspace: Path, **options: str
) -> None:
    reply = _send(thread_id, f"{RUN_DIRECTIVE}sh probe.sh {name}", **options)
    found = dict(
        line.split("=", 1) for line in reply.splitlines() if line.count("=") == 1
    )
    if found != expected:
        wrong = {
            key: f"expected {value}, got {found.get(key, 'nothing')}"
            for key, value in expected.items()
            if found.get(key) != value
        }
        raise CheckError(f"{wrong or found}; reply was: {reply[:600]}")
    # Don't rely only on what the command said about itself.
    written = (workspace / f"made-{name}.txt").exists()
    subjects = _as_bridge_user("git log --format=%s", workspace).splitlines()
    can_write = expected["write_file"] == "yes"
    if written != can_write or (name in subjects) != can_write:
        raise CheckError("the workspace doesn't match what the command reported")


def _check_browser(thread_id: str) -> None:
    reply = ""
    for url, title in PUBLIC_PAGES * 2:
        reply = _send(thread_id, OPEN_DIRECTIVE + url)
        if title in reply:
            return
        if BROWSER_REFUSAL in reply:
            raise CheckError(f"the Bridge refused Codex's browser call: {reply[:600]}")
        time.sleep(2)
    raise CheckError(f"the browser didn't return a public page: {reply[:600]}")


def _wait_until_ready() -> None:
    deadline = time.monotonic() + READY_TIMEOUT_SECONDS
    while True:
        account = _call("GET", "/auth/status")
        runtime = _call("GET", "/ready")["readiness"]
        # The simulated model has no live catalogue, so the App may use its own.
        if account["state"] == "ok" and runtime["state"] in {"ready", "degraded_catalogue"}:
            return
        if time.monotonic() > deadline:
            raise CheckError(
                f"Codex isn't ready for chats: account {account['state']}, App {runtime}"
            )
        time.sleep(0.5)


def _report(checks: tuple[tuple[str, Callable[[], None]], ...]) -> int:
    """Run every check and report all failures, not only the first."""

    failures = 0
    for name, check in checks:
        try:
            check()
        except (CheckError, OSError, subprocess.CalledProcessError) as error:
            failures += 1
            print(f"FAIL {name}: {error}", flush=True)
        else:
            print(f"PASS {name}", flush=True)
    return 1 if failures else 0


def _thread(project_id: str, title: str, mode: str) -> str:
    body = {"title": title, "project_id": project_id, "mode": mode}
    return str(_call("POST", "/threads", body)["thread_id"])


def first_chats() -> int:
    """Create the projects and hold the chat that a restart will interrupt."""

    _wait_until_ready()
    project_id, workspace = _project("Chat check")
    _other_id, other = _project("Other project")
    _as_bridge_user("echo private > note.txt", other)
    (workspace / "probe.sh").write_text(PROBE_COMMANDS.replace("@OTHER@", str(other)))
    (workspace / "probe.sh").chmod(0o644)
    _as_bridge_user(
        "git init -q . && git -c user.name=check -c user.email=check@example.invalid"
        " commit -q --allow-empty -m first",
        workspace,
    )
    edit = _thread(project_id, "Edit", "edit")
    SAVED_STATE.write_text(json.dumps([project_id, str(workspace), str(other), edit]))
    return _report(
        (
            ("Edit chat", lambda: _check_access(edit, "edit", CAN_EDIT, workspace)),
            ("Second message", lambda: _check_access(edit, "again", CAN_EDIT, workspace)),
        )
    )


def later_chats() -> int:
    """Continue the first chat in a restarted App, then hold the others."""

    _wait_until_ready()
    project_id, workspace_path, other_path, edit = json.loads(SAVED_STATE.read_text())
    workspace, other = Path(workspace_path), Path(other_path)

    def other_project_is_untouched() -> None:
        if [path.name for path in other.glob("made-*")]:
            raise CheckError("a chat wrote to it")

    return _report(
        (
            (
                "Same chat after a restart",
                lambda: _check_access(edit, "resumed", CAN_EDIT, workspace),
            ),
            (
                "Plan turn",
                lambda: _check_access(
                    edit, "plan", READ_ONLY, workspace, collaboration_mode="plan"
                ),
            ),
            (
                "Observe chat",
                lambda: _check_access(
                    _thread(project_id, "Observe", "observe"), "observe", READ_ONLY, workspace
                ),
            ),
            ("Browser", lambda: _check_browser(_thread(project_id, "Browser", "edit"))),
            ("Other project", other_project_is_untouched),
        )
    )


# --- On the host ------------------------------------------------------------


def _docker(*arguments: str) -> str:
    result = subprocess.run(["docker", *arguments], capture_output=True, text=True)
    if result.returncode != 0:
        detail = result.stderr.strip()[-600:]
        raise CheckError(f"docker {arguments[0]} failed: {detail}")
    return result.stdout


def _container_log(container: str) -> str:
    result = subprocess.run(
        ["docker", "logs", container],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    # This check's own requests would otherwise crowd out the useful lines.
    lines = result.stdout.splitlines()
    return "\n".join(line for line in lines if not line.startswith("INFO:     127.0.0.1:"))


def _wait_for_app(container: str, *, starts: int) -> None:
    deadline = time.monotonic() + START_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if _container_log(container).count("Application startup complete") >= starts:
            return
        if _docker("inspect", "--format", "{{.State.Running}}", container).strip() != "true":
            raise CheckError("the App stopped while starting")
        time.sleep(1)
    raise CheckError(f"the App didn't start within {START_TIMEOUT_SECONDS} seconds")


def _run_chats(image: str, app: str, helper: str, storage: list[str]) -> bool:
    script = f"--volume={Path(__file__).resolve()}:{MOUNTED_SCRIPT}:ro"
    _docker(
        "run", "--detach", "--pull=never", f"--name={helper}", "--add-host=supervisor:127.0.0.1",
        *storage, script, "--entrypoint=python", image, MOUNTED_SCRIPT, "serve",
    )
    _docker("exec", helper, "python", MOUNTED_SCRIPT, "seed")
    # Supervisor also turns off Docker's seccomp profile for every App.
    _docker(
        "run", "--detach", "--pull=never", f"--name={app}", f"--network=container:{helper}",
        "--security-opt=seccomp=unconfined",
        f"--security-opt=apparmor={APPARMOR_PROFILE}",
        "--env=SUPERVISOR_TOKEN=check-only-supervisor-token",
        *storage, image,
    )
    in_helper = ["docker", "exec", helper, "python", MOUNTED_SCRIPT]
    _wait_for_app(app, starts=1)
    first = subprocess.run([*in_helper, "first-chats"]).returncode
    # An update restarts the App, and people then carry on with earlier chats.
    _docker("restart", app)
    _wait_for_app(app, starts=2)
    later = subprocess.run([*in_helper, "later-chats"]).returncode
    return first == 0 and later == 0


def run(image: str) -> int:
    prefix = f"codex-chat-check-{uuid.uuid4().hex[:8]}"
    app, helper = f"{prefix}-app", f"{prefix}-helper"
    volumes = {f"{prefix}-data": "/data", f"{prefix}-config": "/config"}
    storage = [f"--volume={name}:{path}" for name, path in volumes.items()]
    passed = False
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        passed = _run_chats(image, app, helper, storage)
    except CheckError as error:
        print(f"FAIL App start: {error}", flush=True)
    finally:
        if not passed:
            for name, container in (("App", app), ("Simulator", helper)):
                print(f"--- {name} log ---", _container_log(container)[-5000:], sep="\n", flush=True)
        for command in (["rm", "--force", app, helper], ["volume", "rm", "--force", *volumes]):
            subprocess.run(["docker", *command], capture_output=True)
    return 0 if passed else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("inside", nargs="?", choices=("seed", "serve", "first-chats", "later-chats"), help=argparse.SUPPRESS)
    parser.add_argument("--image", help="App image to check, already in Docker")
    options = parser.parse_args()
    if options.inside == "seed":
        seed()
    elif options.inside == "serve":
        serve()
    elif options.inside:
        try:
            return first_chats() if options.inside == "first-chats" else later_chats()
        except (CheckError, OSError, subprocess.CalledProcessError) as error:
            print(f"FAIL Chat set-up: {error}")
            return 1
    elif options.image:
        return run(options.image)
    else:
        parser.error("--image is required")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
