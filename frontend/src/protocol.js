import { sanitizeId } from "./safe-dom.js";

export class ProtocolError extends Error {
  constructor(message, code = "protocol_invalid") {
    super(message);
    this.name = "ProtocolError";
    this.code = code;
  }
}

const EVENT_TYPES = new Set([
  "message.created",
  "message.completed",
  "run.started",
  "run.completed",
  "run.failed",
  "run.cancelled",
  "run.queued",
  "run.dequeued",
  "run.queue_cleared",
  "attachment.added",
  "artifact.added",
  "thread.updated",
  "thread.archived",
  "thread.restored",
  "session.bound",
  "bridge.snapshot_required",
  "bridge.error",
]);

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export function parseEvent(value, { allowUnknownType = true } = {}) {
  if (!isRecord(value)) return null;
  if (!Number.isSafeInteger(value.sequence) || value.sequence <= 0) return null;
  if (typeof value.event_type !== "string" || !value.event_type || value.event_type.length > 120) return null;
  if (!allowUnknownType && !EVENT_TYPES.has(value.event_type)) return null;
  if (!isRecord(value.payload)) return null;
  if (value.event_id !== undefined && (typeof value.event_id !== "string" || !/^[A-Za-z0-9_.:-]{1,200}$/.test(value.event_id))) return null;
  if (value.thread_id !== undefined && (typeof value.thread_id !== "string" || !/^[A-Za-z0-9_.:-]{1,200}$/.test(value.thread_id))) return null;
  return {
    ...value,
    event_id: value.event_id === undefined ? undefined : sanitizeId(value.event_id),
    thread_id: value.thread_id === undefined ? undefined : sanitizeId(value.thread_id),
    event_type: value.event_type,
    sequence: value.sequence,
    payload: { ...value.payload },
  };
}

export function parseEvents(value, options) {
  if (!Array.isArray(value)) return [];
  return normalizeEvents(value.map((item) => parseEvent(item, options)).filter(Boolean));
}

/** Return the cursor to continue from after a snapshot request, or null for any other event. */
export function snapshotCursor(value, current) {
  const isEnvelope = value?.type === "snapshot_required";
  if (!isEnvelope && value?.event_type !== "bridge.snapshot_required") return null;
  const cursor = isEnvelope ? value.cursor : value.sequence;
  const reason = isEnvelope ? value.reason : value.payload?.reason;
  if (!Number.isSafeInteger(cursor) || cursor < 0) return current;
  // A restarted App journal counts from lower cursors, so ours no longer applies.
  return reason === "journal_restarted" ? cursor : Math.max(current, cursor);
}

/** Sort by the trusted cursor and remove duplicate sequence/event IDs. */
export const MAX_RETAINED_EVENTS = 25_000;
export const MAX_STREAMING_MESSAGE_CHARS = 1024 * 1024;

export function normalizeEvents(events, { maxEvents = MAX_RETAINED_EVENTS } = {}) {
  const seenSequences = new Set();
  const seenIds = new Set();
  const valid = [];
  const candidates = [];
  for (const item of Array.isArray(events) ? events : []) {
    const event = item?.sequence ? parseEvent(item) : null;
    if (event) candidates.push(event);
  }
  candidates.sort((left, right) => left.sequence - right.sequence);
  for (const event of candidates) {
    if (seenSequences.has(event.sequence) || (event.event_id && seenIds.has(event.event_id))) continue;
    seenSequences.add(event.sequence);
    if (event.event_id) seenIds.add(event.event_id);
    valid.push(event);
  }
  const limit = Number.isFinite(maxEvents)
    ? Math.max(1, Math.min(MAX_RETAINED_EVENTS, Math.floor(maxEvents)))
    : MAX_RETAINED_EVENTS;
  return valid.slice(-limit);
}

export function parseEnvelope(value) {
  if (!isRecord(value)) return null;
  const type = typeof value.type === "string" ? value.type : "";
  if (!type || type.length > 120) return null;
  return { ...value, type };
}

export function parseIdentifier(value, fallback = "") {
  const raw = String(value ?? "");
  if (/^[A-Za-z0-9_.:-]{1,200}$/.test(raw)) return raw;
  return /^[A-Za-z0-9_.:-]{1,200}$/.test(fallback) ? fallback : null;
}

export { EVENT_TYPES };
