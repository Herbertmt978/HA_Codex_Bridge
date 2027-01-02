"""Policy contracts for the repository's GitHub release automation.

These tests intentionally inspect the workflow documents as policy rather than
trying to execute GitHub Actions locally.  Keep the assertions semantic (and
insensitive to YAML formatting) so a harmless workflow refactor does not make
the contract brittle.
"""

from __future__ import annotations

import json
from pathlib import Path
import re
import tomllib
from typing import Any, Iterator

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name
from packaging.version import Version
import yaml


ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github" / "workflows"
WORKFLOW_NAMES = (
    "ci",
    "build-app",
    "codex-update",
    "dependabot-automerge",
    "release",
)
FULL_SHA = re.compile(r"^[^@\s]+@[0-9a-f]{40}$")


class _Yaml11SafeLoader(yaml.SafeLoader):
    """SafeLoader with YAML 1.2-style ``on``/``off`` keys.

    GitHub workflow files use the YAML 1.2 spelling ``on``.  PyYAML's default
    YAML 1.1 resolver turns that key into ``True``; remove only the bool
    resolver so the tests check the document GitHub sees.
    """

    yaml_implicit_resolvers = {
        key: list(value)
        for key, value in yaml.SafeLoader.yaml_implicit_resolvers.items()
    }


for _initial, _resolvers in list(_Yaml11SafeLoader.yaml_implicit_resolvers.items()):
    _Yaml11SafeLoader.yaml_implicit_resolvers[_initial] = [
        (_tag, _pattern)
        for _tag, _pattern in _resolvers
        if _tag != "tag:yaml.org,2002:bool"
    ]

# Retain normal YAML booleans while deliberately not resolving YAML 1.1's
# ``yes``/``no``/``on``/``off`` spellings (GitHub's workflow key is ``on``).
_true_false = re.compile(r"^(?:true|True|TRUE|false|False|FALSE)$")
for _initial in "tTfF":
    _Yaml11SafeLoader.yaml_implicit_resolvers.setdefault(_initial, []).append(
        ("tag:yaml.org,2002:bool", _true_false)
    )


def _load(path: Path) -> dict[str, Any]:
    assert path.is_file(), f"required policy file is missing: {path}"
    value = yaml.load(path.read_text(encoding="utf-8"), Loader=_Yaml11SafeLoader)
    assert isinstance(value, dict), f"{path} must contain a YAML mapping"
    return value


def _workflow(name: str) -> tuple[dict[str, Any], str]:
    path = WORKFLOWS / f"{name}.yml"
    return _load(path), path.read_text(encoding="utf-8")


def _walk_uses(value: Any) -> Iterator[str]:
    if isinstance(value, dict):
        for key, child in value.items():
            if key == "uses" and isinstance(child, str):
                yield child
            yield from _walk_uses(child)
    elif isinstance(value, list):
        for child in value:
            yield from _walk_uses(child)


def _walk_mappings(value: Any) -> Iterator[dict[str, Any]]:
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from _walk_mappings(child)
    elif isinstance(value, list):
        for child in value:
            yield from _walk_mappings(child)


def test_all_workflows_parse_with_on_key_and_minimal_defaults() -> None:
    for name in WORKFLOW_NAMES:
        document, _ = _workflow(name)
        assert "on" in document, f"{name} workflow must use the GitHub `on` key"
        assert document.get("permissions") == {}, (
            f"{name} must deny all default token permissions; grant only at job scope"
        )
        concurrency = document.get("concurrency")
        assert concurrency, f"{name} must define concurrency cancellation/isolation"
        assert isinstance(concurrency, (str, dict))


def test_every_external_action_is_pinned_to_a_full_commit_sha() -> None:
    for name in WORKFLOW_NAMES:
        document, _ = _workflow(name)
        unpinned = [
            action
            for action in _walk_uses(document)
            if not action.startswith("./") and not FULL_SHA.fullmatch(action)
        ]
        assert not unpinned, f"{name} has unpinned or non-immutable actions: {unpinned}"


def test_setup_uv_keeps_pruning_the_actions_cache() -> None:
    setup_uv_steps: list[dict[str, Any]] = []
    for name in WORKFLOW_NAMES:
        document, _ = _workflow(name)
        setup_uv_steps.extend(
            mapping
            for mapping in _walk_mappings(document)
            if str(mapping.get("uses", "")).startswith("astral-sh/setup-uv@")
        )

    assert len(setup_uv_steps) == 6
    assert all(
        step.get("with", {}).get("prune-cache") is True for step in setup_uv_steps
    ), "setup-uv v10 must preserve the previous pruned-cache behavior explicitly"


def test_app_build_stages_reproducible_amd64_context_and_uses_official_builder() -> None:
    document, source = _workflow("build-app")
    normalized = source.lower()
    assert "amd64" in normalized, "App build must explicitly target amd64"
    assert "scripts/stage_app_context.py" in normalized
    assert any(
        "lock" in line and ("check" in line or "verif" in line)
        for line in normalized.splitlines()
    ), "App build must run the release-lock check before staging"
    assert any(
        action.startswith("home-assistant/builder@")
        or action.startswith("home-assistant/builder/")
        for action in _walk_uses(document)
    ), "App image must be built with the official Home Assistant builder action"


def test_app_verification_is_a_stable_required_check_for_every_main_pull_request() -> None:
    document, _ = _workflow("build-app")
    triggers = document["on"]
    assert triggers["pull_request"] == {"branches": ["main"]}, (
        "App verification must publish its stable aggregate check on every main PR"
    )

    jobs = document["jobs"]
    scope = jobs["scope"]
    assert scope["if"] == "inputs.publish != true && github.event_name != 'workflow_call'"
    assert scope["outputs"]["required"] == (
        "${{ steps.scope.outputs.required || steps.manual-scope.outputs.required }}"
    )
    steps = scope["steps"]
    checkout = next(step for step in steps if step.get("uses", "").startswith("actions/checkout@"))
    assert checkout["if"] == "github.event_name == 'pull_request'"
    assert checkout["with"]["fetch-depth"] == 2
    scope_step = next(step for step in steps if step.get("id") == "scope")
    assert scope_step["env"] == {
        "BASE_SHA": "${{ github.event.pull_request.base.sha }}",
        "HEAD_SHA": "${{ github.event.pull_request.head.sha }}",
    }
    scope_script = str(scope_step["run"])
    assert "[[ \"${BASE_SHA}\" =~ ^[0-9a-f]{40,64}$ ]]" in scope_script
    assert "[[ \"${HEAD_SHA}\" =~ ^[0-9a-f]{40,64}$ ]]" in scope_script
    assert 'git diff --quiet "${BASE_SHA}" "${HEAD_SHA}" --' in scope_script
    for path in (
        ".github/workflows/build-app.yml",
        ".github/workflows/release.yml",
        "bridge_service/",
        "codex_bridge_app/",
        "codex_host_access_app/",
        "scripts/",
    ):
        assert path in scope_script
    assert 'echo "required=false"' in scope_script
    assert 'echo "required=true"' in scope_script
    assert 'if [[ "${diff_status}" -ne 1 ]]' in scope_script
    manual_step = next(step for step in steps if step.get("id") == "manual-scope")
    assert manual_step["if"] == "github.event_name == 'workflow_dispatch'"
    assert 'echo "required=true"' in manual_step["run"]

    verify = jobs["verify"]
    assert verify["needs"] == "scope"
    assert "needs.scope.outputs.required == 'true'" in verify["if"]
    assert [entry["arch"] for entry in verify["strategy"]["matrix"]["include"]] == [
        "amd64",
        "aarch64",
    ]
    aggregate = jobs["verification"]
    assert aggregate["name"] == "App image verification"
    assert aggregate["needs"] == ["scope", "verify"]
    assert "always()" in aggregate["if"]
    assert "github.event_name != 'workflow_call'" in aggregate["if"]
    assert jobs["publish"]["if"] == (
        "inputs.publish == true && github.ref == 'refs/heads/main'"
    ), "the reusable release publisher must retain its exact main-only gate"
    gate = aggregate["steps"][0]
    gate_script = str(gate["run"])
    assert gate["env"] == {
        "SCOPE_RESULT": "${{ needs.scope.result }}",
        "VERIFY_REQUIRED": "${{ needs.scope.outputs.required }}",
        "VERIFY_RESULT": "${{ needs.verify.result }}",
    }
    assert 'test "${SCOPE_RESULT}" = success' in gate_script
    assert "false)" in gate_script and 'test "${VERIFY_RESULT}" = skipped' in gate_script
    assert "true)" in gate_script and 'test "${VERIFY_RESULT}" = success' in gate_script
    assert "*)" in gate_script and "exit 1" in gate_script, (
        "unknown scope, build failure, cancellation, or an unexpected skip must fail closed"
    )


def test_app_publish_is_main_only_and_uses_exact_config_version_manifest() -> None:
    _, source = _workflow("build-app")
    normalized = source.lower()
    assert "ghcr.io/herbertmt978/ha-codex-bridge-app" in normalized
    assert "config.yaml" in normalized and "version" in normalized
    assert re.search(r"github\.ref\s*[^\n]*refs/heads/main", normalized)
    assert re.search(
        r"(?:imagetools\s+create|manifest\s+create|publish-multi-arch-manifest)",
        normalized,
    )
    assert re.search(r"(?:config.yaml|config_version)[^\n]{0,160}version", normalized)


def test_arm64_build_verification_does_not_enable_unqualified_publication() -> None:
    document, _ = _workflow("build-app")
    verify = document["jobs"]["verify"]
    assert verify["strategy"]["matrix"]["include"] == [
        {"arch": "amd64", "runner": "ubuntu-24.04"},
        {"arch": "aarch64", "runner": "ubuntu-24.04-arm"},
    ]
    builder = next(step for step in verify["steps"] if "build-image@" in step.get("uses", ""))
    assert builder["with"]["arch"] == "${{ matrix.arch }}"
    assert builder["with"]["push"] == "false"
    publish = document["jobs"]["publish"]
    assert "strategy" not in publish
    builder = next(step for step in publish["steps"] if "build-image@" in step.get("uses", ""))
    assert builder["with"]["arch"] == "amd64"
    manifest = document["jobs"]["manifest"]
    publisher = next(step for step in manifest["steps"] if "publish-multi-arch-manifest@" in step.get("uses", ""))
    assert publisher["with"]["architectures"] == '["amd64"]'


def test_app_verification_holds_real_codex_chats_in_the_image_it_built() -> None:
    document, _ = _workflow("build-app")
    verify = document["jobs"]["verify"]
    steps = verify["steps"]
    builder = next(step for step in steps if "build-image@" in step.get("uses", ""))
    chats = next(step for step in steps if "check_app_chats.py" in str(step.get("run")))
    assert builder["with"]["load"] == "${{ matrix.arch == 'amd64' }}"
    assert steps.index(chats) > steps.index(builder)
    assert chats["if"] == "matrix.arch == 'amd64'"
    assert "continue-on-error" not in chats and "continue-on-error" not in verify
    assert "apparmor_parser --replace" in chats["run"]
    assert "abi/3.0 codex_bridge_app/apparmor.txt" in chats["run"]
    assert '--image "${PER_ARCH_IMAGE}:${VERSION}"' in chats["run"]
    assert document["env"]["PER_ARCH_IMAGE"] == "ghcr.io/herbertmt978/amd64-ha-codex-bridge-app"
    script = (ROOT / "scripts" / "check_app_chats.py").read_text(encoding="utf-8")
    assert script.count('"run", "--detach", "--pull=never"') == 2, (
        "the check must not fall back to an App image that was already published"
    )


def test_release_build_disables_optional_actions_cache_without_weakening_signing() -> None:
    document, _ = _workflow("build-app")
    publish = document["jobs"]["publish"]
    builder = next(
        step for step in publish["steps"] if "build-image@" in step.get("uses", "")
    )
    inputs = builder["with"]
    assert inputs["cache-gha"] == "false", (
        "a failed optional cache export must not strand an unsigned release image"
    )
    assert inputs["push"] == "true"
    assert inputs["cosign"] == "true"
    assert "Refuse to overwrite an existing App version" in {
        step["name"] for step in publish["steps"]
    }
    assert document["jobs"]["manifest"]["needs"] == "publish"


def test_app_publish_signs_attests_sbom_and_verifies_published_digest() -> None:
    _, source = _workflow("build-app")
    normalized = source.lower()
    assert "cosign" in normalized and re.search(r"cosign[^\n]*(?:sign|verify)", normalized)
    assert "sbom" in normalized
    assert "attest" in normalized
    assert "gh attestation verify" in normalized
    assert "provenance-verification.json" in normalized
    assert re.search(r"(?:imagetools\s+inspect|manifest\s+inspect)", normalized)
    assert "digest" in normalized and "sha256" in normalized


def test_codex_updater_is_scheduled_manual_paused_and_narrowly_scoped() -> None:
    document, source = _workflow("codex-update")
    triggers = document["on"]
    assert isinstance(triggers, dict)
    assert "schedule" in triggers and triggers["schedule"]
    assert "workflow_dispatch" in triggers

    normalized = source.lower()
    assert "codex_update_paused" in normalized
    assert re.search(r"codex_update_paused[^\n]*(?:!=|==|false|true|0|1)", normalized)
    assert "git diff --name-only" in normalized
    assert "codex_bridge_app/codex-release.json" in normalized
    assert "source_sha" in normalized
    assert re.search(
        r"ref:\s*\$\{\{\s*needs\.generate\.outputs\.source_sha\s*\}\}",
        source,
    )
    assert "git ls-remote origin refs/heads/main" in normalized


def test_codex_updater_uses_scoped_app_token_and_guarded_auto_merge() -> None:
    document, source = _workflow("codex-update")
    pull_request_job = document["jobs"]["pull-request"]
    assert pull_request_job["permissions"] == {"contents": "read"}
    steps = pull_request_job["steps"]
    credential_steps = [
        step
        for step in steps
        if isinstance(step, dict) and step.get("id") == "updater-credentials"
    ]
    assert len(credential_steps) == 1
    credential_step = credential_steps[0]
    assert credential_step.get("env") == {
        "UPDATER_APP_CLIENT_ID": "${{ vars.CODEX_UPDATER_APP_CLIENT_ID }}",
        "UPDATER_APP_ACTOR": "${{ vars.CODEX_UPDATER_APP_ACTOR }}",
        "UPDATER_APP_PRIVATE_KEY": "${{ secrets.CODEX_UPDATER_APP_PRIVATE_KEY }}",
    }
    credential_check = str(credential_step.get("run", ""))
    assert '-z "${UPDATER_APP_ACTOR}"' in credential_check
    assert 'echo "available=false" >> "$GITHUB_OUTPUT"' in credential_check
    assert 'echo "available=true" >> "$GITHUB_OUTPUT"' in credential_check
    assert "::error title=Codex update blocked::" in credential_check
    assert "exit 1" in credential_check

    token_steps = [
        step
        for step in steps
        if isinstance(step, dict)
        and str(step.get("uses", "")).startswith("actions/create-github-app-token@")
    ]
    assert len(token_steps) == 1, "the updater must mint one repository-scoped App token"
    token_step = token_steps[0]
    assert token_step.get("id") == "updater-token"
    assert token_step.get("if") == (
        "steps.updater-credentials.outputs.available == 'true'"
    )
    assert token_step.get("env") == {
        "UPDATER_APP_PRIVATE_KEY": "${{ secrets.CODEX_UPDATER_APP_PRIVATE_KEY }}"
    }
    token_inputs = token_step.get("with", {})
    assert token_inputs == {
        "client-id": "${{ vars.CODEX_UPDATER_APP_CLIENT_ID }}",
        "private-key": "${{ env.UPDATER_APP_PRIVATE_KEY }}",
        "owner": "${{ github.repository_owner }}",
        "repositories": "${{ github.event.repository.name }}",
        "permission-contents": "write",
        "permission-pull-requests": "write",
    }

    pull_request_steps = [
        step
        for step in steps
        if isinstance(step, dict)
        and str(step.get("uses", "")).startswith("peter-evans/create-pull-request@")
    ]
    assert pull_request_steps, "the updater must submit a reviewable pull request"
    pull_request_step = pull_request_steps[0]
    assert pull_request_step.get("if") == (
        "steps.updater-credentials.outputs.available == 'true'"
    )
    assert pull_request_step.get("with", {}).get("base") == "main", (
        "the updater must explicitly set the PR base because checkout uses an exact SHA"
    )
    assert pull_request_step.get("id") == "create-update-pr"
    assert pull_request_step.get("with", {}).get("token") == (
        "${{ steps.updater-token.outputs.token }}"
    )
    assert pull_request_step.get("with", {}).get("sign-commits") is True
    normalized = source.lower()
    assert not re.search(r"git\s+push[^\n]*\bmain\b", normalized)
    assert "github.token" not in json.dumps(pull_request_job).lower(), (
        "only the updater App token may submit or merge the update"
    )
    merge_steps = [
        step
        for step in steps
        if isinstance(step, dict) and "gh pr merge" in str(step.get("run", ""))
    ]
    assert len(merge_steps) == 1
    merge_step = merge_steps[0]
    merge_command = str(merge_step["run"]).lower()
    assert "--auto" in merge_command and "--squash" in merge_command
    assert "--match-head-commit" in merge_command
    assert "${pr_head_sha}" in merge_command
    assert merge_step.get("env", {}).get("PR_HEAD_SHA") == (
        "${{ steps.create-update-pr.outputs.pull-request-head-sha }}"
    )
    merge_condition = str(merge_step.get("if", ""))
    assert "steps.updater-credentials.outputs.available == 'true'" in merge_condition
    assert "steps.create-update-pr.outputs.pull-request-number != ''" in merge_condition
    assert "steps.create-update-pr.outputs.pull-request-commits-verified == 'true'" in merge_condition


def test_codex_updater_gives_only_the_release_check_a_read_only_token() -> None:
    document, source = _workflow("codex-update")
    generate_job = document["jobs"]["generate"]
    assert generate_job["permissions"] == {"contents": "read"}
    assert source.lower().count("github.token") == 1
    token_steps = [
        step
        for step in generate_job["steps"]
        if isinstance(step, dict) and "github.token" in json.dumps(step).lower()
    ]
    assert len(token_steps) == 1
    (token_step,) = token_steps
    assert "scripts/update_codex_lock.py" in str(token_step.get("run", ""))
    assert "--update" in str(token_step.get("run", ""))
    assert token_step.get("env") == {"GITHUB_TOKEN": "${{ github.token }}"}
    assert "secrets.github_token" not in source.lower()


def test_codex_updater_preserves_companion_release_projections() -> None:
    document, source = _workflow("codex-update")
    _, policy = _workflow("ci")
    projections = {"codex_host_access_app/config.yaml", "codex_host_access_app/CHANGELOG.md"}
    patterns = re.findall(r"allowed='([^']+)'", source + "\n" + policy)
    assert len(patterns) == 3
    for pattern in patterns:
        for path in projections:
            assert re.fullmatch(pattern, path), path
        assert not re.fullmatch(pattern, "codex_host_access_app/Dockerfile")
        assert not re.fullmatch(pattern, "codex_host_access_app/rootfs/start.sh")
    for job_name, action, key in (
        ("generate", "actions/upload-artifact@", "path"),
        ("pull-request", "peter-evans/create-pull-request@", "add-paths"),
    ):
        step = next(step for step in document["jobs"][job_name]["steps"]
                    if str(step.get("uses", "")).startswith(action))
        assert projections <= set(step["with"][key].splitlines())


def test_workflow_policy_rejects_mutated_automation_update_pull_requests() -> None:
    document, _ = _workflow("ci")
    policy_job = document["jobs"]["workflow-policy"]
    assert policy_job["permissions"] == {"contents": "read"}
    steps = policy_job["steps"]
    checkout_steps = [
        step
        for step in steps
        if isinstance(step, dict)
        and str(step.get("uses", "")).startswith("actions/checkout@")
    ]
    assert checkout_steps[0].get("with", {}).get("fetch-depth") == 0

    gate_steps = [
        step
        for step in steps
        if isinstance(step, dict)
        and step.get("name") == "Enforce automatic Codex updater pull-request policy"
    ]
    assert len(gate_steps) == 1
    gate = gate_steps[0]
    assert gate.get("if") == "startsWith(github.head_ref, 'automation/codex-')"
    assert gate.get("env") == {
        "PR_AUTHOR": "${{ github.event.pull_request.user.login }}",
        "PR_BASE_SHA": "${{ github.event.pull_request.base.sha }}",
        "PR_EVENT_ACTOR": "${{ github.actor }}",
        "PR_HEAD_REF": "${{ github.head_ref }}",
        "PR_HEAD_SHA": "${{ github.event.pull_request.head.sha }}",
        "UPDATER_APP_ACTOR": "${{ vars.CODEX_UPDATER_APP_ACTOR }}",
    }
    gate_script = str(gate.get("run", ""))
    assert 'git diff --name-only "${PR_BASE_SHA}" "${PR_HEAD_SHA}"' in gate_script
    assert 'git diff --diff-filter=D --name-only "${PR_BASE_SHA}" "${PR_HEAD_SHA}"' in gate_script
    assert "UPDATER_APP_ACTOR" in gate_script
    assert "PR_AUTHOR" in gate_script and "PR_EVENT_ACTOR" in gate_script
    for path_pattern in (
        "codex-release\\.json",
        "config\\.yaml",
        "Dockerfile",
        "CHANGELOG\\.md",
        "rootfs/etc/s6-overlay/s6-rc\\.d/codex-bridge/run",
        "codex_app_server_(contract\\.json|protocol\\.schema\\.json|protocol\\.v2\\.schema\\.json)",
    ):
        assert path_pattern in gate_script


def test_release_publishes_an_idempotent_exact_main_integration_release() -> None:
    document, source = _workflow("release")
    push = document["on"]["push"]
    assert push["paths"] == ["codex_bridge_app/config.yaml"], (
        "ordinary main/workflow changes must not fail by trying to republish an "
        "unchanged immutable App tag"
    )
    normalized = source.lower()
    assert (
        "head_sha" in normalized
        or "rev-parse refs/heads/main" in normalized
        or "commits/main" in normalized
    ), "release must bind publication to the exact main commit SHA"
    assert "config.yaml" in normalized and "version" in normalized
    validate = document["jobs"]["validate"]
    assert validate["outputs"] == {
        "expected_sha": "${{ steps.expected.outputs.expected_sha }}",
        "app_version": "${{ steps.versions.outputs.app_version }}",
        "integration_version": "${{ steps.versions.outputs.integration_version }}",
        "publish_integration": "${{ steps.versions.outputs.publish_integration }}",
    }
    versions_step = next(
        step
        for step in validate["steps"]
        if isinstance(step, dict)
        and step.get("name") == "Resolve independently versioned release surfaces"
    )
    assert versions_step["id"] == "versions"
    versions_source = str(versions_step["run"])
    assert "custom_components/codex_bridge/manifest.json" in versions_source
    assert "app_version == integration_version" in versions_source
    assert "publish_integration=" in versions_source

    paired_release = document["jobs"]["release-integration"]
    assert paired_release["needs"] == ["validate", "publish"], (
        "the Integration tag/release must wait for the signed manifest and its "
        "provenance/SBOM verification"
    )
    assert paired_release["permissions"] == {"contents": "write"}
    assert all(
        job.get("permissions") != {"contents": "write"}
        for name, job in document["jobs"].items()
        if name != "release-integration"
    ), "contents: write must be granted only after App publication succeeds"
    paired_condition = str(paired_release["if"])
    assert "refs/heads/main" in paired_condition
    assert "needs.validate.outputs.publish_integration == 'true'" in paired_condition, (
        "an App-only version bump must not publish a misleading Integration release"
    )

    paired_steps = paired_release["steps"]
    checkout = next(
        step
        for step in paired_steps
        if isinstance(step, dict) and str(step.get("uses", "")).startswith("actions/checkout@")
    )
    assert checkout["with"] == {
        "persist-credentials": False,
        "ref": "${{ needs.validate.outputs.expected_sha }}",
    }

    current_main_source = str(
        next(
            step["run"]
            for step in paired_steps
            if isinstance(step, dict)
            and step.get("name") == "Require the checkout to remain the published App source"
        )
    )
    assert "git rev-parse HEAD" in current_main_source
    assert "git ls-remote" not in current_main_source, (
        "a later main advance must not strand an already-published immutable App"
    )

    paired_source = str(
        next(
            step["run"]
            for step in paired_steps
            if isinstance(step, dict)
            and step.get("name") == "Create or verify the exact paired Integration release"
        )
    )
    assert "scripts/publish_integration_release.py" in paired_source
    assert "GITHUB_API_URL" in source
    helper = ROOT / "scripts" / "publish_integration_release.py"
    helper_source = helper.read_text(encoding="utf-8").lower()
    assert "urllib.request" in helper_source
    assert "refs/tags/" in helper_source
    assert "target_commitish" in helper_source
    assert "github_run_id" in helper_source
    assert "draft" in helper_source and "prerelease" in helper_source
    assert "max_tag_depth" in helper_source
    assert "git ls-remote" not in paired_source

    version_step = next(
        step
        for step in paired_steps
        if isinstance(step, dict)
        and step.get("name") == "Use the matching Integration release version"
    )
    assert version_step["env"] == {
        "APP_VERSION": "${{ needs.validate.outputs.app_version }}",
        "INTEGRATION_VERSION": "${{ needs.validate.outputs.integration_version }}",
    }
    assert 'test "${APP_VERSION}" = "${INTEGRATION_VERSION}"' in str(
        version_step["run"]
    )


def test_ci_uses_the_hash_verified_official_actionlint_binary() -> None:
    _, source = _workflow("ci")
    normalized = source.lower()
    assert "rhysd/actionlint/releases/download/v${actionlint_version}" in normalized
    assert "sha256sum --check --strict" in normalized
    assert "npx --yes actionlint" not in normalized


def test_ci_repository_validators_use_digest_pinned_images() -> None:
    hacs_action = _load(ROOT / ".github" / "actions" / "hacs-validation" / "action.yml")
    runs = hacs_action.get("runs")
    assert isinstance(runs, dict)
    assert re.fullmatch(
        r"docker://ghcr\.io/hacs/action@sha256:[0-9a-f]{64}",
        str(runs.get("image")),
    )

    _, source = _workflow("ci")
    assert re.search(
        r"HASSFEST_IMAGE:\s*ghcr\.io/home-assistant/hassfest@sha256:[0-9a-f]{64}",
        source,
    )
    assert "hacs/action@" not in source
    assert "home-assistant/actions/hassfest@" not in source


def test_fastapi_requirement_excludes_broken_automatic_telemetry_releases() -> None:
    project = tomllib.loads(
        (ROOT / "bridge_service" / "pyproject.toml").read_text(encoding="utf-8")
    )
    requirements = [
        Requirement(value)
        for value in project["project"]["dependencies"]
        if value.startswith("fastapi")
    ]
    assert len(requirements) == 1
    for broken_version in ("0.142.0", "0.142.1"):
        assert not requirements[0].specifier.contains(broken_version), (
            "external Bridge installs must exclude FastAPI's broken automatic "
            "OpenTelemetry startup releases"
        )


def test_deployed_runtime_covers_the_bridge_fastapi_floor() -> None:
    project = tomllib.loads(
        (ROOT / "bridge_service" / "pyproject.toml").read_text(encoding="utf-8")
    )
    fastapi_requirements = [
        requirement
        for requirement in project["project"]["dependencies"]
        if requirement.startswith("fastapi")
    ]
    assert len(fastapi_requirements) == 1
    floor_match = re.fullmatch(
        r"fastapi>=(\d+)\.(\d+)\.(\d+)",
        fastapi_requirements[0],
    )
    assert floor_match, "the bridge FastAPI floor must use a reviewable stable version"

    runtime = (ROOT / "codex_bridge_app" / "requirements-runtime.txt").read_text(
        encoding="utf-8"
    )
    pins = re.findall(r"(?m)^fastapi==(\d+)\.(\d+)\.(\d+) \\$", runtime)
    assert len(pins) == 1, "the deployed App runtime must contain one FastAPI pin"
    assert tuple(map(int, pins[0])) >= tuple(map(int, floor_match.groups())), (
        "regenerate the deployed App requirements after raising the bridge floor"
    )


def test_deployed_runtime_satisfies_all_bridge_dependencies() -> None:
    project = tomllib.loads(
        (ROOT / "bridge_service" / "pyproject.toml").read_text(encoding="utf-8")
    )
    requirements = [
        Requirement(requirement) for requirement in project["project"]["dependencies"]
    ]
    runtime = (ROOT / "codex_bridge_app" / "requirements-runtime.txt").read_text(
        encoding="utf-8"
    )
    pin_matches: list[tuple[str, str]] = []
    for line in runtime.splitlines():
        if not line.endswith(" \\"):
            continue
        match = re.fullmatch(
            r"([A-Za-z0-9][A-Za-z0-9._-]*)==([^\s\\]+)", line[:-2]
        )
        if match is not None:
            pin_matches.append(match.groups())
    pins = {
        canonicalize_name(package): Version(version)
        for package, version in pin_matches
    }
    assert len(pins) == len(pin_matches), "runtime packages must have unique pins"

    missing = sorted(
        requirement.name
        for requirement in requirements
        if canonicalize_name(requirement.name) not in pins
    )
    assert not missing, f"deployed App runtime is missing Bridge dependencies: {missing}"

    incompatible = {
        requirement.name: (
            str(pins[canonicalize_name(requirement.name)]),
            str(requirement.specifier),
        )
        for requirement in requirements
        if not requirement.specifier.contains(
            pins[canonicalize_name(requirement.name)], prereleases=True
        )
    }
    assert not incompatible, (
        "regenerate the deployed App requirements after changing Bridge dependencies: "
        f"{incompatible}"
    )


def test_dependabot_and_codeowners_cover_ci_policy() -> None:
    dependabot = _load(ROOT / ".github" / "dependabot.yml")
    assert "multi-ecosystem-groups" not in dependabot

    updates = dependabot.get("updates")
    assert isinstance(updates, list) and len(updates) == 5
    ecosystem_directories = [
        (item.get("package-ecosystem"), item.get("directory"))
        for item in updates
        if isinstance(item, dict)
    ]
    assert len(ecosystem_directories) == len(set(ecosystem_directories)), (
        "each Dependabot ecosystem/directory pair must have exactly one owner"
    )
    github_actions = [
        item
        for item in updates
        if isinstance(item, dict) and item.get("package-ecosystem") == "github-actions"
    ]
    assert github_actions == [
        {
            "package-ecosystem": "github-actions",
            "directory": "/",
            "schedule": {"interval": "weekly"},
            "open-pull-requests-limit": 5,
        }
    ], "GitHub Actions must stay standalone for one-dependency policy checks"

    grouped_updates = [
        item
        for item in updates
        if isinstance(item, dict)
        and item.get("package-ecosystem") not in {"github-actions", "docker"}
    ]
    assert len(grouped_updates) == 3
    assert all(
        "multi-ecosystem-group" not in item
        and "patterns" not in item
        and item.get("schedule") == {"interval": "weekly"}
        for item in grouped_updates
    ), "npm and pip update entries must own separate weekly configuration"

    root_npm = next(
        item
        for item in updates
        if isinstance(item, dict)
        and item.get("package-ecosystem") == "npm"
        and item.get("directory") == "/"
    )
    assert root_npm.get("groups") == {
        "production-patch-minor": {
            "dependency-type": "production",
            "patterns": ["*"],
            "update-types": ["minor", "patch"],
        }
    }, "production npm patch/minor updates should remain grouped for manual review"
    assert root_npm.get("ignore") == [
        {
            "dependency-name": "jsdom",
            "update-types": ["version-update:semver-major"],
        }
    ], "jsdom majors must not silently raise the repository's supported Node floor"

    root_pip = next(
        item
        for item in updates
        if isinstance(item, dict)
        and item.get("package-ecosystem") == "pip"
        and item.get("directory") == "/"
    )
    expected_pytest_ignore = {
        "dependency-name": "pytest",
        "versions": [">=9.2.1"],
    }
    assert root_pip.get("groups") == {
        "root-pip-patch-minor": {
            "patterns": ["*"],
            "update-types": ["minor", "patch"],
        }
    }, "root pip patch/minor updates should be grouped for manual review"
    assert root_pip.get("ignore") == [
        {"dependency-name": "gazetteer-matcher", "versions": [">=1.1.1"]},
        {"dependency-name": "home-assistant-intents", "versions": [">=2026.12.2"]},
    ], (
        "the root test fixture must remain updatable; only gazetteer-matcher and "
        "home-assistant-intents wait for the versions that Home Assistant requires"
    )

    assert not any(
        isinstance(item, dict)
        and item.get("package-ecosystem") == "pip"
        and item.get("directory") == "/codex_bridge_app"
        for item in updates
    )

    bridge_pip = next(
        item
        for item in updates
        if isinstance(item, dict)
        and item.get("package-ecosystem") == "pip"
        and item.get("directory") == "/bridge_service"
    )
    assert bridge_pip.get("groups") == {
        "bridge-service-pip-patch-minor": {
            "patterns": ["*"],
            "update-types": ["minor", "patch"],
        }
    }, "Bridge pip patch/minor updates should be grouped for manual review"
    assert bridge_pip.get("ignore") == [
        {"dependency-name": "httpx", "versions": [">=0.29.0"]},
        {"dependency-name": "pydantic", "versions": [">=2.13.5"]},
        expected_pytest_ignore,
        {"dependency-name": "pytest-asyncio", "versions": [">=1.5.1"]},
        {"dependency-name": "python-dateutil", "versions": [">=3"]},
        {"dependency-name": "pyyaml", "versions": [">=6.0.4"]},
    ], (
        "httpx, Pydantic, pytest plugins, dateutil and PyYAML must move with the "
        "pinned Home Assistant test fixture"
    )

    docker_updates = [
        item
        for item in updates
        if isinstance(item, dict) and item.get("package-ecosystem") == "docker"
    ]
    assert docker_updates == [
        {
            "package-ecosystem": "docker",
            "directory": "/codex_bridge_app",
            "schedule": {"interval": "weekly"},
            "open-pull-requests-limit": 2,
        }
    ], "base-image updates must stay separate from independently mergeable updates"

    codeowners = ROOT / ".github" / "CODEOWNERS"
    assert codeowners.is_file()
    rules = [
        line.split()
        for line in codeowners.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    ]
    assert any(
        tokens
        and tokens[0].startswith(".github/")
        and any(token.startswith("@") for token in tokens[1:])
        for tokens in rules
    )
    assert any(
        "@herbertmt978" in token.lower() for tokens in rules for token in tokens[1:]
    )


def test_dependabot_automerge_stays_narrow_and_never_executes_pr_code() -> None:
    document, source = _workflow("dependabot-automerge")
    assert document["on"] == {
        "pull_request": {
            "types": [
                "opened",
                "reopened",
                "synchronize",
                "ready_for_review",
                "converted_to_draft",
            ]
        }
    }

    manage = document["jobs"]["manage"]
    assert manage["permissions"] == {
        "contents": "write",
        "pull-requests": "write",
    }
    condition = manage["if"]
    for required_guard in (
        "github.repository == 'Herbertmt978/HA_Codex_Bridge'",
        "github.event.pull_request.user.login == 'dependabot[bot]'",
        "github.event.pull_request.base.ref == github.event.repository.default_branch",
        "github.event.pull_request.head.repo.full_name == github.repository",
        "dependabot/github_actions/",
        "dependabot/npm_and_yarn/",
    ):
        assert required_guard in condition

    external_actions = [action for action in _walk_uses(document) if not action.startswith("./")]
    assert external_actions == [
        "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
        "dependabot/fetch-metadata@25dd0e34f4fe68f24cc83900b1fe3fe149efef98",
    ]
    steps = manage["steps"]
    run_step_names = [step.get("name") for step in steps if "run" in step]
    assert run_step_names == [
        "Clear stale automatic merge request",
        "Check automatic merge policy",
        "Queue eligible update for automatic merge",
    ], "privileged execution steps must stay within the reviewed trusted-base policy"
    clear_index = next(
        index
        for index, step in enumerate(steps)
        if step.get("name") == "Clear stale automatic merge request"
    )
    checkout_index = next(
        index
        for index, step in enumerate(steps)
        if step.get("name") == "Check out trusted base policy only"
    )
    metadata_index = next(
        index
        for index, step in enumerate(steps)
        if step.get("name") == "Read Dependabot metadata"
    )
    policy_index = next(
        index
        for index, step in enumerate(steps)
        if step.get("name") == "Check automatic merge policy"
    )
    assert clear_index < checkout_index < metadata_index < policy_index

    checkout = steps[checkout_index]
    assert checkout["uses"] == external_actions[0]
    assert checkout["with"] == {
        "ref": "${{ github.event.pull_request.base.sha }}",
        "fetch-depth": 1,
        "persist-credentials": False,
        "submodules": False,
    }, "privileged workflow policy must come only from the trusted base commit"
    assert "ref: ${{ github.event.pull_request.base.sha }}" in source
    assert "ref: ${{ github.event.pull_request.head.sha }}" not in source
    assert '"$PR_HEAD_SHA"' not in str(checkout.get("with", {}))
    assert source.count('gh api "repos/${GITHUB_REPOSITORY}/contents/') == 4, (
        "candidate package files may only be fetched as data at the two explicit paths"
    )
    for forbidden_route in (
        "gh pr checkout",
        "gh pr diff",
        "git checkout",
        "git fetch",
        "gh run download",
        "npm run",
        "npm install",
        "npm ci",
        "npx ",
    ):
        assert forbidden_route not in source
    for required_policy in (
        '"$MAINTAINER_CHANGES" != "false"',
        '"$PACKAGE_ECOSYSTEM" != "npm_and_yarn"',
        "version-update:semver-patch|version-update:semver-minor",
        'if [[ ! "$NEW_VERSION" =~ ^v?(0|[1-9][0-9]*)',
        '"$dependency_count" -ne 1',
        'gh api "repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}/files" --paginate --slurp',
        'contents/package.json?ref=${PR_BASE_SHA}',
        'contents/package.json?ref=${PR_HEAD_SHA}',
        'PR_BASE_SHA: ${{ github.event.pull_request.base.sha }}',
        'PR_HEAD_SHA: ${{ github.event.pull_request.head.sha }}',
        '--actions-files "$dependency_name" "$changed_files"',
        'node scripts/dependabot_automerge_policy.mjs \\',
        'gh pr merge --auto --squash --match-head-commit "$PR_HEAD_SHA" "$PR_URL"',
    ):
        assert required_policy in source
