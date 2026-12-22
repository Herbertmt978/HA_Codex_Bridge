import { refreshScheduleForm, scheduleFormValues } from "./scheduled-tasks.js";
import { GoalControls, goalStyles } from "./goal-controls.js";
import { BottomPaneResize, bottomPaneResizeStyles } from "./bottom-pane-resize.js";
import { CompactComposer, compactComposerStyles } from "./compact-composer.js";
import { contextUsage } from "./context-usage.js";
import { durationLimit, renderUsageHistory } from "./task-usage.js";
import { renderAssistantMarkdown, assistantMarkdownStyles, fencedCodeParts } from "./markdown.js";
import { mathSourceActions } from "./assistant-math.js";
import { renderCodeBlock } from "./code-blocks.js";
import { selectedMessagePassageResult, attributedMessageQuote } from "./message-actions.js";
import { ChatContextController, chatContextStyles } from "./chat-context.js";
import { DraftRecoveryStore } from "./draft-recovery.js";
import { WorkspaceContextController } from "./workspace-context.js";
import { highlightedConversationText, highlightConversationMessage, clearConversationHighlights } from "./conversation-highlights.js";
import { authenticatedChatUrl, chatResources } from "./chat-resources.js";
import { fetchHomeAssistantApi } from "./ha-http.js";
import { WorkspaceTerminalView, terminalCss } from "./workspace-terminal.js";
import { SELECTION_STYLES } from "./selection.js";
import { HOST_MODE, HOST_LABEL, renderHostAccessDialog } from "./host-access.js";
import { DEFAULT_PREFERENCES, normalisePreferences, readPreferences, savePreferences } from "./panel-preferences.js";
import { acceptEvent, acceptEvents, createEventStreamState } from "./event-stream.js";
import { INFO_TABS, getInfoCenterViewModel } from "./info-center.js";
import { MAX_RETAINED_EVENTS, MAX_STREAMING_MESSAGE_CHARS, parseEvents, snapshotCursor } from "./protocol.js";
import {
  PDF_PREVIEW_MAX_SCALE,
  PDF_PREVIEW_MIN_SCALE,
  loadPdfDocument,
  renderPdfPage,
  visiblePdfPageCount,
} from "./pdf-preview.js";
import { getRunActivityViewModel, getSafeRunFailureMessage } from "./run-activity.js";
import { projectConversationTurns, projectTranscriptMessages, readConversationBookmarks, saveConversationBookmarks } from "./conversation-timeline.js";
import { activePlanText, projectCompletedPlanMessages } from "./plan-content.js";
import { InlineImageController, inlineImageCss, isInlineImage } from "./inline-images.js";
import {
  PDF_MIME_TYPE,
  createPreviewElement,
  hasValidPdfHeader,
  isPdfArtifactCandidate,
  previewDescriptor,
  sanitizeBlobUrl,
  sanitizeFilename,
} from "./safe-dom.js";
import { uploadResumableFile } from "./uploads.js";
import { fileTypeIconMarkup } from "./file-type-icons.js";
import { getAuthViewModel, normalizePlanType, renderAuth } from "./views/auth.js";
import { getApprovalViewModel, renderApproval } from "./views/approval.js";
import { collectMcpContent, collectMcpDraft, renderMcpElicitation } from "./views/mcp-elicitation.js";
import { getOnboardingViewModel, renderOnboarding } from "./views/onboarding.js";
import { getRuntimeStripViewModel, renderRuntimeStrip } from "./views/runtime-strip.js";
import { collectUserInputAnswers, getUserInputViewModel, renderUserInput } from "./views/user-input.js";
import { DESTINATIONS, buildAutomationPayload, buildAutomationUpdatePayload, createDesktopFeatureState, normalizeDesktopError, normalizeDesktopList, normalizeMarketplacesResponse, normalizePluginsResponse, normalizeSkillsResponse, renderDesktopFeatureSurface, syncDesktopFeatureDrafts } from "./desktop-features.js";
import { readMcpCredential, clearMcpSecrets, validStdioPackage, supportsHaMcpShortcut, normalizeHaMcpShortcut } from "./mcp-setup.js";
import { supportsCommunityMcp, normalizeCommunityMcp } from "./community-mcp.js";
import { proposeAutomationEditDescription, proposeScheduleDescription } from "./schedule-language.js";
import { buildSchedule } from "./scheduled-tasks.js";
import { ChatContextMenu, chatMenuCss } from "./chat-context-menu.js";
import { ChildAgentsView, childAgentsCss } from "./child-agents.js";

const PANEL_VERSION = "1.13.25";
const STREAMING_RENDER_INTERVAL_MS = 200;
const ASSIST_PROMPT_MESSAGE = "This chat is managed by Home Assistant Assist and cannot be messaged here. Continue in Assist, or start a new chat.";
const DOWNLOAD_HANDOFF_GRACE_MS = 60_000;
const PREPARED_DOWNLOAD_TTL_MS = 60_000;
const SYSTEM_EVENT_SCOPES = Object.freeze(["auth", "runtime"]);
const AUTH_VERIFICATION_HOSTS = new Set([
  "auth.openai.com",
  "chatgpt.com",
  "platform.openai.com",
]);
const AUTH_ACTION_IDS = new Set([
  "start-auth-login",
  "open-chatgpt",
  "cancel-sign-in",
  "confirm-sign-out",
  "sign-out",
  "refresh-auth-status",
  "copy-auth-code",
]);
const AUTH_POLL_INTERVAL_MS = 2000;
const CREATED_THREAD_REFRESH_GRACE_MS = 5000;
const MODE_OPTIONS = [
  {
    value: "observe",
    label: "Observe",
    description: "Read-only workspace access; asks before commands; network access stays off.",
  },
  {
    value: "edit",
    label: "Edit",
    description: "Workspace edits are allowed; commands still require approval; network access stays off.",
  },
  {
    value: "full-auto",
    label: "Full auto",
    description: "Workspace changes run automatically; network and private host paths remain blocked.",
  },
  { value: HOST_MODE, label: HOST_LABEL, description: "Optional root access to HAOS files, credentials, services and the network. Requires the Host Access App and acknowledgement." },
];

const INTERACTION_EVENT_TYPES = new Set([
  "interaction.created",
  "interaction.resolved",
  "interaction.expired",
  "interaction.outcome_unknown",
]);
const INTERACTION_ERROR_CODES = new Set([
  "interaction_already_resolved",
  "interaction_kind_mismatch",
  "interaction_not_found",
  "interaction_outcome_unknown",
  "interaction_stale",
  "interaction_thread_mismatch",
  "runtime_request_conflict",
  "turn_changed",
]);
const ARTIFACT_PREVIEW_MAX_BYTES = 512 * 1024;
const ARTIFACT_PREVIEW_MAX_LABEL = "512 KB";
const PDF_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;
const PDF_PREVIEW_MAX_LABEL = "8 MB";
const OFFICE_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;
const GENERATED_IMAGE_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;
const GENERATED_IMAGE_PREVIEW_MAX_LABEL = "8 MB";
const ARTIFACT_RESERVATION_CONFLICT_CODE = "reservation_conflict";
const ARTIFACT_REFRESH_RETRY_MAX_ATTEMPTS = 3;
const ARTIFACT_REFRESH_RETRY_DELAYS_MS = Object.freeze([500, 1000, 2000]);
const QUESTION_LINK_INTERACTION_ID = /^[A-Za-z0-9_.:-]{1,128}$/u;
const QUESTION_LINK_THREAD_ID = /^[A-Za-z0-9_.:-]{1,200}$/u;

function isGeneratedImageArtifact(artifact) {
  return artifact?.source === "generated_image";
}

function displayArtifactFilename(value, fallback = "Generated image") {
  const basename = String(value ?? "").replaceAll("\\", "/").split("/").pop();
  return sanitizeFilename(basename, fallback);
}

function displayArtifactMime(value) {
  const mime = String(value ?? "").split(";", 1)[0].trim();
  return mime.slice(0, 120) || "image";
}

function displayArtifactType(artifact) {
  const filename = displayArtifactFilename(artifact?.filename || artifact?.relative_path, "file");
  const extension = filename.includes(".") ? filename.split(".").pop().toLowerCase() : "";
  if (["doc", "docx", "odt", "rtf"].includes(extension)) return "Word document";
  if (["xls", "xlsx", "ods"].includes(extension)) return "Spreadsheet";
  if (extension === "csv") return "CSV file";
  if (extension === "pdf") return "PDF document";
  if (["ppt", "pptx", "odp"].includes(extension)) return "Presentation";
  if (["txt", "log"].includes(extension)) return "Text document";
  if (extension === "md") return "Markdown document";
  if (["png", "jpg", "jpeg", "gif", "webp"].includes(extension)) return "Image";
  if (extension === "zip") return "ZIP archive";
  return extension && extension.length <= 8 ? `${extension.toUpperCase()} file` : "File";
}

function isOfficePreviewCandidate(artifact, capabilities) {
  if (!capabilities?.includes("office_preview_v1")) return false;
  const name = displayArtifactFilename(artifact?.filename || artifact?.relative_path, "file").toLowerCase();
  return [".docx", ".xlsx", ".pptx"].some((extension) => name.endsWith(extension));
}

function normaliseOfficePreview(value, artifact) {
  if (!value || !["document", "spreadsheet", "presentation"].includes(value.kind)) {
    throw new Error("Invalid Office preview");
  }
  let remaining = 30_000;
  const safeText = (input) => {
    if (typeof input !== "string") throw new Error("Invalid Office preview text");
    const text = input.slice(0, Math.min(remaining, 30_000));
    remaining -= text.length;
    return text;
  };
  const paragraphs = (input) => {
    if (!Array.isArray(input)) throw new Error("Invalid Office preview paragraphs");
    return input.slice(0, 200).map(safeText);
  };
  const common = { artifactId: artifact.artifact_id, filename: displayArtifactFilename(artifact.filename), kind: value.kind, truncated: value.truncated === true };
  if (value.kind === "document") return { ...common, paragraphs: paragraphs(value.paragraphs) };
  if (value.kind === "presentation") {
    if (!Array.isArray(value.slides)) throw new Error("Invalid Office preview slides");
    return { ...common, slides: value.slides.slice(0, 5).map((slide, index) => ({
      name: `Slide ${index + 1}`, paragraphs: paragraphs(slide?.paragraphs),
    })) };
  }
  if (!Array.isArray(value.sheets)) throw new Error("Invalid Office preview sheets");
  return { ...common, sheets: value.sheets.slice(0, 3).map((sheet, index) => {
    if (!Array.isArray(sheet?.rows)) throw new Error("Invalid Office preview rows");
    return { name: `Sheet ${index + 1}`, rows: sheet.rows.slice(0, 100).map((row) => {
      if (!Array.isArray(row)) throw new Error("Invalid Office preview cells");
      return row.slice(0, 20).map(safeText);
    }) };
  }) };
}

function isStandaloneArtifactLink(text, artifacts) {
  const match = /^\[[^\]\r\n]{1,240}\]\(<([^<>\r\n]+)>\)\.?$/.exec(String(text ?? "").trim());
  if (!match) return false;
  const target = match[1].replaceAll("\\", "/");
  const targetName = displayArtifactFilename(target);
  return artifacts.some((artifact) => [artifact?.filename, artifact?.relative_path]
    .some((value) => typeof value === "string" && (
      value.replaceAll("\\", "/") === target || displayArtifactFilename(value) === targetName
    )));
}

function canDeferArtifactRefresh(error) {
  return artifactErrorCode(error) === ARTIFACT_RESERVATION_CONFLICT_CODE;
}

function artifactErrorCandidates(error) {
  return [
    error,
    error?.body,
    error?.body?.error,
    error?.error,
    error?.detail,
  ];
}

function artifactErrorCode(error) {
  for (const candidate of artifactErrorCandidates(error)) {
    if (candidate && typeof candidate === "object" && candidate.code != null) {
      return String(candidate.code).trim().toLowerCase();
    }
  }
  return "";
}

function artifactPreviewLimit(artifact) {
  if ([".docx", ".xlsx", ".pptx"].some((extension) =>
    displayArtifactFilename(artifact?.filename || artifact?.relative_path, "file").toLowerCase().endsWith(extension))) {
    return { bytes: OFFICE_PREVIEW_MAX_BYTES, label: "8 MB" };
  }
  if (isPdfArtifactCandidate(artifact)) {
    return { bytes: PDF_PREVIEW_MAX_BYTES, label: PDF_PREVIEW_MAX_LABEL };
  }
  return isGeneratedImageArtifact(artifact)
    ? { bytes: GENERATED_IMAGE_PREVIEW_MAX_BYTES, label: GENERATED_IMAGE_PREVIEW_MAX_LABEL }
    : { bytes: ARTIFACT_PREVIEW_MAX_BYTES, label: ARTIFACT_PREVIEW_MAX_LABEL };
}

function artifactPreviewSizeState(artifact) {
  const sizeBytes = artifact?.size_bytes;
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
    return "unknown";
  }
  return sizeBytes <= artifactPreviewLimit(artifact).bytes ? "within-limit" : "oversized";
}

function isAutoPreviewCandidate(artifact) {
  return (
    artifactPreviewSizeState(artifact) === "within-limit"
    && (
      previewDescriptor(artifact, { type: artifact?.mime_type || "" }).kind !== "binary"
      || isPdfArtifactCandidate(artifact)
    )
  );
}

function previewUnavailableMessage(artifact, sizeState) {
  if (sizeState === "oversized") {
    return `Preview limited to files up to ${artifactPreviewLimit(artifact).label}. Download it to view the full file.`;
  }
  return "Preview unavailable because the file size is unknown. Download it to view the full file.";
}

async function readBoundedPreviewResponse(response, maximumBytes) {
  const contentLengthValue = response.headers?.get?.("Content-Length");
  if (typeof contentLengthValue === "string" && /^\d+$/u.test(contentLengthValue)) {
    const contentLength = Number(contentLengthValue);
    if (!Number.isSafeInteger(contentLength) || contentLength > maximumBytes) {
      try {
        await response.body?.cancel?.();
      } catch {
        // The response is being rejected; cancellation is best effort only.
      }
      return null;
    }
  }
  const reader = response.body?.getReader?.();
  if (!reader) return null;
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!ArrayBuffer.isView(value)) {
        try {
          await reader.cancel();
        } catch {
          // The byte cap still wins when response cancellation is unavailable.
        }
        return null;
      }
      const chunk = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      total += chunk.byteLength;
      if (total > maximumBytes) {
        try {
          await reader.cancel();
        } catch {
          // The byte cap still wins when response cancellation is unavailable.
        }
        return null;
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock?.();
  }
  const contentType = String(response.headers?.get?.("Content-Type") || "application/octet-stream")
    .split(";", 1)[0]
    .trim()
    .slice(0, 120) || "application/octet-stream";
  return new Blob(chunks, { type: contentType });
}

const template = document.createElement("template");
template.innerHTML = `
  <style>
    ${assistantMarkdownStyles}
    ${goalStyles}
    #transcript-search { padding: 8px; }
    #attention-inbox[hidden] { display: none !important; }
    #attention-inbox { padding: 8px 12px; }
    #attention-inbox summary { cursor: pointer; font-weight: 600; padding: 8px 0; }
    ${chatContextStyles}
    #conversation-search[hidden] { display: none !important; }
    #conversation-search { padding: 8px 16px; border-bottom: 1px solid var(--border-color); }
    #conversation-search .row-actions { flex-wrap: wrap; }
    #conversation-search input { min-width: 100px; width: 180px; max-width: 100%; min-height: 32px; padding: 6px 8px; font-size: var(--font-control-size); }
    #conversation-search-preview { overflow-wrap: anywhere; white-space: pre-wrap; margin: 6px 0 0; }
    #conversation-search-preview:empty { display: none; }
    #conversation-search mark, .message-content mark.conversation-text-match { color: var(--text-color); background: var(--accent-soft); box-shadow: 0 0 0 1px var(--accent-color); }
    .message.conversation-search-target { outline: 2px solid var(--accent-color); outline-offset: 2px; }
    .transcript-search-result { display: flex; flex-direction: column; text-align: left; width: 100%; margin: 6px 0; white-space: normal; overflow-wrap: anywhere; }
    #collaboration-controls { flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 6px; }
    #web-search-availability { flex-basis: 100%; font-size: var(--font-caption-size); }
    #collaboration-controls[hidden], #prompt-queue[hidden], #git-composer-review[hidden], #git-review-button[hidden], #implement-plan-button[hidden], #plan-availability[hidden], #git-context[hidden], #draft-recovery-controls[hidden] { display: none !important; }
    #prompt-queue { max-height: 220px; overflow: auto; padding: 8px; }
    .queued-prompt textarea { display: block; width: 100%; box-sizing: border-box; }
    #git-context { flex-wrap: wrap; min-width: 0; overflow-wrap: anywhere; }
    #git-context-status { min-width: 0; }
    #git-context-files { flex-basis: 100%; min-width: 0; }
    #git-context-files summary { cursor: pointer; padding: 6px; min-height: 32px; }
    @media (max-width: 700px) { #git-context-files summary { min-height: 44px; } }
    #git-review { padding: 10px; min-width: 0; }
    #git-review .row-actions { flex-wrap: wrap; }
    #git-review .composer-utility { flex-wrap: wrap; }
    #task-usage[hidden], #elapsed-limit-control[hidden], #elapsed-limit-note[hidden] { display: none !important; }
    #task-usage { padding: 10px; min-width: 0; }
    #task-usage .row-actions { flex-wrap: wrap; }
    #task-usage .composer-utility { flex-wrap: wrap; }
    #task-usage-results { overflow: auto; max-height: 28rem; }
    .task-usage-table-scroll { max-width: 100%; overflow-x: auto; }
    .task-usage-table-scroll:focus-visible { outline: 2px solid var(--accent-color); outline-offset: -2px; }
    .task-usage-table { width: 100%; min-width: 42rem; border-collapse: collapse; font: inherit; }
    .task-usage-table td:nth-child(2) { max-width: 18rem; overflow-wrap: anywhere; }
    .task-usage-table caption { text-align: start; padding: 8px 0; }
    .task-usage-table th, .task-usage-table td { text-align: start; padding: 8px; border-bottom: 1px solid var(--border-color); }
    #git-review input { min-width: 0; width: 180px; max-width: 100%; min-height: 32px; padding: 6px 8px; font-size: var(--font-control-size); }
    #git-review-scope { min-height: 32px; }
    #git-review-results > p { margin: 8px 0; }
    .git-diff { max-width: 100%; overflow: auto; white-space: pre; font-size: 12px; }
    #git-review summary { overflow-wrap: anywhere; cursor: pointer; padding: 6px; }
    ${SELECTION_STYLES}
    :host {
      --font-ui: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --font-body-size: 14px;
      --font-control-size: 13px;
      --font-caption-size: 12px;
      --icon-size: 18px;
      --icon-small-size: 16px;
      --panel-bg: var(--primary-background-color, #f5f7fb);
      --surface-bg: var(--ha-card-background, var(--card-background-color, var(--primary-background-color, #ffffff)));
      --surface-alt: var(--secondary-background-color, color-mix(in srgb, var(--surface-bg) 94%, var(--panel-bg) 6%));
      --surface-muted: var(--input-fill-color, var(--secondary-background-color, color-mix(in srgb, var(--surface-bg) 92%, var(--panel-bg) 8%)));
      --border-color: var(--divider-color, color-mix(in srgb, var(--secondary-text-color, #667085) 24%, var(--surface-bg) 76%));
      --text-color: var(--primary-text-color, #151b29);
      --muted-color: var(--secondary-text-color, #667085);
      --accent-color: var(--primary-color, #28a0f0);
      --rail-bg: color-mix(in srgb, var(--surface-bg) 90%, #dff4c1 10%);
      --canvas-bg: color-mix(in srgb, var(--surface-bg) 99%, var(--text-color) 1%);
      --context-bg: color-mix(in srgb, var(--surface-bg) 95%, var(--text-color) 5%);
      --focus-ring-color: color-mix(in srgb, var(--accent-color) 74%, var(--surface-bg) 26%);
      --focus-ring-contrast: var(--surface-bg);
      --brand-cyan: #64748b;
      --brand-blue: #475569;
      --brand-violet: #475569;
      --brand-emerald: #1dbf73;
      --brand-amber: #f59e0b;
      --accent-soft: color-mix(in srgb, var(--accent-color) 12%, var(--surface-bg) 88%);
      --danger-color: var(--error-color, #e25563);
      --accent-surface: color-mix(in srgb, var(--accent-color) 9%, var(--surface-bg) 91%);
      --danger-surface: color-mix(in srgb, var(--danger-color) 11%, var(--surface-bg) 89%);
      --warning-surface: color-mix(in srgb, var(--brand-amber) 10%, var(--surface-bg) 90%);
      --success-surface: color-mix(in srgb, var(--brand-emerald) 10%, var(--surface-bg) 90%);
      --conversation-width: 960px;
      --panel-safe-area-top: max(env(safe-area-inset-top, 0px), var(--safe-area-inset-top, 0px));
      --shadow-soft: 0 1px 2px rgba(15, 23, 42, 0.06);
      --shadow-card: 0 2px 8px rgba(15, 23, 42, 0.06);
      display: block;
      height: 100%;
      min-height: 0;
      color: var(--text-color);
      font-family: var(--font-ui);
      font-size: var(--font-body-size);
      font-weight: 400;
      line-height: 1.5;
    }

    :host(:fullscreen) {
      width: 100vw;
      height: 100dvh;
    }

    :host([data-panel-theme="light"]) {
      color-scheme: light;
      --panel-bg: #f5f7fb; --surface-bg: #ffffff; --surface-alt: #f2f4f7;
      --surface-muted: #eef1f5; --border-color: #d4dae2; --text-color: #151b29;
      --muted-color: #596579; --accent-color: #087bab;
    }
    :host([data-panel-theme="dark"]) {
      color-scheme: dark;
      --panel-bg: #15181d; --surface-bg: #1d2128; --surface-alt: #292f38;
      --surface-muted: #252b34; --border-color: #454e5c; --text-color: #f0f2f6;
      --muted-color: #b5bfcd; --accent-color: #70c7ee;
    }
    :host([data-text-size="large"]) .bubble-text,
    :host([data-text-size="large"]) .composer textarea { font-size: 18px; }
    :host([data-text-size="larger"]) .bubble-text,
    :host([data-text-size="larger"]) .composer textarea { font-size: 20px; }
    :host([data-motion="reduced"]) *,
    :host([data-motion="reduced"]) *::before,
    :host([data-motion="reduced"]) *::after {
      animation: none !important; transition: none !important; scroll-behavior: auto !important;
    }

    :host(:fullscreen) .rail-pane {
      background: linear-gradient(
        180deg,
        color-mix(in srgb, var(--surface-bg) 91%, #dff4c1 9%) 0%,
        color-mix(in srgb, var(--surface-bg) 95%, #dff4c1 5%) 64%,
        color-mix(in srgb, var(--surface-bg) 90%, #fff0a8 10%) 100%
      );
    }

    @media (min-width: 1121px) {
      :host(:fullscreen) .side-pane {
        margin: 10px 10px 10px 0;
        border: 1px solid var(--border-color);
        border-radius: 14px;
        box-shadow: 0 10px 30px color-mix(in srgb, var(--text-color) 9%, transparent);
      }
    }

    * {
      box-sizing: border-box;
    }

    button,
    input,
    textarea,
    select {
      font: inherit;
      color: inherit;
    }

    button {
      border: 1px solid var(--border-color);
      background: var(--surface-bg);
      border-radius: 8px;
      cursor: pointer;
      padding: 0;
      transition: border-color 120ms ease, background 120ms ease, color 120ms ease, box-shadow 120ms ease, transform 120ms ease;
    }

    button:where(:hover:not(:disabled)) {
      border-color: color-mix(in srgb, var(--accent-color) 55%, var(--border-color) 45%);
      background: color-mix(in srgb, var(--surface-bg) 92%, var(--accent-soft) 8%);
    }

    /* Text actions share a layout even when rendered inside nested cards. */
    .panel-button,
    .text-button,
    .secondary-button,
    .banner-action,
    .panel-form .send-button,
    .confirmation-actions > button,
    .auth-actions button,
    .onboarding-stage button,
    .decision-actions button {
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      min-height: 40px;
      height: auto;
      max-width: 100%;
      padding: 9px 14px;
      border-radius: 10px;
      font-size: var(--font-control-size);
      font-weight: 500;
      line-height: 1.4;
      text-align: center;
      white-space: normal;
      overflow-wrap: anywhere;
    }

    .panel-button {
      justify-self: start;
      color: var(--text-color);
    }

    .panel-button-primary {
      background: color-mix(in srgb, var(--accent-color) 62%, black 38%);
      border-color: transparent;
      color: white;
    }

    .panel-button-primary:hover:not(:disabled) {
      background: color-mix(in srgb, var(--accent-color) 54%, black 46%);
      border-color: transparent;
    }

    button:disabled,
    input:disabled,
    textarea:disabled,
    select:disabled {
      cursor: not-allowed;
      opacity: 0.58;
    }

    input,
    textarea,
    select {
      border: 1px solid var(--border-color);
      background: var(--surface-bg);
      border-radius: 8px;
      outline: none;
    }

    input:focus,
    textarea:focus,
    select:focus {
      border-color: color-mix(in srgb, var(--accent-color) 68%, var(--surface-bg) 32%);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-color) 14%, transparent);
    }

    button:focus-visible,
    input:focus-visible,
    textarea:focus-visible,
    select:focus-visible {
      outline: 2px solid var(--focus-ring-contrast);
      outline-offset: 2px;
      box-shadow: 0 0 0 4px var(--focus-ring-color);
    }

    .shell {
      display: grid;
      grid-template-columns: minmax(228px, 278px) minmax(0, 1fr) minmax(228px, 286px);
      grid-template-rows: minmax(0, 1fr);
      gap: 12px;
      height: 100%;
      max-height: none;
      min-height: 0;
      overflow: hidden;
      padding: 12px;
      background:
        linear-gradient(135deg, color-mix(in srgb, var(--brand-cyan) 10%, transparent), transparent 34%),
        linear-gradient(180deg, color-mix(in srgb, var(--panel-bg) 92%, white 8%), var(--panel-bg));
    }

    .pane {
      position: relative;
      min-width: 0;
      min-height: 0;
      background: color-mix(in srgb, var(--surface-bg) 98%, #f5f8fd 2%);
      border: 1px solid var(--border-color);
      border-radius: 10px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      box-shadow: var(--shadow-soft);
    }

    .pane::before {
      content: "";
      position: absolute;
      inset: 0 0 auto 0;
      height: 3px;
      background: linear-gradient(90deg, var(--brand-cyan), var(--brand-blue), var(--brand-violet));
      opacity: 0.86;
      pointer-events: none;
      z-index: 1;
    }

    .rail-pane,
    .side-pane {
      position: relative;
    }

    .rail-header,
    .main-header,
    .side-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 14px 16px;
      border-bottom: 1px solid var(--border-color);
      background:
        linear-gradient(180deg, color-mix(in srgb, var(--surface-bg) 96%, #f1f7ff 4%), color-mix(in srgb, var(--surface-bg) 99%, #f8fbff 1%));
    }

    .title-block {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }

    .eyeline {
      font-size: var(--font-caption-size);
      color: var(--muted-color);
      text-transform: uppercase;
      letter-spacing: 0.08em;
    }

    .title {
      font-size: 17px;
      font-weight: 600;
      line-height: 1.2;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .account-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      width: fit-content;
      max-width: 100%;
      margin-top: 4px;
      padding: 4px 8px;
      border-radius: 999px;
      color: color-mix(in srgb, var(--accent-color) 78%, black 22%);
      background: linear-gradient(90deg, color-mix(in srgb, var(--brand-cyan) 13%, white 87%), color-mix(in srgb, var(--brand-blue) 10%, white 90%));
      border: 1px solid color-mix(in srgb, var(--accent-color) 22%, var(--border-color) 78%);
      font-size: var(--font-caption-size);
      font-weight: 600;
      line-height: 1.2;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .account-pill.unavailable {
      color: var(--muted-color);
      background: color-mix(in srgb, var(--surface-bg) 94%, #eef3fb 6%);
      border-color: var(--border-color);
    }

    .subline,
    .meta-line,
    .row-meta,
    .status-text,
    .empty-note,
    .timestamp,
    .label-text {
      font-size: var(--font-caption-size);
      color: var(--muted-color);
      line-height: 1.45;
    }

    .hidden {
      display: none !important;
    }

    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
      white-space: nowrap;
      border: 0;
    }

    .confirmation-layer[hidden],
    .information-layer[hidden] {
      display: none !important;
      pointer-events: none;
    }

    .tooltip-layer {
      position: fixed;
      z-index: 30;
      width: max-content;
      max-width: min(280px, calc(100vw - 16px));
      max-height: calc(100dvh - 16px);
      overflow-y: auto;
      padding: 6px 8px;
      border: 1px solid color-mix(in srgb, var(--text-color) 22%, var(--border-color) 78%);
      border-radius: 6px;
      background: color-mix(in srgb, var(--text-color) 94%, #000 6%);
      color: var(--surface-bg);
      box-shadow: 0 4px 14px rgba(15, 23, 42, 0.22);
      font-size: var(--font-caption-size);
      line-height: 1.35;
      pointer-events: none;
      text-align: center;
      overflow-wrap: anywhere;
    }

    .confirmation-layer,
    .information-layer {
      position: fixed;
      z-index: 40;
      inset: 0;
      display: grid;
      place-items: center;
      padding: 20px;
      background: rgba(15, 23, 42, 0.42);
    }

    .information-layer {
      z-index: 39;
    }

    .confirmation-dialog {
      width: min(100%, 430px);
      display: grid;
      gap: 12px;
      padding: 20px;
      border: 1px solid var(--border-color);
      border-radius: 12px;
      background: var(--surface-bg);
      box-shadow: 0 20px 54px rgba(15, 23, 42, 0.28);
    }

    .host-access-dialog { width: min(680px, calc(100vw - 32px)); max-height: calc(100dvh - 48px); overflow-y: auto; overscroll-behavior: contain; }
    .host-access-dialog h3 { font-size: 15px; margin: 20px 0 6px; }
    .host-access-dialog a { color: var(--text-color); text-decoration: underline; }
    .host-access-dialog .confirmation-actions { margin-top: 24px; flex-wrap: wrap; }
    .host-access-acknowledgement { display: flex; align-items: flex-start; gap: 12px; margin-top: 20px; line-height: 1.5; }
    .host-access-acknowledgement input { flex: 0 0 auto; width: 20px; height: 20px; margin-top: 2px; }
    .schedule-card.host-access-settings { padding: 24px; }
    .host-access-settings + .host-access-settings { margin-top: 0; }
    .host-access-settings a, .mcp-setup a, .mcp-stdio-settings a { color: var(--accent-color); overflow-wrap: anywhere; }
    .host-access-settings > button { margin: 8px 8px 0 0; }

    .confirmation-dialog h2,
    .confirmation-dialog p {
      margin: 0;
    }

    .confirmation-dialog h2 {
      font-size: 18px;
      line-height: 1.3;
    }

    .confirmation-dialog p {
      color: var(--muted-color);
      font-size: var(--font-body-size);
      line-height: 1.5;
    }

    .confirmation-actions {
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: 8px;
      margin-top: 4px;
    }

    .confirmation-delete {
      border-color: var(--danger-color);
      background: #111827;
      color: #ffffff;
    }

    .confirmation-delete:hover {
      border-color: var(--danger-color);
      background: #000000;
    }

    .information-dialog {
      width: min(100%, 680px);
      max-height: min(82vh, 760px);
      display: grid;
      grid-template-rows: auto minmax(0, 1fr);
      border: 1px solid var(--border-color);
      border-radius: 14px;
      background: var(--surface-bg);
      box-shadow: 0 24px 72px rgba(15, 23, 42, 0.3);
      overflow: hidden;
    }

    .information-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 16px 18px;
      border-bottom: 1px solid var(--border-color);
    }

    .information-head h2 {
      margin: 0;
      font-size: 18px;
      line-height: 1.3;
    }

    .information-content {
      display: grid;
      align-content: start;
      gap: 18px;
      min-height: 0;
      padding: 20px;
      overflow: auto;
    }

    .information-summary {
      margin: 0;
      color: var(--muted-color);
      font-size: var(--font-body-size);
      line-height: 1.55;
    }

    .information-list,
    .shortcut-list,
    .flow-list {
      display: grid;
      gap: 8px;
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .information-list li,
    .shortcut-row,
    .flow-list li {
      display: grid;
      gap: 5px;
      padding: 12px;
      border: 1px solid var(--border-color);
      border-radius: 9px;
      background: var(--surface-muted);
      color: var(--muted-color);
      font-size: var(--font-control-size);
      line-height: 1.45;
    }

    .shortcut-row {
      grid-template-columns: minmax(120px, auto) minmax(0, 1fr);
      align-items: center;
    }

    .shortcut-row kbd {
      width: fit-content;
      padding: 4px 7px;
      border: 1px solid var(--border-color);
      border-bottom-width: 2px;
      border-radius: 6px;
      background: var(--surface-bg);
      color: var(--text-color);
      font: inherit;
      font-weight: 600;
    }

    .information-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }

    .information-primary {
      background: color-mix(in srgb, var(--accent-color) 62%, black 38%);
      color: white;
      border-color: transparent;
    }

    .information-primary:hover:not(:disabled) {
      background: color-mix(in srgb, var(--accent-color) 54%, black 46%);
    }

    .section-scroll,
    .message-list,
    .side-scroll,
    .browse-list,
    .artifact-preview {
      overflow: auto;
      min-height: 0;
    }

    .section-scroll {
      overflow-x: hidden;
      overflow-y: auto;
      scrollbar-width: thin;
      scrollbar-color: color-mix(in srgb, var(--muted-color) 28%, transparent) transparent;
    }

    .section-scroll::-webkit-scrollbar {
      width: 8px;
    }

    .section-scroll::-webkit-scrollbar-track {
      background: transparent;
    }

    .section-scroll::-webkit-scrollbar-thumb {
      border: 2px solid transparent;
      border-radius: 999px;
      background: color-mix(in srgb, var(--muted-color) 28%, transparent);
      background-clip: padding-box;
    }

    .section-scroll::-webkit-scrollbar-button {
      display: none;
      width: 0;
      height: 0;
    }

    .section-scroll,
    .message-list,
    .side-scroll {
      flex: 1 1 auto;
    }

    .icon-button,
    .copy-button,
    .tool-button,
    .download-button,
    .action-button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
    }

    .icon-button,
    .download-button,
    .action-button {
      width: 34px;
      height: 34px;
      color: var(--muted-color);
      flex: 0 0 auto;
    }

    .icon-button.small,
    .download-button.small,
    .action-button.small {
      width: 28px;
      height: 28px;
      border-radius: 7px;
    }

    .download-button.small.has-state-label {
      width: auto;
      min-width: 28px;
      padding: 0 8px;
    }

    .download-state-label {
      font-size: var(--font-caption-size);
      font-weight: 600;
      line-height: 1;
      white-space: nowrap;
    }

    .tool-button {
      justify-content: flex-start;
      width: 100%;
      padding: 10px 12px;
      color: var(--text-color);
      background: transparent;
      border-color: transparent;
      border-radius: 10px;
    }

    .tool-button:hover {
      background: color-mix(in srgb, var(--accent-soft) 38%, white 62%);
      border-color: transparent;
    }

    .tool-button svg,
    .thread-share svg,
    .icon-button svg,
    .copy-button svg,
    .download-button svg,
    .send-button svg,
    .action-button svg,
    .pdf-preview-toolbar button svg {
      width: var(--icon-size);
      height: var(--icon-size);
      stroke: currentColor;
      fill: none;
      stroke-width: 1.75;
      stroke-linecap: round;
      stroke-linejoin: round;
      flex: 0 0 auto;
    }

    .tool-button span {
      font-size: var(--font-body-size);
      font-weight: 500;
    }

    .rail-actions,
    .forms-stack {
      display: grid;
      gap: 8px;
      padding: 10px 12px;
      border-bottom: 1px solid var(--border-color);
      background: color-mix(in srgb, var(--surface-bg) 98%, #f6f9fd 2%);
    }

    .forms-stack {
      flex: 0 1 auto;
      min-height: 0;
      max-height: min(70dvh, 620px);
      overflow-x: hidden;
      overflow-y: auto;
      overscroll-behavior: contain;
      scrollbar-width: thin;
    }

    .search-shell {
      display: grid;
      grid-template-columns: 18px minmax(0, 1fr);
      align-items: center;
      gap: 8px;
      padding: 0 10px;
      height: 40px;
      border: 1px solid var(--border-color);
      border-radius: 10px;
      background: var(--surface-bg);
      color: var(--muted-color);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.64);
    }

    .search-shell input {
      border: 0;
      background: transparent;
      padding: 0;
      height: 100%;
      font-size: var(--font-body-size);
      color: var(--text-color);
    }

    .search-shell input:focus {
      border: 0;
    }

    .panel-form {
      display: none;
      gap: 10px;
      padding: 12px;
      border: 1px solid var(--border-color);
      border-radius: 12px;
      background: linear-gradient(180deg, color-mix(in srgb, var(--surface-bg) 97%, #f3f9ff 3%), var(--surface-bg));
      box-shadow: var(--shadow-card);
    }

    .panel-form.visible {
      display: grid;
    }

    .field,
    .field-select,
    .composer textarea {
      width: 100%;
      padding: 10px 12px;
      background: var(--surface-bg);
    }

    .field-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }

    .browser-card {
      display: grid;
      gap: 8px;
      padding: 10px;
      border: 1px solid var(--border-color);
      border-radius: 10px;
      background: color-mix(in srgb, var(--surface-bg) 99%, #f7fbff 1%);
    }

    .browser-label,
    .section-label,
    .setting-label,
    .limit-label {
      font-size: var(--font-caption-size);
      color: var(--muted-color);
      text-transform: uppercase;
      letter-spacing: 0.08em;
    }

    .browse-list {
      display: grid;
      gap: 6px;
      max-height: 170px;
      padding-right: 2px;
    }

    .browse-row {
      text-align: left;
      padding: 9px 10px;
      border-radius: 8px;
      font-size: var(--font-control-size);
    }

    .browser-actions,
    .form-actions {
      display: flex;
      gap: 8px;
      align-items: center;
      flex-wrap: wrap;
    }

    .panel-form .form-actions > button {
      flex: 0 0 auto;
      white-space: nowrap;
    }

    .panel-form .form-actions {
      position: sticky;
      bottom: -12px;
      z-index: 1;
      padding: 10px 0 2px;
      background: var(--surface-bg);
    }

    .panel-form .send-button {
      width: auto;
      min-width: max-content;
    }

    .text-button {
      color: var(--muted-color);
    }

    .send-button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      height: 38px;
      padding: 0 16px;
      border-radius: 10px;
      color: white;
      background: linear-gradient(135deg, color-mix(in srgb, var(--accent-color) 90%, white 10%), color-mix(in srgb, var(--accent-color) 72%, #00d4ff 28%));
      border-color: transparent;
      font-weight: 600;
      box-shadow: 0 10px 22px color-mix(in srgb, var(--accent-color) 24%, transparent);
    }

    .send-button:hover {
      border-color: transparent;
      background: linear-gradient(135deg, color-mix(in srgb, var(--accent-color) 82%, white 18%), color-mix(in srgb, var(--accent-color) 64%, #00d4ff 36%));
      transform: translateY(-1px);
    }

    .rail-sections {
      display: grid;
      gap: 4px;
      padding: 8px 10px 10px;
      align-content: start;
    }

    .rail-section {
      overflow: hidden;
      background: transparent;
    }

    .rail-section.flat {
      border: 0;
      background: transparent;
    }

    .section-head {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: center;
      gap: 8px;
      padding: 8px 6px 6px;
      border-bottom: 0;
      background: transparent;
    }

    .section-head.compact {
      border-bottom: 0;
    }

    .section-head-button,
    .project-button {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      text-align: left;
      background: transparent;
      border: 0;
      padding: 0;
      color: inherit;
    }

    .section-head-button:hover,
    .project-button:hover {
      border: 0;
      background: transparent;
    }

    .section-title-line {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }

    .section-title-line svg {
      width: 16px;
      height: 16px;
      stroke: currentColor;
      fill: none;
      stroke-width: 1.75;
      stroke-linecap: round;
      stroke-linejoin: round;
      flex: 0 0 auto;
      color: var(--muted-color);
    }

    .section-name,
    .project-name,
    .thread-name {
      font-size: var(--font-body-size);
      font-weight: 600;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .project-list,
    .chat-list {
      display: grid;
      gap: 1px;
    }

    .project-shell {
      display: grid;
      gap: 0;
    }

    .project-head {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: start;
      gap: 8px;
      padding: 8px 8px 4px;
      border-top: 0;
      border-radius: 10px;
    }

    .project-shell:first-child .project-head {
      border-top: 0;
    }

    .project-head.active {
      background: linear-gradient(90deg, color-mix(in srgb, var(--accent-color) 12%, transparent), transparent 78%);
      box-shadow: inset 3px 0 0 color-mix(in srgb, var(--accent-color) 74%, var(--brand-cyan) 26%);
    }

    .project-meta {
      display: grid;
      gap: 1px;
      min-width: 0;
    }

    .project-actions,
    .row-actions {
      display: flex;
      gap: 6px;
      align-items: center;
      flex: 0 0 auto;
    }

    #refresh-thread-button {
      width: 32px;
      height: 32px;
      background: transparent;
      border-color: transparent;
      border-radius: 7px;
    }

    #refresh-thread-button:hover,
    #refresh-thread-button:focus-visible {
      border-color: var(--border-color);
      background: var(--surface-muted);
    }

    .thread-controls { position: relative; }
    .thread-controls > .icon-button { width: 32px; height: 32px; border: 0; background: transparent; border-radius: 8px; }
    .thread-controls > button:hover, .thread-controls > button[aria-pressed="true"] { background: var(--surface-muted); }
    .thread-share { display: inline-flex; align-items: center; gap: 6px; padding: 6px 9px; border: 0; background: var(--surface-muted); font-size: var(--font-control-size); }
    .bottom-panel[hidden] { display: none; }
    .resource-row { display: flex; align-items: center; gap: 10px; width: 100%; min-width: 0; min-height: 36px; padding: 6px 0; border: 0; border-radius: 6px; background: transparent; color: var(--text-color); font-size: var(--font-body-size); font-weight: 400; text-align: left; text-decoration: none; }
    .resource-row:hover { background: var(--surface-muted); }
    .resource-row svg { flex: 0 0 18px; width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
    .resource-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .resource-details summary { cursor: pointer; list-style: none; }
    .resource-details summary::-webkit-details-marker { display: none; }
    .resource-details .resource-chevron { margin-left: auto; color: var(--muted-color); }
    .resource-details[open] .resource-chevron { transform: rotate(180deg); }
    .resource-details p { margin: 2px 0 6px 28px; font-size: var(--font-caption-size); color: var(--muted-color); overflow-wrap: anywhere; }
    .bottom-panel { flex: 0 1 min(45dvh, 480px); min-height: min(180px, 25dvh); overflow: auto; border-top: 1px solid var(--border-color); background: var(--surface-bg); }
    .bottom-panel-header { display: flex; align-items: center; justify-content: space-between; padding: 6px 14px; position: sticky; top: 0; background: var(--surface-bg); z-index: 1; }
    .bottom-panel-header .row-actions > button { min-height: 32px; padding: 4px 10px; border: 0; border-radius: 6px; background: transparent; color: var(--muted-color); font-size: var(--font-control-size); }
    .bottom-panel-header button[aria-pressed="true"] { background: var(--surface-muted); color: var(--text-color); }
    .bottom-panel-header .row-actions > button:hover:not(:disabled):not([aria-pressed="true"]) { background: var(--surface-muted); color: var(--text-color); }
    .terminal-tools > button { display: inline-flex; align-items: center; min-height: 36px; padding: 6px 12px; font-size: var(--font-control-size); font-weight: 500; border-radius: 8px; }
    .terminal-tools { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 8px 14px; }
    .terminal-note { margin: 0; padding: 4px 14px; font-size: var(--font-caption-size); color: var(--muted-color); }
    #terminal-host { height: 220px; padding: 8px; background: #171717; }
    #terminal-host:empty { display: none; }
    #bottom-preview[hidden], #bottom-terminal[hidden] { display: none; }
    @media (min-width: 1481px) {
      .shell.context-hidden { grid-template-columns: clamp(255px, 17vw, 280.5px) minmax(0, 1fr); }
      .shell.context-hidden .side-pane { display: none; }
    }
    @media (min-width: 881px) and (max-width: 1120px) {
      .shell.context-hidden { grid-template-rows: minmax(0, 1fr); }
      .shell.context-hidden .side-pane { display: none; }
    }
    @media (max-width: 1480px) { #toggle-context-button { display: none; } }
    @media (max-width: 880px) {
      .thread-share span, #toggle-activity-button { display: none; }
      .thread-share { padding: 6px; }
      .thread-controls { gap: 2px; }
    }

    .chat-list {
      margin-left: 14px;
      padding: 0 0 8px 12px;
      border-left: 1px solid color-mix(in srgb, var(--border-color) 70%, transparent);
    }

    .chat-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: center;
      gap: 6px;
      padding: 1px 0;
    }

    .chat-select {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: center;
      gap: 8px;
      width: 100%;
      min-width: 0;
      padding: 9px 10px;
      text-align: left;
      border-radius: 9px;
      background: transparent;
      border: 1px solid transparent;
      color: inherit;
    }

    .chat-select.active {
      background: linear-gradient(90deg, color-mix(in srgb, var(--accent-soft) 74%, white 26%), color-mix(in srgb, var(--surface-bg) 98%, #f7fbff 2%));
      border-color: color-mix(in srgb, var(--accent-color) 28%, var(--border-color) 72%);
      box-shadow: inset 3px 0 0 var(--accent-color), 0 8px 18px rgba(15, 23, 42, 0.06);
    }

    .chat-select:hover {
      background: color-mix(in srgb, var(--accent-soft) 36%, white 64%);
      border-color: transparent;
    }

    .status-pill {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 10px;
      height: 10px;
      min-width: 10px;
      padding: 0;
      border-radius: 999px;
      background: color-mix(in srgb, var(--surface-bg) 92%, #eef3fb 8%);
      color: var(--muted-color);
      font-size: 0;
      border: 1px solid color-mix(in srgb, var(--border-color) 82%, transparent);
    }

    .status-pill.running {
      color: var(--accent-color);
      background: color-mix(in srgb, var(--accent-color) 12%, white 88%);
      box-shadow: 0 0 0 4px color-mix(in srgb, var(--accent-color) 10%, transparent);
    }

    .status-pill.error {
      color: var(--danger-color);
      background: color-mix(in srgb, var(--danger-color) 10%, white 90%);
    }

    .status-pill.idle {
      color: var(--brand-emerald);
      background: color-mix(in srgb, var(--brand-emerald) 12%, white 88%);
      box-shadow: 0 0 0 4px color-mix(in srgb, var(--brand-emerald) 10%, transparent);
    }

    .main-pane {
      background: color-mix(in srgb, var(--surface-bg) 99%, #fafcff 1%);
    }

    .main-top {
      display: grid;
      flex: 0 1 auto;
      gap: 6px;
      max-height: min(30vh, 300px);
      padding: 10px 14px 0;
      overflow: auto;
    }

    .runtime-shell {
      display: grid;
      gap: 6px;
    }

    .runtime-shell[hidden] {
      display: none;
    }

    .runtime-strip {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
    }

    .runtime-item {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 26px;
      padding: 0 9px;
      border: 1px solid var(--border-color);
      border-radius: 999px;
      background: var(--surface-bg);
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      font-weight: 600;
      letter-spacing: 0.01em;
    }

    .runtime-item::before {
      width: 7px;
      height: 7px;
      border-radius: 999px;
      background: var(--brand-amber);
      content: "";
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand-amber) 12%, transparent);
    }

    .runtime-item.ready::before {
      background: var(--brand-emerald);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand-emerald) 12%, transparent);
    }

    .runtime-notice {
      margin: 0;
      padding: 7px 9px;
      border: 1px solid color-mix(in srgb, var(--brand-amber) 25%, var(--border-color) 75%);
      border-radius: 8px;
      background: color-mix(in srgb, var(--brand-amber) 7%, var(--surface-bg) 93%);
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      line-height: 1.4;
    }

    .onboarding-shell {
      display: grid;
      gap: 10px;
      padding: 12px;
      border: 1px solid color-mix(in srgb, var(--accent-color) 23%, var(--border-color) 77%);
      border-radius: 12px;
      background:
        linear-gradient(135deg, color-mix(in srgb, var(--brand-cyan) 7%, var(--surface-bg) 93%), transparent 45%),
        var(--surface-bg);
      box-shadow: 0 10px 26px rgba(15, 23, 42, 0.05);
    }

    .onboarding-heading {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 12px;
    }

    .onboarding-heading strong {
      font-size: var(--font-control-size);
    }

    .onboarding-heading span {
      color: var(--muted-color);
      font-size: var(--font-caption-size);
    }

    .onboarding-checklist {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
      margin: 0;
      padding: 0;
      list-style: none;
      counter-reset: onboarding;
    }

    .onboarding-stage {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 8px;
      align-items: center;
      min-width: 0;
      padding: 9px;
      border: 1px solid var(--border-color);
      border-radius: 9px;
      background: color-mix(in srgb, var(--surface-bg) 96%, var(--surface-alt) 4%);
      counter-increment: onboarding;
    }

    .onboarding-stage > div {
      display: grid;
      gap: 3px;
      min-width: 0;
    }

    .onboarding-stage strong {
      font-size: var(--font-caption-size);
      overflow-wrap: anywhere;
    }

    .onboarding-stage span {
      color: var(--muted-color);
      font-size: 10px;
      line-height: 1.35;
      overflow-wrap: anywhere;
    }

    .onboarding-stage.complete {
      border-color: color-mix(in srgb, var(--brand-emerald) 28%, var(--border-color) 72%);
      background: color-mix(in srgb, var(--brand-emerald) 6%, var(--surface-bg) 94%);
    }

    .onboarding-stage button {
      color: var(--text-color);
    }

    .auth-card {
      display: grid;
      gap: 8px;
    }

    .auth-card > strong {
      font-size: var(--font-control-size);
    }

    .auth-plan {
      width: fit-content;
      padding: 3px 7px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--brand-violet) 10%, var(--surface-bg) 90%);
      color: color-mix(in srgb, var(--brand-violet) 80%, var(--text-color) 20%);
      font-size: var(--font-caption-size);
      font-weight: 600;
    }

    .auth-code {
      width: fit-content;
      max-width: 100%;
      padding: 8px 10px;
      border: 1px dashed color-mix(in srgb, var(--accent-color) 42%, var(--border-color) 58%);
      border-radius: 8px;
      background: var(--surface-alt);
      font-size: 15px;
      font-weight: 600;
      letter-spacing: 0.08em;
      overflow-wrap: anywhere;
    }

    .auth-card p {
      margin: 0;
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      line-height: 1.45;
    }

    .auth-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }

    .auth-actions button.primary {
      border-color: transparent;
      background: linear-gradient(135deg, var(--brand-blue), var(--brand-violet));
      color: white;
      box-shadow: 0 8px 18px color-mix(in srgb, var(--brand-blue) 20%, transparent);
    }

    .error-strip {
      display: none;
      min-height: 28px;
      padding: 7px 10px;
      border-radius: 8px;
      border: 1px solid color-mix(in srgb, var(--danger-color) 20%, transparent);
      background: color-mix(in srgb, var(--danger-color) 7%, white 93%);
      color: color-mix(in srgb, var(--danger-color) 88%, black 12%);
      font-size: var(--font-caption-size);
      line-height: 1.45;
    }

    .error-strip.visible {
      display: block;
    }

    .status-banner {
      display: none;
      grid-template-columns: 20px minmax(0, 1fr) auto 30px;
      gap: 10px;
      align-items: center;
      min-height: 48px;
      padding: 10px 12px;
      border-radius: 10px;
      border: 1px solid color-mix(in srgb, var(--brand-amber) 28%, transparent);
      border-left: 3px solid var(--brand-amber);
      background: var(--warning-surface);
      color: var(--text-color);
      font-size: var(--font-caption-size);
      line-height: 1.4;
    }

    .banner-icon {
      display: grid;
      place-items: center;
      width: 20px;
      height: 20px;
      color: var(--brand-amber);
    }

    .banner-icon svg {
      width: 18px;
      height: 18px;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.75;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    .banner-content {
      display: grid;
      gap: 2px;
      min-width: 0;
    }

    .banner-title {
      font-size: var(--font-control-size);
      font-weight: 600;
      line-height: 1.35;
    }

    .banner-message {
      color: var(--muted-color);
      white-space: normal;
      overflow-wrap: anywhere;
    }

    .banner-actions {
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: 8px;
    }

    .banner-action {
      min-height: 34px;
      padding: 6px 10px;
      border-radius: 8px;
      color: var(--text-color);
      background: var(--surface-bg);
    }

    .banner-action.primary {
      color: var(--text-color);
      border-color: var(--border-color);
      background: var(--surface-bg);
      box-shadow: none;
      font-weight: 600;
    }

    .banner-action:hover:not(:disabled) {
      color: var(--text-color);
      background: var(--surface-alt);
    }

    .status-banner.visible {
      display: grid;
    }

    .status-banner.error {
      border-color: color-mix(in srgb, var(--danger-color) 30%, var(--border-color) 70%);
      border-left-color: var(--danger-color);
      background: var(--danger-surface);
    }

    .status-banner.error .banner-icon {
      color: var(--danger-color);
    }

    .banner-dismiss {
      display: grid;
      grid-column: 4;
      place-items: center;
      width: 30px;
      height: 30px;
      border: 0;
      border-radius: 8px;
      color: var(--muted-color);
      background: transparent;
    }

    .banner-dismiss svg {
      width: 16px;
      height: 16px;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.75;
      stroke-linecap: round;
    }

    .banner-dismiss:hover:not(:disabled) {
      color: var(--text-color);
      background: var(--surface-muted);
    }

    .interaction-region {
      display: grid;
      flex: 2 1 340px;
      gap: 8px;
      max-height: min(48vh, 520px);
      min-height: 340px;
      padding: 8px 16px 2px;
      overflow: auto;
      scroll-padding-block: 52px 8px;
    }

    .interaction-region:empty {
      display: none;
      min-height: 0;
    }

    .interaction-card {
      min-width: 0;
      scroll-margin-top: 52px;
    }

    .approval-card,
    .user-input-card {
      display: grid;
      gap: 9px;
      padding: 13px 14px;
      border: 1px solid color-mix(in srgb, var(--brand-amber) 34%, var(--border-color) 66%);
      border-radius: 11px;
      background:
        linear-gradient(135deg, color-mix(in srgb, var(--brand-amber) 7%, transparent), transparent 48%),
        var(--surface-bg);
      box-shadow: var(--shadow-card);
    }

    .approval-card:focus-visible,
    .user-input-card:focus-visible {
      outline: 2px solid var(--accent-color);
      outline-offset: 2px;
    }

    .approval-card h3,
    .user-input-card h3,
    .approval-card p,
    .user-input-card p {
      margin: 0;
    }

    .approval-card h3,
    .user-input-card h3 {
      font-size: var(--font-body-size);
    }

    .approval-card > p,
    .user-input-card > p,
    .decision-status,
    .decision-notice {
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      line-height: 1.45;
      overflow-wrap: anywhere;
    }

    .decision-label {
      color: var(--muted-color);
      font-size: 10px;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }

    .decision-command {
      max-height: 104px;
      margin: 0;
      padding: 9px 10px;
      overflow: auto;
      border: 1px solid var(--border-color);
      border-radius: 8px;
      background: var(--surface-alt);
      font-family: var(--code-font-family, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
      font-size: var(--font-caption-size);
      line-height: 1.45;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      user-select: text;
    }

    .decision-scope {
      display: grid;
      gap: 3px;
      max-height: 56px;
      margin: 0;
      padding-left: 20px;
      overflow: auto;
      color: var(--muted-color);
      font-family: var(--code-font-family, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
      font-size: var(--font-caption-size);
      overflow-wrap: anywhere;
    }

    .decision-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 7px;
    }

    .decision-actions button[data-decision="accept"],
    .decision-actions button[data-action="answer-interaction"],
    .decision-actions button[data-action="answer-mcp-form"] {
      border-color: transparent;
      background: linear-gradient(135deg, var(--brand-blue), var(--brand-violet));
      color: white;
    }

    .decision-actions button[data-decision="decline"],
    .decision-actions button[data-decision="cancel"] {
      color: color-mix(in srgb, var(--danger-color) 56%, var(--text-color) 44%);
    }

    .mcp-form-fields { display: grid; gap: 12px; margin: 10px 0; }
    .mcp-form-field { display: grid; gap: 5px; }
    .mcp-form-field > label { display: grid; gap: 5px; font-weight: 600; }
    .mcp-form-field input, .mcp-form-field select {
      width: 100%; box-sizing: border-box; min-height: 38px; padding: 7px 10px;
      border: 1px solid var(--border-color); border-radius: 9px;
      background: var(--surface-bg); color: var(--text-color); font: inherit;
    }
    .mcp-form-field fieldset { display: grid; gap: 5px; border: 1px solid var(--border-color); border-radius: 9px; }
    .mcp-form-field fieldset label { display: flex; align-items: center; gap: 8px; }
    .mcp-form-field fieldset input { width: auto; min-height: 0; }
    .mcp-form-field p { margin: 0; color: var(--muted-color); font-size: var(--font-caption-size); }
    .mcp-open-link { display: inline-flex; width: fit-content; margin: 8px 0 12px; overflow-wrap: anywhere; }

    .user-input-card fieldset {
      display: grid;
      gap: 7px;
      min-width: 0;
      margin: 0;
      padding: 10px;
      border: 1px solid var(--border-color);
      border-radius: 9px;
    }

    .user-input-card legend {
      padding: 0 4px;
      font-size: var(--font-caption-size);
      font-weight: 600;
    }

    .user-input-card fieldset > label:not([for$="free-text"]) {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      gap: 2px 8px;
      align-items: start;
      padding: 7px 8px;
      border: 1px solid var(--border-color);
      border-radius: 8px;
      cursor: pointer;
    }

    .user-input-card fieldset > label input {
      grid-row: 1 / span 2;
      margin-top: 2px;
    }

    .user-input-card small {
      color: var(--muted-color);
      line-height: 1.35;
    }

    .user-input-card textarea {
      min-height: 72px;
      padding: 9px 10px;
      resize: vertical;
    }

    .mode-boundaries {
      display: grid;
      gap: 4px;
      margin: 0;
      padding: 8px 10px;
      border: 1px solid var(--border-color);
      border-radius: 8px;
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      line-height: 1.4;
      list-style: none;
    }

    .mode-boundaries strong {
      color: var(--text-color);
    }

    .compact-toolbar {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
      padding-top: 6px;
      border-top: 1px solid var(--border-color);
    }

    .composer-diagnostics {
      display: contents;
    }

    .composer-diagnostics > summary {
      display: none;
    }

    .composer-utility {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      color: var(--muted-color);
      font-size: var(--font-control-size);
      line-height: 20px;
    }

    .composer-utility + .composer-utility {
      padding-left: 0;
    }

    .composer-utility-label {
      flex: 0 0 auto;
      color: var(--muted-color);
    }

    .composer-limits-button {
      min-width: 0;
      border: 0;
      border-radius: 4px;
      background: transparent;
      color: var(--text-color);
      min-height: 32px;
      font-size: var(--font-control-size);
      line-height: 20px;
      padding: 6px;
      text-align: left;
      white-space: nowrap;
    }

    .composer-limits-button:hover {
      border-color: transparent;
      background: var(--surface-muted);
      color: var(--text-color);
    }

    .compact-select {
      appearance: none;
      width: auto;
      min-width: 0;
      height: 32px;
      max-width: 180px;
      padding: 6px 28px 6px 8px;
      border: 0;
      border-radius: 4px;
      background: transparent;
      font-size: var(--font-control-size);
      line-height: 20px;
      text-overflow: ellipsis;
    }

    .compact-select:hover {
      background: var(--surface-muted);
      color: var(--text-color);
    }

    .composer-select { position: relative; display: flex; align-items: center; min-width: 0; }
    .composer-select > svg { position: absolute; right: 8px; width: 12px; height: 12px; stroke: currentColor; stroke-width: 1.75; fill: none; pointer-events: none; }

    .message-list {
      padding: 10px 16px 6px;
      display: grid;
      flex-basis: 120px;
      gap: 12px;
      align-content: start;
      min-height: 60px;
    }

    .message {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 10px;
      align-items: start;
    }

    .message-time {
      justify-self: center;
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      line-height: 1.4;
    }

    .message.user .bubble {
      justify-self: end;
    }

    .bubble {
      max-width: min(780px, 100%);
      min-width: 0;
      padding: 12px 14px;
      border: 1px solid var(--border-color);
      border-radius: 12px;
      background: linear-gradient(180deg, var(--surface-bg), color-mix(in srgb, var(--surface-bg) 97%, #f6faff 3%));
      box-shadow: 0 10px 28px rgba(15, 23, 42, 0.05);
    }

    .message.user .bubble {
      background: linear-gradient(180deg, color-mix(in srgb, var(--accent-soft) 66%, white 34%), color-mix(in srgb, var(--surface-bg) 94%, #eff8ff 6%));
      border-color: color-mix(in srgb, var(--accent-color) 22%, var(--border-color) 78%);
    }

    .message-state {
      display: block;
      margin-bottom: 8px;
    }

    .bubble-text {
      margin: 0;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      font-family: var(--code-font-family, ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace);
      font-size: var(--font-body-size);
      line-height: 1.6;
      background: transparent;
      color: var(--text-color);
      user-select: text;
      -webkit-user-select: text;
    }

    .copy-button {
      gap: 6px;
      min-width: 0;
      padding: 0 10px;
      height: 30px;
      border-radius: 8px;
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      background: color-mix(in srgb, var(--surface-bg) 94%, #f4f8fb 6%);
    }

    .code-block {
      --code-token-accent: color-mix(in srgb, var(--accent-color) 65%, var(--text-color) 35%);
      display: grid;
      gap: 0;
      margin: 10px 0;
      border: 1px solid var(--border-color);
      border-radius: 10px;
      overflow: hidden;
      background: color-mix(in srgb, var(--surface-bg) 96%, #eef3fb 4%);
    }

    .code-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 9px;
      border-bottom: 1px solid var(--border-color);
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      text-transform: uppercase;
      letter-spacing: 0.08em;
      flex-wrap: wrap;
    }

    .code-controls { display: flex; flex-wrap: wrap; gap: 6px; }
    .code-controls > button { min-height: 32px; border-radius: 4px; }
    @media (max-width: 600px) {
      .code-controls > button { min-height: 44px; }
    }
    .message-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }
    .code-toggle {
      min-height: 32px;
      padding: 0 8px;
      border: 1px solid var(--border-color);
      border-radius: 8px;
      font-size: var(--font-caption-size);
      background: var(--surface-bg);
      color: var(--text-color);
    }
    .code-toggle[aria-pressed="true"] { border-color: var(--accent-color); }
    .code-text.is-wrapped { white-space: pre-wrap; overflow-wrap: anywhere; }
    .code-line { position: relative; }
    .code-line:empty { display: inline-block; width: 0; height: 1lh; vertical-align: top; }
    .code-text.has-line-numbers { padding-left: 4.5em; }
    .code-text.has-line-numbers .code-line::before {
      content: attr(data-line-number);
      position: absolute;
      right: calc(100% + 1em);
      width: 3em;
      text-align: right;
      color: var(--muted-color);
      user-select: none;
    }
    .code-token-keyword, .code-token-literal { color: var(--code-token-accent); font-weight: 600; }
    .code-token-string { color: var(--text-color); font-style: italic; }
    .code-token-number { color: var(--code-token-accent); }
    .code-token-comment { color: var(--muted-color); font-style: italic; }

    .code-text {
      margin: 0;
      padding: 12px;
      white-space: pre;
      overflow: auto;
      font-family: var(--code-font-family, ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace);
      font-size: var(--font-control-size);
      line-height: 1.55;
      user-select: text;
      -webkit-user-select: text;
    }

    .event-row {
      font-size: var(--font-caption-size);
      color: var(--muted-color);
      padding-left: 0;
      user-select: text;
      -webkit-user-select: text;
    }

    .generated-image-card {
      display: grid;
      gap: 7px;
      max-width: min(460px, 100%);
      border-color: color-mix(in srgb, var(--accent-color) 30%, var(--border-color) 70%);
      background: var(--surface-bg);
    }

    .generated-image-heading {
      display: grid;
      gap: 2px;
      min-width: 0;
    }

    .generated-image-kicker {
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }

    .generated-image-filename {
      overflow: hidden;
      color: var(--text-color);
      font-size: var(--font-body-size);
      font-weight: 600;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .generated-image-meta,
    .generated-image-pending {
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      line-height: 1.35;
    }

    .generated-image-open {
      justify-self: start;
      min-height: 32px;
      padding: 0 10px;
      border-color: color-mix(in srgb, var(--accent-color) 32%, var(--border-color) 68%);
      background: var(--surface-bg);
      font-size: var(--font-caption-size);
      font-weight: 600;
    }

    .generated-image-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }

    .generated-image-download {
      min-height: 32px;
      padding: 0 10px;
      border-color: var(--border-color);
      background: var(--surface-bg);
      font-size: var(--font-caption-size);
      font-weight: 600;
    }

    .generated-image-thumbnail {
      width: 100%;
      max-height: 260px;
      padding: 0;
      overflow: hidden;
      border-radius: 8px;
      background: var(--surface-muted);
    }

    .generated-image-thumbnail img {
      display: block;
      width: 100%;
      max-height: 260px;
      object-fit: contain;
    }

    .composer-shell {
      display: grid;
      flex: 0 0 auto;
      gap: 10px;
      padding: 10px 16px 14px;
      border-top: 1px solid var(--border-color);
      background:
        linear-gradient(180deg, color-mix(in srgb, var(--surface-bg) 97%, #f4faff 3%), var(--surface-bg));
    }

    .attachment-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }

    .attachment-actions {
      display: flex;
      gap: 8px;
      align-items: center;
      flex-wrap: wrap;
    }

    .attachment-chips {
      display: flex;
      gap: 6px;
      align-items: center;
      flex-wrap: wrap;
      min-height: 20px;
    }

    .attachment-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      max-width: 100%;
      padding: 5px 9px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--surface-bg) 94%, #edf4ff 6%);
      border: 1px solid var(--border-color);
      font-size: var(--font-caption-size);
      color: var(--muted-color);
    }

    .attachment-chip strong {
      color: var(--text-color);
      font-weight: 600;
    }

    .composer {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 10px;
      align-items: end;
    }

    .composer textarea {
      min-height: 112px;
      max-height: 280px;
      resize: vertical;
      line-height: 1.5;
      padding: 12px 14px;
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.72);
    }

    .composer-status {
      min-height: 16px;
      margin: -4px 0 0;
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      line-height: 1.35;
    }

    .empty-state {
      display: grid;
      place-items: center;
      min-height: 180px;
      padding: 18px;
      text-align: center;
      color: var(--muted-color);
    }

    .side-scroll {
      display: grid;
      gap: 10px;
      padding: 10px;
      align-content: start;
    }

    .side-section {
      display: grid;
      gap: 8px;
      padding: 10px;
      border: 1px solid var(--border-color);
      border-radius: 10px;
      background: linear-gradient(180deg, color-mix(in srgb, var(--surface-bg) 98%, #f6fbff 2%), var(--surface-bg));
      box-shadow: 0 8px 20px rgba(15, 23, 42, 0.04);
    }

    .section-head-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .thread-actions {
      display: inline-flex;
      gap: 6px;
      opacity: 0;
      pointer-events: none;
      transition: opacity 120ms ease;
    }

    .chat-row:hover .thread-actions,
    .chat-row:focus-within .thread-actions {
      opacity: 1;
      pointer-events: auto;
    }

    @media (hover: none), (pointer: coarse) {
      .chat-row.selected .thread-actions,
      .chat-row.archived .thread-actions {
        opacity: 1;
        pointer-events: auto;
      }
    }

    .progress-list,
    .context-list,
    .artifact-list,
    .diagnostics-list {
      display: grid;
      gap: 8px;
    }

    .progress-row,
    .context-row,
    .file-row,
    .diagnostics-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 10px;
      align-items: start;
    }

    .context-row {
      grid-template-columns: minmax(74px, 0.42fr) minmax(0, 1fr);
    }

    .context-row .label-text,
    .context-row .row-meta {
      min-width: 0;
      overflow-wrap: anywhere;
      word-break: break-word;
    }

    .context-row .row-meta {
      justify-self: end;
      text-align: right;
      white-space: normal;
    }

    .progress-row {
      grid-template-columns: 16px minmax(0, 1fr);
    }

    .progress-dot {
      width: 16px;
      height: 16px;
      border-radius: 999px;
      border: 2px solid color-mix(in srgb, var(--border-color) 82%, transparent);
      margin-top: 1px;
    }

    .progress-dot.complete {
      border-color: #1dbf73;
      background: color-mix(in srgb, #1dbf73 16%, white 84%);
    }

    .progress-dot.active {
      border-color: var(--accent-color);
      background: color-mix(in srgb, var(--accent-color) 14%, white 86%);
    }

    .progress-dot.error {
      border-color: var(--danger-color);
      background: color-mix(in srgb, var(--danger-color) 12%, white 88%);
    }

    .file-main {
      display: grid;
      gap: 2px;
      min-width: 0;
    }
    .file-select-content { display: flex; align-items: center; gap: 9px; min-width: 0; }
    .file-type-icon { display: inline-flex; flex: 0 0 28px; width: 28px; height: 33px; align-items: center; justify-content: center; }
    .file-type-icon svg { display: block; width: 100%; height: 100%; }

    .artifact-refresh-status {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 8px;
      border: 1px solid color-mix(in srgb, var(--accent-color) 22%, var(--border-color) 78%);
      border-radius: 8px;
      background: color-mix(in srgb, var(--accent-color) 5%, var(--surface-bg) 95%);
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      line-height: 1.4;
    }

    .artifact-refresh-status .secondary-button {
      flex: 0 0 auto;
    }

    .artifact-refresh-status.error {
      border-color: color-mix(in srgb, var(--danger-color) 30%, var(--border-color) 70%);
      border-left: 3px solid var(--danger-color);
      background: var(--danger-surface);
      color: var(--text-color);
    }

    .file-name {
      font-size: var(--font-control-size);
      font-weight: 600;
      color: var(--text-color);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .file-select {
      width: 100%;
      text-align: left;
      background: transparent;
      border: 1px solid transparent;
      padding: 0;
      color: inherit;
    }

    .file-select.active .file-name {
      color: color-mix(in srgb, var(--accent-color) 84%, black 16%);
    }

    .file-row.active {
      padding: 8px 9px;
      margin: -4px -5px;
      border-radius: 10px;
      background: linear-gradient(90deg, color-mix(in srgb, var(--accent-soft) 66%, white 34%), var(--surface-bg));
      box-shadow: inset 3px 0 0 var(--accent-color);
    }

    .artifact-preview {
      min-height: 220px;
      border: 1px solid var(--border-color);
      border-radius: 10px;
      background: var(--surface-bg);
      overflow: auto;
    }

    .artifact-preview pre {
      margin: 0;
      padding: 12px;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      font-family: var(--code-font-family, ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace);
      font-size: var(--font-caption-size);
      line-height: 1.5;
      user-select: text;
      -webkit-user-select: text;
    }

    .artifact-preview img {
      width: 100%;
      border: 0;
      display: block;
      background: white;
    }

    .artifact-preview img {
      height: auto;
      max-height: 560px;
      object-fit: contain;
    }
    .office-preview { display: grid; gap: 16px; padding: 18px; color: var(--text-color); }
    .office-preview-heading { display: flex; gap: 12px; align-items: center; min-width: 0; font-weight: 600; overflow-wrap: anywhere; }
    .office-preview-heading .file-type-icon { flex-basis: 36px; width: 36px; height: 42px; }
    .office-preview-note { margin: 0; color: var(--muted-color); font-size: var(--font-caption-size); line-height: 1.4; }
    .office-preview-page { display: grid; gap: 10px; padding: 18px; border: 1px solid var(--border-color); border-radius: 8px; background: var(--surface-bg); box-shadow: 0 3px 12px color-mix(in srgb, var(--text-color) 6%, transparent); }
    .office-preview-page p { margin: 0; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
    .office-preview-page h3 { margin: 0 0 4px; font-size: var(--font-control-size); }
    .office-preview-table-wrap { max-width: 100%; overflow: auto; border: 1px solid var(--border-color); border-radius: 8px; }
    .office-preview table { border-collapse: collapse; min-width: 100%; font-size: var(--font-caption-size); }
    .office-preview th, .office-preview td { min-width: 74px; max-width: 240px; padding: 6px 9px; border: 1px solid var(--border-color); text-align: left; vertical-align: top; overflow-wrap: anywhere; }
    .office-preview th { background: var(--surface-muted); font-weight: 600; }

    .pdf-preview-shell {
      display: grid;
      grid-template-rows: auto minmax(220px, 1fr);
      min-height: 420px;
      background: color-mix(in srgb, var(--surface-muted) 88%, var(--surface-bg) 12%);
    }

    .pdf-preview-toolbar {
      position: sticky;
      top: 0;
      z-index: 2;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 5px;
      min-height: 42px;
      padding: 6px 8px;
      border-bottom: 1px solid var(--border-color);
      background: color-mix(in srgb, var(--surface-bg) 94%, transparent);
      backdrop-filter: blur(10px);
    }

    .pdf-preview-toolbar button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex: 0 0 auto;
      min-width: 30px;
      min-height: 30px;
      padding: 4px 8px;
      border-radius: 7px;
      color: var(--muted-color);
      background: transparent;
    }

    .pdf-preview-toolbar button:hover:not(:disabled),
    .pdf-preview-toolbar button:focus-visible {
      color: var(--text-color);
      background: var(--surface-muted);
    }

    .pdf-preview-toolbar button:disabled {
      opacity: 0.38;
    }

    .pdf-preview-toolbar button[hidden] { display: none; }

    .pdf-preview-control-group {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      min-width: 0;
    }

    .pdf-preview-action-group {
      flex-wrap: wrap;
      max-width: 100%;
      margin-left: auto;
    }

    .pdf-preview-page-status {
      min-width: 72px;
      text-align: center;
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      font-variant-numeric: tabular-nums;
    }

    .pdf-preview-open,
    .pdf-preview-retry,
    .pdf-preview-download {
      gap: 5px;
      white-space: nowrap;
      font-size: var(--font-caption-size);
    }

    .preview-actions {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 8px;
      margin-top: 4px;
    }

    .pdf-preview-viewport {
      position: relative;
      display: grid;
      place-items: start center;
      min-height: 360px;
      padding: 16px;
      overflow: auto;
    }

    .pdf-preview-canvas {
      display: block;
      max-width: none;
      background: white;
      box-shadow: 0 10px 30px color-mix(in srgb, var(--text-color) 18%, transparent);
    }

    .pdf-preview-status {
      position: absolute;
      inset: 16px;
      display: grid;
      place-items: center;
      padding: 16px;
      color: var(--muted-color);
      text-align: center;
      pointer-events: none;
    }

    .pdf-preview-status[hidden] {
      display: none;
    }

    .pdf-preview-status.error {
      inset: 50% auto auto 50%;
      width: min(420px, calc(100% - 32px));
      min-height: 96px;
      padding: 16px;
      border: 1px solid color-mix(in srgb, var(--danger-color) 30%, var(--border-color) 70%);
      border-left: 3px solid var(--danger-color);
      border-radius: 10px;
      background: var(--danger-surface);
      color: var(--text-color);
      transform: translate(-50%, -50%);
    }

    .preview-empty,
    .preview-binary {
      display: grid;
      gap: 8px;
      place-items: center;
      min-height: 220px;
      padding: 16px;
      text-align: center;
      color: var(--muted-color);
    }

    .tool-chip-list {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }

    .tool-chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 7px;
      border-radius: 999px;
      border: 1px solid var(--border-color);
      background: color-mix(in srgb, var(--surface-bg) 95%, #eef3fb 5%);
      color: var(--muted-color);
      font-size: var(--font-caption-size);
    }

    .tool-chip.available {
      color: color-mix(in srgb, var(--brand-emerald) 75%, black 25%);
      border-color: color-mix(in srgb, var(--brand-emerald) 28%, var(--border-color) 72%);
      background: color-mix(in srgb, var(--brand-emerald) 10%, white 90%);
    }

    .stop-button {
      color: var(--danger-color);
      border-color: color-mix(in srgb, var(--danger-color) 24%, var(--border-color) 76%);
      background: color-mix(in srgb, var(--danger-color) 8%, white 92%);
    }

    /* The workspace intentionally uses a quiet, mostly flat Codex-like hierarchy.
     * These rules sit near the responsive rules so stateful controls above retain their
     * existing selectors and behaviour while sharing one visual language. */
    .shell {
      grid-template-columns: clamp(255px, 17vw, 280.5px) minmax(0, 1fr) clamp(290.7px, calc(18.7vw + 10.2px), 316.2px);
      gap: 0;
      padding: 0;
      background: var(--canvas-bg);
    }

    .pane {
      border: 0;
      border-radius: 0;
      box-shadow: none;
      background: var(--surface-bg);
    }

    .pane::before {
      display: none;
    }

    .rail-pane {
      background:
        linear-gradient(180deg,
          color-mix(in srgb, var(--surface-bg) 88%, #dff4c1 12%) 0%,
          color-mix(in srgb, var(--surface-bg) 92%, #dff4c1 8%) 68%,
          color-mix(in srgb, var(--surface-bg) 88%, #fff0a8 12%) 100%);
    }

    .side-pane {
      margin: 64px 12px 12px 0;
      border: 1px solid color-mix(in srgb, var(--border-color) 88%, transparent);
      border-radius: 18px;
      background: var(--context-bg);
      box-shadow: 0 18px 44px color-mix(in srgb, var(--text-color) 12%, transparent);
    }

    .rail-pane {
      border-right: 1px solid var(--border-color);
    }

    .artifact-file-card { display: grid; gap: 12px; max-width: min(480px, 100%); padding: 14px; border: 1px solid var(--border-color); border-radius: 12px; background: var(--surface-bg); }
    .artifact-file-heading { display: flex; align-items: center; gap: 12px; min-width: 0; }
    .artifact-file-icon { display: inline-flex; flex: 0 0 46px; width: 46px; height: 54px; align-items: center; justify-content: center; }
    .artifact-file-icon svg { display: block; width: 42px; height: 48px; }
    .artifact-file-info { display: grid; min-width: 0; gap: 3px; }
    .artifact-file-name { font-size: 14px; font-weight: 600; overflow-wrap: anywhere; }
    .artifact-file-meta { color: var(--muted-color); font-size: var(--font-caption-size); }
    .artifact-file-actions { display: flex; flex-wrap: wrap; gap: 8px; }
    .artifact-file-actions button { min-height: 34px; padding: 6px 10px; border: 1px solid var(--border-color); border-radius: 8px; background: var(--surface-bg); color: var(--text-color); font: inherit; font-size: var(--font-caption-size); cursor: pointer; }
    .artifact-file-actions button:hover, .artifact-file-actions button:focus-visible { background: var(--surface-muted); }
    .artifact-file-actions button:disabled { opacity: .55; cursor: default; }

    .rail-pane:has(.app-menu:not([hidden])) {
      overflow: visible;
      z-index: 20;
    }

    .side-pane {
      border-left: 1px solid color-mix(in srgb, var(--border-color) 88%, transparent);
    }

    .rail-header,
    .main-header,
    .side-header {
      min-height: 60px;
      padding: 12px 14px;
      background: transparent;
    }

    .rail-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      position: relative;
    }

    .rail-brand {
      display: grid;
      grid-template-columns: 28px minmax(0, 1fr);
      align-items: center;
      gap: 10px;
      min-width: 0;
      flex: 1 1 auto;
    }

    .app-menu {
      position: absolute;
      z-index: 16;
      top: calc(100% - 5px);
      left: 10px;
      width: min(760px, calc(100vw - 20px));
      max-height: calc(100dvh - 86px);
      overflow: hidden;
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 5px;
      border: 1px solid var(--border-color);
      border-radius: 9px;
      background: var(--surface-bg);
      box-shadow: 0 16px 42px color-mix(in srgb, var(--text-color) 18%, transparent);
    }

    .app-menu[hidden] {
      display: none;
    }

    .app-menu-item {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: center;
      gap: 12px;
      min-height: 36px;
      padding: 0 9px;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: var(--text-color);
      text-align: left;
      font-size: var(--font-caption-size);
    }

    .app-menu-item:hover,
    .app-menu-item:focus-visible {
      border: 0;
      background: var(--surface-muted);
    }

    .menu-shortcut {
      color: var(--muted-color);
      font-size: 10px;
    }

    .app-menu-feedback {
      padding: 6px 9px 4px;
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      line-height: 1.35;
    }

    .app-menu-feedback:empty { display: none; }

    .account-menu-section {
      display: flex;
      flex-direction: column;
      min-height: 0;
      border-top: 1px solid var(--border-color);
      margin-top: 4px;
      padding-top: 8px;
    }

    .account-menu-section[hidden] { display: none; }

    .account-menu-title {
      display: block;
      padding: 6px 9px 8px;
      color: var(--text-color);
      font-size: 15px;
      font-weight: 600;
    }

    #account-menu-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }

    .account-menu-row {
      display: grid;
      grid-template-columns: minmax(130px, 1fr) minmax(0, 3fr) auto;
      align-items: start;
      gap: 6px 10px;
      margin: 3px 5px 7px;
      padding: 10px 12px;
      border: 1px solid var(--border-color);
      border-radius: 12px;
      background: var(--surface-bg);
    }

    .account-menu-row.current {
      border-color: color-mix(in srgb, var(--accent-color) 38%, var(--border-color));
      background: color-mix(in srgb, var(--accent-soft) 28%, var(--surface-bg));
    }

    .account-menu-row .app-menu-item { min-width: 0; }

    .account-menu-identity { min-width: 0; }

    .account-menu-name { display: block; font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    .account-menu-plan { display: block; margin-top: 2px; color: var(--muted-color); font-size: var(--font-caption-size); }

    .account-menu-actions { grid-column: 3; grid-row: 1; display: flex; align-items: start; gap: 4px; }

    .account-menu-select { padding: 5px 8px; min-height: 30px; border: 1px solid var(--border-color); border-radius: 7px; background: var(--surface-bg); color: var(--text-color); font: inherit; font-size: var(--font-caption-size); cursor: pointer; }

    .account-menu-select:hover, .account-menu-select:focus-visible { background: var(--surface-muted); }

    .account-menu-select:disabled { cursor: default; border-color: transparent; background: transparent; color: var(--muted-color); }

    .account-menu-metrics { grid-column: 2; grid-row: 1; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 5px 10px; border-left: 1px solid var(--border-color); padding-left: 12px; }

    .account-menu-metric { min-width: 0; }

    .account-menu-metric-label { display: block; color: var(--muted-color); font-size: 11px; }

    .account-menu-metric-value { display: block; margin-top: 3px; font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }

    .account-menu-note { grid-column: 1 / -1; color: var(--muted-color); font-size: 11px; line-height: 1.35; }

    .account-menu-row .app-menu-item span:first-child {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .account-menu-remove {
      flex: 0 0 30px;
      min-height: 32px;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: var(--muted-color);
      cursor: pointer;
    }

    .account-menu-remove:hover, .account-menu-remove:focus-visible {
      background: var(--surface-muted);
      color: var(--text-color);
    }

    .account-menu-label {
      min-width: 0;
      width: 100%;
      margin: 0;
      padding: 7px 8px;
      border: 1px solid var(--border-color);
      border-radius: 6px;
      background: var(--surface-bg);
      color: var(--text-color);
      font: inherit;
      font-size: var(--font-caption-size);
    }

    .account-menu-footer { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: 6px; padding: 6px 5px 3px; border-top: 1px solid var(--border-color); }
    .account-menu-footer .app-menu-item { white-space: nowrap; padding-inline: 10px; }

    @media (max-width: 620px) {
      .account-menu-row { grid-template-columns: minmax(0, 1fr) auto; }
      .account-menu-actions { grid-column: 2; }
      .account-menu-metrics { grid-column: 1 / -1; grid-row: auto; grid-template-columns: repeat(2, minmax(0, 1fr)); border-left: 0; border-top: 1px solid var(--border-color); padding: 8px 0 0; }
      .account-menu-footer { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .account-menu-label { grid-column: 1 / -1; }
      .account-menu-footer .app-menu-item { white-space: normal; }
    }

    #app-menu-toggle {
      width: 44px;
      height: 44px;
    }

    .rail-brand-icon {
      display: inline-grid;
      width: 28px;
      height: 28px;
      place-items: center;
      border: 1px solid color-mix(in srgb, var(--accent-color) 22%, var(--border-color) 78%);
      border-radius: 8px;
      background: color-mix(in srgb, var(--accent-color) 8%, var(--surface-bg) 92%);
      color: color-mix(in srgb, var(--accent-color) 72%, var(--text-color) 28%);
    }

    .rail-brand-icon svg {
      width: var(--icon-size);
      height: var(--icon-size);
      stroke: currentColor;
      fill: none;
      stroke-width: 1.8;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    .main-header {
      padding-inline: max(20px, calc((100% - var(--conversation-width)) / 2));
      border-bottom: 0;
    }

    .main-header .eyeline,
    .main-header .subline {
      display: none;
    }

    .eyeline,
    .browser-label,
    .section-label,
    .setting-label,
    .limit-label,
    .mini-limit-name {
      font-size: 10px;
      font-weight: 600;
      letter-spacing: 0.06em;
    }

    .title {
      font-size: 15px;
      font-weight: 600;
    }

    .main-header .title {
      font-size: 16px;
    }

    .account-pill,
    .runtime-item,
    .tool-chip,
    .attachment-chip {
      border-radius: 7px;
      background: var(--surface-bg);
      color: var(--muted-color);
    }

    .artifact-preview:has(.preview-empty),
    .artifact-preview:has(.preview-empty) .preview-empty {
      min-height: 96px;
    }

    .account-pill {
      width: fit-content;
      min-height: 0;
      padding: 0;
      border: 0;
      background: transparent;
      font-size: var(--font-caption-size);
      line-height: 1.35;
    }

    .rail-actions,
    .forms-stack {
      padding: 10px;
      background: transparent;
    }

    .forms-stack:not(:has(.panel-form.visible)) {
      display: none;
    }

    /* Navigation is deliberately a tree, not a stack of mini cards.  The primary
     * route stays visible; destructive or infrequent project commands live behind
     * one keyboard-accessible disclosure so a narrow HA panel never turns into a
     * row of competing icons. */
    .rail-actions {
      gap: 6px;
      padding: 8px 10px 10px;
      border-bottom: 1px solid var(--border-color);
    }

    .desktop-destinations {
      display: grid;
      gap: 2px;
      padding: 10px 8px 8px;
      border-bottom: 1px solid var(--border-color);
    }

    .desktop-destination {
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: 34px;
      padding: 0 10px;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: var(--muted-color);
      text-align: left;
      font-size: var(--font-control-size);
    }

    .desktop-destination:hover,
    .desktop-destination:focus-visible,
    .desktop-destination[aria-current="page"] {
      background: var(--surface-muted);
      color: var(--text-color);
    }

    .desktop-destination[aria-current="page"] {
      font-weight: 500;
    }

    .desktop-feature-surface {
      display: none;
      min-height: 0;
      overflow: auto;
      padding: clamp(24px, 4vw, 56px);
      background: var(--canvas-bg);
    }

    .desktop-feature-surface.visible {
      display: block;
      flex: 1 1 auto;
    }

    .desktop-feature-surface:focus-visible {
      outline: 2px solid var(--focus-ring-color);
      outline-offset: -2px;
    }

    .desktop-feature-surface.visible:has(.desktop-feature-loading) {
      display: flex;
      flex-direction: column;
    }

    .desktop-feature-loading {
      display: flex;
      flex: 1 1 auto;
      min-height: 240px;
      align-items: center;
      justify-content: center;
      flex-direction: column;
      gap: 16px;
      color: var(--muted-color);
      font-size: var(--font-body-size);
    }

    .desktop-feature-spinner {
      width: 32px;
      height: 32px;
      border: 3px solid color-mix(in srgb, var(--accent-color) 18%, var(--border-color) 82%);
      border-top-color: var(--accent-color);
      border-radius: 50%;
      animation: codex-spin 900ms linear infinite;
    }

    .shell.desktop-route { grid-template-columns: clamp(255px, 17vw, 280.5px) minmax(0, 1fr); }
    .shell.desktop-route .main-pane > :not(.desktop-feature-surface),
    .shell.desktop-route .side-pane { display: none !important; }

    .desktop-feature-header {
      max-width: 900px;
      margin: 0 auto 28px;
    }

    .desktop-feature-header-centered { text-align: center; }
    .desktop-feature-header-centered .desktop-feature-summary { margin-inline: auto; }

    .desktop-feature-title {
      font-size: 24px;
      font-weight: 600;
      letter-spacing: -0.02em;
    }

    .desktop-feature-summary,
    .desktop-note {
      margin: 8px 0 0;
      max-width: 620px;
      color: var(--muted-color);
      line-height: 1.55;
    }

    .desktop-destination svg { width: var(--icon-size); height: var(--icon-size); flex: 0 0 auto; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
    .desktop-feature-surface h3 { font-size: 16px; font-weight: 600; line-height: 1.4; }

    .desktop-feature-content {
      display: grid;
      gap: 16px;
      max-width: 900px;
      margin: 0 auto;
    }

    .desktop-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--border-color);
    }

    .desktop-section-label {
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      font-weight: 600;
      letter-spacing: 0.1em;
      text-transform: uppercase;
    }

    .desktop-toolbar > button,
    .settings-panel > button {
      border-color: color-mix(in srgb, var(--accent-color) 30%, var(--border-color) 70%);
      background: var(--accent-surface);
      color: var(--text-color);
    }

    .desktop-toolbar > button:hover:not(:disabled),
    .settings-panel > button:hover:not(:disabled) {
      border-color: color-mix(in srgb, var(--accent-color) 55%, var(--border-color) 45%);
      background: color-mix(in srgb, var(--accent-surface) 70%, var(--accent-soft) 30%);
    }

    .desktop-form-intro {
      margin: 0;
      color: var(--muted-color);
      font-size: var(--font-control-size);
      line-height: 1.5;
    }

    .desktop-table caption {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
      white-space: nowrap;
    }

    .desktop-table td.is-positive { color: color-mix(in srgb, var(--brand-emerald) 76%, var(--text-color) 24%); font-weight: 600; }
    .desktop-table td.is-attention { color: color-mix(in srgb, var(--brand-amber) 42%, var(--text-color) 58%); font-weight: 600; }
    .desktop-table td.is-negative { color: var(--danger-color); font-weight: 600; }
    .desktop-table-actions { min-width: 180px; }
    .mcp-connection-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .mcp-connection-actions .desktop-action-note { flex-basis: 100%; }
    .mcp-tool-choices { display: grid; gap: 10px; min-width: 0; margin: 0; padding: 0; border: 0; }
    .mcp-tool-choices legend { margin-bottom: 10px; font-weight: 600; }
    .mcp-tool-choice { display: grid; grid-template-columns: 20px minmax(0, 1fr); gap: 2px 12px; align-items: center; min-height: 64px; padding: 12px 14px; border: 1px solid var(--divider-color, #d9d9d9); border-radius: 12px; background: var(--secondary-background-color, #f5f5f5); cursor: pointer; }
    .mcp-tool-choice:has(input:checked) { border-color: var(--accent-color); }
    .mcp-tool-choice:focus-within { outline: 2px solid var(--accent-color); outline-offset: 2px; }
    .mcp-tool-choice:has(input:disabled) { opacity: 0.6; cursor: not-allowed; }
    .mcp-tool-choice input { grid-row: 1 / span 2; width: 20px; height: 20px; margin: 0; accent-color: var(--accent-color); }
    .mcp-tool-choice .desktop-note { grid-column: 2; margin: 0; }
    .mcp-individual-tools { display: grid; gap: 12px; justify-items: start; }
    .mcp-individual-tools[hidden] { display: none; }
    .mcp-tool-list { display: grid; gap: 4px; width: 100%; min-width: 0; max-height: min(48vh, 480px); box-sizing: border-box; overflow: auto; padding: 12px; border: 1px solid var(--divider-color, #d9d9d9); border-radius: 12px; }
    .mcp-tool-list legend { font-weight: 600; padding-inline: 4px; }
    .mcp-tool-row { display: grid; grid-template-columns: 20px minmax(0, 1fr); column-gap: 10px; align-items: start; padding: 9px 4px; border-bottom: 1px solid var(--divider-color, #d9d9d9); overflow-wrap: anywhere; }
    .mcp-tool-row:last-child { border-bottom: 0; }
    .mcp-tool-row input { grid-row: 1 / span 3; margin: 3px 0; }
    .mcp-tool-row .desktop-note { grid-column: 2; margin: 2px 0 0; }
    .mcp-stdio-settings, .stdio-server-card { display: grid; gap: 10px; min-width: 0; }
    .mcp-stdio-settings { margin-block: 16px; }
    .stdio-server-card h4, .stdio-server-card p, .stdio-package-details p { margin: 0; }
    .stdio-package-details { display: grid; gap: 8px; min-width: 0; padding: 14px; border: 1px solid var(--divider-color, #d9d9d9); border-radius: 12px; background: var(--secondary-background-color, #f5f5f5); overflow-wrap: anywhere; }
    .stdio-package-details a { color: var(--primary-text-color, #111); text-decoration: underline; text-underline-offset: 2px; }
    .stdio-server-details { display: grid; grid-template-columns: minmax(90px, 130px) minmax(0, 1fr); gap: 6px 12px; margin: 0; padding-top: 10px; border-top: 1px solid var(--divider-color, #d9d9d9); overflow-wrap: anywhere; }
    .stdio-server-details dt { font-weight: 600; }
    .stdio-server-details dd { margin: 0; }
    .desktop-action-note { color: var(--muted-color); font-size: var(--font-caption-size); }
    .settings-panel { display: grid; gap: 18px; min-width: 0; }
    .settings-panel > .desktop-note { max-width: 72ch; margin: 0; line-height: 1.55; }
    .settings-panel > .desktop-subheading { margin: 8px 0 -6px; font-size: 18px; }
    .settings-panel .settings-card,
    .settings-panel .host-access-settings {
      display: grid;
      align-content: start;
      gap: 14px;
      min-width: 0;
      margin: 0;
      padding: 24px;
      border-radius: 20px;
      background: var(--surface-bg);
    }
    .settings-panel .settings-card > h3,
    .settings-panel .host-access-settings > h3 { margin: 0; }
    .settings-panel .settings-card > p,
    .settings-panel .host-access-settings > p { margin: 0; max-width: 72ch; line-height: 1.55; }
    .settings-panel .desktop-form-actions,
    .settings-card-actions { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin-top: 4px; }
    .settings-panel .panel-button {
      min-height: 44px;
      padding: 11px 18px;
      border-radius: 12px;
      font-weight: 600;
    }
    .settings-panel .settings-primary-action {
      border-color: color-mix(in srgb, var(--accent-color) 30%, var(--border-color) 70%);
      background: var(--accent-surface);
    }
    .settings-shortcuts-list { display: grid; gap: 0; margin: 0; }
    .settings-shortcuts-list > div { display: flex; flex-wrap: wrap; gap: 8px 18px; align-items: center; padding: 12px 0; }
    .settings-shortcuts-list > div + div { border-top: 1px solid var(--border-color); }
    .settings-shortcuts-list dt { flex: 1 1 220px; font-weight: 600; }
    .settings-shortcuts-list dd { margin: 0; color: var(--muted-color); }
    .settings-shortcuts-list kbd { display: inline-block; padding: 5px 8px; border: 1px solid var(--border-color); border-radius: 7px; background: var(--surface-muted); color: var(--text-color); font: inherit; font-size: var(--font-caption-size); }

    .native-tools-list {
      display: grid;
      gap: 0;
      margin: 0;
      border-top: 1px solid var(--border-color);
      border-bottom: 1px solid var(--border-color);
    }

    .native-tool-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 12px;
      padding: 10px 0;
    }

    .native-tool-row + .native-tool-row { border-top: 1px solid var(--border-color); }
    .native-tool-row dt, .native-tool-row dd { margin: 0; }
    .native-tool-row dt { color: var(--text-color); font-size: var(--font-control-size); font-weight: 600; }
    .native-tool-state { font-size: var(--font-caption-size); font-weight: 600; }
    .native-tool-state.available { color: color-mix(in srgb, var(--brand-emerald) 76%, var(--text-color) 24%); }
    .native-tool-state.unavailable { color: var(--danger-color); }
    .native-tool-state.checking { color: var(--muted-color); }

    .desktop-subheading {
      margin: 18px 0 -6px;
      font-size: var(--font-body-size);
    }

    .desktop-table {
      width: 100%;
      border-collapse: collapse;
      font-size: var(--font-control-size);
    }

    .desktop-table th,
    .desktop-table td {
      padding: 11px 10px;
      border-bottom: 1px solid var(--border-color);
      text-align: left;
      vertical-align: middle;
    }

    .desktop-table th {
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }

    .schedule-run-history td { overflow-wrap: anywhere; }
    .schedule-run-history td[data-label="Status"] { overflow-wrap: normal; }
    .schedule-run-history td[data-label="Details"] { color: var(--muted-color); }
    .schedule-run-history td.is-positive { color: color-mix(in srgb, var(--brand-emerald) 56%, var(--text-color) 44%); }
    .schedule-run-history td.is-negative { color: color-mix(in srgb, var(--danger-color) 56%, var(--text-color) 44%); }
    .schedule-edit-value { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 240px; overflow-y: auto; }

    .desktop-table td button {
      margin: 4px 8px 4px 0;
    }

    .desktop-form {
      display: grid;
      gap: 12px;
      max-width: 680px;
      padding: 16px 0;
      border-top: 1px solid var(--border-color);
      border-bottom: 1px solid var(--border-color);
    }

    .desktop-field { display: grid; gap: 5px; }
    .desktop-field-label { color: var(--muted-color); font-size: var(--font-caption-size); }
    .desktop-field input,
    .desktop-field textarea { width: 100%; padding: 9px 10px; border-radius: 6px; }
    .desktop-form-actions { display: flex; flex-wrap: wrap; gap: 8px; }
    .mcp-setup { display: grid; gap: 16px; min-width: 0; }
    .mcp-setup button { min-height: 40px; }
    .mcp-choices { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 250px), 1fr)); gap: 12px; }
    .mcp-choice { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; padding: 20px; border-radius: 16px; text-align: left; white-space: normal; }
    .mcp-choice span { font-weight: 400; color: var(--muted-color); line-height: 1.5; }
    .mcp-steps { margin: 0; padding-left: 24px; max-width: 760px; }
    .mcp-steps li { padding: 8px 0 16px 8px; line-height: 1.6; }
    .mcp-steps p { color: var(--muted-color); margin: 8px 0; }
    .mcp-oauth summary { cursor: pointer; margin-bottom: 12px; }
    .mcp-consent { display: flex; align-items: flex-start; gap: 10px; line-height: 1.5; cursor: pointer; }
    .mcp-consent input { flex: 0 0 auto; width: 18px; height: 18px; margin-top: 3px; accent-color: var(--accent-color); }
    .settings-panel .mcp-main-toggle {
      align-items: center;
      gap: 16px;
      min-height: 64px;
      padding: 16px 18px;
      border: 1px solid var(--border-color);
      border-radius: 16px;
      background: var(--accent-surface);
      font-weight: 600;
    }
    .settings-panel .mcp-main-toggle:focus-within { outline: 2px solid var(--accent-color); outline-offset: 3px; }
    .settings-panel .mcp-main-toggle input { width: 22px; height: 22px; margin: 0; }
    .settings-panel .mcp-main-toggle:has(input:disabled) { opacity: 0.65; cursor: not-allowed; }
    .mcp-local-warning { padding: 16px; border: 1px solid var(--border-color); border-radius: 12px; line-height: 1.5; }
    .mcp-local-warning p { color: var(--muted-color); }
    .mcp-authentication { display: grid; gap: 14px; }
    .desktop-form .desktop-error { color: var(--text-color); }
    .mcp-header-rows { display: grid; gap: 16px; }
    .mcp-header-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr) auto; gap: 12px; align-items: end; }
    .mcp-header-row input { min-width: 0; width: 100%; box-sizing: border-box; }
    @media (max-width: 640px) { .mcp-header-row { grid-template-columns: minmax(0, 1fr); } .mcp-authentication .panel-selection { max-width: 100%; } }
    .mcp-oauth .desktop-field + .desktop-field { margin-top: 12px; }
    .schedule-editor { display: grid; gap: 24px; width: 100%; min-width: 0; padding-bottom: 24px; }
    .schedule-description { display: grid; gap: 18px; max-width: 760px; }
    .schedule-description textarea { min-height: 112px; resize: vertical; }
    .schedule-editor-header { display: flex; justify-content: space-between; align-items: center; color: var(--muted-color); }
    .schedule-close { width: 36px; height: 36px; padding: 0; border: 0; background: transparent; color: var(--muted-color); font-size: 26px; }
    .schedule-title, .schedule-prompt { display: block; min-width: 0; }
    .schedule-title > span, .schedule-prompt > span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    .schedule-title input { width: 100%; min-width: 0; padding: 8px 0; border: 0; border-radius: 0; background: transparent; font-size: 22px; }
    .schedule-prompt textarea { width: 100%; min-height: 112px; padding: 20px; border: 1px solid var(--border-color); border-radius: 22px; background: transparent; line-height: 1.5; resize: vertical; font-size: 16px; }
    .schedule-group { min-width: 0; margin: 10px 0 0; padding: 0; border: 0; }
    .schedule-group legend { margin-bottom: 12px; padding: 0 5px; color: var(--muted-color); font-size: 16px; }
    .schedule-card { padding: 0 20px; border: 1px solid var(--border-color); border-radius: 22px; }
    .schedule-row { display: flex; align-items: center; justify-content: space-between; gap: 20px; min-height: 62px; margin: 0; font-size: 15px; }
    .schedule-row + .schedule-row { border-top: 1px solid var(--border-color); }
    .schedule-row[hidden], .schedule-month-note[hidden] { display: none; }
    .schedule-row-label { flex: 0 0 auto; color: var(--text-color); }
    .schedule-row-value { text-align: right; color: var(--muted-color); }
    .schedule-row input, .schedule-row select { min-width: 0; max-width: 65%; width: auto; min-height: 44px; padding: 8px 4px; border: 0; background: transparent; color: var(--text-color); text-align: right; font-size: 15px; }
    .schedule-row select { text-align-last: right; cursor: pointer; }
    .schedule-row input[type="number"] { width: 96px; }
    .schedule-check-row .schedule-row-label { flex: 1 1 auto; min-width: 0; padding-block: 12px; }
    .schedule-check-row input[type="checkbox"] { flex: 0 0 20px; width: 20px; height: 20px; min-height: 20px; max-width: 20px; accent-color: var(--accent-color); cursor: pointer; }
    .schedule-preview, .schedule-month-note { margin: -12px 5px 0; color: var(--muted-color); font-size: var(--font-control-size); line-height: 1.5; }
    .schedule-next-runs { margin: -12px 5px 0; color: var(--muted-color); font-size: var(--font-control-size); line-height: 1.5; }
    .schedule-advanced { min-width: 0; color: var(--muted-color); }
    .schedule-advanced summary { width: fit-content; padding: 6px 0; cursor: pointer; }
    .schedule-advanced .schedule-card { margin-top: 10px; }
    .schedule-error { margin: 0; }
    .schedule-error:empty { display: none; }
    .schedule-actions { display: flex; justify-content: flex-end; gap: 10px; }
    .schedule-actions button { min-height: 40px; padding: 8px 18px; border-radius: 20px; }
    .schedule-submit { background: var(--text-color); color: var(--canvas-bg); }
    .schedule-submit:hover:not(:disabled) { background: color-mix(in srgb, var(--text-color) 84%, var(--surface-bg) 16%); }
    .schedule-editor :is(input, textarea, select, button, summary):focus-visible { outline: 2px solid var(--accent-color); outline-offset: 3px; }
    @media (max-width: 540px) {
      .schedule-editor { gap: 20px; }
      .schedule-card { padding-inline: 14px; }
      .schedule-row { gap: 10px; font-size: var(--font-body-size); }
      .schedule-row input, .schedule-row select { max-width: 60%; font-size: var(--font-body-size); }
      .schedule-advanced .schedule-row { flex-wrap: wrap; gap: 0; padding-block: 8px; }
      .schedule-advanced .schedule-row input { max-width: 100%; width: 100%; text-align: left; }
    }
    .desktop-empty,
    .desktop-error,
    .desktop-notice { margin: 0; color: var(--muted-color); line-height: 1.5; }
    .desktop-error,
    .schedule-error {
      padding: 9px 11px;
      border: 1px solid color-mix(in srgb, var(--danger-color) 28%, var(--border-color) 72%);
      border-left: 3px solid var(--danger-color);
      border-radius: 8px;
      background: var(--danger-surface);
      color: var(--text-color);
      font-size: var(--font-caption-size);
      line-height: 1.45;
      overflow-wrap: anywhere;
    }
    .desktop-notice { color: color-mix(in srgb, var(--brand-emerald) 60%, var(--text-color) 40%); }
    .desktop-notice[role="alert"] {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      padding: 9px 11px;
      border: 1px solid color-mix(in srgb, var(--brand-amber) 28%, var(--border-color) 72%);
      border-left: 3px solid var(--brand-amber);
      border-radius: 8px;
      background: var(--warning-surface);
      color: var(--text-color);
    }
    .desktop-notice[role="alert"] > span { flex-basis: 100%; }
    .settings-tabs { display: flex; flex-wrap: wrap; gap: 8px; border-bottom: 1px solid var(--border-color); padding-bottom: 12px; }
    .settings-card { margin: 16px 0; }
    .preference-save-status { color: var(--muted-color); font-size: var(--font-control-size); min-height: 20px; }
    .skill-group { min-width: 0; border: 1px solid var(--border-color); border-radius: 16px; background: var(--surface-bg); overflow: hidden; }
    .skill-group-heading { display: flex; flex-wrap: wrap; align-items: baseline; gap: 12px; margin: 0; padding: 18px 20px; background: var(--surface-alt); font-size: 17px; }
    .skill-group-count { margin-left: auto; color: var(--muted-color); font-weight: 400; font-size: var(--font-control-size); }
    .skill-group .desktop-table { margin: 0; }
    .settings-tab { min-height: 40px; padding: 0 14px; border: 0; border-radius: 9px; background: transparent; color: var(--muted-color); font-size: var(--font-control-size); }
    .settings-tab[aria-selected="true"] { background: var(--surface-muted); color: var(--text-color); font-weight: 600; }

    .rail-actions .tool-button {
      min-height: 36px;
      padding: 8px 10px;
      border-radius: 7px;
    }

    #new-direct-chat-button {
      border-color: transparent;
      background: var(--surface-muted);
      font-weight: 600;
    }

    #new-direct-chat-button:hover,
    #new-direct-chat-button:focus-visible {
      border-color: transparent;
      background: color-mix(in srgb, var(--text-color) 8%, var(--surface-muted) 92%);
    }

    .search-shell {
      height: 34px;
      padding: 0 9px;
      border-color: transparent;
      border-radius: 7px;
      background: var(--surface-muted);
      box-shadow: none;
      transition: border-color 140ms ease, background 140ms ease;
    }

    .search-shell:focus-within {
      border-color: color-mix(in srgb, var(--text-color) 24%, var(--border-color) 76%);
      background: var(--surface-muted);
      box-shadow: 0 0 0 2px color-mix(in srgb, var(--text-color) 9%, transparent);
    }

    .search-shell svg {
      width: 16px;
      height: 16px;
      stroke: currentColor;
      fill: none;
      stroke-width: 1.8;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    .search-shell input {
      font-size: var(--font-control-size);
      outline: 0;
    }

    .search-shell input:focus,
    .search-shell input:focus-visible {
      border: 0;
      outline: 0;
      box-shadow: none;
    }

    .search-shell input::-webkit-search-cancel-button {
      opacity: 0.62;
    }

    .rail-sections {
      gap: 8px;
      padding: 8px 8px 18px;
    }

    .rail-section {
      overflow: visible;
    }

    .section-head {
      min-height: 34px;
      padding: 2px 4px;
    }

    .section-head-button {
      width: 100%;
      min-height: 30px;
      padding: 0 2px;
      border-radius: 6px;
    }

    .section-head-button:hover {
      background: var(--surface-muted);
    }

    .section-name {
      font-size: var(--font-caption-size);
      font-weight: 600;
      letter-spacing: 0.01em;
    }

    .section-count {
      display: inline-flex;
      min-width: var(--icon-size);
      height: var(--icon-size);
      margin-left: 2px;
      padding: 0 5px;
      align-items: center;
      justify-content: center;
      border-radius: 999px;
      background: var(--surface-muted);
      color: var(--muted-color);
      font-size: 10px;
      font-weight: 600;
      line-height: 1;
    }

    .section-action {
      width: 30px;
      height: 30px;
      border-color: transparent;
      background: transparent;
    }

    .section-action:hover,
    .section-action:focus-visible {
      border-color: var(--border-color);
      background: var(--surface-bg);
    }

    .project-list,
    .chat-list,
    .archive-list {
      display: grid;
      gap: 2px;
    }

    .chat-list[hidden],
    .archive-list[hidden] {
      display: none;
    }

    .project-shell {
      position: relative;
      padding: 1px 0;
    }

    .project-head {
      position: relative;
      grid-template-columns: 28px minmax(0, 1fr) 28px;
      align-items: center;
      gap: 2px;
      min-height: 38px;
      padding: 2px 4px;
      border-radius: 7px;
    }

    .project-button {
      width: 100%;
      min-height: 34px;
      padding: 0 4px;
      border-radius: 6px;
    }

    .project-button .section-title-line {
      width: 100%;
    }

    .project-name,
    .thread-name {
      font-size: var(--font-body-size);
      font-weight: 500;
      line-height: 1.25;
    }

    .project-head .project-actions {
      display: flex;
      justify-content: center;
    }

    .project-head .project-actions > .icon-button.small,
    .project-collapse-button,
    .thread-actions-toggle {
      width: 28px;
      height: 28px;
      border-color: transparent;
      background: transparent;
      opacity: 0.58;
    }

    .project-head .project-actions > .icon-button.small:hover,
    .project-head .project-actions > .icon-button.small:focus-visible,
    .project-collapse-button:hover,
    .project-collapse-button:focus-visible,
    .thread-actions-toggle:hover,
    .thread-actions-toggle:focus-visible,
    .actions-open .thread-actions-toggle {
      border-color: var(--border-color);
      background: var(--surface-bg);
      opacity: 1;
    }

    .project-collapse-button svg,
    .project-actions-toggle svg,
    .thread-actions-toggle svg {
      width: 15px;
      height: 15px;
    }

    .chat-list {
      margin-left: 18px;
      padding: 1px 0 5px 10px;
      border-left: 1px solid color-mix(in srgb, var(--border-color) 76%, transparent);
    }

    .direct-chat-list,
    .archive-list {
      margin-left: 0;
      padding: 0;
      border-left: 0;
    }

    .chat-row {
      position: relative;
      grid-template-columns: minmax(0, 1fr) 28px;
      gap: 2px;
      min-height: 38px;
      padding: 1px 0;
    }

    .chat-select {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 12px;
      gap: 8px;
      min-height: 36px;
      padding: 0 7px;
      border-radius: 7px;
    }

    .chat-row .row-actions {
      display: flex;
      justify-content: center;
      gap: 0;
    }

    .status-pill {
      width: 8px;
      height: 8px;
      min-width: 8px;
      border: 0;
      box-shadow: none;
      justify-self: end;
    }

    .status-pill.running {
      width: 12px;
      height: 12px;
      min-width: 12px;
      border: 2px solid color-mix(in srgb, var(--accent-color) 28%, var(--border-color) 72%);
      border-top-color: var(--accent-color);
      background: transparent;
      box-shadow: none;
      animation: codex-spin 820ms linear infinite;
    }

    .thread-actions-toggle {
      opacity: 0.34;
    }

    .chat-row:hover .thread-actions-toggle,
    .chat-row:focus-within .thread-actions-toggle,
    .chat-row.selected .thread-actions-toggle {
      opacity: 0.76;
    }

    .rail-action-menu {
      display: grid;
      grid-column: 1 / -1;
      width: auto;
      min-width: 0;
      max-width: none;
      gap: 2px;
      margin: 2px 4px 4px;
      padding: 3px;
      border: 0;
      border-left: 1px solid var(--border-color);
      border-radius: 0;
      background: var(--surface-muted);
      box-shadow: none;
      opacity: 1;
      pointer-events: auto;
      transition: none;
    }

    .rail-action-menu[hidden] {
      display: none;
    }

    .project-secondary-actions {
      background: transparent;
      border-left-color: color-mix(in srgb, var(--accent-color) 24%, var(--border-color) 76%);
    }

    .project-secondary-actions .rail-menu-item:hover,
    .project-secondary-actions .rail-menu-item:focus-visible {
      background: color-mix(in srgb, var(--accent-color) 9%, var(--surface-bg) 91%);
    }

    .rail-menu-item {
      display: grid;
      grid-template-columns: 18px minmax(0, 1fr);
      align-items: center;
      gap: 8px;
      min-height: 34px;
      padding: 0 9px;
      border-color: transparent;
      border-radius: 6px;
      background: transparent;
      color: var(--text-color);
      text-align: left;
      font-size: var(--font-caption-size);
      font-weight: 500;
    }

    .rail-menu-item:hover,
    .rail-menu-item:focus-visible {
      border-color: transparent;
      background: var(--surface-muted);
    }

    .rail-menu-item svg {
      width: 16px;
      height: 16px;
      stroke: currentColor;
      fill: none;
      stroke-width: 1.8;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    .rail-menu-item[data-action="delete-project"],
    .rail-menu-item[data-action="delete-thread"] {
      color: var(--danger-color);
    }

    .section-empty,
    .rail-search-empty {
      margin: 2px 8px 6px;
      padding: 7px 8px;
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      line-height: 1.4;
    }

    .rail-search-empty {
      border-top: 1px solid var(--border-color);
      padding-top: 12px;
    }

    .tool-button:hover,
    .chat-select:hover {
      background: var(--surface-muted);
    }

    .project-head.active,
    .chat-select.active {
      background: color-mix(in srgb, var(--accent-color) 9%, var(--surface-bg) 91%);
      box-shadow: inset 2px 0 0 color-mix(in srgb, var(--accent-color) 74%, var(--text-color) 26%);
    }

    .project-head.active .project-name,
    .chat-select.active .thread-name {
      font-weight: 600;
    }

    .chat-select.active {
      border-color: transparent;
    }

    .main-pane {
      background: var(--canvas-bg);
    }

    .conversation-scroll {
      display: flex;
      flex: 1 1 0;
      min-height: min(96px, 12dvh);
      flex-direction: column;
      overflow: auto;
      overscroll-behavior: contain;
      scroll-padding-block: 24px;
    }

    .conversation-scroll:focus-visible {
      outline: 2px solid var(--focus-ring-contrast);
      outline-offset: -2px;
      box-shadow: inset 0 0 0 4px var(--focus-ring-color);
    }

    #thread-status-text:not(:empty) {
      padding: 4px 7px;
      border: 1px solid var(--border-color);
      border-radius: 6px;
      background: var(--surface-bg);
      font-size: 10px;
      font-weight: 600;
      letter-spacing: 0.02em;
    }

    .main-top,
    .status-banner,
    .error-strip,
    .interaction-region,
    .run-activity-region {
      width: min(calc(100% - 32px), var(--conversation-width));
      margin-inline: auto;
    }

    .conversation-layout {
      display: grid;
      grid-template-columns: 0 minmax(0, 1fr);
      align-items: start;
      gap: 0;
      width: min(calc(100% - 32px), var(--conversation-width));
      margin-inline: auto;
      flex: 0 0 auto;
    }

    .conversation-layout > .message-list { grid-column: 2; }

    #conversation-timeline[hidden] { display: none; }
    .conversation-layout:has(#conversation-timeline:not([hidden])) {
      grid-template-columns: 28px minmax(0, 1fr);
      column-gap: 12px;
    }
    #conversation-timeline {
      position: sticky;
      top: 12px;
      z-index: 4;
      width: 28px;
      margin-top: 20px;
      align-self: start;
    }
    .timeline-track {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0;
      max-height: var(--timeline-track-height, min(560px, 60dvh));
      overflow-x: hidden;
      overflow-y: auto;
      overscroll-behavior: contain;
      padding-block: 4px;
      scrollbar-width: none;
    }
    .timeline-item {
      display: flex;
      flex: 0 0 24px;
      width: 28px;
      height: 24px;
      align-items: center;
      justify-content: flex-start;
      padding: 0 1px;
      border: 0;
      border-radius: 4px;
      background: transparent;
      color: var(--text-color);
      cursor: pointer;
      touch-action: manipulation;
    }
    .timeline-item:focus-visible {
      outline: 2px solid var(--focus-ring-color);
      outline-offset: -2px;
    }
    .timeline-marker {
      display: block;
      width: var(--marker-width, 6px);
      height: 2px;
      background: color-mix(in srgb, var(--muted-color) 42%, transparent);
      transition: width 160ms ease, background-color 160ms ease;
    }
    .timeline-item[data-bookmarked] .timeline-marker { background: var(--muted-color); height: 3px; }
    .timeline-item:hover .timeline-marker,
    .timeline-item:focus-visible .timeline-marker,
    .timeline-item[aria-current="location"] .timeline-marker {
      width: 26px;
      background: var(--text-color);
    }
    .timeline-preview {
      position: fixed;
      left: var(--timeline-preview-left, 40px);
      top: var(--timeline-preview-top, 100px);
      z-index: 25;
      display: grid;
      width: var(--timeline-preview-width, 360px);
      max-height: var(--timeline-preview-height, 220px);
      overflow: auto;
      gap: 7px;
      padding: 12px;
      border: 1px solid var(--border-color);
      border-radius: 14px;
      background: var(--surface-bg);
      color: var(--text-color);
      text-align: left;
      box-shadow: 0 8px 28px color-mix(in srgb, var(--text-color) 15%, transparent);
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transform: translateX(-4px);
      transition: opacity 140ms ease, transform 140ms ease, visibility 140ms ease;
    }
    #conversation-timeline.preview-open .timeline-preview {
      opacity: 1; visibility: visible; pointer-events: auto; transform: translateX(0);
    }
    .timeline-preview[hidden] { display: none; }
    .timeline-preview-heading { display: flex; align-items: start; gap: 8px; }
    .timeline-preview-title {
      flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis;
      white-space: nowrap; font-size: var(--font-caption-size); font-weight: 600;
    }
    .timeline-preview-copy {
      display: -webkit-box; overflow: hidden; color: var(--muted-color);
      font-size: var(--font-caption-size); line-height: 1.5; white-space: normal;
      -webkit-box-orient: vertical; -webkit-line-clamp: 3;
    }
    .timeline-bookmark { width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center; padding: 4px; border: 0; background: transparent; color: var(--muted-color); border-radius: 6px; }
    .timeline-bookmark svg { width: 18px; height: 18px; stroke: currentColor; fill: none; }
    .timeline-bookmark[aria-pressed="true"] svg { fill: var(--accent-soft); color: var(--text-color); }
    .timeline-bookmark:hover { background: var(--surface-muted); }
    .timeline-preview-jump { justify-self: start; border: 0; border-radius: 6px; background: var(--surface-muted); color: var(--text-color); padding: 6px 10px; font-size: var(--font-caption-size); }
    @media (max-width: 880px), (pointer: coarse) {
      .conversation-layout:has(#conversation-timeline:not([hidden])) { grid-template-columns: 32px minmax(0, 1fr); column-gap: 4px; width: calc(100% - 16px); }
      #conversation-timeline { width: 32px; }
      .timeline-item { width: 32px; min-height: 44px; flex-basis: 44px; }
      .timeline-bookmark { min-width: 44px; min-height: 44px; }
      .timeline-preview-jump { min-height: 44px; }
    }

    .status-banner.visible,
    .error-strip.visible {
      flex: 0 0 auto;
      margin-top: 10px;
    }

    .main-top {
      flex: 0 0 auto;
      grid-auto-rows: max-content;
      max-height: none;
      padding: 10px 0 0;
      overflow: visible;
    }

    .runtime-item {
      min-height: 22px;
      padding-inline: 7px;
      border-color: color-mix(in srgb, var(--border-color) 72%, transparent);
      background: transparent;
      font-weight: 600;
    }

    .onboarding-shell {
      gap: 4px;
      padding: 8px 10px;
      border-color: var(--border-color);
      border-radius: 7px;
      background: var(--surface-muted);
      box-shadow: none;
    }

    .onboarding-shell:not(:has(.onboarding-stage.pending)) {
      display: none;
    }

    .onboarding-shell:not(:has(.onboarding-stage.pending)) #onboarding {
      display: none;
    }

    .onboarding-shell:not(:has(.onboarding-stage.pending)) .onboarding-heading {
      width: 100%;
    }

    .onboarding-checklist {
      gap: 6px;
    }

    .onboarding-stage {
      padding: 7px;
      border-radius: 6px;
      background: var(--surface-bg);
    }

    .send-button,
    .auth-actions button.primary,
    .decision-actions button[data-decision="accept"],
    .decision-actions button[data-action="answer-interaction"] {
      background: color-mix(in srgb, var(--accent-color) 62%, black 38%);
      box-shadow: none;
    }

    .auth-actions button.primary:hover:not(:disabled),
    .decision-actions button[data-decision="accept"]:hover:not(:disabled),
    .decision-actions button[data-action="answer-interaction"]:hover:not(:disabled) {
      background: color-mix(in srgb, var(--accent-color) 54%, black 46%);
    }

    .send-button {
      width: 38px;
      min-width: 38px;
      height: 38px;
      padding: 0;
      border-radius: 10px;
    }

    #send-button span {
      display: none;
    }

    .send-button:hover {
      background: color-mix(in srgb, var(--accent-color) 54%, black 46%);
      transform: translateY(-1px);
    }

    .message-list {
      width: 100%;
      min-width: 0;
      margin: 0;
      padding: 20px 0 8px;
      gap: 18px;
      flex: 0 0 auto;
      min-height: 0;
      overflow: visible;
    }

    .interaction-region {
      flex: 0 0 auto;
      min-height: 0;
      max-height: none;
      padding: 8px 0 18px;
      overflow: visible;
    }

    .run-activity-region {
      position: relative;
      display: grid;
      flex: 0 0 auto;
      grid-template-columns: minmax(0, 1fr);
      align-items: center;
      justify-items: start;
      gap: 8px;
      min-height: 42px;
      margin: 0 auto;
      padding: 2px 0 8px;
    }

    .run-activity-region:empty,
    .run-activity-region[hidden] {
      display: none;
    }

    .run-activity-copy {
      display: flex;
      align-items: center;
      gap: 9px;
      min-width: 0;
      color: var(--muted-color);
      font-size: var(--font-control-size);
      line-height: 1.45;
    }

    .run-elapsed {
      display: grid;
      justify-items: center;
      gap: 10px;
      width: 100%;
      padding: 5px 0 9px;
      border-bottom: 1px solid var(--border-color);
      color: var(--muted-color);
      font-size: var(--font-control-size);
    }

    .run-elapsed-dots {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 3px;
      width: 40px;
      height: 40px;
      border: 1px solid var(--border-color);
      border-radius: 50%;
      background: var(--surface-bg);
    }

    .run-elapsed-dots span {
      width: 4px;
      height: 4px;
      border-radius: 50%;
      background: currentColor;
      animation: codex-dot 1.2s ease-in-out infinite;
    }

    .run-elapsed-dots span:nth-child(2) { animation-delay: 0.15s; }
    .run-elapsed-dots span:nth-child(3) { animation-delay: 0.3s; }

    @keyframes codex-dot {
      0%, 60%, 100% { opacity: 0.35; transform: translateY(0); }
      30% { opacity: 1; transform: translateY(-3px); }
    }

    .run-activity-copy > span:last-child {
      min-width: 0;
      overflow-wrap: anywhere;
    }

    .activity-spinner,
    .step-spinner {
      display: inline-block;
      flex: 0 0 auto;
      border-radius: 999px;
      border: 2px solid color-mix(in srgb, var(--accent-color) 25%, var(--border-color) 75%);
      border-top-color: var(--accent-color);
      animation: codex-spin 820ms linear infinite;
    }

    .activity-spinner {
      width: var(--icon-small-size);
      height: var(--icon-small-size);
    }

    .step-spinner {
      width: var(--icon-small-size);
      height: var(--icon-small-size);
      border-width: 2px;
    }

    .activity-spinner.complete,
    .step-spinner.complete {
      border-color: var(--brand-emerald);
      animation: none;
    }

    .activity-spinner.failed,
    .step-spinner.failed {
      border-color: var(--danger-color);
      animation: none;
    }

    @keyframes codex-spin {
      to {
        transform: rotate(360deg);
      }
    }

    .run-step-wrap {
      position: relative;
      flex: 0 0 auto;
      justify-self: start;
      max-width: 100%;
    }

    .run-step-wrap:hover::before,
    .run-step-wrap:focus-within::before,
    .run-step-wrap.open::before {
      content: "";
      position: absolute;
      left: 0;
      bottom: 100%;
      width: min(360px, calc(100vw - 32px));
      height: 9px;
    }

    .run-step-wrap.tooltip-below::before {
      top: 100%;
      bottom: auto;
    }

    .run-step-chip {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      min-height: 32px;
      max-width: min(100%, 520px);
      padding: 6px 11px;
      border: 1px solid var(--border-color);
      border-radius: 999px;
      background: var(--surface-bg);
      color: var(--muted-color);
      box-shadow: var(--shadow-soft);
      font-size: var(--font-control-size);
      line-height: 20px;
      white-space: nowrap;
    }

    .run-step-chip:hover,
    .run-step-chip:focus-visible,
    .run-step-wrap.open .run-step-chip {
      border-color: color-mix(in srgb, var(--accent-color) 34%, var(--border-color) 66%);
      color: var(--text-color);
      background: var(--surface-muted);
    }

    .run-step-label,
    .run-step-files {
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .run-step-separator {
      color: color-mix(in srgb, var(--muted-color) 55%, transparent);
    }

    .run-step-additions {
      color: color-mix(in srgb, var(--brand-emerald) 82%, var(--text-color) 18%);
      font-variant-numeric: tabular-nums;
    }

    .run-step-deletions {
      color: color-mix(in srgb, var(--danger-color) 84%, var(--text-color) 16%);
      font-variant-numeric: tabular-nums;
    }

    .run-step-agents {
      color: color-mix(in srgb, var(--accent-color) 74%, var(--text-color) 26%);
      font-variant-numeric: tabular-nums;
    }

    .run-step-tooltip {
      position: absolute;
      z-index: 12;
      left: 0;
      bottom: calc(100% + 9px);
      width: min(360px, calc(100vw - 32px));
      max-height: min(480px, calc(100vh - 48px));
      overflow: auto;
      display: grid;
      gap: 8px;
      padding: 12px;
      border: 1px solid var(--border-color);
      border-radius: 11px;
      background: var(--surface-bg);
      color: var(--text-color);
      box-shadow: 0 16px 40px color-mix(in srgb, var(--text-color) 18%, transparent);
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transform: translateY(5px);
      transition: opacity 120ms ease, transform 120ms ease, visibility 120ms ease;
    }

    .run-step-wrap:hover .run-step-tooltip,
    .run-step-wrap:focus-within .run-step-tooltip,
    .run-step-wrap.open .run-step-tooltip {
      opacity: 1;
      visibility: visible;
      pointer-events: auto;
      transform: translateY(0);
    }

    .run-step-wrap.tooltip-below .run-step-tooltip {
      top: calc(100% + 9px);
      bottom: auto;
      transform: translateY(-5px);
    }

    .run-step-wrap.tooltip-below:hover .run-step-tooltip,
    .run-step-wrap.tooltip-below:focus-within .run-step-tooltip,
    .run-step-wrap.tooltip-below.open .run-step-tooltip {
      transform: translateY(0);
    }

    .run-step-tooltip-title {
      font-size: var(--font-caption-size);
      font-weight: 600;
    }

    .run-step-failure {
      display: block;
      margin-top: 2px;
      color: var(--error-color);
      font-size: var(--font-caption-size);
      line-height: 1.4;
    }

    .run-step-section-label {
      color: var(--muted-color);
      font-size: 10px;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }

    .run-stage-list {
      display: grid;
      gap: 3px;
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .run-stage-item {
      display: grid;
      grid-template-columns: 22px minmax(0, 1fr);
      gap: 8px;
      align-items: center;
      min-height: 28px;
      padding: 3px 5px;
      border-radius: 7px;
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      line-height: 1.35;
    }

    .run-stage-item.inProgress {
      color: var(--text-color);
      background: color-mix(in srgb, var(--accent-color) 9%, transparent);
    }

    .run-stage-item.completed {
      color: color-mix(in srgb, var(--text-color) 76%, var(--muted-color) 24%);
    }

    .run-stage-item:hover {
      background: color-mix(in srgb, var(--surface-muted) 78%, transparent);
      color: var(--text-color);
    }

    .run-stage-marker {
      display: grid;
      width: var(--icon-size);
      height: var(--icon-size);
      place-items: center;
      border: 1px solid var(--border-color);
      border-radius: 999px;
      background: var(--surface-bg);
      color: var(--muted-color);
      font-size: 9px;
      font-weight: 600;
    }

    .run-stage-item.inProgress .run-stage-marker {
      border-color: color-mix(in srgb, var(--accent-color) 74%, var(--border-color) 26%);
      color: var(--accent-color);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-color) 11%, transparent);
    }

    .run-stage-item.completed .run-stage-marker {
      border-color: color-mix(in srgb, var(--brand-emerald) 72%, var(--border-color) 28%);
      background: color-mix(in srgb, var(--brand-emerald) 12%, var(--surface-bg) 88%);
      color: color-mix(in srgb, var(--brand-emerald) 84%, var(--text-color) 16%);
    }

    .run-step-agent-summary {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px;
      border: 1px solid color-mix(in srgb, var(--accent-color) 18%, var(--border-color) 82%);
      border-radius: 8px;
      background: color-mix(in srgb, var(--accent-color) 5%, var(--surface-muted) 95%);
      color: var(--muted-color);
      font-size: var(--font-caption-size);
    }

    .run-step-agent-glyph {
      display: inline-flex;
      gap: 2px;
      align-items: center;
    }

    .run-step-agent-glyph::before,
    .run-step-agent-glyph::after {
      width: 7px;
      height: 7px;
      border: 1px solid color-mix(in srgb, var(--accent-color) 72%, var(--border-color) 28%);
      border-radius: 999px;
      background: color-mix(in srgb, var(--accent-color) 14%, var(--surface-bg) 86%);
      content: "";
    }

    .run-step-history {
      display: grid;
      gap: 7px;
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .run-step-history li {
      display: grid;
      grid-template-columns: 10px minmax(0, 1fr);
      gap: 8px;
      align-items: start;
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      line-height: 1.4;
    }

    .run-step-history-dot {
      width: 7px;
      height: 7px;
      margin-top: 5px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--accent-color) 56%, var(--border-color) 44%);
    }

    .run-step-history-dot[data-kind="plan"] {
      background: color-mix(in srgb, var(--brand-emerald) 70%, var(--border-color) 30%);
    }

    .run-step-history-dot[data-kind="patch"] {
      background: color-mix(in srgb, var(--brand-amber) 74%, var(--border-color) 26%);
    }

    .run-step-history-dot[data-kind="subagent"] {
      background: color-mix(in srgb, var(--accent-color) 82%, var(--border-color) 18%);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-color) 10%, transparent);
    }

    .message.streaming .bubble {
      opacity: 0.9;
    }

    .bubble,
    .message.user .bubble {
      max-width: min(880px, 100%);
      padding: 8px 0;
      border: 0;
      border-radius: 0;
      background: transparent;
      box-shadow: none;
    }

    .message.user .bubble {
      padding: 10px 12px;
      border: 1px solid #000;
      border-radius: 10px;
      background: #000;
      color: #fff;
    }

    .message.user .bubble-text,
    .message.user .message-state {
      color: inherit;
    }

    .bubble-text {
      font-family: var(--font-ui);
      font-size: var(--font-body-size);
      line-height: 1.6;
    }

    .composer-shell {
      position: relative;
      z-index: 2;
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      align-items: center;
      width: min(calc(100% - 32px), var(--conversation-width));
      gap: 4px 10px;
      margin: 8px auto 14px;
      padding: 10px 12px max(10px, env(safe-area-inset-bottom));
      border: 1px solid color-mix(in srgb, var(--border-color) 92%, var(--text-color) 8%);
      border-radius: 20px;
      background: var(--surface-bg);
      box-shadow: 0 8px 24px color-mix(in srgb, var(--text-color) 8%, transparent);
      transition: border-color 140ms ease, box-shadow 140ms ease, transform 140ms ease;
    }

    .composer-shell .attachment-toolbar {
      grid-column: 1;
      grid-row: 2;
      min-width: 0;
      padding: 0;
      border: 0;
    }

    .composer-shell .attachment-actions {
      gap: 4px;
    }

    .add-menu {
      position: absolute;
      z-index: 5;
      left: 0;
      bottom: calc(100% + 8px);
      display: grid;
      width: min(360px, 100%);
      max-height: min(60dvh, 420px);
      gap: 2px;
      padding: 8px;
      overflow: auto;
      border: 1px solid var(--border-color);
      border-radius: 16px;
      background: var(--surface-bg);
      box-shadow: 0 12px 36px color-mix(in srgb, var(--text-color) 15%, transparent);
    }

    .add-menu[hidden] { display: none; }
    .add-menu-title { padding: 5px 10px 7px; color: var(--muted-color); font-size: var(--font-caption-size); }
    .add-menu button {
      display: flex;
      align-items: center;
      width: 100%;
      min-height: 44px;
      gap: 10px;
      padding: 8px 10px;
      border: 0;
      border-radius: 10px;
      background: transparent;
      text-align: left;
    }
    .add-menu button:hover,
    .add-menu button:focus-visible { background: var(--surface-muted); }
    .add-menu button svg { flex: 0 0 20px; width: 20px; height: 20px; }
    .add-menu button.hidden { display: none; }
    .composer-shell .attachment-toolbar #add-menu-button {
      width: 32px;
      height: 32px;
      border-radius: 50%;
      background: var(--surface-muted);
    }
    .composer-shell .attachment-toolbar #add-menu-button[aria-expanded="true"] {
      background: var(--text-color);
      color: var(--surface-bg);
    }

    .composer-shell .attachment-toolbar .icon-button {
      width: 32px;
      height: 32px;
      border-color: transparent;
      background: transparent;
    }

    .composer-shell .attachment-toolbar .icon-button:hover,
    .composer-shell .attachment-toolbar .icon-button:focus-visible {
      background: var(--surface-muted);
    }

    .composer-shell .attachment-chips {
      position: absolute;
      left: 12px;
      right: 12px;
      bottom: calc(100% + 8px);
    }

    .composer-shell .composer {
      display: contents;
    }

    .composer-shell .composer textarea {
      grid-column: 1 / -1;
      grid-row: 1;
    }

    .composer-actions { grid-column: 3; grid-row: 2; display: flex; align-items: center; gap: 6px; }
    .composer-actions .icon-button { width: 32px; min-width: 32px; height: 32px; padding: 6px; border: 0; border-radius: 50%; background: transparent; color: var(--muted-color); }
    .composer-actions .icon-button:hover:not(:disabled) { background: var(--surface-muted); color: var(--text-color); }
    .dictation-button[aria-pressed="true"] {
      position: relative;
      background: var(--surface-muted);
      color: var(--text-color);
    }
    .dictation-button[aria-pressed="true"]::after {
      content: "";
      position: absolute;
      width: 6px;
      height: 6px;
      right: 1px;
      bottom: 1px;
      border-radius: 50%;
      background: var(--danger-color);
    }
    .context-usage-button svg { width: 20px; height: 20px; stroke-width: 2.5; }
    .context-usage-button[hidden] { display: none; }
    .context-track { opacity: .2; }
    .context-fill { stroke-dasharray: 0 100; transition: stroke-dasharray 180ms ease; }
    .context-usage-button[data-level="high"] { color: var(--brand-amber); }
    .context-usage-button[data-level="full"] { color: var(--danger-color); }
    .context-usage-button[data-level="unknown"] .context-track { stroke-dasharray: 2 3; }
    @media (prefers-reduced-motion: reduce) { .context-fill { transition: none; } }
    :host([data-motion="reduced"]) .context-fill { transition: none; }

    .composer-shell .composer .send-button {
      width: 32px;
      min-width: 32px;
      height: 32px;
      border-radius: 50%;
      background: var(--text-color);
      color: var(--surface-bg);
    }

    .composer-shell .composer .send-button:hover:not(:disabled) { background: color-mix(in srgb, var(--text-color) 85%, var(--surface-bg)); transform: none; }

    .composer-shell .composer-diagnostics {
      display: block;
      grid-column: 2;
      grid-row: 2;
      min-width: 0;
    }

    .composer-shell .compact-toolbar {
      min-width: 0;
      padding: 0;
      border: 0;
    }

    .composer-shell .composer-status {
      grid-column: 1 / -1;
      grid-row: 3;
    }

    .composer-shell:focus-within {
      border-color: color-mix(in srgb, var(--accent-color) 56%, var(--border-color) 44%);
      box-shadow: 0 10px 26px color-mix(in srgb, var(--text-color) 10%, transparent), 0 0 0 2px color-mix(in srgb, var(--accent-color) 9%, transparent);
    }

    .composer-shell.retry-ready {
      border-color: color-mix(in srgb, var(--brand-amber) 50%, var(--border-color) 50%);
      box-shadow: 0 10px 24px color-mix(in srgb, var(--brand-amber) 12%, transparent);
    }

    .composer-shell.retry-ready .composer-status {
      color: color-mix(in srgb, var(--brand-amber) 70%, var(--text-color) 30%);
      font-weight: 600;
    }

    .composer textarea {
      min-height: 64px;
      max-height: 220px;
      padding: 8px 4px;
      border: 0;
      border-radius: 10px;
      outline: 0;
      background: transparent;
      box-shadow: none;
      font-size: var(--font-body-size);
      line-height: 1.5;
      resize: none;
    }

    .composer-status:empty {
      display: none;
    }

    .empty-state.empty-state-main {
      align-content: center;
      justify-items: center;
      min-height: clamp(280px, 48vh, 520px);
      padding: 48px 24px;
      color: var(--text-color);
    }

    .empty-state-main .empty-state-body {
      display: grid;
      justify-items: center;
      gap: 10px;
      max-width: 440px;
    }

    .empty-state-mark {
      display: inline-grid;
      width: 52px;
      height: 52px;
      margin-bottom: 6px;
      place-items: center;
      border: 1px solid color-mix(in srgb, var(--accent-color) 24%, var(--border-color) 76%);
      border-radius: 14px;
      background: color-mix(in srgb, var(--accent-color) 9%, var(--surface-bg) 91%);
      color: color-mix(in srgb, var(--accent-color) 70%, var(--text-color) 30%);
      box-shadow: 0 10px 28px color-mix(in srgb, var(--text-color) 10%, transparent);
    }

    .empty-state-mark svg {
      width: 28px;
      height: 28px;
      stroke: currentColor;
      fill: none;
      stroke-width: 1.8;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    .empty-state-main .empty-state-kicker {
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }

    .empty-state-main .title {
      font-size: clamp(22px, 3vw, 30px);
      letter-spacing: -0.025em;
      white-space: normal;
    }

    .empty-state-main .empty-note {
      max-width: 360px;
      font-size: var(--font-body-size);
    }

    .empty-state-cta {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      min-height: 40px;
      margin-top: 6px;
      padding: 0 14px;
      border-color: transparent;
      border-radius: 8px;
      color: var(--surface-bg);
      background: color-mix(in srgb, var(--accent-color) 64%, var(--text-color) 36%);
      font-weight: 600;
    }

    .empty-state-cta svg {
      width: var(--icon-size);
      height: var(--icon-size);
      stroke: currentColor;
      fill: none;
      stroke-width: 1.75;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    .empty-state-cta:hover {
      border-color: transparent;
      background: color-mix(in srgb, var(--accent-color) 72%, var(--text-color) 28%);
    }

    .interaction-summary {
      position: sticky;
      top: 0;
      z-index: 1;
      display: flex;
      align-items: baseline;
      gap: 8px;
      min-width: 0;
      padding: 2px 2px 4px;
      background: var(--surface-bg);
      color: var(--text-color);
    }

    .interaction-summary strong {
      font-size: var(--font-control-size);
      font-weight: 600;
    }

    .interaction-summary-count,
    .interaction-summary-cue {
      color: var(--muted-color);
      font-size: var(--font-caption-size);
    }

    .interaction-summary-cue {
      margin-left: auto;
      text-align: right;
    }

    .error-strip {
      background: var(--danger-surface);
      color: var(--text-color);
    }

    .error-strip.visible {
      display: grid;
      grid-template-columns: 20px minmax(0, 1fr) auto;
      gap: 10px;
      align-items: center;
      padding: 10px 12px;
      border-color: color-mix(in srgb, var(--danger-color) 34%, var(--border-color) 66%);
      border-left: 3px solid var(--danger-color);
      border-radius: 10px;
    }

    .error-icon {
      display: grid;
      place-items: center;
      color: var(--danger-color);
    }

    .error-icon svg {
      width: 18px;
      height: 18px;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.75;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    .error-copy {
      display: grid;
      gap: 2px;
      min-width: 0;
    }

    .assist-conversation-notice { flex-shrink: 0; }
    .assist-conversation-notice.visible { grid-template-columns: 20px minmax(0, 1fr); }
    .assist-conversation-notice[hidden] { display: none; }
    .assist-conversation-notice .error-title { color: var(--danger-color); }
    .assist-conversation-notice .error-message { overflow-wrap: anywhere; }

    .error-title {
      color: var(--text-color);
      font-size: var(--font-caption-size);
      font-weight: 600;
      line-height: 1.35;
    }

    .error-message {
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      line-height: 1.45;
      overflow-wrap: anywhere;
    }

    .error-actions {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex: 0 0 auto;
    }

    .error-action {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      min-height: 30px;
      padding: 0 9px;
      border-radius: 6px;
      color: var(--text-color);
      background: var(--surface-bg);
      font-size: var(--font-caption-size);
      font-weight: 600;
    }

    .error-action.primary {
      border-color: color-mix(in srgb, var(--accent-color) 48%, var(--border-color) 52%);
      background: color-mix(in srgb, var(--accent-color) 12%, var(--surface-bg) 88%);
    }

    .error-action:hover:not(:disabled) {
      background: var(--surface-alt);
    }

    .error-action svg {
      width: 14px;
      height: 14px;
      stroke: currentColor;
      fill: none;
      stroke-width: 1.75;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    .status-banner {
      background: var(--warning-surface);
      color: var(--text-color);
    }

    .status-banner.error {
      background: var(--danger-surface);
      color: var(--text-color);
    }

    .approval-card,
    .user-input-card {
      background: var(--surface-bg);
      box-shadow: none;
    }

    .approval-card .decision-command,
    .approval-card .decision-scope,
    .user-input-card fieldset,
    .mode-boundaries {
      background: var(--surface-alt);
    }

    .status-pill.running,
    .progress-dot.active {
      background: var(--accent-surface);
    }

    .status-pill.idle,
    .progress-dot.complete,
    .tool-chip.available {
      background: var(--success-surface);
    }

    .status-pill.error,
    .progress-dot.error,
    .stop-button {
      background: var(--danger-surface);
    }

    .stop-button:hover:not(:disabled) {
      border-color: var(--danger-color);
    }

    .runtime-notice {
      background: var(--warning-surface);
      color: var(--text-color);
    }

    .auth-plan {
      color: var(--text-color);
      background: var(--surface-alt);
    }

    .toolbar-card,
    .compact-select,
    .copy-button,
    .attachment-chip,
    .tool-chip,
    .file-row.active,
    .browser-card,
    .panel-form {
      background: var(--surface-bg);
      box-shadow: none;
    }

    .copy-button:hover:not(:disabled) {
      background: var(--surface-muted);
      color: var(--text-color);
    }

    .onboarding-shell,
    .onboarding-stage {
      background: var(--surface-muted);
      box-shadow: none;
    }

    .side-scroll {
      gap: 0;
      padding: 0;
    }

    .side-panel,
    .activity-center {
      display: grid;
      min-width: 0;
      align-content: start;
    }

    .activity-center-section {
      display: grid;
      gap: 10px;
      min-width: 0;
      padding: 18px 16px;
      border-bottom: 1px solid var(--border-color);
    }

    .activity-center-section:last-child {
      border-bottom: 0;
    }

    .activity-center-heading {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .activity-center-heading h3,
    .activity-center-summary {
      margin: 0;
    }

    .activity-center-heading h3 {
      font-size: var(--font-control-size);
      font-weight: 600;
      letter-spacing: -0.01em;
    }

    .activity-center-summary {
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      line-height: 1.55;
    }

    .activity-center-rows {
      display: grid;
      gap: 5px;
    }

    .activity-center-section[data-section="subagents"] .activity-center-rows {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 6px;
    }

    .activity-agent-strip {
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: 28px;
      color: var(--text-color);
      font-size: var(--font-caption-size);
    }

    .activity-agent-markers {
      display: inline-flex;
      align-items: center;
      padding-right: 2px;
    }

    .activity-agent-marker {
      width: 15px;
      height: 15px;
      margin-left: -3px;
      border: 2px solid var(--context-bg);
      border-radius: 999px;
      background: var(--agent-marker, var(--accent-color));
      box-shadow: 0 0 0 1px color-mix(in srgb, var(--agent-marker, var(--accent-color)) 28%, transparent);
    }

    .activity-agent-marker:first-child {
      margin-left: 0;
    }

    .activity-agent-marker:nth-child(1) { --agent-marker: #f472b6; }
    .activity-agent-marker:nth-child(2) { --agent-marker: #2dd4bf; }
    .activity-agent-marker:nth-child(3) { --agent-marker: #facc15; }
    .activity-agent-marker:nth-child(4) { --agent-marker: #60a5fa; }

    .activity-agent-done {
      margin-left: auto;
      color: var(--muted-color);
    }

    .activity-agent-attention {
      color: var(--danger-color);
      font-weight: 600;
    }

    .activity-center-section[data-section="subagents"] .context-row {
      display: grid;
      gap: 2px;
      padding: 7px 8px;
      border-radius: 8px;
      background: var(--surface-muted);
    }

    .activity-center-section[data-section="background"] .context-row,
    .activity-center-section[data-section="browser"] .context-row,
    .activity-center-section[data-section="sources"] .context-row {
      min-height: 26px;
    }

    .activity-center-section .section-action {
      width: 28px;
      height: 28px;
      border-color: transparent;
      background: transparent;
    }

    .activity-center-section .section-action:hover,
    .activity-center-section .section-action:focus-visible {
      background: var(--surface-muted);
    }

    .side-pane .side-header {
      min-height: 52px;
      padding: 14px 16px 8px;
      border-bottom: 0;
    }

    .side-pane .side-header .eyeline {
      display: none;
    }

    .side-pane .side-header .title {
      font-size: 16px;
      letter-spacing: -0.01em;
    }

    .side-pane .section-label {
      font-size: var(--font-caption-size);
      font-weight: 600;
      letter-spacing: 0.04em;
    }

    .side-section {
      gap: 8px;
      padding: 12px 14px;
      border: 0;
      border-bottom: 1px solid var(--border-color);
      border-radius: 0;
      background: transparent;
      box-shadow: none;
    }

    .side-tab-list {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 0;
      padding: 0 12px;
      border-bottom: 1px solid var(--border-color);
    }

    .side-tab {
      min-width: 0;
      min-height: 36px;
      padding: 0 6px;
      border: 0;
      border-radius: 0;
      background: transparent;
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      font-weight: 600;
    }

    .side-tab:hover,
    .side-tab:focus-visible {
      border: 0;
      background: transparent;
      color: var(--text-color);
    }

    .side-tab[aria-selected="true"] {
      background: transparent;
      color: var(--text-color);
      box-shadow: inset 0 -2px 0 color-mix(in srgb, var(--accent-color) 62%, var(--text-color) 38%);
    }

    [data-side-tab-panel][hidden] {
      display: none;
    }

    .usage-panel {
      display: grid;
      gap: 12px;
    }

    .reset-credit-section {
      display: grid;
      gap: 10px;
      padding-top: 12px;
      border-top: 1px solid var(--border-color);
    }

    .reset-credit-section h3 { margin: 0; font-size: var(--font-body-size); }

    .reset-credit-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding: 10px;
      border: 1px solid var(--border-color);
      border-radius: 10px;
    }

    .reset-credit-row > .usage-note { width: 100%; margin: 0; }

    .usage-limit-grid {
      display: grid;
      gap: 10px;
    }

    .usage-limit-grid .mini-limit {
      display: grid;
      gap: 5px;
      padding: 10px;
      border: 1px solid var(--border-color);
      border-radius: 8px;
      background: var(--surface-muted);
    }

    .usage-limit-grid .mini-limit-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
    }

    .usage-limit-grid .mini-limit-name,
    .usage-limit-grid .limit-subline {
      color: var(--muted-color);
      font-size: var(--font-caption-size);
    }

    .usage-limit-grid .limit-value {
      font-size: var(--font-body-size);
      font-weight: 600;
    }

    .usage-limit-grid .mini-limit-bar {
      height: 4px;
      overflow: hidden;
      border-radius: 999px;
      background: color-mix(in srgb, var(--border-color) 68%, transparent);
    }

    .usage-limit-grid .mini-limit-fill {
      display: block;
      width: var(--limit-width, 0%);
      height: 100%;
      border-radius: inherit;
      background: var(--limit-color, var(--brand-emerald));
    }

    .usage-note {
      margin: 0;
      color: var(--muted-color);
      font-size: var(--font-caption-size);
      line-height: 1.5;
    }

    .mobile-header-actions,
    .mobile-drawer-scrim {
      display: none;
    }

    @media (min-width: 1121px) and (max-width: 1480px) {
      .shell {
        grid-template-columns: clamp(255px, 17vw, 280.5px) minmax(0, 1fr);
      }

      .side-pane {
        position: fixed;
        z-index: 4;
        top: 12px;
        right: 12px;
        bottom: 12px;
        width: min(92vw, 306px);
        height: auto;
        margin: 0;
        border-radius: 18px;
        transform: translateX(calc(100% + 28px));
        transition: transform 180ms ease, box-shadow 180ms ease;
        will-change: transform;
      }

      .side-pane.drawer-open {
        transform: translateX(0);
      }

      .mobile-header-actions {
        display: flex;
        align-items: center;
        gap: 4px;
      }

      #mobile-nav-toggle {
        display: none;
      }

      #mobile-context-toggle {
        display: inline-flex;
        width: 32px;
        height: 32px;
        border-radius: 6px;
        background: var(--surface-muted);
      }

      .mobile-drawer-scrim {
        display: block;
        position: fixed;
        inset: 0;
        z-index: 3;
        width: 100%;
        height: 100%;
        border: 0;
        border-radius: 0;
        background: color-mix(in srgb, var(--text-color) 24%, transparent);
        cursor: default;
        opacity: 0;
        transition: opacity 180ms ease;
      }

      .mobile-drawer-scrim[hidden] {
        display: none;
      }

      .mobile-drawer-scrim.open {
        opacity: 1;
      }
    }

    @media (max-width: 1120px) {
      .shell {
        grid-template-columns: minmax(200.6px, 217.6px) minmax(0, 1fr);
        grid-template-rows: minmax(0, 1fr) clamp(260px, 34vh, 340px);
      }

      .onboarding-checklist {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }

      .side-pane {
        grid-column: 1 / -1;
        grid-row: 2;
        min-height: 0;
        margin: 0;
        border-radius: 0;
        box-shadow: none;
      }
    }

    @media (max-width: 880px) {
      .composer-shell .composer .send-button,
      .composer-shell .composer-actions .icon-button,
      .composer-shell .attachment-toolbar .icon-button { min-width: 44px; width: 44px; height: 44px; }
      .shell.desktop-route { display: block; overflow: hidden; }
      .shell.desktop-route .main-pane { min-height: 0; height: 100%; }
      .shell.desktop-route .main-pane { display: flex; }
      .shell.desktop-route .main-pane > .main-header { display: grid !important; order: 0; }
      .shell.desktop-route .main-pane > .desktop-feature-surface { order: 1; min-height: 0; }
      .desktop-feature-surface { padding: 24px 16px 40px; }
      .desktop-feature-header { margin-bottom: 22px; }
      .desktop-feature-title { font-size: 24px; }
      .desktop-table thead { display: none; }
      .desktop-table,
      .desktop-table tbody,
      .desktop-table tr,
      .desktop-table td { display: block; width: 100%; }
      .desktop-table tr { padding: 12px 0; border-bottom: 1px solid var(--border-color); }
      .desktop-table td { display: grid; grid-template-columns: minmax(96px, 34%) minmax(0, 1fr); gap: 12px; padding: 5px 0; border: 0; }
      .desktop-table td::before { content: attr(data-label); color: var(--muted-color); font-size: var(--font-caption-size); font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; }
      .desktop-table-actions { display: flex !important; flex-wrap: wrap; gap: 6px; padding-top: 9px !important; }
      .desktop-table-actions::before { display: none; }
      .desktop-toolbar { align-items: flex-start; flex-direction: column; gap: 10px; }
      .desktop-toolbar > button { width: 100%; }
      .settings-tabs { overflow-x: auto; flex-wrap: nowrap; padding-bottom: 8px; }
      .settings-tab { flex: 0 0 auto; min-height: 44px; }
      .settings-panel .settings-card,
      .settings-panel .host-access-settings { padding: 18px; }
      .settings-panel .desktop-form-actions,
      .settings-card-actions { align-items: stretch; flex-direction: column; }
      .settings-panel .desktop-form-actions > .panel-button,
      .settings-card-actions > .panel-button { width: 100%; }

      .shell {
        display: block;
        height: 100%;
        max-height: none;
        min-height: 0;
        overflow: hidden;
        padding-top: max(0px, calc(var(--panel-safe-area-top) - var(--panel-viewport-top, 0px)));
      }

      .main-pane {
        min-height: 0;
        height: 100%;
        position: relative;
        z-index: 1;
      }

      .main-header {
        display: grid;
        grid-template-columns: 44px minmax(0, 1fr) 44px auto;
        align-items: center;
        padding-inline: 16px;
      }

      .main-header .title-block { grid-column: 2; grid-row: 1; min-width: 0; }
      .main-header .mobile-header-actions { display: contents; }
      #mobile-nav-toggle { grid-column: 1; grid-row: 1; }
      #mobile-context-toggle { grid-column: 3; grid-row: 1; }
      .main-header .row-actions { grid-column: 4; grid-row: 1; }

      .main-header .status-text {
        display: none;
      }

      .mobile-header-actions {
        display: flex;
        align-items: center;
        gap: 4px;
        margin-left: 0;
      }

      .main-header .row-actions {
        gap: 4px;
      }

      .mobile-drawer-toggle {
        display: inline-flex;
        width: 32px;
        height: 32px;
        border-radius: 6px;
        background: var(--surface-muted);
      }

      .mobile-drawer-toggle svg {
        pointer-events: none;
      }

      .rail-pane,
      .side-pane {
        position: fixed;
        top: max(var(--panel-viewport-top, 0px), var(--panel-safe-area-top));
        bottom: 0;
        z-index: 4;
        width: min(88vw, 360px);
        min-height: 0;
        height: auto;
        transition: transform 180ms ease, box-shadow 180ms ease;
        box-shadow: 0 12px 32px color-mix(in srgb, var(--text-color) 18%, transparent);
        will-change: transform;
      }

      .rail-pane {
        left: 0;
        border-right: 1px solid var(--border-color);
        transform: translateX(-105%);
      }

      .side-pane {
        right: 0;
        border-left: 1px solid var(--border-color);
        transform: translateX(105%);
      }

      .rail-pane.drawer-open,
      .side-pane.drawer-open {
        transform: translateX(0);
      }

      .mobile-drawer-scrim {
        display: block;
        position: fixed;
        inset: max(var(--panel-viewport-top, 0px), var(--panel-safe-area-top)) 0 0;
        z-index: 3;
        width: 100%;
        height: auto;
        border: 0;
        border-radius: 0;
        background: color-mix(in srgb, var(--text-color) 28%, transparent);
        cursor: default;
        opacity: 0;
        transition: opacity 180ms ease;
      }

      .mobile-drawer-scrim[hidden] {
        display: none;
      }

      .mobile-drawer-scrim.open {
        opacity: 1;
      }

      .main-top,
      .interaction-region,
      .message-list,
      .run-activity-region,
      .composer-shell {
        width: calc(100% - 24px);
      }

      .composer-shell .composer-diagnostics {
        grid-column: 1 / -1;
        grid-row: 3;
      }

      .composer-shell .composer-status {
        grid-row: 4;
      }

      .compact-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: stretch;
        gap: 0;
      }

      .composer-utility {
        flex: 1 1 100%;
        min-height: 44px;
        justify-content: space-between;
      }

      .composer-utility + .composer-utility {
        padding-left: 0;
        border-left: 0;
        border-top: 1px solid var(--border-color);
      }

      .composer-limits-button,
      .compact-select {
        min-height: 44px;
        font-size: var(--font-body-size);
      }

      #git-review-scope,
      #git-review input {
        min-height: 44px;
        font-size: var(--font-body-size);
      }

      .composer-diagnostics {
        display: block;
        border-top: 1px solid var(--border-color);
      }

      .composer-diagnostics > summary {
        display: flex;
        align-items: center;
        min-height: 40px;
        padding: 0 2px;
        color: var(--muted-color);
        cursor: pointer;
        font-size: var(--font-caption-size);
        font-weight: 600;
        list-style: none;
      }

      .composer-diagnostics > summary::-webkit-details-marker {
        display: none;
      }

      .composer-diagnostics > summary::after {
        content: "Show";
        margin-left: auto;
        color: var(--accent-color);
        font-size: var(--font-caption-size);
      }

      .composer-diagnostics[open] > summary::after {
        content: "Hide";
      }

      .composer-diagnostics > .compact-toolbar {
        padding: 0 0 8px;
      }

      .field-grid {
        grid-template-columns: 1fr;
      }

      .composer {
        grid-template-columns: minmax(0, 1fr) auto;
      }

      .rail-pane .search-shell {
        height: 44px;
      }

      .rail-pane button[data-action] {
        min-height: 44px;
      }

      .rail-pane .icon-button.small,
      .rail-pane .project-collapse-button,
      .rail-pane .thread-actions-toggle,
      .rail-pane .section-action {
        width: 44px;
        min-width: 44px;
        height: 44px;
      }

      .rail-pane .section-head {
        min-height: 48px;
      }

      .rail-pane .project-head {
        grid-template-columns: 44px minmax(0, 1fr) 44px;
        min-height: 48px;
        padding-block: 0;
      }

      .rail-pane .project-button,
      .rail-pane .chat-select,
      .rail-pane .chat-row {
        min-height: 44px;
      }

      .rail-pane .chat-row {
        grid-template-columns: minmax(0, 1fr) 44px;
      }

      .rail-pane .rail-menu-item {
        min-height: 44px;
      }

      .onboarding-checklist {
        grid-template-columns: 1fr;
      }

      .onboarding-heading {
        align-items: flex-start;
        flex-direction: column;
        gap: 3px;
      }

      .interaction-region {
        flex: 0 0 auto;
        max-height: none;
        min-height: 0;
        padding-inline: 0;
        overflow: visible;
      }

      .interaction-summary {
        flex-wrap: wrap;
        gap: 4px 8px;
      }

      .interaction-summary-cue {
        width: 100%;
        margin-left: 0;
        text-align: left;
      }

      .main-top {
        max-height: none;
        overflow: visible;
      }

      .banner-action,
      .banner-dismiss {
        min-width: 44px;
        min-height: 44px;
      }

      .status-banner.visible {
        grid-template-columns: 20px minmax(0, 1fr) 44px;
        align-items: start;
      }

      .banner-actions {
        grid-column: 2;
        grid-row: 2;
        justify-content: flex-start;
      }

      .banner-dismiss {
        grid-column: 3;
        grid-row: 1;
      }

      .message-list {
        flex: 0 0 auto;
        min-height: 0;
        overflow: visible;
      }

      .run-activity-region {
        width: calc(100% - 24px);
        align-items: flex-start;
        flex-direction: column;
        padding-left: 0;
      }

      .run-step-wrap {
        width: 100%;
        max-width: 100%;
        transform: none;
      }

      .run-step-chip {
        max-width: 100%;
      }

      .run-step-chip {
        min-height: 44px;
      }

      .pdf-preview-toolbar {
        align-items: stretch;
        gap: 4px;
      }

      .pdf-preview-toolbar button {
        min-width: 44px;
        min-height: 44px;
        padding: 8px;
      }

      .pdf-preview-control-group {
        flex: 1 1 auto;
        justify-content: center;
      }

      .pdf-preview-action-group {
        flex: 1 1 100%;
        justify-content: flex-end;
        margin-left: 0;
        padding-top: 4px;
        border-top: 1px solid var(--border-color);
      }

      .pdf-preview-open > span,
      .pdf-preview-retry > span,
      .pdf-preview-download > span {
        display: none;
      }

      .run-step-tooltip {
        right: 0;
        left: 0;
        width: min(360px, calc(100vw - 24px));
      }

      .run-step-wrap.open {
        display: grid;
        gap: 8px;
      }

      .run-step-wrap.open .run-step-tooltip {
        position: relative;
        inset: auto;
        width: 100%;
        max-height: min(50dvh, 360px);
        margin-top: 0;
        transform: none;
      }

      .interaction-card {
        scroll-margin-block: 52px 160px;
      }

      .main-pane {
        overflow-x: hidden;
        overflow-y: hidden;
        overscroll-behavior: contain;
      }

      .composer-shell {
        bottom: 8px;
        margin-block: 8px;
      }

      .decision-actions button {
        flex: 1 1 120px;
      }

      .error-strip.visible {
        grid-template-columns: 20px minmax(0, 1fr);
        gap: 8px;
      }

      .error-actions {
        grid-column: 2;
        width: 100%;
      }

      .error-action.primary {
        flex: 1 1 auto;
      }
    }

    @media (max-height: 600px) {
      .main-pane {
        overflow-y: auto;
        overscroll-behavior: contain;
        scroll-padding-block: 8px;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      *,
      *::before,
      *::after {
        scroll-behavior: auto !important;
        transition-duration: 0.01ms !important;
        animation-duration: 0.01ms !important;
        animation-iteration-count: 1 !important;
      }

      .status-pill.running,
      .activity-spinner,
      .step-spinner,
      .desktop-feature-spinner {
        animation: none !important;
        border-color: color-mix(in srgb, var(--accent-color) 64%, var(--border-color) 36%);
      }
    }
    ${compactComposerStyles}
    ${bottomPaneResizeStyles}
  </style>
  <div class="shell">
    <div class="pane rail-pane" id="workspace-drawer" role="navigation" aria-label="Workspace navigation">
      <div class="rail-header">
        <div class="rail-brand">
          <span class="rail-brand-icon" id="rail-brand-icon" aria-hidden="true"></span>
          <div class="title-block">
            <span class="title" id="panel-title">Codex Bridge</span>
            <span class="account-pill unavailable" id="account-pill">Account unavailable</span>
          </div>
        </div>
        <button class="icon-button" type="button" data-action="toggle-app-menu" id="app-menu-toggle" aria-label="Panel options" aria-controls="app-menu" aria-expanded="false"></button>
      <div class="app-menu" id="app-menu" hidden>
          <button class="app-menu-item" type="button" data-action="toggle-focus" id="focus-mode-button" aria-pressed="false">
            <span>Focus mode</span>
            <span class="menu-shortcut">Fullscreen</span>
          </button>
          <div class="app-menu-feedback" id="focus-mode-feedback" role="status" aria-live="polite"></div>
          <div class="account-menu-section" id="account-menu-section" hidden>
            <span class="account-menu-title">ChatGPT accounts</span>
            <div id="account-menu-list"></div>
            <div class="account-menu-footer">
              <input class="account-menu-label" id="account-profile-label" type="text" maxlength="60" autocomplete="off" aria-label="Name for current account" placeholder="Name current account" />
              <button class="app-menu-item" type="button" data-action="save-account-profile" id="save-account-profile">Save current account</button>
              <button class="app-menu-item" type="button" data-action="add-account-profile" id="add-account-profile">Add another account</button>
            </div>
            <div class="app-menu-feedback" id="account-menu-feedback" role="status" aria-live="polite"></div>
          </div>
        </div>
      </div>
      <div class="rail-actions">
        <button class="tool-button" type="button" data-action="new-direct-chat" id="new-direct-chat-button" title="New chat" aria-label="New chat"></button>
        <label class="search-shell" for="search-input">
          <span id="search-icon"></span>
          <input id="search-input" type="search" placeholder="Search" aria-label="Search chats and projects" autocomplete="off" />
        </label>
      </div>
      <nav class="desktop-destinations" aria-label="Application destinations" id="desktop-destinations"></nav>
      <section id="transcript-search" aria-label="Search messages" hidden>
        <label><input type="checkbox" id="search-archived" /> Include archived chats</label>
        <div id="transcript-search-results" role="status"></div>
        <button type="button" id="transcript-search-more" data-action="more-transcript-results" hidden>More matching messages</button>
      </section>
      <div class="forms-stack">
        <section class="panel-form" id="project-form-panel"></section>
        <section class="panel-form" id="thread-form-panel"></section>
      </div>
      <div class="section-scroll">
        <div class="rail-sections">
          <details id="attention-inbox" hidden><summary id="attention-inbox-heading">Attention inbox</summary><p class="row-meta">Current requests, failed runs and completed turns. Opening a chat does not resolve these items.</p><div class="composer-utility"><label class="composer-utility-label" for="attention-kind">Status</label><span class="composer-select"><select id="attention-kind" class="compact-select"><option value="all">All statuses</option><option value="interaction">Waiting for input</option><option value="failure">Failed</option><option value="review">Ready to review</option></select></span></div><div class="composer-utility"><label class="composer-utility-label" for="attention-project">Project</label><span class="composer-select"><select id="attention-project" class="compact-select"><option value="">All projects</option></select></span></div><button class="composer-limits-button" type="button" data-action="refresh-attention">Refresh attention</button><div id="attention-inbox-items" role="status"></div></details>
          <section class="rail-section" id="direct-section"></section>
          <section class="rail-section flat" id="project-section"></section>
          <section class="rail-section" id="archived-section"></section>
          <section class="rail-section" id="assistant-section"></section>
          <div class="rail-search-empty" id="rail-search-empty" role="status" hidden></div>
        </div>
      </div>
    </div>

    <main class="pane main-pane">
      <section class="desktop-feature-surface" id="desktop-feature-surface" aria-live="polite" tabindex="-1"></section>
      <div class="main-header">
        <div class="title-block">
          <span class="eyeline" id="thread-project-label">Ready</span>
          <span class="title" id="thread-title-label">Select a chat</span>
          <span class="subline" id="thread-path-label"></span>
          <span class="subline" id="thread-host-access-label" hidden></span>
        </div>
        <div class="mobile-header-actions" role="group" aria-label="Panel navigation">
          <button class="icon-button mobile-drawer-toggle" type="button" data-action="toggle-mobile-nav" id="mobile-nav-toggle" aria-label="Chats" aria-controls="workspace-drawer" aria-expanded="false"></button>
          <button class="icon-button mobile-drawer-toggle" type="button" data-action="toggle-mobile-context" id="mobile-context-toggle" aria-label="Context" aria-controls="context-drawer" aria-expanded="false"></button>
        </div>
        <div class="row-actions thread-controls">
          <div class="status-text" id="thread-status-text"></div>
          <button class="icon-button" type="button" data-action="toggle-chat-menu" title="Chat actions" aria-label="Chat actions" aria-expanded="false" aria-controls="chat-context-menu" id="chat-menu-button"></button>
          <button class="thread-share" type="button" data-action="share-chat" title="Copy chat link · Home Assistant sign-in required" aria-label="Share: copy chat link · Home Assistant sign-in required" id="share-chat-button"></button>
          <button class="icon-button" type="button" data-action="toggle-activity" title="Show activity" aria-label="Show activity" aria-pressed="false" id="toggle-activity-button"></button>
          <button class="icon-button" type="button" data-action="toggle-bottom-panel" title="Toggle bottom panel" aria-label="Toggle bottom panel" aria-controls="bottom-panel" aria-expanded="false" id="toggle-bottom-button"></button>
          <button class="icon-button" type="button" data-action="toggle-context" title="Toggle side panel" aria-label="Toggle side panel" aria-controls="context-drawer" aria-expanded="true" id="toggle-context-button"></button>
          <span id="share-status" class="sr-only" role="status"></span>
        </div>
      </div>
      <div class="status-banner" id="status-banner" role="status" aria-live="polite"></div>
      <div class="error-strip" id="error-strip" role="alert" aria-live="assertive"></div>
      <section id="goal-controls" aria-label="Manual goal" hidden></section>
      <section id="conversation-search" aria-label="Find in selected chat" hidden><div class="row-actions"><label class="composer-utility"><span class="composer-utility-label">Find in chat</span><input id="conversation-search-input" type="search" maxlength="256" aria-label="Find in selected chat" aria-describedby="conversation-search-status" placeholder="Search retained messages" autocomplete="off" /></label><button class="composer-limits-button" type="button" id="conversation-search-previous" data-action="previous-conversation-match">Previous</button><button class="composer-limits-button" type="button" id="conversation-search-next" data-action="next-conversation-match">Next</button><span class="row-meta" id="conversation-search-status" role="status"></span></div><p class="row-meta" id="conversation-search-preview"></p></section>
      <section class="error-strip assist-conversation-notice" id="assist-conversation-notice" role="note" aria-labelledby="assist-conversation-title" aria-live="polite" hidden>
        <span class="error-icon" id="assist-conversation-icon" aria-hidden="true"></span>
        <div class="error-copy">
          <strong class="error-title" id="assist-conversation-title">Home Assistant conversation</strong>
          <span class="error-message">${ASSIST_PROMPT_MESSAGE}</span>
        </div>
      </section>
      <div class="conversation-scroll" id="conversation-scroll" role="region" aria-label="Conversation" tabindex="0">
        <div class="main-top">
          <div class="runtime-shell" id="runtime-strip"></div>
          <section class="onboarding-shell" id="onboarding-shell">
            <div class="onboarding-heading">
              <strong id="onboarding-title">Home Assistant setup</strong>
              <span id="onboarding-summary">Everything stays behind your Home Assistant sign-in.</span>
            </div>
            <div id="onboarding"></div>
          </section>
        </div>
        <div class="conversation-layout" id="conversation-layout">
          <nav id="conversation-timeline" aria-label="Conversation turns" hidden>
            <div class="timeline-track" id="conversation-timeline-track" role="group" aria-label="Conversation turns"></div>
            <div class="timeline-preview timeline-preview-desktop" id="conversation-timeline-desktop-preview" role="group" aria-label="Turn preview" hidden></div>
          </nav>
          <div class="message-list" id="message-list" role="log" aria-live="polite" aria-relevant="additions"></div>
        </div>
        <section class="run-activity-region" id="run-activity" role="status" aria-live="polite" aria-atomic="true" aria-label="Codex run activity" hidden></section>
        <section class="interaction-region" id="interaction-region" aria-label="Codex decisions" aria-live="polite" aria-relevant="additions removals"></section>
        <section id="prompt-queue" aria-label="Queued messages" hidden></section>

      </div>
      <div class="composer-shell">
        <div class="add-menu" id="add-menu" role="group" aria-label="Add to chat" hidden>
          <span class="add-menu-title">Add</span>
          <button type="button" data-action="upload-file" id="upload-file-button"></button>
          <button type="button" data-action="upload-folder" id="upload-folder-button"></button>
          <button type="button" data-action="schedule-message" id="schedule-message-button"></button>
          <button type="button" data-action="add-plugins" id="add-plugins-button"></button>
        </div>
        <div class="attachment-toolbar">
          <div class="attachment-actions">
            <button class="icon-button" type="button" data-action="toggle-add-menu" title="Add to chat" aria-label="Add to chat" aria-controls="add-menu" aria-expanded="false" id="add-menu-button"></button>
            <span class="label-text" id="attachment-meta"></span>
          </div>
          <div class="attachment-chips" id="attachment-chip-list"></div>
        </div>
        <details id="chat-context" hidden></details>
        <div class="composer">
          <textarea id="prompt-input" placeholder="Message Codex through Home Assistant" aria-label="Message Codex" aria-describedby="composer-shortcut-hint composer-status"></textarea>
          <div class="composer-actions">
            <button class="icon-button context-usage-button" type="button" data-action="open-usage" id="context-usage-button" aria-label="Context usage not reported yet" hidden>
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle class="context-track" cx="12" cy="12" r="8"/><circle class="context-fill" cx="12" cy="12" r="8" pathLength="100" transform="rotate(-90 12 12)"/></svg>
            </button>
            <button class="icon-button dictation-button" type="button" data-action="toggle-dictation" id="dictation-button" aria-label="Dictate message" aria-pressed="false" hidden></button>
            <button class="icon-button stop-button hidden" type="button" data-action="stop-run" title="Stop run" aria-label="Stop run" id="stop-run-button"></button>
            <button class="send-button" type="button" data-action="send-prompt" id="send-button" title="Send" aria-label="Send" aria-describedby="composer-status"></button>
          </div>
        </div>
        <details class="composer-diagnostics" id="composer-diagnostics" open>
          <summary>Chat settings and limits</summary>
        <div class="row-actions" id="collaboration-controls">
          <label class="composer-utility" id="follow-up-control" hidden><span class="composer-utility-label">Follow-up</span><span class="composer-select"><select class="compact-select" id="follow-up-mode"><option value="queue">Queue after response</option><option value="steer">Steer active response</option></select></span></label>
          <label class="composer-utility" id="collaboration-control"><span class="composer-utility-label">Collaboration</span><span class="composer-select"><select class="compact-select" id="collaboration-mode"><option value="default">Implement</option><option value="plan" disabled>Plan — unavailable</option></select></span></label>
          <label class="composer-utility" id="elapsed-limit-control" hidden><span class="composer-utility-label">Elapsed-time limit</span><span class="composer-select"><select class="compact-select" id="elapsed-time-limit" aria-describedby="elapsed-limit-note"><option value="">No extra limit</option><option value="60">1 minute</option><option value="300">5 minutes</option><option value="900">15 minutes</option><option value="3600">1 hour</option></select></span></label>
          <label class="composer-utility" id="web-search-control"><span class="composer-utility-label">Web search</span><span class="composer-select"><select class="compact-select" id="web-search-mode" aria-describedby="web-search-availability"><option value="configured">Use configured setting</option><option value="live">Live</option><option value="disabled">Off</option></select></span></label>
          <span class="row-meta" id="web-search-availability"></span>
          <button class="composer-limits-button" type="button" id="implement-plan-button" data-action="implement-reviewed-plan" hidden>Implement reviewed plan</button>
          <button class="composer-limits-button" type="button" id="git-composer-review" data-action="open-git-review" hidden>Review changes</button>
          <details class="row-meta" id="plan-availability"><summary>Plan unavailable</summary><p>This runtime does not support selecting native Plan mode. Update the paired App and Integration to use it.</p></details>
        </div>

          <p id="elapsed-limit-note" class="row-meta" hidden>Requests a stop for the next turn at the elapsed-time limit. In-flight work may overshoot; partial results are retained. A limit cannot be added while steering an active turn.</p>
          <div class="row-actions" id="git-context" hidden><span class="row-meta" id="git-context-status" role="status"></span><button class="composer-limits-button" type="button" data-action="refresh-git-context">Refresh repository</button><details class="row-meta" id="git-context-files" hidden><summary>Changed files</summary><ul></ul></details></div>
          <div class="row-actions" id="draft-recovery-controls" hidden><span class="row-meta" id="draft-recovery-status" role="status"></span><button class="composer-limits-button" type="button" data-action="discard-draft" id="discard-draft-button">Discard draft</button></div>
          <details class="composer-diagnostics" id="workspace-context" hidden></details>
          <div class="compact-toolbar" id="compact-toolbar"></div>
        </details>
        <p class="composer-status" id="composer-status" role="status" aria-live="polite"></p>
        <span class="sr-only" id="composer-shortcut-hint">Enter sends; Shift+Enter adds a new line.</span>
        <input id="file-input" type="file" multiple class="hidden" />
        <input id="folder-input" type="file" webkitdirectory directory multiple class="hidden" />
      </div>
      <section class="bottom-panel" id="bottom-panel" aria-label="Workspace panel" hidden>
        <div class="bottom-panel-header"><div class="row-actions"><button type="button" data-action="bottom-preview" aria-pressed="true" id="bottom-preview-button">File preview</button><button type="button" data-action="bottom-terminal" aria-pressed="false" id="bottom-terminal-button">Terminal</button></div><button class="icon-button small" type="button" data-action="toggle-bottom-panel" aria-label="Hide bottom panel">×</button></div>
        <div class="row-actions"><button class="composer-limits-button" type="button" data-action="open-git-review" id="git-review-button" hidden>Review Git changes</button><button class="composer-limits-button" type="button" data-action="open-task-usage" id="task-usage-button" hidden>Usage history</button></div>
        <section id="task-usage" aria-label="Task usage history" hidden><div class="row-actions"><label class="composer-utility"><span class="composer-utility-label">History scope</span><span class="composer-select"><select class="compact-select" id="task-usage-scope"><option value="chat">This chat</option><option value="project">This project</option></select></span></label><button class="composer-limits-button" type="button" data-action="refresh-task-usage">Refresh history</button><button class="composer-limits-button" type="button" data-action="close-task-usage">Close history</button></div><p id="task-usage-status" class="row-meta" role="status"></p><div id="task-usage-results"></div></section>
        <section id="git-review" aria-label="Git review" hidden>
          <div class="row-actions"><label class="composer-utility"><span class="composer-utility-label">Scope</span><span class="composer-select"><select class="compact-select" id="git-review-scope"><option value="unstaged">Unstaged</option><option value="staged">Staged</option><option value="commit">Commit</option><option value="branch">Branch</option><option disabled>Last turn — unavailable</option></select></span></label><label class="composer-utility"><span class="composer-utility-label">Reference</span><input id="git-review-ref" placeholder="HEAD (commit) or branch base" /></label><button class="composer-limits-button" type="button" data-action="refresh-git-review">Refresh diff</button></div>
          <p class="row-meta">Git repository state at refresh. Last-turn review is unavailable because a trusted baseline is not recorded.</p>
          <div id="git-review-results" role="status" aria-live="polite"></div>
        </section>
        <div id="bottom-preview"></div>
        <div id="bottom-terminal" hidden>
          <p class="terminal-note">Commands run immediately in this chat's workspace. Network access and private Home Assistant files stay blocked, including in host-access chats. Close the terminal before running Codex or changing workspace files elsewhere.</p>
          <div class="terminal-tools"><button type="button" data-action="open-terminal" id="open-terminal-button">Open terminal</button><button type="button" data-action="close-terminal" id="close-terminal-button" disabled>Close terminal</button><span class="label-text" id="terminal-status" role="status">Terminal closed</span></div>
          <p class="terminal-note" id="terminal-availability" role="status" hidden></p>
          <div id="terminal-host"></div>
          <p class="terminal-note">Ctrl+C interrupts. Ctrl+Shift+M returns focus to Close terminal. Closing this page or changing chats ends the session; hiding the panel keeps it running. Sessions end after 30 minutes.</p>
        </div>
      </section>
    </main>

    <button class="mobile-drawer-scrim" type="button" data-action="close-mobile-drawer" id="mobile-drawer-scrim" aria-label="Close panel drawer" hidden></button>

    <aside class="pane side-pane" id="context-drawer" aria-label="Codex information">
      <div class="side-header">
        <div class="title-block">
          <span class="eyeline">Context</span>
          <span class="title" id="side-panel-title">Activity</span>
        </div>
      </div>
      <div class="side-tab-list" role="tablist" aria-label="Codex information">
        <button class="side-tab" type="button" role="tab" id="side-tab-activity" data-action="select-side-tab" data-side-tab="activity" aria-controls="side-panel-activity" aria-selected="true">Activity</button>
        <button class="side-tab" type="button" role="tab" id="side-tab-files" data-action="select-side-tab" data-side-tab="files" aria-controls="side-panel-files" aria-selected="false">Files</button>
        <button class="side-tab" type="button" role="tab" id="side-tab-usage" data-action="select-side-tab" data-side-tab="usage" aria-controls="side-panel-usage" aria-selected="false">Usage</button>
        <button class="side-tab" type="button" role="tab" id="side-tab-system" data-action="select-side-tab" data-side-tab="system" aria-controls="side-panel-system" aria-selected="false">System</button>
      </div>
      <div class="side-scroll">
        <section class="side-panel" id="side-panel-activity" role="tabpanel" aria-labelledby="side-tab-activity" data-side-tab-panel="activity">
          <div class="activity-center" id="activity-center"></div>
        </section>
        <section class="side-panel" id="side-panel-files" role="tabpanel" aria-labelledby="side-tab-files" data-side-tab-panel="files" hidden>
          <div class="side-section">
            <div class="section-head-row">
              <span class="section-label">Artifacts</span>
              <button class="icon-button small" type="button" data-action="create-workspace-archive" title="Zip this chat workspace" aria-label="Zip this chat workspace" id="workspace-archive-button"></button>
            </div>
            <div class="artifact-list" id="artifact-list"></div>
          </div>
          <div id="preview-home"><div class="side-section" id="artifact-preview-section">
            <span class="section-label">Preview</span>
            <div class="artifact-preview" id="artifact-preview"></div>
          </div></div>
        </section>
        <section class="side-panel" id="side-panel-usage" role="tabpanel" aria-labelledby="side-tab-usage" data-side-tab-panel="usage" hidden>
          <div class="side-section">
            <span class="section-label">Codex usage</span>
            <div class="usage-panel" id="usage-panel"></div>
          </div>
        </section>
        <section class="side-panel" id="side-panel-system" role="tabpanel" aria-labelledby="side-tab-system" data-side-tab-panel="system" hidden>
          <div class="side-section">
            <span class="section-label">ChatGPT account</span>
            <div id="auth-panel"></div>
          </div>
          <div class="side-section">
            <span class="section-label">Progress</span>
            <div class="progress-list" id="progress-list" role="list" aria-label="Chat progress" aria-live="polite"></div>
          </div>
          <div class="side-section">
            <span class="section-label">Details</span>
            <div class="context-list" id="context-list"></div>
          </div>
          <div class="side-section">
            <span class="section-label">Versions</span>
            <div class="diagnostics-list" id="diagnostics-list"></div>
          </div>
        </section>
      </div>
    </aside>
  </div>
  <div class="tooltip-layer" id="tooltip-layer" role="tooltip" hidden></div>
  <div class="confirmation-layer" id="host-access-layer" hidden></div>
  <div class="confirmation-layer" id="confirmation-layer" hidden>
    <section class="confirmation-dialog" id="confirmation-dialog" role="dialog" aria-modal="true" aria-labelledby="confirmation-title" aria-describedby="confirmation-description" tabindex="-1">
      <span class="eyeline">Confirm deletion</span>
      <h2 id="confirmation-title">Delete item?</h2>
      <p id="confirmation-description">This deletes records only. Workspace files remain in place.</p>
      <div class="confirmation-actions">
        <button class="text-button" type="button" data-action="cancel-delete" id="cancel-delete-button">Cancel</button>
        <button class="confirmation-delete" type="button" data-action="confirm-delete" id="confirm-delete-button">Delete</button>
      </div>
    </section>
  </div>
`;

const iconSvg = (path) => `
  <svg viewBox="0 0 24 24" aria-hidden="true">
    ${path}
  </svg>
`;

const icons = {
  alert: iconSvg('<circle cx="12" cy="12" r="9"></circle><path d="M12 7v6"></path><circle cx="12" cy="17" r=".75" fill="currentColor" stroke="none"></circle>'),
  close: iconSvg('<path d="M6 6l12 12M18 6 6 18"></path>'),
  brand: iconSvg('<path d="m10 4-6 4v8l6 4v-3l-3-2V9l3-2Z"></path><path d="m14 4 6 4v8l-6 4v-3l3-2V9l-3-2Z"></path><path d="M10 12h4"></path><path d="M9 15h6"></path><path d="M8 18h8"></path>'),
  plus: iconSvg('<path d="M12 5v14"></path><path d="M5 12h14"></path>'),
  refresh: iconSvg('<path d="M20 12a8 8 0 1 1-2.34-5.66"></path><path d="M20 4v6h-6"></path>'),
  upload: iconSvg('<path d="M12 16V4"></path><path d="m7 9 5-5 5 5"></path><path d="M5 20h14"></path>'),
  folderUpload: iconSvg('<path d="M3 7h6l2 2h10v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"></path><path d="M12 17V9"></path><path d="m8.5 12.5 3.5-3.5 3.5 3.5"></path>'),
  send: iconSvg('<path d="M12 19V5"></path><path d="m6 11 6-6 6 6"></path>'),
  microphone: iconSvg('<rect x="9" y="2" width="6" height="12" rx="3"></rect><path d="M5 10a7 7 0 0 0 14 0M12 17v5m-4 0h8"></path>'),
  stop: iconSvg('<rect x="6" y="6" width="12" height="12" rx="2"></rect>'),
  download: iconSvg('<path d="M12 4v12"></path><path d="m7 11 5 5 5-5"></path><path d="M5 20h14"></path>'),
  folder: iconSvg('<path d="M3 7h6l2 2h10v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"></path><path d="M3 7V5a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2"></path>'),
  pin: iconSvg('<path d="m9 3 6 0-1 6 4 4v2H6v-2l4-4Z"></path><path d="M12 15v6"></path>'),
  eye: iconSvg('<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"></path><circle cx="12" cy="12" r="3"></circle>'),
  edit: iconSvg('<path d="M12 20h9"></path><path d="m16.5 3.5 4 4L8 20H4v-4Z"></path>'),
  chat: iconSvg('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z"></path>'),
  copy: iconSvg('<rect x="9" y="9" width="10" height="10" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>'),
  save: iconSvg('<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z"></path><path d="M17 21v-8H7v8"></path><path d="M7 3v5h8"></path>'),
  browse: iconSvg('<path d="M3 12h18"></path><path d="M12 3v18"></path>'),
  search: iconSvg('<circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.5-3.5"></path>'),
  chevronDown: iconSvg('<path d="m6 9 6 6 6-6"></path>'),
  chevronLeft: iconSvg('<path d="m15 18-6-6 6-6"></path>'),
  chevronRight: iconSvg('<path d="m9 6 6 6-6 6"></path>'),
  external: iconSvg('<path d="M14 3h7v7"></path><path d="M10 14 21 3"></path><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"></path>'),
  more: iconSvg('<circle cx="5" cy="12" r="1"></circle><circle cx="12" cy="12" r="1"></circle><circle cx="19" cy="12" r="1"></circle>'),
  archive: iconSvg('<path d="M3 7h18"></path><path d="M5 7v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7"></path><path d="M9 11h6"></path><path d="M4 4h16v3H4z"></path>'),
  restore: iconSvg('<path d="M3 7h18"></path><path d="M5 7v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7"></path><path d="m9 14 3-3 3 3"></path><path d="M12 11v7"></path><path d="M4 4h16v3H4z"></path>'),
  trash: iconSvg('<path d="M3 6h18"></path><path d="M8 6V4h8v2"></path><path d="M19 6l-1 14H6L5 6"></path>'),
  package: iconSvg('<path d="m3 8.5 9-4.5 9 4.5"></path><path d="M21 8.5v7L12 20l-9-4.5v-7"></path><path d="M12 4v16"></path>'),
  menu: iconSvg('<path d="M4 7h16"></path><path d="M4 12h16"></path><path d="M4 17h16"></path>'),
  panelRight: iconSvg('<rect x="3" y="4" width="18" height="16" rx="2"></rect><path d="M15 4v16"></path>'),
  panelBottom: iconSvg('<rect x="3" y="4" width="18" height="16" rx="2"></rect><path d="M3 15h18"></path>'),
  activity: iconSvg('<circle cx="5" cy="6" r="2"></circle><circle cx="5" cy="18" r="2"></circle><path d="M11 6h9M11 12h9M11 18h9M3 12h4"></path>'),
  pullRequest: iconSvg('<circle cx="6" cy="5" r="2"></circle><circle cx="6" cy="19" r="2"></circle><circle cx="18" cy="19" r="2"></circle><path d="M6 7v10M18 17v-7a5 5 0 0 0-5-5h-2m3-3-3 3 3 3"></path>'),
  file: iconSvg('<path d="M14 3H5v18h14V8Z"></path><path d="M14 3v5h5M8 13h8M8 17h5"></path>'),
  calendar: iconSvg('<rect x="4" y="5" width="16" height="16" rx="3"></rect><path d="M8 3v4m8-4v4M4 11h16"></path>'),
  spark: iconSvg('<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z"></path>'),
  puzzle: iconSvg('<path d="M9 3H4v6a3 3 0 1 1 0 6v5h5a3 3 0 1 1 6 0h5v-5a3 3 0 1 0 0-6V4h-5a3 3 0 1 0-6 0"></path>'),
  settings: iconSvg('<path d="m9 3-.5 3-2 1L4 6l-2 4 2.5 2v2L2 16l2 4 2.5-1 2 1 .5 3h6l.5-3 2-1 2.5 1 2-4-2.5-2v-2L22 10l-2-4-2.5 1-2-1L15 3Z" transform="translate(1 0) scale(.9)"></path><circle cx="12" cy="12" r="3"></circle>'),
};

class CodexBridgePanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot.appendChild(template.content.cloneNode(true));
    const terminalStyle = document.createElement("style");
    terminalStyle.textContent = terminalCss;
    this.shadowRoot.append(terminalStyle);
    const chatMenuStyle = document.createElement("style");
    chatMenuStyle.textContent = chatMenuCss + childAgentsCss;
    this.shadowRoot.append(chatMenuStyle);
    const imageStyle = document.createElement("style");
    imageStyle.textContent = inlineImageCss;
    this.shadowRoot.append(imageStyle);
    this._chatContextMenu = new ChatContextMenu(this, icons);
    this._childAgentsView = new ChildAgentsView(this);
    this._terminal = new WorkspaceTerminalView(
      this.shadowRoot.getElementById("terminal-host"),
      (operation, payload) => this._callWS("terminal", { operation, ...payload }),
      (message, active) => {
        this._terminalActive = active;
        this.shadowRoot.getElementById("terminal-status").textContent = message;
        this.shadowRoot.getElementById("close-terminal-button").disabled = !active;
        this._renderTerminalAvailability();
      },
    );
    this._hass = null;
    this._preferences = { ...DEFAULT_PREFERENCES };
    this._draftRecoveryStore = null;
    this._draftEditRevisions = new Map();
    this._chatContext = new ChatContextController(this);
    this._draftRecoveryChecked = new Set();
    this._draftRecoveryStatus = "";
    this._preferenceKey = null;
    this._panel = null;
    this._staticUiInstalled = false;
    this._config = null;
    this._status = null;
    this._projects = [];
    this._threads = [];
    this._selectedProjectId = null;
    this._selectedThreadId = null;
    this._threadSelectionDeliberate = false;
    this._sharedThreadChecked = false;
    this._questionDeepLink = null;
    this._contextVisible = true;
    this._bottomPanelOpen = false;
    this._activityView = false;
    this._threadSelectionEpoch = 0;
    this._threadSnapshotEpoch = 0;
    this._threadRefreshGraceUntil = 0;
    this._activeThread = null;
    this._speechRecognition = null;
    this._speechThreadId = null;
    this._speechStatus = "";
    this._speechLastFinalResult = -1;
    this._speechAvailable = true;
    this._events = [];
    this._conversationTurns = [];
    this._timelineSelectedSequence = null;
    this._timelineTabStopSequence = null;
    this._timelinePreviewSequence = null;
    this._artifacts = [];
    this._artifactRefreshState = { status: "idle", message: "" };
    this._artifactRefreshRetryTimer = null;
    this._artifactRefreshRetryGeneration = 0;
    this._artifactRefreshRetryAttempts = 0;
    this._workspaceArchivePending = false;
    this._artifactPreview = null;
    this._artifactPreviewLoad = null;
    this._preparedArtifactDownload = null;
    this._preparedArtifactDownloadTimer = null;
    this._artifactDownloadPendingId = null;
    this._artifactDownloadGeneration = 0;
    this._selectedArtifactId = null;
    this._previewToken = 0;
    this._pdfPreviewDocument = null;
    this._pdfPreviewLoadingTask = null;
    this._pdfPreviewLoadPromise = null;
    this._pdfPreviewArtifactId = null;
    this._pdfPreviewPage = 1;
    this._pdfPreviewZoom = 1;
    this._pdfPreviewGeneration = 0;
    this._pdfPreviewRenderGeneration = 0;
    this._pdfPreviewRenderPromise = null;
    this._pdfPreviewRenderController = null;
    this._pdfPreviewRenderTask = null;
    this._pdfPreviewRenderQueued = false;
    this._pdfPreviewError = "";
    this._sequence = 0;
    this._draft = "";
    this._drafts = new Map();
    this._searchQuery = "";
    this._transcriptSearchGeneration = 0;
    this._transcriptSearchResults = [];
    this._transcriptSearchError = "";
    this._transcriptSearchCursor = null;
    this._transcriptSearchHasMore = false;
    this._transcriptSearchComplete = true;
    this._searchArchived = false;
    this._followUpMode = "queue";
    this._collaborationMode = "default";
    this._collaborationChoices = new Map();
    this._webSearchChoices = new Map();
    this._webSearchChoiceRevisions = new Map();
    this._workspaceContext = new WorkspaceContextController(this);
    this._durationChoices = new Map();
    this._durationChoiceRevisions = new Map();
    this._durationChoiceOwnerEpoch = 0;
    this._taskUsageRequest = 0;
    this._taskUsageThreadId = null;
    this._promptQueues = new Map();
    this._promptQueueGenerations = new Map();
    this._gitReviewGeneration = 0;
    this._gitReviewThreadId = null;
    this._gitContext = null;
    this._gitContextThreadId = null;
    this._gitContextCheckedAt = 0;
    this._gitContextGeneration = 0;
    this._gitContextLoading = null;
    this._attentionData = null;
    this._attentionLoading = false;
    this._attentionCheckedAt = 0;
    this._attentionGeneration = 0;
    this._attentionError = false;
    this._attentionKind = "all";
    this._attentionProject = "";
    this._attentionOwner = null;
    this._attentionConnection = null;
    this._conversationSearchState = null;
    this._conversationSearchTimer = null;
    this._showProjectForm = false;
    this._showThreadForm = false;
    this._projectFormMode = "create";
    this._editingProjectId = null;
    this._projectForm = {
      name: "",
      rootPath: "",
      defaultModel: "",
      defaultThinkingLevel: "medium",
    };
    this._threadForm = {
      title: "",
      mode: "full-auto",
      projectId: null,
    };
    this._hostAccessDialog = null;
    this._folderDraft = "";
    this._browseState = null;
    this._pollTimer = null;
    this._activityClockTimer = null;
    this._pollTick = 0;
    this._pollActive = false;
    this._pollGeneration = 0;
    this._pollInFlight = false;
    this._lastStatusRefreshAt = 0;
    this._eventUnsubscribe = null;
    this._eventSubscriptionPending = null;
    this._eventSubscriptionActive = false;
    this._eventSubscriptionGeneration = 0;
    this._eventRefreshTimer = null;
    this._streamingRenderTimer = null;
    this._eventReconnectTimer = null;
    this._eventReconnectAttempt = 0;
    this._eventStream = createEventStreamState();
    this._systemEventUnsubscribe = null;
    this._systemEventSubscriptionPending = null;
    this._systemEventSubscriptionActive = false;
    this._systemEventGeneration = 0;
    this._systemEventCursor = 0;
    this._systemRefreshTimer = null;
    this._systemReconnectTimer = null;
    this._systemReconnectAttempt = 0;
    this._confirmSignOut = false;
    this._pendingResetCredit = null;
    this._resetCreditBusy = false;
    this._resetCreditNotice = "";
    this._authActionPending = false;
    this._authPollTimer = null;
    this._authPollInFlight = false;
    this._authPollGeneration = 0;
    this._uploadProgress = null;
    this._uploadAbortController = null;
    this._isLoading = false;
    this._error = "";
    this._errorRetryable = false;
    this._errorSource = "";
    this._errorRevision = 0;
    this._renderedErrorRevision = -1;
    this._dismissedBannerKey = "";
    this._renderedStatusBannerKey = "";
    this._renderedThreadId = null;
    this._renderedSequence = 0;
    this._renderedToolbarKey = "";
    this._renderedRunActivityKey = "";
    this._renderedRunActivityThreadId = null;
    this._renderedNavigationKey = "";
    this._renderedUsageKey = "";
    this._renderedProjectFormKey = "";
    this._renderedThreadFormKey = "";
    this._forceMessageRebuild = true;
    this._pendingUploads = 0;
    this._pendingInteractions = [];
    this._interactionMutations = new Map();
    this._interactionAnswers = new Map();
    this._announcedInteractionIds = new Set();
    this._interactionExpiryTimer = null;
    this._suppressInteractionFocusScroll = false;
    this._promptMutations = new Map();
    this._cancellingThreads = new Set();
    this._promptMutation = null;
    this._suspendUiRefresh = false;
    this._queuedRender = false;
    this._collapsedProjects = {};
    this._expandedProjectActions = {};
    this._collapsedSections = {
      direct: false,
      assistant: true,
      assistantArchived: true,
      archived: true,
    };
    this._mobileDrawer = null;
    this._mobileDrawerReturnFocus = null;
    this._mobileDrawerMedia = null;
    this._mobileDrawerMediaListener = null;
    this._mobileDrawerMediaListening = false;
    this._contextDrawerMedia = null;
    this._contextDrawerMediaListener = null;
    this._contextDrawerMediaListening = false;
    this._timelineCompactMedia = null;
    this._timelineCompactMediaListener = null;
    this._timelineCompactMediaListening = false;
    this._sideTab = "activity";
    this._pendingDeletion = null;
    this._deletionReturnFocus = null;
    this._tooltipTarget = null;
    this._runActivityDetailsOpen = false;
    this._activeDestination = "chats";
    this._appMenuOpen = false;
    this._accountProfiles = [];
    this._accountProfileDetails = new Map();
    this._accountProfileDetailsGeneration = 0;
    this._accountProfilesLoaded = false;
    this._accountProfilePending = false;
    this._accountProfileFeedback = "";
    this._accountMenuRenderKey = "";
    this._pendingAccountRemovalId = null;
    this._addMenuOpen = false;
    this._focusMode = false;
    this._focusInvoker = null;
    this._focusFeedback = "";
    this._fullscreenChangeListener = () => {
      this._syncFocusMode();
      this._syncViewportHeight();
    };
    this._viewportResizeListener = () => this._syncViewportHeight();
    this._desktopFeatures = Object.fromEntries(DESTINATIONS.filter(({ id }) => id !== "chats").map(({ id }) => [id, createDesktopFeatureState()]));
  }

  connectedCallback() {
    this._installStaticUi();
    this._compactComposer.connect();
    this._bottomPaneResize.connect();
    this._chatContextMenu.connect();
    if (typeof ResizeObserver === "function") {
      this._timelineResizeObserver ||= new ResizeObserver(() => this._scheduleTimelineScrollSync(true));
      this._timelineResizeObserver.observe(this.shadowRoot.getElementById("message-list"));
      this._timelineResizeObserver.observe(this.shadowRoot.getElementById("conversation-scroll"));
    }
    this._applyPreferences();
    document.addEventListener("fullscreenchange", this._fullscreenChangeListener);
    window.addEventListener("resize", this._viewportResizeListener);
    window.visualViewport?.addEventListener("resize", this._viewportResizeListener);
    this._syncViewportHeight();
    if (this._mobileDrawerMedia && this._mobileDrawerMediaListener && !this._mobileDrawerMediaListening) {
      this._mobileDrawerMedia.addEventListener("change", this._mobileDrawerMediaListener);
      this._mobileDrawerMediaListening = true;
    }
    if (this._contextDrawerMedia && this._contextDrawerMediaListener && !this._contextDrawerMediaListening) {
      this._contextDrawerMedia.addEventListener("change", this._contextDrawerMediaListener);
      this._contextDrawerMediaListening = true;
    }
    if (this._timelineCompactMedia && this._timelineCompactMediaListener && !this._timelineCompactMediaListening) {
      this._timelineCompactMedia.addEventListener("change", this._timelineCompactMediaListener);
      this._timelineCompactMediaListening = true;
    }
    if (this._config && this._hass) {
      this._startSystemEventSubscription();
    }
    if (this._selectedThreadId && this._hass) {
      this._startEventSubscription();
    }
    this._syncAuthPolling();
    this._render();
  }

  disconnectedCallback() {
    this._clearConversationSearch();
    this._goalControls?.invalidate();
    this._childAgentsView.clear();
    this._inlineImageController?.dispose();
    this._inlineImageController = null;
    this._chatContextMenu.disconnect();
    this._compactComposer?.disconnect();
    this._bottomPaneResize?.disconnect();
    window.cancelAnimationFrame(this._timelineScrollFrame);
    this._timelineScrollFrame = null;
    this._closeTimelinePreview();
    this._timelineResizeObserver?.disconnect();
    this._stopDictation({ abort: true });
    void this._terminal.close();
    document.removeEventListener("fullscreenchange", this._fullscreenChangeListener);
    window.removeEventListener("resize", this._viewportResizeListener);
    window.visualViewport?.removeEventListener("resize", this._viewportResizeListener);
    this._stopPolling();
    window.clearTimeout(this._activityClockTimer);
    this._activityClockTimer = null;
    this._stopEventSubscription();
    this._stopSystemEventSubscription();
    this._clearArtifactRefreshRetry();
    this._stopAuthPolling();
    this._clearInteractionExpiryTimer();
    this._uploadAbortController?.abort();
    this._uploadAbortController = null;
    this._hideTooltip();
    this._invalidateArtifactDownloads();
    this._clearArtifactPreview();
    this._mobileDrawerMedia?.removeEventListener("change", this._mobileDrawerMediaListener);
    this._mobileDrawerMediaListening = false;
    this._contextDrawerMedia?.removeEventListener("change", this._contextDrawerMediaListener);
    this._contextDrawerMediaListening = false;
    this._timelineCompactMedia?.removeEventListener("change", this._timelineCompactMediaListener);
    this._timelineCompactMediaListening = false;
  }

  _syncViewportHeight() {
    const top = Math.max(0, Math.round(this.getBoundingClientRect().top));
    this.style.setProperty("--panel-viewport-top", `${top}px`);
    const viewportBottom = window.visualViewport
      ? window.visualViewport.offsetTop + window.visualViewport.height
      : window.innerHeight;
    this.style.height = `${Math.max(0, Math.round(viewportBottom - top))}px`;
    if (this._addMenuOpen) this._syncAddMenuHeight();
    this._scheduleTimelineScrollSync(true);
  }

  _syncAddMenuHeight() {
    const menu = this.shadowRoot.getElementById("add-menu");
    const composer = this.shadowRoot.querySelector(".composer-shell");
    if (!menu || !composer) return;
    const viewport = window.visualViewport;
    const spaceAbove = composer.getBoundingClientRect().top - (viewport?.offsetTop ?? 0) - 12;
    menu.style.maxHeight = `${Math.max(44, Math.min(420, Math.floor((viewport?.height ?? window.innerHeight) * 0.6), Math.floor(spaceAbove)))}px`;
  }

  _setAddMenuOpen(open, { restoreFocus = false } = {}) {
    if (open && this._compactComposer) {
      this._compactComposer.open("add", this.shadowRoot.getElementById("add-menu-button"));
      return;
    }
    if (open) this._hideTooltip();
    this._addMenuOpen = open;
    const menu = this.shadowRoot.getElementById("add-menu");
    const toggle = this.shadowRoot.getElementById("add-menu-button");
    menu.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (open) {
      this._syncAddMenuHeight();
      menu.querySelector("button:not(.hidden):not(:disabled)")?.focus();
    } else menu.style.removeProperty("max-height");
    if (!open && restoreFocus) toggle.focus();
  }

  set hass(value) {
    const previous = this._hass;
    this._hass = value;
    this._syncAttentionOwner();
    this._childAgentsView.sync();
    this._loadPreferences();
    if (!this._config) {
      this._bootstrap();
      return;
    }
    // HA publishes a new hass object for ordinary entity changes. This panel
    // does not render those entities, so rebuilding its controls loses hover,
    // focus and open popovers without changing anything visible.
    if (previous && value
      && previous.user?.id === value?.user?.id
      && previous.config?.time_zone === value?.config?.time_zone) return;
    this._render();
  }

  get hass() {
    return this._hass;
  }

  _loadPreferences() {
    const key = `codex-bridge:preferences:${this._hass?.user?.id || "local"}`;
    if (this._preferenceKey === key) return;
    this._clearConversationSearch();
    this._goalControls?.invalidate();
    this._preferenceKey = key;
    this._workspaceContext?.reset();
    this._chatContext?.reset();
    // Keep owner changes distinct even if an old request survives A -> B -> A.
    this._durationChoiceOwnerEpoch += 1;
    this._durationChoices.clear();
    this._durationChoiceRevisions.clear();
    if (this._draftRecoveryStore) {
      this._drafts.clear();
      this._draft = "";
      this._draftEditRevisions.clear();
      this._webSearchChoices.clear();
      this._webSearchChoiceRevisions.clear();
      this._taskUsageThreadId = null;
      this._taskUsageRequest += 1;
      this._promptMutations.clear();
      this._promptMutation = null;
    }
    try { this._preferences = readPreferences(window.localStorage, key); }
    catch { this._preferences = { ...DEFAULT_PREFERENCES }; }
    this._applyPreferences();
    this._configureDraftRecovery();
  }

  _applyPreferences() {
    this.dataset.panelTheme = this._preferences.theme;
    this.dataset.textSize = this._preferences.textSize;
    this.dataset.motion = this._preferences.motion;
  }

  _savePreferences(value) {
    const wasEnabled = this._preferences.draftRecovery === "on";
    this._preferences = normalisePreferences(value);
    this._applyPreferences();
    if (wasEnabled && this._preferences.draftRecovery !== "on") {
      const oldStore = this._draftRecoveryStore;
      if (oldStore) {
        const clearing = oldStore.clearAll();
        oldStore.enabled = false;
        void clearing.then((result) => { if (!result.ok) this._setError("Saved drafts could not be cleared. Browser storage is unavailable."); });
      }
    }
    this._configureDraftRecovery();
    savePreferences(window.localStorage, this._preferenceKey || "codex-bridge:preferences:local", this._preferences);
  }

  _configureDraftRecovery() {
    const ownerKey = this._hass?.user?.id ? this._preferenceKey : null;
    const enabled = this._preferences.draftRecovery === "on";
    if (this._draftRecoveryStore?.ownerKey === ownerKey && this._draftRecoveryStore?.enabled === enabled) return;
    this._draftRecoveryStore = new DraftRecoveryStore({
      ownerKey, enabled,
    });
    this._draftRecoveryChecked.clear();
    this._draftRecoveryStatus = "";
    if (this._selectedThreadId) {
      const draft = this._draftForThread(this._selectedThreadId);
      if (draft) this._persistDraft(this._selectedThreadId, draft);
      else void this._restoreRecoveredDraft(this._selectedThreadId);
    }
    this._renderDraftRecovery();
  }

  _renderDraftRecovery() {
    const controls = this.shadowRoot.getElementById("draft-recovery-controls");
    controls.hidden = !this._selectedThreadId || this._preferences.draftRecovery !== "on";
    this.shadowRoot.getElementById("draft-recovery-status").textContent = this._draftRecoveryStatus || "Unsent draft recovery is on for this user in this browser.";
    this.shadowRoot.getElementById("discard-draft-button").disabled = !this._draftForThread(this._selectedThreadId) || Boolean(this._promptMutationForThread(this._selectedThreadId));
  }

  async _restoreRecoveredDraft(threadId) {
    const store = this._draftRecoveryStore;
    if (!store?.enabled || this._draftRecoveryChecked.has(threadId) || this._draftForThread(threadId) || this._promptMutationForThread(threadId)) return;
    this._draftRecoveryChecked.add(threadId);
    const revision = this._draftEditRevisions.get(threadId) || 0;
    const selectionEpoch = this._threadSelectionEpoch;
    const result = await store.restoreDraft(threadId);
    if (store !== this._draftRecoveryStore || !this._threadSelectionIsCurrent(threadId, selectionEpoch)
      || revision !== (this._draftEditRevisions.get(threadId) || 0) || this._draftForThread(threadId) || this._promptMutationForThread(threadId)) return;
    if (result.ok && result.draft) {
      this._drafts.set(threadId, result.draft);
      this._draft = result.draft;
      this._draftRecoveryStatus = "Unsent draft restored. Review and edit it before sending.";
      this._renderComposerState(this._activeThread);
    } else if (!result.ok) {
      this._draftRecoveryStatus = "Draft recovery is unavailable in this browser. Your current text is kept for this visit.";
    }
    this._renderDraftRecovery();
  }

  _persistDraft(threadId, draft) {
    const store = this._draftRecoveryStore;
    if (!store?.enabled) return;
    const revision = this._draftEditRevisions.get(threadId) || 0;
    const oversized = draft.length > store.maxDraftChars;
    const writing = oversized ? store.removeDraft(threadId) : store.saveDraft(threadId, draft);
    return writing.then((result) => {
      if (store !== this._draftRecoveryStore || threadId !== this._selectedThreadId || revision !== (this._draftEditRevisions.get(threadId) || 0)) return result;
      this._draftRecoveryStatus = result.ok ? oversized ? "This draft exceeds 8,192 characters and is kept only for this visit." : draft ? "Draft saved in this browser." : "Saved draft text removed."
        : result.reason === "too_large" ? "This draft exceeds 8,192 characters and is kept only for this visit."
          : "Draft recovery is unavailable in this browser. Your current text is kept for this visit.";
      this._renderDraftRecovery();
      return result;
    });
  }

  set panel(value) {
    this._panel = value;
    this._render();
  }

  get panel() {
    return this._panel;
  }

  async _bootstrap() {
    if (!this._hass || this._isLoading) {
      return;
    }
    this._isLoading = true;
    try {
      this._config = await this._callWS("get_config");
      await this._startSystemEventSubscription();
      await Promise.all([this._loadStatus(), this._loadProjects()]);
      await this._loadThreads();
      this._clearError();
    } catch (error) {
      this._setError(error);
    } finally {
      this._isLoading = false;
      this._render();
    }
  }

  async _callWS(action, payload = {}) {
    return this._hass.connection.sendMessagePromise({
      type: `codex_bridge/${action}`,
      ...payload,
    });
  }

  _accessToken() {
    return (
      this._hass?.auth?.data?.access_token ||
      this._hass?.auth?.data?.accessToken ||
      this._hass?.auth?.accessToken ||
      this._hass?.connection?.options?.auth?.accessToken ||
      ""
    );
  }

  _fetchHaApi(path, init = {}) {
    return fetchHomeAssistantApi(this._hass, path, init, { accessToken: () => this._accessToken() });
  }

  _installStaticUi() {
    if (this._staticUiInstalled) {
      return;
    }
    this._staticUiInstalled = true;
    this._setTrustedButtonContent(this.shadowRoot.getElementById("rail-brand-icon"), icons.brand);
    this._setTrustedButtonContent(this.shadowRoot.getElementById("app-menu-toggle"), icons.more);
    this._setTrustedButtonContent(this.shadowRoot.getElementById("new-direct-chat-button"), icons.plus, "New chat");
    this._setTrustedButtonContent(this.shadowRoot.getElementById("search-icon"), icons.search);
    this._setTrustedButtonContent(this.shadowRoot.getElementById("assist-conversation-icon"), icons.alert);
    this._setTrustedButtonContent(this.shadowRoot.getElementById("chat-menu-button"), icons.more);
    this._setTrustedButtonContent(this.shadowRoot.getElementById("share-chat-button"), icons.upload, "Share");
    this._setTrustedButtonContent(this.shadowRoot.getElementById("toggle-activity-button"), icons.activity);
    this._setTrustedButtonContent(this.shadowRoot.getElementById("toggle-bottom-button"), icons.panelBottom);
    this._setTrustedButtonContent(this.shadowRoot.getElementById("toggle-context-button"), icons.panelRight);
    this._setTrustedButtonContent(this.shadowRoot.getElementById("stop-run-button"), icons.stop);
    this._setTrustedButtonContent(this.shadowRoot.getElementById("add-menu-button"), icons.plus);
    this._setTrustedButtonContent(this.shadowRoot.getElementById("schedule-message-button"), icons.calendar, "Schedule this message");
    this._setTrustedButtonContent(this.shadowRoot.getElementById("upload-file-button"), icons.file, "Upload files");
    this._setTrustedButtonContent(this.shadowRoot.getElementById("upload-folder-button"), icons.folder, "Upload folder");
    this._setTrustedButtonContent(this.shadowRoot.getElementById("add-plugins-button"), icons.puzzle, "Plugins");
    this._setTrustedButtonContent(this.shadowRoot.getElementById("workspace-archive-button"), icons.package);
    this._setTrustedButtonContent(this.shadowRoot.getElementById("send-button"), icons.send, "Send");
    this._setTrustedButtonContent(this.shadowRoot.getElementById("dictation-button"), icons.microphone);
    for (const id of ["follow-up-mode", "collaboration-mode", "web-search-mode", "git-review-scope", "elapsed-time-limit", "task-usage-scope"]) {
      this._appendTrustedIcon(this.shadowRoot.getElementById(id).parentElement, icons.chevronDown);
    }
    this._setTrustedButtonContent(this.shadowRoot.getElementById("mobile-nav-toggle"), icons.menu);
    this._setTrustedButtonContent(this.shadowRoot.getElementById("mobile-context-toggle"), icons.panelRight);
    for (const control of this.shadowRoot.querySelectorAll("button[aria-label], button[title]")) {
      this._setTooltipTarget(control, control.getAttribute("aria-label") || control.getAttribute("title") || "");
    }

    this._compactComposer = new CompactComposer(this, icons);
    this._bottomPaneResize = new BottomPaneResize(this);

    this.shadowRoot.addEventListener("contextmenu", (event) => {
      const row = event.target instanceof Element ? event.target.closest(".chat-row[data-chat-thread-id]") : null;
      if (!row) return;
      event.preventDefault();
      void this._chatContextMenu.show(row.dataset.chatThreadId, row.querySelector(".thread-actions-toggle"), event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : null);
    });
    this.shadowRoot.addEventListener("click", (event) => this._handleClick(event));
    this.shadowRoot.addEventListener("input", (event) => this._handleInput(event));
    this.shadowRoot.addEventListener("change", (event) => this._handleChange(event));
    this.shadowRoot.addEventListener("paste", (event) => this._handlePaste(event));
    this.shadowRoot.addEventListener("keydown", (event) => this._handleKeyDown(event));
    this.shadowRoot.addEventListener("focusin", (event) => this._handleFocusIn(event));
    this.shadowRoot.addEventListener("focusout", (event) => this._handleFocusOut(event));
    this.shadowRoot.addEventListener("mouseover", (event) => this._handleTooltipPointerOver(event));
    this.shadowRoot.addEventListener("mouseover", (event) => this._handleTimelinePointerOver(event));
    this.shadowRoot.addEventListener("mouseout", (event) => this._handleTooltipPointerOut(event));
    this.shadowRoot.addEventListener("mouseout", (event) => this._handleTimelinePointerOut(event));
    this.shadowRoot.addEventListener("pointerdown", (event) => {
      const button = event.target?.closest?.(".timeline-item");
      this._timelineTouchSequence = event.pointerType === "touch" && button ? Number(button.dataset.sequence) : null;
    });
    this.shadowRoot.getElementById("conversation-scroll").addEventListener("scroll", () => this._scheduleTimelineScrollSync(), { passive: true });
    this.shadowRoot.getElementById("conversation-timeline-track").addEventListener("scroll", () => {
      if (this._timelinePreviewSequence) this._renderTimelineDesktopPreview(this._timelinePreviewSequence);
    }, { passive: true });

    this._mobileDrawerMedia = typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 880px)")
      : {
        matches: false,
        addEventListener() {},
        removeEventListener() {},
      };
    this._mobileDrawerMediaListener = () => {
      this._syncMobileDrawer();
      this._syncComposerDiagnostics();
      queueMicrotask(() => this._scrollInteractionTargetIntoView(this.shadowRoot.activeElement));
    };
    this._mobileDrawerMedia.addEventListener("change", this._mobileDrawerMediaListener);
    this._mobileDrawerMediaListening = true;
    this._contextDrawerMedia = typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 880px), (min-width: 1121px) and (max-width: 1480px)")
      : {
        matches: false,
        addEventListener() {},
        removeEventListener() {},
      };
    this._contextDrawerMediaListener = () => this._syncMobileDrawer();
    this._contextDrawerMedia.addEventListener("change", this._contextDrawerMediaListener);
    this._contextDrawerMediaListening = true;
    this._timelineCompactMedia = typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 880px), (pointer: coarse)")
      : { matches: false, addEventListener() {}, removeEventListener() {} };
    this._timelineCompactMediaListener = () => {
      this._scheduleTimelineScrollSync(true);
    };
    this._timelineCompactMedia.addEventListener("change", this._timelineCompactMediaListener);
    this._timelineCompactMediaListening = true;
    this._syncMobileDrawer();
    this._syncComposerDiagnostics();

    this.shadowRoot.getElementById("file-input").addEventListener("change", (event) => {
      const files = Array.from(event.target.files || []);
      if (files.length) {
        this._uploadFiles(files, { useRelativePaths: false });
      }
      event.target.value = "";
    });

    this.shadowRoot.getElementById("folder-input").addEventListener("change", (event) => {
      const files = Array.from(event.target.files || []);
      if (files.length) {
        this._uploadFiles(files, { useRelativePaths: true });
      }
      event.target.value = "";
    });
  }

  _toggleMobileDrawer(drawer, trigger) {
    const enabled = drawer === "navigation"
      ? this._mobileDrawerMedia?.matches
      : this._contextDrawerMedia?.matches;
    if (!enabled) {
      return;
    }
    if (this._mobileDrawer === drawer) {
      this._closeMobileDrawer();
      return;
    }
    this._mobileDrawer = drawer;
    this._mobileDrawerReturnFocus = trigger instanceof HTMLElement ? trigger : null;
    this._syncMobileDrawer();
    const drawerElement = this.shadowRoot.getElementById(
      drawer === "navigation" ? "workspace-drawer" : "context-drawer"
    );
    const firstControl = drawer === "navigation"
      ? this.shadowRoot.getElementById("new-direct-chat-button")
      : drawerElement?.querySelector("button:not(:disabled), input:not(:disabled), select:not(:disabled)");
    firstControl?.focus();
    queueMicrotask(() => {
      firstControl?.focus();
    });
  }

  _closeMobileDrawer({ restoreFocus = true } = {}) {
    if (!this._mobileDrawer) {
      return;
    }
    const returnFocus = this._mobileDrawerReturnFocus;
    this._mobileDrawer = null;
    this._mobileDrawerReturnFocus = null;
    this._syncMobileDrawer();
    if (restoreFocus) {
      queueMicrotask(() => returnFocus?.focus());
    }
  }

  _syncMobileDrawer() {
    const navigation = this.shadowRoot.getElementById("workspace-drawer");
    const context = this.shadowRoot.getElementById("context-drawer");
    const main = this.shadowRoot.querySelector(".main-pane");
    const scrim = this.shadowRoot.getElementById("mobile-drawer-scrim");
    const navigationToggle = this.shadowRoot.getElementById("mobile-nav-toggle");
    const contextToggle = this.shadowRoot.getElementById("mobile-context-toggle");
    const mobileNavigation = Boolean(this._mobileDrawerMedia?.matches);
    const contextDrawer = Boolean(this._contextDrawerMedia?.matches);
    if (!mobileNavigation && !contextDrawer) {
      this._mobileDrawer = null;
      this._mobileDrawerReturnFocus = null;
      for (const drawer of [navigation, context]) {
        drawer?.classList.remove("drawer-open");
        drawer?.removeAttribute("aria-hidden");
        if (drawer) drawer.inert = false;
      }
      if (main) main.inert = false;
      scrim?.classList.remove("open");
      if (scrim) scrim.hidden = true;
      navigationToggle?.setAttribute("aria-expanded", "false");
      contextToggle?.setAttribute("aria-expanded", "false");
      return;
    }

    if (
      (this._mobileDrawer === "navigation" && !mobileNavigation)
      || (this._mobileDrawer === "context" && !contextDrawer)
    ) {
      this._mobileDrawer = null;
      this._mobileDrawerReturnFocus = null;
    }

    const navigationOpen = mobileNavigation && this._mobileDrawer === "navigation";
    const contextOpen = contextDrawer && this._mobileDrawer === "context";
    navigation?.classList.toggle("drawer-open", navigationOpen);
    context?.classList.toggle("drawer-open", contextOpen);
    if (navigation) {
      const navigationBlocked = (mobileNavigation && !navigationOpen) || contextOpen;
      navigation.inert = navigationBlocked;
      if (mobileNavigation || contextOpen) navigation.setAttribute("aria-hidden", String(navigationBlocked));
      else navigation.removeAttribute("aria-hidden");
    }
    if (context) {
      context.inert = contextDrawer && !contextOpen;
      if (contextDrawer) context.setAttribute("aria-hidden", String(!contextOpen));
      else context.removeAttribute("aria-hidden");
    }
    if (main) main.inert = Boolean(this._mobileDrawer);
    if (scrim) {
      scrim.hidden = !this._mobileDrawer;
      scrim.classList.toggle("open", Boolean(this._mobileDrawer));
    }
    navigationToggle?.setAttribute("aria-expanded", String(navigationOpen));
    contextToggle?.setAttribute("aria-expanded", String(contextOpen));
  }

  _syncComposerDiagnostics() {
    if (this._compactComposer) return;
    const details = this.shadowRoot.getElementById("composer-diagnostics");
    if (!details) {
      return;
    }
    const layout = this._mobileDrawerMedia?.matches ? "mobile" : "desktop";
    if (details.dataset.layout === layout) {
      return;
    }
    details.dataset.layout = layout;
    details.open = layout === "desktop";
  }

  _handleClick(event) {
    this._hideTooltip();
    const eventTarget = event.target instanceof Element ? event.target : null;
    const actionTarget = eventTarget?.closest("[data-action]");
    if (this._addMenuOpen && !eventTarget?.closest("#add-menu, #add-menu-button")) {
      this._setAddMenuOpen(false);
    }
    if (
      this._appMenuOpen
      && !eventTarget?.closest("#app-menu, #app-menu-toggle")
    ) {
      this._closeAppMenu();
    }
    if (!eventTarget?.closest("#conversation-timeline")) this._closeTimelinePreview();
    if (!actionTarget) {
      if (this._runActivityDetailsOpen && !eventTarget?.closest(".run-step-wrap")) {
        this._runActivityDetailsOpen = false;
        this._renderRunActivity();
      }
      if (this._hasOpenRailMenu()) {
        this._closeRailMenus();
      }
      return;
    }

    const action = actionTarget.dataset.action;
    if (actionTarget.closest("#add-menu")) {
      this._setAddMenuOpen(false, { restoreFocus: action === "upload-file" || action === "upload-folder" });
    }
    if (actionTarget.closest(".compact-surface") && ["upload-file", "upload-folder", "schedule-message", "add-plugins"].includes(action)) {
      this._compactComposer.close(action === "upload-file" || action === "upload-folder");
    }
    if (
      actionTarget.closest(".rail-pane")
      && !["toggle-project-actions", "toggle-thread-actions"].includes(action)
    ) {
      this._closeRailMenus();
    }
    switch (action) {
      case "jump-to-conversation-turn":
        this._jumpToConversationTurn(actionTarget);
        break;
      case "bookmark-conversation-turn":
        this._toggleConversationBookmark(actionTarget);
        break;
      case "toggle-add-menu":
        this._setAddMenuOpen(!this._addMenuOpen);
        break;
      case "add-plugins":
        this._selectDesktopDestination("plugins");
        this.shadowRoot.getElementById("desktop-feature-surface")?.focus();
        break;
      case "toggle-chat-menu":
        void this._chatContextMenu.show(this._selectedThreadId, actionTarget, null, { header: true });
        break;
      case "share-chat": void this._shareChat(); break;
      case "toggle-context":
        this._contextVisible = !this._contextVisible;
        this._renderChatControls();
        break;
      case "toggle-activity":
        this._activityView = !this._activityView;
        this._showSideTab("activity", actionTarget);
        this._renderActivityCenter();
        this._renderChatControls();
        break;
      case "toggle-bottom-panel": this._toggleBottomPanel(); break;
      case "bottom-preview": this._selectBottomTab("preview"); break;
      case "bottom-terminal": this._selectBottomTab("terminal"); break;
      case "open-git-review": if (!this._bottomPanelOpen) this._toggleBottomPanel(); this._selectBottomTab("preview"); this.shadowRoot.getElementById("git-review").hidden = false; void this._loadGitReview(); break;
      case "refresh-git-review": void this._loadGitReview(); break;
      case "open-task-usage":
      case "refresh-task-usage": void this._loadTaskUsage(); break;
      case "close-task-usage": this.shadowRoot.getElementById("task-usage").hidden = true; this._taskUsageRequest += 1; break;
      case "refresh-git-context": void this._loadGitContext(true); break;
      case "refresh-attention": void this._loadAttentionInbox(true); break;
      case "open-attention": void this._selectThread(actionTarget.dataset.threadId || ""); break;
      case "next-conversation-match": void this._navigateConversationMatch(1); break;
      case "previous-conversation-match": void this._navigateConversationMatch(-1); break;
      case "discard-draft":
        if (!this._promptMutationForThread(this._selectedThreadId)) {
          this._setDraftForThread(this._selectedThreadId, ""); this._draft = "";
          this._renderComposerState(this._activeThread);
        }
        break;
      case "load-git-file": void this._loadGitFile(actionTarget); break;
      case "open-search-result": void this._openTranscriptSearchResult(actionTarget); break;
      case "more-transcript-results": void this._searchTranscript(true); break;
      case "save-queued-prompt": void this._mutateQueuedPrompt(actionTarget, false); break;
      case "cancel-queued-prompt": void this._mutateQueuedPrompt(actionTarget, true); break;
      case "implement-reviewed-plan": void this._implementReviewedPlan(); break;
      case "open-terminal": void this._terminal.open(this._selectedThreadId); break;
      case "close-terminal": void this._terminal.close(); break;
      case "toggle-app-menu":
        this._appMenuOpen = !this._appMenuOpen;
        if (this._appMenuOpen) this._hideTooltip();
        this._renderAppMenu();
        if (this._appMenuOpen) {
          if (this._config?.capabilities?.includes("account_profiles_v1")) void this._loadAccountProfiles();
          queueMicrotask(() => this.shadowRoot.getElementById("focus-mode-button")?.focus());
        }
        break;
      case "save-account-profile":
        void this._saveAccountProfile();
        break;
      case "switch-account-profile":
        void this._switchAccountProfile(actionTarget.dataset.profileId);
        break;
      case "remove-account-profile":
        void this._removeAccountProfile(actionTarget.dataset.profileId);
        break;
      case "add-account-profile":
        void this._prepareAnotherAccount();
        break;
      case "toggle-focus":
        this._toggleFocusMode(actionTarget);
        break;
      case "select-desktop-destination":
        this._selectDesktopDestination(actionTarget.dataset.destination || "chats");
        break;
      case "toggle-mobile-nav":
        this._toggleMobileDrawer("navigation", actionTarget);
        break;
      case "toggle-mobile-context":
        this._toggleMobileDrawer("context", actionTarget);
        break;
      case "select-side-tab":
        this._sideTab = ["activity", "files", "usage", "system"].includes(actionTarget.dataset.sideTab)
          ? actionTarget.dataset.sideTab
          : "activity";
        this._showSideTab(this._sideTab, actionTarget);
        break;
      case "open-usage":
        this._showSideTab("usage", actionTarget);
        break;
      case "select-reset-credit":
        this._pendingResetCredit = {
          id: actionTarget.dataset.creditId,
          key: this._createRandomUuid(),
        };
        this._resetCreditNotice = "";
        this._renderUsagePanel();
        break;
      case "cancel-reset-credit":
        this._pendingResetCredit = null;
        this._renderUsagePanel();
        break;
      case "confirm-reset-credit":
        void this._consumeResetCredit();
        break;
      case "close-mobile-drawer":
        this._closeMobileDrawer();
        break;
      case "new-direct-chat":
        this._openThreadFormForProject(null);
        break;
      case "toggle-project-form":
        this._openProjectFormForCreate();
        break;
      case "refresh-thread":
        this._chatContextMenu.close();
        this._renderChatControls();
        this._refreshActiveThread();
        break;
      case "edit-current-chat":
        this._chatContextMenu.close();
        this._renderChatControls();
        this._openThreadFormForEdit(this._selectedThreadId);
        break;
      case "retry-error":
        this._retryError();
        break;
      case "dismiss-error":
        this._clearError();
        this._render();
        break;
      case "save-project":
        this._saveProject();
        break;
      case "cancel-project-form":
        this._closeProjectForm();
        break;
      case "browse-current":
        this._browseProjectPath(this._projectForm.rootPath || this._browseState?.path || null);
        break;
      case "browse-up":
        this._browseProjectPath(this._browseState?.parent_path || null);
        break;
      case "browse-roots":
        this._browseProjectPath(null);
        break;
      case "browse-entry":
        this._selectBrowseEntry(actionTarget.dataset.path || "");
        break;
      case "create-folder":
        this._createFolder();
        break;
      case "save-thread":
        if (this._threadForm.threadId) this._saveThreadSettings();
        else this._createThread();
        break;
      case "cancel-thread-form":
        this._showThreadForm = false;
        this._render();
        break;
      case "toggle-section":
        this._toggleSection(actionTarget.dataset.section || "");
        break;
      case "toggle-project-collapse":
        this._toggleProjectCollapse(actionTarget.dataset.projectId || "");
        break;
      case "toggle-project-actions":
        this._toggleProjectActions(actionTarget.dataset.projectId || "");
        break;
      case "toggle-thread-actions":
        void this._chatContextMenu.show(actionTarget.dataset.threadId || "", actionTarget);
        break;
      case "select-project":
        this._closeMobileDrawer({ restoreFocus: false });
        if (actionTarget.dataset.assistantProject === "true") this._selectProject(actionTarget.dataset.projectId || null, { assistant: true });
        else this._selectProject(actionTarget.dataset.projectId || null);
        break;
      case "edit-project":
        this._openProjectFormForEdit(actionTarget.dataset.projectId || "");
        break;
      case "archive-project":
        this._archiveProject(actionTarget.dataset.projectId || "");
        break;
      case "restore-project":
        this._restoreProject(actionTarget.dataset.projectId || "");
        break;
      case "delete-project":
        this._deleteProject(actionTarget.dataset.projectId || "", actionTarget);
        break;
      case "new-chat":
        this._openThreadFormForProject(actionTarget.dataset.projectId || null);
        break;
      case "select-thread":
        this._closeMobileDrawer({ restoreFocus: false });
        this._selectThread(actionTarget.dataset.threadId || null);
        break;
      case "archive-thread":
        this._archiveThread(actionTarget.dataset.threadId || "");
        break;
      case "restore-thread":
        this._restoreThread(actionTarget.dataset.threadId || "");
        break;
      case "delete-thread":
        this._deleteThread(actionTarget.dataset.threadId || "", actionTarget);
        break;
      case "cancel-delete":
        this._closeDeletionConfirmation();
        break;
      case "confirm-delete":
        this._confirmDeletion();
        break;
      case "cancel-host-access": this._closeHostAccess(); break;
      case "confirm-host-access": void this._confirmHostAccess(); break;
      case "retry-host-access": void this._loadHostAccess(); break;
      case "toggle-run-activity-details":
        this._runActivityDetailsOpen = !this._runActivityDetailsOpen;
        this._renderRunActivity();
        break;
      case "send-prompt":
        this._sendPrompt();
        break;
      case "toggle-dictation":
        this._toggleDictation();
        break;
      case "schedule-message":
        this._scheduleComposerMessage();
        break;
      case "accept-interaction":
      case "decline-interaction":
      case "cancel-interaction":
        this._decideInteractionFromTarget(actionTarget, action.replace("-interaction", ""));
        break;
      case "answer-interaction":
        this._answerInteractionFromTarget(actionTarget);
        break;
      case "answer-mcp-form":
        this._answerMcpFormFromTarget(actionTarget);
        break;
      case "stop-run":
        this._cancelRun();
        break;
      case "upload-file":
        this.shadowRoot.getElementById("file-input").click();
        break;
      case "upload-folder":
        this.shadowRoot.getElementById("folder-input").click();
        break;
      case "select-artifact":
        this._selectArtifact(actionTarget.dataset.artifactId || "");
        break;
      case "open-artifact-preview":
        this._openArtifactPreview(actionTarget.dataset.artifactId || "", actionTarget);
        break;
      case "download-artifact":
        this._downloadArtifact(actionTarget.dataset.artifactId || "");
        break;
      case "retry-artifacts":
        this._retryArtifactRefresh({ manual: true });
        break;
      case "retry-archive":
        this._createWorkspaceArchive({ retry: true });
        break;
      case "retry-artifact-preview":
        this._retryArtifactPreview();
        break;
      case "pdf-previous":
        this._setPdfPreviewPage(this._pdfPreviewPage - 1);
        break;
      case "pdf-next":
        this._setPdfPreviewPage(this._pdfPreviewPage + 1);
        break;
      case "pdf-zoom-out":
        this._setPdfPreviewZoom(this._pdfPreviewZoom - 0.15);
        break;
      case "pdf-zoom-in":
        this._setPdfPreviewZoom(this._pdfPreviewZoom + 0.15);
        break;
      case "retry-pdf-preview":
        this._retryPdfPreview();
        break;
      case "open-pdf-preview":
        this._openPdfPreview();
        break;
      case "create-workspace-archive":
        this._createWorkspaceArchive();
        break;
      case "copy-code-block":
        this._copyCodeBlock(actionTarget);
        break;
      case "start-auth-login":
        this._startAuthLogin();
        break;
      case "open-chatgpt":
        this._openChatGptSignIn();
        break;
      case "cancel-sign-in":
        this._cancelAuthLogin();
        break;
      case "confirm-sign-out":
        this._confirmSignOut = true;
        this._renderAuthSurface();
        break;
      case "sign-out":
        this._logoutAuth();
        break;
      case "refresh-auth-status":
        this._refreshAuthStatus();
        break;
      case "copy-auth-code":
        this._copyAuthCode();
        break;
      case "retry-app":
        this._retryAppConnection();
        break;
      case "dismiss-banner":
        this._dismissStatusBanner();
        break;
      default:
        break;
    }
  }

  _handleInput(event) {
    if (event.target?.id === "git-review-ref") this._renderGitContext();
    const target = event.target;
    if (!(target instanceof HTMLElement)) {
      return;
    }

    if (target.closest("[data-interaction-id]")) {
      this._captureInteractionAnswers(target);
      return;
    }

    if (target.dataset.desktopField === "agents_content") {
      const state = this._desktopFeatures.settings;
      const scope = this.shadowRoot.querySelector('[data-desktop-field="agents_scope"]')?.value || state.agentsScope || "global";
      const projectId = target.dataset.agentsProjectId || state.agentsProjectId || this._activeProject()?.project_id || null;
      state.agentsDrafts = { ...(state.agentsDrafts || {}), [this._agentsDraftKey(scope, projectId)]: target.value };
      syncDesktopFeatureDrafts(this.shadowRoot.getElementById("desktop-feature-surface"), state);
      return;
    }

    this._captureDesktopFormDraft(target);

    if (target.id === "prompt-input") {
      this._draft = target.value;
      this._setDraftForThread(this._selectedThreadId, target.value);
      this._renderComposerState(this._activeThread);
      return;
    }
    if (target.id === "search-input") {
      this._searchQuery = target.value;
      this._expandedProjectActions = {};
      this._render();
      void this._searchTranscript();
      return;
    }
    if (target.id === "project-name-input") {
      this._projectForm.name = target.value;
      return;
    }
    if (target.id === "project-root-input") {
      this._projectForm.rootPath = target.value;
      return;
    }
    if (target.id === "thread-title-input") {
      this._threadForm.title = target.value;
      return;
    }
    if (target.id === "folder-name-input") {
      this._folderDraft = target.value;
    }
  }

  _handleChange(event) {
    if (["git-review-scope", "git-review-ref"].includes(event.target?.id)) void this._loadGitContext(true);
    const target = event.target;
    if (!(target instanceof HTMLElement)) {
      return;
    }
    if (target.id === "attention-kind" || target.id === "attention-project") {
      if (target.id === "attention-kind") this._attentionKind = target.value;
      else this._attentionProject = target.value;
      this._renderAttentionInbox();
      return;
    }
    if (target.id === "search-archived") { this._searchArchived = target.checked; void this._searchTranscript(); return; }
    if (target.id === "follow-up-mode") { this._followUpMode = target.value; this._renderComposerState(this._activeThread); return; }
    if (target.id === "collaboration-mode") { this._collaborationMode = target.value; this._collaborationChoices.set(this._selectedThreadId, target.value); this._renderComposerState(this._activeThread); return; }
    if (target.id === "web-search-mode" && ["configured", "live", "disabled"].includes(target.value)) {
      this._setWebSearchChoice(this._selectedThreadId, target.value);
      this._renderComposerState(this._activeThread);
      return;
    }
    if (target.id === "elapsed-time-limit") {
      this._setDurationChoice(this._selectedThreadId, durationLimit(target.value));
      this._render();
    }
    if (target.id === "task-usage-scope") void this._loadTaskUsage();
    if (target.id === "conversation-search-input") {
      window.clearTimeout(this._conversationSearchTimer);
      this._conversationSearchState = null;
      this._clearConversationSearchHighlights();
      this._removeConversationSearchInsertions();
      const query = target.value.trim();
      this._renderConversationSearch();
      if (query) this._conversationSearchTimer = window.setTimeout(() => { void this._findConversationMatches(query); }, 250);
      return;
    }
    if (["host-access-acknowledged", "host-access-unattended"].includes(target.id) && this._hostAccessDialog) {
      this._hostAccessDialog[target.id === "host-access-acknowledged" ? "acknowledged" : "unattended"] = target.checked;
      this._renderHostAccess();
      return;
    }
    if (target.dataset.desktopField === "mode" && this._activeDestination === "scheduled") {
      const state = this._desktopFeatures.scheduled;
      if (target.value === HOST_MODE) {
        const previous = state.formDraft.mode || state.editingAutomation?.mode || "observe";
        target.value = previous;
        target.closest(".panel-selection")?.setOptions([...target.options].map((option) => [option.value, option.textContent, option.disabled]), previous);
        void this._openHostAccess("schedule", target.closest(".panel-selection")?.querySelector("button") || target);
        return;
      }
      state.hostAccessGrant = null;
      state.hostUnattendedApproved = false;
    }
    if (target.closest("[data-interaction-id]")) {
      this._captureInteractionAnswers(target);
      return;
    }
    if (target.id === "project-model-select") {
      this._projectForm.defaultModel = target.value;
      const supportedLevels = this._thinkingLevelsForModel(target.value);
      if (!supportedLevels.includes(this._projectForm.defaultThinkingLevel)) {
        this._projectForm.defaultThinkingLevel = this._defaultThinkingLevel(target.value);
      }
      const thinkingSelect = this.shadowRoot.getElementById("project-thinking-select");
      if (thinkingSelect) {
        thinkingSelect.replaceChildren();
        this._appendThinkingOptions(thinkingSelect, this._projectForm.defaultThinkingLevel, this._projectForm.defaultModel);
      }
      this._renderedProjectFormKey = this._projectFormRenderKey();
      return;
    }
    if (target.id === "project-thinking-select") {
      this._projectForm.defaultThinkingLevel = target.value;
      this._renderedProjectFormKey = this._projectFormRenderKey();
      return;
    }
    if (target.id === "thread-mode-select") {
      if (target.value === HOST_MODE) {
        target.value = this._threadForm.mode;
        void this._openHostAccess("new-chat", target);
        return;
      }
      this._threadForm.mode = target.value;
      this._threadForm.hostAccessGrant = null;
      return;
    }
    if (target.dataset.desktopField === "agents_content") {
      const state = this._desktopFeatures.settings;
      const scope = this.shadowRoot.querySelector('[data-desktop-field="agents_scope"]')?.value || state.agentsScope || "global";
      const projectId = target.dataset.agentsProjectId || state.agentsProjectId || this._activeProject()?.project_id || null;
      state.agentsDrafts = { ...(state.agentsDrafts || {}), [this._agentsDraftKey(scope, projectId)]: target.value };
      syncDesktopFeatureDrafts(this.shadowRoot.getElementById("desktop-feature-surface"), state);
      return;
    }
    if (target.dataset.desktopField === "agents_scope") {
      const state = this._desktopFeatures.settings;
      const hasActiveProject = Boolean(this._activeProject()?.project_id);
      const previousScope = state.agentsScope || (hasActiveProject ? "project" : "global");
      const content = this.shadowRoot.querySelector('[data-desktop-field="agents_content"]');
      const displayedProjectId = content?.dataset.agentsProjectId || target.dataset.agentsProjectId || state.agentsProjectId || this._activeProject()?.project_id || null;
      if (content) state.agentsDrafts = { ...(state.agentsDrafts || {}), [this._agentsDraftKey(previousScope, displayedProjectId)]: content.value };
      state.agentsScope = target.value === "project" && hasActiveProject ? "project" : "global";
      state.data.agents = state.data.agentsScopes?.[state.agentsScope] || {};
      this._renderDesktopSurface();
      return;
    }
    this._captureDesktopFormDraft(target);
    if (target.id === "thread-model-select") {
      const modelOverride = target.value || null;
      const project = this._activeProject();
      const effectiveModel = modelOverride || project?.default_model || this._defaultModel();
      const effectiveThinkingLevel =
        this._activeThread?.thinking_override ||
        this._activeThread?.effective_thinking_level ||
        project?.default_thinking_level ||
        this._defaultThinkingLevel(effectiveModel);
      const updates = { model_override: modelOverride };
      const modelRecord = this._modelRecords().find((item) => item.model === effectiveModel);
      const advertisedLevels = Array.isArray(modelRecord?.thinking_levels)
        ? modelRecord.thinking_levels
        : [];
      if (advertisedLevels.length && !advertisedLevels.includes(effectiveThinkingLevel)) {
        updates.thinking_override = this._defaultThinkingLevel(effectiveModel);
      }
      const thinkingSelect = this.shadowRoot.getElementById("thread-thinking-select");
      if (thinkingSelect) {
        const selectedThinkingOverride = Object.hasOwn(updates, "thinking_override")
          ? updates.thinking_override
          : this._activeThread?.thinking_override || null;
        this._populateThreadThinkingSelect(
          thinkingSelect,
          selectedThinkingOverride,
          effectiveModel,
          project?.default_thinking_level || null
        );
      }
      this._updateThreadSettings(updates);
      return;
    }
    if (target.id === "thread-thinking-select") {
      this._updateThreadSettings({ thinking_override: target.value || null });
    }
  }

  _handlePaste(event) {
    const target = event.target;
    if (!(target instanceof HTMLElement) || target.id !== "prompt-input") {
      return;
    }
    const files = this._clipboardFiles(event.clipboardData);
    if (!files.length) {
      return;
    }
    event.preventDefault();
    if (!this._selectedThreadId) {
      this._setError("Select a chat before pasting a screenshot.");
      return;
    }
    this._uploadFiles(files, { useRelativePaths: false });
  }

  _handleKeyDown(event) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) {
      return;
    }
    if (this._chatContextMenu.handleKey(event)) return;
    if (target.id === "conversation-search-input") {
      if (event.key === "Enter") {
        event.preventDefault();
        window.clearTimeout(this._conversationSearchTimer);
        if (this._conversationSearchState?.error) void this._findConversationMatches(target.value.trim());
        else if (this._conversationSearchState) void this._navigateConversationMatch(event.shiftKey ? -1 : 1);
        else void this._findConversationMatches(target.value.trim());
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault(); this._clearConversationSearch();
        this.shadowRoot.getElementById("prompt-input").focus(); return;
      }
    }
    if (event.key === "Escape" && this._timelinePreviewSequence && target.closest("#conversation-timeline")) {
      event.preventDefault();
      this._closeTimelinePreview({ restoreFocus: true });
      return;
    }
    if (target.matches(".timeline-item") && target.closest("#conversation-timeline")) {
      const items = [...this.shadowRoot.querySelectorAll("#conversation-timeline .timeline-item")];
      const currentIndex = items.indexOf(target);
      if (items.length && ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"].includes(event.key)) {
        const forward = ["ArrowDown", "ArrowRight"].includes(event.key);
        const nextIndex = event.key === "Home" ? 0
          : event.key === "End" ? items.length - 1
            : (currentIndex + (forward ? 1 : -1) + items.length) % items.length;
        event.preventDefault();
        this._focusTimelineItem(items[nextIndex]);
      }
      return;
    }
    if (this._hostAccessDialog) {
      if (event.key === "Escape") { event.preventDefault(); this._closeHostAccess(); }
      else if (event.key === "Tab") this._trapDeletionFocus(event, "host-access-dialog");
      return;
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey) {
      const shortcut = event.key.toLowerCase();
      if (shortcut === "f" && this._activeDestination === "chats" && this._selectedThreadId && this._config?.capabilities?.includes("conversation_search_v1")) {
        event.preventDefault();
        if (this._compactComposer.openPage !== "search") this._compactComposer.open("search", this.shadowRoot.getElementById("chat-menu-button"));
        this.shadowRoot.getElementById("conversation-search-input").focus();
        return;
      }
      if (shortcut === "n") {
        event.preventDefault();
        if (this._activeDestination !== "chats") this._selectDesktopDestination("chats");
        this._openThreadFormForProject(null);
        return;
      }
      if (shortcut === "g") {
        event.preventDefault();
        queueMicrotask(() => this.shadowRoot.getElementById("search-input")?.focus());
        return;
      }
      if (event.key === ",") {
        event.preventDefault();
        this._selectDesktopDestination("settings");
        return;
      }
    }
    if (
      event.key === "Enter"
      && !event.altKey
      && !event.ctrlKey
      && !event.metaKey
      && !["TEXTAREA", "SELECT"].includes(target.tagName)
      && !target.closest("button")
    ) {
      const form = target.closest("[data-desktop-form]");
      const submit = form?.querySelector('[data-desktop-action^="submit-"]');
      if (submit) {
        event.preventDefault();
        this._handleDesktopAction(submit.dataset.desktopAction, submit.dataset, target);
        return;
      }
    }
    if (target.matches('[role="tab"][data-settings-tab]') && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      const tabs = [...this.shadowRoot.querySelectorAll('[role="tab"][data-settings-tab]')];
      const currentIndex = tabs.indexOf(target);
      const nextIndex = event.key === "Home"
        ? 0
        : event.key === "End"
          ? tabs.length - 1
          : (currentIndex + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
      const next = tabs[nextIndex];
      if (next) {
        event.preventDefault();
        const tabId = next.dataset.settingsTab;
        void this._handleDesktopAction("select-settings-tab", next.dataset, next).then(() => {
          this.shadowRoot.querySelector(`[data-settings-tab="${tabId}"]`)?.focus();
        });
      }
      return;
    }
    if (target.matches('[role="tab"][data-side-tab]') && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      const tabs = [...this.shadowRoot.querySelectorAll('[role="tab"][data-side-tab]')];
      const currentIndex = tabs.indexOf(target);
      const nextIndex = event.key === "Home"
        ? 0
        : event.key === "End"
          ? tabs.length - 1
          : (currentIndex + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
      const next = tabs[nextIndex];
      if (next) {
        event.preventDefault();
        this._sideTab = next.dataset.sideTab;
        this._renderSideTabs();
        next.focus();
      }
      return;
    }
    if (this._pendingDeletion) {
      if (event.key === "Escape") {
        event.preventDefault();
        this._closeDeletionConfirmation();
        return;
      }
      if (event.key === "Tab") {
        this._trapDeletionFocus(event);
        return;
      }
    }
    if (event.key === "Escape" && this._runActivityDetailsOpen) {
      event.preventDefault();
      this._runActivityDetailsOpen = false;
      this._renderRunActivity();
      this.shadowRoot.getElementById("run-step-chip")?.focus();
      return;
    }
    if (event.key === "Escape" && this._appMenuOpen) {
      event.preventDefault();
      this._closeAppMenu({ restoreFocus: true });
      return;
    }
    if (event.key === "Escape" && this._addMenuOpen) {
      event.preventDefault();
      this._setAddMenuOpen(false, { restoreFocus: true });
      return;
    }
    if (event.key === "Escape" && this._hasOpenRailMenu()) {
      event.preventDefault();
      this._closeRailMenus({ restoreFocus: true });
      return;
    }
    if (event.key === "Escape" && this._mobileDrawer) {
      event.preventDefault();
      this._closeMobileDrawer();
      return;
    }
    const interactionCard = target.closest("[data-interaction-id]");
    if (interactionCard) {
      const interaction = this._pendingInteractions.find(
        (item) => item.interaction_id === interactionCard.dataset.interactionId
      );
      if (!interaction) {
        return;
      }
      if (event.key === "Escape" && interaction.kind !== "user_input") {
        const cancel = interactionCard.querySelector('[data-action="cancel-interaction"]:not(:disabled)');
        if (cancel) {
          event.preventDefault();
          this._decideInteraction(interaction.interaction_id, "cancel");
          this._focusPrompt();
        }
        return;
      }
      const wantsAnswer =
        interaction.kind === "user_input" &&
        event.key === "Enter" &&
        (event.ctrlKey || event.metaKey || target.tagName !== "TEXTAREA");
      if (wantsAnswer) {
        const submit = interactionCard.querySelector('[data-action="answer-interaction"]:not(:disabled)');
        if (submit) {
          event.preventDefault();
          this._answerInteractionFromTarget(submit);
        }
      }
      return;
    }
    if (
      target.id === "prompt-input" &&
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.isComposing
    ) {
      event.preventDefault();
      this._sendPrompt();
    }
  }

  _handleFocusIn(event) {
    const target = event.target;
    const timelineItem = target instanceof HTMLElement && target.matches(".timeline-item");
    if (!timelineItem) this._showTooltipForTarget(target);
    if (!this._suppressInteractionFocusScroll) {
      this._scrollInteractionTargetIntoView(target);
    }
    if (timelineItem) {
      window.clearTimeout(this._timelineCloseTimer);
      this._timelinePreviewSequence = target.dataset.sequence;
      this._timelineTabStopSequence = Number(target.dataset.sequence);
      this._updateTimelineTabStops();
      this._renderTimelineDesktopPreview(target.dataset.sequence);
    }
    if (!this._isRefreshLockTarget(target)) {
      return;
    }
    this._suspendUiRefresh = true;
  }

  _scrollInteractionTargetIntoView(target) {
    if (!(target instanceof HTMLElement)) {
      return;
    }
    const interactionCard = target.closest("[data-interaction-id]");
    if (!interactionCard) {
      return;
    }
    const isControl = ["BUTTON", "INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
    const scrollTarget = isControl ? target : interactionCard;
    const scroll = this.shadowRoot.getElementById("conversation-scroll");
    if (!scroll?.contains(scrollTarget)) return;
    const viewport = scroll.getBoundingClientRect();
    const bounds = scrollTarget.getBoundingClientRect();
    const padding = Number.parseFloat(getComputedStyle(scroll).scrollPaddingTop) || 0;
    const top = viewport.top + padding;
    const bottom = viewport.bottom - padding;
    const delta = !isControl || bounds.top < top ? bounds.top - top
      : bounds.bottom > bottom ? bounds.bottom - bottom : 0;
    scroll.scrollTop += delta;
  }

  _handleFocusOut(event) {
    const nextTarget = event.relatedTarget;
    if (event.target?.closest?.("#conversation-timeline") && !nextTarget?.closest?.("#conversation-timeline")) this._handleTimelinePointerOut(event);
    if ((!nextTarget || !this._tooltipTarget?.contains(nextTarget)) && !this._tooltipTarget?.matches(":hover")) {
      this._hideTooltip();
    }
    if (!this._isRefreshLockTarget(event.target)) {
      return;
    }
    window.setTimeout(() => {
      const activeElement = this.shadowRoot.activeElement;
      if (this._isRefreshLockTarget(activeElement)) {
        return;
      }
      this._suspendUiRefresh = false;
      if (this._queuedRender) {
        this._render(true);
      }
    }, 0);
  }

  _renderDesktopNavigation() {
    const nav = this.shadowRoot.getElementById("desktop-destinations");
    if (!nav) return;
    for (const [index, destination] of DESTINATIONS.entries()) {
      let control = nav.children[index];
      if (!control) {
        control = document.createElement("button");
        control.type = "button";
        control.className = "desktop-destination";
        control.dataset.action = "select-desktop-destination";
        control.dataset.destination = destination.id;
        this._setTrustedButtonContent(control, icons[destination.icon], destination.label);
        nav.append(control);
      }
      control.setAttribute("aria-current", this._activeDestination === destination.id ? "page" : "false");
    }
  }

  _renderAppMenu() {
    const menu = this.shadowRoot.getElementById("app-menu");
    const toggle = this.shadowRoot.getElementById("app-menu-toggle");
    const focusButton = this.shadowRoot.getElementById("focus-mode-button");
    const feedback = this.shadowRoot.getElementById("focus-mode-feedback");
    if (!menu || !toggle || !focusButton || !feedback) return;
    menu.hidden = !this._appMenuOpen;
    toggle.setAttribute("aria-expanded", String(this._appMenuOpen));
    focusButton.setAttribute("aria-pressed", String(this._focusMode));
    const focusLabel = this._focusMode ? "Exit focus mode" : "Focus mode";
    focusButton.setAttribute("aria-label", focusLabel);
    // The menu item already has a visible label and shortcut. An overlay here
    // covers the item itself, especially when the menu is near the viewport edge.
    focusButton.removeAttribute("title");
    delete focusButton.dataset.tooltip;
    focusButton.firstElementChild.textContent = focusLabel;
    focusButton.lastElementChild.textContent = this._focusMode ? "Esc to exit" : "Fullscreen";
    feedback.textContent = this._focusFeedback;
    const accounts = this.shadowRoot.getElementById("account-menu-section");
    const list = this.shadowRoot.getElementById("account-menu-list");
    const save = this.shadowRoot.getElementById("save-account-profile");
    const add = this.shadowRoot.getElementById("add-account-profile");
    const accountFeedback = this.shadowRoot.getElementById("account-menu-feedback");
    const supported = this._config?.capabilities?.includes("account_profiles_v1") === true;
    accounts.hidden = !supported;
    if (!supported) return;
    const signedIn = this._authViewModel().signedIn;
    save.disabled = this._accountProfilePending || !signedIn;
    add.disabled = this._accountProfilePending || (signedIn && !this._accountProfiles.some((item) => item.active));
    accountFeedback.textContent = this._accountProfileFeedback
      || (this._accountProfilePending ? "Updating accounts…" : "");
    const key = JSON.stringify([this._accountProfiles, [...this._accountProfileDetails], this._accountProfilesLoaded, this._accountProfilePending, this._pendingAccountRemovalId]);
    if (key === this._accountMenuRenderKey) return;
    this._accountMenuRenderKey = key;
    const rows = [];
    if (!this._accountProfilesLoaded) {
      rows.push(this._textElement("div", "app-menu-feedback", "Loading accounts…"));
    } else if (!this._accountProfiles.length) {
      rows.push(this._textElement("div", "app-menu-feedback", "No saved accounts yet"));
    }
    for (const profile of this._accountProfiles) {
      const row = document.createElement("div");
      row.className = `account-menu-row${profile.active ? " current" : ""}`;
      const identity = document.createElement("div");
      identity.className = "account-menu-identity";
      identity.append(
        this._textElement("span", "account-menu-name", profile.label),
        this._textElement("span", "account-menu-plan", this._accountPlanLabel(this._accountProfileDetails.get(profile.id)?.plan || profile.plan))
      );
      const actions = document.createElement("div");
      actions.className = "account-menu-actions";
      const select = document.createElement("button");
      select.type = "button";
      select.className = "account-menu-select";
      select.dataset.action = "switch-account-profile";
      select.dataset.profileId = profile.id;
      select.disabled = this._accountProfilePending || profile.active;
      select.textContent = profile.active ? "Current" : "Switch";
      select.setAttribute("aria-label", profile.active ? `${profile.label}, current account` : `Switch to ${profile.label}`);
      actions.append(select);
      if (!profile.active) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "account-menu-remove";
        remove.dataset.action = "remove-account-profile";
        remove.dataset.profileId = profile.id;
        remove.disabled = this._accountProfilePending;
        remove.textContent = this._pendingAccountRemovalId === profile.id ? "✓" : "×";
        remove.setAttribute("aria-label", this._pendingAccountRemovalId === profile.id
          ? `Confirm removal of ${profile.label}` : `Remove ${profile.label}`);
        actions.append(remove);
      }
      row.append(identity, actions, this._accountMetrics(profile));
      rows.push(row);
    }
    list.replaceChildren(...rows);
  }

  _accountPlanLabel(plan) {
    const names = { free: "Free", go: "Go", plus: "Plus", pro: "Pro", prolite: "Pro", promax: "Pro Max", team: "Team", business: "Business", self_serve_business_usage_based: "Business", enterprise: "Enterprise", enterprise_cbp_usage_based: "Enterprise", edu: "Edu" };
    return plan && names[plan] ? `ChatGPT ${names[plan]}` : "Subscription unavailable";
  }

  _accountMetrics(profile) {
    const metrics = document.createElement("div");
    metrics.className = "account-menu-metrics";
    const details = this._accountProfileDetails.get(profile.id);
    const windowValue = (name) => {
      const window = details?.windows?.find((item) => item.name === name);
      if (name === "5 hours" && !window && details?.status === "available"
        && details.windows?.some((item) => item.name === "Weekly")) return "Off";
      return Number.isFinite(window?.remaining_percent)
        ? `${Math.round(window.remaining_percent)}% remaining`
        : "Unavailable";
    };
    const expiry = Number.isSafeInteger(details?.next_reset_expiry)
      ? new Date(details.next_reset_expiry * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
      : details?.available_resets === 0 ? "No resets available" : "Unavailable";
    const values = [
      ["5-hour usage", windowValue("5 hours")],
      ["Weekly usage", windowValue("Weekly")],
      ["Available resets", Number.isSafeInteger(details?.available_resets) ? String(details.available_resets) : "Unavailable"],
      [details?.expiry_complete ? "Next reset expiry" : "Next known expiry", expiry],
    ];
    for (const [label, value] of values) {
      const metric = document.createElement("div");
      metric.className = "account-menu-metric";
      metric.append(
        this._textElement("span", "account-menu-metric-label", label),
        this._textElement("span", "account-menu-metric-value", value)
      );
      metrics.append(metric);
    }
    const note = details?.status === "stale" && details?.updated_at
      ? `Last checked ${new Date(details.updated_at).toLocaleString()}. ${details?.reauthentication_required ? "Sign in again to refresh this account." : "Refresh unavailable; figures may have changed."}`
      : details?.status === "reauthentication_required"
      ? "This account needs a fresh sign-in before its usage can be read."
      : details?.status === "unavailable" ? "Usage is unavailable for this saved sign-in. Sign in again if it does not recover."
        : details?.status === "loading" ? "Checking this account…"
          : details?.updated_at ? `Updated ${new Date(details.updated_at).toLocaleString()}`
            : "Usage has not been checked yet.";
    metrics.append(this._textElement("span", `account-menu-note${details?.status === "stale" ? " stale" : ""}`, note));
    return metrics;
  }

  async _loadAccountProfiles() {
    if (!this._config?.capabilities?.includes("account_profiles_v1")) return;
    try {
      const profiles = await this._callWS("list_account_profiles");
      this._accountProfiles = Array.isArray(profiles) ? profiles : [];
      this._accountProfilesLoaded = true;
      this._accountProfileFeedback = "";
      if (this._config?.capabilities?.includes("account_profile_details_v1")) {
        void this._loadAccountProfileDetails(this._accountProfiles, ++this._accountProfileDetailsGeneration);
      }
    } catch {
      this._accountProfileFeedback = "Saved accounts could not be loaded.";
    }
    this._renderAppMenu();
  }

  async _loadAccountProfileDetails(profiles, generation) {
    const known = new Set(profiles.map((item) => item.id));
    for (const id of this._accountProfileDetails.keys()) {
      if (!known.has(id)) this._accountProfileDetails.delete(id);
    }
    for (const profile of profiles) {
      if (generation !== this._accountProfileDetailsGeneration) return;
      this._accountProfileDetails.set(profile.id, { status: "loading" });
      this._renderAppMenu();
      try {
        const details = await this._callWS("account_profile_details", { profile_id: profile.id });
        if (generation === this._accountProfileDetailsGeneration && this._accountProfiles.some((item) => item.id === profile.id)) {
          this._accountProfileDetails.set(profile.id, details);
        }
      } catch {
        if (generation === this._accountProfileDetailsGeneration) {
          this._accountProfileDetails.set(profile.id, { status: "unavailable" });
        }
      }
      if (generation === this._accountProfileDetailsGeneration) this._renderAppMenu();
    }
  }

  async _saveAccountProfile() {
    if (this._accountProfilePending || !this._authViewModel().signedIn) return;
    const input = this.shadowRoot.getElementById("account-profile-label");
    const label = input.value.trim();
    if (!label || label.length > 60) {
      this._accountProfileFeedback = "Enter a name of up to 60 characters.";
      this._renderAppMenu();
      input.focus();
      return;
    }
    this._accountProfilePending = true;
    this._renderAppMenu();
    try {
      await this._callWS("save_account_profile", { label });
      input.value = "";
      await this._loadAccountProfiles();
      this._accountProfileFeedback = "Account saved on Home Assistant.";
    } catch {
      this._accountProfileFeedback = "The account could not be saved. Check sign-in and try again.";
    } finally {
      this._accountProfilePending = false;
      this._renderAppMenu();
    }
  }

  async _switchAccountProfile(profileId) {
    if (this._accountProfilePending || !this._accountProfiles.some((item) => item.id === profileId && !item.active)) return;
    this._childAgentsView.invalidate();
    const profile = this._accountProfiles.find((item) => item.id === profileId);
    this._accountProfilePending = true;
    this._accountProfileFeedback = "Verifying saved account…";
    this._renderAppMenu();
    try {
      const auth = await this._callWS("switch_account_profile", { profile_id: profileId });
      this._applyAuthStatus(auth);
      await this._loadStatus();
      await this._loadAccountProfiles();
      if (auth?.state !== "ok") throw new Error("account verification unavailable");
      this._closeAppMenu();
      this._clearError();
      this._render();
    } catch (error) {
      this._accountProfileFeedback = error?.code === "account_profile_reauthentication_required"
        ? `${profile.label} needs a fresh sign-in. Use Add another account, sign in to it, then save it again.`
        : "The switch could not be verified. Refresh the account list before trying again.";
    } finally {
      this._accountProfilePending = false;
      this._renderAppMenu();
    }
  }

  async _removeAccountProfile(profileId) {
    if (this._accountProfilePending || !this._accountProfiles.some((item) => item.id === profileId && !item.active)) return;
    if (this._pendingAccountRemovalId !== profileId) {
      this._pendingAccountRemovalId = profileId;
      this._accountProfileFeedback = "Select the tick to remove this saved sign-in.";
      this._renderAppMenu();
      return;
    }
    this._accountProfilePending = true;
    this._renderAppMenu();
    try {
      await this._callWS("remove_account_profile", { profile_id: profileId });
      this._pendingAccountRemovalId = null;
      await this._loadAccountProfiles();
      this._accountProfileFeedback = "Saved sign-in removed.";
    } catch {
      this._accountProfileFeedback = "The saved sign-in could not be removed.";
    } finally {
      this._accountProfilePending = false;
      this._renderAppMenu();
    }
  }

  async _prepareAnotherAccount() {
    if (this._accountProfilePending) return;
    if (this._authViewModel().signedIn && !this._accountProfiles.some((item) => item.active)) {
      this._accountProfileFeedback = "Save the current account before adding another.";
      this._renderAppMenu();
      return;
    }
    if (this._authViewModel().signedIn) {
      this._accountProfilePending = true;
      this._accountProfileFeedback = "Preserving the current account…";
      this._renderAppMenu();
      try {
        const auth = await this._callWS("prepare_new_account_login");
        this._applyAuthStatus(auth);
        await this._loadAccountProfiles();
        this._closeAppMenu();
        this._showSideTab("system");
        await this._startAuthLogin();
      } catch {
        this._accountProfileFeedback = "The current sign-in could not be preserved. Check it before adding another.";
      } finally {
        this._accountProfilePending = false;
        this._renderAppMenu();
      }
    } else {
      this._closeAppMenu();
      this._showSideTab("system");
      await this._startAuthLogin();
    }
  }

  _closeAppMenu({ restoreFocus = false } = {}) {
    if (!this._appMenuOpen) return;
    this._appMenuOpen = false;
    this._renderAppMenu();
    if (restoreFocus) {
      this.shadowRoot.getElementById("app-menu-toggle")?.focus();
    }
  }

  _syncFocusMode() {
    const active = document.fullscreenElement === this;
    const wasActive = this._focusMode;
    this._focusMode = active;
    if (active) {
      this._focusFeedback = "";
      this._appMenuOpen = false;
    } else if (wasActive) {
      this._appMenuOpen = true;
    }
    this._renderAppMenu();
    if (wasActive && !active) {
      const invoker = this._focusInvoker;
      this._focusInvoker = null;
      queueMicrotask(() => invoker?.isConnected && invoker.focus());
    }
  }

  async _toggleFocusMode(invoker) {
    if (this._focusMode) {
      await document.exitFullscreen?.();
      return;
    }
    this._focusInvoker = invoker;
    if (!document.fullscreenEnabled || typeof this.requestFullscreen !== "function") {
      this._focusFeedback = "Focus mode is unavailable in this browser.";
      this._appMenuOpen = true;
      this._renderAppMenu();
      return;
    }
    try {
      await this.requestFullscreen();
    } catch {
      this._focusFeedback = "Focus mode could not be opened.";
      this._appMenuOpen = true;
      this._renderAppMenu();
    }
  }

  _selectDesktopDestination(destination) {
    if (this._addMenuOpen) this._setAddMenuOpen(false);
    const allowed = DESTINATIONS.some((item) => item.id === destination);
    this._activeDestination = allowed ? destination : "chats";
    if (this._activeDestination !== "chats") void this._terminal.close();
    this._closeMobileDrawer({ restoreFocus: false });
    if (this._activeDestination !== "chats") this._loadDesktopDestination(this._activeDestination);
    this._render();
  }

  _scheduleComposerMessage() {
    if (!this._config?.capabilities?.includes("automation_proposals_v1")) return;
    const description = this.shadowRoot.getElementById("prompt-input")?.value?.trim() || "";
    const state = this._desktopFeatures.scheduled;
    this._clearDesktopFormDraft(state);
    state.scheduleContext = this._scheduleContext();
    state.editingAutomation = null;
    state.formDraft = { description };
    state.form = "schedule-description";
    this._selectDesktopDestination("scheduled");
    this.shadowRoot.querySelector('[data-desktop-field="description"]')?.focus();
  }

  _queueSettingsReload(state) {
    if (state.agentsReloadQueued || this._activeDestination !== "settings") return;
    state.agentsReloadQueued = true;
    queueMicrotask(() => {
      state.agentsReloadQueued = false;
      if (this._activeDestination === "settings") void this._loadDesktopDestination("settings", { force: true });
    });
  }

  async _loadDesktopDestination(destination, { force = false, refreshCapabilities = false } = {}) {
    const state = this._desktopFeatures[destination] || (this._desktopFeatures[destination] = createDesktopFeatureState());
    if ((state.loading && !force) || (!force && state.loaded)) return;
    const requestGeneration = destination === "settings" ? (state.agentsLoadGeneration || 0) + 1 : null;
    const requestProjectId = destination === "settings" ? (this._activeProject()?.project_id || null) : null;
    if (destination === "settings") {
      state.agentsLoadGeneration = requestGeneration;
      state.agentsRequestProjectId = requestProjectId;
    }
    const isCurrentSettingsRequest = () => destination !== "settings" || state.agentsLoadGeneration === requestGeneration;
    const hasMovedProjects = () => destination === "settings" && (this._activeProject()?.project_id || null) !== requestProjectId;
    state.loading = true; state.error = ""; this._renderDesktopSurface();
    try {
      if (destination === "scheduled") {
        state.data.automations = normalizeDesktopList(await this._callWS("list_automations")).map((item) => ({
          ...item,
          title: item.name || "Untitled automation",
          schedule: item.schedule,
          status: item.last_status || (item.enabled === false ? "paused" : "idle"),
        }));
      } else if (destination === "skills") {
        state.data.skills = normalizeSkillsResponse(await this._callWS("list_skills", this._desktopWorkspace()));
      } else if (destination === "plugins") {
        const workspace = this._desktopWorkspace();
        const catalogue = await this._callWS("list_plugins", workspace);
        state.data.plugins = normalizePluginsResponse(catalogue); state.data.marketplaces = normalizeMarketplacesResponse(catalogue);
      } else if (destination === "settings") {
        if (refreshCapabilities) {
          // Status refreshes the Integration's capability cache before config reads it.
          const status = await this._callWS("get_status");
          if (!isCurrentSettingsRequest()) return;
          this._mergeStatus(status);
          const config = await this._callWS("get_config");
          if (!isCurrentSettingsRequest()) return;
          this._config = config;
        }
        const projectId = requestProjectId;
        const globalAgentsCall = this._callWS("get_agents");
        const projectAgentsCall = projectId ? this._callWS("get_agents", { project_id: projectId }) : Promise.resolve(null);
        const [globalAgents, projectAgents] = await Promise.all([globalAgentsCall, projectAgentsCall]);
        if (!isCurrentSettingsRequest()) return;
        if (hasMovedProjects()) {
          state.loaded = false;
          this._queueSettingsReload(state);
          return;
        }
        state.agentsProjectId = projectId || null;
        state.data.agentsScopes = { global: globalAgents || {}, project: projectAgents || {} }; state.data.agents = state.data.agentsScopes[state.agentsScope || "project"];
        const capabilities = Array.isArray(this._config?.capabilities) ? this._config.capabilities : [];
        if (capabilities.includes("host_access_v1")) state.data.host_access = await this._callWS("host_access");
        else delete state.data.host_access;
        if (capabilities.includes("mcp_admin_v1")) {
          state.data.mcp_servers = normalizeDesktopList(await this._callWS("list_mcp"));
        } else {
          state.data.mcp_servers = [];
        }
        if (supportsCommunityMcp(capabilities) && !state.communityMcpBusy) {
          state.data.community_mcp = await this._readCommunityMcp();
          state.communityMcpAcknowledged = false;
        } else if (!supportsCommunityMcp(capabilities)) {
          delete state.data.community_mcp;
          state.communityMcpAcknowledged = false;
        }
        if (supportsHaMcpShortcut(capabilities) && !state.haMcpBusy) {
          const shortcut = await this._readHaMcpShortcut();
          if (!isCurrentSettingsRequest()) return;
          state.data.ha_mcp_shortcut = shortcut.status;
          state.haMcpError = shortcut.error;
        } else if (!supportsHaMcpShortcut(capabilities)) {
          delete state.data.ha_mcp_shortcut;
          state.haMcpAcknowledged = false;
          state.haMcpError = "";
        }
        if (capabilities.includes("mcp_stdio_v1")) {
          try {
            state.data.stdio_packages = normalizeDesktopList(await this._callWS("list_stdio_packages"));
            state.stdioError = "";
          } catch (error) {
            state.data.stdio_packages = [];
            state.stdioError = normalizeDesktopError(error);
          }
        } else {
          state.data.stdio_packages = [];
          state.stdioError = "";
        }
      }
      if (destination === "settings" && (!isCurrentSettingsRequest() || hasMovedProjects())) {
        if (isCurrentSettingsRequest()) {
          state.loaded = false;
          this._queueSettingsReload(state);
        }
        return;
      }
      state.loaded = true;
    } catch (error) {
      if (!isCurrentSettingsRequest()) return;
      if (hasMovedProjects()) {
        state.loaded = false;
        this._queueSettingsReload(state);
      } else {
        state.error = normalizeDesktopError(error);
      }
    } finally {
      if (isCurrentSettingsRequest()) {
        state.loading = false; this._renderDesktopSurface();
      }
    }
  }

  _desktopFormValues(target) {
    const form = target?.closest("form");
    if (!form) return {};
    return Object.fromEntries(Array.from(form.querySelectorAll("[data-desktop-field]")).map((field) => [field.dataset.desktopField, field.type === "checkbox" ? field.checked : field.value]));
  }

  _captureDesktopFormDraft(target) {
    const form = target.closest("form[data-desktop-form]");
    const field = target.dataset.desktopField;
    const state = this._desktopFeatures[this._activeDestination];
    if (!form || !field || !state?.form) return;
    state.formDraft = { ...(state.formDraft || {}), [field]: target.type === "checkbox" ? target.checked : target.value };
    if (form.dataset.desktopForm === "stdio" && field === "stdio_package") {
      state.formDraft.stdio_acknowledged = false;
      state.formDraft.stdio_reviewed_digest = "";
      this._renderDesktopSurface();
      return;
    }
    if (form.dataset.desktopForm === "stdio" && field === "stdio_acknowledged") {
      const selectedKey = form.querySelector('[data-desktop-field="stdio_package"]')?.value;
      const selected = state.data.stdio_packages?.find((item) => validStdioPackage(item) && `${item.package_id}:${item.revision}` === selectedKey);
      state.formDraft.stdio_reviewed_digest = target.checked ? selected?.digest || "" : "";
    }
    if (form.dataset.desktopForm === "schedule") state.createRequestId = null;
    if (form.dataset.desktopForm === "mcp" && ["local", "url", "auth_mode", "credential_action"].includes(field)) {
      state.formDraft.local_acknowledged = false;
      state.formDraft.auth_acknowledged = false;
      state.formDraft.endpoint_acknowledged = false;
      clearMcpSecrets(form);
      const authConsent = form.querySelector('[data-desktop-field="auth_acknowledged"]');
      if (authConsent) authConsent.checked = false;
      const consent = form.querySelector('[data-desktop-field="local_acknowledged"]');
      if (consent) consent.checked = false;
      const endpointConsent = form.querySelector('[data-desktop-field="endpoint_acknowledged"]');
      if (endpointConsent) endpointConsent.checked = false;
      if (["local", "auth_mode", "credential_action"].includes(field)) {
        this._renderDesktopSurface();
        return;
      }
    }
    if (form.dataset.desktopForm === "schedule") refreshScheduleForm(form);
    if (form.dataset.desktopForm === "schedule" && ["repeat", "date", "time", "weekday", "month_day", "interval_count", "interval_unit"].includes(field)) this._queueSchedulePreview(state, form);
    syncDesktopFeatureDrafts(this.shadowRoot.getElementById("desktop-feature-surface"), state);
  }

  _clearDesktopFormDraft(state) {
    if (state.automationEditPending) state.loading = false;
    state.automationEditPending = null;
    state.formDraft = {};
    state.formError = "";
    state.hostAccessGrant = null;
    state.hostUnattendedApproved = null;
    state.nextRuns = [];
    state.previewGeneration = (state.previewGeneration || 0) + 1;
    state.createRequestId = null;
    state.automationEditProposal = null;
    state.automationEditRefreshRequired = false;
  }

  _scheduleContext(editing = null) {
    const project = this._projects.find((item) => item.project_id === editing?.target?.project_id) || this._activeProject() || this._directProject();
    const thread = editing?.target?.kind === "continue_thread" ? this._threads.find((item) => item.thread_id === editing.target.thread_id) : this._activeThread;
    const mobileAvailable = Object.keys(this._hass?.services?.notify || {}).filter((name) => /^mobile_app_[a-z0-9_]{1,100}$/.test(name)).sort();
    const mobileTargets = [...new Set([...mobileAvailable, ...(editing?.notifications?.mobile_targets || [])])].filter((name) => /^mobile_app_[a-z0-9_]{1,100}$/.test(name)).sort();
    return { hostAccessSupported: this._config?.capabilities?.includes("host_access_v1") === true, notificationsSupported: this._config?.capabilities?.includes("automation_notifications_v1") === true, mobileAvailable, mobileTargets, projectId: project?.project_id || null, projectName: project?.kind === "direct" ? "" : project?.name || "", threadId: this._activeThread?.schedule_eligible === false ? null : this._activeThread?.thread_id || null, assistChatSelected: this._activeThread?.schedule_eligible === false, timezone: this._hass?.config?.time_zone || "UTC", models: this._modelRecords().map((record) => ({ ...record, thinking_levels: this._thinkingLevelsForModel(record.model) })), defaultModel: project?.default_model || this._defaultModel(), threadModel: thread?.model_override || thread?.effective_model || project?.default_model || this._defaultModel() };
  }

  _queueSchedulePreview(state, form) {
    if (!form || !this._config?.capabilities?.includes("automation_proposals_v1")) return;
    const generation = (state.previewGeneration || 0) + 1;
    state.previewGeneration = generation;
    const values = this._desktopFormValues(form.querySelector("[data-desktop-field]") || form);
    const timezone = state.scheduleContext?.timezone || this._hass?.config?.time_zone || "UTC";
    let schedule;
    try { schedule = buildSchedule(values, { timezone, editing: state.editingAutomation }); }
    catch (error) {
      state.nextRuns = [];
      form.querySelector(".schedule-next-runs").textContent = error.message;
      return;
    }
    form.querySelector(".schedule-next-runs").textContent = "Checking the next run times…";
    void this._callWS("preview_automation_schedule", { schedule }).then((result) => {
      if (generation !== state.previewGeneration || !["schedule", "schedule-edit"].includes(state.form)) return;
      const dates = Array.isArray(result?.next_runs) ? result.next_runs : [];
      state.nextRuns = dates.map((value) => new Intl.DateTimeFormat("en-GB", {
        timeZone: timezone, dateStyle: "medium", timeStyle: "short",
      }).format(new Date(value)));
      const preview = this.shadowRoot.querySelector(".schedule-next-runs");
      if (preview) preview.textContent = state.nextRuns.length ? `Next runs (${timezone}): ${state.nextRuns.join(" · ")}` : "No future runs.";
    }).catch(() => {
      if (generation !== state.previewGeneration) return;
      state.nextRuns = [];
      const preview = this.shadowRoot.querySelector(".schedule-next-runs");
      if (preview) preview.textContent = "Could not check the next run times. Check the App connection before creating this task.";
    });
  }

  async _submitScheduledTask(state, target, update) {
    const form = target?.closest("form");
    if (!form || !form.reportValidity() || state.loading) return;
    try {
      const context = {
        ...state.scheduleContext, editing: state.editingAutomation,
        hostAccessGrant: state.hostAccessGrant || state.editingAutomation?.host_access_grant,
        hostUnattendedApproved: state.hostUnattendedApproved ?? state.editingAutomation?.host_unattended_approved,
      };
      const values = this._desktopFormValues(target);
      const payload = update ? { automation_id: state.editingAutomation?.automation_id, ...buildAutomationUpdatePayload(values, context) } : buildAutomationPayload(values, context);
      if (!update && this._config?.capabilities?.includes("automation_proposals_v1")) payload.client_request_id = state.createRequestId ||= this._createRandomUuid().replaceAll("-", "");
      await this._desktopMutation(update ? "update_automation" : "create_automation", payload, state, { clearFormDraft: true });
      if (!state.form) state.createRequestId = null;
      if (state.form && state.error) { state.formError = state.error; state.error = ""; }
    } catch (error) { state.formError = normalizeDesktopError(error); }
  }

  _agentsDraftKey(scope, projectId = null) {
    return scope === "project" ? `project:${projectId || ""}` : "global";
  }

  _desktopWorkspace() {
    const project = this._activeProject();
    if (project?.root_path) return { workspace_path: project.root_path };
    if (this._activeThread?.workspace_path) return { workspace_path: this._activeThread.workspace_path };
    return { workspace_path: "." };
  }

  _desktopProjectSelector() {
    const project = this._activeProject();
    if (project?.project_id) return { project_id: project.project_id };
    return this._desktopWorkspace();
  }

  _externalHttpsUrl(url) {
    try {
      const parsed = new URL(String(url));
      return parsed.protocol === "https:" ? parsed.href : "";
    } catch {
      return "";
    }
  }

  async _handleDesktopAction(action, dataset = {}, target, { confirmed = false } = {}) {
    if (action === "review-host-access") return this._openHostAccess("settings", target);
    if (action === "use-host-access") return this._openHostAccess("current-chat", target);
    if (action === "revoke-host-access") {
      try {
        await this._callWS("revoke_host_access");
        await this._loadDesktopDestination("settings", { force: true });
      } catch (error) { this._setError(normalizeDesktopError(error)); }
      return;
    }
    const destination = this._activeDestination;
    const state = this._desktopFeatures[destination];
    if (!state) return;
    if (action === "community-mcp-connect") {
      if (destination !== "settings") return;
      return this._connectCommunityMcp(state);
    }
    if (action === "toggle-home-mcp") {
      if (destination !== "settings" || !["native", "community"].includes(dataset.kind)) return;
      return this._toggleHomeMcp(dataset.kind, dataset.enabled === "true", state);
    }
    if (["ha-mcp-connect", "ha-mcp-refresh", "ha-mcp-disconnect"].includes(action)) {
      if (destination !== "settings") return;
      return this._haMcpShortcutMutation(action.slice(7), state);
    }
    if (["save-agents", "delete-agents"].includes(action)) {
      const renderedScope = this.shadowRoot.querySelector('[data-desktop-field="agents_scope"]')?.value;
      const scope = dataset.agentsScope || renderedScope || state.agentsScope || "";
      const renderedProjectId = this.shadowRoot.querySelector('[data-desktop-field="agents_scope"]')?.dataset.agentsProjectId || this.shadowRoot.querySelector('[data-desktop-field="agents_content"]')?.dataset.agentsProjectId || state.agentsProjectId;
      const projectId = dataset.projectId || renderedProjectId || this._activeProject()?.project_id;
      if (scope === "project" && !projectId) {
        state.error = "Select a workspace project before changing project instructions.";
        state.notice = "";
        state.confirmAction = null;
        this._renderDesktopSurface();
        return;
      }
      if (!["global", "project"].includes(scope)) {
        state.error = "Choose an instruction scope before saving changes.";
        state.notice = "";
        state.confirmAction = null;
        this._renderDesktopSurface();
        return;
      }
      dataset = { ...dataset, agentsScope: scope };
      if (scope === "project") dataset.projectId = projectId;
      dataset.agentsDraftKey = this._agentsDraftKey(scope, projectId);
    }
    const destructive = new Set(["delete-automation", "delete-skill", "uninstall-plugin", "remove-marketplace", "remove-mcp", "remove-mcp-credential", "rollback-stdio", "delete-agents"]);
    if (action === "confirm-desktop") { const pending = state.confirmAction; state.confirmAction = null; if (pending) return this._handleDesktopAction(pending.action, pending.dataset, target, { confirmed: true }); }
    if (action === "cancel-desktop-confirm") { state.confirmAction = null; this._renderDesktopSurface(); return; }
    if (action === "rollback-stdio" && !confirmed) {
      const reviewed = state.data.mcp_servers?.find((row) => row.name === dataset.id && row.transport === "stdio");
      if (!reviewed || reviewed.enabled !== false || !reviewed.rollback_available) return;
      dataset = { ...dataset, expectedRevision: reviewed.revision };
    }
    if (destructive.has(action) && !confirmed) { state.confirmAction = { action, dataset: { ...dataset } }; this._renderDesktopSurface(); return; }
    if (action === "retry-desktop" || action === "refresh-settings-capabilities") return this._loadDesktopDestination(destination, { force: true, refreshCapabilities: destination === "settings" });
    if (["open-schedule-description", "review-schedule-description"].includes(action) && !this._config?.capabilities?.includes("automation_proposals_v1")) return;
    if (["describe-automation-edit", "refresh-automation-edit", "review-automation-edit", "revise-automation-edit", "save-automation-edit"].includes(action) && !this._config?.capabilities?.includes("automation_text_edits_v1")) return;
    let automationEditOpened = false;
    if (action === "open-schedule-description") { this._clearDesktopFormDraft(state); state.editingAutomation = null; state.scheduleContext = this._scheduleContext(); state.form = "schedule-description"; }
    else if (["describe-automation-edit", "refresh-automation-edit"].includes(action)) {
      if (state.loading) return;
      const request = {};
      const generation = state.previewGeneration;
      const sourceForm = state.form;
      state.automationEditPending = request;
      const ownsRequest = () => state.automationEditPending === request && state.previewGeneration === generation && state.form === sourceForm && this._activeDestination === "scheduled" && this._config?.capabilities?.includes("automation_text_edits_v1");
      try {
        state.loading = true; this._renderDesktopSurface();
        const automation = await this._callWS("get_automation", { automation_id: dataset.id });
        if (!ownsRequest()) return;
        if (automation?.automation_id !== dataset.id || !Number.isSafeInteger(automation.revision) || automation.revision < 1) throw new Error("Could not verify this scheduled task. Refresh the task list before trying again.");
        const description = action === "refresh-automation-edit" && state.editingAutomation?.automation_id === dataset.id ? state.formDraft.edit_description : "";
        this._clearDesktopFormDraft(state);
        state.formDraft = { edit_description: description || "" };
        state.editingAutomation = automation;
        state.form = "automation-edit-description";
        automationEditOpened = true;
      } catch (error) { if (ownsRequest()) state.error = normalizeDesktopError(error); }
      finally { if (state.automationEditPending === request) { state.automationEditPending = null; state.loading = false; } }
    }
    else if (action === "review-automation-edit") {
      const form = target?.closest("form");
      if (state.form !== "automation-edit-description" || state.loading || state.automationEditRefreshRequired || !form?.reportValidity()) return;
      try {
        const description = form.querySelector('[name="edit_description"]')?.value || "";
        state.automationEditProposal = proposeAutomationEditDescription(description);
        state.formDraft = { edit_description: description };
        state.formError = "";
      } catch (error) { state.formError = normalizeDesktopError(error); }
    }
    else if (action === "revise-automation-edit") { state.automationEditProposal = null; state.formError = ""; }
    else if (action === "save-automation-edit") await this._saveDescribedAutomationEdit(state);
    else if (action === "review-schedule-description") {
      const form = target?.closest("form");
      if (!form?.reportValidity()) return;
      try {
        const description = form.querySelector('[name="description"]')?.value || "";
        state.scheduleContext = this._scheduleContext();
        state.formDraft = proposeScheduleDescription(description, { timezone: state.scheduleContext.timezone });
        if (state.formDraft.target_kind === "continue_thread" && state.scheduleContext.assistChatSelected) throw new Error("Assist conversations cannot run scheduled tasks. Choose a regular chat or schedule a new chat.");
        state.formError = "";
        state.form = "schedule";
        this._renderDesktopSurface();
        this._queueSchedulePreview(state, this.shadowRoot.querySelector(".schedule-editor"));
        return;
      } catch (error) { state.formError = normalizeDesktopError(error); }
    }
    else if (action === "open-schedule-form") { this._clearDesktopFormDraft(state); state.editingAutomation = null; state.scheduleContext = this._scheduleContext(); state.formDraft = scheduleFormValues({}, state.scheduleContext.timezone); state.form = "schedule"; }
    else if (action === "open-skill-form") { this._clearDesktopFormDraft(state); state.form = "skill"; }
    else if (action === "open-marketplace-form") { this._clearDesktopFormDraft(state); state.form = "marketplace"; }
    else if (action === "open-mcp-form") { this._clearDesktopFormDraft(state); state.form = "mcp-choice"; }
    else if (action === "open-stdio-form") {
      if (!this._config?.capabilities?.includes("mcp_stdio_v1")) return;
      this._clearDesktopFormDraft(state); state.stdioEditing = null; state.form = "stdio-add";
    }
    else if (action === "open-stdio-update") {
      if (!this._config?.capabilities?.includes("mcp_stdio_v1")) return;
      const server = state.data.mcp_servers?.find((row) => row.name === dataset.id && row.transport === "stdio");
      if (!server || server.enabled !== false) return;
      this._clearDesktopFormDraft(state); state.stdioEditing = server; state.form = "stdio-update";
    }
    else if (action === "toggle-stdio-details") {
      const server = state.data.mcp_servers?.find((row) => row.name === dataset.id && row.transport === "stdio");
      if (!server) return;
      state.expandedStdioServer = state.expandedStdioServer === server.name ? null : server.name;
    }
    else if (["choose-ha-mcp", "choose-custom-mcp"].includes(action)) {
      this._clearDesktopFormDraft(state);
      state.form = action === "choose-ha-mcp" ? "mcp-ha" : "mcp";
      if (state.form === "mcp-ha") state.formDraft = { name: "home-assistant" };
    }
    else if (action === "select-settings-tab") state.settingsTab = dataset.tab || "general";
    else if (action === "close-form") { this._clearDesktopFormDraft(state); state.editingAutomation = null; state.stdioEditing = null; state.form = null; }
    else if (action === "submit-schedule") await this._submitScheduledTask(state, target, false);
    else if (action === "submit-schedule-update") await this._submitScheduledTask(state, target, true);
    else if (action === "submit-skill") await this._desktopMutation("create_skill", { ...this._desktopProjectSelector(), ...this._desktopFormValues(target) }, state, { clearFormDraft: true });
    else if (action === "submit-marketplace") {
      const values = this._desktopFormValues(target);
      const source = String(values.source || "");
      if (!source.startsWith("https://")) { state.error = "Marketplace source must use HTTPS."; }
      else await this._desktopMutation("add_marketplace", { source, ref_name: values.ref_name || null, sparse_paths: String(values.sparse_paths || "").split(",").map((item) => item.trim()).filter(Boolean) }, state, { clearFormDraft: true });
    }
    else if (action === "submit-mcp") {
      if (!this._config?.capabilities?.includes("mcp_admin_v1")) return;
      const form = target?.closest("form");
      if (!form?.reportValidity() || state.loading) return;
      const guided = state.form === "mcp-ha";
      state.formError = "";
      const payload = this._desktopFormValues(target);
      if (this._config?.capabilities?.includes("mcp_tool_permissions_v1")) payload.require_tool_selection = true;
      const authentication = readMcpCredential(form);
      delete payload.auth_mode;
      if (payload.local) {
        if (!this._config?.capabilities?.includes("mcp_local_v1") || payload.local_acknowledged !== true) return;
        delete payload.oauth_client_id;
        delete payload.oauth_resource;
      } else {
        delete payload.local;
        delete payload.local_acknowledged;
      }
      for (const key of ["oauth_client_id", "oauth_resource"]) {
        if (!String(payload[key] || "").trim()) delete payload[key];
      }
      if (authentication) {
        delete payload.oauth_client_id; delete payload.oauth_resource;
      } else delete payload.auth_acknowledged;
      const saved = authentication
        ? await this._mcpCredentialMutation({ operation: "create", ...payload, authentication }, state, form)
        : await this._desktopMutation("add_mcp", payload, state, { clearFormDraft: true });
      if (!saved && state.error) { state.formError = state.error; state.error = ""; }
      else if (saved && guided) state.notice = this._config?.capabilities?.includes("mcp_tool_permissions_v1")
        ? "Home Assistant server added. Complete Sign in if requested, then choose allowed tools before asking Codex to use it."
        : "Home Assistant server added. Complete Sign in if requested, refresh server status, then start a new chat and ask Codex to describe an entity without changing it.";
    }
    else if (["submit-stdio-add", "submit-stdio-update"].includes(action)) {
      if (!this._config?.capabilities?.includes("mcp_stdio_v1") || state.loading) return;
      const form = target?.closest("form");
      if (!form?.reportValidity()) return;
      const values = this._desktopFormValues(target);
      const packages = Array.isArray(state.data.stdio_packages) ? state.data.stdio_packages : [];
      const selected = packages.find((item) => validStdioPackage(item) && `${item.package_id}:${item.revision}` === values.stdio_package);
      if (!selected || values.stdio_acknowledged !== true || state.formDraft?.stdio_reviewed_digest !== selected.digest) { state.formError = "Review the current verified package and confirm its access limits before continuing."; return; }
      if (action === "submit-stdio-add") {
        const name = String(values.stdio_name || "").trim();
        if (!/^[a-z][a-z0-9_-]{0,63}$/u.test(name)) { state.formError = "Use a lower-case server name with letters, numbers, underscores or hyphens."; return; }
        const saved = await this._desktopMutation("add_stdio_mcp", { name, package_id: selected.package_id, revision: selected.revision, acknowledged: true }, state, { clearFormDraft: true });
        if (saved) state.notice = "Isolated server added in a paused state. Choose allowed tools, then resume it when ready.";
      } else {
        const server = state.stdioEditing;
        if (!server || server.enabled !== false || server.package_id !== selected.package_id || server.package_revision === selected.revision) return;
        const saved = await this._desktopMutation("update_stdio_mcp", { name: server.name, revision: selected.revision, expected_revision: server.revision, acknowledged: true }, state, { clearFormDraft: true });
        if (saved) { state.stdioEditing = null; state.notice = "Package update staged. The server remains paused until you review its tools and resume it."; }
      }
    }
    else if (action === "rollback-stdio") {
      if (!this._config?.capabilities?.includes("mcp_stdio_v1")) return;
      const server = state.data.mcp_servers?.find((row) => row.name === dataset.id && row.transport === "stdio");
      if (!server || server.enabled !== false || !server.rollback_available) return;
      const saved = await this._desktopMutation("rollback_stdio_mcp", { name: server.name, expected_revision: dataset.expectedRevision }, state);
      if (saved) state.notice = "The previous packaged revision was restored. Review its tools before resuming.";
    }
    else if (["pause-mcp", "resume-mcp", "edit-mcp-connection"].includes(action)) {
      const server = state.data.mcp_servers?.find((row) => row.name === dataset.id);
      if (!server || !this._config?.capabilities?.includes("mcp_management_v1")) return;
      if (action === "edit-mcp-connection") {
        if (server.enabled !== false) return;
        this._clearDesktopFormDraft(state); state.editingMcp = server; state.form = "mcp-edit";
      } else {
        await this._mcpConnectionMutation({ operation: "state", name: server.name, revision: server.revision, enabled: action === "resume-mcp" }, state);
      }
    }
    else if (action === "edit-mcp-tools") {
      const server = state.data.mcp_servers?.find((row) => row.name === dataset.id);
      if (!server || !this._config?.capabilities?.includes("mcp_tool_permissions_v1") || state.loading) return;
      state.loading = true; state.formError = ""; state.error = "";
      try {
        const inventory = await this._callWS("list_mcp_tools", { name: server.name });
        state.mcpToolInventory = server.transport === "stdio"
          ? { ...inventory, endpoint: "Isolated App worker" }
          : inventory;
        state.mcpToolDraft = null;
        state.mcpToolSelectionMode = null;
        state.form = "mcp-tools";
      } catch (error) { state.error = normalizeDesktopError(error); }
      finally { state.loading = false; }
    }
    else if (action === "submit-mcp-tools") {
      if (!this._config?.capabilities?.includes("mcp_tool_permissions_v1") || state.loading) return;
      const inventory = state.mcpToolInventory;
      const form = target?.closest("form");
      if (!inventory?.catalogue_available || !form) return;
      const enabled_tools = [...form.querySelectorAll("[data-mcp-tool]:checked")].map((input) => input.dataset.mcpTool);
      state.loading = true; state.formError = ""; state.error = "";
      try {
        const approval = !enabled_tools.length && inventory.tool_approval_mode === "approve"
          && this._config?.capabilities?.includes("mcp_tool_approval_v1") ? { approval_mode: "auto" } : {};
        await this._callWS("set_mcp_tools", { name: inventory.server, enabled_tools,
          revision: inventory.revision, catalogue_revision: inventory.catalogue_revision, ...approval });
        state.form = null; state.mcpToolInventory = null; state.mcpToolDraft = null; state.mcpToolSelectionMode = null;
        state.notice = "Allowed tools saved. The policy applies to subsequent turns in chats and scheduled tasks; newly discovered tools stay blocked.";
        state.loaded = false;
        await this._loadDesktopDestination("settings", { force: true });
      } catch (error) { state.formError = normalizeDesktopError(error); }
      finally { state.loading = false; }
    }
    else if (action === "submit-mcp-connection") {
      const form = target?.closest("form");
      if (!form?.reportValidity() || state.loading) return;
      const values = this._desktopFormValues(target);
      await this._mcpConnectionMutation({ operation: "edit", name: state.editingMcp?.name,
        revision: state.editingMcp?.revision, url: values.url, endpoint_acknowledged: values.endpoint_acknowledged,
        credential_action: values.credential_action, authentication: values.credential_action === "replace" ? readMcpCredential(form) : null }, state, form);
    }
    else if (action === "edit-mcp-credential") {
      const server = state.data.mcp_servers?.find((row) => row.name === dataset.id);
      if (!server || !this._config?.capabilities?.includes("mcp_credentials_v1")) return;
      this._clearDesktopFormDraft(state); state.editingMcp = server;
      state.formDraft = { auth_mode: server.auth }; state.form = "mcp-credential";
    }
    else if (action === "submit-mcp-credential") {
      const form = target?.closest("form");
      if (!form?.reportValidity() || state.loading) return;
      await this._mcpCredentialMutation({ operation: "replace", name: state.editingMcp?.name,
        authentication: readMcpCredential(form), auth_acknowledged: this._desktopFormValues(target).auth_acknowledged }, state, form);
    }
    else if (action === "remove-mcp-credential") await this._mcpCredentialMutation({ operation: "remove", name: dataset.id }, state);
    else if (action === "run-automation") await this._desktopMutation("run_automation", { automation_id: dataset.id }, state);
    else if (action === "pause-automation") await this._desktopMutation("pause_automation", { automation_id: dataset.id, expected_revision: Number(dataset.revision) }, state);
    else if (action === "resume-automation") await this._desktopMutation("resume_automation", { automation_id: dataset.id, expected_revision: Number(dataset.revision) }, state);
    else if (action === "update-automation") {
      try {
        state.loading = true; this._renderDesktopSurface();
        const automation = await this._callWS("get_automation", { automation_id: dataset.id });
        this._clearDesktopFormDraft(state);
        state.editingAutomation = automation;
        state.scheduleContext = this._scheduleContext(automation);
        state.formDraft = scheduleFormValues(automation, state.scheduleContext.timezone);
        state.form = "schedule-edit";
      } catch (error) { state.error = normalizeDesktopError(error); }
      finally { state.loading = false; }
    }
    else if (action === "list-automation-runs") {
      try {
        state.data.runs = normalizeDesktopList(await this._callWS("list_automation_runs", { automation_id: dataset.id }));
        // Reading history also refreshes the definition changed by HA's scheduler.
        // The existing destination refresh preserves an open form and its draft.
        await this._loadDesktopDestination("scheduled", { force: true });
        state.notice = `${state.data.runs.length} run${state.data.runs.length === 1 ? "" : "s"} loaded.`;
      } catch (error) { state.error = normalizeDesktopError(error); }
    }
    else if (action === "delete-automation") await this._desktopMutation("delete_automation", { automation_id: dataset.id, expected_revision: Number(dataset.revision) }, state);
    else if (action === "toggle-skill") await this._desktopMutation("set_skill", { ...this._desktopWorkspace(), name: dataset.id, enabled: dataset.enabled !== "false" }, state);
    else if (action === "delete-skill") await this._desktopMutation("delete_skill", { ...this._desktopProjectSelector(), name: dataset.id }, state);
    else if (action === "install-plugin") await this._desktopMutation("install_plugin", { plugin_name: dataset.name || dataset.id, marketplace_name: dataset.marketplace }, state);
    else if (action === "uninstall-plugin") await this._desktopMutation("uninstall_plugin", { plugin_id: dataset.id }, state);
    else if (action === "remove-marketplace") await this._desktopMutation("remove_marketplace", { marketplace_name: dataset.id }, state);
    else if (action === "upgrade-marketplace") await this._desktopMutation("upgrade_marketplace", { marketplace_name: dataset.id }, state);
    else if (action === "remove-mcp") await this._desktopMutation("remove_mcp", { name: dataset.id }, state);
    else if (action === "login-mcp") {
      let popup = null;
      try {
        popup = window.open("about:blank", "_blank");
        if (!popup) throw new Error("Allow pop-ups to continue OAuth sign-in.");
        popup.opener = null;
        const result = await this._callWS("login_mcp", { name: dataset.id });
        const authorizationUrl = this._externalHttpsUrl(result?.authorization_url);
        if (!authorizationUrl) throw new Error("OAuth sign-in requires a valid HTTPS authorization URL.");
        popup.location.replace(authorizationUrl);
        state.notice = "OAuth sign-in started.";
        state.error = "";
      } catch (error) {
        try { popup?.close(); } catch { /* the popup may already be unavailable */ }
        state.error = normalizeDesktopError(error);
      }
    } else if (action === "save-agents") {
      const payload = { content: this.shadowRoot.querySelector('[data-desktop-field="agents_content"]')?.value || "" };
      if (dataset.agentsScope === "project") payload.project_id = dataset.projectId;
      const mutationSucceeded = await this._desktopMutation("update_agents", payload, state);
      if (mutationSucceeded) {
        const drafts = { ...(state.agentsDrafts || {}) };
        delete drafts[dataset.agentsDraftKey || this._agentsDraftKey(dataset.agentsScope, dataset.projectId)];
        state.agentsDrafts = drafts;
      }
    }
    else if (action === "delete-agents") {
      const payload = {};
      if (dataset.agentsScope === "project") payload.project_id = dataset.projectId;
      const mutationSucceeded = await this._desktopMutation("delete_agents", payload, state);
      if (mutationSucceeded) {
        const drafts = { ...(state.agentsDrafts || {}) };
        delete drafts[dataset.agentsDraftKey || this._agentsDraftKey(dataset.agentsScope, dataset.projectId)];
        state.agentsDrafts = drafts;
      }
    }
    this._renderDesktopSurface();
    if (["open-schedule-form", "update-automation"].includes(action) && ["schedule", "schedule-edit"].includes(state.form)) {
      this._queueSchedulePreview(state, this.shadowRoot.querySelector(".schedule-editor"));
    }
    if (action === "open-mcp-form") this.shadowRoot.querySelector('[data-desktop-action="choose-ha-mcp"]')?.focus();
    if (["choose-ha-mcp", "choose-custom-mcp"].includes(action)) this.shadowRoot.querySelector('[data-desktop-field="name"]')?.focus();
    if (state.form === "automation-edit-description" && this._activeDestination === "scheduled") {
      if (automationEditOpened || action === "revise-automation-edit" || (action === "review-automation-edit" && !state.automationEditProposal)) this.shadowRoot.querySelector('[name="edit_description"]')?.focus();
      if (action === "review-automation-edit" && state.automationEditProposal) this.shadowRoot.querySelector('[data-desktop-form="automation-edit-description"] h3')?.focus();
      if (action === "save-automation-edit" && state.automationEditRefreshRequired) this.shadowRoot.querySelector('[data-desktop-action="refresh-automation-edit"]')?.focus();
    }
  }

  async _saveDescribedAutomationEdit(state) {
    if (!this._config?.capabilities?.includes("automation_text_edits_v1") || state.form !== "automation-edit-description" || state.loading || state.automationEditRefreshRequired) return;
    const editing = state.editingAutomation;
    const fields = Object.entries(state.automationEditProposal || {});
    if (!editing || fields.length !== 1 || !["name", "prompt"].includes(fields[0][0]) || typeof fields[0][1] !== "string") return;
    const request = {};
    const generation = state.previewGeneration;
    state.automationEditPending = request;
    const ownsRequest = () => state.automationEditPending === request && state.previewGeneration === generation && this._activeDestination === "scheduled" && state.form === "automation-edit-description" && this._config?.capabilities?.includes("automation_text_edits_v1");
    try {
      state.loading = true; state.formError = ""; this._renderDesktopSurface();
      const current = await this._callWS("get_automation", { automation_id: editing.automation_id });
      if (!ownsRequest()) return;
      if (current?.automation_id !== editing.automation_id || current.revision !== editing.revision) throw new Error("This task changed. Refresh task to review your request against its current details.");
      const [field, value] = fields[0];
      if (current[field] === value) {
        this._clearDesktopFormDraft(state); state.form = null; state.editingAutomation = null;
        state.notice = "This value is already saved."; state.loaded = false;
        await this._loadDesktopDestination("scheduled", { force: true });
        return;
      }
      // Omitted fields retain their exact saved timing, target and grants.
      await this._callWS("update_automation", {
        automation_id: editing.automation_id, expected_revision: editing.revision, [field]: value,
      });
      state.loaded = false;
      if (!ownsRequest()) return;
      this._clearDesktopFormDraft(state); state.form = null; state.editingAutomation = null;
      state.notice = "Saved.";
      await this._loadDesktopDestination("scheduled", { force: true });
    } catch (error) {
      if (ownsRequest()) {
        state.automationEditRefreshRequired = true;
        state.formError = `Could not confirm this save. Refresh task before reviewing the change again. ${normalizeDesktopError(error)}`;
        state.error = "";
      }
    } finally { if (state.automationEditPending === request) { state.automationEditPending = null; state.loading = false; } }
  }

  async _desktopMutation(action, payload, state, { clearFormDraft = false } = {}) {
    const destination = this._activeDestination;
    let mutationSucceeded = false;
    state.loading = true; state.error = ""; this._renderDesktopSurface();
    try {
      await this._callWS(action, payload);
      mutationSucceeded = true;
      if (clearFormDraft) this._clearDesktopFormDraft(state);
      state.notice = "Saved.";
      state.form = null;
      state.editingAutomation = null;
      state.loaded = false;
      await this._loadDesktopDestination(destination, { force: true });
    }
    catch (error) { state.error = normalizeDesktopError(error); }
    finally { state.loading = false; }
    return mutationSucceeded;
  }

  async _readCommunityMcp() {
    try {
      const response = await this._fetchHaApi("/api/codex_bridge/mcp/community", {
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30000),
      });
      return normalizeCommunityMcp(await response.json());
    } catch { return null; }
  }

  async _connectCommunityMcp(state) {
    const status = normalizeCommunityMcp(state.data.community_mcp);
    if (!supportsCommunityMcp(this._config?.capabilities) || state.loading || state.communityMcpBusy
      || status?.state !== "not_connected" || !status.consent_revision
      || this.shadowRoot.querySelector("[data-community-mcp-acknowledged]")?.checked !== true) return false;
    state.communityMcpBusy = true; state.communityMcpAcknowledged = false; state.communityMcpError = "";
    this._renderDesktopSurface();
    try {
      const response = await this._fetchHaApi("/api/codex_bridge/mcp/community", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acknowledged: true, consent_revision: status.consent_revision }),
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(250000),
      });
      const result = normalizeCommunityMcp(await response.json().catch(() => null));
      if (!response.ok || !result || !["configured", "paused"].includes(result.state)) {
        state.communityMcpError = result?.state || "unknown";
        if (result?.state === "restart_required") {
          state.data.community_mcp = result;
          state.communityMcpError = "";
        }
        return false;
      }
      state.data.community_mcp = result;
      state.notice = result.reused ? "Existing HA-MCP connection reused. Its pause state and allowed tools are preserved."
        : "Installed HA-MCP connected with no tools allowed. Choose allowed tools before using it in a chat.";
      state.communityMcpBusy = false;
      await this._loadDesktopDestination("settings", { force: true });
      return true;
    } catch {
      state.communityMcpError = "unknown";
      return false;
    } finally { state.communityMcpBusy = false; this._renderDesktopSurface(); }
  }

  async _setHomeMcpServerState(name, revision, enabled) {
    const token = this._accessToken();
    if (!token) throw new Error("Sign in to Home Assistant first.");
    const response = await this._fetchHaApi("/api/codex_bridge/mcp/connections", {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "state", name, revision, enabled }),
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(250000),
    });
    if (!response.ok) throw new Error("The Home Assistant connection changed. Refresh its status before trying again.");
  }

  async _toggleHomeMcp(kind, enabled, state) {
    const capabilities = this._config?.capabilities || [];
    if (!capabilities.includes("mcp_tool_approval_v1") || !capabilities.includes("mcp_management_v1")
      || state.loading || state.haMcpBusy || state.communityMcpBusy) return false;
    state.loading = true; state.error = ""; state.notice = ""; this._renderDesktopSurface();
    try {
      const shortcut = kind === "native" ? normalizeHaMcpShortcut(state.data.ha_mcp_shortcut)
        : normalizeCommunityMcp(state.data.community_mcp);
      if (!shortcut) throw new Error("Refresh Home Assistant connection options first.");
      let name = shortcut.server_name;
      let server = state.data.mcp_servers?.find((row) => row.name === name);
      if (!enabled) {
        if (server?.enabled === true) await this._setHomeMcpServerState(name, server.revision, false);
        state.notice = "Home Assistant tools are off. Your tool choices are saved.";
      } else {
        if (!name) {
          let response;
          if (kind === "native") {
            if (!["not_connected", "reauthorise"].includes(shortcut.state)) throw new Error("Home Assistant authorisation needs attention. Refresh its status.");
            response = await this._fetchHaApi("/api/codex_bridge/mcp/home_assistant", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ operation: "connect", acknowledged: true }),
              cache: "no-store", redirect: "error", signal: AbortSignal.timeout(250000),
            });
            const result = response.ok ? normalizeHaMcpShortcut(await response.json()) : null;
            name = result?.server_name;
          } else {
            if (shortcut.state !== "not_connected" || !shortcut.consent_revision) throw new Error("Refresh the community connection first.");
            response = await this._fetchHaApi("/api/codex_bridge/mcp/community", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ acknowledged: true, consent_revision: shortcut.consent_revision }),
              cache: "no-store", redirect: "error", signal: AbortSignal.timeout(250000),
            });
            const result = response.ok ? normalizeCommunityMcp(await response.json()) : null;
            name = result?.server_name;
          }
          if (!response.ok || !name) throw new Error("Home Assistant could not connect. Refresh connection options before trying again.");
        }
        server = normalizeDesktopList(await this._callWS("list_mcp")).find((row) => row.name === name);
        if (!server) throw new Error("The Home Assistant connection could not be confirmed. Refresh its status.");
        if (server.enabled === true && server.tool_policy === "all") {
          await this._setHomeMcpServerState(name, server.revision, false);
          server = normalizeDesktopList(await this._callWS("list_mcp")).find((row) => row.name === name);
          if (!server || server.enabled !== false) throw new Error("The unrestricted connection did not pause. Refresh its status.");
        }
        if (server.enabled === false) {
          if (server.tool_policy === "all") {
            await this._callWS("lock_down_mcp_tools", { name, revision: server.revision });
            server = normalizeDesktopList(await this._callWS("list_mcp")).find((row) => row.name === name);
          }
          if (!server || server.enabled !== false || server.tool_policy !== "selected") {
            throw new Error("The paused connection could not be secured. Refresh its status.");
          }
          await this._setHomeMcpServerState(name, server.revision, true);
          server = normalizeDesktopList(await this._callWS("list_mcp")).find((row) => row.name === name);
          if (!server?.enabled) throw new Error("The Home Assistant connection did not start. Refresh its status.");
        }
        if (server.tool_policy !== "selected") throw new Error("The Home Assistant tools are not limited to a selected list.");
        const inventory = await this._callWS("list_mcp_tools", { name });
        if (!inventory?.catalogue_available || inventory.catalogue_truncated || !Array.isArray(inventory.tools)
          || !inventory.tools.length || !Array.isArray(inventory.enabled_tools)) {
          throw new Error("The Home Assistant tool list is incomplete. Refresh server status and try again.");
        }
        const enabled_tools = inventory.enabled_tools.length ? inventory.enabled_tools
          : inventory.tools.map((tool) => tool.name);
        await this._callWS("set_mcp_tools", { name, enabled_tools,
          revision: inventory.revision, catalogue_revision: inventory.catalogue_revision,
          approval_mode: "approve" });
        state.notice = `Home Assistant tools are on. ${enabled_tools.length} current tools can run without another approval prompt. New tools stay off.`;
      }
      state.loaded = false;
      await this._loadDesktopDestination("settings", { force: true });
      return true;
    } catch {
      state.error = "Could not confirm the Home Assistant setting. The connection may have been paused for safety. Refresh its status before trying again.";
      state.loaded = false;
      await this._loadDesktopDestination("settings", { force: true });
      return false;
    } finally { state.loading = false; this._renderDesktopSurface(); }
  }

  async _readHaMcpShortcut() {
    try {
      const response = await this._fetchHaApi("/api/codex_bridge/mcp/home_assistant", {
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30000),
      });
      const status = response.ok ? normalizeHaMcpShortcut(await response.json()) : null;
      return { status, error: status ? "" : "unknown" };
    } catch { return { status: null, error: "unknown" }; }
  }

  async _haMcpShortcutMutation(operation, state) {
    if (!supportsHaMcpShortcut(this._config?.capabilities) || state.loading || state.haMcpBusy) return false;
    if (!["connect", "disconnect", "refresh"].includes(operation)) return false;
    if (operation === "connect" && this.shadowRoot.querySelector("[data-ha-mcp-acknowledged]")?.checked !== true) return false;
    state.haMcpBusy = true; state.haMcpError = ""; state.haMcpAcknowledged = false; state.notice = "";
    this._renderDesktopSurface();
    const payload = operation === "connect" ? { operation, acknowledged: true } : { operation };
    try {
      // This mutation is sent once. An uncertain result requires a status read.
      const response = await this._fetchHaApi("/api/codex_bridge/mcp/home_assistant", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(250000),
      });
      const result = await response.json().catch(() => null);
      const status = response.ok ? normalizeHaMcpShortcut(result) : null;
      if (!status) {
        state.haMcpError = ["unavailable", "retry", "reauthorise", "cleanup_pending", "invalid_journal"].includes(result?.code) ? result.code : "unknown";
        return false;
      }
      state.data.ha_mcp_shortcut = status;
      state.notice = operation === "disconnect" ? "Home authorisation revoked. Unrelated MCP servers and their permissions are unchanged."
        : operation === "connect" ? "Home Assistant connected with no tools allowed. Choose the permitted tools before use."
        : "Existing Home Assistant authorisation refreshed. Its paused state and allowed tools are preserved.";
      if (status.state === "cleanup_pending") state.notice = "Home authorisation revoked. Server cleanup is pending; retry when Codex is idle.";
      else if (["retry", "reauthorise", "unavailable"].includes(status.state)) { state.notice = ""; state.haMcpError = status.state; }
      state.haMcpBusy = false;
      await this._loadDesktopDestination("settings", { force: true });
      return true;
    } catch {
      state.haMcpError = "unknown";
      return false;
    } finally {
      state.haMcpBusy = false;
      this._renderDesktopSurface();
    }
  }

  async _mcpCredentialMutation(payload, state, form) {
    if (!this._config?.capabilities?.includes("mcp_credentials_v1") || state.loading) return false;
    clearMcpSecrets(form);
    if (state.formDraft) state.formDraft.auth_acknowledged = false;
    state.loading = true; state.error = ""; state.formError = ""; this._renderDesktopSurface();
    try {
      const token = this._accessToken();
      if (!token) throw new Error("Sign in to Home Assistant");
      const response = await this._fetchHaApi("/api/codex_bridge/mcp/credentials", {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(120000),
      });
      if (!response.ok) throw new Error("Credential operation failed");
      this._clearDesktopFormDraft(state); state.form = null; state.editingMcp = null;
      state.notice = payload.operation === "remove" ? "Credential removed. This connection is blocked until you set a new credential. Revoke the old token at its provider if needed." : "Credential saved. Refresh server status to check authentication.";
      state.loaded = false;
      await this._loadDesktopDestination("settings", { force: true });
      return true;
    } catch {
      state.formError = "Could not save the credential change. Check the server settings and connection, then re-enter the credential if needed.";
      state.error = state.form ? "" : state.formError;
      return false;
    } finally {
      payload.authentication = null;
      state.loading = false;
      this._renderDesktopSurface();
    }
  }

  async _mcpConnectionMutation(payload, state, form) {
    if (!this._config?.capabilities?.includes("mcp_management_v1") || state.loading) return false;
    clearMcpSecrets(form);
    if (state.formDraft) { state.formDraft.url = ""; state.formDraft.endpoint_acknowledged = false; state.formDraft.auth_acknowledged = false; }
    state.loading = true; state.error = ""; state.formError = ""; this._renderDesktopSurface();
    let message = "Could not confirm the connection change. Refresh server status and check the settings before retrying.";
    try {
      const token = this._accessToken();
      if (!token) throw new Error("Home Assistant sign-in required");
      const response = await this._fetchHaApi("/api/codex_bridge/mcp/connections", {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(250000),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        if (result.code === "mcp_restart_required") message = "The connection could not be restored safely. Restart the Codex Bridge App before continuing.";
        else if (response.status === 409) message = "Codex is busy or the connection changed. Wait for current work to finish, close this form and refresh server status before retrying.";
        throw new Error("MCP connection change failed");
      }
      this._clearDesktopFormDraft(state); state.form = null; state.editingMcp = null;
      state.notice = payload.operation === "edit" ? "Connection saved and still paused. Resume it when ready."
        : payload.enabled ? "Connection resumed for subsequent turns in existing and new chats and scheduled tasks." : "Connection paused. Its tools are blocked in all chats and scheduled tasks; saved settings are retained.";
      state.loaded = false;
      await this._loadDesktopDestination("settings", { force: true });
      return true;
    } catch {
      state.formError = message; state.error = state.form ? "" : message;
      return false;
    } finally {
      payload.authentication = null; payload.url = "";
      state.loading = false; this._renderDesktopSurface();
    }
  }

  _renderDesktopSurface() {
    const container = this.shadowRoot.getElementById("desktop-feature-surface");
    const shell = this.shadowRoot.querySelector(".shell");
    const route = this._activeDestination !== "chats";
    shell?.classList.toggle("desktop-route", route);
    container?.classList.toggle("visible", route);
    if (route) {
      container.setAttribute("aria-label", DESTINATIONS.find(({ id }) => id === this._activeDestination)?.label || "Workspace");
      const state = this._desktopFeatures[this._activeDestination];
      const activeProjectId = this._activeProject()?.project_id || null;
      const requestedProjectId = Object.hasOwn(state, "agentsRequestProjectId") ? state.agentsRequestProjectId : state.agentsProjectId;
      const hasKnownSettingsProject = Object.hasOwn(state, "agentsRequestProjectId") || Object.hasOwn(state, "agentsProjectId");
      if (this._activeDestination === "settings" && !state.loading && hasKnownSettingsProject && requestedProjectId !== activeProjectId) {
        state.loaded = false;
        void this._loadDesktopDestination("settings", { force: true });
      }
      renderDesktopFeatureSurface(container, { destination: this._activeDestination, state, timezone: this._hass?.config?.time_zone, hasActiveProject: Boolean(activeProjectId), activeProjectId, status: this._status, config: this._config, settings: { ...this._scheduleContext(), ownerKey: this._preferenceKey, preferences: this._preferences, onPreferenceChange: (value) => this._savePreferences(value) }, onAction: (action, dataset, target) => this._handleDesktopAction(action, dataset, target) });
    } else container?.removeAttribute("aria-label");
  }

  _handleTooltipPointerOver(event) {
    const target = event.target instanceof Element ? event.target.closest("[data-tooltip]") : null;
    const related = event.relatedTarget;
    if (!target || (related instanceof Node && target.contains(related))) {
      return;
    }
    this._showTooltipForTarget(target);
  }

  _handleTooltipPointerOut(event) {
    const target = event.target instanceof Element ? event.target.closest("[data-tooltip]") : null;
    const related = event.relatedTarget;
    if (!target || (related instanceof Node && target.contains(related))) {
      return;
    }
    if (target !== this._tooltipTarget || target.matches(":focus-within")) return;
    this._hideTooltip();
  }

  _render(force = false) {
    if (!force && this._suspendUiRefresh) {
      this._queuedRender = true;
      return;
    }
    this._queuedRender = false;

    const activeThread = this._activeThread;
    const activeProject = this._activeProject();
    const contextName = activeProject?.kind === "direct" ? "Direct chat" : activeProject?.name || "Ready";

    this.shadowRoot.getElementById("panel-title").textContent = this._config?.panel_title || "Codex Bridge";
    const accountPill = this.shadowRoot.getElementById("account-pill");
    const account = this._status?.account;
    accountPill.textContent = this._accountLabel(account);
    accountPill.title = this._accountTitle(account);
    accountPill.classList.toggle("unavailable", !this._authViewModel().signedIn);
    this.shadowRoot.getElementById("thread-project-label").textContent = contextName;
    this.shadowRoot.getElementById("thread-title-label").textContent =
      activeThread?.title || (activeProject?.kind === "direct" ? "Select a chat" : activeProject?.name || "Select a chat");
    this.shadowRoot.getElementById("thread-path-label").textContent =
      this._workspaceLabel(activeThread?.workspace_path || activeProject?.root_path, "");
    const hostLabel = this.shadowRoot.getElementById("thread-host-access-label");
    hostLabel.hidden = activeThread?.mode !== HOST_MODE;
    hostLabel.textContent = activeThread?.mode === HOST_MODE ? `${HOST_LABEL} · root` : "";
    this._renderThreadRunState(activeThread);
    const attachmentMeta = this.shadowRoot.getElementById("attachment-meta");
    attachmentMeta.textContent = this._pendingUploads
      ? this._uploadProgressText()
      : activeThread?.attachments?.length
        ? `${activeThread.attachments.length} attached`
        : "";
    attachmentMeta.hidden = !attachmentMeta.textContent;
    this._renderComposerState(activeThread);

    this._renderErrorSurface();
    this._renderDeletionConfirmation();

    this._renderRuntimeSurface();
    this._renderOnboardingSurface();
    this._renderAuthSurface();
    this._renderProjectForm();
    this._renderStatusBanner();
    this._renderThreadForm();
    this.shadowRoot.getElementById("project-form-panel").parentElement.classList.toggle(
      "hidden",
      !this._showProjectForm && !this._showThreadForm
    );
    this._renderNavigationSections();
    this._renderNavigationEmptyState();
    this._renderTranscriptSearch();
    this._renderToolbar();
    this._renderAttachmentChips();
    this._renderMessages();
    this._renderRunActivity();
    this._renderInteractions();
    this._renderProgress();
    this._renderArtifacts();
    this._renderArtifactPreview();
    this._renderActivityCenter();
    this._renderUsagePanel();
    this._renderContext();
    this._renderDiagnostics();
    this._renderSideTabs();
    this._renderChatControls();
    this._renderAppMenu();
    this._renderDesktopNavigation();
    this._renderDesktopSurface();
  }

  _renderErrorSurface() {
    const errorStrip = this.shadowRoot.getElementById("error-strip");
    if (this._renderedErrorRevision === this._errorRevision) return;
    this._renderedErrorRevision = this._errorRevision;
    errorStrip.replaceChildren();
    if (!this._error) {
      errorStrip.className = "error-strip";
      delete errorStrip.dataset.retryable;
      return;
    }

    errorStrip.className = "error-strip visible";
    errorStrip.dataset.retryable = String(this._errorRetryable);
    const copy = document.createElement("div");
    copy.className = "error-copy";
    copy.append(
      this._textElement("strong", "error-title", this._errorRetryable ? "Connection issue" : "Codex needs attention"),
      this._textElement("span", "error-message", this._error)
    );

    const actions = document.createElement("div");
    actions.className = "error-actions";
    const icon = document.createElement("span");
    icon.className = "error-icon";
    this._appendTrustedIcon(icon, icons.alert);
    const dismiss = this._actionButton("error-action", "dismiss-error", "Dismiss error");
    dismiss.textContent = "Dismiss";
    if (this._errorRetryable) {
      const retry = this._actionButton("error-action primary", "retry-error", "Retry connection");
      this._appendTrustedIcon(retry, icons.refresh);
      retry.append(this._textElement("span", "", "Retry"));
      actions.append(retry);
    }
    actions.append(dismiss);
    errorStrip.append(icon, copy, actions);
  }

  _renderHostAccess() {
    const layer = this.shadowRoot.getElementById("host-access-layer");
    const state = this._hostAccessDialog;
    const shell = this.shadowRoot.querySelector(".shell");
    if (!layer) return;
    layer.hidden = !state;
    if (shell) {
      shell.inert = Boolean(state || this._pendingDeletion);
      if (shell.inert) shell.setAttribute("aria-hidden", "true");
      else shell.removeAttribute("aria-hidden");
    }
    if (!state) { layer.replaceChildren(); return; }
    const focusedId = layer.contains(this.shadowRoot.activeElement) ? this.shadowRoot.activeElement?.id : null;
    layer.replaceChildren(renderHostAccessDialog(this.ownerDocument, state));
    if (focusedId) this.shadowRoot.getElementById(focusedId)?.focus();
  }

  async _openHostAccess(context, trigger) {
    if (this._hostAccessDialog || this._pendingDeletion) return;
    this._hostAccessDialog = {
      context, trigger, threadId: this._selectedThreadId,
      acknowledged: false, unattended: false, loading: true, busy: false,
    };
    this._hideTooltip();
    this._renderHostAccess();
    queueMicrotask(() => this.shadowRoot.getElementById("host-access-dialog")?.focus());
    await this._loadHostAccess();
  }

  async _loadHostAccess() {
    const state = this._hostAccessDialog;
    if (!state || state.busy) return;
    state.loading = true; state.status = null; state.error = ""; state.acknowledged = false; state.unattended = false;
    this._renderHostAccess();
    try {
      const status = await this._callWS("host_access");
      if (this._hostAccessDialog !== state) return;
      state.status = status;
      this._desktopFeatures.settings.data.host_access = status;
    } catch (error) {
      if (this._hostAccessDialog === state) state.error = normalizeDesktopError(error);
    } finally {
      if (this._hostAccessDialog === state) { state.loading = false; this._renderHostAccess(); }
    }
  }

  _closeHostAccess() {
    const state = this._hostAccessDialog;
    if (!state || state.busy) return;
    this._hostAccessDialog = null;
    this._renderHostAccess();
    queueMicrotask(() => {
      if (state.trigger?.isConnected) state.trigger.focus();
      else if (state.context === "new-chat") this.shadowRoot.getElementById("thread-mode-select")?.focus();
      else if (state.context === "schedule") this.shadowRoot.querySelector('[data-desktop-field="mode"]')?.closest(".panel-selection")?.querySelector("button")?.focus();
      else this.shadowRoot.querySelector('[data-desktop-action="review-host-access"]')?.focus();
    });
  }

  async _confirmHostAccess() {
    const state = this._hostAccessDialog;
    if (!state || state.busy || state.status?.state !== "ready" || !state.acknowledged || (state.context === "schedule" && !state.unattended)) return;
    state.busy = true; state.error = ""; this._renderHostAccess();
    try {
      const status = state.status.enabled ? await this._callWS("host_access") : await this._callWS("enable_host_access", {
        scope_revision: state.status.disclosure.scope_revision, acknowledged: true,
      });
      if (!status.enabled || !status.grant_id || status.disclosure?.scope_revision !== state.status.disclosure.scope_revision) throw new Error("Host access changed. Check again and review the current warning.");
      this._desktopFeatures.settings.data.host_access = status;
      if (state.context === "new-chat") {
        this._threadForm.mode = HOST_MODE;
        this._threadForm.hostAccessGrant = status.grant_id;
        this._renderedThreadFormKey = "";
        this._renderThreadForm();
      } else if (state.context === "schedule") {
        const scheduled = this._desktopFeatures.scheduled;
        scheduled.formDraft = { ...scheduled.formDraft, mode: HOST_MODE };
        scheduled.hostAccessGrant = status.grant_id;
        scheduled.hostUnattendedApproved = true;
        this._renderDesktopSurface();
      } else if (state.context === "current-chat") {
        const thread = await this._callWS("update_thread", { thread_id: state.threadId, mode: HOST_MODE, host_access_grant: status.grant_id });
        if (this._selectedThreadId === state.threadId) this._activeThread = thread;
        this._syncThreadListStatus();
        this._render();
      }
      state.busy = false;
      this._closeHostAccess();
      this._renderDesktopSurface();
    } catch (error) {
      state.busy = false; state.error = normalizeDesktopError(error);
      this._renderHostAccess();
    }
  }

  _renderDeletionConfirmation() {
    const layer = this.shadowRoot.getElementById("confirmation-layer");
    const shell = this.shadowRoot.querySelector(".shell");
    const pending = this._pendingDeletion;
    if (!pending) {
      layer.hidden = true;
      if (shell && !this._hostAccessDialog && this._chatContextMenu.dialog.hidden) {
        shell.inert = false;
        shell.removeAttribute("aria-hidden");
      }
      return;
    }

    const isProject = pending.kind === "project";
    this.shadowRoot.getElementById("confirmation-title").textContent = isProject
      ? "Delete project?"
      : "Delete chat?";
    this.shadowRoot.getElementById("confirmation-description").textContent = isProject
      ? "This deletes the project and its chat records. Workspace files remain in place."
      : "This deletes this chat record. Project workspace files remain in place.";
    this.shadowRoot.getElementById("confirm-delete-button").textContent = isProject
      ? "Delete project"
      : "Delete chat";
    layer.hidden = false;
    if (shell) {
      shell.inert = true;
      shell.setAttribute("aria-hidden", "true");
    }
  }

  _openDeletionConfirmation(kind, targetId, trigger = null) {
    if (!targetId || !["project", "thread"].includes(kind) || this._pendingDeletion) {
      return;
    }
    this._pendingDeletion = { kind, targetId };
    this._deletionReturnFocus = trigger instanceof HTMLElement ? trigger : this.shadowRoot.activeElement;
    this._hideTooltip();
    this._renderDeletionConfirmation();
    queueMicrotask(() => this.shadowRoot.getElementById("cancel-delete-button")?.focus());
  }

  _closeDeletionConfirmation({ restoreFocus = true } = {}) {
    if (!this._pendingDeletion) {
      return;
    }
    const returnFocus = this._deletionReturnFocus;
    this._pendingDeletion = null;
    this._deletionReturnFocus = null;
    this._renderDeletionConfirmation();
    if (restoreFocus) {
      queueMicrotask(() => returnFocus?.focus());
    }
  }

  async _confirmDeletion() {
    const pending = this._pendingDeletion;
    if (!pending) {
      return;
    }
    this._closeDeletionConfirmation();
    if (pending.kind === "project") {
      return this._deleteProject(pending.targetId, null, true);
    }
    return this._deleteThread(pending.targetId, null, true);
  }

  _trapDeletionFocus(event, dialogId = "confirmation-dialog") {
    const dialog = this.shadowRoot.getElementById(dialogId);
    if (!dialog) {
      return;
    }
    const controls = [...dialog.querySelectorAll("button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled)")];
    if (!controls.length) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = controls[0];
    const last = controls.at(-1);
    const active = this.shadowRoot.activeElement;
    if (event.shiftKey && (active === first || active === dialog)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  _runActivityForThread(thread = this._activeThread) {
    if (!thread) {
      return getRunActivityViewModel({}, []);
    }
    const events = thread.thread_id === this._selectedThreadId ? this._events : [];
    return getRunActivityViewModel(thread, events);
  }

  _threadStatusLabel(thread, activity = this._runActivityForThread(thread)) {
    if (!thread) {
      return "";
    }
    if (activity.state === "queued") {
      return "Queued";
    }
    if (activity.busy) {
      return "Working";
    }
    if (["cancelled", "interrupted"].includes(activity.state)) {
      return "Stopped";
    }
    if (activity.state === "failed" || thread.status === "error") {
      return "Needs attention";
    }
    return "";
  }

  _renderThreadRunState(activeThread = this._activeThread) {
    const activity = this._runActivityForThread(activeThread);
    this.shadowRoot.getElementById("thread-status-text").textContent =
      this._threadStatusLabel(activeThread, activity);

  }

  _renderGoals(activeThread) {
    this._goalControls ||= new GoalControls((command, payload) => this._callWS(command, payload), () => this._createRandomUuid());
    this._goalControls.setContext(this.shadowRoot.getElementById("goal-controls"), {
      threadId: this._selectedThreadId,
      ownerId: this._hass?.user?.id || null,
      available: this._config?.capabilities?.includes("durable_goals_v1") === true,
      eligible: !!activeThread && activeThread.schedule_eligible !== false && !activeThread.archived_at && !this._activeProject()?.archived_at,
    });
  }

  _renderComposerState(activeThread) {
    queueMicrotask(() => this._compactComposer?.sync());
    this._workspaceContext.render();
    this._chatContext.render();
    this._renderGoals(activeThread);
    this._renderGitContext();
    this._renderDraftRecovery();
    this._renderConversationSearch();
    const promptInput = this.shadowRoot.getElementById("prompt-input");
    const sendButton = this.shadowRoot.getElementById("send-button");
    const composerStatus = this.shadowRoot.getElementById("composer-status");
    const composerShell = this.shadowRoot.querySelector(".composer-shell");
    const isRunning = this._runActivityForThread(activeThread).busy;
    const mutation = this._promptMutationForThread(this._selectedThreadId);
    const assistManaged = activeThread?.schedule_eligible === false;
    const assistNotice = this.shadowRoot.getElementById("assist-conversation-notice");
    assistNotice.hidden = !assistManaged;
    assistNotice.classList.toggle("visible", assistManaged);
    promptInput.setAttribute("aria-describedby", assistManaged
      ? "assist-conversation-notice composer-shortcut-hint composer-status"
      : "composer-shortcut-hint composer-status");
    const queueSupported = this._config?.capabilities?.includes("prompt_queue_v1");
    this.shadowRoot.getElementById("collaboration-controls").hidden = !activeThread || assistManaged;
    this.shadowRoot.getElementById("follow-up-control").hidden = !queueSupported || !isRunning || assistManaged;
    this.shadowRoot.getElementById("follow-up-mode").value = this._followUpMode;
    const planSupported = this._config?.capabilities?.includes("plan_mode_v1");
    this.shadowRoot.getElementById("collaboration-control").hidden = !planSupported;
    this._collaborationMode = this._collaborationChoices.get(this._selectedThreadId) || activeThread?.collaboration_mode || "default";
    this.shadowRoot.getElementById("collaboration-mode").value = this._collaborationMode;
    const planOption = this.shadowRoot.querySelector('#collaboration-mode option[value="plan"]');
    planOption.disabled = !planSupported;
    planOption.textContent = planSupported ? "Plan" : "Plan — unavailable";
    this.shadowRoot.getElementById("collaboration-mode").disabled = !activeThread || Boolean(mutation) || assistManaged;
    this.shadowRoot.getElementById("plan-availability").hidden = planSupported;
    const searchSupported = this._config?.capabilities?.includes("web_search_v1");
    const durationSupported = this._config?.capabilities?.includes("elapsed_time_limit_v1");
    this.shadowRoot.getElementById("elapsed-limit-control").hidden = !durationSupported;
    const durationSelect = this.shadowRoot.getElementById("elapsed-time-limit");
    durationSelect.value = String(mutation ? mutation.maxDurationSeconds || "" : this._durationChoices.get(this._selectedThreadId) || "");
    durationSelect.disabled = !activeThread || Boolean(mutation) || assistManaged || (isRunning && this._followUpMode !== "queue");
    this.shadowRoot.getElementById("elapsed-limit-note").hidden = !durationSupported;
    this.shadowRoot.getElementById("task-usage-button").hidden = !activeThread || !this._config?.capabilities?.includes("usage_history_v1");
    if (this._taskUsageThreadId !== this._selectedThreadId) {
      this.shadowRoot.getElementById("task-usage").hidden = true;
      this.shadowRoot.getElementById("task-usage-results").replaceChildren();
    }
    const searchSelect = this.shadowRoot.getElementById("web-search-mode");
    searchSelect.disabled = !activeThread || Boolean(mutation) || assistManaged || !searchSupported;
    searchSelect.value = mutation?.webSearch || this._webSearchChoices.get(this._selectedThreadId) || "configured";
    const effectiveSearch = this._effectivePromptWebSearch();
    this.shadowRoot.getElementById("web-search-availability").textContent = searchSupported
      ? `Effective: ${effectiveSearch === "live" ? "Live" : "Off"}. Applies to the next prompt; shell and browser access are unchanged.`
      : "Web search is unavailable on this App/account. Shell and browser access are unchanged.";
    const implement = this.shadowRoot.getElementById("implement-plan-button");
    implement.hidden = !planSupported || activeThread?.collaboration_mode !== "plan" || isRunning || assistManaged;
    implement.disabled = Boolean(mutation);
    this.shadowRoot.getElementById("git-review-button").hidden = !activeThread || !this._config?.capabilities?.includes("git_review_v1");
    this.shadowRoot.getElementById("git-composer-review").hidden = !activeThread || !this._config?.capabilities?.includes("git_review_v1");
    if (this._gitReviewThreadId !== this._selectedThreadId) {
      this.shadowRoot.getElementById("git-review").hidden = true;
      this.shadowRoot.getElementById("git-review-results").replaceChildren();
    }
    this._renderPromptQueue(activeThread);
    const retryable = !assistManaged && mutation?.state === "retryable";
    composerShell?.classList.toggle("retry-ready", retryable);
    const cancelling = this._cancellingThreads.has(this._selectedThreadId);
    const locked = Boolean(mutation);
    const draft = retryable ? mutation.prompt : this._draftForThread(this._selectedThreadId);
    if (promptInput.value !== draft) {
      promptInput.value = draft;
    }
    promptInput.placeholder = assistManaged ? "Continue this conversation in Assist" : isRunning
      ? queueSupported && this._followUpMode === "queue" ? "Queue a message after this response" : "Steer the running Codex turn"
      : "Message Codex through Home Assistant";
    promptInput.disabled = !activeThread || locked || assistManaged;
    if (this._speechRecognition && (this._speechThreadId !== this._selectedThreadId || promptInput.disabled)) {
      this._stopDictation({ abort: true });
    }
    this._renderDictationControl(activeThread, locked);
    const addButton = this.shadowRoot.getElementById("add-menu-button");
    addButton.disabled = !activeThread;
    if (!activeThread && this._addMenuOpen) this._setAddMenuOpen(false);
    this.shadowRoot.getElementById("add-plugins-button").classList.toggle("hidden", !this._config?.capabilities?.includes("plugins_v1"));
    const scheduleButton = this.shadowRoot.getElementById("schedule-message-button");
    scheduleButton.classList.toggle("hidden", !this._config?.capabilities?.includes("automation_proposals_v1"));
    scheduleButton.disabled = !activeThread;
    const hasDraft = Boolean(promptInput.value.trim());
    const stop = isRunning && (!hasDraft || assistManaged) && !mutation;
    sendButton.disabled = !activeThread || cancelling || (assistManaged && !stop) || (locked && !retryable) || (!stop && !retryable && !hasDraft);
    const followUpLabel = queueSupported && this._followUpMode === "queue" ? "Queue" : "Steer";
    const actionLabel = cancelling ? "Stopping" : retryable ? "Retry" : stop ? "Stop" : isRunning ? followUpLabel : "Send";
    const actionTitle = cancelling ? "Stopping the running Codex turn" : retryable
      ? "Retry this message safely"
      : stop ? "Stop the running Codex turn"
        : isRunning ? followUpLabel === "Queue" ? "Queue after the active response" : "Steer the running Codex turn" : "Send message to Codex";
    sendButton.dataset.action = stop || cancelling ? "stop-run" : "send-prompt";
    this._setTrustedButtonContent(sendButton, stop || cancelling ? icons.stop : icons.send, actionLabel);
    const stopButton = this.shadowRoot.getElementById("stop-run-button");
    stopButton.classList.toggle("hidden", !isRunning || stop);
    stopButton.disabled = cancelling;
    this._renderContextUsage();
    sendButton.setAttribute("aria-label", actionLabel);
    this._setTooltipTarget(sendButton, actionTitle);
    if (assistManaged) {
      composerStatus.textContent = "";
    } else if (mutation?.state === "sending") {
      composerStatus.textContent = "Sending through Home Assistant...";
    } else if (mutation?.state === "reconciling") {
      composerStatus.textContent = "Checking whether Home Assistant accepted this message...";
    } else if (retryable) {
      composerStatus.textContent = "The response was interrupted. Retry safely with the same request ID.";
    } else {
      composerStatus.textContent = activeThread
        ? this._speechStatus
        : "Select a chat before sending a message.";
    }
  }

  _setWebSearchChoice(threadId, choice) {
    this._webSearchChoices.set(threadId, choice);
    this._webSearchChoiceRevisions.set(threadId, (this._webSearchChoiceRevisions.get(threadId) || 0) + 1);
  }

  _clearAcceptedWebSearchChoice(mutation) {
    const threadId = mutation.threadId;
    if (mutation.ownerKey !== (this._hass?.user?.id || null)
      || mutation.webSearchChoiceRevision !== (this._webSearchChoiceRevisions.get(threadId) || 0)
      || mutation.webSearchChoice !== this._webSearchChoices.get(threadId)) return;
    this._webSearchChoices.delete(threadId);
  }

  _effectivePromptWebSearch() {
    const mutation = this._promptMutationForThread(this._selectedThreadId);
    if (mutation?.webSearch) return mutation.webSearch;
    const choice = this._webSearchChoices.get(this._selectedThreadId);
    return choice === "live" || choice === "disabled" ? choice
      : this._config?.web_search_mode === "live" ? "live" : "disabled";
  }

  _renderDictationControl(activeThread, locked) {
    const button = this.shadowRoot.getElementById("dictation-button");
    if (!button) return;
    // The unprefixed API can require on-device processing. The prefixed API
    // may use a hosted recogniser, which would bypass Home Assistant.
    const Recognition = window.SpeechRecognition;
    // Do not call SpeechRecognition.available here. Some Chromium builds
    // crash the page on that optional query. A local-only start fails closed
    // when the required language pack is missing.
    button.hidden = !activeThread || !this._speechAvailable
      || typeof Recognition !== "function"
      || !Recognition.prototype
      || !("processLocally" in Recognition.prototype);
    button.disabled = locked || activeThread?.schedule_eligible === false;
    const listening = Boolean(this._speechRecognition);
    button.setAttribute("aria-pressed", String(listening));
    button.setAttribute("aria-label", listening ? "Stop dictation" : "Dictate message");
    this._setTooltipTarget(button, listening ? "Stop dictation" : "Dictate on this device");
  }

  _stopDictation({ abort = false } = {}) {
    const recognition = this._speechRecognition;
    if (!recognition) return;
    if (abort) {
      this._speechRecognition = null;
      this._speechThreadId = null;
      this._speechStatus = "";
      recognition.abort();
      this._renderDictationControl(this._activeThread, false);
    } else {
      this._speechStatus = "Finishing dictation…";
      recognition.stop();
      this._renderComposerState(this._activeThread);
    }
  }

  _toggleDictation() {
    if (this._speechRecognition) {
      this._stopDictation();
      return;
    }
    const Recognition = window.SpeechRecognition;
    const promptInput = this.shadowRoot.getElementById("prompt-input");
    if (typeof Recognition !== "function" || !this._speechAvailable
      || !this._activeThread || this._activeThread.schedule_eligible === false || promptInput?.disabled) return;
    const lang = this._hass?.language || navigator.language || "en-GB";
    const recognition = new Recognition();
    if (!("processLocally" in recognition)) {
      this._speechAvailable = false;
      this._renderDictationControl(this._activeThread, false);
      return;
    }
    recognition.processLocally = true;
    if (recognition.processLocally !== true) {
      this._speechAvailable = false;
      this._renderDictationControl(this._activeThread, false);
      return;
    }
    recognition.lang = lang;
    recognition.continuous = true;
    recognition.interimResults = false;
    this._speechRecognition = recognition;
    this._speechThreadId = this._selectedThreadId;
    this._speechLastFinalResult = -1;
    this._speechStatus = "Listening on this device… Review the text before sending.";
    recognition.onresult = (event) => {
      if (this._speechRecognition !== recognition || this._speechThreadId !== this._selectedThreadId) return;
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (!result.isFinal || index <= this._speechLastFinalResult) continue;
        this._speechLastFinalResult = index;
        const spoken = result[0]?.transcript?.trim();
        if (!spoken) continue;
        promptInput.value += `${promptInput.value && !/\s$/u.test(promptInput.value) ? " " : ""}${spoken}`;
        promptInput.dispatchEvent(new Event("input", { bubbles: true }));
      }
    };
    recognition.onerror = (event) => {
      if (this._speechRecognition !== recognition) return;
      if (event.error === "language-not-supported") {
        this._speechAvailable = false;
        this._renderDictationControl(this._activeThread, false);
      }
      this._speechStatus = event.error === "language-not-supported"
        ? "An on-device speech pack is unavailable for this language."
        : event.error === "not-allowed" || event.error === "service-not-allowed"
        ? "Microphone access was blocked. Check your browser permission."
        : event.error === "no-speech" ? "No speech was detected." : "Dictation stopped. Please try again.";
      this.shadowRoot.getElementById("composer-status").textContent = this._speechStatus;
    };
    recognition.onend = () => {
      if (this._speechRecognition !== recognition) return;
      this._speechRecognition = null;
      this._speechThreadId = null;
      if (this._speechStatus.startsWith("Listening") || this._speechStatus.startsWith("Finishing")) {
        this._speechStatus = "Dictation stopped. Review your message before sending.";
      }
      this._renderComposerState(this._activeThread);
    };
    try {
      recognition.start();
      this._renderComposerState(this._activeThread);
    } catch {
      this._speechRecognition = null;
      this._speechThreadId = null;
      this._speechStatus = "Dictation could not start in this browser.";
      this._renderComposerState(this._activeThread);
    }
  }

  _renderInteractions() {
    const region = this.shadowRoot.getElementById("interaction-region");
    const questionLink = this._questionDeepLink;
    const previousFocus = this.shadowRoot.activeElement;
    const restoreQuestionFocus = Boolean(
      questionLink?.focused
      && questionLink.threadId === this._selectedThreadId
      && previousFocus?.closest?.("[data-interaction-id]")?.dataset.interactionId === questionLink.interactionId
    );
    region.replaceChildren();
    if (!this._selectedThreadId || !this._isSupervisorConnection()) {
      return;
    }

    const questionLinkApplies = questionLink && questionLink.threadId === this._selectedThreadId;
    const linkedInteraction = questionLinkApplies && questionLink.interactionId
      ? this._pendingInteractions.find((interaction) => (
        interaction.thread_id === questionLink.threadId
        && interaction.interaction_id === questionLink.interactionId
        && interaction.kind === "user_input"
        && interaction.status === "pending"
      ))
      : null;
    let questionLinkStatus = questionLinkApplies && questionLink.invalid
      ? "This question link is invalid. The chat is open."
      : null;
    if (!linkedInteraction && questionLinkApplies && questionLink.ready && !questionLink.invalid) {
      questionLinkStatus = "This question is no longer available. The chat is open.";
    }
    if (questionLinkStatus) {
      const status = this._textElement("p", "question-link-status", questionLinkStatus);
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      region.append(status);
    }

    const visibleInteractions = this._pendingInteractions.filter(
      (interaction) => interaction.thread_id === this._selectedThreadId
    );
    if (visibleInteractions.length) {
      const optionalCount = visibleInteractions.filter((interaction) => interaction.is_blocking === false).length;
      const blockingCount = visibleInteractions.length - optionalCount;
      const summary = document.createElement("div");
      summary.className = "interaction-summary";
      const heading = document.createElement("strong");
      heading.textContent = optionalCount && !blockingCount
        ? optionalCount === 1 ? "Codex has an optional question" : "Codex has optional questions"
        : optionalCount
          ? "Codex has questions and decisions"
          : "Codex needs your input";
      const count = document.createElement("span");
      count.className = "interaction-summary-count";
      count.textContent = optionalCount
        ? [
          blockingCount ? `${blockingCount} blocking ${blockingCount === 1 ? "decision" : "decisions"}` : "",
          optionalCount ? `${optionalCount} optional ${optionalCount === 1 ? "question" : "questions"}` : "",
        ].filter(Boolean).join(" · ")
        : `${visibleInteractions.length} pending ${visibleInteractions.length === 1 ? "decision" : "decisions"}`;
      const cue = document.createElement("span");
      cue.className = "interaction-summary-cue";
      cue.textContent = "Tab through each action or scroll to review all.";
      summary.append(heading, count, cue);
      region.append(summary);
    }

    const newCards = [];
    for (const interaction of this._pendingInteractions) {
      if (interaction.thread_id !== this._selectedThreadId) {
        continue;
      }
      const wrapper = document.createElement("div");
      wrapper.className = "interaction-card";
      wrapper.dataset.interactionId = interaction.interaction_id;
      wrapper.dataset.interactionKind = interaction.kind;
      const mutation = this._interactionMutations.get(interaction.interaction_id) || null;
      const pending = mutation?.state === "sending" || mutation?.state === "reconciling";
      if (interaction.kind === "user_input") {
        const model = getUserInputViewModel(interaction, {
          pending,
          answers: this._interactionAnswers.get(interaction.interaction_id) || {},
        });
        renderUserInput(wrapper, model);
        if (mutation?.state === "retryable") {
          for (const fieldset of wrapper.querySelectorAll("fieldset")) {
            fieldset.disabled = true;
          }
          const submit = wrapper.querySelector('[data-action="answer-interaction"]');
          if (submit) {
            submit.disabled = false;
            submit.setAttribute("aria-disabled", "false");
            submit.textContent = "Retry answer";
          }
        }
      } else if (interaction.kind === "mcp_form" || interaction.kind === "mcp_url") {
        renderMcpElicitation(wrapper, interaction, {
          pending,
          draft: this._interactionAnswers.get(interaction.interaction_id) || {},
        });
        if (mutation?.state === "retryable") {
          for (const control of wrapper.querySelectorAll(".mcp-form-fields input, .mcp-form-fields select")) {
            control.disabled = true;
          }
          for (const button of wrapper.querySelectorAll(".decision-actions button")) {
            const original = button.dataset.decision === mutation.decision
              || button.dataset.action === "answer-mcp-form" && mutation.kind === "mcp_form";
            button.disabled = !original;
            if (original) button.textContent = `Retry ${button.textContent.toLowerCase()}`;
          }
        }
      } else {
        const model = getApprovalViewModel(interaction, { pending });
        renderApproval(wrapper, model);
        if (mutation?.state === "retryable") {
          for (const button of wrapper.querySelectorAll("[data-decision]")) {
            const isOriginalDecision = button.dataset.decision === mutation.decision;
            button.disabled = !isOriginalDecision;
            button.setAttribute("aria-disabled", String(!isOriginalDecision));
            if (isOriginalDecision) {
              button.textContent = `Retry ${button.textContent.toLowerCase()}`;
            }
          }
        }
      }
      if (mutation?.state === "reconciling" || mutation?.state === "retryable") {
        const card = wrapper.querySelector("[role='alertdialog']");
        const notice = this._textElement(
          "p",
          "decision-notice",
          mutation.state === "reconciling"
            ? "Checking whether this response reached Codex..."
            : "The response was interrupted. Retrying will use the same request ID."
        );
        notice.setAttribute("role", "status");
        card?.insertBefore(notice, card.querySelector(".decision-actions"));
      }
      region.append(wrapper);
      if (!this._announcedInteractionIds.has(interaction.interaction_id)) {
        newCards.push(wrapper);
        this._announcedInteractionIds.add(interaction.interaction_id);
      }
    }
    const currentIds = new Set(this._pendingInteractions.map((item) => item.interaction_id));
    for (const interactionId of [...this._announcedInteractionIds]) {
      if (!currentIds.has(interactionId)) {
        this._announcedInteractionIds.delete(interactionId);
      }
    }
    this._scheduleInteractionExpiryRefresh();
    let focusedQuestionLink = false;
    let restoredQuestionFocus = false;
    if (linkedInteraction && (!questionLink.focused || restoreQuestionFocus)) {
      const linkedCard = [...region.querySelectorAll("[data-interaction-id]")]
        .find((card) => card.dataset.interactionId === questionLink.interactionId)
        ?.querySelector("[role='alertdialog']");
      if (linkedCard) {
        if (questionLink.focused) {
          restoredQuestionFocus = true;
          this._suppressInteractionFocusScroll = true;
          try {
            linkedCard.focus({ preventScroll: true });
          } finally {
            this._suppressInteractionFocusScroll = false;
          }
        } else {
          questionLink.focused = true;
          focusedQuestionLink = true;
          linkedCard.focus({ preventScroll: true });
        }
      }
    }
    const newBlockingCards = newCards.filter((card) => {
      const interaction = this._pendingInteractions.find((item) => item.interaction_id === card.dataset.interactionId);
      return interaction?.is_blocking !== false;
    });
    if (newBlockingCards.length && !focusedQuestionLink && !restoredQuestionFocus) {
      const active = this.shadowRoot.activeElement;
      if (!active || !["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(active.tagName)) {
        newBlockingCards[0].querySelector("[role='alertdialog']")?.focus({ preventScroll: true });
      }
    }
  }

  _captureInteractionAnswers(target) {
    const wrapper = target.closest("[data-interaction-id]");
    const mcpInteraction = this._pendingInteractions.find(
      (item) => item.interaction_id === wrapper?.dataset.interactionId && item.kind === "mcp_form"
    );
    if (wrapper && mcpInteraction) {
      this._interactionAnswers.set(mcpInteraction.interaction_id, collectMcpDraft(wrapper, mcpInteraction));
      return;
    }
    const interaction = this._pendingInteractions.find(
      (item) => item.interaction_id === wrapper?.dataset.interactionId && item.kind === "user_input"
    );
    if (!wrapper || !interaction) {
      return;
    }
    const model = getUserInputViewModel(interaction, {
      answers: this._interactionAnswers.get(interaction.interaction_id) || {},
    });
    const answers = collectUserInputAnswers(wrapper, model);
    this._interactionAnswers.set(
      interaction.interaction_id,
      Object.fromEntries(answers.map((answer) => [answer.question_id, answer.values]))
    );
    const submit = wrapper.querySelector('[data-action="answer-interaction"]');
    if (submit) {
      const complete = answers.length === model.questions.length && model.questions.length > 0;
      const locked = this._interactionMutations.has(interaction.interaction_id);
      submit.disabled = !complete || locked || !interaction.allowed_actions.includes("answer");
      submit.setAttribute("aria-disabled", String(submit.disabled));
    }
  }

  _decideInteractionFromTarget(target, decision) {
    const wrapper = target.closest("[data-interaction-id]");
    if (wrapper?.dataset.interactionId) {
      this._decideInteraction(wrapper.dataset.interactionId, decision);
    }
  }

  _answerInteractionFromTarget(target) {
    const wrapper = target.closest("[data-interaction-id]");
    const interaction = this._pendingInteractions.find(
      (item) => item.interaction_id === wrapper?.dataset.interactionId && item.kind === "user_input"
    );
    if (!wrapper || !interaction) {
      return;
    }
    const model = getUserInputViewModel(interaction, {
      answers: this._interactionAnswers.get(interaction.interaction_id) || {},
    });
    const answers = collectUserInputAnswers(wrapper, model);
    if (answers.length !== model.questions.length || !answers.length) {
      this._setError("Answer every Codex question before continuing.");
      return;
    }
    this._answerInteraction(interaction.interaction_id, answers);
  }

  _answerMcpFormFromTarget(target) {
    const wrapper = target.closest("[data-interaction-id]");
    const interaction = this._pendingInteractions.find(
      (item) => item.interaction_id === wrapper?.dataset.interactionId && item.kind === "mcp_form"
    );
    if (!wrapper || !interaction) return;
    const previous = this._interactionMutations.get(interaction.interaction_id);
    if (previous?.state === "retryable" && previous.kind === "mcp_form") {
      this._submitInteractionResponse(interaction, {
        action: "answer_mcp_form", kind: "mcp_form",
        fingerprint: previous.fingerprint, payload: previous.payload,
      });
      return;
    }
    const content = collectMcpContent(wrapper, interaction);
    if (content === null) {
      this._setError("Complete the required MCP fields before continuing.");
      return;
    }
    this._interactionAnswers.set(interaction.interaction_id, collectMcpDraft(wrapper, interaction));
    this._submitInteractionResponse(interaction, {
      action: "answer_mcp_form",
      kind: "mcp_form",
      fingerprint: `mcp:${JSON.stringify(content)}`,
      payload: { content },
    });
  }

  async _decideInteraction(interactionId, decision) {
    const interaction = this._pendingInteractions.find((item) => item.interaction_id === interactionId);
    if (
      !interaction ||
      interaction.kind === "user_input" ||
      interaction.thread_id !== this._selectedThreadId ||
      !interaction.allowed_actions.includes(decision)
    ) {
      return;
    }
    await this._submitInteractionResponse(interaction, {
      action: "decide_interaction",
      kind: "decision",
      fingerprint: `decision:${decision}`,
      decision,
      payload: { decision },
    });
  }

  async _answerInteraction(interactionId, answers) {
    const interaction = this._pendingInteractions.find((item) => item.interaction_id === interactionId);
    if (
      !interaction ||
      interaction.kind !== "user_input" ||
      interaction.thread_id !== this._selectedThreadId ||
      !interaction.allowed_actions.includes("answer")
    ) {
      return;
    }
    const normalizedAnswers = answers.map((answer) => ({
      question_id: answer.question_id,
      values: [...answer.values],
    }));
    await this._submitInteractionResponse(interaction, {
      action: "answer_interaction",
      kind: "answer",
      fingerprint: `answer:${JSON.stringify(normalizedAnswers)}`,
      answers: normalizedAnswers,
      payload: { answers: normalizedAnswers },
    });
  }

  async _submitInteractionResponse(interaction, request) {
    const existing = this._interactionMutations.get(interaction.interaction_id) || null;
    if (existing && ["sending", "reconciling"].includes(existing.state)) {
      return;
    }
    if (existing && existing.fingerprint !== request.fingerprint) {
      this._setError("Retry the original Codex response before choosing another action.");
      return;
    }
    const mutation = existing || {
      threadId: interaction.thread_id,
      kind: request.kind,
      fingerprint: request.fingerprint,
      clientRequestId: this._createClientRequestId(request.kind),
      decision: request.decision || null,
      answers: request.answers || null,
      payload: request.payload,
      state: "sending",
    };
    mutation.state = "sending";
    this._interactionMutations.set(interaction.interaction_id, mutation);
    this._render();

    try {
      await this._callWS(request.action, {
        interaction_id: interaction.interaction_id,
        thread_id: interaction.thread_id,
        ...request.payload,
        client_request_id: mutation.clientRequestId,
      });
      if (
        this._interactionMutations.get(interaction.interaction_id) !== mutation ||
        interaction.thread_id !== this._selectedThreadId
      ) {
        return;
      }
      mutation.state = "reconciling";
      mutation.deliveryConfirmed = true;
      this._render();
      let items;
      try {
        items = await this._refreshInteractions(interaction.thread_id);
      } catch {
        if (
          this._interactionMutations.get(interaction.interaction_id) === mutation &&
          interaction.thread_id === this._selectedThreadId
        ) {
          this._assignError("Home Assistant accepted this response. The request stays locked until its final state can be refreshed.");
          this._render();
        }
        return;
      }
      if (interaction.thread_id !== this._selectedThreadId) {
        return;
      }
      if (items.some((item) => item.interaction_id === interaction.interaction_id)) {
        this._assignError("Home Assistant accepted this response. The request stays locked while Codex finishes reconciling it.");
        this._render();
        return;
      }
      this._clearError();
      this._focusPrompt();
    } catch (error) {
      if (
        this._interactionMutations.get(interaction.interaction_id) !== mutation ||
        interaction.thread_id !== this._selectedThreadId
      ) {
        return;
      }
      const errorCode = this._bridgeErrorCode(error);
      mutation.state = "reconciling";
      this._render();
      let stillPending;
      try {
        const items = await this._listPendingInteractions(interaction.thread_id);
        stillPending = items.some((item) => item.interaction_id === interaction.interaction_id);
        if (interaction.thread_id === this._selectedThreadId) {
          this._replacePendingInteractions(items);
        }
      } catch {
        stillPending = true;
      }
      if (
        this._interactionMutations.get(interaction.interaction_id) !== mutation ||
        interaction.thread_id !== this._selectedThreadId
      ) {
        return;
      }
      if (!stillPending) {
        this._interactionMutations.delete(interaction.interaction_id);
        this._interactionAnswers.delete(interaction.interaction_id);
        if (errorCode === "interaction_outcome_unknown") {
          this._assignError("Codex received the response, but its final outcome could not be confirmed. Refresh before continuing.");
        } else if (stillPending) {
          this._assignError(error);
        } else {
          this._assignError("This Codex request is no longer pending.");
        }
        this._render();
        this._focusPrompt();
        return;
      }
      if (interaction.kind === "mcp_form" && errorCode === "mcp_request_invalid") {
        this._interactionMutations.delete(interaction.interaction_id);
        this._assignError("The MCP answer was rejected. Review the fields and try again.");
        this._render();
        return;
      }
      if (INTERACTION_ERROR_CODES.has(errorCode)) {
        mutation.state = "reconciling";
        this._assignError(errorCode === "interaction_outcome_unknown"
          ? "Codex received the response, but its final outcome could not be confirmed. This request stays locked while Home Assistant reconciles it."
          : "This Codex response could not be applied. The request stays locked until Home Assistant refreshes it.");
        this._render();
        return;
      }
      mutation.state = "retryable";
      this._assignError("The Home Assistant response was interrupted. Retry safely with the same request ID.");
      this._render();
    }
  }

  async _refreshInteractions(threadId = this._selectedThreadId) {
    if (!threadId || threadId !== this._selectedThreadId) {
      return [];
    }
    const items = await this._listPendingInteractions(threadId);
    if (threadId === this._selectedThreadId) {
      this._replacePendingInteractions(items);
      this._render();
    }
    return items;
  }

  _replacePendingInteractions(items) {
    const next = Array.isArray(items) ? items : [];
    const nextIds = new Set(next.map((item) => item.interaction_id));
    let resolved = false;
    for (const interaction of this._pendingInteractions) {
      if (!nextIds.has(interaction.interaction_id)) {
        resolved = resolved || (interaction.is_blocking !== false && this._interactionMutations.has(interaction.interaction_id));
        this._interactionMutations.delete(interaction.interaction_id);
        this._interactionAnswers.delete(interaction.interaction_id);
      }
    }
    this._pendingInteractions = next;
    if (resolved) {
      this._focusPrompt();
    }
  }

  async _listPendingInteractions(threadId) {
    if (!this._isSupervisorConnection() || !threadId) {
      return [];
    }
    const response = await this._callWS("list_pending_interactions", { thread_id: threadId });
    const items = Array.isArray(response?.items) ? response.items : [];
    return items
      .map((item) => this._normalizePendingInteraction(item, threadId))
      .filter(Boolean);
  }

  _normalizePendingInteraction(value, threadId) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return null;
    }
    const identifier = (candidate, limit = 256) =>
      typeof candidate === "string" &&
      candidate.length <= limit &&
      /^[A-Za-z0-9_.:-]+$/u.test(candidate)
        ? candidate
        : null;
    const interactionId = identifier(value.interaction_id, 128);
    const actualThreadId = identifier(value.thread_id, 128);
    const kind = ["command_approval", "file_change_approval", "user_input", "mcp_form", "mcp_url"].includes(value.kind)
      ? value.kind
      : null;
    const expiresAt = typeof value.expires_at === "string" && value.expires_at.length <= 64 && Number.isFinite(Date.parse(value.expires_at))
      ? value.expires_at
      : null;
    const allowed = Array.isArray(value.allowed_actions)
      ? [...new Set(value.allowed_actions.filter((action) => ["accept", "decline", "cancel", "answer"].includes(action)))].slice(0, 4)
      : [];
    if (
      !interactionId ||
      actualThreadId !== threadId ||
      !kind ||
      !Number.isSafeInteger(value.event_id) ||
      value.event_id < 0 ||
      // The pending-list route omits unset defaults, including pending status.
      (Object.hasOwn(value, "status") && value.status !== "pending") ||
      !expiresAt ||
      !value.display ||
      typeof value.display !== "object" ||
      Array.isArray(value.display) ||
      (["user_input", "mcp_form"].includes(kind)
        ? !allowed.includes("answer")
        : !allowed.some((action) => ["accept", "decline", "cancel"].includes(action)))
    ) {
      return null;
    }
    return {
      interaction_id: interactionId,
      kind,
      thread_id: actualThreadId,
      event_id: value.event_id,
      status: "pending",
      is_blocking: typeof value.is_blocking === "boolean" ? value.is_blocking : true,
      expires_at: expiresAt,
      display: { ...value.display },
      authorization_url: kind === "mcp_url" ? value.authorization_url : null,
      allowed_actions: allowed,
    };
  }

  _scheduleInteractionExpiryRefresh() {
    if (this._interactionExpiryTimer || !this._pendingInteractions.length) {
      return;
    }
    const now = Date.now();
    const expiry = Math.min(...this._pendingInteractions.map((item) => Date.parse(item.expires_at)));
    const remaining = expiry - now;
    const delay = remaining <= 0
      ? 5000
      : Math.max(250, Math.min(2147483647, remaining + 25));
    this._interactionExpiryTimer = window.setTimeout(async () => {
      this._interactionExpiryTimer = null;
      if (!this._selectedThreadId) {
        return;
      }
      this._renderInteractions();
      try {
        await this._refreshInteractions(this._selectedThreadId);
      } catch {
        this._scheduleInteractionExpiryRefresh();
      }
    }, delay);
  }

  _clearInteractionExpiryTimer() {
    if (this._interactionExpiryTimer) {
      window.clearTimeout(this._interactionExpiryTimer);
      this._interactionExpiryTimer = null;
    }
  }

  _focusPrompt() {
    const prompt = this.shadowRoot.getElementById("prompt-input");
    if (prompt && !prompt.disabled) {
      prompt.focus();
    }
  }

  _createClientRequestId(prefix = "request") {
    return `${prefix}-${this._createRandomUuid()}`;
  }

  _createRandomUuid() {
    const uuid = globalThis.crypto?.randomUUID?.();
    if (uuid) return uuid;
    if (!globalThis.crypto?.getRandomValues) throw new Error("Secure random numbers are unavailable in this browser");
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  _bridgeErrorCode(error) {
    const candidates = [
      error?.code,
      error?.body?.code,
      error?.body?.error?.code,
      error?.error?.code,
    ];
    return candidates.find((value) => typeof value === "string") || "";
  }

  _isSupervisorConnection() {
    return this._config?.connection_type === "supervisor" && Number(this._config?.api_version) === 1;
  }

  _isLegacyConnection() {
    return !this._isSupervisorConnection() && Boolean(this._config);
  }

  _authViewModel() {
    return getAuthViewModel({
      ...(this._status?.auth || {}),
      account: this._status?.account || {},
      signedOutConfirmed: this._confirmSignOut,
    });
  }

  _runtimeViewModel() {
    const diagnostics = this._status?.diagnostics || {};
    const bridgeReady = Boolean(this._status);
    return getRuntimeStripViewModel({
      api_version: this._config?.api_version,
      connection_type: this._config?.connection_type,
      app: {
        connected: this._isSupervisorConnection() && bridgeReady,
        version: diagnostics.app_version,
      },
      integration: {
        ready: Boolean(this._config),
        version: PANEL_VERSION,
      },
      bridge_ready: bridgeReady,
      codex_ready: bridgeReady && Boolean(diagnostics.active_codex_version || diagnostics.bundled_codex_version),
      diagnostics: {
        bridge_version: diagnostics.bridge_version,
        app_server_version: diagnostics.active_codex_version || diagnostics.bundled_codex_version,
      },
    });
  }

  _renderRuntimeSurface() {
    const container = this.shadowRoot.getElementById("runtime-strip");
    renderRuntimeStrip(container, this._runtimeViewModel());
  }

  _renderOnboardingSurface() {
    const shell = this.shadowRoot.getElementById("onboarding-shell");
    const model = getOnboardingViewModel({
      appConnected: this._isSupervisorConnection() && Boolean(this._status),
      integrationReady: Boolean(this._config),
      bridgeReady: Boolean(this._status),
      signedIn: this._authViewModel().signedIn,
      workspaceReady: this._projects.some((project) => project.kind === "project" && !project.archived_at),
      threadCount: this._threads.filter((thread) => !thread.archived_at).length,
    });
    shell.classList.toggle("hidden", this._isLegacyConnection());
    this.shadowRoot.getElementById("onboarding-title").textContent = model.complete
      ? "Home Assistant setup complete"
      : "Finish setup in Home Assistant";
    this.shadowRoot.getElementById("onboarding-summary").textContent = model.complete
      ? "The App, Integration, workspace, and ChatGPT account are ready."
      : "No Bridge address or account credential is exposed to this browser.";
    renderOnboarding(this.shadowRoot.getElementById("onboarding"), model);
  }

  _renderAuthSurface() {
    const container = this.shadowRoot.getElementById("auth-panel");
    if (this._isLegacyConnection()) {
      const card = document.createElement("section");
      card.className = "auth-card";
      card.append(
        this._textElement("strong", "", "Account controls need the Home Assistant App"),
        this._textElement(
          "p",
          "",
          "This older connection can show chats, but ChatGPT sign-in and sign-out are available only through the private Home Assistant App."
        )
      );
      container.replaceChildren(card);
      return;
    }
    renderAuth(container, this._authViewModel());
    if (this._authActionPending) {
      for (const button of container.querySelectorAll("button[data-action]")) {
        button.disabled = true;
      }
    }
  }

  _projectFormRenderKey() {
    return JSON.stringify({
      mode: this._projectFormMode,
      editingProjectId: this._editingProjectId,
      browsePath: this._browseState?.path || "",
      browseParent: this._browseState?.parent_path || "",
      browseDirectories: (this._browseState?.directories || []).map((entry) => [entry.name, entry.path]),
      model: this._projectForm.defaultModel,
      thinking: this._projectForm.defaultThinkingLevel,
      models: this._modelRecords(),
    });
  }

  _renderProjectForm() {
    const panel = this.shadowRoot.getElementById("project-form-panel");
    panel.classList.toggle("visible", this._showProjectForm);
    if (!this._showProjectForm) {
      panel.replaceChildren();
      this._renderedProjectFormKey = "";
      return;
    }

    const isEditMode = this._projectFormMode === "edit";
    const formKey = this._projectFormRenderKey();
    if (formKey === this._renderedProjectFormKey && panel.childElementCount) {
      return;
    }

    panel.replaceChildren();
    const titleBlock = document.createElement("div");
    titleBlock.className = "title-block";
    titleBlock.append(
      this._textElement("span", "eyeline", isEditMode ? "Edit project" : "New project"),
      this._textElement("span", "title", isEditMode ? "Project settings" : "Create project")
    );
    const nameInput = this._input("field", "project-name-input", "Project name", this._projectForm.name, "Project name");
    panel.append(titleBlock, nameInput);

    if (isEditMode) {
      const rootInput = this._input(
        "field",
        "project-root-input",
        "team/project",
        this._projectForm.rootPath,
        "Workspace path"
      );
      const fieldGrid = document.createElement("div");
      fieldGrid.className = "field-grid";
      const modelSelect = this._select("field-select stable-select", "project-model-select", "Default model");
      this._appendModelOptions(modelSelect, this._projectForm.defaultModel);
      const thinkingSelect = this._select(
        "field-select stable-select",
        "project-thinking-select",
        "Default thinking level"
      );
      this._appendThinkingOptions(thinkingSelect, this._projectForm.defaultThinkingLevel, this._projectForm.defaultModel);
      fieldGrid.append(modelSelect, thinkingSelect);

      const browserCard = document.createElement("div");
      browserCard.className = "browser-card";
      const browseActions = document.createElement("div");
      browseActions.className = "browser-actions";
      for (const [action, label] of [["browse-current", "Browse"], ["browse-up", "Up"], ["browse-roots", "Workspace root"]]) {
        const button = this._actionButton("text-button", action);
        button.textContent = label;
        browseActions.append(button);
      }
      const browseList = document.createElement("div");
      browseList.className = "browse-list";
      const directories = this._browseState?.directories || [];
      if (directories.length) {
        for (const entry of directories) {
          const entryButton = this._actionButton("browse-row", "browse-entry");
          entryButton.dataset.path = String(entry.path || "");
          entryButton.textContent = entry.name || "";
          browseList.append(entryButton);
        }
      } else {
        browseList.append(this._textElement("div", "empty-note", "Browse a path to list folders."));
      }
      const folderActions = document.createElement("div");
      folderActions.className = "browser-actions";
      const folderInput = this._input(
        "field",
        "folder-name-input",
        "New folder name",
        this._folderDraft,
        "New folder name"
      );
      const createFolder = this._actionButton("text-button", "create-folder");
      createFolder.textContent = "Create folder";
      folderActions.append(folderInput, createFolder);
      browserCard.append(
        this._textElement("span", "browser-label", "App workspace browser"),
        this._textElement("div", "meta-line", this._workspaceLabel(this._browseState?.path, "No folder loaded yet")),
        browseActions,
        browseList,
        folderActions
      );
      panel.append(rootInput, fieldGrid, browserCard);
    }

    const formActions = document.createElement("div");
    formActions.className = "form-actions";
    const save = this._actionButton("send-button", "save-project");
    this._setTrustedButtonContent(save, icons.save, isEditMode ? "Update project" : "Create project");
    const close = this._actionButton("text-button", "cancel-project-form");
    close.textContent = "Close";
    formActions.append(save, close);
    panel.append(formActions);
    this._renderedProjectFormKey = formKey;
  }

  _renderThreadForm() {
    const panel = this.shadowRoot.getElementById("thread-form-panel");
    panel.classList.toggle("visible", this._showThreadForm);
    if (!this._showThreadForm) {
      panel.replaceChildren();
      this._renderedThreadFormKey = "";
      return;
    }

    const targetProject = this._threadForm.projectId
      ? this._projects.find((project) => project.project_id === this._threadForm.projectId) || null
      : this._directProject();
    const isDirect = !this._threadForm.projectId || targetProject?.kind === "direct";
    const isEdit = Boolean(this._threadForm.threadId);
    const formKey = JSON.stringify({
      threadId: this._threadForm.threadId || "",
      projectId: this._threadForm.projectId || "",
      targetProjectId: targetProject?.project_id || "",
      targetProjectName: targetProject?.name || "",
      targetProjectPath: targetProject?.root_path || "",
      isDirect,
    });
    if (formKey === this._renderedThreadFormKey && panel.childElementCount) {
      return;
    }
    panel.replaceChildren();
    const titleBlock = document.createElement("div");
    titleBlock.className = "title-block";
    titleBlock.append(
      this._textElement("span", "eyeline", isEdit ? "Chat settings" : isDirect ? "New direct chat" : "New project chat"),
      this._textElement("span", "title", isEdit ? this._threadForm.title : targetProject?.name || "Choose a target")
    );
    const titleInput = this._input("field", "thread-title-input", "Chat title", this._threadForm.title, "Chat title");
    const modeSelect = this._select("field-select stable-select", "thread-mode-select", "Chat permission mode");
    modeSelect.setAttribute("aria-describedby", "thread-mode-description");
    for (const option of MODE_OPTIONS.filter((option) => option.value !== HOST_MODE || this._config?.capabilities?.includes("host_access_v1"))) {
      this._appendOption(modeSelect, option.value, option.label, option.value === this._threadForm.mode);
    }
    const modeDescription = document.createElement("ul");
    modeDescription.id = "thread-mode-description";
    modeDescription.className = "mode-boundaries";
    for (const option of MODE_OPTIONS.filter((option) => option.value !== HOST_MODE || this._config?.capabilities?.includes("host_access_v1"))) {
      const item = document.createElement("li");
      const label = document.createElement("strong");
      label.textContent = `${option.label}: `;
      item.append(label, document.createTextNode(option.description));
      modeDescription.append(item);
    }
    const formActions = document.createElement("div");
    formActions.className = "form-actions";
    const save = this._actionButton("send-button", "save-thread");
    this._setTrustedButtonContent(save, icons.save, isEdit ? "Save changes" : "Create chat");
    const close = this._actionButton("text-button", "cancel-thread-form");
    close.textContent = "Close";
    formActions.append(save, close);
    panel.append(
      titleBlock,
      titleInput,
      modeSelect,
      modeDescription,
      this._textElement(
        "div",
        "meta-line",
        this._workspaceLabel(targetProject?.root_path, "Pick a project or direct chat context first.")
      ),
      formActions
    );
    this._renderedThreadFormKey = formKey;
  }

  _isRefreshLockTarget(target) {
    if (!(target instanceof HTMLElement)) {
      return false;
    }
    if (
      target.closest("[data-interaction-id]")
      && ["BUTTON", "INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)
    ) {
      return true;
    }
    if (target.classList.contains("stable-select")) {
      return true;
    }
    if (!["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) {
      return false;
    }
    return Boolean(target.closest("#thread-form-panel, #project-form-panel"));
  }

  _clipboardFiles(clipboardData) {
    if (!clipboardData?.items?.length) {
      return [];
    }
    const files = [];
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind !== "file") {
        continue;
      }
      const rawFile = item.getAsFile();
      if (!rawFile) {
        continue;
      }
      files.push(this._normalizeClipboardFile(rawFile, files.length));
    }
    return files;
  }

  _normalizeClipboardFile(file, index = 0) {
    if (file.name) {
      return file;
    }
    const extension = this._extensionFromMime(file.type);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const filename = `clipboard-${stamp}${index ? `-${index + 1}` : ""}.${extension}`;
    return new File([file], filename, {
      type: file.type || "application/octet-stream",
      lastModified: Date.now(),
    });
  }

  _extensionFromMime(mimeType) {
    const map = {
      "image/png": "png",
      "image/jpeg": "jpg",
      "image/webp": "webp",
      "image/gif": "gif",
      "image/bmp": "bmp",
    };
    return map[mimeType] || "bin";
  }

  _renderNavigationSections() {
    this._renderAttentionInbox();
    void this._loadAttentionInbox();
    const selectedRun = this._runActivityForThread();
    const key = JSON.stringify([
      this._projects,
      this._threads,
      this._searchQuery,
      this._collapsedProjects,
      this._expandedProjectActions,
      this._collapsedSections,
      this._selectedProjectId,
      this._selectedThreadId,
      selectedRun.state,
      selectedRun.busy,
      this._isLegacyConnection(),
    ]);
    if (key === this._renderedNavigationKey) {
      this._refreshNavigationTimes();
      return;
    }
    this._renderedNavigationKey = key;
    this._chatContextMenu.renderNavigation();
    this._renderDirectSection();
    this._renderAssistantSection();
    this._renderProjectList();
    this._renderArchivedSection();
    if (!this._chatContextMenu.menu.hidden) this._chatContextMenu.syncTrigger();
  }

  _refreshNavigationTimes() {
    const threads = new Map(this._threads.map((thread) => [String(thread.thread_id), thread]));
    for (const select of this.shadowRoot.querySelectorAll(".chat-select[data-thread-id]")) {
      const thread = threads.get(select.dataset.threadId);
      if (!thread) continue;
      const meta = `${thread.effective_model} / ${thread.effective_thinking_level}`;
      const timestamp = this._timeAgo(thread.updated_at || thread.created_at);
      const title = `${thread.title || "Untitled chat"} · ${meta} · ${timestamp}`;
      if (select.dataset.tooltip !== title) this._setTooltipTarget(select, title);
    }
  }

  _renderDirectSection() {
    const section = this.shadowRoot.getElementById("direct-section");
    const directThreads = this._directThreads(false);
    const searchActive = Boolean(this._searchQuery.trim());
    const collapsed = Boolean(this._collapsedSections.direct) && !searchActive;

    if (searchActive && !directThreads.length) {
      section.replaceChildren();
      return;
    }

    section.replaceChildren();
    const sectionHead = document.createElement("div");
    sectionHead.className = `section-head${collapsed ? " compact" : ""}`;
    const toggle = this._actionButton(
      "section-head-button",
      "toggle-section",
      `${collapsed ? "Expand" : "Collapse"} Direct chats ${directThreads.length}`
    );
    toggle.dataset.section = "direct";
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.setAttribute("aria-controls", "direct-chat-list");
    const titleLine = this._sectionTitleLine(
      collapsed ? icons.chevronRight : icons.chevronDown,
      icons.chat,
      "Direct chats"
    );
    titleLine.append(this._textElement("span", "section-count", ` ${directThreads.length} `));
    toggle.append(titleLine);
    sectionHead.append(toggle);
    section.append(sectionHead);
    const chatList = document.createElement("div");
    chatList.id = "direct-chat-list";
    chatList.className = "chat-list direct-chat-list";
    chatList.hidden = collapsed;
    if (directThreads.length) {
      for (const thread of directThreads) {
        chatList.append(this._threadRow(thread));
      }
    } else {
      chatList.append(this._textElement("div", "empty-note", "No direct chats yet."));
    }
    section.append(chatList);
  }

  _renderAssistantSection() {
    const section = this.shadowRoot.getElementById("assistant-section");
    const threads = this._assistantThreads();
    section.replaceChildren();
    if (!threads.length) return;

    const searchActive = Boolean(this._searchQuery.trim());
    const collapsed = Boolean(this._collapsedSections.assistant) && !searchActive;
    const head = document.createElement("div");
    head.className = `section-head${collapsed ? " compact" : ""}`;
    const toggle = this._actionButton("section-head-button", "toggle-section", `${collapsed ? "Expand" : "Collapse"} HA Assistant Chats ${threads.length}`);
    toggle.dataset.section = "assistant";
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.setAttribute("aria-controls", "assistant-chat-list");
    const title = this._sectionTitleLine(collapsed ? icons.chevronRight : icons.chevronDown, icons.folder, "HA Assistant Chats");
    title.append(this._textElement("span", "section-count", ` ${threads.length} `));
    toggle.append(title);
    head.append(toggle);
    section.append(head);
    const list = document.createElement("div");
    list.id = "assistant-chat-list";
    list.className = "chat-list direct-chat-list";
    list.hidden = collapsed;
    if (!collapsed) {
      const assistantProjects = this._projects.filter((project) => project.kind !== "direct" && this._projectHasOnlyAssistantChats(project) && threads.some((thread) => thread.project_id === project.project_id));
      const assistantProjectIds = new Set(assistantProjects.map((project) => project.project_id));
      for (const thread of threads.filter((item) => this._threadIsPrimaryActive(item) && !assistantProjectIds.has(item.project_id))) list.append(this._threadRow(thread));
      for (const project of assistantProjects.filter((item) => !item.archived_at)) list.append(this._projectSection(project, { assistant: true }));

      const archived = threads.filter((item) => !this._threadIsPrimaryActive(item));
      if (archived.length) {
        const archiveCollapsed = Boolean(this._collapsedSections.assistantArchived) && !searchActive;
        const archiveToggle = this._actionButton("section-head-button", "toggle-section", `${archiveCollapsed ? "Expand" : "Collapse"} Archived ${archived.length}: HA Assistant Chats`);
        archiveToggle.dataset.section = "assistantArchived";
        archiveToggle.setAttribute("aria-expanded", String(!archiveCollapsed));
        archiveToggle.setAttribute("aria-controls", "assistant-archived-chat-list");
        const archiveTitle = this._sectionTitleLine(archiveCollapsed ? icons.chevronRight : icons.chevronDown, icons.archive, "Archived");
        archiveTitle.append(this._textElement("span", "section-count", ` ${archived.length} `));
        archiveToggle.append(archiveTitle);
        list.append(archiveToggle);
        const archiveList = document.createElement("div");
        archiveList.id = "assistant-archived-chat-list";
        archiveList.className = "chat-list";
        archiveList.hidden = archiveCollapsed;
        const archivedAssistantProjects = assistantProjects.filter((item) => item.archived_at);
        const archivedAssistantProjectIds = new Set(archivedAssistantProjects.map((project) => project.project_id));
        for (const project of archivedAssistantProjects) archiveList.append(this._projectSection(project, { assistant: true, archived: true, includeArchivedThreads: true }));
        const restoredProjectActions = new Set();
        for (const thread of archived.filter((item) => !archivedAssistantProjectIds.has(item.project_id))) {
          archiveList.append(this._threadRow(thread, { archived: true }));
          const project = this._projects.find((item) => item.project_id === thread.project_id && item.archived_at);
          if (project && !restoredProjectActions.has(project.project_id)) {
            restoredProjectActions.add(project.project_id);
            const restore = this._actionButton("rail-menu-item", "restore-project", `Restore ${project.name || "archived"} project`);
            restore.dataset.projectId = String(project.project_id);
            this._setTrustedButtonContent(restore, icons.restore, `Restore ${project.name || "archived"} project`);
            archiveList.append(restore);
          }
        }
        list.append(archiveList);
      }
    }
    section.append(list);
  }

  _renderProjectList() {
    const section = this.shadowRoot.getElementById("project-section");
    const projects = this._projects.filter((project) => project.kind !== "direct" && !project.archived_at && !this._projectHasOnlyAssistantChats(project));
    const visibleProjects = projects.filter((project) => this._projectIsVisible(project));

    section.replaceChildren();
    const sectionHead = document.createElement("div");
    sectionHead.className = "section-head compact";
    sectionHead.append(this._sectionTitleLine(null, icons.folder, "Projects"));
    const newProject = this._actionButton(
      "icon-button small section-action",
      "toggle-project-form",
      "New project"
    );
    newProject.id = "new-project-button";
    this._setTrustedButtonContent(newProject, icons.plus);
    sectionHead.append(newProject);
    section.append(sectionHead);
    if (!projects.length) {
      if (!this._searchQuery.trim()) {
        section.append(this._textElement("div", "empty-note section-empty", "No projects yet."));
      }
      return;
    }

    const projectList = document.createElement("div");
    projectList.className = "project-list";
    if (visibleProjects.length) {
      for (const project of visibleProjects) {
        projectList.append(this._projectSection(project));
      }
    }
    section.append(projectList);
  }

  _projectSection(project, { archived = false, includeArchivedThreads = false, assistant = false } = {}) {
    const threads = assistant
      ? this._assistantThreads().filter((thread) => thread.project_id === project.project_id && (includeArchivedThreads || !thread.archived_at))
      : this._projectThreads(project.project_id, includeArchivedThreads);
    const searchActive = Boolean(this._searchQuery.trim());
    const collapsed = Boolean(this._collapsedProjects[project.project_id]) && !searchActive;
    const active = this._selectedProjectId === project.project_id || this._activeThread?.project_id === project.project_id;
    const chatCount = threads.length === 1 ? "1 chat" : `${threads.length} chats`;
    const shell = document.createElement("section");
    shell.className = `project-shell${archived ? " archived" : ""}`;
    const projectHead = document.createElement("div");
    projectHead.className = `project-head${active ? " active" : ""}`;
    const chatListId = this._projectChatListId(project.project_id);
    const collapse = this._actionButton(
      "icon-button small project-collapse-button",
      "toggle-project-collapse",
      `${collapsed ? "Expand" : "Collapse"} ${project.name || "project"}`
    );
    collapse.dataset.projectId = String(project.project_id || "");
    collapse.setAttribute("aria-expanded", String(!collapsed));
    collapse.setAttribute("aria-controls", chatListId);
    this._setTrustedButtonContent(collapse, collapsed ? icons.chevronRight : icons.chevronDown);

    const projectButton = this._actionButton(
      "project-button",
      "select-project",
      `Select ${project.name || "project"}, ${chatCount}`
    );
    projectButton.dataset.projectId = String(project.project_id || "");
    if (assistant) projectButton.dataset.assistantProject = "true";
    this._setTooltipTarget(projectButton, `${project.name || "Untitled project"} · ${chatCount}`);
    const titleLine = document.createElement("span");
    titleLine.className = "section-title-line";
    const projectName = this._textElement("span", "project-name", project.name || "Untitled project");
    this._appendTrustedIcon(titleLine, icons.folder);
    titleLine.append(projectName);
    projectButton.append(titleLine);

    const projectActions = document.createElement("div");
    projectActions.className = "project-actions";

    const secondaryActions = project.kind === "project"
      ? archived
        ? [["restore-project", "Restore project", icons.restore], ["delete-project", "Delete project", icons.trash]]
        : [
            ["new-chat", "New chat", icons.plus],
            ...(this._isLegacyConnection() ? [] : [["edit-project", "Edit project", icons.edit]]),
            ["archive-project", "Archive project", icons.archive],
            ["delete-project", "Delete project", icons.trash],
          ]
      : [];
    if (secondaryActions.length) {
      const expanded = Boolean(this._expandedProjectActions[project.project_id]);
      const secondaryId = `project-secondary-actions-${project.project_id}`;
      const more = this._actionButton(
        "icon-button small project-actions-toggle",
        "toggle-project-actions",
        `${expanded ? "Hide" : "Show"} more actions for ${project.name || "project"}`
      );
      more.dataset.projectId = String(project.project_id || "");
      more.id = `project-actions-toggle-${project.project_id}`;
      more.setAttribute("aria-expanded", String(expanded));
      more.setAttribute("aria-controls", secondaryId);
      more.setAttribute("aria-haspopup", "true");
      this._setTrustedButtonContent(more, icons.more);
      projectActions.append(more);

      const secondary = document.createElement("div");
      secondary.id = secondaryId;
      secondary.className = "rail-action-menu project-secondary-actions";
      secondary.setAttribute("aria-label", `Actions for ${project.name || "project"}`);
      secondary.hidden = !expanded;
      for (const [action, label, icon] of secondaryActions) {
        const button = this._actionButton("rail-menu-item", action, label);
        button.dataset.projectId = String(project.project_id || "");
        this._setTrustedButtonContent(button, icon, label);
        secondary.append(button);
      }
      projectHead.append(secondary);
    }
    projectHead.prepend(collapse, projectButton, projectActions);
    shell.append(projectHead);
    const chatList = document.createElement("div");
    chatList.id = chatListId;
    chatList.className = "chat-list";
    chatList.hidden = collapsed;
    if (threads.length) {
      for (const thread of threads) {
        chatList.append(this._threadRow(thread, { archived: Boolean(thread.archived_at) || (assistant && archived) }));
      }
    } else {
      chatList.append(this._textElement("div", "empty-note", assistant ? "No active chats." : "No chats yet."));
    }
    shell.append(chatList);
    return shell;
  }

  _renderArchivedSection() {
    const section = this.shadowRoot.getElementById("archived-section");
    const archivedProjects = this._projects.filter((project) => Boolean(project.archived_at) && this._projectMatchesQuery(project));
    const archivedProjectIds = new Set(archivedProjects.map((project) => project.project_id));
    const archivedThreads = this._threads.filter(
      (thread) =>
        Boolean(thread.archived_at) &&
        !this._isAssistantThread(thread) &&
        !archivedProjectIds.has(thread.project_id) &&
        this._threadMatchesQuery(thread)
    );
    const searchActive = Boolean(this._searchQuery.trim());
    const collapsed = Boolean(this._collapsedSections.archived) && !searchActive;

    if (!archivedProjects.length && !archivedThreads.length) {
      section.replaceChildren();
      return;
    }

    section.replaceChildren();
    const sectionHead = document.createElement("div");
    sectionHead.className = `section-head${collapsed ? " compact" : ""}`;
    const toggle = this._actionButton(
      "section-head-button",
      "toggle-section",
      `${collapsed ? "Expand" : "Collapse"} Archived ${archivedProjects.length + archivedThreads.length}: chats`
    );
    toggle.dataset.section = "archived";
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.setAttribute("aria-controls", "archived-chat-list");
    const titleLine = this._sectionTitleLine(
      collapsed ? icons.chevronRight : icons.chevronDown,
      icons.archive,
      "Archived"
    );
    titleLine.append(
      this._textElement("span", "section-count", ` ${archivedProjects.length + archivedThreads.length} `)
    );
    toggle.append(titleLine);
    sectionHead.append(toggle);
    section.append(sectionHead);
    const chatList = document.createElement("div");
    chatList.id = "archived-chat-list";
    chatList.className = "archive-list";
    chatList.hidden = collapsed;
    for (const project of archivedProjects) {
      chatList.append(this._projectSection(project, { archived: true, includeArchivedThreads: true }));
    }
    for (const thread of archivedThreads) {
      chatList.append(this._threadRow(thread, { archived: true }));
    }
    section.append(chatList);
  }

  _renderNavigationEmptyState() {
    const empty = this.shadowRoot.getElementById("rail-search-empty");
    const query = this._searchQuery.trim();
    if (!query) {
      empty.hidden = true;
      empty.textContent = "";
      return;
    }
    const activeProjects = this._projects.filter(
      (project) => project.kind !== "direct" && !project.archived_at && this._projectIsVisible(project)
    );
    const archivedProjects = this._projects.filter(
      (project) => Boolean(project.archived_at) && this._projectMatchesQuery(project)
    );
    const archivedProjectIds = new Set(archivedProjects.map((project) => project.project_id));
    const archivedThreads = this._threads.filter(
      (thread) => Boolean(thread.archived_at)
        && !this._isAssistantThread(thread)
        && !archivedProjectIds.has(thread.project_id)
        && this._threadMatchesQuery(thread)
    );
    const hasMatch = Boolean(
      this._directThreads(false).length
      || this._assistantThreads().length
      || activeProjects.length
      || archivedProjects.length
      || archivedThreads.length
    );
    empty.hidden = hasMatch;
    empty.textContent = hasMatch ? "" : `No chats or projects match “${query}”.`;
  }

  _threadRow(thread, { archived = false } = {}) {
    const activity = this._runActivityForThread(thread);
    const statusClass = activity.busy ? "running" : activity.state === "failed" || thread.status === "error" ? "error" : "idle";
    const meta = `${thread.effective_model} / ${thread.effective_thinking_level}`;
    const timestamp = this._timeAgo(thread.updated_at || thread.created_at);
    const statusLabel = this._threadStatusLabel(thread, activity) || "Ready";
    const selected = thread.thread_id === this._selectedThreadId;
    const expanded = !this._chatContextMenu.menu.hidden && this._chatContextMenu.threadId === thread.thread_id;
    const row = document.createElement("div");
    row.className = `chat-row${selected ? " selected" : ""}${archived ? " archived" : ""}${thread.unread ? " unread" : ""}${expanded ? " actions-open" : ""}`;
    row.dataset.chatThreadId = String(thread.thread_id || "");
    const select = this._actionButton(
      `chat-select${selected ? " active" : ""}`,
      "select-thread",
      `${thread.unread ? "Unread, " : ""}Select chat ${thread.title || "Untitled chat"}, ${meta}, ${statusLabel.toLowerCase()}`
    );
    select.dataset.threadId = String(thread.thread_id || "");
    this._setTooltipTarget(select, `${thread.title || "Untitled chat"} · ${meta} · ${timestamp}`);
    if (selected) {
      select.setAttribute("aria-current", "page");
    }
    const status = document.createElement("span");
    status.className = `status-pill ${statusClass}`;
    status.setAttribute("aria-hidden", "true");
    select.append(this._textElement("span", "thread-name", thread.title || "Untitled chat"), status);
    const rowActions = document.createElement("div");
    rowActions.className = "row-actions";
    const menuId = "chat-context-menu";
    const more = this._actionButton(
      "icon-button small thread-actions-toggle",
      "toggle-thread-actions",
      `${expanded ? "Hide" : "Show"} actions for ${thread.title || "chat"}`
    );
    more.dataset.threadId = String(thread.thread_id || "");
    more.id = `thread-actions-toggle-${thread.thread_id}`;
    more.setAttribute("aria-expanded", String(expanded));
    more.setAttribute("aria-controls", menuId);
    more.setAttribute("aria-haspopup", "true");
    this._setTrustedButtonContent(more, icons.more);
    rowActions.append(more);

    row.append(select, rowActions);
    return row;
  }

  _renderToolbar() {
    const container = this.shadowRoot.getElementById("compact-toolbar");
    const limits = this._status?.limits;
    const updateLimits = (button) => {
      if (!button) return;
      const summary = this._compactLimitsSummary(limits);
      const description = `${summary}. ${this._limitsFootnote(limits)}`;
      button.textContent = summary;
      button.setAttribute("aria-label", `Open usage details. ${description}`);
      button.title = description;
      this._setTooltipTarget(button, description);
    };
    updateLimits(container.querySelector(".composer-limits-button"));
    const focused = this.shadowRoot.activeElement;
    if (focused instanceof HTMLElement && container.contains(focused) && focused.tagName === "SELECT") {
      return;
    }
    const thread = this._activeThread;
    const project = this._activeProject();
    const modelRecords = this._modelRecords();
    const effectiveModel = thread?.model_override || thread?.effective_model || project?.default_model || this._defaultModel();
    const thinkingLevels = this._thinkingLevelsForModel(effectiveModel, thread?.thinking_override || null);
    const toolbarKey = JSON.stringify({
      threadId: thread?.thread_id || null,
      projectId: project?.project_id || null,
      modelOverride: thread?.model_override || null,
      thinkingOverride: thread?.thinking_override || null,
      effectiveModel,
      effectiveThinking: thread?.effective_thinking_level || null,
      defaultModel: project?.default_model || null,
      defaultThinking: project?.default_thinking_level || null,
      modelRecords,
      thinkingLevels,
    });
    if (toolbarKey === this._renderedToolbarKey) {
      return;
    }

    const modelValue = thread?.model_override || "";
    const thinkingValue = thread?.thinking_override || "";
    container.replaceChildren();

    const limitsUtility = document.createElement("div");
    limitsUtility.className = "composer-utility composer-limits";
    limitsUtility.append(this._textElement("span", "composer-utility-label", "Limits"));
    const limitsButton = this._actionButton("composer-limits-button", "open-usage", "Open usage details");
    updateLimits(limitsButton);
    limitsUtility.append(limitsButton);

    const modelUtility = this._toolbarUtility("Model", thread, () => {
      const select = this._select("compact-select stable-select", "thread-model-select", "Chat model override");
      this._appendOption(select, "", project?.default_model ? `Inherit (${project.default_model})` : "Inherit default", !modelValue);
      this._appendModelOptions(select, modelValue);
      return select;
    });
    const thinkingUtility = this._toolbarUtility("Thinking", thread, () => {
      const select = this._select("compact-select stable-select", "thread-thinking-select", "Chat thinking level override");
      this._populateThreadThinkingSelect(
        select,
        thinkingValue || null,
        effectiveModel,
        project?.default_thinking_level || null,
        thinkingLevels
      );
      return select;
    });
    container.append(limitsUtility, modelUtility, thinkingUtility);
    this._renderedToolbarKey = toolbarKey;
  }

  _compactLimitsSummary(limits) {
    const shortWindow = limits?.available && !limits?.primary && limits?.secondary
      ? "5h off"
      : `5h ${limits?.primary ? this._formatPercent(limits.primary.remaining_percent) : "--"}`;
    const weeklyWindow = `Week ${limits?.secondary ? this._formatPercent(limits.secondary.remaining_percent) : "--"}`;
    return `${shortWindow} · ${weeklyWindow}`;
  }

  _compactLimitCard(label, windowInfo, emptyLabel = "Unavailable") {
    const card = document.createElement("div");
    card.className = "mini-limit";
    card.setAttribute("role", "note");
    const head = document.createElement("div");
    head.className = "mini-limit-head";
    const fill = document.createElement("span");
    fill.className = "mini-limit-fill";
    const bar = document.createElement("span");
    bar.className = "mini-limit-bar";
    bar.append(fill);
    if (!windowInfo) {
      fill.style.setProperty("--limit-width", "0%");
      fill.style.setProperty("--limit-color", "var(--muted-color)");
      head.append(this._textElement("span", "mini-limit-name", label), this._textElement("span", "limit-value", "--"));
      const reset = this._textElement("span", "limit-subline", emptyLabel);
      const tooltip = `${label}: ${emptyLabel}.`;
      card.setAttribute("aria-label", tooltip);
      this._setTooltipTarget(card, tooltip);
      card.append(head, bar, reset);
      return card;
    }
    const remaining = typeof windowInfo.remaining_percent === "number" ? Math.max(0, Math.min(100, windowInfo.remaining_percent)) : 0;
    const limitColor =
      remaining <= 15
        ? "var(--danger-color)"
        : remaining <= 35
          ? "var(--brand-amber)"
          : "var(--brand-emerald)";
    fill.style.setProperty("--limit-width", `${remaining.toFixed(0)}%`);
    fill.style.setProperty("--limit-color", limitColor);
    head.append(
      this._textElement("span", "mini-limit-name", label),
      this._textElement("span", "limit-value", this._formatPercent(windowInfo.remaining_percent))
    );
    const reset = this._formatReset(windowInfo.resets_at);
    const tooltip = `${label}: ${this._formatPercent(windowInfo.remaining_percent)} remaining. Resets ${reset}.`;
    card.setAttribute("aria-label", tooltip);
    this._setTooltipTarget(card, tooltip);
    card.append(head, bar, this._textElement("span", "limit-subline", reset));
    return card;
  }

  _limitsFootnote(limits) {
    if (!limits) {
      return "No limit snapshot yet.";
    }
    if (limits.blocked) {
      return "Codex usage limits have been reached.";
    }
    const normalizedPlan = normalizePlanType(limits.plan_type);
    const plan = normalizedPlan === "Unknown" ? "Codex" : normalizedPlan;
    const updated = limits.updated_at ? this._timeAgo(limits.updated_at) : "now";
    return `${plan} usage snapshot ${updated}`;
  }

  _renderStatusBanner() {
    const banner = this.shadowRoot.getElementById("status-banner");
    const state = this._statusBannerState();
    if (!state || state.key === this._dismissedBannerKey) {
      this._renderedStatusBannerKey = "";
      banner.className = "status-banner";
      banner.replaceChildren();
      return;
    }
    const actions = state.actions || [];
    const renderKey = `${state.key}:${actions.map((action) => `${action.action}:${action.label}`).join("|")}`;
    if (this._renderedStatusBannerKey === renderKey && banner.classList.contains("visible")) {
      for (const button of banner.querySelectorAll(".banner-action")) {
        button.disabled = this._authActionPending && AUTH_ACTION_IDS.has(button.dataset.action);
      }
      return;
    }
    this._renderedStatusBannerKey = renderKey;
    banner.className = `status-banner visible ${state.tone}`;
    banner.replaceChildren();
    const icon = document.createElement("span");
    icon.className = "banner-icon";
    this._appendTrustedIcon(icon, icons.alert);
    const content = document.createElement("div");
    content.className = "banner-content";
    content.append(
      this._textElement("strong", "banner-title", state.title),
      this._textElement("span", "banner-message", state.message)
    );
    if (actions.length) {
      const actionContainer = document.createElement("div");
      actionContainer.className = "banner-actions";
      for (const action of actions) {
        const button = this._actionButton(`banner-action${action.primary ? " primary" : ""}`, action.action);
        button.textContent = action.label;
        if (this._authActionPending && AUTH_ACTION_IDS.has(action.action)) {
          button.disabled = true;
        }
        actionContainer.append(button);
      }
      banner.append(actionContainer);
    }
    const dismiss = this._actionButton("banner-dismiss", "dismiss-banner", "Dismiss");
    this._appendTrustedIcon(dismiss, icons.close);
    banner.prepend(icon, content);
    banner.append(dismiss);
  }

  _statusBannerState() {
    const auth = this._status?.auth;
    if (
      auth?.auth_required ||
      ["expired", "login_failed", "login_running", "login_starting", "unsupported"].includes(auth?.state)
    ) {
      if (this._isLegacyConnection()) {
        return {
          key: "legacy:account-actions",
          tone: "error",
          title: "Sign-in unavailable",
          message: "Move this connection to the private Home Assistant App to manage ChatGPT sign-in.",
          actions: [],
        };
      }
      const message = this._authBannerMessage(auth);
      const actions = this._authViewModel().actions.map((action) => ({
        action: action.id,
        label: action.label,
        primary: action.primary,
      }));
      return {
        key: `auth:${auth?.state || "unknown"}:${message}:${auth?.user_code || ""}`,
        tone: "error",
        title: ["login_running", "login_starting"].includes(auth?.state) ? "Finish ChatGPT sign-in" : "ChatGPT sign-in needed",
        message,
        actions,
      };
    }
    const limits = this._status?.limits;
    if (limits?.blocked) {
      const title = "Codex usage limits have been reached";
      return {
        key: `limits:${title}`,
        tone: "error",
        title,
        message: "Check reset times and any available credits before trying again.",
        actions: [{ action: "open-usage", label: "View usage and resets", primary: true }],
      };
    }
    if (this._activeThread?.last_error) {
      if (this._isResolvedAuthError(this._activeThread.last_error)) {
        return null;
      }
      const activity = this._runActivityForThread();
      const safeFailure = activity.attentionMessage;
      return {
        key: `thread:${this._selectedThreadId}:${safeFailure || "run.failed"}`,
        tone: "error",
        title: "Run did not complete",
        message: safeFailure || "The latest Codex run did not complete. Refresh the chat or try again.",
      };
    }
    const diagnosticsError = this._status?.diagnostics?.last_error;
    if (diagnosticsError && !this._activeThread) {
      if (this._isResolvedAuthError(diagnosticsError)) {
        return null;
      }
      return {
        key: `diagnostics:${diagnosticsError}`,
        tone: "error",
        title: "Codex service needs attention",
        message: "Check the App status in Home Assistant, then retry.",
      };
    }
    return null;
  }

  _authBannerMessage(auth) {
    const state = auth?.state;
    if (["login_starting", "login_running"].includes(state)) {
      return "ChatGPT device sign-in is waiting for the one-time code to be approved. You can finish on your phone.";
    }
    if (state === "unsupported") {
      return "Only ChatGPT account sign-in is supported. Sign out, then connect the correct account.";
    }
    if (state === "login_failed") {
      return "ChatGPT device sign-in did not complete. Try again from Home Assistant.";
    }
    if (state === "expired") {
      return "Your ChatGPT sign-in expired. Sign in again to continue.";
    }
    return "Sign in with ChatGPT to use Codex through Home Assistant.";
  }

  _isResolvedAuthError(message) {
    if (!this._authLooksRecovered()) {
      return false;
    }
    const lowered = String(message || "").toLowerCase();
    return (
      lowered.includes("codex login expired") ||
      lowered.includes("codex sign-in expired") ||
      lowered.includes("401 unauthorized") ||
      lowered.includes("refresh token")
    );
  }

  _authLooksRecovered() {
    const auth = this._status?.auth;
    if (auth?.auth_required) {
      return false;
    }
    if (auth?.state === "ok") {
      return true;
    }
    return Boolean(this._status?.account?.available && this._status?.limits?.available);
  }

  _dismissStatusBanner() {
    const state = this._statusBannerState();
    this._dismissedBannerKey = state?.key || "";
    this._render();
  }

  _inlineImages() {
    if (!this._inlineImageController) {
      this._inlineImageController = new InlineImageController({ root: this.shadowRoot, fetchImpl: (path, init) => this._fetchHaApi(path, init) });
    }
    this._inlineImageController.setThread(this._selectedThreadId || "");
    return this._inlineImageController;
  }

  _renderAttachmentChips() {
    const container = this.shadowRoot.getElementById("attachment-chip-list");
    const attachments = this._activeThread?.attachments || [];
    const images = this._inlineImages();
    const key = JSON.stringify([this._selectedThreadId, this._config?.capabilities?.includes("attachment_downloads") === true,
      images.pendingRevision, attachments.length, attachments.slice(-6).map((item) => [item.attachment_id, item.filename, item.mime_type, item.size_bytes])]);
    if (this._renderedAttachmentChipsKey === key) return;
    this._renderedAttachmentChipsKey = key;
    container.replaceChildren();
    images.renderPending(container);
    if (!attachments.length) {
      return;
    }

    const visible = attachments.slice(-6);
    for (const attachment of visible) {
      if (this._config?.capabilities?.includes("attachment_downloads") && isInlineImage(attachment)) {
        const thumbnail = images.card("attachment", attachment, { compact: true });
        if (thumbnail) { container.append(thumbnail); continue; }
      }
      const chip = document.createElement("span");
      chip.className = "attachment-chip";
      chip.append(
        this._textElement("strong", "", attachment?.filename || "File"),
        this._textElement("span", "", attachment?.mime_type || "")
      );
      container.append(chip);
    }
    if (attachments.length > visible.length) {
      container.append(
        this._textElement("span", "attachment-chip", `+${attachments.length - visible.length} more`)
      );
    }
  }

  _renderRunActivity() {
    const region = this.shadowRoot.getElementById("run-activity");
    if (!region) return;

    const activity = this._runActivityForThread();
    const started = activity.busy ? this._events.slice().reverse().find((event) => event.event_type === "run.started"
      && (!activity.runId || event.payload?.run_id === activity.runId)) : null;
    const renderKey = JSON.stringify([
      this._activeThread?.thread_id || null,
      activity,
      started?.timestamp || null,
      this._runActivityDetailsOpen,
      this._preferences.textSize,
      window.innerWidth,
      window.innerHeight,
    ]);
    if (renderKey === this._renderedRunActivityKey) return;
    this._renderedRunActivityKey = renderKey;

    const previousWrap = region.querySelector(".run-step-wrap");
    const previousThreadId = this._renderedRunActivityThreadId;
    const nextRegion = document.createElement("div");

    if (this._tooltipTarget && region.contains(this._tooltipTarget)) {
      this._hideTooltip();
    }
    const files = activity.files || { changed: 0, additions: 0, deletions: 0 };
    const history = Array.isArray(activity.actionHistory) ? activity.actionHistory.slice(-8) : [];
    const hasStepDetails = Boolean(activity.step || history.length || files.changed);
    const showDetails = Boolean(hasStepDetails || activity.attentionMessage);
    const showActivityCopy = Boolean(
      activity.action
      && activity.terminal
    );
    window.clearTimeout(this._activityClockTimer);
    this._activityClockTimer = null;
    if (!this._activeThread || (!showActivityCopy && !hasStepDetails && !activity.busy)) {
      this._runActivityDetailsOpen = false;
      this._renderedRunActivityThreadId = null;
      region.replaceChildren();
      region.hidden = true;
      region.setAttribute("aria-busy", "false");
      return;
    }

    region.hidden = false;
    this._renderedRunActivityThreadId = this._activeThread.thread_id;
    region.setAttribute("aria-busy", String(activity.busy));
    if (activity.busy) {
      const startedMs = Date.parse(started?.timestamp || "");
      const elapsed = document.createElement("div");
      elapsed.className = "run-elapsed";
      const dots = this._textElement("span", "run-elapsed-dots", "");
      dots.setAttribute("aria-hidden", "true");
      for (let index = 0; index < 3; index += 1) dots.append(this._textElement("span", "", ""));
      const label = this._textElement("span", "run-elapsed-label", "Working");
      elapsed.append(dots, label);
      nextRegion.append(elapsed);
      const tick = () => {
        if (!this.isConnected || !label.isConnected || !this._runActivityForThread().busy) return;
        if (Number.isFinite(startedMs)) {
          const seconds = Math.max(0, Math.floor((Date.now() - startedMs) / 1000));
          const minutes = Math.floor(seconds / 60);
          label.textContent = `Working for ${minutes ? `${minutes}m ` : ""}${seconds % 60}s`;
        }
        this._activityClockTimer = window.setTimeout(tick, 1000);
      };
      if (Number.isFinite(startedMs)) {
        const seconds = Math.max(0, Math.floor((Date.now() - startedMs) / 1000));
        label.textContent = `Working for ${Math.floor(seconds / 60) ? `${Math.floor(seconds / 60)}m ` : ""}${seconds % 60}s`;
      }
      this._activityClockTimer = window.setTimeout(tick, 1000);
    }
    if (showActivityCopy && !showDetails) {
      const copy = document.createElement("div");
      copy.className = "run-activity-copy";
      const indicator = document.createElement("span");
      const indicatorState = activity.state === "failed" ? "failed" : activity.terminal ? "complete" : "";
      indicator.className = `activity-spinner${indicatorState ? ` ${indicatorState}` : ""}`;
      indicator.setAttribute("aria-hidden", "true");
      copy.append(indicator, this._textElement("span", "", activity.action));
      nextRegion.append(copy);
    }

    if (showDetails) {
      const wrap = document.createElement("div");
      wrap.className = `run-step-wrap${this._runActivityDetailsOpen ? " open" : ""}`;
      wrap.dataset.state = activity.state;
      const tooltipId = "run-step-tooltip";
      const chip = this._actionButton(
        "run-step-chip",
        "toggle-run-activity-details",
        this._runStepAccessibleLabel(activity)
      );
      // This control owns a rich activity popover. Suppress the generic and
      // native tooltip paths so hover/focus never renders two tooltips.
      delete chip.dataset.tooltip;
      chip.removeAttribute("title");
      chip.id = "run-step-chip";
      chip.setAttribute("aria-expanded", String(this._runActivityDetailsOpen));
      chip.setAttribute("aria-haspopup", "dialog");
      chip.setAttribute("aria-controls", tooltipId);
      if (this._runActivityDetailsOpen) chip.setAttribute("aria-describedby", tooltipId);

      const stepIndicator = document.createElement("span");
      const stepState = activity.state === "failed" ? "failed" : activity.terminal ? "complete" : "";
      stepIndicator.className = `step-spinner${stepState ? ` ${stepState}` : ""}`;
      stepIndicator.setAttribute("aria-hidden", "true");
      if (!activity.busy) chip.append(stepIndicator);

      const stepText = activity.busy
          ? activity.liveAction === "Working" ? "Activity details" : activity.liveAction || "Activity details"
          : activity.state === "failed"
            ? "Run failed"
            : activity.state === "interrupted"
              ? "Run interrupted"
              : activity.state === "cancelled"
                ? "Run cancelled"
                : "Run completed";
      chip.append(this._textElement("span", "run-step-label", stepText));
      if (files.changed) {
        chip.append(
          this._textElement("span", "run-step-separator", "·"),
          this._textElement("span", "run-step-files", `${files.changed} file${files.changed === 1 ? "" : "s"} changed`)
        );
      }
      if (files.additions) chip.append(this._textElement("span", "run-step-additions", `+${files.additions}`));
      if (files.deletions) chip.append(this._textElement("span", "run-step-deletions", `-${files.deletions}`));
      if (activity.viewedImageCount) chip.append(
        this._textElement("span", "run-step-separator", "·"),
        this._textElement("span", "run-step-images", `Viewed ${activity.viewedImageCount} image${activity.viewedImageCount === 1 ? "" : "s"}`)
      );
      if (activity.subagents?.total) {
        const count = activity.subagents.active || activity.subagents.total;
        chip.append(
          this._textElement("span", "run-step-separator", "·"),
          this._textElement("span", "run-step-agents", `${count} agent${count === 1 ? "" : "s"}${activity.subagents.active ? " active" : ""}`)
        );
      }
      // The name follows every visible status/count; richer step instructions
      // are a description so speech input can still match the displayed text.
      chip.setAttribute("aria-label", chip.textContent);
      chip.setAttribute("aria-description", this._runStepAccessibleLabel(activity));

      const tooltip = document.createElement("div");
      tooltip.id = tooltipId;
      tooltip.className = "run-step-tooltip";
      tooltip.setAttribute("role", "dialog");
      tooltip.setAttribute("aria-modal", "false");
      tooltip.setAttribute("aria-labelledby", `${tooltipId}-title`);
      const tooltipTitle = this._textElement("strong", "run-step-tooltip-title", activity.step?.label || activity.action || "Run activity");
      tooltipTitle.id = `${tooltipId}-title`;
      tooltip.append(tooltipTitle);
      for (const command of activity.commandPreviews || []) {
        const details = document.createElement("details");
        details.className = "run-command-details";
        details.append(this._textElement("summary", "", "Command details"));
        details.append(this._textElement("pre", "bubble-text", command));
        tooltip.append(details);
      }
      if (activity.attentionMessage) {
        tooltip.append(this._textElement("span", "run-step-failure", activity.attentionMessage));
      }
      const stages = Array.isArray(activity.stages) ? activity.stages.slice(0, 12) : [];
      if (stages.length) {
        tooltip.append(this._textElement("span", "run-step-section-label", "Stages"));
        const stageList = document.createElement("ol");
        stageList.className = "run-stage-list";
        for (const stage of stages) {
          const item = document.createElement("li");
          item.className = `run-stage-item ${stage.status}`;
          const stageStatus = stage.status === "inProgress" ? "current" : stage.status;
          item.setAttribute("aria-label", `${stage.label}, ${stageStatus}`);
          if (stage.status === "inProgress") item.setAttribute("aria-current", "step");
          const marker = this._textElement(
            "span",
            "run-stage-marker",
            stage.status === "completed" ? "✓" : String(stage.index)
          );
          marker.setAttribute("aria-hidden", "true");
          item.append(marker, this._textElement("span", "", stage.label));
          stageList.append(item);
        }
        tooltip.append(stageList);
        if (activity.stages.length > stages.length) {
          tooltip.append(this._textElement("span", "empty-note", `+${activity.stages.length - stages.length} more stages`));
        }
      }
      if (activity.subagents?.total) {
        const summary = document.createElement("div");
        summary.className = "run-step-agent-summary";
        const glyph = this._textElement("span", "run-step-agent-glyph", "");
        glyph.setAttribute("aria-hidden", "true");
        summary.append(
          glyph,
          this._textElement("strong", "", "Subagents"),
          this._textElement("span", "", activity.subagents.label)
        );
        tooltip.append(summary);
      }
      if (history.length || !stages.length) {
        tooltip.append(this._textElement("span", "run-step-section-label", "Activity"));
      }
      const list = document.createElement("ol");
      list.className = "run-step-history";
      const visibleHistory = history.length
        ? history
        : [{ label: activity.action || "Waiting for activity details", kind: "activity" }];
      for (const entry of visibleHistory) {
        const item = document.createElement("li");
        const dot = this._textElement("span", "run-step-history-dot", "");
        dot.dataset.kind = entry.kind;
        dot.setAttribute("aria-hidden", "true");
        item.append(dot, this._textElement("span", "", entry.label));
        list.append(item);
      }
      if (history.length || !stages.length) tooltip.append(list);
      wrap.append(chip, tooltip);
      nextRegion.append(wrap);
    } else {
      this._runActivityDetailsOpen = false;
    }

    const nextWrap = nextRegion.querySelector(".run-step-wrap");
    if (previousWrap && nextWrap && previousThreadId === this._renderedRunActivityThreadId) {
      const previousChip = previousWrap.querySelector("#run-step-chip");
      const nextChip = nextWrap.querySelector("#run-step-chip");
      const previousTooltip = previousWrap.querySelector("#run-step-tooltip");
      const nextTooltip = nextWrap.querySelector("#run-step-tooltip");
      // Keep the nodes under the pointer mounted. Replacing the hovered label
      // makes Chromium drop :hover until the pointer moves, so the popover
      // repeatedly fades during incoming activity updates.
      const previousParts = [...previousChip.children];
      const reusedParts = new Set();
      const desiredParts = [...nextChip.children].map((part) => {
        const existing = previousParts.find((candidate) =>
          !reusedParts.has(candidate)
          && candidate.tagName === part.tagName
          && candidate.className === part.className);
        if (!existing) return part;
        reusedParts.add(existing);
        if (existing.textContent !== part.textContent) existing.textContent = part.textContent;
        return existing;
      });
      desiredParts.forEach((part, index) => {
        if (previousChip.children[index] !== part) {
          previousChip.insertBefore(part, previousChip.children[index] || null);
        }
      });
      for (const part of previousParts) {
        if (!desiredParts.includes(part)) part.remove();
      }
      previousChip.setAttribute("aria-label", nextChip.getAttribute("aria-label"));
      previousChip.setAttribute("aria-description", nextChip.getAttribute("aria-description"));
      previousChip.setAttribute("aria-expanded", nextChip.getAttribute("aria-expanded"));
      if (nextChip.hasAttribute("aria-describedby")) {
        previousChip.setAttribute("aria-describedby", nextChip.getAttribute("aria-describedby"));
      } else {
        previousChip.removeAttribute("aria-describedby");
      }
      const previousTitle = previousTooltip.querySelector(".run-step-tooltip-title");
      const previousDetails = [...previousTooltip.querySelectorAll(".run-command-details")];
      const reusedDetails = new Set();
      const desiredChildren = [...nextTooltip.children].map((child) => {
        if (child.classList.contains("run-step-tooltip-title") && previousTitle) {
          previousTitle.textContent = child.textContent;
          return previousTitle;
        }
        if (child.classList.contains("run-command-details")) {
          const preview = child.querySelector("pre")?.textContent;
          const existing = previousDetails.find((details) =>
            !reusedDetails.has(details) && details.querySelector("pre")?.textContent === preview);
          if (existing) {
            reusedDetails.add(existing);
            return existing;
          }
        }
        return child;
      });
      desiredChildren.forEach((child, index) => {
        if (previousTooltip.children[index] !== child) {
          previousTooltip.insertBefore(child, previousTooltip.children[index] || null);
        }
      });
      for (const child of [...previousTooltip.children]) {
        if (!desiredChildren.includes(child)) child.remove();
      }
      previousWrap.className = nextWrap.className;
      previousWrap.dataset.state = nextWrap.dataset.state;
      for (const child of [...region.children]) {
        if (child !== previousWrap) child.remove();
      }
      for (const child of [...nextRegion.children]) {
        if (child !== nextWrap) region.insertBefore(child, previousWrap);
      }
    } else {
      region.replaceChildren(...nextRegion.childNodes);
    }
    const liveWrap = region.querySelector(".run-step-wrap");
    if (liveWrap) {
      const liveChip = liveWrap.querySelector("#run-step-chip");
      const liveTooltip = liveWrap.querySelector("#run-step-tooltip");
      const chipRect = liveChip.getBoundingClientRect();
      const tooltipHeight = liveTooltip.scrollHeight;
      liveWrap.classList.toggle("tooltip-below", Boolean(
        chipRect.height > 0
        && tooltipHeight > 0
        && chipRect.top - tooltipHeight - 9 < 8
        && chipRect.bottom + tooltipHeight + 9 < window.innerHeight - 8
      ));
    }
  }

  _runStepAccessibleLabel(activity) {
    const parts = [];
    if (activity.step) parts.push(activity.busy ? activity.liveAction || activity.action : activity.action || "Run finished");
    if (activity.step) {
      parts.push(`Step ${activity.step.index} of ${activity.step.total}`, activity.step.label);
    } else {
      parts.push(activity.action || "Run activity");
    }
    const files = activity.files || {};
    if (files.changed) parts.push(`${files.changed} files changed`);
    if (files.additions) parts.push(`${files.additions} additions`);
    if (files.deletions) parts.push(`${files.deletions} deletions`);
    if (activity.subagents?.active) parts.push(`${activity.subagents.active} subagents active`);
    else if (activity.subagents?.total) parts.push(`${activity.subagents.total} subagents`);
    parts.push(this._runActivityDetailsOpen ? "Hide activity details" : "Show activity details");
    return parts.join(". ");
  }

  _renderMessages() {
    this._cancelStreamingEventRender();
    this._inlineImageController?.setThread(this._selectedThreadId || "");
    const messageList = this.shadowRoot.getElementById("message-list");
    const scrollContainer = this.shadowRoot.getElementById("conversation-scroll") || messageList;
    const activity = this._runActivityForThread();
    messageList.setAttribute("aria-busy", String(Boolean(this._selectedThreadId && activity.busy)));
    if (!this._selectedThreadId) {
      this._renderedThreadId = null;
      this._renderedSequence = 0;
      messageList.replaceChildren(this._mainEmptyState());
      this._renderConversationTimeline();
    this._restoreMessageActionFocus();
      return;
    }

    const threadChanged = this._renderedThreadId !== this._selectedThreadId;
    const shouldRebuild = this._forceMessageRebuild || threadChanged;
    const previousScrollTop = scrollContainer.scrollTop;
    const search = this._conversationSearchState;
    const searchSelected = search?.threadId === this._selectedThreadId && !search.error && Boolean(search.results[search.index]);
    const shouldStick = !searchSelected && (threadChanged || scrollContainer.scrollHeight - scrollContainer.clientHeight - previousScrollTop < 80);
    if (shouldRebuild) {
      const focused = this.shadowRoot.activeElement?.closest?.('.message-actions');
      const sequence = focused?.closest('.message')?.dataset.sequence;
      this._messageActionFocus = sequence && !threadChanged ? { threadId:this._selectedThreadId, sequence } : null;
      this._openMessageActions?.();
      this._renderedThreadId = this._selectedThreadId;
      this._renderedSequence = 0;
      this._forceMessageRebuild = false;
      messageList.replaceChildren();
    }

    const transcriptEvents = projectTranscriptMessages(projectCompletedPlanMessages(this._events));
    const eventsToRender =
      this._renderedSequence === 0
        ? transcriptEvents
        : transcriptEvents.filter((item) => item.sequence > this._renderedSequence);

    if (!eventsToRender.length && !messageList.childElementCount) {
      this._renderEmptyState(messageList, "Chat is ready", "Send the first prompt when you are ready.");
      this._syncStreamingMessage(messageList, activity);
      this._restoreConversationSearchSelection();
      this._renderConversationTimeline();
    this._restoreMessageActionFocus();
      return;
    }

    if (eventsToRender.length && messageList.querySelector(".empty-state")) {
      messageList.replaceChildren();
    }

    for (const event of eventsToRender) {
      const node = this._renderEvent(event);
      if (!node) {
        this._renderedSequence = event.sequence;
        continue;
      }
      messageList.querySelector(`[data-conversation-search-inserted][data-sequence="${event.sequence}"]`)?.remove();
      messageList.append(node);
      this._renderedSequence = event.sequence;
    }

    this._syncStreamingMessage(messageList, activity);
    this._restoreConversationSearchSelection();
    this._renderConversationTimeline();
    this._restoreMessageActionFocus();

    if (shouldStick) {
      this._scrollMessagesToBottom();
    } else if (shouldRebuild) {
      scrollContainer.scrollTop = previousScrollTop;
    }
  }

  _isConversationTimelineCompact() {
    return Boolean(this._timelineCompactMedia?.matches);
  }

  _conversationBookmarkKey() {
    return `${this._preferenceKey || "codex-bridge:preferences:local"}:bookmarks:${this._selectedThreadId}`;
  }

  _restoreMessageActionFocus() {
    const saved = this._messageActionFocus;
    this._messageActionFocus = null;
    if (!saved || saved.threadId !== this._selectedThreadId) return;
    const article = [...this.shadowRoot.querySelectorAll('.message')].find(node => node.dataset.sequence === saved.sequence);
    (article?.querySelector('.message-actions-trigger') || this.shadowRoot.getElementById('conversation-scroll')).focus({ preventScroll:true });
  }

  _renderConversationTimeline() {
    const navigation = this.shadowRoot.getElementById("conversation-timeline");
    const track = this.shadowRoot.getElementById("conversation-timeline-track");
    if (!navigation || !track) return;
    const relevant = new Set(["message.created", "message.completed", "message.updated", "message.removed", "item.completed", "run.queued", "run.started", "run.dequeued", "run.queue_cleared", "run.completed", "run.cancelled", "run.failed", "run.interrupted"]);
    const sameThread = this._timelineProjectedThread === this._selectedThreadId;
    const unchangedPrefix = this._timelineEvents === this._events || (this._timelineEventCount > 0
      && this._events[this._timelineEventCount - 1] === this._timelineLastEvent);
    const changed = !sameThread || !unchangedPrefix || this._events.slice(this._timelineEventCount || 0).some((event) => relevant.has(event.event_type));
    const turns = changed ? (this._selectedThreadId ? projectConversationTurns(projectCompletedPlanMessages(this._events)) : []) : this._conversationTurns;
    this._timelineEvents = this._events;
    this._timelineProjectedThread = this._selectedThreadId;
    this._timelineEventCount = this._events.length;
    this._timelineLastEvent = this._events.at(-1);
    this._conversationTurns = turns;
    navigation.hidden = !turns.length;
    const bookmarkKey = this._conversationBookmarkKey();
    const bookmarkScopeChanged = this._timelineBookmarkKey !== bookmarkKey;
    if (bookmarkScopeChanged) {
      this._closeTimelinePreview();
      this._timelineBookmarkKey = bookmarkKey;
      this._timelineBookmarks = readConversationBookmarks(window.localStorage, bookmarkKey);
    }
    if (!changed && !bookmarkScopeChanged) return;
    if (!turns.length) {
      track.replaceChildren();
      this._timelineSelectedSequence = null;
      this._timelineTabStopSequence = null;
      this._closeTimelinePreview();
      return;
    }
    const keys = new Set(turns.map((turn) => turn.anchorSequence));
    if (!keys.has(this._timelineSelectedSequence)) this._timelineSelectedSequence = turns.at(-1).anchorSequence;
    if (!keys.has(this._timelineTabStopSequence)) this._timelineTabStopSequence = this._timelineSelectedSequence;
    const existing = new Map([...track.children].map((button) => [button.dataset.turnKey, button]));
    this._timelineButtons = new Map();
    turns.forEach((turn, index) => {
      let button = existing.get(turn.key);
      if (!button) {
        button = this._actionButton("timeline-item", "jump-to-conversation-turn", turn.label);
        button.removeAttribute("data-tooltip");
        const marker = this._textElement("span", "timeline-marker", "");
        marker.setAttribute("aria-hidden", "true");
        button.append(marker);
      }
      const label = this._timelineTurnLabel(turn);
      if (button.getAttribute("aria-label") !== label) button.setAttribute("aria-label", label);
      button.dataset.turnKey = turn.key;
      button.dataset.sequence = String(turn.anchorSequence);
      button.style.setProperty("--marker-width", `${turn.markerWidth}px`);
      button.toggleAttribute("data-bookmarked", this._timelineBookmarks.has(turn.anchorSequence));
      if (turn.anchorSequence === this._timelineSelectedSequence) button.setAttribute("aria-current", "location");
      else button.removeAttribute("aria-current");
      button.tabIndex = turn.anchorSequence === this._timelineTabStopSequence ? 0 : -1;
      if (track.children[index] !== button) track.insertBefore(button, track.children[index] || null);
      existing.delete(turn.key);
      this._timelineButtons.set(turn.anchorSequence, button);
    });
    for (const button of existing.values()) button.remove();
    if (this._timelinePreviewSequence) this._renderTimelineDesktopPreview(this._timelinePreviewSequence, turns);
    this._scheduleTimelineScrollSync(true);
  }

  _timelineTurnLabel(turn) { return turn.label.slice(0, 120); }

  _timelinePreviewChildren(turn) {
    const heading = this._textElement("div", "timeline-preview-heading", "");
    heading.append(this._textElement("span", "timeline-preview-title", turn.prompt || `Turn ${turn.index}`));
    const saved = this._timelineBookmarks?.has(turn.anchorSequence);
    const bookmark = this._actionButton("timeline-bookmark", "bookmark-conversation-turn", `${saved ? "Remove bookmark from" : "Bookmark"} turn ${turn.index}`);
    bookmark.dataset.sequence = String(turn.anchorSequence);
    bookmark.removeAttribute("data-tooltip");
    bookmark.setAttribute("aria-pressed", String(Boolean(saved)));
    this._appendTrustedIcon(bookmark, iconSvg('<path d="M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4Z"></path>'));
    heading.append(bookmark);
    const children = [heading];
    if (turn.response) children.push(this._textElement("span", "timeline-preview-copy", turn.response));
    else children.push(this._textElement("span", "timeline-preview-copy", turn.queued ? "Queued" : turn.outcomeLabel || "Codex response in progress"));
    const jump = this._actionButton("timeline-preview-jump", "jump-to-conversation-turn", `Go to turn ${turn.index}`);
    jump.dataset.sequence = String(turn.anchorSequence);
    jump.removeAttribute("data-tooltip");
    jump.textContent = "Go to message";
    children.push(jump);
    return children;
  }

  _renderTimelineDesktopPreview(sequence, turns = this._conversationTurns) {
    const preview = this.shadowRoot.getElementById("conversation-timeline-desktop-preview");
    const navigation = this.shadowRoot.getElementById("conversation-timeline");
    const button = this._timelineButtons?.get(Number(sequence));
    const turn = turns.find((item) => item.key === String(sequence));
    if (!preview || !navigation || !button || !turn) { this._closeTimelinePreview(); return; }
    this._timelinePreviewSequence = String(sequence);
    const signature = `${turn.key}|${turn.prompt}|${turn.response}|${turn.pending}|${turn.queued}|${turn.outcomeLabel}|${this._timelineBookmarks?.has(turn.anchorSequence)}`;
    if (preview.dataset.signature !== signature) {
      const focusedAction = preview.contains(this.shadowRoot.activeElement) ? this.shadowRoot.activeElement?.dataset.action : null;
      preview.replaceChildren(...this._timelinePreviewChildren(turn));
      preview.dataset.signature = signature;
      if (focusedAction) [...preview.querySelectorAll("[data-action]")].find((item) => item.dataset.action === focusedAction)?.focus({ preventScroll: true });
    }
    preview.hidden = false;
    navigation.classList.add("preview-open");
    const viewport = window.visualViewport;
    const scroller = this.shadowRoot.getElementById("conversation-scroll");
    const bounds = scroller.getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    const leftEdge = Math.max(8, bounds.left + 8, (viewport?.offsetLeft || 0) + 8);
    const rightEdge = Math.min(window.innerWidth - 8, bounds.right - 8, (viewport?.offsetLeft || 0) + (viewport?.width || window.innerWidth) - 8);
    const preferredLeft = Math.max(leftEdge, rect.right + 8);
    const width = Math.max(0, Math.min(420, rightEdge - preferredLeft));
    const topEdge = Math.max(bounds.top + 8, (viewport?.offsetTop || 0) + 8);
    const bottomEdge = Math.min(bounds.bottom - 8, (viewport?.offsetTop || 0) + (viewport?.height || window.innerHeight) - 8);
    if (bottomEdge - topEdge < 60 || width < 80) { this._closeTimelinePreview(); return; }
    preview.style.setProperty("--timeline-preview-width", `${width}px`);
    preview.style.setProperty("--timeline-preview-height", `${bottomEdge - topEdge}px`);
    const left = preferredLeft;
    const height = preview.getBoundingClientRect().height || 120;
    const top = Math.max(topEdge, Math.min(bottomEdge - height, rect.top + rect.height / 2 - height / 2));
    preview.style.setProperty("--timeline-preview-left", `${left}px`);
    preview.style.setProperty("--timeline-preview-top", `${top}px`);
  }

  _handleTimelinePointerOver(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("#conversation-timeline")) window.clearTimeout(this._timelineCloseTimer);
    const button = target?.closest(".timeline-item");
    if (button && !("pointerType" in event && event.pointerType === "touch")) this._renderTimelineDesktopPreview(button.dataset.sequence);
  }

  _handleTimelinePointerOut(event) {
    if (!event.target?.closest?.("#conversation-timeline")) return;
    if (event.relatedTarget?.closest?.("#conversation-timeline")) return;
    window.clearTimeout(this._timelineCloseTimer);
    this._timelineCloseTimer = window.setTimeout(() => {
      if (!this.shadowRoot.activeElement?.closest("#conversation-timeline")) this._closeTimelinePreview();
    }, 200);
  }

  _closeTimelinePreview({ restoreFocus = false } = {}) {
    window.clearTimeout(this._timelineCloseTimer);
    const sequence = Number(this._timelinePreviewSequence);
    this._timelinePreviewSequence = null;
    this.shadowRoot.getElementById("conversation-timeline")?.classList.remove("preview-open");
    const preview = this.shadowRoot.getElementById("conversation-timeline-desktop-preview");
    if (preview) preview.hidden = true;
    if (restoreFocus) this._timelineButtons?.get(sequence)?.focus({ preventScroll: true });
    // Focus restoration should not reopen the just-dismissed card.
    if (preview) preview.hidden = true;
    this._timelinePreviewSequence = null;
    this.shadowRoot.getElementById("conversation-timeline")?.classList.remove("preview-open");
  }

  _toggleConversationBookmark(button) {
    const sequence = Number(button.dataset.sequence);
    if (!this._conversationTurns.some((turn) => turn.anchorSequence === sequence)) return;
    const next = new Set(this._timelineBookmarks);
    if (next.has(sequence)) next.delete(sequence); else next.add(sequence);
    try {
      this._timelineBookmarks = saveConversationBookmarks(window.localStorage, this._conversationBookmarkKey(), next);
    } catch {
      this._setError(new Error("The bookmark could not be saved in this browser."));
      return;
    }
    this._timelineButtons.get(sequence)?.toggleAttribute("data-bookmarked", this._timelineBookmarks.has(sequence));
    this._renderTimelineDesktopPreview(String(sequence));
  }

  _updateTimelineTabStops() {
    for (const [sequence, button] of this._timelineButtons || []) button.tabIndex = sequence === this._timelineTabStopSequence ? 0 : -1;
  }

  _focusTimelineItem(button) {
    if (!button) return;
    window.clearTimeout(this._timelineCloseTimer);
    this._timelineTabStopSequence = Number(button.dataset.sequence);
    this._updateTimelineTabStops();
    button.focus({ preventScroll: true });
    const track = button.parentElement;
    if (button.offsetTop < track.scrollTop) track.scrollTop = button.offsetTop;
    else if (button.offsetTop + button.offsetHeight > track.scrollTop + track.clientHeight) track.scrollTop = button.offsetTop + button.offsetHeight - track.clientHeight;
    this._renderTimelineDesktopPreview(button.dataset.sequence);
  }

  _jumpToConversationTurn(button) {
    const sequence = Number(button.dataset.sequence);
    const target = [...this.shadowRoot.querySelectorAll("#message-list [data-sequence]")].find((node) => Number(node.dataset.sequence) === sequence);
    const scroller = this.shadowRoot.getElementById("conversation-scroll");
    if (!target || !scroller) return;
    // Touch first exposes a preview; its explicit Go to message action jumps.
    if (button.classList.contains("timeline-item") && this._timelineTouchSequence === sequence) {
      window.clearTimeout(this._timelineCloseTimer);
      this._timelineTouchSequence = null;
      this._renderTimelineDesktopPreview(String(sequence));
      return;
    }
    this._selectVisibleTimelineTurn(sequence);
    this._timelineTabStopSequence = sequence;
    this._updateTimelineTabStops();
    scroller.scrollTop += target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientTop - 16;
    this._closeTimelinePreview({ restoreFocus: button.classList.contains("timeline-preview-jump") });
  }

  _selectVisibleTimelineTurn(sequence) {
    if (sequence === this._timelineSelectedSequence) return;
    this._timelineButtons?.get(this._timelineSelectedSequence)?.removeAttribute("aria-current");
    this._timelineSelectedSequence = sequence;
    this._timelineButtons?.get(sequence)?.setAttribute("aria-current", "location");
    this._revealCurrentTimelineTurn();
  }

  _revealCurrentTimelineTurn() {
    if (this._timelinePreviewSequence || this.shadowRoot.activeElement?.closest("#conversation-timeline")) return;
    const button = this._timelineButtons?.get(this._timelineSelectedSequence);
    const track = button?.parentElement;
    if (!track || !track.clientHeight) return;
    if (button.offsetTop < track.scrollTop) track.scrollTop = button.offsetTop;
    else if (button.offsetTop + button.offsetHeight > track.scrollTop + track.clientHeight) track.scrollTop = button.offsetTop + button.offsetHeight - track.clientHeight;
  }

  _scheduleTimelineScrollSync(remeasure = false) {
    this._timelineNeedsMeasure ||= remeasure;
    if (this._timelineScrollFrame) return;
    this._timelineScrollFrame = window.requestAnimationFrame(() => {
      this._timelineScrollFrame = null;
      const scroller = this.shadowRoot.getElementById("conversation-scroll");
      if (!this.isConnected || !scroller || !this._conversationTurns.length) return;
      const rect = scroller.getBoundingClientRect();
      if (!scroller.clientHeight) return;
      const navigation = this.shadowRoot.getElementById("conversation-timeline");
      const height = Math.max(44, scroller.clientHeight - 40);
      navigation.style.setProperty("--timeline-track-height", `${height}px`);
      const step = this._isConversationTimelineCompact() ? 44 : 24;
      this.shadowRoot.getElementById("conversation-timeline-track").classList.toggle("is-scrollable", this._conversationTurns.length * step + 8 > height);
      if (this._timelineNeedsMeasure || !this._timelineOffsets) {
        const anchors = new Set(this._conversationTurns.map((turn) => turn.anchorSequence));
        this._timelineOffsets = [...this.shadowRoot.querySelectorAll("#message-list [data-sequence]")]
          .filter((node) => anchors.has(Number(node.dataset.sequence)))
          .map((node) => ({ sequence: Number(node.dataset.sequence), top: node.getBoundingClientRect().top - rect.top + scroller.scrollTop }));
        this._timelineNeedsMeasure = false;
      }
      const offsets = this._timelineOffsets;
      if (!offsets?.length) return;
      const readingTop = scroller.scrollTop + 32;
      let low = 0, high = offsets.length;
      while (low < high) { const mid = (low + high) >>> 1; if (offsets[mid].top <= readingTop) low = mid + 1; else high = mid; }
      const index = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 4 ? offsets.length - 1 : Math.max(0, low - 1);
      this._selectVisibleTimelineTurn(offsets[index].sequence);
      this._revealCurrentTimelineTurn();
      if (this._timelinePreviewSequence) this._renderTimelineDesktopPreview(this._timelinePreviewSequence);
    });
  }

  _syncStreamingMessage(messageList, activity) {
    const existing = messageList.querySelector('[data-streaming-message="true"]');
    const plan = this._streamingPlanText(activity);
    const projection = this._streamingAssistantProjection(activity, plan);
    const text = projection.text;
    const isStreaming = activity.assistantState === "streaming" || Boolean(plan);
    const isPartial = activity.assistantState === "partial";
    if ((!isStreaming && !isPartial) || !text) {
      const restoreActions = Boolean(existing?.querySelector('.message-actions')?.contains(this.shadowRoot.activeElement));
      if (existing?.querySelector('.message-actions-trigger')?.getAttribute('aria-expanded') === 'true') this._openMessageActions?.();
      existing?.remove();
      if (restoreActions) this.shadowRoot.getElementById('conversation-scroll')?.focus({ preventScroll:true });
      return;
    }
    messageList.querySelector(".empty-state")?.remove();
    const article = this._renderMessage(
      "assistant",
      text,
      isPartial ? "partial" : "streaming",
      isPartial ? "Partial response" : plan && text === plan ? "Plan" : "",
      "",
      projection.truncated ? "Only the latest part of this response is shown. Earlier text is outside this preview's limit." : ""
    );
    article.classList.add(isPartial ? "partial" : "streaming");
    article.dataset.streamingMessage = "true";
    article.setAttribute(
      "aria-label",
      isPartial ? "Assistant partial response" : "Assistant response in progress"
    );
    if (existing) {
      const restoreActions = Boolean(existing.querySelector('.message-actions')?.contains(this.shadowRoot.activeElement));
      if (existing.querySelector('.message-actions-trigger')?.getAttribute('aria-expanded') === 'true') this._openMessageActions?.();
      existing.replaceWith(article);
      if (restoreActions) article.querySelector('.message-actions-trigger')?.focus({ preventScroll:true });
    } else {
      messageList.append(article);
    }
  }

  _streamingAssistantText(activity, plan = this._streamingPlanText(activity)) {
    return this._streamingAssistantProjection(activity, plan).text;
  }

  _streamingAssistantProjection(activity, plan = this._streamingPlanText(activity)) {
    if (!["streaming", "partial"].includes(activity.assistantState)) return { text: plan, truncated: false };
    let text = "";
    let truncated = false;
    for (const event of this._events) {
      const payload = event?.payload && typeof event.payload === "object" ? event.payload : {};
      const eventRunId = typeof payload.run_id === "string" ? payload.run_id : "";
      if (activity.runId && eventRunId && eventRunId !== activity.runId) continue;
      if (event.event_type === "message.completed") {
        text = "";
        truncated = false;
        continue;
      }
      if (event.event_type !== "message.delta") continue;
      const chunk = typeof payload.text === "string"
        ? payload.text
        : typeof payload.delta === "string" ? payload.delta : "";
      if (!chunk) continue;
      // Bridge message.delta carries incremental text, including repeated prefixes.
      text += chunk;
      if (text.length > MAX_STREAMING_MESSAGE_CHARS) {
        truncated = true;
        let start = text.length - MAX_STREAMING_MESSAGE_CHARS;
        if (text.charCodeAt(start) >= 0xdc00 && text.charCodeAt(start) <= 0xdfff
          && text.charCodeAt(start - 1) >= 0xd800 && text.charCodeAt(start - 1) <= 0xdbff) start += 1;
        text = text.slice(start);
      }
    }
    return { text: text || plan, truncated };
  }

  _streamingPlanText(activity) {
    if (!activity.busy || !activity.runId) return "";
    const item = this._events.findLast((event) => event.event_type === "item.started"
      && event.payload?.item_type === "plan" && event.payload?.run_id === activity.runId);
    return item ? activePlanText(this._events, activity.runId, item.payload.item_id) : "";
  }

  _scrollMessagesToBottom() {
    const scrollContainer = this.shadowRoot.getElementById("conversation-scroll")
      || this.shadowRoot.getElementById("message-list");
    scrollContainer.scrollTop = scrollContainer.scrollHeight;
    window.requestAnimationFrame(() => {
      scrollContainer.scrollTop = scrollContainer.scrollHeight;
    });
  }

  _renderEvent(event) {
    if (["message.updated", "message.removed"].includes(event.event_type)) return null;
    const payload = event?.payload && typeof event.payload === "object" ? event.payload : {};
    if (event.event_type === "message.created") {
      return this._renderMessage(
        "user",
        payload.text,
        event.sequence,
        payload.queued ? "Queued message" : "",
        event.timestamp
      );
    }
    if (event.event_type === "message.completed") {
      if (isStandaloneArtifactLink(payload.text, this._artifacts)) return null;
      return this._renderMessage("assistant", payload.text, event.sequence, payload.plan === true ? "Plan" : "");
    }
    if (
      event.event_type === "item.completed"
      && payload.item_type === "imageGeneration"
      && payload.status === "failed"
    ) {
      return this._renderGeneratedImageFailure(event);
    }
    if (["message.delta", "plan.delta", "reasoning.summary_delta", "plan.updated", "patch.updated", "item.started", "item.completed"].includes(event.event_type)) {
      return null;
    }
    if (event.event_type === "run.started" || event.event_type === "run.completed") {
      return null;
    }
    if (event.event_type === "run.queued") {
      return this._textElement("div", "event-row", "Message queued");
    }
    if (event.event_type === "run.dequeued") {
      return this._textElement("div", "event-row", "Queued message started");
    }
    if (event.event_type === "run.queue_cleared") {
      return this._textElement("div", "event-row", "Queued messages cleared");
    }
    if (event.event_type === "run.failed") {
      return this._textElement(
        "div",
        "event-row",
        `Run failed: ${getSafeRunFailureMessage(event) || "Codex could not complete the turn."}`
      );
    }
    if (event.event_type === "run.cancelled") {
      return this._textElement("div", "event-row", "Run cancelled");
    }
    if (event.event_type === "attachment.added") {
      const attachment = this._activeThread?.attachments?.find((item) => item.attachment_id === payload.attachment_id) || payload;
      if (this._config?.capabilities?.includes("attachment_downloads") && isInlineImage(attachment)) {
        const card = this._inlineImages().card("attachment", attachment);
        if (card) {
          const article = document.createElement("article");
          article.className = "message user uploaded-image-message";
          article.dataset.sequence = String(event.sequence);
          article.setAttribute("aria-label", `Uploaded image: ${displayArtifactFilename(attachment.filename, "image")}`);
          article.append(card);
          return article;
        }
      }
      return this._textElement("div", "event-row", `Uploaded ${displayArtifactFilename(payload.filename || payload.relative_path, "file")}`);
    }
    if (event.event_type === "artifact.added") {
      const generatedImage = this._generatedImageArtifactForEvent(event);
      if (generatedImage || payload.source === "generated_image") {
        return this._renderGeneratedImageCard(event, generatedImage);
      }
      return this._renderFileArtifactCard(event);
    }
    if (event.event_type === "thread.updated") {
      return this._textElement("div", "event-row", "Chat settings updated");
    }
    if (event.event_type === "thread.archived") {
      return this._textElement("div", "event-row", "Chat archived");
    }
    if (event.event_type === "thread.restored") {
      return this._textElement("div", "event-row", "Chat restored");
    }
    return null;
  }

  _generatedImageArtifactForEvent(event) {
    const payload = event?.payload && typeof event.payload === "object" ? event.payload : {};
    const artifactId = typeof payload.artifact_id === "string" ? payload.artifact_id : "";
    const artifact = artifactId
      ? this._artifacts.find((item) => item?.artifact_id === artifactId)
      : null;
    return isGeneratedImageArtifact(artifact) ? artifact : null;
  }

  _renderGeneratedImageFailure(event) {
    const article = document.createElement("article");
    article.className = "message assistant generated-image-message";
    article.dataset.sequence = String(event?.sequence ?? "generated-image-failed");
    article.setAttribute("role", "status");
    article.setAttribute("aria-label", "Image generation failed");
    const bubble = document.createElement("div");
    bubble.className = "bubble generated-image-card";
    bubble.append(
      this._textElement("span", "generated-image-kicker", "Image generation failed"),
      this._textElement(
        "span",
        "generated-image-pending",
        "Codex could not publish the generated image safely. Retry the prompt."
      )
    );
    article.append(bubble);
    return article;
  }

  _renderGeneratedImageCard(event, artifact = null) {
    const payload = event?.payload && typeof event.payload === "object" ? event.payload : {};
    const filename = displayArtifactFilename(artifact?.filename || payload.filename);
    const mime = displayArtifactMime(artifact?.mime_type || payload.mime_type);
    const article = document.createElement("article");
    article.className = "message assistant generated-image-message";
    article.dataset.sequence = String(event?.sequence ?? "generated-image");
    article.setAttribute("aria-label", `Generated image: ${filename}`);
    const bubble = document.createElement("div");
    bubble.className = "bubble generated-image-card";
    const heading = document.createElement("div");
    heading.className = "generated-image-heading";
    heading.append(
      this._textElement("span", "generated-image-kicker", "Generated image"),
      this._textElement("span", "generated-image-filename", filename)
    );
    const metadata = [mime];
    if (Number.isSafeInteger(artifact?.size_bytes) && artifact.size_bytes >= 0) {
      metadata.push(this._formatBytes(artifact.size_bytes));
    }
    const action = artifact?.artifact_id
      ? this._actionButton("generated-image-open", "open-artifact-preview", `Open generated image ${filename}`)
      : null;
    if (action) {
      action.dataset.artifactId = artifact.artifact_id;
      action.textContent = "Open preview";
    }
    const download = artifact?.artifact_id
      ? this._actionButton(
        "generated-image-download",
        "download-artifact",
        this._artifactDownloadActionLabel(artifact.artifact_id, filename, "generated image")
      )
      : null;
    if (download) {
      download.dataset.artifactId = artifact.artifact_id;
      const downloadState = this._artifactDownloadState(artifact.artifact_id);
      download.textContent = downloadState === "pending"
        ? "Preparing..."
        : downloadState === "prepared"
          ? "Save file"
          : downloadState === "prepare"
            ? "Prepare download"
            : "Download";
      download.disabled = downloadState === "pending";
    }
    const cachedPreview = artifact?.artifact_id === this._artifactPreview?.artifactId
      && this._artifactPreview?.kind === "image"
      ? createPreviewElement(document, this._artifactPreview, { blobUrl: this._artifactPreview.url })
      : null;
    if (cachedPreview && artifact?.artifact_id) {
      const thumbnail = this._actionButton("generated-image-thumbnail", "open-artifact-preview", `Open generated image ${filename}`);
      thumbnail.dataset.artifactId = artifact.artifact_id;
      thumbnail.append(cachedPreview);
      bubble.append(heading, thumbnail);
      if (isInlineImage(artifact)) this._inlineImages().bindExisting("artifact", artifact, thumbnail, bubble);
    } else {
      bubble.append(heading);
      if (isInlineImage(artifact)) {
        const thumbnail = this._inlineImages().card("artifact", artifact);
        if (thumbnail) bubble.append(thumbnail);
      }
    }
    bubble.append(this._textElement("span", "generated-image-meta", metadata.join(" · ")));
    if (action && download) {
      const actions = document.createElement("div");
      actions.className = "generated-image-actions";
      actions.append(action, download);
      bubble.append(actions);
    } else {
      bubble.append(this._textElement("span", "generated-image-pending", "Available in Files"));
    }
    article.append(bubble);
    return article;
  }

  _renderMessage(role, text, key, label = "", timestamp = "", plaintextNotice = "") {
    const article = document.createElement("article");
    article.className = `message ${role === "user" ? "user" : "assistant"}`;
    article.dataset.sequence = String(key);

    article.setAttribute("aria-label", role === "user" ? "Your message" : "Assistant response");

    if (role === "user" && timestamp) {
      const date = new Date(timestamp);
      if (Number.isFinite(date.getTime())) {
        const today = new Date();
        const yesterday = new Date(today);
        yesterday.setDate(yesterday.getDate() - 1);
        const sameDay = (left, right) => left.getFullYear() === right.getFullYear()
          && left.getMonth() === right.getMonth() && left.getDate() === right.getDate();
        const dateLabel = sameDay(date, today) ? "Today" : sameDay(date, yesterday) ? "Yesterday"
          : new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" }).format(date);
        const timeLabel = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date);
        const time = this._textElement("time", "message-time", `${dateLabel} ${timeLabel}`);
        time.dateTime = date.toISOString();
        article.append(time);
      }
    }

    const bubble = document.createElement("div");
    bubble.className = "bubble";
    if (label) bubble.append(this._textElement("span", "message-state row-meta", label));
    const content = document.createElement("div");
    content.className = "message-content";
    const mathsSources = [];
    if (plaintextNotice) content.append(
      this._textElement("p", "assistant-markdown-overflow-notice", plaintextNotice),
      this._textElement("pre", "assistant-markdown-overflow", String(text ?? ""))
    );
    else if (role === "user") this._renderMessageBody(content, String(text ?? ""));
    else content.append(renderAssistantMarkdown(document, String(text ?? ""), {
      createCodeBlock: (_document, code, language) => this._markdownCodeBlock(code, language),
      onMathSource: (source) => mathsSources.push(source),
    }));
    bubble.append(content);
    article.append(bubble);
    const messageActions = this._messageActions(content, String(text ?? ""), role);
    article.append(messageActions);
    const sourceThreadId = this._selectedThreadId;
    if (mathsSources.length) {
      const sourceActions = mathSourceActions(document, mathsSources, async (source) => {
        const currentSources = [...content.querySelectorAll('[data-math-source]')].map(node => node.dataset.mathSource);
        if (!article.isConnected || sourceThreadId !== this._selectedThreadId
          || currentSources.length !== mathsSources.length || currentSources.some((value, index) => value !== mathsSources[index])) return;
        messageActions._closeMenu(true);
        try {
          await this._writeClipboardText(source);
          this._clearError();
        } catch (error) { this._setError(error); }
      });
      for (const button of sourceActions.querySelectorAll('button')) {
        button.setAttribute('role', 'menuitem');
        button.addEventListener('mousedown', event => event.preventDefault());
        button.setAttribute('aria-label', button.textContent);
        messageActions.querySelector('.message-actions-menu').append(button);
      }
    }
    return article;
  }

  _messageActions(content, original, role) {
    const actions = document.createElement("div");
    actions.className = "message-actions";
    actions.setAttribute("aria-label", "Message actions");
    const threadId = this._selectedThreadId;
    const title = this._activeThread?.title;
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "composer-limits-button message-actions-trigger";
    trigger.textContent = "⋯";
    trigger.setAttribute("aria-label", "Message actions");
    trigger.setAttribute("aria-haspopup", "menu");
    trigger.setAttribute("aria-expanded", "false");
    const menu = document.createElement("div");
    menu.className = "message-actions-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Message actions");
    menu.hidden = true;
    let capturedPassage = null;
    const readMenuSelection = () => {
      try { return this.shadowRoot.getSelection?.() || window.getSelection(); }
      catch { return null; }
    };
    const capture = () => { capturedPassage = selectedMessagePassageResult(content, readMenuSelection()); };
    const close = (restore = false) => {
      menu.hidden = true;
      trigger.setAttribute("aria-expanded", "false");
      capturedPassage = null;
      if (this._openMessageActions === close) this._openMessageActions = null;
      if (restore && trigger.isConnected) trigger.focus();
      capturedPassage = null;
    };
    actions._closeMenu = close;
    trigger.addEventListener("pointerdown", capture);
    actions._captureMenuSelection = capture;
    trigger.addEventListener("focus", () => {
      if (!readMenuSelection()?.isCollapsed || !capturedPassage) capture();
    });
    trigger.addEventListener("pointercancel", () => { capturedPassage = null; });
    trigger.addEventListener("blur", () => { if (menu.hidden) capturedPassage = null; });
    trigger.addEventListener("mousedown", (event) => event.preventDefault());
    trigger.addEventListener("click", () => {
      if (!menu.hidden) { close(true); return; }
      this._openMessageActions?.();
      const current = readMenuSelection();
      if (!current?.isCollapsed || !capturedPassage) capture();
      for (const item of menu.querySelectorAll("[data-passage]")) {
        item.disabled = !capturedPassage?.text;
        item.title = capturedPassage?.text ? item.getAttribute("aria-label") : capturedPassage?.error || "Select a passage inside this message first.";
      }
      selectionHelp.textContent = capturedPassage?.text ? "" : capturedPassage?.error || "Select a passage inside this message to copy or quote it.";
      selectionHelp.hidden = Boolean(capturedPassage?.text);
      menu.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      this._openMessageActions = close;
      const rect = trigger.getBoundingClientRect();
      menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 208))}px`;
      menu.style.top = `${Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - menu.offsetHeight - 8))}px`;
      menu.querySelector("button:not(:disabled)")?.focus({ preventScroll: true });
    });
    actions.addEventListener("keydown", (event) => {
      if (event.key === "Escape" || event.key === "Tab") {
        if (event.key === "Escape") event.preventDefault();
        close(true);
      } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        const items = [...menu.querySelectorAll("button:not(:disabled)")];
        const index = items.indexOf(this.shadowRoot.activeElement);
        items[event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      }
    });
    actions.addEventListener("focusout", () => queueMicrotask(() => {
      if (!actions.contains(this.shadowRoot.activeElement)) close();
    }));
    const selectionHelp = document.createElement("p");
    selectionHelp.className = "row-meta message-selection-help";
    selectionHelp.setAttribute("role", "status");
    menu.append(selectionHelp);
    actions.append(trigger, menu);
    for (const [label, quote, passage] of [
      ["Copy message", false, false], ["Copy passage", false, true],
      ["Quote message", true, false], ["Quote passage", true, true],
    ]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "composer-limits-button";
      button.setAttribute("aria-label", label);
      button.title = label;
      button.textContent = label;
      button.setAttribute("role", "menuitem");
      if (passage) button.dataset.passage = "true";
      let activatedPassage = null;
      const readSelection = () => {
        try { return this.shadowRoot.getSelection?.() || window.getSelection(); }
        catch { return null; }
      };
      if (passage) {
        // Touch may collapse the range when a button takes focus. Capture only
        // for this activation; keyboard focus uses the same validated passage.
        button.addEventListener("pointerdown", () => {
          activatedPassage = selectedMessagePassageResult(content, readSelection());
        });
        button.addEventListener("focus", () => {
          const result = selectedMessagePassageResult(content, readSelection());
          if (result.text || result.error) activatedPassage = result;
        });
        button.addEventListener("blur", () => { activatedPassage = null; });
      }
      // Preserve the selected passage when a mouse user presses an action.
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("click", async () => {
        const selection = readSelection();
        let result = passage ? selectedMessagePassageResult(content, selection) : { text: original, error: "" };
        if (passage && selection?.isCollapsed && (capturedPassage || activatedPassage)) result = capturedPassage || activatedPassage;
        const selected = result.text;
        activatedPassage = null;
        close(!quote);
        if (!selected) {
          this._setError(result.error || "Select a passage inside this message first.");
          return;
        }
        try {
          if (quote) {
            const input = this.shadowRoot.getElementById("prompt-input");
            if (threadId !== this._selectedThreadId || input.disabled || this._promptMutationForThread(threadId)) {
              this._setError("This chat's composer is unavailable. Copy the message instead.");
              return;
            }
            const draft = [input.value, attributedMessageQuote(selected, role, title)].filter(Boolean).join("\n\n");
            input.value = draft;
            this._draft = draft;
            this._setDraftForThread(threadId, draft);
            this._renderComposerState(this._activeThread);
            input.focus();
          } else {
            await this._writeClipboardText(selected);
          }
          this._clearError();
        } catch (error) {
          this._setError(error);
        }
      });
      menu.append(button);
    }
    return actions;
  }

  _renderMessageBody(container, text) {
    let lastIndex = 0;
    let renderedPart = false;
    for (const fence of fencedCodeParts(text)) {
      if (fence.start > lastIndex) {
        container.append(this._textElement("pre", "bubble-text", text.slice(lastIndex, fence.start)));
      }
      container.append(this._markdownCodeBlock(fence.code, fence.language || "code"));
      renderedPart = true;
      lastIndex = fence.end;
    }
    if (lastIndex < text.length || !renderedPart) {
      container.append(this._textElement("pre", "bubble-text", text.slice(lastIndex)));
    }
  }

  _markdownCodeBlock(code, language) {
    return renderCodeBlock(document, code, language, { onCopy: async (original) => {
      try {
        await this._writeClipboardText(original);
        this._clearError();
      } catch (error) {
        this._setError(error.message || "Unable to copy code.");
      }
    } });
  }

  _renderProgress() {
    const container = this.shadowRoot.getElementById("progress-list");
    const items = this._progressItems();
    container.replaceChildren();
    if (!items.length) {
      container.append(this._textElement("div", "empty-note", "No progress yet."));
      return;
    }
    for (const item of items) {
      const row = document.createElement("div");
      row.className = "progress-row";
      const state = ["active", "complete", "error"].includes(item.state) ? item.state : "active";
      row.setAttribute("role", "listitem");
      row.setAttribute("aria-label", `${item.title}${item.meta ? `: ${item.meta}` : ""}. ${state}.`);
      const dot = this._textElement("span", `progress-dot ${state}`, "");
      dot.setAttribute("aria-hidden", "true");
      row.append(dot);
      const titleBlock = document.createElement("div");
      titleBlock.className = "title-block";
      titleBlock.append(this._textElement("span", "thread-name", item.title));
      if (item.meta) {
        titleBlock.append(this._textElement("span", "row-meta", item.meta));
      }
      row.append(titleBlock);
      container.append(row);
    }
  }

  _progressItems() {
    const items = [];
    if (this._status) {
      items.push({
        title: "Home Assistant connected",
        meta: this._isSupervisorConnection() ? "Private App connection" : "Older connection",
        state: "complete",
      });
    }
    if (this._activeThread) {
      const activity = this._runActivityForThread(this._activeThread);
      items.push({
        title: activity.busy
          ? "Run in progress"
          : activity.state === "failed"
            ? "Chat needs attention"
            : "Chat selected",
        meta: this._activeThread.title,
        state: activity.busy ? "active" : activity.state === "failed" ? "error" : "complete",
      });
    }
    if (this._pendingUploads) {
      items.push({
        title: "Uploading files",
        meta: this._uploadProgressText(),
        state: "active",
      });
    } else if ((this._activeThread?.attachments || []).length) {
      items.push({
        title: "Attachments available",
        meta: `${this._activeThread.attachments.length} uploaded`,
        state: "complete",
      });
    }

    const notable = this._events
      .filter((event) =>
        [
          "run.failed",
          "run.interrupted",
          "run.completed",
          "run.queued",
          "run.dequeued",
          "run.queue_cleared",
          "artifact.added",
          "thread.updated",
          "thread.archived",
          "thread.restored",
        ].includes(event.event_type)
      )
      .slice(-4)
      .reverse()
      .map((event) => this._progressItemFromEvent(event));

    return [...items, ...notable].slice(0, 8);
  }

  _progressItemFromEvent(event) {
    const payload = event?.payload && typeof event.payload === "object" ? event.payload : {};
    if (event.event_type === "run.failed") {
      return {
        title: "Run failed",
        meta: "Open the chat and retry when ready.",
        state: "error",
      };
    }
    if (event.event_type === "run.interrupted") {
      return {
        title: "Run interrupted",
        meta: "The Codex runtime restarted; the partial response was preserved.",
        state: "error",
      };
    }
    if (event.event_type === "run.completed") {
      return {
        title: "Run completed",
        meta: this._timeAgo(event.timestamp),
        state: "complete",
      };
    }
    if (event.event_type === "run.queued") {
      return {
        title: "Message queued",
        meta: `${payload.pending_count || 1} pending`,
        state: "active",
      };
    }
    if (event.event_type === "run.dequeued") {
      return {
        title: "Queued message started",
        meta: this._timeAgo(event.timestamp),
        state: "active",
      };
    }
    if (event.event_type === "run.queue_cleared") {
      return {
        title: "Queued messages cleared",
        meta: payload.reason || "Run stopped",
        state: "error",
      };
    }
    if (event.event_type === "artifact.added") {
      return {
        title: "Artifact ready",
        meta: payload.relative_path || payload.filename || "artifact",
        state: "complete",
      };
    }
    if (event.event_type === "thread.updated") {
      return {
        title: "Chat settings updated",
        meta: this._timeAgo(event.timestamp),
        state: "complete",
      };
    }
    if (event.event_type === "thread.archived") {
      return {
        title: "Chat archived",
        meta: this._timeAgo(event.timestamp),
        state: "complete",
      };
    }
    return {
      title: "Chat restored",
      meta: this._timeAgo(event.timestamp),
      state: "complete",
    };
  }

  _clearArtifactRefreshRetry({ resetState = true } = {}) {
    this._artifactRefreshRetryGeneration += 1;
    if (this._artifactRefreshRetryTimer) {
      window.clearTimeout(this._artifactRefreshRetryTimer);
      this._artifactRefreshRetryTimer = null;
    }
    this._artifactRefreshRetryAttempts = 0;
    if (resetState) {
      this._artifactRefreshState = { status: "idle", message: "" };
    }
  }

  _noteArtifactReservationConflict(threadId = this._selectedThreadId, { manual = false, runStatus = null, retryArchive = false } = {}) {
    if (!threadId || threadId !== this._selectedThreadId) {
      return;
    }
    if (retryArchive) {
      this._clearArtifactRefreshRetry({ resetState: false });
      this._artifactRefreshState = {
        status: "retryable",
        message: "Workspace archive is still being prepared.",
        action: "retry-archive",
      };
      this._render();
      return;
    }
    if (!manual && (runStatus || this._activeThread?.status) === "running") {
      this._artifactRefreshState = {
        status: "waiting",
        message: "Files will be available after this run finishes.",
      };
      this._render();
      return;
    }
    if (this._artifactRefreshRetryAttempts >= ARTIFACT_REFRESH_RETRY_MAX_ATTEMPTS) {
      this._artifactRefreshState = {
        status: "retryable",
        message: "Files are still being prepared.",
      };
      this._render();
      return;
    }
    this._artifactRefreshState = {
      status: "retrying",
      message: "Files are still being prepared. Retrying…",
    };
    this._scheduleArtifactRefreshRetry(threadId);
    this._render();
  }

  _noteArtifactRefreshFailure(threadId = this._selectedThreadId) {
    if (!threadId || threadId !== this._selectedThreadId) {
      return;
    }
    this._clearArtifactRefreshRetry({ resetState: false });
    this._artifactRefreshState = {
      status: "retryable",
      tone: "error",
      message: "Files could not be refreshed.",
      action: "retry-artifacts",
    };
  }

  _scheduleArtifactRefreshRetry(threadId = this._selectedThreadId) {
    if (
      this._artifactRefreshRetryTimer
      || !threadId
      || threadId !== this._selectedThreadId
      || !this.isConnected
    ) {
      return;
    }
    const attempt = this._artifactRefreshRetryAttempts;
    const delay = ARTIFACT_REFRESH_RETRY_DELAYS_MS[Math.min(attempt, ARTIFACT_REFRESH_RETRY_DELAYS_MS.length - 1)];
    const generation = this._artifactRefreshRetryGeneration;
    this._artifactRefreshRetryTimer = window.setTimeout(() => {
      this._artifactRefreshRetryTimer = null;
      if (
        generation !== this._artifactRefreshRetryGeneration
        || threadId !== this._selectedThreadId
        || !this.isConnected
      ) {
        return;
      }
      this._artifactRefreshRetryAttempts += 1;
      this._retryArtifactRefresh();
    }, delay);
  }

  async _retryArtifactRefresh({ manual = false } = {}) {
    const threadId = this._selectedThreadId;
    if (!threadId || !this.isConnected) {
      return false;
    }
    if (manual) {
      this._clearArtifactRefreshRetry({ resetState: false });
      this._artifactRefreshState = {
        status: "retrying",
        message: "Refreshing files…",
      };
      this._render();
    }
    const generation = this._artifactRefreshRetryGeneration;
    const isCurrent = () => (
      generation === this._artifactRefreshRetryGeneration
      && threadId === this._selectedThreadId
      && this.isConnected
    );
    try {
      const artifacts = await this._callWS("list_artifacts", { thread_id: threadId });
      if (!isCurrent()) {
        return false;
      }
      this._artifacts = Array.isArray(artifacts) ? artifacts : [];
      this._forceMessageRebuild = true;
      this._clearArtifactRefreshRetry();
      this._syncSelectedArtifact();
      this._render();
      return true;
    } catch (error) {
      if (!isCurrent()) {
        return false;
      }
      if (canDeferArtifactRefresh(error)) {
        this._noteArtifactReservationConflict(threadId, { manual });
        return false;
      }
      this._noteArtifactRefreshFailure(threadId);
      this._render();
      return false;
    }
  }

  _renderArtifacts() {
    const container = this.shadowRoot.getElementById("artifact-list");
    const archiveButton = this.shadowRoot.getElementById("workspace-archive-button");
    if (archiveButton) {
      archiveButton.disabled = this._workspaceArchivePending;
      archiveButton.setAttribute("aria-busy", String(this._workspaceArchivePending));
    }
    this._syncSelectedArtifact();
    if (
      this._preparedArtifactDownload
      && (
        this._preparedArtifactDownload.threadId !== this._selectedThreadId
        || !this._artifacts.some(
          (artifact) => artifact.artifact_id === this._preparedArtifactDownload.artifactId
        )
      )
    ) {
      this._clearPreparedArtifactDownload();
    }
    container.replaceChildren();

    const refreshState = this._artifactRefreshState;
    if (refreshState.status !== "idle") {
      const status = document.createElement("div");
      status.className = `artifact-refresh-status${refreshState.tone === "error" ? " error" : ""}`;
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      status.append(this._textElement("span", "", refreshState.message));
      if (refreshState.status !== "retrying") {
        const action = refreshState.action || "retry-artifacts";
        const label = action === "retry-archive" ? "Retry archive" : "Retry files";
        status.append(this._actionButton("secondary-button small", action, label));
      }
      container.append(status);
    }

    if (!this._artifacts.length) {
      container.append(this._textElement("div", "empty-note", "No files yet."));
      return;
    }

    for (const artifact of this._artifacts) {
      const active = artifact.artifact_id === this._selectedArtifactId;
      const generatedImage = isGeneratedImageArtifact(artifact);
      const row = document.createElement("div");
      row.className = `file-row${active ? " active" : ""}${generatedImage ? " generated-image-file" : ""}`;
      const canPreview = previewDescriptor(artifact, { type: artifact.mime_type }).kind !== "binary"
        || isPdfArtifactCandidate(artifact)
        || isOfficePreviewCandidate(artifact, this._config?.capabilities);
      const select = this._actionButton(
        `file-select${active ? " active" : ""}`,
        "select-artifact",
        `${canPreview ? "Preview" : "View file details for"} ${generatedImage ? "generated image" : artifact.filename || "artifact"}`
      );
      select.dataset.artifactId = String(artifact.artifact_id || "");
      const main = document.createElement("div");
      main.className = "file-main";
      const size = artifact.size_bytes ? ` / ${this._formatBytes(artifact.size_bytes)}` : "";
      main.append(
        this._textElement("span", "file-name", generatedImage ? "Generated image" : artifact.relative_path || artifact.filename || "Artifact"),
        this._textElement("span", "row-meta", `${displayArtifactType(artifact)}${size}`)
      );
      const content = document.createElement("div");
      content.className = "file-select-content";
      const icon = document.createElement("span");
      icon.className = "file-type-icon";
      icon.setAttribute("aria-hidden", "true");
      this._appendTrustedIcon(icon, fileTypeIconMarkup(artifact.filename || artifact.relative_path));
      content.append(icon, main);
      select.append(content);
      const download = this._actionButton(
        "download-button small",
        "download-artifact",
        this._artifactDownloadActionLabel(
          artifact.artifact_id,
          artifact.filename || "artifact"
        )
      );
      download.dataset.artifactId = String(artifact.artifact_id || "");
      const downloadState = this._artifactDownloadState(artifact.artifact_id);
      download.disabled = downloadState === "pending";
      this._appendTrustedIcon(download, icons.download);
      const downloadStateLabel = this._textElement(
        "span",
        "download-state-label",
        this._artifactDownloadVisibleLabel(downloadState)
      );
      downloadStateLabel.hidden = downloadState === "cached";
      download.classList.toggle("has-state-label", downloadState !== "cached");
      download.append(downloadStateLabel);
      row.append(select, download);
      container.append(row);
    }
  }

  _renderArtifactPreview() {
    const container = this.shadowRoot.getElementById("artifact-preview");
    if (!container) return;
    const currentPreview = this._artifactPreview;
    const sectionLabel = this.shadowRoot.querySelector("#artifact-preview-section > .section-label");
    if (sectionLabel) {
      sectionLabel.textContent = currentPreview?.kind === "binary" && currentPreview.artifactId === this._selectedArtifactId
        ? "File details" : "Preview";
    }
    const existingPdfShell = container.querySelector(".pdf-preview-shell");
    if (
      currentPreview?.kind === "pdf"
      && currentPreview.artifactId === this._selectedArtifactId
      && existingPdfShell?.dataset.artifactId === currentPreview.artifactId
    ) {
      this._syncPdfPreviewControls(existingPdfShell);
      void this._ensurePdfPreview(currentPreview);
      return;
    }

    container.replaceChildren();
    if (!this._selectedArtifactId) {
      const empty = document.createElement("div");
      empty.className = "preview-empty";
      empty.append(this._textElement("div", "", "Select an artifact to preview it here."));
      container.append(empty);
      return;
    }
    if (!this._artifactPreview || this._artifactPreview.artifactId !== this._selectedArtifactId) {
      const loading = document.createElement("div");
      loading.className = "preview-empty";
      loading.append(this._textElement("div", "", "Loading preview..."));
      container.append(loading);
      return;
    }

    const preview = this._artifactPreview;
    if (["document", "spreadsheet", "presentation"].includes(preview.kind)) {
      this._renderOfficePreview(preview, container);
      return;
    }
    if (preview.kind === "pdf") {
      this._renderPdfPreview(preview, container);
      return;
    }
    if (this._pdfPreviewArtifactId) this._disposePdfPreview();
    if (preview.kind === "text" || preview.kind === "image") {
      const previewElement = createPreviewElement(document, preview, { blobUrl: preview.url });
      if (previewElement) {
        container.append(previewElement);
        return;
      }
    }

    const binary = document.createElement("div");
    binary.className = "preview-binary";
    binary.append(
      this._textElement("div", "", preview.filename || "Artifact preview unavailable"),
      this._textElement("div", "empty-note", preview.notice || preview.contentType || "Binary file")
    );
    if (preview.retryable) {
      const actions = document.createElement("div");
      actions.className = "preview-actions";
      actions.append(this._actionButton("secondary-button small", "retry-artifact-preview", "Retry preview"));
      binary.append(actions);
    }
    container.append(binary);
  }

  _renderOfficePreview(preview, container) {
    const shell = document.createElement("div");
    shell.className = "office-preview";
    const heading = document.createElement("div");
    heading.className = "office-preview-heading";
    const icon = document.createElement("span");
    icon.className = "file-type-icon";
    icon.setAttribute("aria-hidden", "true");
    this._appendTrustedIcon(icon, fileTypeIconMarkup(preview.filename));
    heading.append(icon, this._textElement("span", "", preview.filename));
    shell.append(heading);
    const note = preview.truncated
      ? "Text-only preview is limited. Download the file for full content and formatting."
      : "Text-only preview. Download the file for formatting, images, charts and other content.";
    shell.append(this._textElement("p", "office-preview-note", note));
    if (preview.kind === "spreadsheet") {
      for (const sheet of preview.sheets || []) {
        const section = document.createElement("section");
        section.append(this._textElement("h3", "", sheet.name));
        const wrap = document.createElement("div");
        wrap.className = "office-preview-table-wrap";
        const table = document.createElement("table");
        table.setAttribute("aria-label", `${sheet.name} preview`);
        const width = Math.max(1, ...sheet.rows.map((row) => row.length));
        const header = document.createElement("tr");
        header.append(document.createElement("th"));
        for (let index = 0; index < width; index += 1) {
          const cell = this._textElement("th", "", String.fromCharCode(65 + index));
          cell.scope = "col";
          header.append(cell);
        }
        table.append(header);
        sheet.rows.forEach((row, index) => {
          const line = document.createElement("tr");
          const number = this._textElement("th", "", String(index + 1));
          number.scope = "row";
          line.append(number);
          for (let column = 0; column < width; column += 1) {
            line.append(this._textElement("td", "", row[column] || ""));
          }
          table.append(line);
        });
        wrap.append(table);
        section.append(wrap);
        shell.append(section);
      }
    } else {
      const sections = preview.kind === "presentation" ? preview.slides : [{ paragraphs: preview.paragraphs }];
      for (const sectionData of sections || []) {
        const page = document.createElement("section");
        page.className = "office-preview-page";
        if (sectionData.name) page.append(this._textElement("h3", "", sectionData.name));
        for (const paragraph of sectionData.paragraphs || []) {
          page.append(this._textElement("p", "", paragraph));
        }
        if (!sectionData.paragraphs?.length) page.append(this._textElement("p", "empty-note", "No text in this section."));
        shell.append(page);
      }
    }
    container.append(shell);
  }

  _renderPdfPreview(preview, container) {
    if (!(preview?.blob instanceof Blob)) {
      const unavailable = document.createElement("div");
      unavailable.className = "preview-binary";
      unavailable.append(
        this._textElement("div", "", preview?.filename || "PDF preview unavailable"),
        this._textElement("div", "empty-note", "Download the PDF to view it.")
      );
      container.append(unavailable);
      return;
    }
    if (this._pdfPreviewArtifactId !== preview.artifactId) {
      this._disposePdfPreview();
      this._pdfPreviewArtifactId = preview.artifactId;
      this._pdfPreviewPage = 1;
      this._pdfPreviewZoom = 1;
      this._pdfPreviewError = "";
    }

    const shell = document.createElement("section");
    shell.className = "pdf-preview-shell";
    shell.dataset.artifactId = preview.artifactId;
    shell.setAttribute("aria-label", `PDF preview: ${preview.filename || "artifact.pdf"}`);

    const toolbar = document.createElement("div");
    toolbar.className = "pdf-preview-toolbar";
    toolbar.setAttribute("role", "toolbar");
    toolbar.setAttribute("aria-label", "PDF preview controls");

    const previous = this._actionButton("pdf-preview-previous", "pdf-previous", "Previous page");
    this._appendTrustedIcon(previous, icons.chevronLeft);
    const pageStatus = this._textElement("span", "pdf-preview-page-status", "Page 1");
    pageStatus.setAttribute("aria-live", "polite");
    const next = this._actionButton("pdf-preview-next", "pdf-next", "Next page");
    this._appendTrustedIcon(next, icons.chevronRight);
    const zoomOut = this._actionButton("pdf-preview-zoom-out", "pdf-zoom-out", "Zoom out");
    zoomOut.append(this._textElement("span", "", "−"));
    const zoomStatus = this._textElement("span", "pdf-preview-page-status pdf-preview-zoom-status", "100%");
    const zoomIn = this._actionButton("pdf-preview-zoom-in", "pdf-zoom-in", "Zoom in");
    zoomIn.append(this._textElement("span", "", "+"));
    const open = this._actionButton("pdf-preview-open", "open-pdf-preview", "Open PDF in a new tab");
    this._appendTrustedIcon(open, icons.external);
    open.append(this._textElement("span", "", "Open"));
    const retry = this._actionButton("pdf-preview-retry", "retry-pdf-preview", "Retry PDF preview");
    this._appendTrustedIcon(retry, icons.refresh);
    retry.append(this._textElement("span", "", "Retry"));
    const download = this._actionButton(
      "pdf-preview-download",
      "download-artifact",
      this._artifactDownloadActionLabel(preview.artifactId, preview.filename || "PDF")
    );
    download.dataset.artifactId = preview.artifactId;
    const downloadState = this._artifactDownloadState(preview.artifactId);
    download.disabled = downloadState === "pending";
    this._appendTrustedIcon(download, icons.download);
    download.append(this._textElement(
      "span",
      "",
      downloadState === "pending"
        ? "Preparing..."
        : downloadState === "prepared"
          ? "Save file"
          : downloadState === "prepare"
            ? "Prepare download"
            : "Download"
    ));
    const pageControls = document.createElement("div");
    pageControls.className = "pdf-preview-control-group";
    pageControls.append(previous, pageStatus, next);
    const zoomControls = document.createElement("div");
    zoomControls.className = "pdf-preview-control-group";
    zoomControls.append(zoomOut, zoomStatus, zoomIn);
    const artifactControls = document.createElement("div");
    artifactControls.className = "pdf-preview-control-group pdf-preview-action-group";
    artifactControls.append(retry, open, download);
    toolbar.append(pageControls, zoomControls, artifactControls);

    const viewport = document.createElement("div");
    viewport.className = "pdf-preview-viewport";
    const canvas = document.createElement("canvas");
    canvas.className = "pdf-preview-canvas";
    canvas.hidden = true;
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", `Page 1 of ${preview.filename || "PDF"}`);
    const status = this._textElement("div", "pdf-preview-status", "Loading PDF…");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    viewport.append(canvas, status);
    shell.append(toolbar, viewport);
    container.append(shell);
    this._syncPdfPreviewControls(shell);
    void this._ensurePdfPreview(preview);
  }

  async _ensurePdfPreview(preview) {
    if (
      preview?.kind !== "pdf"
      || !(preview.blob instanceof Blob)
      || preview.artifactId !== this._pdfPreviewArtifactId
    ) return;
    if (this._pdfPreviewError) return;
    if (this._pdfPreviewDocument) {
      const canvas = this.shadowRoot.querySelector(".pdf-preview-shell .pdf-preview-canvas");
      if (!canvas || canvas.hidden) await this._renderCurrentPdfPage();
      return;
    }
    if (this._pdfPreviewLoadPromise) return this._pdfPreviewLoadPromise;

    const generation = this._pdfPreviewGeneration;
    const loadPromise = loadPdfDocument(preview.blob);
    this._pdfPreviewLoadPromise = loadPromise;
    let loadingTask = null;
    try {
      loadingTask = await loadPromise;
      if (
        generation !== this._pdfPreviewGeneration
        || preview.artifactId !== this._pdfPreviewArtifactId
        || !this.isConnected
      ) {
        await loadingTask.destroy().catch(() => {});
        return;
      }
      this._pdfPreviewLoadingTask = loadingTask;
      const pdfDocument = await loadingTask.promise;
      if (
        generation !== this._pdfPreviewGeneration
        || preview.artifactId !== this._pdfPreviewArtifactId
        || !this.isConnected
      ) {
        await pdfDocument.destroy().catch(() => {});
        return;
      }
      this._pdfPreviewDocument = pdfDocument;
      if (visiblePdfPageCount(pdfDocument) < 1) {
        throw new Error("PDF contains no previewable pages");
      }
      this._pdfPreviewError = "";
      await this._renderCurrentPdfPage();
    } catch {
      if (generation !== this._pdfPreviewGeneration) return;
      const failedDocument = this._pdfPreviewDocument;
      this._pdfPreviewDocument = null;
      if (this._pdfPreviewLoadingTask === loadingTask) this._pdfPreviewLoadingTask = null;
      const destroyTarget = failedDocument || loadingTask;
      if (typeof destroyTarget?.destroy === "function") {
        await Promise.resolve(destroyTarget.destroy()).catch(() => {});
      }
      this._pdfPreviewError = "PDF preview unavailable. Open or download the file to view it.";
      const shell = this.shadowRoot.querySelector(".pdf-preview-shell");
      this._syncPdfPreviewControls(shell);
    } finally {
      if (this._pdfPreviewLoadPromise === loadPromise) this._pdfPreviewLoadPromise = null;
    }
  }

  async _renderCurrentPdfPage() {
    if (this._pdfPreviewRenderPromise) {
      this._pdfPreviewRenderQueued = true;
      return this._pdfPreviewRenderPromise;
    }
    const shell = this.shadowRoot.querySelector(".pdf-preview-shell");
    const canvas = shell?.querySelector(".pdf-preview-canvas");
    const viewport = shell?.querySelector(".pdf-preview-viewport");
    if (!this._pdfPreviewDocument || !shell || !canvas || !viewport) return;
    const generation = ++this._pdfPreviewRenderGeneration;
    const requestedPage = this._pdfPreviewPage;
    const requestedZoom = this._pdfPreviewZoom;
    const controller = new AbortController();
    this._pdfPreviewRenderController = controller;
    const status = shell.querySelector(".pdf-preview-status");
    if (status) {
      status.hidden = false;
      status.textContent = `Rendering page ${this._pdfPreviewPage}…`;
    }
    const renderPromise = renderPdfPage({
        document: this._pdfPreviewDocument,
        pageNumber: requestedPage,
        canvas,
        availableWidth: Math.max(240, viewport.clientWidth - 32),
        zoom: requestedZoom,
        signal: controller.signal,
        onRenderTask: (task) => {
          if (generation === this._pdfPreviewRenderGeneration) this._pdfPreviewRenderTask = task;
        },
      });
    this._pdfPreviewRenderPromise = renderPromise;
    this._syncPdfPreviewControls(shell);
    try {
      const result = await renderPromise;
      if (
        generation !== this._pdfPreviewRenderGeneration
        || !canvas.isConnected
        || requestedPage !== this._pdfPreviewPage
        || Math.abs(requestedZoom - this._pdfPreviewZoom) >= 0.001
      ) return;
      this._pdfPreviewPage = result.pageNumber;
      canvas.hidden = false;
      canvas.setAttribute("aria-label", `PDF page ${result.pageNumber} of ${result.pageCount}`);
      if (status) status.hidden = true;
      this._pdfPreviewError = "";
      this._syncPdfPreviewControls(shell);
    } catch {
      if (generation !== this._pdfPreviewRenderGeneration || controller.signal.aborted) return;
      canvas.hidden = true;
      this._pdfPreviewError = "PDF page could not be rendered. Open or download the file to view it.";
      this._syncPdfPreviewControls(shell);
    } finally {
      if (this._pdfPreviewRenderPromise === renderPromise) this._pdfPreviewRenderPromise = null;
      if (this._pdfPreviewRenderController === controller) this._pdfPreviewRenderController = null;
      this._pdfPreviewRenderTask = null;
      this._syncPdfPreviewControls(shell);
      if (this._pdfPreviewRenderQueued && this._pdfPreviewDocument && this.isConnected) {
        this._pdfPreviewRenderQueued = false;
        void this._renderCurrentPdfPage();
      }
    }
  }

  _syncPdfPreviewControls(shell) {
    if (!shell) return;
    const pageCount = visiblePdfPageCount(this._pdfPreviewDocument);
    const loading = !this._pdfPreviewDocument && !this._pdfPreviewError;
    const unavailable = !this._pdfPreviewDocument;
    const rendering = Boolean(this._pdfPreviewRenderPromise);
    const pageStatus = shell.querySelector(".pdf-preview-page-status:not(.pdf-preview-zoom-status)");
    const zoomStatus = shell.querySelector(".pdf-preview-zoom-status");
    const status = shell.querySelector(".pdf-preview-status");
    if (pageStatus) pageStatus.textContent = pageCount ? `${this._pdfPreviewPage} / ${pageCount}` : "Page —";
    if (zoomStatus) zoomStatus.textContent = `${Math.round(this._pdfPreviewZoom * 100)}%`;
    const previous = shell.querySelector('[data-action="pdf-previous"]');
    const next = shell.querySelector('[data-action="pdf-next"]');
    const zoomOut = shell.querySelector('[data-action="pdf-zoom-out"]');
    const zoomIn = shell.querySelector('[data-action="pdf-zoom-in"]');
    const retry = shell.querySelector('[data-action="retry-pdf-preview"]');
    if (previous) previous.disabled = loading || rendering || this._pdfPreviewPage <= 1;
    if (next) next.disabled = loading || rendering || !pageCount || this._pdfPreviewPage >= pageCount;
    if (zoomOut) zoomOut.disabled = unavailable || rendering || this._pdfPreviewZoom <= PDF_PREVIEW_MIN_SCALE;
    if (zoomIn) zoomIn.disabled = unavailable || rendering || this._pdfPreviewZoom >= PDF_PREVIEW_MAX_SCALE;
    if (retry) {
      retry.hidden = !this._pdfPreviewError;
      retry.disabled = loading || rendering;
    }
    if (status && this._pdfPreviewError) {
      status.hidden = false;
      status.classList.add("error");
      status.removeAttribute("aria-live");
      status.setAttribute("role", "alert");
      status.textContent = this._pdfPreviewError;
    } else if (status) {
      status.classList.remove("error");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
    }
  }

  _setPdfPreviewPage(value) {
    const pageCount = visiblePdfPageCount(this._pdfPreviewDocument);
    if (!pageCount) return;
    const nextPage = Math.min(pageCount, Math.max(1, Number(value) || 1));
    if (nextPage === this._pdfPreviewPage) return;
    this._pdfPreviewPage = nextPage;
    void this._renderCurrentPdfPage();
  }

  _setPdfPreviewZoom(value) {
    const nextZoom = Math.min(PDF_PREVIEW_MAX_SCALE, Math.max(PDF_PREVIEW_MIN_SCALE, Number(value) || 1));
    if (Math.abs(nextZoom - this._pdfPreviewZoom) < 0.001) return;
    this._pdfPreviewZoom = nextZoom;
    void this._renderCurrentPdfPage();
  }

  _openPdfPreview() {
    const safeUrl = sanitizeBlobUrl(this._artifactPreview?.url, { origin: window.location.origin });
    if (!safeUrl) return;
    const opened = window.open(safeUrl, "_blank", "noopener,noreferrer");
    if (opened) opened.opener = null;
  }

  _retryPdfPreview() {
    const preview = this._artifactPreview;
    if (preview?.kind !== "pdf" || !(preview.blob instanceof Blob)) return;
    this._disposePdfPreview();
    this._pdfPreviewArtifactId = preview.artifactId;
    const shell = this.shadowRoot.querySelector(".pdf-preview-shell");
    const status = shell?.querySelector(".pdf-preview-status");
    if (status) {
      status.classList.remove("error");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      status.hidden = false;
      status.textContent = "Loading PDF…";
    }
    this._syncPdfPreviewControls(shell);
    void this._ensurePdfPreview(preview);
  }

  _disposePdfPreview() {
    this._pdfPreviewGeneration += 1;
    this._pdfPreviewRenderGeneration += 1;
    const loadingTask = this._pdfPreviewLoadingTask;
    const pdfDocument = this._pdfPreviewDocument;
    this._pdfPreviewLoadingTask = null;
    this._pdfPreviewDocument = null;
    this._pdfPreviewLoadPromise = null;
    this._pdfPreviewRenderController?.abort();
    this._pdfPreviewRenderController = null;
    this._pdfPreviewRenderTask = null;
    this._pdfPreviewRenderPromise = null;
    this._pdfPreviewRenderQueued = false;
    this._pdfPreviewArtifactId = null;
    this._pdfPreviewPage = 1;
    this._pdfPreviewZoom = 1;
    this._pdfPreviewError = "";
    const destroyTarget = pdfDocument || loadingTask;
    if (typeof destroyTarget?.destroy === "function") {
      void Promise.resolve(destroyTarget.destroy()).catch(() => {});
    }
  }

  _renderActivityCenter() {
    const container = this.shadowRoot.getElementById("activity-center");
    if (!container) return;
    const activity = this._runActivityForThread();
    const sourceCount = activity.runId ? this._events.slice(-2000).reduce((total, event) => {
      const payload = event?.payload && typeof event.payload === "object" ? event.payload : {};
      if (payload.run_id !== activity.runId) return total;
      const count = Array.isArray(payload.sources)
        ? payload.sources.length
        : Array.isArray(payload.citations)
          ? payload.citations.length
          : 0;
      return Math.min(1000, total + count);
    }, 0) : 0;
    const model = getInfoCenterViewModel({
      status: this._status,
      thread: this._activeThread,
      project: this._activeProject(),
      artifacts: this._artifacts,
      panelVersion: PANEL_VERSION,
      runActivity: activity,
      browser: {
        web_search: this._config?.web_search_mode === "live",
        source_count: sourceCount,
      },
    });
    const resources = chatResources(this._events);
    this._childAgentsView.sync();
    const key = JSON.stringify([this._selectedThreadId, this._activityView, resources, this._artifacts, this._activeThread?.attachments, model, activity.stages, this._childAgentsView.version, this._childAgentsView.supported()]);
    if (key === this._resourceRenderKey) return;
    this._resourceRenderKey = key;
    const openResources = new Set([...container.querySelectorAll("details[open]")].map((item) => item.dataset.resource));
    const focusedResource = container.contains(this.shadowRoot.activeElement) ? this.shadowRoot.activeElement?.dataset.resource : null;
    container.replaceChildren();
    if (!this._activityView) this._renderResourceSections(container, resources, openResources);
    if (this._activityView) {
      const plan = document.createElement("section");
      plan.className = "activity-center-section";
      plan.append(this._textElement("h3", "", "Current activity"));
      plan.append(this._textElement("p", "activity-center-summary", activity.currentActivity || activity.action || "No active run"));
      for (const stage of activity.stages || []) plan.append(this._textElement("p", "activity-center-summary", `${stage.status === "completed" ? "✓ " : ""}${stage.label}`));
      container.append(plan);
    }
    const visibleSections = new Set(this._activityView ? ["subagents", "background", "browser"] : ["subagents"]);
    for (const section of model.sections.filter((item) => visibleSections.has(item.id))) {
      const card = document.createElement("section");
      card.className = "activity-center-section";
      card.dataset.section = section.id;
      const rowValues = Object.fromEntries(section.rows.map((row) => [row.label, row.value]));
      const numericRow = (label) => Number.parseInt(rowValues[label] || "0", 10) || 0;
      const hasDetails = section.id === "outputs"
        ? numericRow("Available files") > 0
        : section.id === "subagents"
          ? numericRow("Total") > 0
          : section.id === "background"
            ? !["Ready", "No active run"].includes(rowValues.Run) || rowValues["Current step"] !== "Unavailable"
            : section.id === "browser"
              ? rowValues["Current use"] === "Active"
              : section.id === "sources"
                ? numericRow("Sources") > 0
                : false;
      if (["background", "browser", "sources"].includes(section.id) && !hasDetails) {
        continue;
      }
      const heading = document.createElement("div");
      heading.className = "activity-center-heading";
      heading.append(this._textElement("h3", "", section.title));
      if (section.id === "outputs") {
        const openFiles = this._actionButton("section-action", "select-side-tab", "Open Files");
        openFiles.dataset.sideTab = "files";
        this._appendTrustedIcon(openFiles, icons.plus);
        heading.append(openFiles);
      }
      const summaryText = section.id === "outputs" && !hasDetails
        ? "Create a file or site"
        : section.summary;
      const summary = this._textElement("p", "activity-center-summary", summaryText);
      const rows = document.createElement("div");
      rows.className = "activity-center-rows";
      this._renderKeyValueRows(
        rows,
        section.rows.map((row) => [row.label, row.value]),
        "context-row"
      );
      card.append(heading);
      if (section.id === "subagents" && hasDetails) {
        const active = numericRow("Active");
        const completed = numericRow("Completed");
        const attention = numericRow("Needs attention");
        const attentionLabel = attention
          ? `${attention} need${attention === 1 ? "s" : ""} attention`
          : "";
        const strip = document.createElement("div");
        strip.className = "activity-agent-strip";
        strip.setAttribute(
          "aria-label",
          [`${active} subagents working`, `${completed} done`, attentionLabel].filter(Boolean).join(", "),
        );
        const markers = document.createElement("span");
        markers.className = "activity-agent-markers";
        markers.setAttribute("aria-hidden", "true");
        for (let index = 0; index < Math.min(4, Math.max(1, numericRow("Total"))); index += 1) {
          markers.append(this._textElement("span", "activity-agent-marker", ""));
        }
        strip.append(
          markers,
          this._textElement("span", "activity-agent-working", `${active} working`),
          this._textElement("span", "activity-agent-done", `${completed} done`),
        );
        if (attentionLabel) {
          strip.append(this._textElement("span", "activity-agent-attention", attentionLabel));
        }
        card.append(strip);
      } else {
        card.append(summary);
        if (hasDetails) card.append(rows);
      }
      container.append(card);
    }
    this._childAgentsView.render(container);
    if (focusedResource) [...container.querySelectorAll("[data-resource]")].find((item) => item.dataset.resource === focusedResource)?.focus();
  }

  _renderResourceSections(container, resources, openResources) {
    const section = (id, title, action, label) => {
      const card = document.createElement("section");
      card.className = "activity-center-section";
      card.dataset.section = id;
      const heading = document.createElement("div");
      heading.className = "activity-center-heading";
      heading.append(this._textElement("h3", "", title));
      if (action) {
        const add = this._actionButton("icon-button small section-action", action, label);
        if (action === "select-side-tab") add.dataset.sideTab = "files";
        this._appendTrustedIcon(add, icons.plus);
        heading.append(add);
      }
      card.append(heading);
      container.append(card);
      return card;
    };
    const rowContent = (row, icon, label) => {
      this._appendTrustedIcon(row, icon);
      row.append(this._textElement("span", "resource-name", label));
      row.title = label;
    };
    const link = (item, icon) => {
      const row = document.createElement("a");
      row.className = "resource-row";
      row.href = item.href;
      row.target = "_blank";
      row.rel = "noopener noreferrer";
      row.dataset.resource = item.href;
      rowContent(row, icon, item.title);
      return row;
    };
    const prs = section("pull-requests", "Pull requests");
    for (const item of resources.pullRequests) {
      const detail = document.createElement("details");
      detail.className = "resource-details";
      detail.dataset.resource = item.href;
      detail.open = openResources.has(item.href);
      const summary = document.createElement("summary");
      summary.className = "resource-row";
      summary.dataset.resource = item.href;
      rowContent(summary, icons.pullRequest, item.title);
      const chevron = document.createElement("span");
      chevron.className = "resource-chevron";
      this._appendTrustedIcon(chevron, icons.chevronDown);
      summary.append(chevron);
      const description = this._textElement("p", "", "Linked in this chat. Open GitHub for the current review and merge status.");
      detail.append(summary, description, link({ ...item, title: "Open pull request" }, icons.external));
      prs.append(detail);
    }
    if (!resources.pullRequests.length) prs.append(this._textElement("p", "activity-center-summary", "Pull requests linked in this chat appear here."));
    const outputs = section("outputs", "Outputs", "select-side-tab", "View all workspace files");
    for (const artifact of this._artifacts.slice(0, 100)) {
      const row = this._actionButton("resource-row", "open-artifact-preview", `Open ${artifact.filename || "file"}`);
      row.dataset.artifactId = artifact.artifact_id;
      row.dataset.resource = artifact.artifact_id;
      rowContent(row, icons.file, artifact.relative_path || artifact.filename || "File");
      outputs.append(row);
    }
    if (!this._artifacts.length) outputs.append(this._textElement("p", "activity-center-summary", "Files created in this workspace appear here."));
    const sources = section("sources", "Sources", "upload-file", "Add source files");
    for (const attachment of (this._activeThread?.attachments || []).slice(0, 100)) {
      const detail = document.createElement("details");
      detail.className = "resource-details";
      detail.dataset.resource = attachment.attachment_id;
      detail.open = openResources.has(attachment.attachment_id);
      const summary = document.createElement("summary");
      summary.className = "resource-row";
      summary.dataset.resource = attachment.attachment_id;
      rowContent(summary, icons.file, attachment.relative_path || attachment.filename || "Uploaded file");
      detail.append(summary, this._textElement("p", "", `Uploaded to this chat${attachment.size_bytes ? ` · ${this._formatBytes(attachment.size_bytes)}` : ""}`));
      sources.append(detail);
    }
    for (const item of resources.sources) sources.append(link(item, icons.external));
    if (!resources.sources.length && !this._activeThread?.attachments?.length) sources.append(this._textElement("p", "activity-center-summary", "Uploaded files and links from this chat appear here."));
  }

  _showSideTab(tab, trigger) {
    this._sideTab = tab;
    this._contextVisible = true;
    this._renderSideTabs();
    this._renderChatControls();
    if (this._contextDrawerMedia?.matches && this._mobileDrawer !== "context") this._toggleMobileDrawer("context", trigger);
  }

  _toggleBottomPanel() {
    this._bottomPaneResize.finish(true);
    this._bottomPanelOpen = !this._bottomPanelOpen;
    this.shadowRoot.getElementById("bottom-panel").hidden = !this._bottomPanelOpen;
    this.shadowRoot.getElementById(this._bottomPanelOpen ? "bottom-preview" : "preview-home").append(this.shadowRoot.getElementById("artifact-preview-section"));
    this._renderChatControls();
    if (this._bottomPanelOpen) this._bottomPaneResize.resize();
  }

  _selectBottomTab(tab) {
    for (const name of ["preview", "terminal"]) {
      this.shadowRoot.getElementById(`bottom-${name}`).hidden = name !== tab;
      this.shadowRoot.getElementById(`bottom-${name}-button`).setAttribute("aria-pressed", String(name === tab));
    }
    if (tab === "terminal") this._terminal.resize();
  }

  _renderTerminalAvailability() {
    const button = this.shadowRoot.getElementById("open-terminal-button");
    const explanation = this.shadowRoot.getElementById("terminal-availability");
    const supported = this._config?.capabilities?.includes("workspace_terminal_v1");
    const reason = !supported ? "Update the App to use the workspace terminal."
      : !this._activeThread ? "Select an editable chat to use the workspace terminal."
      : this._activeThread.archived_at ? "Restore this archived chat before opening its terminal."
      : this._activeThread.schedule_eligible === false ? "Assist conversations do not provide a workspace terminal. Choose a regular editable chat."
      : this._activeThread.mode === "observe" ? "Observe mode is read-only. Choose Edit workspace or Full auto in Chat settings to use the terminal."
      : this._runActivityForThread().busy ? "Wait for the current Codex turn to finish before opening the terminal."
      : "";
    button.disabled = Boolean(reason) || Boolean(this._terminalActive);
    explanation.textContent = reason;
    explanation.hidden = !reason;
    if (reason) button.setAttribute("aria-describedby", "terminal-availability");
    else button.removeAttribute("aria-describedby");
    button.removeAttribute("title");
  }

  _renderChatControls() {
    this._renderTerminalAvailability();
    const root = this.shadowRoot;
    root.querySelector(".shell").classList.toggle("context-hidden", !this._contextVisible);
    root.getElementById("toggle-context-button").setAttribute("aria-expanded", String(this._contextVisible));
    root.getElementById("toggle-bottom-button").setAttribute("aria-expanded", String(this._bottomPanelOpen));
    root.getElementById("toggle-activity-button").setAttribute("aria-pressed", String(this._activityView && this._sideTab === "activity"));
    root.getElementById("share-chat-button").disabled = !this._selectedThreadId;
    root.getElementById("chat-menu-button").disabled = !this._selectedThreadId;
    root.getElementById("chat-menu-button").setAttribute("aria-controls", "chat-context-menu");
    this._chatContextMenu.sync();
  }

  async _shareChat() {
    const url = authenticatedChatUrl(window.location, this._selectedThreadId);
    if (!url) return;
    try {
      await this._writeClipboardText(url);
      this.shadowRoot.getElementById("share-status").textContent = "Chat link copied. Home Assistant sign-in is required.";
      this._setTooltipTarget(this.shadowRoot.getElementById("share-chat-button"), "Link copied · Home Assistant sign-in required");
    } catch {
      this._setError(new Error("Could not copy the chat link. Check your browser's clipboard permission."));
      this._render();
    }
  }

  _renderContextUsage() {
    const button = this.shadowRoot.getElementById("context-usage-button");
    if (!button) return;
    const usage = contextUsage(this._activeThread?.context_usage);
    button.hidden = !this._activeThread || !usage.known;
    button.setAttribute("aria-label", `${usage.label}. Open usage details`);
    button.title = usage.label;
    this._setTooltipTarget(button, usage.label);
    button.dataset.level = usage.percent === null ? "unknown" : usage.percent >= 95 ? "full" : usage.percent >= 80 ? "high" : "normal";
    button.querySelector(".context-fill").setAttribute("stroke-dasharray", `${usage.percent ?? 0} 100`);
  }

  _renderUsagePanel() {
    const container = this.shadowRoot.getElementById("usage-panel");
    if (!container) return;
    const limits = this._status?.limits;
    const usageKey = JSON.stringify([
      limits,
      this._status?.account,
      this._activeThread?.context_usage,
      this._config?.capabilities,
      this._authViewModel().signedIn,
      this._pendingResetCredit,
      this._resetCreditBusy,
      this._resetCreditNotice,
    ]);
    if (usageKey === this._renderedUsageKey) return;
    this._renderedUsageKey = usageKey;
    const grid = document.createElement("div");
    grid.className = "usage-limit-grid";
    const shortWindowEmptyLabel = limits?.available && !limits?.primary && limits?.secondary ? "Off" : "Unavailable";
    grid.append(
      this._compactLimitCard("5 hours", limits?.primary, shortWindowEmptyLabel),
      this._compactLimitCard("Weekly", limits?.secondary)
    );
    const summary = this._textElement("p", "usage-note", this._limitsFootnote(limits));
    const account = this._status?.account;
    const details = document.createElement("div");
    details.className = "context-list";
    this._renderKeyValueRows(details, [
      ["Plan", normalizePlanType(limits?.plan_type || account?.plan_type)],
      ["5-hour window", limits?.available && !limits?.primary && limits?.secondary ? "Off" : limits?.primary ? "Enabled" : "Unavailable"],
      ["Weekly window", limits?.secondary ? this._formatPercent(limits.secondary.remaining_percent) : "Unavailable"],
      ["Snapshot", limits?.updated_at ? this._timeAgo(limits.updated_at) : "Unavailable"],
    ], "context-row");
    const context = this._textElement("p", "usage-note context-usage-summary", contextUsage(this._activeThread?.context_usage).label);
    const contextNote = this._textElement("p", "usage-note", "Last reported context for this chat. Codex may compact earlier conversation as the context fills; this is separate from your account limits.");
    container.replaceChildren(context, contextNote, grid, summary);
    if (this._config?.capabilities?.includes("reset_credits_v1") && this._authViewModel().signedIn) {
      const section = document.createElement("section");
      section.className = "reset-credit-section";
      section.append(this._textElement("h3", "", "Usage resets"));
      const available = limits?.reset_credits?.available_count;
      section.append(this._textElement("p", "usage-note", available == null
        ? "Reset credit availability is unavailable."
        : `${available} reset credit${available === 1 ? "" : "s"} available.`));
      const credits = limits?.reset_credits?.credits;
      const visibleCredits = Array.isArray(credits) ? credits.slice() : [];
      if (this._pendingResetCredit && !visibleCredits.some((credit) => credit.id === this._pendingResetCredit.id)) {
        visibleCredits.push({ id: this._pendingResetCredit.id, title: "Previous reset attempt" });
      }
      if (!Array.isArray(credits) && available > 0) {
        section.append(this._textElement("p", "usage-note", "The account reported a count but did not provide individual credit details. Refresh usage to check again."));
      }
      for (const credit of visibleCredits) {
        const row = document.createElement("div");
        row.className = "reset-credit-row";
        row.append(this._textElement("span", "", credit.title || "Codex usage reset"));
        row.append(this._textElement("span", "usage-note", credit.expires_at
          ? `Expires ${this._formatCreditExpiry(credit.expires_at)}` : "No expiry reported"));
        const selected = this._pendingResetCredit?.id === credit.id;
        const button = this._actionButton("text-button", selected ? "confirm-reset-credit" : "select-reset-credit", selected ? "Confirm use of this reset credit" : "Use reset");
        if (!selected) button.dataset.creditId = credit.id;
        button.textContent = selected ? "Confirm use" : "Use reset";
        button.disabled = this._resetCreditBusy;
        row.append(button);
        if (selected) {
          row.append(this._textElement("p", "usage-note", "This uses one reset credit for your current Codex account. It cannot be undone."));
          const cancel = this._actionButton("text-button", "cancel-reset-credit", "Cancel reset");
          cancel.textContent = "Cancel";
          cancel.disabled = this._resetCreditBusy;
          row.append(cancel);
        }
        section.append(row);
      }
      if (this._resetCreditNotice) {
        const notice = this._textElement("p", "usage-note", this._resetCreditNotice);
        notice.setAttribute("role", "status");
        section.append(notice);
      }
      container.append(section);
    }
    container.append(details);
  }

  async _consumeResetCredit() {
    if (this._resetCreditBusy || !this._pendingResetCredit || !this._config?.capabilities?.includes("reset_credits_v1")) return;
    this._resetCreditBusy = true;
    this._renderUsagePanel();
    try {
      const result = await this._callWS("consume_reset_credit", {
        credit_id: this._pendingResetCredit.id,
        idempotency_key: this._pendingResetCredit.key,
      });
      this._resetCreditNotice = {
        reset: "Reset applied to eligible Codex usage windows.",
        alreadyRedeemed: "This reset was already applied.",
        nothingToReset: "No current usage window can be reset.",
        noCredit: "This reset credit is no longer available.",
      }[result?.outcome] || "Reset result unavailable. Refresh usage before trying again.";
      if (["reset", "alreadyRedeemed", "nothingToReset", "noCredit"].includes(result?.outcome)) {
        this._pendingResetCredit = null;
        try {
          this._mergeStatus(await this._callWS("get_status"));
        } catch {
          this._resetCreditNotice += " Refresh usage to see the latest balance.";
        }
      }
    } catch {
      this._resetCreditNotice = "Could not confirm the reset. Retrying will use the same attempt; check usage before trying again.";
    } finally {
      this._resetCreditBusy = false;
      this._renderUsagePanel();
      this._renderStatusBanner();
    }
  }

  _renderSideTabs() {
    const allowed = INFO_TABS.map((tab) => tab.id);
    if (!allowed.includes(this._sideTab)) this._sideTab = "activity";
    for (const tab of this.shadowRoot.querySelectorAll('[role="tab"][data-side-tab]')) {
      const selected = tab.dataset.sideTab === this._sideTab;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    for (const panel of this.shadowRoot.querySelectorAll("[data-side-tab-panel]")) {
      panel.hidden = panel.dataset.sideTabPanel !== this._sideTab;
    }
    const title = this.shadowRoot.getElementById("side-panel-title");
    if (title) title.textContent = this._sideTab[0].toUpperCase() + this._sideTab.slice(1);
  }

  _renderContext() {
    const container = this.shadowRoot.getElementById("context-list");
    const thread = this._activeThread;
    const project = this._activeProject();
    const account = this._status?.account;
    const rows = [
      ["ChatGPT", this._authViewModel().signedIn ? "Connected" : "Not connected"],
      ["Account plan", normalizePlanType(account?.plan_type)],
      ["Workspace", this._workspaceLabel(thread?.workspace_path || project?.root_path)],
      ["Context", project?.kind === "direct" ? "Direct chats" : project?.name || "Not selected"],
      ["Mode", thread?.mode === HOST_MODE ? HOST_LABEL : thread?.mode || "full-auto"],
      ["Model", thread?.effective_model || project?.default_model || this._defaultModel()],
      ["Thinking", thread?.effective_thinking_level || project?.default_thinking_level || "medium"],
      ["Uploads", String(thread?.attachments?.length || 0)],
      ["Queued steer", String(thread?.pending_prompts?.length || 0)],
      ["Files", String(this._artifacts.length)],
    ];

    this._renderKeyValueRows(container, rows, "context-row");
  }

  _renderDiagnostics() {
    const container = this.shadowRoot.getElementById("diagnostics-list");
    const model = this._runtimeViewModel();
    const rows = model.items.map((item) => [
      item.label,
      [item.version, item.state === "ready" ? "Ready" : "Attention"].filter(Boolean).join(" · "),
    ]);
    this._renderKeyValueRows(container, rows, "diagnostics-row");
    if (model.notice) {
      container.append(this._textElement("div", "runtime-notice", model.notice));
    }
  }

  async _loadStatus() {
    this._mergeStatus(await this._callWS("get_status"));
  }

  async _loadProjects() {
    this._projects = await this._callWS("list_projects");
    if (this._selectedProjectId && !this._projects.some((project) => project.project_id === this._selectedProjectId)) {
      this._selectedProjectId = null;
    }
    if (!this._selectedProjectId) {
      this._selectedProjectId = this._directProject()?.project_id || this._projects[0]?.project_id || null;
    }
  }

  async _loadThreads({ reportRefreshError = true, preserveThread = null } = {}) {
    const selectionEpoch = this._threadSelectionEpoch;
    const listedThreads = await this._callWS("list_threads", {
      include_archived: true,
    });
    // This inventory predates a choice made while the request was pending.
    // Preserve that known choice for this response only; a later inventory
    // can still remove it if the chat really was deleted.
    const currentChoice = selectionEpoch !== this._threadSelectionEpoch && this._threadSelectionDeliberate
      ? this._threads.find((thread) => thread.thread_id === this._selectedThreadId)
        || (this._activeThread?.thread_id === this._selectedThreadId ? this._activeThread : null)
      : null;
    const retainedThread = currentChoice || preserveThread;
    this._threads = retainedThread && !listedThreads.some(
      (thread) => thread.thread_id === retainedThread.thread_id
    )
      ? [retainedThread, ...listedThreads]
      : listedThreads;
    if (!this._sharedThreadChecked) {
      this._sharedThreadChecked = true;
      const parameters = new URL(window.location.href).searchParams;
      const sharedId = parameters.get("thread");
      if (parameters.has("interaction")) {
        const interactionId = parameters.get("interaction");
        const validThreadId = typeof sharedId === "string" && QUESTION_LINK_THREAD_ID.test(sharedId);
        const validInteractionId = typeof interactionId === "string" && QUESTION_LINK_INTERACTION_ID.test(interactionId);
        this._questionDeepLink = {
          threadId: validThreadId ? sharedId : null,
          interactionId: validInteractionId ? interactionId : null,
          invalid: !validThreadId || !validInteractionId,
          ready: false,
          focused: false,
        };
      }
      const shared = this._threads.find((thread) => thread.thread_id === sharedId);
      if (shared) {
        this._setSelectedThreadId(shared.thread_id, { deliberate: true });
        this._selectedProjectId = shared.project_id;
      } else if (sharedId && !this._questionDeepLink) {
        throw new Error("This shared chat is no longer available on this Home Assistant.");
      } else if (this._questionDeepLink && sharedId) {
        this._questionDeepLink.threadId = null;
        this._questionDeepLink.invalid = this._questionDeepLink.invalid
          || !QUESTION_LINK_THREAD_ID.test(sharedId);
      }
    }
    if (this._selectedThreadId && !this._threads.some((thread) => thread.thread_id === this._selectedThreadId)) {
      this._setSelectedThreadId(null);
    }
    const selected = this._threads.find((thread) => thread.thread_id === this._selectedThreadId);
    if (selected && !this._threadCanBeDefault(selected) && !this._threadSelectionDeliberate) {
      this._setSelectedThreadId(null);
      this._stopEventSubscription();
      this._retireThreadInteractionState(null);
      this._activeThread = null;
      this._resetEventState();
    }
    if (!this._selectedThreadId) {
      const firstActive = this._threads.find((thread) => this._threadCanBeDefault(thread));
      this._setSelectedThreadId(firstActive?.thread_id || null);
    }
    if (this._questionDeepLink && !this._questionDeepLink.threadId) {
      this._questionDeepLink.threadId = this._selectedThreadId;
    }
    if (!this._selectedProjectId && this._threads.length) {
      this._selectedProjectId = this._threads[0].project_id;
    }
    if (this._selectedThreadId) {
      const threadId = this._selectedThreadId;
      const selectionEpoch = this._threadSelectionEpoch;
      await this._refreshSelectedThreadAndStartPolling(threadId, selectionEpoch, {
        reportError: reportRefreshError,
      });
    }
  }

  async _refreshActiveThread({
    reportError = true,
    errorSource = null,
    expectedErrorRevision = null,
    cursorFloor = null,
  } = {}) {
    const threadId = this._selectedThreadId;
    const selectionEpoch = this._threadSelectionEpoch;
    const refreshEpoch = ++this._threadSnapshotEpoch;
    const isCurrent = () => (
      refreshEpoch === this._threadSnapshotEpoch
      && this._threadSelectionIsCurrent(threadId, selectionEpoch)
    );
    if (!threadId) {
      this._stopEventSubscription();
      this._clearArtifactRefreshRetry();
      this._clearInteractionExpiryTimer();
      this._activeThread = null;
      this._resetEventState();
      this._artifacts = [];
      this._selectedArtifactId = null;
      this._clearArtifactPreview();
      this._pendingInteractions = [];
      this._interactionMutations.clear();
      this._interactionAnswers.clear();
      this._promptMutation = null;
      this._render();
      return true;
    }

    try {
      const [thread, events, status, interactions] = await Promise.all([
        this._callWS("get_thread", { thread_id: threadId }),
        this._loadThreadEventHistory(threadId),
        this._callWS("get_status"),
        this._listPendingInteractions(threadId),
      ]);
      if (!isCurrent()) {
        return false;
      }
      let artifacts;
      try {
        artifacts = await this._callWS("list_artifacts", { thread_id: threadId });
      } catch (error) {
        if (canDeferArtifactRefresh(error)) {
          this._noteArtifactReservationConflict(threadId, { runStatus: thread?.status });
        } else {
          this._noteArtifactRefreshFailure(threadId);
        }
      }
      if (!isCurrent()) {
        return false;
      }
      this._activeThread = thread;
      void this._loadPromptQueue(threadId);
      void this._loadGitContext();
      void this._restoreRecoveredDraft(threadId);
      this._selectedProjectId = thread.project_id;
      const authoritativeEvents = parseEvents(events).filter(
        (event) => !event.thread_id || event.thread_id === threadId
      );
      const replayEvents = authoritativeEvents.filter(
        (event) => event.event_type !== "bridge.snapshot_required" && event.event_type !== "bridge.error"
      );
      const authoritativeCursor = Math.max(
        authoritativeEvents.at(-1)?.sequence || 0,
        Number.isSafeInteger(cursorFloor) && cursorFloor >= 0 ? cursorFloor : 0
      );
      // A full get_events replay is authoritative. Historical replay controls
      // advance the cursor but cannot truncate later transcript events or
      // permanently request another snapshot.
      this._eventStream = {
        ...createEventStreamState(),
        cursor: authoritativeCursor,
        events: replayEvents,
        needsSnapshot: false,
        error: null,
      };
      this._events = replayEvents;
      this._sequence = authoritativeCursor;
      if (artifacts) {
        this._artifacts = artifacts;
        this._clearArtifactRefreshRetry();
      }
      this._replacePendingInteractions(interactions);
      if (this._questionDeepLink?.threadId === threadId) {
        this._questionDeepLink.ready = true;
      }
      this._mergeStatus(status);
      this._threadRefreshGraceUntil = 0;
      this._forceMessageRebuild = true;
      this._syncThreadListStatus();
      this._syncSelectedArtifact();
      if (this._promptMutationForThread(threadId)) {
        this._settlePromptMutationFromEvents();
      }
      if (
        expectedErrorRevision === null
        || this._errorRevision === expectedErrorRevision
      ) {
        this._clearError(errorSource === null ? {} : { source: errorSource });
      }
      this._render();
      this._startEventSubscription();
      return true;
    } catch (error) {
      if (
        isCurrent()
        && reportError
        && (expectedErrorRevision === null || this._errorRevision === expectedErrorRevision)
        && (errorSource === null || this._canSetBackgroundError(errorSource))
      ) {
        this._setError(error, errorSource === null ? {} : { source: errorSource });
      }
      return false;
    }
  }

  _renderFileArtifactCard(event) {
    const payload = event?.payload && typeof event.payload === "object" ? event.payload : {};
    const artifact = this._artifacts.find((item) => item?.artifact_id === payload.artifact_id);
    const filename = displayArtifactFilename(artifact?.filename || payload.filename || payload.relative_path, "File");
    const article = document.createElement("article");
    article.className = "message assistant artifact-file-message";
    article.dataset.sequence = String(event?.sequence ?? "artifact-file");
    article.setAttribute("aria-label", `File ready: ${filename}`);
    const bubble = document.createElement("div");
    bubble.className = "bubble artifact-file-card";
    const heading = document.createElement("div");
    heading.className = "artifact-file-heading";
    const icon = this._textElement("span", "artifact-file-icon", "");
    icon.setAttribute("aria-hidden", "true");
    this._appendTrustedIcon(icon, fileTypeIconMarkup(filename));
    const info = document.createElement("div");
    info.className = "artifact-file-info";
    const size = Number.isSafeInteger(artifact?.size_bytes) && artifact.size_bytes >= 0
      ? ` · ${this._formatBytes(artifact.size_bytes)}` : "";
    info.append(
      this._textElement("span", "artifact-file-name", filename),
      this._textElement("span", "artifact-file-meta", `${displayArtifactType(artifact || payload)}${size}`)
    );
    heading.append(icon, info);
    bubble.append(heading);
    if (isInlineImage(artifact)) {
      const thumbnail = this._inlineImages().card("artifact", artifact);
      if (thumbnail) bubble.append(thumbnail);
    }
    if (artifact?.artifact_id) {
      const actions = document.createElement("div");
      actions.className = "artifact-file-actions";
      const canPreview = previewDescriptor(artifact, { type: artifact.mime_type }).kind !== "binary"
        || isPdfArtifactCandidate(artifact)
        || isOfficePreviewCandidate(artifact, this._config?.capabilities);
      const preview = this._actionButton("artifact-file-preview", "open-artifact-preview",
        `${canPreview ? "Preview" : "View file details for"} ${filename}`);
      preview.dataset.artifactId = artifact.artifact_id;
      preview.textContent = canPreview ? "Preview" : "View file";
      const download = this._actionButton("artifact-file-download", "download-artifact",
        this._artifactDownloadActionLabel(artifact.artifact_id, filename));
      download.dataset.artifactId = artifact.artifact_id;
      const state = this._artifactDownloadState(artifact.artifact_id);
      download.textContent = this._artifactDownloadVisibleLabel(state);
      download.disabled = state === "pending";
      actions.append(preview, download);
      bubble.append(actions);
    } else {
      bubble.append(this._textElement("span", "artifact-file-meta", "Available in Files"));
    }
    article.append(bubble);
    return article;
  }

  async _loadThreadEventHistory(threadId) {
    if (!this._config?.capabilities?.includes("api_v1")) {
      return this._callWS("get_events", { thread_id: threadId, after: 0 });
    }
    const history = [];
    let cursor = 0;
    // A full replay is needed before the transcript can be considered current.
    // The backend pages this journal; one page can predate the latest user prompt.
    for (let page = 0; page < MAX_RETAINED_EVENTS; page += 1) {
      const batch = await this._callWS("get_events", {
        after: cursor,
        scopes: ["thread"],
        thread_ids: [threadId],
      });
      if (Array.isArray(batch)) return batch;
      if (!batch || !Array.isArray(batch.events)) throw new Error("Chat history is unavailable.");
      for (const event of batch.events) {
        if (event.scope === "thread" && event.thread_id === threadId && Number.isSafeInteger(event.cursor)) {
          history.push({ ...event, sequence: event.cursor });
        }
      }
      if (history.length > MAX_RETAINED_EVENTS) {
        throw new Error("Chat history exceeds the supported limit.");
      }
      if (!batch.has_more) return history;
      if (!Number.isSafeInteger(batch.next_cursor) || batch.next_cursor <= cursor) {
        throw new Error("Chat history could not advance.");
      }
      cursor = batch.next_cursor;
    }
    throw new Error("Chat history is too long to load safely.");
  }

  async _retryError() {
    if (this._isLoading || !this._errorRetryable) {
      return;
    }
    this._clearError();
    this._render();
    if (!this._config) {
      await this._bootstrap();
      return;
    }
    if (this._selectedThreadId) {
      await this._refreshActiveThread();
      return;
    }
    try {
      await Promise.all([this._loadStatus(), this._loadProjects()]);
      await this._loadThreads();
      this._clearError();
      this._render();
    } catch (error) {
      this._setError(error);
    }
  }

  _openProjectFormForCreate() {
    const wasCreateMode = this._projectFormMode === "create";
    const wasVisible = this._showProjectForm;
    this._projectFormMode = "create";
    this._editingProjectId = null;
    this._showProjectForm = !(wasVisible && wasCreateMode);
    this._showThreadForm = false;
    const defaultModel = this._defaultModel();
    this._projectForm = {
      name: "",
      rootPath: "",
      defaultModel,
      defaultThinkingLevel: this._defaultThinkingLevel(defaultModel),
    };
    this._folderDraft = "";
    this._browseState = null;
    this._render();
  }

  _openProjectFormForEdit(projectId) {
    if (this._isLegacyConnection()) {
      return;
    }
    const project = this._projects.find((item) => item.project_id === projectId);
    if (!project || project.kind !== "project") {
      return;
    }
    this._projectFormMode = "edit";
    this._editingProjectId = projectId;
    this._showProjectForm = true;
    this._showThreadForm = false;
    this._projectForm = {
      name: project.name,
      rootPath: this._normalizedWorkspacePath(project.root_path) || "",
      defaultModel: project.default_model,
      defaultThinkingLevel: project.default_thinking_level,
    };
    this._folderDraft = "";
    this._browseState = null;
    this._selectedProjectId = projectId;
    this._render();
  }

  _closeProjectForm() {
    this._showProjectForm = false;
    this._folderDraft = "";
    this._browseState = null;
    this._render();
  }

  _openThreadFormForProject(projectId) {
    this._showThreadForm = true;
    this._showProjectForm = false;
    this._threadForm = {
      threadId: null,
      title: "",
      mode: this._preferences.mode,
      projectId,
    };
    this._selectedProjectId = projectId || this._directProject()?.project_id || this._selectedProjectId;
    this._render();
    queueMicrotask(() => this.shadowRoot.getElementById("thread-title-input")?.focus());
  }

  _openThreadFormForEdit(threadId) {
    const thread = this._activeThread?.thread_id === threadId
      ? this._activeThread
      : this._threads.find((item) => item.thread_id === threadId);
    if (!thread) return;
    this._showThreadForm = true;
    this._showProjectForm = false;
    this._threadForm = {
      threadId,
      title: thread.title || "",
      mode: thread.mode || "edit",
      projectId: thread.project_id || null,
      hostAccessGrant: thread.host_access_grant || null,
    };
    if (this._mobileDrawerMedia?.matches && this._mobileDrawer !== "navigation") {
      this._toggleMobileDrawer("navigation", this.shadowRoot.getElementById("chat-menu-button"));
    }
    this._render();
    queueMicrotask(() => this.shadowRoot.getElementById("thread-title-input")?.focus());
  }

  _toggleSection(section) {
    if (!section) {
      return;
    }
    this._collapsedSections[section] = !this._collapsedSections[section];
    this._render();
  }

  _toggleProjectCollapse(projectId) {
    if (!projectId) {
      return;
    }
    this._collapsedProjects[projectId] = !this._collapsedProjects[projectId];
    this._render();
  }

  _toggleProjectActions(projectId) {
    if (!projectId) {
      return;
    }
    const expanded = !this._expandedProjectActions[projectId];
    this._expandedProjectActions = expanded ? { [projectId]: true } : {};
    this._syncRailMenus();
    this.shadowRoot.getElementById(`project-actions-toggle-${projectId}`)?.focus();
  }

  _hasOpenRailMenu() {
    return Object.values(this._expandedProjectActions).some(Boolean);
  }

  _closeRailMenus({ restoreFocus = false } = {}) {
    const projectId = Object.keys(this._expandedProjectActions).find(
      (candidate) => this._expandedProjectActions[candidate]
    );
    if (!projectId) return;
    this._expandedProjectActions = {};
    this._syncRailMenus();
    if (restoreFocus) this.shadowRoot.getElementById(`project-actions-toggle-${projectId}`)?.focus();
  }

  _syncRailMenus() {
    for (const toggle of this.shadowRoot.querySelectorAll('[data-action="toggle-project-actions"]')) {
      const expanded = Boolean(this._expandedProjectActions[toggle.dataset.projectId]);
      const projectName = toggle.closest(".project-head")?.querySelector(".project-name")?.textContent || "project";
      const label = `${expanded ? "Hide" : "Show"} more actions for ${projectName}`;
      toggle.setAttribute("aria-expanded", String(expanded));
      toggle.setAttribute("aria-label", label);
      this._setTooltipTarget(toggle, label);
      this.shadowRoot.getElementById(toggle.getAttribute("aria-controls"))?.toggleAttribute("hidden", !expanded);
    }
  }

  _selectProject(projectId, { assistant = false } = {}) {
    this._selectedProjectId = projectId;
    const project = this._projects.find((item) => item.project_id === projectId) || null;
    const visibleThread = (assistant ? this._assistantThreads() : this._threads).find(
      (thread) =>
        thread.project_id === projectId &&
        this._isAssistantThread(thread) === assistant &&
        (assistant || this._threadMatchesQuery(thread)) &&
        (project?.archived_at ? true : !thread.archived_at)
    );
    if (visibleThread && visibleThread.thread_id !== this._selectedThreadId) {
      this._selectThread(visibleThread.thread_id);
      return;
    }
    if (!visibleThread) {
      this._setSelectedThreadId(null);
      this._stopEventSubscription();
      this._retireThreadInteractionState(null);
      this._activeThread = null;
      this._resetEventState();
      this._artifacts = [];
      this._selectedArtifactId = null;
      this._clearArtifactPreview();
      this._forceMessageRebuild = true;
    }
    this._render();
  }

  async _selectThread(threadId) {
    this._chatContextMenu.close();
    void this._chatContextMenu.markOpened(threadId);
    if (!threadId) {
      return;
    }
    this._stopEventSubscription();
    this._retireThreadInteractionState(threadId);
    const selectionEpoch = this._setSelectedThreadId(threadId, { force: true, deliberate: true });
    this._resetEventState();
    this._activeThread = null;
    this._forceMessageRebuild = true;
    await this._refreshSelectedThreadAndStartPolling(threadId, selectionEpoch);
  }

  _setSelectedThreadId(threadId, { force = false, deliberate = false } = {}) {
    const nextThreadId = typeof threadId === "string" && threadId ? threadId : null;
    if (force || nextThreadId !== this._selectedThreadId) {
      this._threadSelectionDeliberate = deliberate;
      if (nextThreadId !== this._selectedThreadId) {
        this._clearConversationSearch();
        this._timelineSelectedSequence = null;
        this._timelineTabStopSequence = null;
        this._timelinePreviewSequence = null;
        this._conversationTurns = [];
        this._stopDictation({ abort: true });
        if (this._threadForm.threadId) this._showThreadForm = false;
        void this._terminal.close();
        this._chatContextMenu.close();
      }
      this._stopPolling();
      this._clearArtifactRefreshRetry();
      this._runActivityDetailsOpen = false;
      this._threadSelectionEpoch += 1;
      this._threadSnapshotEpoch += 1;
      this._threadRefreshGraceUntil = 0;
      this._invalidateArtifactDownloads();
      this._artifacts = [];
      this._selectedArtifactId = null;
      this._clearArtifactPreview();
    }
    if (deliberate) this._threadSelectionDeliberate = true;
    this._selectedThreadId = nextThreadId;
    this._inlineImageController?.setThread(nextThreadId || "");
    return this._threadSelectionEpoch;
  }

  _threadSelectionIsCurrent(threadId, selectionEpoch) {
    return threadId === this._selectedThreadId && selectionEpoch === this._threadSelectionEpoch;
  }

  async _refreshSelectedThreadAndStartPolling(threadId, selectionEpoch, options = {}) {
    const refreshed = await this._refreshActiveThread(options);
    if (this._threadSelectionIsCurrent(threadId, selectionEpoch)) {
      this._startPolling();
    }
    return refreshed;
  }

  _retireThreadInteractionState(nextThreadId) {
    if (this._terminal.session?.thread_id !== nextThreadId) void this._terminal.close();
    this._clearInteractionExpiryTimer();
    this._pendingInteractions = [];
    this._interactionMutations.clear();
    this._interactionAnswers.clear();
    this._announcedInteractionIds.clear();
    if (this._promptMutation?.threadId) {
      this._promptMutations.set(this._promptMutation.threadId, this._promptMutation);
    }
    this._promptMutation = this._promptMutationForThread(nextThreadId);
    this._draft = this._promptMutation?.state === "retryable"
      ? this._promptMutation.prompt
      : this._draftForThread(nextThreadId);
  }

  async _saveProject() {
    try {
      const isEditMode = this._projectFormMode === "edit" && this._editingProjectId;
      if (!this._projectForm.name.trim() || (isEditMode && !this._projectForm.rootPath.trim())) {
        return;
      }

      let project;
      if (isEditMode) {
        project = await this._callWS("update_project", {
          project_id: this._editingProjectId,
          name: this._projectForm.name.trim(),
          root_path: this._projectForm.rootPath.trim(),
          default_model: this._projectForm.defaultModel,
          default_thinking_level: this._projectForm.defaultThinkingLevel,
        });
      } else {
        project = await this._callWS("create_project", {
          name: this._projectForm.name.trim(),
        });
      }

      this._selectedProjectId = project.project_id;
      this._showProjectForm = false;
      this._clearError();
      await this._loadProjects();
      await this._loadThreads();
      this._render();
    } catch (error) {
      this._setError(error);
    }
  }

  async _browseProjectPath(path) {
    try {
      this._browseState = await this._callWS("browse_paths", { path });
      this._clearError();
      this._render();
    } catch (error) {
      this._setError(error);
    }
  }

  _selectBrowseEntry(path) {
    this._projectForm.rootPath = path;
    this._browseProjectPath(path);
  }

  async _createFolder() {
    try {
      const parentPath = this._browseState?.path || this._projectForm.rootPath;
      if (!parentPath || !this._folderDraft.trim()) {
        return;
      }
      const created = await this._callWS("create_folder", {
        parent_path: parentPath,
        folder_name: this._folderDraft.trim(),
      });
      this._projectForm.rootPath = created.path;
      this._folderDraft = "";
      await this._browseProjectPath(parentPath);
      this._clearError();
    } catch (error) {
      this._setError(error);
    }
  }

  async _createThread() {
    try {
      const title = this._threadForm.title.trim();
      if (!title) {
        return;
      }
      const payload = {
        title,
        mode: this._threadForm.mode,
        ...(this._threadForm.mode === HOST_MODE ? { host_access_grant: this._threadForm.hostAccessGrant } : {}),
      };
      if (this._preferences.model) payload.model_override = this._preferences.model;
      if (this._preferences.thinking) payload.thinking_override = this._preferences.thinking;
      if (this._threadForm.projectId) {
        payload.project_id = this._threadForm.projectId;
      }
      const thread = await this._callWS("create_thread", payload);
      this._threadForm.title = "";
      this._showThreadForm = false;
      this._adoptCreatedThread(thread);
      this._clearError();
      try {
        await this._loadThreads({ reportRefreshError: false, preserveThread: thread });
      } catch {
        this._startEventSubscription();
        this._startPolling();
      }
      this._clearError();
      this._render();
    } catch (error) {
      this._setError(error);
    }
  }

  async _saveThreadSettings() {
    const threadId = this._threadForm.threadId;
    const title = this._threadForm.title.trim();
    if (!threadId || !title || threadId !== this._selectedThreadId) return;
    try {
      const updated = await this._callWS("update_thread", {
        thread_id: threadId,
        title,
        mode: this._threadForm.mode,
        ...(this._threadForm.mode === HOST_MODE ? { host_access_grant: this._threadForm.hostAccessGrant } : {}),
      });
      this._activeThread = updated;
      this._syncThreadListStatus();
      this._showThreadForm = false;
      this._clearError();
      this._render(true);
    } catch (error) {
      this._setError(error);
    }
  }

  _adoptCreatedThread(thread) {
    this._stopEventSubscription();
    this._setSelectedThreadId(thread.thread_id, { deliberate: true });
    this._selectedProjectId = thread.project_id;
    this._retireThreadInteractionState(thread.thread_id);
    this._threads = [
      thread,
      ...this._threads.filter((candidate) => candidate.thread_id !== thread.thread_id),
    ];
    this._activeThread = thread;
    this._resetEventState();
    this._artifacts = [];
    this._selectedArtifactId = null;
    this._clearArtifactPreview();
    this._forceMessageRebuild = true;
    this._threadRefreshGraceUntil = Date.now() + CREATED_THREAD_REFRESH_GRACE_MS;
    this._render();
    this._startEventSubscription();
    this._startPolling();
  }

  async _updateThreadSettings(updates) {
    if (!this._selectedThreadId) {
      return;
    }
    try {
      this._activeThread = await this._callWS("update_thread", {
        thread_id: this._selectedThreadId,
        ...updates,
      });
      this._syncThreadListStatus();
      this._clearError();
      this._render();
    } catch (error) {
      this._setError(error);
    }
  }

  async _searchTranscript(append = false) {
    const generation = ++this._transcriptSearchGeneration;
    const query = this._searchQuery.trim();
    if (!append) { this._transcriptSearchResults = []; this._transcriptSearchCursor = null; this._transcriptSearchComplete = true; }
    this._transcriptSearchHasMore = false;
    this._transcriptSearchError = "";
    if (!query || !this._config?.capabilities?.includes("transcript_search_v1")) { this._renderTranscriptSearch(); return; }
    this._transcriptSearchError = "Searching messages…";
    this._renderTranscriptSearch();
    try {
      const response = await this._callWS("search_transcript", { query, include_archived: this._searchArchived, limit: 50, ...(this._transcriptSearchCursor ? { before_cursor: this._transcriptSearchCursor } : {}) });
      if (generation !== this._transcriptSearchGeneration) return;
      this._transcriptSearchResults = [...this._transcriptSearchResults, ...(response.results || [])];
      this._transcriptSearchCursor = response.next_cursor || null;
      this._transcriptSearchHasMore = response.has_more === true;
      this._transcriptSearchComplete = response.complete !== false;
      this._transcriptSearchError = "";
    } catch { if (generation === this._transcriptSearchGeneration) this._transcriptSearchError = "Message search failed. Change the search to retry."; }
    if (generation === this._transcriptSearchGeneration) this._renderTranscriptSearch();
  }

  _renderTranscriptSearch() {
    const section = this.shadowRoot.getElementById("transcript-search");
    if (!section) return;
    section.hidden = !this._searchQuery.trim() || !this._config?.capabilities?.includes("transcript_search_v1");
    this.shadowRoot.getElementById("transcript-search-more").hidden = !this._transcriptSearchHasMore;
    const results = this.shadowRoot.getElementById("transcript-search-results");
    results.replaceChildren();
    if (!this._transcriptSearchComplete) results.append(this._textElement("p", "row-meta", "Some earlier messages are outside this installation's retained searchable history."));
    for (const result of this._transcriptSearchResults) {
      const button = this._actionButton("transcript-search-result", "open-search-result", "Go to matching message");
      button.dataset.threadId = result.thread_id;
      button.dataset.sequence = String(result.sequence);
      button.append(this._textElement("strong", "", `${result.title || "Chat"}${result.archived_at ? " (archived)" : ""}`), this._textElement("span", "row-meta", result.excerpt));
      results.append(button);
    }
    if (this._transcriptSearchError || !this._transcriptSearchResults.length) results.append(this._textElement("p", "row-meta", this._transcriptSearchError || "No matching messages."));
  }

  async _openTranscriptSearchResult(button) {
    const threadId = button.dataset.threadId;
    const sequence = Number(button.dataset.sequence);
    await this._selectThread(threadId);
    if (this._selectedThreadId !== threadId) return;
    if (!this.shadowRoot.querySelector(`#message-list [data-sequence="${sequence}"]`)) {
      try {
        const message = await this._callWS("get_transcript_message", { thread_id: threadId, sequence });
        if (this._selectedThreadId !== threadId) return;
        const article = this._renderMessage(message.role, message.text, sequence, "Search match from earlier history", message.timestamp);
        const list = this.shadowRoot.getElementById("message-list");
        const next = [...list.querySelectorAll("[data-sequence]")].find((node) => Number(node.dataset.sequence) > sequence);
        list.insertBefore(article, next || null);
      } catch { this._setError("This matching message is no longer available. Search again to refresh the results."); return; }
    }
    this._jumpToConversationTurn(button);
    const target = this.shadowRoot.querySelector(`#message-list [data-sequence="${Number(button.dataset.sequence)}"]`);
    if (target) { target.tabIndex = -1; target.focus({ preventScroll: true }); }
  }

  _renderPromptQueue(thread) {
    const section = this.shadowRoot.getElementById("prompt-queue");
    if (!section) return;
    const prompts = this._promptQueues.get(thread?.thread_id) || [];
    section.hidden = !prompts.length || !this._config?.capabilities?.includes("prompt_queue_v1");
    // Preserve an in-progress edit while unrelated runtime events render.
    if (section.contains(this.shadowRoot.activeElement)) return;
    section.replaceChildren(this._textElement("strong", "", "Queued messages"));
    for (const item of prompts) {
      const row = document.createElement("div"); row.className = "queued-prompt";
      const input = document.createElement("textarea"); input.value = item.prompt; input.setAttribute("aria-label", "Edit queued message");
      const save = this._actionButton("", "save-queued-prompt", "Save queued message"); save.textContent = "Save";
      const remove = this._actionButton("", "cancel-queued-prompt", "Remove queued message"); remove.textContent = "Remove";
      for (const button of [save, remove]) { button.dataset.runId = item.run_id; button.dataset.revision = String(item.revision || 1); }
      row.append(input, save, remove); section.append(row);
    }
  }

  async _mutateQueuedPrompt(button, remove) {
    const threadId = this._selectedThreadId;
    const row = button.closest(".queued-prompt");
    for (const control of row.querySelectorAll("button")) control.disabled = true;
    try {
      await this._callWS(remove ? "cancel_queued_prompt" : "update_queued_prompt", { thread_id: threadId, run_id: button.dataset.runId, expected_revision: Number(button.dataset.revision), ...(remove ? {} : { prompt: row.querySelector("textarea").value }) });
      row.querySelector("textarea")?.blur();
      if (threadId === this._selectedThreadId) { await this._refreshActiveThread(); await this._loadPromptQueue(threadId); }
    } catch (error) { this._setError(error); }
    finally { for (const control of row.querySelectorAll("button")) control.disabled = false; }
  }

  async _loadTaskUsage() {
    const threadId = this._selectedThreadId;
    if (!threadId || !this._config?.capabilities?.includes("usage_history_v1")) return;
    const request = ++this._taskUsageRequest;
    this._taskUsageThreadId = threadId;
    const section = this.shadowRoot.getElementById("task-usage");
    const status = this.shadowRoot.getElementById("task-usage-status");
    const container = this.shadowRoot.getElementById("task-usage-results");
    section.hidden = false;
    status.textContent = "Loading reported usage…";
    container.replaceChildren();
    const projectScope = this.shadowRoot.getElementById("task-usage-scope").value === "project";
    const projectId = this._activeThread?.project_id;
    if (projectScope && !projectId) { status.textContent = "This chat has no project usage group."; return; }
    try {
      const data = await this._callWS("usage_history", projectScope ? { project_id: projectId } : { thread_id: threadId });
      if (request !== this._taskUsageRequest || threadId !== this._selectedThreadId) return;
      renderUsageHistory(container, data, { openChat: (id) => void this._selectThread(id), timeZone: this._hass?.config?.time_zone });
      status.textContent = data?.coverage === "reported" ? "Reported observations for retained runs" : "Usage coverage is partial or not reported";
      if (Number.isSafeInteger(data?.max_duration_seconds)) {
        for (const option of this.shadowRoot.getElementById("elapsed-time-limit").options) {
          option.disabled = Boolean(option.value) && Number(option.value) > data.max_duration_seconds;
        }
      }
    } catch {
      if (request !== this._taskUsageRequest || threadId !== this._selectedThreadId) return;
      status.textContent = "Unable to load usage history. Use Refresh history to retry.";
    }
  }

  async _loadGitReview() {
    void this._loadGitContext(true);
    if (!this._selectedThreadId || !this._config?.capabilities?.includes("git_review_v1")) return;
    const generation = ++this._gitReviewGeneration;
    const threadId = this._selectedThreadId;
    this._gitReviewThreadId = threadId;
    const scope = this.shadowRoot.getElementById("git-review-scope").value;
    const ref = this.shadowRoot.getElementById("git-review-ref").value.trim();
    const parameters = { thread_id: threadId, scope, ...(scope === "branch" && ref ? { base_ref: ref } : {}), ...(scope === "commit" && ref ? { commit_ref: ref } : {}) };
    const results = this.shadowRoot.getElementById("git-review-results");
    results.replaceChildren(this._textElement("p", "row-meta", "Loading Git diff…"));
    try {
      const response = await this._callWS("git_review", parameters);
      if (generation !== this._gitReviewGeneration || threadId !== this._selectedThreadId) return;
      results.replaceChildren();
      for (const file of response.files || []) {
        const details = document.createElement("details");
        details.append(this._textElement("summary", "", `${file.path} (${file.status})`));
        const load = this._actionButton("composer-limits-button", "load-git-file", "Load file diff"); load.textContent = "Load diff";
        load._gitParameters = { ...parameters, path: file.path, expected_state_token: response.state_token };
        load._gitGeneration = generation;
        details.append(load);
        if (file.patch) details.append(this._textElement("pre", "git-diff", file.patch));
        if (file.binary) details.append(this._textElement("p", "row-meta", "Binary file: text diff unavailable."));
        if (file.patch_truncated || file.large) details.append(this._textElement("p", "row-meta", "Large file: the diff may be truncated."));
        results.append(details);
      }
      if (response.files_truncated) results.append(this._textElement("p", "row-meta", "File list truncated: more changes exist."));
      if (!results.childElementCount) results.append(this._textElement("p", "row-meta", "No changes in this scope."));
    } catch { if (generation === this._gitReviewGeneration && threadId === this._selectedThreadId) results.replaceChildren(this._textElement("p", "row-meta", "Git review unavailable. Check the repository and reference, then refresh.")); }
  }

  _renderGitContext() {
    const section = this.shadowRoot.getElementById("git-context");
    section.hidden = !this._selectedThreadId || !this._config?.capabilities?.includes("git_context_v1");
    if (section.hidden) return;
    const selectedBase = this.shadowRoot.getElementById("git-review-scope").value === "branch"
      ? this.shadowRoot.getElementById("git-review-ref").value.trim() : "";
    const current = this._gitContextThreadId === this._selectedThreadId
      && this._gitContextSelectionEpoch === this._threadSelectionEpoch
      && this._gitContextBase === selectedBase;
    const context = current ? this._gitContext : null;
    let text = "Repository status has not been checked.";
    if (current && this._gitContextLoading) text = "Checking repository…";
    else if (context?.unavailable) text = "Repository status unavailable. Refresh to try again.";
    else if (context?.repository === false) text = "This workspace is not a Git repository.";
    else if (context?.repository) {
      const branch = context.detached ? "Detached HEAD" : `Branch: ${context.branch}`;
      const dirty = context.dirty === true ? `${context.changed_files} changed ${context.changed_files === 1 ? "file" : "files"}`
        : context.dirty === false ? "Working tree clean" : "Working tree status unknown";
      const baseLabel = /^[0-9a-f]{40,64}$/i.test(context.base_name || "") ? "Selected commit" : context.base_name;
      const base = baseLabel ? `Comparison base: ${baseLabel}${context.base_available ? "" : " (unavailable)"}` : "Comparison base: none selected";
      text = `Workspace: ${context.workspace_path} · Repository: ${context.repository_path} · ${branch} · ${dirty} · ${base}`;
    }
    this.shadowRoot.getElementById("git-context-status").textContent = text;
    const details = this.shadowRoot.getElementById("git-context-files");
    details.hidden = !context?.repository || !context.files?.length;
    const list = details.querySelector("ul");
    list.replaceChildren();
    const labels = { M: "Modified", A: "Added", D: "Deleted", R: "Renamed", C: "Copied", U: "Conflict", T: "Type changed", "?": "Untracked" };
    for (const file of (context?.files || []).slice(0, 200)) {
      const status = file.status === "??" ? "Untracked" : Array.from(file.status || "").map((code, index) =>
        code === " " ? "" : `${index === 0 ? "Staged" : "Working tree"}: ${labels[code] || "Changed"}`).filter(Boolean).join(", ");
      list.append(this._textElement("li", "row-meta", `${file.original_path ? `${file.original_path} → ` : ""}${file.path} · ${status}`));
    }
    if (context?.files_truncated) list.append(this._textElement("li", "row-meta", "More changed files exist; list limited to 200."));
  }

  _clearConversationSearchHighlights() {
    if (this._conversationSearchState) this._conversationSearchState.highlightTarget = null;
    this.shadowRoot.querySelectorAll(".conversation-search-target").forEach((node) => {
      clearConversationHighlights(node);
      node.classList.remove("conversation-search-target");
    });
  }

  _removeConversationSearchInsertions() {
    this.shadowRoot.querySelectorAll("[data-conversation-search-inserted]").forEach((node) => node.remove());
  }

  _clearConversationSearch() {
    window.clearTimeout(this._conversationSearchTimer);
    this._conversationSearchState = null;
    this.shadowRoot.getElementById("conversation-search-input").value = "";
    this._clearConversationSearchHighlights();
    this._removeConversationSearchInsertions();
    this._renderConversationSearch();
  }

  _renderConversationSearch() {
    const section = this.shadowRoot.getElementById("conversation-search");
    section.hidden = this._compactComposer?.openPage !== "search" || !this._selectedThreadId || this._activeDestination !== "chats" || !this._config?.capabilities?.includes("conversation_search_v1");
    const state = this._conversationSearchState;
    const status = this.shadowRoot.getElementById("conversation-search-status");
    status.textContent = state?.loading ? "Searching retained messages…" : state?.error ? "Chat search unavailable. Try the search again."
      : state ? `${state.index >= 0 ? state.pageNumber * 50 + state.index + 1 : 0} of ${state.total} matching messages${state.complete === false ? " · Index coverage is incomplete" : ""}` : "Enter searches; Shift+Enter moves back.";
    this.shadowRoot.getElementById("conversation-search-previous").disabled = !state || state.loading || (state.index <= 0 && state.pageNumber === 0);
    this.shadowRoot.getElementById("conversation-search-next").disabled = !state || state.loading || (state.index >= state.results.length - 1 && !state.hasMore);
    const preview = this.shadowRoot.getElementById("conversation-search-preview");
    preview.replaceChildren();
    const match = state?.results[state.index];
    if (match) preview.append(highlightedConversationText(document, match.excerpt, state.query));
  }

  async _findConversationMatches(query) {
    const threadId = this._selectedThreadId;
    if (!query || !threadId || !this._config?.capabilities?.includes("conversation_search_v1")) return;
    const state = { threadId, query, results: [], index: -1, total: 0, cursor: null, hasMore: false, loading: true, pageNumber: 0, pageCursors: [null] };
    this._conversationSearchState = state;
    this._renderConversationSearch();
    try {
      const response = await this._callWS("search_conversation", { thread_id: threadId, query, limit: 50 });
      if (state !== this._conversationSearchState || threadId !== this._selectedThreadId) return;
      Object.assign(state, { results: response.results || [], total: response.total_matching_messages || 0,
        cursor: response.next_cursor, hasMore: response.has_more === true, complete: response.complete });
      state.index = state.results.length ? 0 : -1;
      await this._focusConversationMatch(state);
    } catch {
      if (state === this._conversationSearchState) state.error = true;
    } finally {
      if (state === this._conversationSearchState) { state.loading = false; this._renderConversationSearch(); }
    }
  }

  async _navigateConversationMatch(direction) {
    const state = this._conversationSearchState;
    if (!state || state.loading || state.threadId !== this._selectedThreadId) return;
    let nextIndex = state.index + direction;
    if ((nextIndex < 0 && state.pageNumber === 0) || (nextIndex >= state.results.length && !state.hasMore)) return;
    state.loading = true;
    state.error = false;
    this._renderConversationSearch();
    try {
      if (nextIndex < 0 || nextIndex >= state.results.length) {
        const pageNumber = state.pageNumber + direction;
        const cursor = direction > 0 ? state.cursor : state.pageCursors[pageNumber];
        if (direction > 0 && (!Number.isSafeInteger(cursor) || cursor < 1)) throw new Error("Invalid search cursor");
        const page = await this._callWS("search_conversation", { thread_id: state.threadId, query: state.query, limit: 50, ...(cursor ? { before_cursor: cursor } : {}) });
        if (state !== this._conversationSearchState || state.threadId !== this._selectedThreadId) return;
        // Keep one result page, plus small cursor anchors for revisiting pages.
        // Reject a non-progressing cursor rather than loop on a faulty response.
        if (page.has_more && (!Number.isSafeInteger(page.next_cursor) || (cursor && page.next_cursor >= cursor))) throw new Error("Search cursor did not progress");
        if (!(page.results || []).length) throw new Error("Search results changed; retry");
        state.results = page.results;
        state.pageNumber = pageNumber;
        state.pageCursors[pageNumber] = cursor;
        state.cursor = page.next_cursor; state.hasMore = page.has_more === true;
        state.total = page.total_matching_messages ?? state.total;
        state.complete = page.complete;
        nextIndex = direction > 0 ? 0 : state.results.length - 1;
      }
      if (nextIndex < state.results.length) { state.index = nextIndex; await this._focusConversationMatch(state); }
    } catch {
      if (state === this._conversationSearchState) state.error = true;
    } finally {
      if (state === this._conversationSearchState) { state.loading = false; this._renderConversationSearch(); }
    }
  }

  _conversationSearchTarget(match) {
    const anchor = match?.anchor_cursor;
    const selector = Number.isSafeInteger(anchor) && anchor > 0
      ? `.message[data-sequence="${anchor}"]`
      : `.message[data-conversation-search-sequence="${Number(match?.sequence)}"]`;
    return this.shadowRoot.querySelector(`#message-list ${selector}`);
  }

  _conversationSearchMessageChanged(state) {
    const match = state.results[state.index];
    if (!match || !Number.isSafeInteger(match.revision_cursor)) return false;
    return this._events.some((event) => event.sequence > match.revision_cursor
      && ["message.updated", "message.removed"].includes(event.event_type)
      && event.payload?.message_sequence === match.sequence);
  }

  _invalidateChangedConversationMatch(state) {
    state.message = null;
    state.results = [];
    state.index = -1;
    state.hasMore = false;
    state.error = true;
    this._clearConversationSearchHighlights();
    this._removeConversationSearchInsertions();
    this._renderConversationSearch();
  }

  _insertConversationSearchMessage(message, match) {
    this._removeConversationSearchInsertions();
    const anchor = match.anchor_cursor;
    const knownAnchor = Number.isSafeInteger(anchor) && anchor > 0;
    // An unknown legacy anchor has its own identity, never an unrelated global
    // event cursor that happens to equal this thread-local retrieval sequence.
    const key = knownAnchor ? anchor : `search-${match.sequence}`;
    const target = this._renderMessage(message.role, message.text, key, "Chat search match from earlier history", message.timestamp);
    target.dataset.conversationSearchInserted = "true";
    target.dataset.conversationSearchSequence = String(match.sequence);
    const list = this.shadowRoot.getElementById("message-list");
    list.querySelector(".empty-state")?.remove();
    const next = knownAnchor ? [...list.querySelectorAll("[data-sequence]")].find((node) => Number(node.dataset.sequence) > anchor) : list.firstChild;
    list.insertBefore(target, next || null);
    return target;
  }

  _highlightConversationSearchTarget(state, target) {
    if (state.highlightTarget === target) return;
    this._clearConversationSearchHighlights();
    target.classList.add("conversation-search-target");
    const content = target.querySelector(".message-content");
    if (content) highlightConversationMessage(content, state.query);
    state.highlightTarget = target;
  }

  _restoreConversationSearchSelection() {
    const state = this._conversationSearchState;
    const match = state?.results[state.index];
    if (!state || state.threadId !== this._selectedThreadId || !Number.isSafeInteger(match?.sequence)) return;
    if (this._conversationSearchMessageChanged(state)) { this._invalidateChangedConversationMatch(state); return; }
    let target = this._conversationSearchTarget(match);
    if (!target && state.message?.sequence === match.sequence) target = this._insertConversationSearchMessage(state.message, match);
    if (target) this._highlightConversationSearchTarget(state, target);
  }

  async _focusConversationMatch(state) {
    const match = state.results[state.index];
    if (!match) return;
    const sequence = Number(match.sequence);
    if (!Number.isSafeInteger(sequence) || sequence < 1) return;
    let target = this._conversationSearchTarget(match);
    if (!target) {
      const message = await this._callWS("get_transcript_message", { thread_id: state.threadId, sequence });
      if (state !== this._conversationSearchState || state.threadId !== this._selectedThreadId) return;
      if (Number.isSafeInteger(message.revision_cursor) && message.revision_cursor !== match.revision_cursor) throw new Error("Search result changed; retry");
      if (this._conversationSearchMessageChanged(state)) { this._invalidateChangedConversationMatch(state); return; }
      state.message = { ...message, sequence };
      target = this._insertConversationSearchMessage(message, match);
    }
    if (state !== this._conversationSearchState || state.threadId !== this._selectedThreadId) return;
    if (this._conversationSearchMessageChanged(state)) { this._invalidateChangedConversationMatch(state); return; }
    this._highlightConversationSearchTarget(state, target);
    if (Number.isSafeInteger(match.anchor_cursor) && match.anchor_cursor > 0) {
      const anchor = document.createElement("button");
      anchor.dataset.sequence = String(match.anchor_cursor);
      this._jumpToConversationTurn(anchor);
    } else {
      const scroller = this.shadowRoot.getElementById("conversation-scroll");
      scroller.scrollTop += target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientTop - 16;
    }
    // Keep focus on the invoking search control for repeat navigation.
  }

  _syncAttentionOwner() {
    const owner = this._hass?.user?.id || null;
    const connection = this._hass?.connection || null;
    if (owner === this._attentionOwner && connection === this._attentionConnection) return;
    this._attentionOwner = owner;
    this._attentionConnection = connection;
    ++this._attentionGeneration;
    this._attentionData = null;
    this._attentionLoading = false;
    this._attentionCheckedAt = 0;
    this._attentionError = false;
    this._attentionKind = "all";
    this._attentionProject = "";
    this._renderAttentionInbox();
  }

  _renderAttentionInbox() {
    const section = this.shadowRoot.getElementById("attention-inbox");
    section.hidden = !this._config?.capabilities?.includes("attention_inbox_v1");
    if (section.hidden) return;
    const items = this._attentionData?.items || [];
    this.shadowRoot.getElementById("attention-inbox-heading").textContent = this._attentionData
      ? `Attention inbox (${items.length}${this._attentionData.truncated ? "+" : ""})` : "Attention inbox";
    const kind = this.shadowRoot.getElementById("attention-kind");
    kind.value = this._attentionKind;
    for (const field of section.querySelectorAll(".composer-select")) {
      if (!field.querySelector("svg")) this._appendTrustedIcon(field, icons.chevronDown);
    }
    const project = this.shadowRoot.getElementById("attention-project");
    const projects = new Map(items.map((item) => [item.project_id, item.project_name]));
    const signature = JSON.stringify([...projects]);
    if (project.dataset.options !== signature) {
      project.replaceChildren(new Option("All projects", ""));
      for (const [id, name] of projects) project.append(new Option(name, id));
      project.dataset.options = signature;
    }
    if (!projects.has(this._attentionProject)) this._attentionProject = "";
    project.value = this._attentionProject;
    const filtered = items.filter((item) =>
      (this._attentionKind === "all" || item.kind === this._attentionKind)
      && (!this._attentionProject || item.project_id === this._attentionProject));
    const list = this.shadowRoot.getElementById("attention-inbox-items");
    list.replaceChildren();
    if (this._attentionLoading) list.append(this._textElement("p", "row-meta", "Checking attention…"));
    if (this._attentionError) list.append(this._textElement("p", "row-meta", "Attention status unavailable. Refresh to try again."));
    for (const item of filtered) {
      const row = this._actionButton("transcript-search-result", "open-attention", `Open ${item.chat_title}: ${item.label}`);
      row.dataset.threadId = item.thread_id;
      row.append(this._textElement("strong", "", `${item.project_name} · ${item.chat_title}${item.archived ? " (archived)" : ""}`));
      row.append(this._textElement("span", "row-meta", item.label));
      list.append(row);
    }
    if (this._attentionData && items.length && !filtered.length) list.append(this._textElement("p", "row-meta", "No attention items match these filters."));
    if (this._attentionData && !items.length) list.append(this._textElement("p", "row-meta", "No current attention items."));
    if (this._attentionData?.truncated) list.append(this._textElement("p", "row-meta", "More attention items exist than this bounded view can show."));
  }

  async _loadAttentionInbox(force = false) {
    this._syncAttentionOwner();
    if (!this._config?.capabilities?.includes("attention_inbox_v1") || this._attentionLoading) return;
    if (!force && Date.now() - this._attentionCheckedAt < 30_000) return;
    const generation = ++this._attentionGeneration;
    const ownerKey = this._hass?.user?.id;
    const connection = this._hass?.connection;
    this._attentionCheckedAt = Date.now();
    this._attentionLoading = true;
    this._renderAttentionInbox();
    try {
      const response = await this._callWS("attention_inbox");
      if (generation !== this._attentionGeneration || ownerKey !== this._hass?.user?.id || connection !== this._hass?.connection) return;
      this._attentionData = response;
      this._attentionError = false;
    } catch {
      if (generation !== this._attentionGeneration || ownerKey !== this._hass?.user?.id || connection !== this._hass?.connection) return;
      this._attentionData = null;
      this._attentionError = true;
    } finally {
      if (generation === this._attentionGeneration) {
        this._attentionLoading = false;
        this._renderAttentionInbox();
      }
    }
  }

  async _loadGitContext(force = false) {
    const threadId = this._selectedThreadId;
    const selectionEpoch = this._threadSelectionEpoch;
    if (!threadId || !this._config?.capabilities?.includes("git_context_v1")) return;
    const scope = this.shadowRoot.getElementById("git-review-scope").value;
    const ref = this.shadowRoot.getElementById("git-review-ref").value.trim();
    const base = scope === "branch" ? ref : "";
    const key = JSON.stringify([threadId, selectionEpoch, base]);
    if (!force && this._gitContextRequestKey === key && this._gitContextLoading === threadId) return;
    if (!force && this._gitContextRequestKey === key && Date.now() - this._gitContextCheckedAt < 30_000) return;
    const generation = ++this._gitContextGeneration;
    this._gitContextRequestKey = key;
    this._gitContextSelectionEpoch = selectionEpoch;
    this._gitContextBase = base;
    this._gitContextThreadId = threadId;
    this._gitContextLoading = threadId;
    this._gitContext = null;
    this._renderGitContext();
    const isCurrent = () => generation === this._gitContextGeneration
      && this._threadSelectionIsCurrent(threadId, selectionEpoch)
      && base === (this.shadowRoot.getElementById("git-review-scope").value === "branch"
        ? this.shadowRoot.getElementById("git-review-ref").value.trim() : "");
    try {
      const context = await this._callWS("git_context", { thread_id: threadId, ...(base ? { base_ref: base } : {}) });
      if (!isCurrent()) return;
      this._gitContext = context;
    } catch {
      if (!isCurrent()) return;
      this._gitContext = { unavailable: true };
    } finally {
      if (generation === this._gitContextGeneration) {
        this._gitContextLoading = null;
        this._gitContextCheckedAt = isCurrent() ? Date.now() : 0;
        this._renderGitContext();
      }
    }
  }

  async _loadGitFile(button) {
    const parameters = button._gitParameters;
    if (!parameters || parameters.thread_id !== this._selectedThreadId || button._gitGeneration !== this._gitReviewGeneration) return;
    button.disabled = true;
    const details = button.closest("details");
    try {
      const response = await this._callWS("git_review", parameters);
      if (parameters.thread_id !== this._selectedThreadId || button._gitGeneration !== this._gitReviewGeneration) return;
      for (const node of details.querySelectorAll("pre, p")) node.remove();
      const file = response.files?.find((item) => item.path === parameters.path);
      details.append(this._textElement("pre", "git-diff", file?.patch || (file?.binary ? "Binary file: text diff unavailable." : "No changes remain for this file. Refresh the file list.")));
      if (file?.patch_truncated || file?.large) details.append(this._textElement("p", "row-meta", "Diff truncated: this file exceeds the review limit."));
      details.open = true;
    } catch { details.append(this._textElement("p", "row-meta", "Unable to load this diff. Refresh and retry.")); }
    finally { button.disabled = false; }
  }

  async _implementReviewedPlan() {
    if (!this._config?.capabilities?.includes("plan_mode_v1") || this._activeThread?.collaboration_mode !== "plan" || this._runActivityForThread().busy) return;
    this._collaborationMode = "default";
    this._collaborationChoices.set(this._selectedThreadId, "default");
    const input = this.shadowRoot.getElementById("prompt-input");
    if (!input.value.trim()) {
      input.value = "Implement the reviewed plan within this chat's selected workspace and permissions.";
      this._setDraftForThread(this._selectedThreadId, input.value);
    }
    await this._sendPrompt();
  }

  async _loadPromptQueue(threadId = this._selectedThreadId) {
    if (!threadId || !this._config?.capabilities?.includes("prompt_queue_v1")) return;
    const generation = (this._promptQueueGenerations.get(threadId) || 0) + 1;
    this._promptQueueGenerations.set(threadId, generation);
    try {
      const prompts = await this._callWS("prompt_queue", { thread_id: threadId });
      if (generation !== this._promptQueueGenerations.get(threadId)) return;
      this._promptQueues.set(threadId, Array.isArray(prompts) ? prompts : []);
      if (threadId === this._selectedThreadId) this._renderPromptQueue(this._activeThread);
    } catch {
      if (generation === this._promptQueueGenerations.get(threadId) && threadId === this._selectedThreadId) {
        const section = this.shadowRoot.getElementById("prompt-queue");
        section.hidden = false;
        section.replaceChildren(this._textElement("p", "row-meta", "Unable to refresh queued messages. Refresh the chat to retry."));
      }
    }
  }

  _setDurationChoice(threadId, value) {
    if (!threadId) return;
    this._durationChoices.set(threadId, value);
    this._durationChoiceRevisions.set(threadId, (this._durationChoiceRevisions.get(threadId) || 0) + 1);
  }

  _snapshotDurationChoice(threadId) {
    return {
      ownerKey: this._hass?.user?.id || null,
      ownerEpoch: this._durationChoiceOwnerEpoch,
      hasChoice: this._durationChoices.has(threadId),
      rawChoice: this._durationChoices.get(threadId),
      revision: this._durationChoiceRevisions.get(threadId) || 0,
    };
  }

  _consumeSubmittedDurationChoice(mutation) {
    const snapshot = mutation.durationChoiceSnapshot;
    const threadId = mutation.threadId;
    if (!snapshot || snapshot.ownerKey !== (this._hass?.user?.id || null)
      || snapshot.ownerEpoch !== this._durationChoiceOwnerEpoch
      || snapshot.hasChoice !== this._durationChoices.has(threadId)
      || snapshot.rawChoice !== this._durationChoices.get(threadId)
      || snapshot.revision !== (this._durationChoiceRevisions.get(threadId) || 0)) return false;
    if (snapshot.hasChoice) {
      this._durationChoices.delete(threadId);
      this._durationChoiceRevisions.set(threadId, snapshot.revision + 1);
    }
    return true;
  }

  async _sendPrompt() {
    const promptInput = this.shadowRoot.getElementById("prompt-input");
    const threadId = this._selectedThreadId;
    if (this._activeThread?.thread_id === threadId && this._activeThread.schedule_eligible === false) {
      this._assignError(ASSIST_PROMPT_MESSAGE, { retryable: false });
      this._render();
      return;
    }
    const existing = this._promptMutationForThread(threadId);
    if (!existing && this._durationChoices.get(threadId)
      && this._activeThread?.status === "running" && this._followUpMode !== "queue") {
      this._setError("Choose Queue after response or remove the elapsed-time limit before steering this turn.");
      return;
    }
    if (existing && ["sending", "reconciling"].includes(existing.state)) {
      return;
    }
    if (this._workspaceContext.busy) {
      this._setError("Wait for the workspace context preview to finish before sending.");
      return;
    }
    const prompt = existing?.state === "retryable" ? existing.prompt : promptInput.value.trim();
    if (!prompt || !threadId) {
      return;
    }
    if (new TextEncoder().encode(prompt).byteLength > 1024 * 1024) {
      this._setError("This message exceeds the 1 MiB prompt limit. Shorten it before sending.");
      return;
    }
    let workspaceContext;
    try {
      workspaceContext = existing?.workspaceContext || (this._config?.capabilities?.includes("workspace_context_v1") ? this._workspaceContext.snapshot() : []);
    } catch (error) {
      this._setError(error.message);
      return;
    }
    let chatContext;
    try {
      if (this._chatContext.busy) return;
      chatContext = existing?.chatContext || (this._config?.capabilities?.includes("chat_context_v1") ? this._chatContext.snapshot() : []);
    } catch (error) { this._setError(error.message); return; }
    const mutation = existing || {
      threadId,
      chatContext,
      chatContextRevision: this._chatContext.revision(threadId),
      ownerKey: this._hass?.user?.id || null,
      draftRecoveryStore: this._draftRecoveryStore,
      prompt,
      workspaceContext,
      workspaceContextRevision: this._workspaceContext.revision(threadId),
      clientRequestId: this._createClientRequestId("prompt"),
      state: "sending",
      webSearch: this._config?.capabilities?.includes("web_search_v1") ? this._effectivePromptWebSearch() : null,
      webSearchChoice: this._webSearchChoices.get(threadId),
      webSearchChoiceRevision: this._webSearchChoiceRevisions.get(threadId) || 0,
      followUpMode: this._config?.capabilities?.includes("prompt_queue_v1") ? this._followUpMode : null,
      collaborationMode: this._config?.capabilities?.includes("plan_mode_v1") ? this._collaborationMode : null,
      maxDurationSeconds: this._config?.capabilities?.includes("elapsed_time_limit_v1") ? this._durationChoices.get(threadId) || null : null,
      durationChoiceSnapshot: this._config?.capabilities?.includes("elapsed_time_limit_v1") ? this._snapshotDurationChoice(threadId) : null,
    };
    mutation.state = "sending";
    this._promptMutations.set(threadId, mutation);
    this._promptMutation = mutation;
    this._draft = prompt;
    if (mutation.draftEditRevision === undefined) {
      mutation.draftSave = this._setDraftForThread(threadId, prompt);
      mutation.draftEditRevision = this._draftEditRevisions.get(threadId);
    }
    this._render();
    try {
      await this._callWS("send_prompt", {
        thread_id: threadId,
        prompt,
        client_request_id: mutation.clientRequestId,
        ...(mutation.chatContext?.length ? { chat_context: mutation.chatContext } : {}),
        ...(mutation.followUpMode ? { follow_up_mode: mutation.followUpMode } : {}),
        ...(mutation.collaborationMode ? { collaboration_mode: mutation.collaborationMode } : {}),
        ...(mutation.webSearch ? { web_search: mutation.webSearch } : {}),
        ...(mutation.workspaceContext?.length ? { workspace_context: mutation.workspaceContext } : {}),
        ...(mutation.maxDurationSeconds ? { max_duration_seconds: mutation.maxDurationSeconds } : {}),
      });
      const ownerChanged = mutation.ownerKey !== undefined && mutation.ownerKey !== (this._hass?.user?.id || null);
      const superseded = this._promptMutations.get(threadId) !== mutation && this._promptMutation !== mutation;
      if (ownerChanged || superseded) {
        await this._removeSentRecoveredDraft(mutation);
        return;
      }
      const draftRemoval = await this._removeSentRecoveredDraft(mutation);
      if (mutation.ownerKey !== (this._hass?.user?.id || null)
        || (this._promptMutations.get(threadId) !== mutation && this._promptMutation !== mutation)) return;
      this._chatContext.clearCaptured(threadId, mutation.chatContext || [], mutation.chatContextRevision);
      this._clearAcceptedWebSearchChoice(mutation);
      this._workspaceContext.clearCaptured(threadId, mutation.workspaceContext || [], mutation.workspaceContextRevision);
      this._consumeSubmittedDurationChoice(mutation);
      if (this._promptMutation === mutation) {
        this._promptMutation = null;
      }
      if (this._promptMutations.get(threadId) === mutation) {
        this._promptMutations.delete(threadId);
      }
      const draftUnchanged = mutation.draftEditRevision === this._draftEditRevisions.get(threadId);
      if (draftUnchanged) this._setDraftForThread(threadId, "", { persist: false });
      if (draftUnchanged && threadId === this._selectedThreadId) {
        promptInput.value = "";
        this._draft = "";
        this._clearError();
        await this._refreshActiveThread();
        this._render();
      }
      if (draftRemoval?.ok === false && mutation.draftRecoveryStore === this._draftRecoveryStore) {
        this._setError("Message sent, but its local draft could not be removed from browser storage. Discard the recovered draft before sending again.", { retryable: false });
        this._render();
      }
    } catch (error) {
      if (this._promptMutations.get(threadId) !== mutation) {
        return;
      }
      if (this._bridgeErrorCode(error)?.startsWith("chat_context_")) {
        this._promptMutations.delete(threadId);
        if (this._promptMutation === mutation) this._promptMutation = null;
        this._chatContext.staleCaptured(threadId, mutation.chatContextRevision);
        if (threadId === this._selectedThreadId) this._setError(this._chatContext.error(error));
        return;
      }
      if (["stale_context", "workspace_context_limit_exceeded"].includes(this._bridgeErrorCode(error))) {
        this._promptMutations.delete(threadId);
        if (this._promptMutation === mutation) this._promptMutation = null;
        this._workspaceContext.staleCaptured(threadId, mutation.workspaceContextRevision);
        if (threadId === this._selectedThreadId) {
          this._setError("Workspace context was not sent. Refresh or remove the selected context, inspect it and send again.");
          this._renderComposerState(this._activeThread);
        }
        return;
      }
      if (["collaboration_mode_requires_queue", "web_search_requires_queue", "elapsed_time_limit_invalid", "capabilities_unavailable", "no_active_run", "queue_revision_conflict"].includes(this._bridgeErrorCode(error))) {
        this._promptMutations.delete(threadId);
        if (this._promptMutation === mutation) this._promptMutation = null;
        if (threadId === this._selectedThreadId) {
          this._setError(error);
          this._renderComposerState(this._activeThread);
        }
        return;
      }
      if (this._bridgeErrorCode(error) === "assist_policy_invalid") {
        this._promptMutations.delete(threadId);
        if (this._promptMutation === mutation) this._promptMutation = null;
        if (threadId === this._selectedThreadId) {
          await this._refreshActiveThread({ reportError: false });
          if (threadId === this._selectedThreadId) {
            this._assignError(ASSIST_PROMPT_MESSAGE, { retryable: false });
            this._render();
          }
        }
        return;
      }
      mutation.state = "reconciling";
      if (threadId === this._selectedThreadId) {
        this._render();
      }
      try {
        await this._refreshActiveThread();
      } catch {
        // The same idempotency key makes a retry safe when the snapshot is also unavailable.
      }
      if (this._promptMutations.get(threadId) !== mutation) {
        return;
      }
      if (this._promptEventObserved(mutation.clientRequestId)) {
        this._settlePromptMutation(mutation.clientRequestId);
        return;
      }
      mutation.state = "retryable";
      if (threadId === this._selectedThreadId) {
        this._assignError("The Home Assistant response was interrupted. Retry safely with the same request ID.");
        this._render();
      }
    }
  }

  _promptEventObserved(clientRequestId) {
    return this._events.some(
      (event) =>
        event.event_type === "message.created" &&
        event.payload?.client_request_id === clientRequestId
    );
  }

  _settlePromptMutationFromEvents() {
    const mutation = this._promptMutationForThread(this._selectedThreadId);
    if (!mutation || !this._promptEventObserved(mutation.clientRequestId)) return false;
    void this._settlePromptMutation(mutation.clientRequestId);
    return true;
  }

  async _settlePromptMutation(clientRequestId) {
    const mutation = this._promptMutationForThread(this._selectedThreadId);
    if (!mutation || mutation.clientRequestId !== clientRequestId) {
      return false;
    }
    mutation.state = "reconciling";
    const draftRemoval = mutation.draftRecoveryStore?.enabled
      ? await this._removeSentRecoveredDraft(mutation) : undefined;
    if (mutation.ownerKey !== (this._hass?.user?.id || null)
      || (this._promptMutations.get(mutation.threadId) !== mutation && this._promptMutation !== mutation)) return false;
    if (this._promptMutations.get(mutation.threadId) === mutation) {
      this._promptMutations.delete(mutation.threadId);
    }
    if (this._promptMutation === mutation) {
      this._promptMutation = null;
    }
    if (mutation.ownerKey === (this._hass?.user?.id || null)) {
      this._chatContext.clearCaptured(mutation.threadId, mutation.chatContext || [], mutation.chatContextRevision);
    }
    this._clearAcceptedWebSearchChoice(mutation);
    this._consumeSubmittedDurationChoice(mutation);
    this._workspaceContext.clearCaptured(mutation.threadId, mutation.workspaceContext || [], mutation.workspaceContextRevision);
    const draftUnchanged = mutation.draftEditRevision === this._draftEditRevisions.get(mutation.threadId);
    if (draftUnchanged) this._setDraftForThread(mutation.threadId, "", { persist: false });
    if (draftUnchanged && mutation.threadId === this._selectedThreadId) {
      const promptInput = this.shadowRoot.getElementById("prompt-input");
      promptInput.value = "";
      this._draft = "";
      this._clearError();
    }
    if (draftRemoval?.ok === false && mutation.draftRecoveryStore === this._draftRecoveryStore) {
      this._setError("Message sent, but its local draft could not be removed from browser storage. Discard the recovered draft before sending again.", { retryable: false });
    }
    this._render();
    return true;
  }

  async _removeSentRecoveredDraft(mutation) {
    if (mutation.draftRemoval) return mutation.draftRemoval;
    mutation.draftRemoval = (async () => {
      const store = mutation.draftRecoveryStore;
      if (!store?.enabled) return;
      const saved = await mutation.draftSave;
      // No successful revision means there is no owned snapshot safe to delete.
      if (!saved?.ok || !saved.revision) return { ok: false };
      return store.removeDraft(mutation.threadId, { expectedRevision: saved.revision });
    })();
    return mutation.draftRemoval;
  }

  _promptMutationForThread(threadId) {
    if (!threadId) {
      return null;
    }
    return this._promptMutations.get(threadId) || (
      this._promptMutation?.threadId === threadId ? this._promptMutation : null
    );
  }

  _draftForThread(threadId) {
    return threadId ? this._drafts.get(threadId) || "" : "";
  }

  _setDraftForThread(threadId, draft, { persist = true } = {}) {
    if (!threadId) {
      return;
    }
    this._draftEditRevisions.set(threadId, (this._draftEditRevisions.get(threadId) || 0) + 1);
    if (draft) {
      this._drafts.set(threadId, draft);
    } else {
      this._drafts.delete(threadId);
    }
    if (persist) return this._persistDraft(threadId, draft);
  }

  async _cancelRun() {
    const threadId = this._selectedThreadId;
    if (!threadId || !this._runActivityForThread().busy || this._cancellingThreads.has(threadId)) return;
    this._cancellingThreads.add(threadId);
    this._renderComposerState(this._activeThread);
    try {
      await this._callWS("cancel_run", { thread_id: threadId });
      if (threadId === this._selectedThreadId) {
        this._clearError();
        await this._refreshActiveThread();
      }
    } catch (error) {
      if (threadId === this._selectedThreadId) this._setError(error);
    } finally {
      this._cancellingThreads.delete(threadId);
      this._renderComposerState(this._activeThread);
    }
  }

  async _startAuthLogin() {
    if (this._authActionPending || this._isLegacyConnection()) {
      return;
    }
    this._authActionPending = true;
    this._renderAuthSurface();
    this._renderStatusBanner();
    try {
      const auth = await this._callWS("start_auth_login");
      this._applyAuthStatus(auth);
      this._confirmSignOut = false;
      this._dismissedBannerKey = "";
      this._clearError();
      this._render();
    } catch (error) {
      this._setError(error);
    } finally {
      this._authActionPending = false;
      this._render();
    }
  }

  async _cancelAuthLogin() {
    if (this._authActionPending || this._isLegacyConnection()) {
      return;
    }
    this._authActionPending = true;
    this._renderAuthSurface();
    this._renderStatusBanner();
    try {
      const auth = await this._callWS("cancel_auth_login");
      this._applyAuthStatus(auth);
      this._confirmSignOut = false;
      this._dismissedBannerKey = "";
      this._clearError();
      this._render();
    } catch (error) {
      this._setError(error);
    } finally {
      this._authActionPending = false;
      this._render();
    }
  }

  async _logoutAuth() {
    if (this._authActionPending || this._isLegacyConnection()) {
      return;
    }
    if (!this._confirmSignOut) {
      this._confirmSignOut = true;
      this._renderAuthSurface();
      return;
    }
    this._authActionPending = true;
    this._renderAuthSurface();
    this._renderStatusBanner();
    try {
      const auth = await this._callWS("logout_auth");
      this._applyAuthStatus(auth);
      this._status = {
        ...(this._status || {}),
        account: { available: false, auth_mode: null, plan_type: null },
      };
      this._confirmSignOut = false;
      this._dismissedBannerKey = "";
      this._clearError();
      this._render();
    } catch (error) {
      this._setError(error);
    } finally {
      this._authActionPending = false;
      this._render();
    }
  }

  _applyAuthStatus(auth) {
    const newest = this._selectNewestAuthStatus(auth, this._status?.auth);
    const next = this._normalizedAuthStatus(newest);
    this._status = {
      ...(this._status || {}),
      auth: next,
    };
    this._syncAuthPolling();
  }

  _normalizedAuthStatus(auth) {
    const next = auth && typeof auth === "object" && !Array.isArray(auth)
      ? { ...auth }
      : { state: "unknown" };
    if (!["login_starting", "login_running"].includes(next.state)) {
      next.user_code = null;
      next.verification_uri = null;
      next.login_url = null;
      next.output_tail = [];
    }
    return next;
  }

  _selectNewestAuthStatus(primary, secondary) {
    const first = primary && typeof primary === "object" && !Array.isArray(primary) ? primary : null;
    const second = secondary && typeof secondary === "object" && !Array.isArray(secondary) ? secondary : null;
    if (!first) return second;
    if (!second) return first;
    const firstRevision = Number.isSafeInteger(first.revision) && first.revision >= 0 ? first.revision : -1;
    const secondRevision = Number.isSafeInteger(second.revision) && second.revision >= 0 ? second.revision : -1;
    return secondRevision > firstRevision ? second : first;
  }

  _mergeStatus(status) {
    if (!status || typeof status !== "object" || Array.isArray(status)) {
      return;
    }
    const newestAuth = this._selectNewestAuthStatus(status.auth, this._status?.auth);
    this._status = {
      ...status,
      auth: this._normalizedAuthStatus(newestAuth),
    };
    this._syncAuthPolling();
  }

  async _refreshAuthStatus({ silent = false, pollGeneration = null } = {}) {
    try {
      const auth = await this._callWS("get_auth_status");
      if (
        pollGeneration !== null
        && pollGeneration !== this._authPollGeneration
      ) {
        return;
      }
      const status = await this._callWS("get_status");
      if (
        pollGeneration !== null
        && pollGeneration !== this._authPollGeneration
      ) {
        return;
      }
      const newestAuth = this._selectNewestAuthStatus(auth, status?.auth);
      this._mergeStatus({
        ...(status || this._status || {}),
        auth: newestAuth,
      });
      if (!this._authViewModel().signedIn) {
        this._confirmSignOut = false;
      }
      if (!silent) {
        this._dismissedBannerKey = "";
        this._clearError();
      }
      this._render();
    } catch (error) {
      if (!silent) {
        this._setError(error);
      }
    }
  }

  _authLoginIsPending() {
    return ["login_starting", "login_running", "login_completing"].includes(
      this._status?.auth?.state
    );
  }

  _syncAuthPolling() {
    if (
      !this.isConnected
      || !this._hass
      || this._isLegacyConnection()
      || !this._authLoginIsPending()
    ) {
      this._stopAuthPolling();
      return;
    }
    if (this._authPollTimer || this._authPollInFlight) {
      return;
    }
    const generation = this._authPollGeneration;
    this._authPollTimer = window.setTimeout(async () => {
      this._authPollTimer = null;
      if (
        generation !== this._authPollGeneration
        || !this.isConnected
        || !this._authLoginIsPending()
      ) {
        return;
      }
      this._authPollInFlight = true;
      try {
        await this._refreshAuthStatus({ silent: true, pollGeneration: generation });
      } finally {
        if (generation === this._authPollGeneration) {
          this._authPollInFlight = false;
          this._syncAuthPolling();
        }
      }
    }, AUTH_POLL_INTERVAL_MS);
  }

  _stopAuthPolling() {
    this._authPollGeneration += 1;
    if (this._authPollTimer) {
      window.clearTimeout(this._authPollTimer);
      this._authPollTimer = null;
    }
    this._authPollInFlight = false;
  }

  async _copyAuthCode() {
    const code = this._authViewModel().code;
    if (!code) {
      return;
    }
    try {
      await this._writeClipboardText(code);
      this._clearError();
    } catch (error) {
      this._setError(error);
    }
  }

  _safeAuthVerificationUrl() {
    if (!this._authViewModel().canOpen) {
      return null;
    }
    const candidate = this._status?.auth?.verification_uri || this._status?.auth?.login_url;
    if (typeof candidate !== "string") {
      return null;
    }
    try {
      const url = new URL(candidate);
      if (
        url.protocol !== "https:" ||
        !AUTH_VERIFICATION_HOSTS.has(url.hostname.toLowerCase()) ||
        !["", "443"].includes(url.port) ||
        !url.pathname ||
        url.pathname === "/" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      ) {
        return null;
      }
      return url.href;
    } catch {
      return null;
    }
  }

  _openChatGptSignIn() {
    const url = this._safeAuthVerificationUrl();
    if (!url) {
      this._setError("The ChatGPT sign-in page is unavailable. Copy the code and continue on another device.");
      return;
    }
    const opened = window.open(url, "_blank", "noopener,noreferrer");
    if (opened) {
      opened.opener = null;
    }
  }

  async _retryAppConnection() {
    this._stopSystemEventSubscription();
    this._config = null;
    this._status = null;
    this._dismissedBannerKey = "";
    this._clearError();
    await this._bootstrap();
  }

  async _uploadFiles(files, { useRelativePaths }) {
    if (!this._selectedThreadId || !files.length || this._pendingUploads) {
      return;
    }
    const threadId = this._selectedThreadId;
    const totalBytes = files.reduce((total, file) => total + (file.size || 0), 0);
    if (
      useRelativePaths &&
      (files.length > 75 || totalBytes > 100 * 1024 * 1024) &&
      !window.confirm(
        `Upload ${files.length} files (${this._formatBytes(totalBytes)}) into this chat? Large VBA/codebase folders can take a while.`
      )
    ) {
      return;
    }
    try {
      const abortController = new AbortController();
      this._uploadAbortController = abortController;
      this._pendingUploads = files.length;
      this._uploadProgress = {
        completed: 0,
        total: files.length,
        current: "",
        currentPercent: 0,
        totalBytes,
      };
      this._inlineImages().setPending(files);
      this._render();
      for (const file of files) {
        const relativePath = useRelativePaths
          ? file.webkitRelativePath || file.relativePath || file.name
          : null;
        this._uploadProgress.current = relativePath || file.name;
        this._uploadProgress.currentPercent = 0;
        await this._uploadSingleFile(file, {
          relativePath,
          threadId,
          signal: abortController.signal,
        });
        this._pendingUploads -= 1;
        this._uploadProgress.completed += 1;
        this._uploadProgress.currentPercent = 100;
        this._render();
      }
      this._clearError();
      await this._refreshActiveThread();
    } catch (error) {
      this._setError(error);
    } finally {
      this._uploadAbortController = null;
      this._pendingUploads = 0;
      this._uploadProgress = null;
      this._inlineImageController?.clearPending();
      this._render();
    }
  }

  _uploadSingleFile(file, { relativePath, threadId, signal }) {
    return uploadResumableFile({
      file,
      threadId,
      relativePath,
      fetchImpl: (path, init) => this._fetchHaApi(path, init),
      signal,
      onProgress: ({ completedBytes, totalBytes }) => {
        if (!this._uploadProgress) {
          return;
        }
        this._uploadProgress.currentPercent = totalBytes
          ? Math.min(100, Math.round((completedBytes / totalBytes) * 100))
          : 100;
        this._render();
      },
    });
  }

  _uploadProgressText() {
    if (!this._uploadProgress) {
      return `Uploading ${this._pendingUploads} file${this._pendingUploads === 1 ? "" : "s"}`;
    }
    const { completed, total, current, currentPercent, totalBytes } = this._uploadProgress;
    const sizeLabel = totalBytes ? ` - ${this._formatBytes(totalBytes)}` : "";
    return `Uploading ${completed + 1}/${total} - ${currentPercent}% - ${current}${sizeLabel}`;
  }

  async _archiveThread(threadId) {
    if (!threadId) {
      return;
    }
    try {
      const archived = await this._callWS("archive_thread", { thread_id: threadId });
      this._threads = this._threads.map((thread) => (thread.thread_id === threadId ? archived : thread));
      if (this._selectedThreadId === threadId) {
        const replacement = this._threads.find((thread) => this._threadCanBeDefault(thread) && thread.thread_id !== threadId);
        const selectionEpoch = this._setSelectedThreadId(replacement?.thread_id || null);
        if (this._selectedThreadId) {
          await this._refreshSelectedThreadAndStartPolling(this._selectedThreadId, selectionEpoch);
        } else {
          this._stopEventSubscription();
          this._activeThread = null;
          this._resetEventState();
          this._artifacts = [];
          this._selectedArtifactId = null;
          this._clearArtifactPreview();
          this._forceMessageRebuild = true;
        }
      }
      this._clearError();
      this._render();
    } catch (error) {
      this._setError(error);
    }
  }

  async _archiveProject(projectId) {
    if (!projectId) {
      return;
    }
    try {
      const archived = await this._callWS("archive_project", { project_id: projectId });
      this._projects = this._projects.map((project) => (project.project_id === projectId ? archived : project));
      this._clearSelectionForProject(projectId, { preferProjectId: this._directProject()?.project_id || null });
      this._clearError();
      this._render();
    } catch (error) {
      this._setError(error);
    }
  }

  async _restoreProject(projectId) {
    if (!projectId) {
      return;
    }
    try {
      const restored = await this._callWS("restore_project", { project_id: projectId });
      this._projects = this._projects.map((project) => (project.project_id === projectId ? restored : project));
      this._selectedProjectId = projectId;
      const replacement = this._threads.find((thread) => thread.project_id === projectId && !thread.archived_at) || null;
      if (replacement) {
        await this._selectThread(replacement.thread_id);
      } else {
        this._render();
      }
      this._clearError();
    } catch (error) {
      this._setError(error);
    }
  }

  async _deleteProject(projectId, trigger = null, confirmed = false) {
    if (!projectId) {
      return;
    }
    if (!confirmed) {
      this._openDeletionConfirmation("project", projectId, trigger);
      return;
    }
    try {
      await this._callWS("delete_project", { project_id: projectId });
      const removedThreadIds = new Set(
        this._threads.filter((thread) => thread.project_id === projectId).map((thread) => thread.thread_id)
      );
      this._projects = this._projects.filter((project) => project.project_id !== projectId);
      this._threads = this._threads.filter((thread) => thread.project_id !== projectId);
      this._clearSelectionForProject(projectId, {
        preferProjectId: this._directProject()?.project_id || this._projects[0]?.project_id || null,
      });
      if (removedThreadIds.has(this._selectedThreadId)) {
        this._setSelectedThreadId(null);
      }
      this._clearError();
      this._render();
    } catch (error) {
      this._setError(error);
    }
  }

  async _restoreThread(threadId) {
    if (!threadId) {
      return;
    }
    try {
      const restored = await this._callWS("restore_thread", { thread_id: threadId });
      this._threads = this._threads.map((thread) => (thread.thread_id === threadId ? restored : thread));
      const selectionEpoch = this._setSelectedThreadId(threadId, { deliberate: true });
      this._selectedProjectId = restored.project_id;
      await this._refreshSelectedThreadAndStartPolling(threadId, selectionEpoch);
      this._clearError();
      this._render();
    } catch (error) {
      this._setError(error);
    }
  }

  async _deleteThread(threadId, trigger = null, confirmed = false) {
    if (!threadId) {
      return;
    }
    if (!confirmed) {
      this._openDeletionConfirmation("thread", threadId, trigger);
      return;
    }
    try {
      await this._callWS("delete_thread", { thread_id: threadId });
      this._threads = this._threads.filter((thread) => thread.thread_id !== threadId);
      this._transcriptSearchResults = this._transcriptSearchResults.filter((result) => result.thread_id !== threadId);
      this._renderTranscriptSearch();
      if (this._selectedThreadId === threadId) {
        const replacement = this._threads.find((thread) => this._threadCanBeDefault(thread)) || null;
        const selectionEpoch = this._setSelectedThreadId(replacement?.thread_id || null);
        this._selectedProjectId = replacement?.project_id || this._directProject()?.project_id || null;
        if (replacement) {
          await this._refreshSelectedThreadAndStartPolling(replacement.thread_id, selectionEpoch);
        } else {
          this._stopEventSubscription();
          this._activeThread = null;
          this._resetEventState();
          this._artifacts = [];
          this._selectedArtifactId = null;
          this._clearArtifactPreview();
          this._forceMessageRebuild = true;
        }
      }
      this._clearError();
      this._render();
    } catch (error) {
      this._setError(error);
    }
  }

  async _createWorkspaceArchive({ retry = false } = {}) {
    if (!this._selectedThreadId || this._workspaceArchivePending) {
      return;
    }
    const threadId = this._selectedThreadId;
    const selectionEpoch = this._threadSelectionEpoch;
    const isCurrent = () => (
      threadId === this._selectedThreadId
      && selectionEpoch === this._threadSelectionEpoch
      && this.isConnected
    );
    this._workspaceArchivePending = true;
    this._clearArtifactRefreshRetry();
    this._artifactRefreshState = {
      status: "retrying",
      message: retry ? "Retrying workspace archive..." : "Creating workspace archive...",
    };
    this._render();
    try {
      const artifact = await this._callWS("create_workspace_archive", {
        thread_id: threadId,
      });
      if (!isCurrent()) {
        return;
      }
      let artifacts;
      try {
        artifacts = await this._callWS("list_artifacts", { thread_id: threadId });
      } catch (error) {
        if (!isCurrent()) {
          return;
        }
        if (canDeferArtifactRefresh(error)) {
          this._noteArtifactReservationConflict(threadId);
        } else {
          this._noteArtifactRefreshFailure(threadId);
        }
      }
      if (!isCurrent()) {
        return;
      }
      if (artifacts) {
        this._artifacts = artifacts;
        this._clearArtifactRefreshRetry();
      }
      this._clearArtifactPreview();
      this._selectedArtifactId = artifact.artifact_id;
      if (artifacts?.some((item) => item.artifact_id === artifact.artifact_id)) {
        await this._loadArtifactPreview(artifact.artifact_id);
      }
      this._render();
    } catch (error) {
      if (!isCurrent()) {
        return;
      }
      if (canDeferArtifactRefresh(error)) {
        this._noteArtifactReservationConflict(threadId, { retryArchive: true });
        return;
      }
      this._clearArtifactRefreshRetry({ resetState: false });
      this._artifactRefreshState = {
        status: "retryable",
        message: "Workspace archive could not be created.",
        action: "retry-archive",
      };
      this._render();
    } finally {
      this._workspaceArchivePending = false;
      if (this.isConnected) {
        this._render();
      }
    }
  }

  async _selectArtifact(artifactId) {
    if (!artifactId || artifactId === this._selectedArtifactId) {
      return;
    }
    this._invalidateArtifactDownloads();
    this._clearArtifactPreview();
    this._selectedArtifactId = artifactId;
    this._render();
    await this._loadArtifactPreview(artifactId);
  }

  _openArtifactPreview(artifactId, trigger = null) {
    if (!artifactId || !this._artifacts.some((artifact) => artifact.artifact_id === artifactId)) {
      return;
    }

    this._showSideTab("files", trigger);

    if (artifactId !== this._selectedArtifactId) {
      void this._selectArtifact(artifactId);
    } else if (this._artifactPreview?.artifactId !== artifactId) {
      void this._loadArtifactPreview(artifactId);
    }

    queueMicrotask(() => {
      const responsiveDrawer = Boolean(this._contextDrawerMedia?.matches);
      if (this._sideTab !== "files" || (responsiveDrawer && this._mobileDrawer !== "context")) {
        return;
      }
      this.shadowRoot.getElementById("side-tab-files")?.focus();
    });
  }

  _loadArtifactPreview(artifactId) {
    const currentLoad = this._artifactPreviewLoad;
    if (currentLoad?.artifactId === artifactId) {
      return currentLoad.promise;
    }
    const promise = this._performArtifactPreviewLoad(artifactId);
    this._artifactPreviewLoad = { artifactId, promise };
    void promise.then(
      () => {
        if (this._artifactPreviewLoad?.promise === promise) this._artifactPreviewLoad = null;
      },
      () => {
        if (this._artifactPreviewLoad?.promise === promise) this._artifactPreviewLoad = null;
      }
    );
    return promise;
  }

  async _performArtifactPreviewLoad(artifactId) {
    if (!this._selectedThreadId || !artifactId) {
      return;
    }
    const artifact = this._artifacts.find((item) => item.artifact_id === artifactId);
    if (!artifact) {
      return;
    }
    const previewToken = ++this._previewToken;
    const advertisedDescriptor = previewDescriptor(artifact, { type: artifact.mime_type });
    const pdfCandidate = isPdfArtifactCandidate(artifact);
    const officeCandidate = isOfficePreviewCandidate(artifact, this._config?.capabilities);
    if (advertisedDescriptor.kind === "binary" && !pdfCandidate && !officeCandidate) {
      this._revokePreviewUrl();
      this._artifactPreview = {
        ...advertisedDescriptor,
        notice: "A content preview is not available for this file type. Download it to open the file.",
      };
      this._render();
      return;
    }
    const sizeState = artifactPreviewSizeState(artifact);
    if (sizeState !== "within-limit") {
      this._revokePreviewUrl();
      this._artifactPreview = {
        ...advertisedDescriptor,
        kind: "binary",
        notice: previewUnavailableMessage(artifact, sizeState),
      };
      this._render();
      return;
    }
    try {
      if (officeCandidate) {
        const result = await this._callWS("preview_artifact", {
          thread_id: this._selectedThreadId, artifact_id: artifactId,
        });
        if (previewToken !== this._previewToken || artifactId !== this._selectedArtifactId) return;
        this._revokePreviewUrl();
        this._artifactPreview = normaliseOfficePreview(result, artifact);
        this._render();
        return;
      }
      const headers = {};
      const limit = artifactPreviewLimit(artifact);
      if (artifact.size_bytes > 0) {
        headers.Range = `bytes=0-${Math.min(limit.bytes, artifact.size_bytes) - 1}`;
      }
      const threadSegment = encodeURIComponent(this._selectedThreadId);
      const artifactSegment = encodeURIComponent(artifactId);
      const response = await this._fetchHaApi(`/api/codex_bridge/threads/${threadSegment}/artifacts/${artifactSegment}`, {
        headers,
      });
      if (!response.ok) {
        throw Object.assign(new Error("Preview failed"), { status: response.status });
      }
      const blob = await readBoundedPreviewResponse(response, limit.bytes);
      if (previewToken !== this._previewToken || artifactId !== this._selectedArtifactId) {
        return;
      }

      this._revokePreviewUrl();
      if (!blob) {
        this._artifactPreview = {
          ...advertisedDescriptor,
          kind: "binary",
          notice: `Preview limited to files up to ${limit.label}. Download it to view the full file.`,
        };
        this._render();
        return;
      }
      const validPdf = pdfCandidate && await hasValidPdfHeader(blob);
      if (previewToken !== this._previewToken || artifactId !== this._selectedArtifactId) {
        return;
      }
      const previewBlob = validPdf ? new Blob([blob], { type: PDF_MIME_TYPE }) : blob;
      const descriptor = previewDescriptor(artifact, previewBlob, { validatedPdf: validPdf });
      if (descriptor.kind === "text") {
        descriptor.blob = previewBlob;
        descriptor.text = await blob.text();
      } else if (descriptor.kind === "image" || descriptor.kind === "pdf") {
        descriptor.url = URL.createObjectURL(previewBlob);
        descriptor.blob = previewBlob;
      } else if (pdfCandidate) {
        descriptor.notice = "Preview blocked because the file did not contain a valid PDF header.";
      }
      if (previewToken !== this._previewToken || artifactId !== this._selectedArtifactId) {
        if (descriptor.url) URL.revokeObjectURL(descriptor.url);
        return;
      }
      this._artifactPreview = descriptor;
      if (isGeneratedImageArtifact(artifact) && descriptor.kind === "image") {
        this._forceMessageRebuild = true;
      }
      this._render();
    } catch {
      if (previewToken !== this._previewToken || artifactId !== this._selectedArtifactId) return;
      this._revokePreviewUrl();
      this._artifactPreview = {
        ...advertisedDescriptor,
        kind: "binary",
        notice: "Preview could not be loaded through Home Assistant. Retry or download the artifact.",
        retryable: true,
      };
      this._render();
    }
  }

  _retryArtifactPreview() {
    const artifactId = this._selectedArtifactId;
    if (!artifactId) return;
    this._clearArtifactPreview();
    this._renderArtifactPreview();
    void this._loadArtifactPreview(artifactId);
  }

  _revokePreviewUrl() {
    if (this._artifactPreview?.url) {
      URL.revokeObjectURL(this._artifactPreview.url);
    }
  }

  _clearArtifactPreview() {
    this._previewToken += 1;
    this._artifactPreviewLoad = null;
    this._disposePdfPreview();
    this._revokePreviewUrl();
    this._artifactPreview = null;
  }

  _completeCachedArtifactDownload(artifactId) {
    const artifact = this._artifacts.find((item) => item.artifact_id === artifactId);
    const blob = this._artifactPreview?.artifactId === artifactId
      && this._artifactPreview.blob instanceof Blob
      && Number(artifact?.size_bytes) > 0
      && this._artifactPreview.blob.size === Number(artifact.size_bytes)
      ? this._artifactPreview.blob
      : null;
    if (!blob) return null;
    return {
      artifactId,
      blob,
      filename: sanitizeFilename(
        artifact?.filename || artifact?.relative_path || "codex-artifact",
        "codex-artifact"
      ),
      threadId: this._selectedThreadId,
    };
  }

  _readyArtifactDownload(artifactId) {
    const prepared = this._preparedArtifactDownload;
    if (
      prepared?.artifactId === artifactId
      && prepared.threadId === this._selectedThreadId
      && prepared.blob instanceof Blob
    ) {
      return prepared;
    }
    return this._completeCachedArtifactDownload(artifactId);
  }

  _clearPreparedArtifactDownload() {
    if (this._preparedArtifactDownloadTimer !== null) {
      window.clearTimeout(this._preparedArtifactDownloadTimer);
      this._preparedArtifactDownloadTimer = null;
    }
    this._preparedArtifactDownload = null;
  }

  _invalidateArtifactDownloads() {
    this._artifactDownloadGeneration += 1;
    this._artifactDownloadPendingId = null;
    this._clearPreparedArtifactDownload();
  }

  _setPreparedArtifactDownload(prepared) {
    this._clearPreparedArtifactDownload();
    this._preparedArtifactDownload = prepared;
    this._preparedArtifactDownloadTimer = window.setTimeout(() => {
      if (this._preparedArtifactDownload === prepared) {
        this._preparedArtifactDownload = null;
        this._preparedArtifactDownloadTimer = null;
        this._refreshArtifactDownloadUi();
      }
    }, PREPARED_DOWNLOAD_TTL_MS);
  }

  _artifactDownloadState(artifactId) {
    if (this._artifactDownloadPendingId === artifactId) return "pending";
    const prepared = this._preparedArtifactDownload;
    if (prepared?.artifactId === artifactId && prepared.threadId === this._selectedThreadId) {
      return "prepared";
    }
    return this._completeCachedArtifactDownload(artifactId) ? "cached" : "prepare";
  }

  _artifactDownloadActionLabel(artifactId, filename, qualifier = "") {
    const subject = `${qualifier ? `${qualifier} ` : ""}${filename || "artifact"}`;
    const state = this._artifactDownloadState(artifactId);
    if (state === "pending") return `Preparing ${subject}`;
    if (state === "prepared") return `Save ${subject}`;
    if (state === "prepare") return `Prepare download ${subject}`;
    return `Download ${subject}`;
  }

  _artifactDownloadVisibleLabel(state) {
    if (state === "pending") return "Preparing...";
    if (state === "prepared") return "Save file";
    if (state === "prepare") return "Prepare download";
    return "Download";
  }

  _refreshArtifactDownloadUi() {
    for (const button of this.shadowRoot.querySelectorAll('[data-action="download-artifact"]')) {
      const artifactId = button.dataset.artifactId || "";
      const artifact = this._artifacts.find((item) => item.artifact_id === artifactId);
      const filename = artifact?.filename || artifact?.relative_path || "artifact";
      const generatedImageButton = button.classList.contains("generated-image-download");
      const label = this._artifactDownloadActionLabel(
        artifactId,
        filename,
        generatedImageButton ? "generated image" : ""
      );
      const state = this._artifactDownloadState(artifactId);
      button.disabled = state === "pending";
      button.setAttribute("aria-label", label);
      this._setTooltipTarget(button, label);
      const visibleLabel = this._artifactDownloadVisibleLabel(state);
      if (generatedImageButton || button.classList.contains("artifact-file-download")) {
        button.textContent = visibleLabel;
      } else if (button.classList.contains("pdf-preview-download")) {
        const text = button.querySelector("span");
        if (text) text.textContent = visibleLabel;
      } else if (button.classList.contains("download-button")) {
        const text = button.querySelector(".download-state-label");
        if (text) {
          text.textContent = visibleLabel;
          text.hidden = state === "cached";
        }
        button.classList.toggle("has-state-label", state !== "cached");
      }
    }
  }

  _handoffBrowserDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.hidden = true;
    document.body.append(link);
    try {
      link.click();
    } catch (error) {
      link.remove();
      URL.revokeObjectURL(url);
      throw error;
    }
    window.setTimeout(() => {
      link.remove();
      URL.revokeObjectURL(url);
    }, DOWNLOAD_HANDOFF_GRACE_MS);
  }

  async _downloadArtifact(artifactId) {
    if (!this._selectedThreadId || !artifactId) {
      return;
    }
    const downloadThreadId = this._selectedThreadId;
    const readyDownload = this._readyArtifactDownload(artifactId);
    if (readyDownload) {
      try {
        this._handoffBrowserDownload(readyDownload.blob, readyDownload.filename);
        if (this._preparedArtifactDownload === readyDownload) {
          this._clearPreparedArtifactDownload();
          this._refreshArtifactDownloadUi();
        }
        this._clearError();
      } catch (error) {
        this._setError(error);
      }
      return;
    }
    if (this._artifactDownloadPendingId === artifactId) return;

    const downloadGeneration = ++this._artifactDownloadGeneration;
    this._artifactDownloadPendingId = artifactId;
    this._refreshArtifactDownloadUi();
    try {
      const threadSegment = encodeURIComponent(downloadThreadId);
      const artifactSegment = encodeURIComponent(artifactId);
      const response = await this._fetchHaApi(`/api/codex_bridge/threads/${threadSegment}/artifacts/${artifactSegment}`, {
        headers: {},
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.message || "Download failed");
      }
      const blob = await response.blob();
      if (
        downloadGeneration !== this._artifactDownloadGeneration
        || downloadThreadId !== this._selectedThreadId
        || !this.isConnected
        || !this._artifacts.some((artifact) => artifact.artifact_id === artifactId)
      ) return;
      const contentDisposition = response.headers.get("Content-Disposition") || "";
      const filenameMatch = contentDisposition.match(/filename="(.+?)"/);
      const filename = sanitizeFilename(filenameMatch ? filenameMatch[1] : "codex-artifact", "codex-artifact");
      this._setPreparedArtifactDownload({
        artifactId,
        blob,
        filename,
        threadId: downloadThreadId,
      });
      this._clearError();
    } catch (error) {
      if (
        downloadGeneration === this._artifactDownloadGeneration
        && downloadThreadId === this._selectedThreadId
        && this.isConnected
        && this._artifacts.some((artifact) => artifact.artifact_id === artifactId)
      ) {
        this._setError(error);
      }
    } finally {
      if (
        downloadGeneration === this._artifactDownloadGeneration
        && this._artifactDownloadPendingId === artifactId
      ) {
        this._artifactDownloadPendingId = null;
      }
      this._refreshArtifactDownloadUi();
    }
  }

  async _copyCodeBlock(button) {
    const block = button.closest(".code-block");
    const text = block?.querySelector(".code-text")?.textContent || "";
    if (!text) {
      return;
    }
    try {
      await this._writeClipboardText(text);
      this._clearError();
    } catch (error) {
      this._setError(error);
    }
  }

  async _writeClipboardText(text) {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const helper = document.createElement("textarea");
    helper.value = text;
    document.body.appendChild(helper);
    helper.select();
    try {
      if (!document.execCommand("copy")) throw new Error("Clipboard unavailable");
    } finally { helper.remove(); }
  }

  _startPolling() {
    this._stopPolling();
    if (!this._selectedThreadId) {
      return;
    }
    this._pollActive = true;
    this._pollGeneration += 1;
    this._lastStatusRefreshAt = 0;
    this._scheduleNextPoll(250, this._pollGeneration);
  }

  _scheduleNextPoll(delay = this._pollDelay(), generation = this._pollGeneration) {
    if (!this._pollActive || !this._selectedThreadId) {
      return;
    }
    this._pollTimer = window.setTimeout(() => {
      if (generation !== this._pollGeneration) {
        return;
      }
      this._pollTimer = null;
      this._runPollTick(generation);
    }, delay);
  }

  _pollDelay() {
    if (document.visibilityState === "hidden") {
      return 8000;
    }
    if (Date.now() < this._threadRefreshGraceUntil) {
      return 1000;
    }
    if (this._activeThread?.status === "running") {
      return 900;
    }
    if (this._error) {
      return 5000;
    }
    return 3600;
  }

  async _runPollTick(generation = this._pollGeneration) {
    if (!this._pollActive || generation !== this._pollGeneration || !this._selectedThreadId) {
      return;
    }
    void this._loadGitContext();
    void this._loadAttentionInbox();
    if (this._pollInFlight) {
      this._scheduleNextPoll(undefined, generation);
      return;
    }
    this._pollInFlight = true;
    const polledThreadId = this._selectedThreadId;
    const selectionEpoch = this._threadSelectionEpoch;
    const snapshotEpoch = ++this._threadSnapshotEpoch;
    const errorRevision = this._errorRevision;
    const isCurrent = () => (
      this._pollActive
      && generation === this._pollGeneration
      && snapshotEpoch === this._threadSnapshotEpoch
      && this._threadSelectionIsCurrent(polledThreadId, selectionEpoch)
    );
    try {
      if (this._eventStream.needsSnapshot) {
        this._stopEventSubscription();
        const preservesLiveBrokerError = (
          this._errorSource === "poll"
          && this._eventStream.error
          && this._error
        );
        await this._refreshActiveThread({
          errorSource: "poll",
          expectedErrorRevision: errorRevision,
          cursorFloor: this._sequence,
          reportError: !preservesLiveBrokerError,
        });
        return;
      }
      this._pollTick += 1;
      const previousSequence = this._sequence;
      const previousStatus = this._activeThread?.status;
      const isRunning = previousStatus === "running";
      const now = Date.now();
      const statusInterval = isRunning ? 7000 : 30000;
      const shouldRefreshStatus = !this._lastStatusRefreshAt || now - this._lastStatusRefreshAt >= statusInterval;
      let hasInteractionEvents = false;
      const [events, status, thread] = await Promise.all([
        this._eventSubscriptionActive
          ? Promise.resolve([])
          : this._callWS("get_events", {
              thread_id: polledThreadId,
              after: this._sequence,
            }),
        shouldRefreshStatus ? this._callWS("get_status") : Promise.resolve(this._status),
        isRunning || shouldRefreshStatus
          ? this._callWS("get_thread", { thread_id: polledThreadId })
          : Promise.resolve(null),
      ]);
      if (!isCurrent()) {
        return;
      }
      if (shouldRefreshStatus) {
        this._lastStatusRefreshAt = Date.now();
      }
      if (Array.isArray(events) && events.length) {
        const scopedEvents = events.filter(
          (event) => !event?.thread_id || event.thread_id === polledThreadId
        );
        const batch = acceptEvents(this._eventStream, scopedEvents);
        this._eventStream = batch.state;
        this._events = batch.state.events;
        if (batch.accepted.some((event) => event.event_type === "goal.updated"
            && event.payload?.revision > (this._goalControls?.view?.revision ?? 0))) {
          this._goalControls?.showError("The goal changed in another request. Refresh to review it before saving.");
        }
        this._sequence = batch.state.cursor;
        hasInteractionEvents = batch.accepted.some((event) => INTERACTION_EVENT_TYPES.has(event.event_type));
        if (batch.accepted.some((event) => ["message.updated", "message.removed"].includes(event.event_type))) {
          this._forceMessageRebuild = true;
        }
        this._settlePromptMutationFromEvents();
        if (batch.controls.includes("snapshot")) {
          this._stopEventSubscription();
          await this._refreshActiveThread({
            errorSource: "poll",
            expectedErrorRevision: errorRevision,
            cursorFloor: this._sequence,
          });
          return;
        }
        if (batch.controls.includes("error")) {
          this._stopEventSubscription();
          let refreshErrorRevision = errorRevision;
          let reportRefreshError = true;
          if (
            this._errorRevision === errorRevision
            && this._canSetBackgroundError("poll")
          ) {
            this._setError(batch.state.error || "Bridge event stream failed", { source: "poll" });
            refreshErrorRevision = this._errorRevision;
            // The broker error already describes this recovery attempt. Keep it
            // if the authoritative replay fails instead of replacing it with a
            // secondary fetch error.
            reportRefreshError = false;
          }
          await this._refreshActiveThread({
            errorSource: "poll",
            expectedErrorRevision: refreshErrorRevision,
            reportError: reportRefreshError,
            cursorFloor: this._sequence,
          });
          return;
        }
      }
      if (this._eventStream.needsSnapshot) {
        this._stopEventSubscription();
        const preservesLiveBrokerError = (
          this._errorSource === "poll"
          && this._eventStream.error
          && this._error
        );
        await this._refreshActiveThread({
          errorSource: "poll",
          expectedErrorRevision: errorRevision,
          cursorFloor: this._sequence,
          reportError: !preservesLiveBrokerError,
        });
        return;
      }
      if (status) {
        this._mergeStatus(status);
      }
      if (hasInteractionEvents) {
        const interactions = await this._listPendingInteractions(polledThreadId);
        if (!isCurrent()) {
          return;
        }
        this._replacePendingInteractions(interactions);
      }

      const hasNewEvents = this._sequence !== previousSequence;
      const shouldRefreshThread = Boolean(thread) || hasNewEvents;
      if (shouldRefreshThread) {
        const refreshedThread = thread || (await this._callWS("get_thread", { thread_id: polledThreadId }));
        if (!isCurrent()) {
          return;
        }
        this._activeThread = refreshedThread;
        this._syncThreadListStatus();
        if (
          this._activeThread.status !== "running" &&
          (hasNewEvents || previousStatus === "running" || shouldRefreshStatus)
        ) {
          let artifacts;
          try {
            artifacts = await this._callWS("list_artifacts", { thread_id: polledThreadId });
          } catch (error) {
            if (canDeferArtifactRefresh(error)) {
              this._noteArtifactReservationConflict(polledThreadId);
            } else {
              this._noteArtifactRefreshFailure(polledThreadId);
            }
          }
          if (!isCurrent()) {
            return;
          }
          if (artifacts) {
            this._artifacts = artifacts;
            this._clearArtifactRefreshRetry();
            if (artifacts.some((artifact) => isGeneratedImageArtifact(artifact))) {
              this._forceMessageRebuild = true;
            }
            this._syncSelectedArtifact();
          }
        }
        this._render();
      }
      this._threadRefreshGraceUntil = 0;
      if (
        this._errorRevision === errorRevision
        && this._clearError({ source: "poll" })
      ) {
        this._render();
      }
    } catch (error) {
      if (
        isCurrent()
        && this._errorRevision === errorRevision
        && this._canSetBackgroundError("poll")
        && Date.now() >= this._threadRefreshGraceUntil
      ) {
        this._setError(error, { source: "poll" });
      }
    } finally {
      if (generation === this._pollGeneration) {
        this._pollInFlight = false;
      }
      if (this._pollActive && generation === this._pollGeneration && this._selectedThreadId) {
        this._scheduleNextPoll(undefined, generation);
      }
    }
  }

  _stopPolling() {
    this._pollActive = false;
    this._pollGeneration += 1;
    if (this._pollTimer) {
      window.clearTimeout(this._pollTimer);
      this._pollTimer = null;
    }
    this._pollInFlight = false;
  }

  async _startSystemEventSubscription() {
    if (!this._isSupervisorConnection() || !this._hass?.connection?.subscribeMessage) {
      this._systemEventSubscriptionActive = false;
      return false;
    }
    if (this._systemEventSubscriptionActive) {
      return true;
    }
    if (this._systemEventSubscriptionPending) {
      return this._systemEventSubscriptionPending;
    }

    const generation = ++this._systemEventGeneration;
    const subscribe = async () => {
      try {
        const unsubscribe = await this._hass.connection.subscribeMessage(
          (event) => {
            if (generation === this._systemEventGeneration) {
              this._handleSystemEvent(event);
            }
          },
          {
            type: "codex_bridge/subscribe_events",
            after: this._systemEventCursor,
            scopes: [...SYSTEM_EVENT_SCOPES],
          }
        );
        if (generation !== this._systemEventGeneration) {
          unsubscribe();
          return false;
        }
        this._systemEventUnsubscribe = unsubscribe;
        this._systemEventSubscriptionActive = true;
        this._systemReconnectAttempt = 0;
        if (this._systemReconnectTimer) {
          window.clearTimeout(this._systemReconnectTimer);
          this._systemReconnectTimer = null;
        }
        return true;
      } catch {
        if (generation === this._systemEventGeneration) {
          this._systemEventSubscriptionActive = false;
          this._scheduleSystemReconnect();
        }
        return false;
      } finally {
        if (generation === this._systemEventGeneration) {
          this._systemEventSubscriptionPending = null;
        }
      }
    };
    this._systemEventSubscriptionPending = subscribe();
    return this._systemEventSubscriptionPending;
  }

  _stopSystemEventSubscription() {
    this._systemEventGeneration += 1;
    if (this._systemEventUnsubscribe) {
      this._systemEventUnsubscribe();
      this._systemEventUnsubscribe = null;
    }
    if (this._systemRefreshTimer) {
      window.clearTimeout(this._systemRefreshTimer);
      this._systemRefreshTimer = null;
    }
    if (this._systemReconnectTimer) {
      window.clearTimeout(this._systemReconnectTimer);
      this._systemReconnectTimer = null;
    }
    this._systemEventSubscriptionPending = null;
    this._systemEventSubscriptionActive = false;
    this._systemReconnectAttempt = 0;
  }

  _retireSystemEventSubscription() {
    this._childAgentsView.invalidate();
    this._systemEventGeneration += 1;
    if (this._systemEventUnsubscribe) {
      this._systemEventUnsubscribe();
      this._systemEventUnsubscribe = null;
    }
    this._systemEventSubscriptionPending = null;
    this._systemEventSubscriptionActive = false;
    this._scheduleSystemReconnect();
  }

  _scheduleSystemReconnect() {
    if (
      this._systemReconnectTimer ||
      !this.isConnected ||
      !this._isSupervisorConnection()
    ) {
      return;
    }
    this._systemReconnectAttempt = Math.min(this._systemReconnectAttempt + 1, 7);
    const delay = Math.min(30000, 500 * (2 ** (this._systemReconnectAttempt - 1)));
    this._systemReconnectTimer = window.setTimeout(() => {
      this._systemReconnectTimer = null;
      this._startSystemEventSubscription();
    }, delay);
  }

  _handleSystemEvent(envelope) {
    if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
      return;
    }
    if (envelope.type === "event") {
      const event = envelope.event;
      if (!event || typeof event !== "object" || Array.isArray(event)) {
        return;
      }
      const cursor = event.cursor;
      const scope = event.scope;
      const eventType = event.event_type;
      const payload = event.payload;
      if (
        !Number.isSafeInteger(cursor) ||
        cursor <= this._systemEventCursor ||
        !SYSTEM_EVENT_SCOPES.includes(scope) ||
        typeof eventType !== "string" ||
        !eventType.startsWith(`${scope}.`) ||
        !payload ||
        typeof payload !== "object" ||
        Array.isArray(payload)
      ) {
        return;
      }
      this._systemEventCursor = cursor;
      this._scheduleSystemRefresh();
      return;
    }
    const snapshot = snapshotCursor(envelope, this._systemEventCursor);
    if (snapshot !== null) {
      this._systemEventCursor = snapshot;
      this._scheduleSystemRefresh();
      // Home Assistant ends a subscription after asking for a snapshot.
      this._retireSystemEventSubscription();
      return;
    }
    if (envelope.type === "stream_status") {
      this._scheduleSystemRefresh();
      if (["authentication_failed", "failed", "protocol_error", "upstream_error", "stopped"].includes(envelope.state)) {
        this._retireSystemEventSubscription();
      }
      return;
    }
    if (envelope.type === "error") {
      this._scheduleSystemRefresh();
      this._retireSystemEventSubscription();
    }
  }

  _scheduleSystemRefresh() {
    if (this._systemRefreshTimer) {
      return;
    }
    this._systemRefreshTimer = window.setTimeout(() => {
      this._systemRefreshTimer = null;
      this._refreshAuthStatus();
    }, 40);
  }

  _startEventSubscription({ reconnecting = false } = {}) {
    this._stopEventSubscription({ preserveReconnectAttempt: reconnecting });
    if (!this._selectedThreadId || !this._hass?.connection?.subscribeMessage) {
      this._eventSubscriptionActive = false;
      return;
    }
    const threadId = this._selectedThreadId;
    const generation = this._eventSubscriptionGeneration;
    this._eventSubscriptionPending = this._hass.connection
      .subscribeMessage((event) => {
        if (generation === this._eventSubscriptionGeneration) {
          this._handleSubscribedEvent(threadId, event);
        }
      }, {
        type: "codex_bridge/subscribe_events",
        thread_id: threadId,
        after: this._sequence,
      })
      .then((unsubscribe) => {
        if (generation !== this._eventSubscriptionGeneration || threadId !== this._selectedThreadId) {
          unsubscribe();
          return;
        }
        this._eventUnsubscribe = unsubscribe;
        this._eventSubscriptionActive = true;
        this._eventReconnectAttempt = 0;
        if (this._eventReconnectTimer) {
          window.clearTimeout(this._eventReconnectTimer);
          this._eventReconnectTimer = null;
        }
      })
      .catch(() => {
        if (generation === this._eventSubscriptionGeneration) {
          this._eventSubscriptionActive = false;
          this._scheduleEventReconnect(threadId);
        }
      })
      .finally(() => {
        if (generation === this._eventSubscriptionGeneration) {
          this._eventSubscriptionPending = null;
        }
      });
    return this._eventSubscriptionPending;
  }

  _stopEventSubscription({ preserveReconnectAttempt = false } = {}) {
    this._cancelStreamingEventRender();
    this._childAgentsView.invalidate();
    this._eventSubscriptionGeneration += 1;
    if (this._eventUnsubscribe) {
      this._eventUnsubscribe();
      this._eventUnsubscribe = null;
    }
    if (this._eventRefreshTimer) {
      window.clearTimeout(this._eventRefreshTimer);
      this._eventRefreshTimer = null;
    }
    if (!preserveReconnectAttempt && this._eventReconnectTimer) {
      window.clearTimeout(this._eventReconnectTimer);
      this._eventReconnectTimer = null;
    }
    this._eventSubscriptionPending = null;
    this._eventSubscriptionActive = false;
    if (!preserveReconnectAttempt) {
      this._eventReconnectAttempt = 0;
    }
  }

  _retireEventSubscription({ reconnect = true } = {}) {
    this._cancelStreamingEventRender();
    const threadId = this._selectedThreadId;
    this._eventSubscriptionGeneration += 1;
    if (this._eventUnsubscribe) {
      this._eventUnsubscribe();
      this._eventUnsubscribe = null;
    }
    this._eventSubscriptionPending = null;
    this._eventSubscriptionActive = false;
    if (reconnect && threadId) {
      this._scheduleEventReconnect(threadId);
    }
  }

  _scheduleEventReconnect(threadId = this._selectedThreadId) {
    if (
      this._eventReconnectTimer ||
      !this.isConnected ||
      !threadId ||
      threadId !== this._selectedThreadId ||
      !this._hass?.connection?.subscribeMessage
    ) {
      return;
    }
    this._eventReconnectAttempt = Math.min(this._eventReconnectAttempt + 1, 7);
    const delay = Math.min(30000, 500 * (2 ** (this._eventReconnectAttempt - 1)));
    this._eventReconnectTimer = window.setTimeout(() => {
      this._eventReconnectTimer = null;
      if (threadId === this._selectedThreadId) {
        this._startEventSubscription({ reconnecting: true });
      }
    }, delay);
  }

  _handleSubscribedEvent(threadId, event) {
    if (threadId !== this._selectedThreadId) {
      return;
    }
    if (event?.type === "stream_status") {
      if (["authentication_failed", "failed", "protocol_error", "upstream_error", "stopped"].includes(event.state)) {
        this._retireEventSubscription();
      }
      return;
    }
    const cursor = snapshotCursor(event, this._eventStream.cursor);
    if (cursor !== null) {
      // Home Assistant has ended this subscription, even if we hold the cursor.
      const errorRevision = this._errorRevision;
      this._eventStream = { ...this._eventStream, cursor, needsSnapshot: true };
      this._sequence = cursor;
      this._retireEventSubscription({ reconnect: false });
      this._refreshActiveThread({
        errorSource: "poll",
        expectedErrorRevision: errorRevision,
        cursorFloor: cursor,
      });
      return;
    }
    if (event?.type === "error") {
      this._retireEventSubscription();
      if (this._canSetBackgroundError("poll")) {
        this._setError("Bridge event stream failed", { source: "poll" });
      }
      return;
    }
    if (event?.thread_id && event.thread_id !== threadId) {
      return;
    }
    const result = acceptEvent(this._eventStream, event);
    if (!result.accepted) {
      return;
    }
    this._eventStream = result.state;
    this._sequence = result.state.cursor;
    if (result.control === "snapshot") {
      const errorRevision = this._errorRevision;
      this._stopEventSubscription();
      this._refreshActiveThread({
        errorSource: "poll",
        expectedErrorRevision: errorRevision,
        cursorFloor: this._sequence,
      });
      return;
    }
    if (result.control === "error") {
      this._retireEventSubscription();
      if (this._canSetBackgroundError("poll")) {
        this._setError(result.state.error || "Bridge event stream failed", { source: "poll" });
      }
      return;
    }
    const acceptedEvent = result.event;
    this._events = result.state.events;
    if (["message.updated", "message.removed"].includes(acceptedEvent.event_type)) {
      this._forceMessageRebuild = true;
      void this._searchTranscript();
    }
    if (acceptedEvent.event_type === "context.updated" && this._activeThread) {
      this._activeThread = { ...this._activeThread, context_usage: acceptedEvent.payload.context_usage };
      this._renderUsagePanel();
    }
    if (
      acceptedEvent.event_type === "message.created" &&
      typeof acceptedEvent.payload?.client_request_id === "string"
    ) {
      this._settlePromptMutation(acceptedEvent.payload.client_request_id);
    }
    if (acceptedEvent.event_type === "message.delta") {
      this._scheduleStreamingEventRender();
      return;
    }
    this._renderSubscribedEventViews();
    if (["run.started", "run.completed", "run.failed", "run.interrupted", "run.cancelled", "run.queued", "run.dequeued", "run.queue_cleared", "run.queue_item_updated"].includes(acceptedEvent.event_type)) {
      void this._loadPromptQueue(this._selectedThreadId);
      this._renderNavigationSections();
      this._renderProgress();
    }
    if (
      [
        "run.started",
        "run.completed",
        "run.failed",
        "run.interrupted",
        "run.cancelled",
        "run.queued",
        "run.dequeued",
        "run.queue_cleared",
        "artifact.added",
        "session.bound",
      ].includes(acceptedEvent.event_type)
      || INTERACTION_EVENT_TYPES.has(acceptedEvent.event_type)
    ) {
      this._scheduleLiveRefresh(threadId);
    }
  }

  _resetEventState(cursor = 0) {
    this._cancelStreamingEventRender();
    this._eventStream = createEventStreamState({ cursor });
    this._events = [];
    this._sequence = this._eventStream.cursor;
  }

  _cancelStreamingEventRender() {
    if (this._streamingRenderTimer !== null) {
      window.clearTimeout(this._streamingRenderTimer);
      this._streamingRenderTimer = null;
    }
  }

  _scheduleStreamingEventRender() {
    if (this._streamingRenderTimer !== null) return;
    const threadId = this._selectedThreadId;
    const generation = this._eventSubscriptionGeneration;
    this._streamingRenderTimer = window.setTimeout(() => {
      this._streamingRenderTimer = null;
      if (!this.isConnected || threadId !== this._selectedThreadId
        || generation !== this._eventSubscriptionGeneration) return;
      this._renderSubscribedEventViews();
    }, STREAMING_RENDER_INTERVAL_MS);
  }

  _renderSubscribedEventViews() {
    this._renderMessages();
    this._renderRunActivity();
    this._renderActivityCenter();
    this._renderThreadRunState();
    this._renderComposerState(this._activeThread);
  }

  _scheduleLiveRefresh(threadId) {
    if (this._eventRefreshTimer) {
      window.clearTimeout(this._eventRefreshTimer);
    }
    const selectionEpoch = this._threadSelectionEpoch;
    const refreshEpoch = ++this._threadSnapshotEpoch;
    const errorRevision = this._errorRevision;
    const isCurrent = () => (
      refreshEpoch === this._threadSnapshotEpoch
      && this._threadSelectionIsCurrent(threadId, selectionEpoch)
    );
    this._eventRefreshTimer = window.setTimeout(async () => {
      this._eventRefreshTimer = null;
      if (!isCurrent()) {
        return;
      }
      try {
        const [thread, status, interactions] = await Promise.all([
          this._callWS("get_thread", { thread_id: threadId }),
          this._callWS("get_status"),
          this._listPendingInteractions(threadId),
        ]);
        if (!isCurrent()) {
          return;
        }
        let artifacts;
        try {
          artifacts = await this._callWS("list_artifacts", { thread_id: threadId });
        } catch (error) {
          if (canDeferArtifactRefresh(error)) {
            this._noteArtifactReservationConflict(threadId, { runStatus: thread?.status });
          } else {
            this._noteArtifactRefreshFailure(threadId);
          }
        }
        if (!isCurrent()) {
          return;
        }
        this._activeThread = thread;
        if (artifacts) {
          this._artifacts = artifacts;
          this._clearArtifactRefreshRetry();
          if (artifacts.some((artifact) => isGeneratedImageArtifact(artifact))) {
            this._forceMessageRebuild = true;
          }
        }
        this._replacePendingInteractions(interactions);
        this._mergeStatus(status);
        this._syncThreadListStatus();
        this._syncSelectedArtifact();
        this._render();
      } catch (error) {
        if (
          isCurrent()
          && this._errorRevision === errorRevision
          && this._canSetBackgroundError("poll")
        ) {
          this._setError(error, { source: "poll" });
        }
      }
    }, 250);
  }

  _syncThreadListStatus() {
    if (!this._activeThread) {
      return;
    }
    this._threads = this._threads.map((thread) =>
      thread.thread_id === this._activeThread.thread_id ? this._activeThread : thread
    );
  }

  _syncSelectedArtifact() {
    if (!this._artifacts.length) {
      this._selectedArtifactId = null;
      this._clearArtifactPreview();
      return;
    }
    const stillExists = this._artifacts.some((artifact) => artifact.artifact_id === this._selectedArtifactId);
    if (stillExists) {
      return;
    }
    const previewCandidate =
      this._artifacts.find((artifact) => isAutoPreviewCandidate(artifact))
      || this._artifacts.find((artifact) => artifactPreviewSizeState(artifact) === "within-limit");
    if (!previewCandidate) {
      this._selectedArtifactId = null;
      this._clearArtifactPreview();
      return;
    }
    this._clearArtifactPreview();
    this._selectedArtifactId = previewCandidate.artifact_id;
    this._loadArtifactPreview(this._selectedArtifactId);
  }

  _activeProject() {
    if (this._activeThread) {
      return this._projects.find((project) => project.project_id === this._activeThread.project_id) || null;
    }
    return this._projects.find((project) => project.project_id === this._selectedProjectId) || null;
  }

  _workspaceLabel(value, fallback = "Not selected") {
    if (typeof value !== "string" || !value.trim()) {
      return fallback;
    }
    if (!this._isSupervisorConnection()) {
      return this._isLegacyConnection() ? "External workspace" : fallback;
    }
    const normalized = this._normalizedWorkspacePath(value);
    if (!normalized) {
      return "Private App workspace";
    }
    if (normalized === ".") {
      return "App workspace root";
    }
    return normalized;
  }

  _normalizedWorkspacePath(value) {
    if (typeof value !== "string" || !value.trim()) {
      return null;
    }
    const normalized = value.trim().replaceAll("\\", "/");
    if (normalized === ".") {
      return normalized;
    }
    const segments = normalized.split("/");
    const hasControlCharacter = [...normalized].some((character) => {
      const codePoint = character.codePointAt(0);
      return codePoint < 32 || codePoint === 127;
    });
    if (
      hasControlCharacter ||
      normalized.startsWith("/") ||
      /^[A-Za-z]:/u.test(normalized) ||
      normalized.includes("://") ||
      segments.some((segment) => !segment || segment === "." || segment === "..")
    ) {
      return null;
    }
    return normalized;
  }

  _directProject() {
    return this._projects.find((project) => project.kind === "direct") || null;
  }

  _threadIsPrimaryActive(thread) {
    if (thread.archived_at) {
      return false;
    }
    const project = this._projects.find((item) => item.project_id === thread.project_id) || null;
    return !project?.archived_at;
  }

  _isAssistantThread(thread) {
    return thread?.schedule_eligible === false;
  }

  _threadCanBeDefault(thread) {
    return this._threadIsPrimaryActive(thread) && !this._isAssistantThread(thread);
  }

  _assistantThreads() {
    const query = this._searchQuery.trim().toLowerCase();
    return this._threads.filter((thread) => {
      if (!this._isAssistantThread(thread)) return false;
      if (this._threadMatchesQuery(thread)) return true;
      const project = this._projects.find((item) => item.project_id === thread.project_id);
      return Boolean(query && project && `${project.name} ${project.root_path}`.toLowerCase().includes(query));
    });
  }

  _projectHasOnlyAssistantChats(project) {
    const threads = this._threads.filter((thread) => thread.project_id === project.project_id);
    return threads.length > 0 && threads.every((thread) => this._isAssistantThread(thread));
  }

  _directThreads(includeArchived) {
    return this._threads.filter(
      (thread) =>
        thread.project_kind === "direct" &&
        !this._isAssistantThread(thread) &&
        (includeArchived || !thread.archived_at) &&
        (includeArchived || !this._chatContextMenu.isGrouped(thread)) &&
        this._threadMatchesQuery(thread)
    );
  }

  _projectThreads(projectId, includeArchived) {
    return this._threads.filter(
      (thread) =>
        thread.project_id === projectId &&
        !this._isAssistantThread(thread) &&
        (includeArchived || !thread.archived_at) &&
        (includeArchived || !this._chatContextMenu.isGrouped(thread)) &&
        this._threadMatchesQuery(thread)
    );
  }

  _projectIsVisible(project) {
    if (project.kind === "direct") {
      return false;
    }
    if (project.archived_at) {
      return false;
    }
    return this._projectMatchesQuery(project);
  }

  _projectMatchesQuery(project) {
    if (this._projectHasOnlyAssistantChats(project)) return false;
    const query = this._searchQuery.trim().toLowerCase();
    if (!query) {
      return true;
    }
    const haystack = `${project.name} ${project.root_path}`.toLowerCase();
    if (haystack.includes(query)) {
      return true;
    }
    const includeArchivedThreads = Boolean(project.archived_at);
    return this._threads.some(
      (thread) =>
        thread.project_id === project.project_id &&
        !this._isAssistantThread(thread) &&
        (includeArchivedThreads || !thread.archived_at) &&
        this._threadMatchesQuery(thread)
    );
  }

  _clearSelectionForProject(projectId, { preferProjectId = null } = {}) {
    const selectedThread = this._threads.find((thread) => thread.thread_id === this._selectedThreadId) || null;
    if (selectedThread?.project_id !== projectId && this._selectedProjectId !== projectId) {
      return;
    }
    const replacement =
      this._threads.find(
        (thread) => this._threadCanBeDefault(thread) && (!preferProjectId || thread.project_id === preferProjectId)
      ) ||
      this._threads.find((thread) => this._threadCanBeDefault(thread)) ||
      null;
    const selectionEpoch = this._setSelectedThreadId(replacement?.thread_id || null);
    this._selectedProjectId = replacement?.project_id || preferProjectId || this._directProject()?.project_id || null;
    this._retireThreadInteractionState(this._selectedThreadId);
    if (replacement) {
      this._stopEventSubscription();
      this._activeThread = replacement;
      this._resetEventState();
      this._artifacts = [];
      this._selectedArtifactId = null;
      this._clearArtifactPreview();
      this._forceMessageRebuild = true;
      void this._refreshSelectedThreadAndStartPolling(replacement.thread_id, selectionEpoch);
      return;
    }
    this._stopPolling();
    this._stopEventSubscription();
    this._activeThread = null;
    this._resetEventState();
    this._artifacts = [];
    this._selectedArtifactId = null;
    this._clearArtifactPreview();
    this._forceMessageRebuild = true;
  }

  _threadMatchesQuery(thread) {
    const query = this._searchQuery.trim().toLowerCase();
    if (!query) {
      return true;
    }
    const haystack = `${thread.title} ${thread.workspace_path} ${thread.effective_model} ${thread.effective_thinking_level}`.toLowerCase();
    return haystack.includes(query);
  }

  _limitState() {
    return this._status?.limits || null;
  }

  _accountLabel(account) {
    if (this._authViewModel().signedIn) {
      const plan = normalizePlanType(account?.plan_type);
      return plan === "Unknown" ? "ChatGPT connected" : `ChatGPT ${plan}`;
    }
    return account?.auth_mode && account.auth_mode !== "chatgpt"
      ? "Account needs attention"
      : "ChatGPT not connected";
  }

  _accountTitle(account) {
    if (!this._authViewModel().signedIn) {
      return "Manage ChatGPT sign-in in Home Assistant";
    }
    const plan = normalizePlanType(account?.plan_type);
    return plan === "Unknown" ? "Connected with ChatGPT" : `Connected with the ChatGPT ${plan} plan`;
  }

  _formatPercent(value) {
    if (typeof value !== "number") {
      return "--";
    }
    return `${Math.max(0, Math.min(100, value)).toFixed(0)}%`;
  }

  _formatReset(epochSeconds) {
    if (!epochSeconds) {
      return "unknown";
    }
    try {
      return new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }).format(new Date(epochSeconds * 1000));
    } catch {
      return "unknown";
    }
  }

  _formatCreditExpiry(epochSeconds) {
    try {
      return new Intl.DateTimeFormat(undefined, {
        year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
      }).format(new Date(epochSeconds * 1000));
    } catch {
      return "unknown";
    }
  }

  _formatBytes(value) {
    if (typeof value !== "number" || Number.isNaN(value)) {
      return "";
    }
    if (value < 1024) {
      return `${value} B`;
    }
    const units = ["KB", "MB", "GB"];
    let size = value / 1024;
    let unitIndex = 0;
    while (size >= 1024 && unitIndex < units.length - 1) {
      size /= 1024;
      unitIndex += 1;
    }
    return `${size.toFixed(size >= 10 ? 0 : 1)} ${units[unitIndex]}`;
  }

  _formatDuration(seconds) {
    if (typeof seconds !== "number" || Number.isNaN(seconds)) {
      return "Unknown";
    }
    if (seconds < 60) {
      return `${Math.max(0, Math.round(seconds))}s`;
    }
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) {
      return `${minutes}m`;
    }
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    return `${hours}h ${remainingMinutes}m`;
  }

  _timeAgo(timestamp) {
    if (!timestamp) {
      return "";
    }
    const value = new Date(timestamp).getTime();
    if (Number.isNaN(value)) {
      return "";
    }
    const deltaMinutes = Math.max(0, Math.round((Date.now() - value) / 60000));
    if (deltaMinutes < 1) {
      return "now";
    }
    if (deltaMinutes < 60) {
      return `${deltaMinutes}m`;
    }
    const deltaHours = Math.round(deltaMinutes / 60);
    if (deltaHours < 24) {
      return `${deltaHours}h`;
    }
    const deltaDays = Math.round(deltaHours / 24);
    if (deltaDays < 7) {
      return `${deltaDays}d`;
    }
    const deltaWeeks = Math.round(deltaDays / 7);
    if (deltaWeeks < 5) {
      return `${deltaWeeks}w`;
    }
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(value));
  }

  _modelRecords() {
    const catalogModels = this._status?.model_catalog?.models;
    if (Array.isArray(catalogModels) && catalogModels.length) {
      return catalogModels.filter((model) => typeof model?.model === "string" && model.model);
    }
    const legacyModels = Array.isArray(this._status?.models) && this._status.models.length
      ? this._status.models
      : ["gpt-5.5"];
    return legacyModels.map((model) => ({ model, display_name: model, catalogued: true }));
  }

  _availableModels() {
    return this._modelRecords().map((record) => record.model);
  }

  _defaultModel() {
    return this._status?.model_catalog?.default_model || this._availableModels()[0] || "gpt-5.5";
  }

  _thinkingLevelsForModel(model, selectedValue = null) {
    const record = this._modelRecords().find((item) => item.model === model);
    const structuredCatalog = this._status?.model_catalog;
    let advertised;
    if (Array.isArray(record?.thinking_levels) && record.thinking_levels.length) {
      advertised = record.thinking_levels;
    } else if (structuredCatalog && Array.isArray(structuredCatalog.models)) {
      advertised = selectedValue ? [selectedValue] : ["medium"];
    } else if (Array.isArray(this._status?.thinking_levels) && this._status.thinking_levels.length) {
      advertised = this._status.thinking_levels;
    } else {
      advertised = ["medium"];
    }
    return selectedValue && !advertised.includes(selectedValue)
      ? [selectedValue, ...advertised]
      : advertised;
  }

  _defaultThinkingLevel(model = this._defaultModel()) {
    const record = this._modelRecords().find((item) => item.model === model);
    const supportedLevels = this._thinkingLevelsForModel(model);
    const catalog = this._status?.model_catalog;
    if (
      model === catalog?.default_model &&
      catalog.default_thinking_level &&
      supportedLevels.includes(catalog.default_thinking_level)
    ) {
      return catalog.default_thinking_level;
    }
    if (record?.default_thinking_level && supportedLevels.includes(record.default_thinking_level)) {
      return record.default_thinking_level;
    }
    if (supportedLevels.includes("medium")) {
      return "medium";
    }
    return supportedLevels[0] || "medium";
  }

  _appendModelOptions(select, selectedValue) {
    const records = [...this._modelRecords()];
    if (selectedValue && !records.some((record) => record.model === selectedValue)) {
      records.unshift({
        model: selectedValue,
        display_name: selectedValue,
        catalogued: false,
      });
    }
    for (const record of records) {
      const suffix = record.catalogued === false ? " (configured)" : "";
      this._appendOption(select, record.model, `${record.display_name || record.model}${suffix}`, record.model === selectedValue);
    }
  }

  _appendThinkingOptions(select, selectedValue, model = this._defaultModel()) {
    for (const level of this._thinkingLevelsForModel(model, selectedValue)) {
      this._appendOption(select, level, this._titleCase(level), level === selectedValue);
    }
  }

  _populateThreadThinkingSelect(
    select,
    selectedValue,
    model,
    inheritedValue = null,
    levels = this._thinkingLevelsForModel(model, selectedValue)
  ) {
    select.replaceChildren();
    this._appendOption(
      select,
      "",
      inheritedValue ? `Inherit (${inheritedValue})` : "Inherit default",
      !selectedValue
    );
    for (const level of levels) {
      this._appendOption(select, level, this._titleCase(level), level === selectedValue);
    }
  }

  _appendOption(select, value, label, selected = false) {
    const option = document.createElement("option");
    option.value = String(value ?? "");
    option.textContent = String(label ?? "");
    option.selected = selected;
    select.append(option);
  }

  _titleCase(value) {
    if (String(value).toLowerCase() === "xhigh") {
      return "XHigh";
    }
    return String(value)
      .split("-")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
  }

  _assignError(error, { retryable = null, source = "" } = {}) {
    this._error = this._safeUiError(error);
    this._errorRetryable = retryable === null ? this._isRetryableTransportError(error) : Boolean(retryable);
    this._errorSource = source;
    this._errorRevision += 1;
  }

  _setError(error, options = {}) {
    this._assignError(error, options);
    this._render();
  }

  _canSetBackgroundError(source) {
    return !this._error || this._errorSource === source;
  }

  _isRetryableTransportError(error) {
    if (typeof error?.retryable === "boolean") {
      return error.retryable;
    }
    const candidate = typeof error === "string"
      ? error
      : error?.body?.message
        || error?.body?.error?.message
        || error?.error?.message
        || error?.message
        || "";
    const normalized = String(candidate).trim().toLowerCase();
    return [
      "bridge request failed",
      "bridge event stream failed",
      "bridge connection failed",
      "bridge connection lost",
      "network request failed",
      "network error",
      "connection reset",
      "connection refused",
      "connection timed out",
      "request timed out",
      "fetch failed",
      "failed to fetch",
    ].some((message) => normalized.includes(message));
  }

  _safeUiError(error) {
    const candidate = typeof error === "string"
      ? error
      : error?.body?.message
        || error?.body?.error?.message
        || error?.error?.message
        || error?.message
        || "The Codex request did not complete.";
    const withoutControlCharacters = Array.from(String(candidate), (character) => {
      const code = character.codePointAt(0);
      return code <= 8 || code === 11 || code === 12 || (code >= 14 && code <= 31) || code === 127
        ? " "
        : character;
    }).join("");
    const safe = withoutControlCharacters
      .replace(/https?:\/\/[^\s<>"']+/giu, "[private address]")
      .replace(/(?:[A-Za-z]:\\|\\\\)[^\s<>"']+/gu, "[private path]")
      .replace(/\/(?:data|config|share|addon_configs|home|root|Users)(?:\/[^\s<>"']*)?/gu, "[private path]")
      .replace(/(^|[\s([{:])\/(?!\/)[^\s<>"']+/gu, "$1[private path]")
      .replace(/\b(?:authorization\s*:\s*)?bearer\s+[A-Za-z0-9._~+/-]+=*/giu, "[private credential]")
      .replace(/\b(token|api[_ -]?key|password|secret)\s*[:=]\s*[^\s,;]+/giu, "$1=[private credential]")
      .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu, "[private account]")
      .replace(/\s+/gu, " ")
      .trim();
    return (safe || "The Codex request did not complete.").slice(0, 240);
  }

  _clearError({ source = null } = {}) {
    if (source !== null && this._errorSource !== source) {
      return false;
    }
    const changed = Boolean(this._error);
    this._error = "";
    this._errorRetryable = false;
    this._errorSource = "";
    if (changed) {
      this._errorRevision += 1;
    }
    return changed;
  }

  _textElement(tagName, className, value) {
    const element = document.createElement(tagName);
    if (className) {
      element.className = className;
    }
    element.textContent = String(value ?? "");
    return element;
  }

  _actionButton(className, action, accessibleLabel) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.dataset.action = action;
    if (accessibleLabel) {
      button.title = accessibleLabel;
      button.setAttribute("aria-label", accessibleLabel);
      this._setTooltipTarget(button, accessibleLabel);
    }
    return button;
  }

  _setTooltipTarget(target, label) {
    if (!(target instanceof HTMLElement)) {
      return;
    }
    const text = Array.from(String(label ?? ""), (character) => {
      const code = character.codePointAt(0);
      return code <= 31 || code === 127 ? " " : character;
    }).join("").replace(/\s+/gu, " ").trim().slice(0, 120);
    if (!text) {
      return;
    }
    target.dataset.tooltip = text;
    // The panel provides its own accessible tooltip. A native title adds a
    // second, browser-controlled hover card with different timing and sizing.
    target.removeAttribute("title");
  }

  _showTooltipForTarget(target) {
    if (!this._chatContextMenu.menu.hidden || !this._chatContextMenu.dialog.hidden) {
      this._hideTooltip();
      return;
    }
    // Touch browsers retain focus after a tap, which can strand this floating
    // label over the conversation. Controls still have accessible names.
    if (window.matchMedia?.("(hover: none)").matches) {
      this._hideTooltip();
      return;
    }
    const trigger = target instanceof Element ? target.closest("[data-tooltip]") : null;
    if (!(trigger instanceof HTMLElement) || !this.shadowRoot.contains(trigger)) {
      return;
    }
    // The panel-options label would cover its open menu while the pointer
    // remains on the toggle. Other expanded controls still need their labels.
    if (trigger.id === "app-menu-toggle" && this._appMenuOpen) {
      this._hideTooltip();
      return;
    }
    const text = trigger.dataset.tooltip;
    const layer = this.shadowRoot.getElementById("tooltip-layer");
    if (!text || !layer) {
      return;
    }
    this._hideTooltip();
    this._tooltipTarget = trigger;
    layer.textContent = text;
    layer.hidden = false;
    const descriptions = (trigger.getAttribute("aria-describedby") || "").split(/\s+/u).filter(Boolean);
    if (!descriptions.includes(layer.id)) {
      trigger.setAttribute("aria-describedby", [...descriptions, layer.id].join(" "));
    }

    const rect = trigger.getBoundingClientRect();
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 1024;
    // Explicit intrinsic width avoids shrink-to-fit collapsing a tooltip to
    // a few characters when its trigger is near the right edge. Clamp the
    // whole card, not just its centre, inside the viewport.
    const tooltipWidth = layer.getBoundingClientRect().width;
    const halfWidth = tooltipWidth / 2;
    const left = Math.max(8 + halfWidth, Math.min(viewportWidth - 8 - halfWidth, rect.left + (rect.width / 2)));
    const tooltipHeight = layer.getBoundingClientRect().height;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 768;
    const below = rect.top - tooltipHeight - 8 < 8 && rect.bottom + tooltipHeight + 8 <= viewportHeight - 8;
    const top = Math.max(8, Math.min(viewportHeight - tooltipHeight - 8,
      below ? rect.bottom + 8 : rect.top - tooltipHeight - 8));
    layer.style.left = `${left}px`;
    layer.style.top = `${top}px`;
    layer.style.transform = "translateX(-50%)";
  }

  _hideTooltip() {
    const layer = this.shadowRoot?.getElementById("tooltip-layer");
    if (this._tooltipTarget && layer) {
      const descriptions = (this._tooltipTarget.getAttribute("aria-describedby") || "")
        .split(/\s+/u)
        .filter((value) => value && value !== layer.id);
      if (descriptions.length) {
        this._tooltipTarget.setAttribute("aria-describedby", descriptions.join(" "));
      } else {
        this._tooltipTarget.removeAttribute("aria-describedby");
      }
    }
    this._tooltipTarget = null;
    if (layer) {
      layer.hidden = true;
      layer.textContent = "";
      layer.style.removeProperty("left");
      layer.style.removeProperty("top");
      layer.style.removeProperty("transform");
    }
  }

  _input(className, id, placeholder, value, accessibleLabel = placeholder) {
    const input = document.createElement("input");
    input.className = className;
    input.id = id;
    input.type = "text";
    input.placeholder = placeholder;
    input.value = String(value ?? "");
    input.setAttribute("aria-label", accessibleLabel);
    return input;
  }

  _select(className, id, accessibleLabel) {
    const select = document.createElement("select");
    select.className = className;
    select.id = id;
    if (accessibleLabel) {
      select.setAttribute("aria-label", accessibleLabel);
    }
    return select;
  }

  _setTrustedButtonContent(button, iconMarkup, label = "") {
    button.replaceChildren();
    this._appendTrustedIcon(button, iconMarkup);
    if (label) {
      button.append(this._textElement("span", "", label));
    }
  }

  _sectionTitleLine(chevron, iconMarkup, label) {
    const line = document.createElement("span");
    line.className = "section-title-line";
    if (chevron) {
      this._appendTrustedIcon(line, chevron);
    }
    this._appendTrustedIcon(line, iconMarkup);
    line.append(this._textElement("span", "section-name", label));
    return line;
  }

  _emptyStateNode(title, note) {
    const state = document.createElement("div");
    state.className = "empty-state";
    const body = document.createElement("div");
    body.append(this._textElement("div", "title", title), this._textElement("div", "empty-note", note));
    state.append(body);
    return state;
  }

  _mainEmptyState() {
    const state = document.createElement("div");
    state.className = "empty-state empty-state-main";
    const body = document.createElement("div");
    body.className = "empty-state-body";
    const mark = this._textElement("span", "empty-state-mark", "");
    this._appendTrustedIcon(mark, icons.brand);
    body.append(
      mark,
      this._textElement("div", "empty-state-kicker", "Codex Bridge"),
      this._textElement("div", "title", "Start a new chat"),
      this._textElement("div", "empty-note", "Create a direct chat to work with Codex, or choose a project chat from the workspace rail.")
    );
    const action = this._actionButton("empty-state-cta", "new-direct-chat", "Create a new direct chat");
    this._appendTrustedIcon(action, icons.chat);
    action.append(this._textElement("span", "", "New chat"));
    body.append(action);
    state.append(body);
    return state;
  }

  _projectChatListId(projectId) {
    return `project-chat-list-${encodeURIComponent(String(projectId || "project"))}`;
  }

  _toolbarUtility(label, thread, renderControl) {
    const control = document.createElement("div");
    control.className = "composer-utility";
    control.append(this._textElement("span", "composer-utility-label", label));
    if (!thread) {
      control.append(this._textElement("span", "label-text", "Select a chat."));
      return control;
    }
    const field = document.createElement("span");
    field.className = "composer-select";
    field.append(renderControl());
    this._appendTrustedIcon(field, icons.chevronDown);
    control.append(field);
    return control;
  }

  _appendTrustedIcon(container, iconMarkup) {
    const iconTemplate = document.createElement("template");
    iconTemplate.innerHTML = iconMarkup;
    container.append(iconTemplate.content.cloneNode(true));
  }

  _renderEmptyState(container, title, note) {
    container.replaceChildren(this._emptyStateNode(title, note));
  }

  _renderKeyValueRows(container, rows, rowClassName) {
    const fragment = document.createDocumentFragment();
    for (const [label, value] of rows) {
      const row = document.createElement("div");
      row.className = rowClassName;
      row.append(
        this._textElement("span", "label-text", label),
        this._textElement("span", "row-meta", value)
      );
      fragment.append(row);
    }
    container.replaceChildren(fragment);
  }

}

if (!customElements.get("codex-bridge-panel")) {
  customElements.define("codex-bridge-panel", CodexBridgePanel);
}
