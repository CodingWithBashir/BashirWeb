/**
 * Playwright trace parsing for the offline Trace Viewer.
 *
 * A trace is a ZIP archive (as written by `context.tracing.stop()`) containing:
 * - `trace.trace`  — JSONL event stream (context-options, before/after, events,
 *                    screencast-frame, frame-snapshot, log, input)
 * - `trace.network` — JSONL network event stream (may be empty)
 * - `trace.stacks` — call-site stacks keyed by callId
 * - `screencast/*.jpeg` — recorded page frames
 *
 * This module reads the ZIP with a minimal central-directory reader (no external
 * dependency) and turns the event stream into a structured model the viewer renders.
 */
import { inflateRawSync } from 'node:zlib';
import { readFileSync } from 'node:fs';

/** One screencast frame recorded in the trace. */
export interface TraceFrame {
  index: number;
  timestamp: number;
  file: string;
  width: number;
  height: number;
}

/** A log line emitted during the trace. */
export interface TraceLog {
  time: number;
  callId: string | undefined;
  message: string;
}

/** A matched before/after action pair. */
export interface TraceAction {
  callId: string;
  index: number;
  startTime: number;
  endTime: number;
  duration: number;
  class: string;
  method: string;
  params: Record<string, unknown>;
  result: unknown;
  error: string | undefined;
}

/** A DOM snapshot captured at an action boundary. */
export interface TraceSnapshot {
  time: number;
  phase: 'before' | 'after';
  callId: string;
  frameId: string;
  frameUrl: string;
  isMainFrame: boolean;
}

/** A network event from `trace.network`. */
export interface TraceNetworkEvent {
  time: number;
  type: string;
  url?: string;
  method?: string;
  status?: number;
  [key: string]: unknown;
}

/** The fully parsed trace model. */
export interface TraceModel {
  version: number;
  browserName: string;
  playwrightVersion: string;
  sdkLanguage: string;
  wallTime: number;
  options: Record<string, unknown>;
  actions: TraceAction[];
  logs: TraceLog[];
  frames: TraceFrame[];
  snapshots: TraceSnapshot[];
  network: TraceNetworkEvent[];
  duration: number;
}

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

/** Finds the End-Of-Central-Directory record by scanning backwards. */
function findEocd(buf: Buffer): number {
  // EOCD signature: 0x06054b50. It is within the last 65KB of the file.
  const minPos = Math.max(0, buf.length - 65_557);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw new Error('Not a ZIP file: End-Of-Central-Directory record not found');
}

/** Reads the central directory and returns the entry list. */
function readZipEntries(buf: Buffer): ZipEntry[] {
  const eocd = findEocd(buf);
  const entryCount = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  let pos = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('Corrupt ZIP: bad central directory entry');
    const method = buf.readUInt16LE(pos + 10);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Extracts and inflates a single entry's contents. */
function readZipEntry(buf: Buffer, entry: ZipEntry): Buffer {
  const { localHeaderOffset, method, compressedSize } = entry;
  if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) throw new Error('Corrupt ZIP: bad local file header');
  const nameLen = buf.readUInt16LE(localHeaderOffset + 26);
  const extraLen = buf.readUInt16LE(localHeaderOffset + 28);
  const dataStart = localHeaderOffset + 30 + nameLen + extraLen;
  const raw = buf.subarray(dataStart, dataStart + compressedSize);
  if (method === 0) return Buffer.from(raw); // stored
  if (method === 8) return inflateRawSync(raw); // deflate
  throw new Error(`Unsupported ZIP compression method ${method} for ${entry.name}`);
}

/** Reads a ZIP archive from a file path and returns a name → Buffer map. */
export function readZip(path: string): Map<string, Buffer> {
  const buf = readFileSync(path);
  const entries = readZipEntries(buf);
  const out = new Map<string, Buffer>();
  for (const entry of entries) {
    if (entry.name.endsWith('/')) continue; // directory entry
    out.set(entry.name, readZipEntry(buf, entry));
  }
  return out;
}

/** Parses a JSONL buffer into an array of objects. */
function parseJsonl(buf: Buffer): unknown[] {
  const out: unknown[] = [];
  const text = buf.toString('utf8');
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed));
    } catch {
      // Tolerate a malformed trailing line rather than failing the whole trace.
    }
  }
  return out;
}

interface RawEvent {
  type: string;
  [key: string]: unknown;
}

/**
 * Parses a Playwright trace ZIP into a structured {@link TraceModel}.
 * Throws a descriptive error when the file is not a valid trace archive.
 */
export function parseTrace(path: string): TraceModel {
  const files = readZip(path);
  const traceFile = files.get('trace.trace');
  if (!traceFile) throw new Error(`Not a Playwright trace: "trace.trace" not found in ${path}`);

  const events = parseJsonl(traceFile) as RawEvent[];
  const metaEvent = events.find((e) => e.type === 'context-options');
  const meta = (metaEvent ?? {}) as {
    version?: unknown;
    browserName?: unknown;
    playwrightVersion?: unknown;
    sdkLanguage?: unknown;
    wallTime?: unknown;
    options?: Record<string, unknown>;
  };

  // --- match before/after pairs by callId ---------------------------------
  const pending = new Map<string, RawEvent>();
  const actions: TraceAction[] = [];
  const logs: TraceLog[] = [];
  const frames: TraceFrame[] = [];
  const snapshots: TraceSnapshot[] = [];
  let frameIndex = 0;

  for (const ev of events) {
    switch (ev.type) {
      case 'before': {
        pending.set(String(ev.callId), ev);
        break;
      }
      case 'after': {
        const callId = String(ev.callId);
        const before = pending.get(callId);
        if (before) {
          pending.delete(callId);
          const startTime = Number(before.startTime ?? 0);
          const endTime = Number(ev.endTime ?? startTime);
          actions.push({
            callId,
            index: actions.length,
            startTime,
            endTime,
            duration: Math.max(0, endTime - startTime),
            class: String(before.class ?? ''),
            method: String(before.method ?? ''),
            params: (before.params as Record<string, unknown>) ?? {},
            result: ev.result,
            error: ev.error !== undefined ? String(ev.error) : undefined,
          });
        }
        break;
      }
      case 'log': {
        logs.push({
          time: Number(ev.time ?? 0),
          callId: ev.callId !== undefined ? String(ev.callId) : undefined,
          message: String(ev.message ?? ''),
        });
        break;
      }
      case 'screencast-frame': {
        frames.push({
          index: frameIndex++,
          timestamp: Number(ev.timestamp ?? 0),
          file: String(ev.file ?? ''),
          width: Number(ev.width ?? 0),
          height: Number(ev.height ?? 0),
        });
        break;
      }
      case 'frame-snapshot': {
        const snap = ev.snapshot as
          | { phase?: string; callId?: string; frameId?: string; frameUrl?: string; isMainFrame?: boolean; timestamp?: number }
          | undefined;
        if (snap) {
          snapshots.push({
            time: Number(snap.timestamp ?? 0),
            phase: snap.phase === 'after' ? 'after' : 'before',
            callId: snap.callId ?? '',
            frameId: snap.frameId ?? '',
            frameUrl: snap.frameUrl ?? '',
            isMainFrame: snap.isMainFrame ?? false,
          });
        }
        break;
      }
      default:
        break;
    }
  }

  // --- network events ------------------------------------------------------
  const networkFile = files.get('trace.network');
  const network: TraceNetworkEvent[] = networkFile && networkFile.length > 0
    ? parseJsonl(networkFile).map((e) => e as TraceNetworkEvent)
    : [];

  const duration = actions.length > 0
    ? Math.max(...actions.map((a) => a.endTime))
    : frames.length > 0
      ? Math.max(...frames.map((f) => f.timestamp))
      : 0;

  return {
    version: Number(meta.version ?? 0),
    browserName: String(meta.browserName ?? ''),
    playwrightVersion: String(meta.playwrightVersion ?? ''),
    sdkLanguage: String(meta.sdkLanguage ?? ''),
    wallTime: Number(meta.wallTime ?? 0),
    options: (meta.options as Record<string, unknown>) ?? {},
    actions,
    logs,
    frames,
    snapshots,
    network,
    duration,
  };
}

/** Reads a screencast frame's JPEG bytes from a trace archive. */
export function readFrameImage(tracePath: string, frameFile: string): Buffer {
  const files = readZip(tracePath);
  const data = files.get(frameFile);
  if (!data) throw new Error(`Screencast frame not found in trace: ${frameFile}`);
  return data;
}
