import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as path from 'node:path';

/**
 * Taskbar overlay embedding on Windows (async line-protocol client).
 *
 * A single long-lived native helper process (`taskbar-helper.exe`) owns the Win32
 * parent/owner relationship. All requests are newline-delimited JSON over the
 * helper's stdin/stdout, so the Electron main process never blocks on PowerShell
 * or a synchronous child call. Real state events come from the helper's watcher
 * (Explorer restart, taskbar geometry/DPI change, obstacle re-layout). The client
 * never reports "embedded" optimistically: it mirrors the helper's read-back state.
 */

export type TaskbarEmbedStatus = 'idle' | 'embedding' | 'embedded' | 'failed' | 'detached';

export type TaskbarPositionMode = 'auto' | 'left' | 'right' | 'custom';

export interface TaskbarPlacement {
  mode: TaskbarPositionMode;
  /** 0..1 of the whole movable span (custom only); defaults to 0.5 when omitted. */
  ratio?: number;
  /** integer physical pixels added after ratio (custom only); defaults to 0. */
  offset?: number;
}

export type TaskbarReasonCode = 'no-space' | 'too-thin' | 'invalid-placement';

export interface TaskbarEmbedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TaskbarEmbedState {
  status: TaskbarEmbedStatus;
  reason?: string;
  parentHwnd?: number;
  rect?: TaskbarEmbedRect;
  reasonCode?: TaskbarReasonCode;
  slot?: string;
  placement?: TaskbarPlacement;
  clickThrough?: boolean;
}

export interface AttachOverlayOptions {
  /** Desired overlay width/height in physical pixels (caller pre-scales DIP by display scaleFactor). */
  width: number;
  height: number;
  helperPath?: string;
  /** Minimum size that must fit ALL metrics; never shrink below this, fail instead. */
  minWidth?: number;
  minHeight?: number;
  placement?: TaskbarPlacement;
  /** Native WS_EX_TRANSPARENT hit-test pass-through for the embedded child window. */
  clickThrough?: boolean;
}

export interface TaskbarLayoutResult {
  ok: boolean;
  status: TaskbarEmbedStatus;
  reason?: string;
  reasonCode?: TaskbarReasonCode;
  parentHwnd?: number;
  rect?: TaskbarEmbedRect;
  placement?: TaskbarPlacement;
  slot?: string;
}

export interface AttachOverlayResult extends TaskbarLayoutResult {}

export interface SetTaskbarOverlaySizeResult extends TaskbarLayoutResult {}

export interface TaskbarLayoutPatch {
  width?: number;
  height?: number;
  minWidth?: number;
  minHeight?: number;
  placement?: TaskbarPlacement;
}

export type TaskbarStateListener = (state: TaskbarEmbedState, handle: string) => void;

// ---------------------------------------------------------------------------
// Helper executable location
// ---------------------------------------------------------------------------

function appPathFromElectron(): string | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require('electron') as { app?: { getAppPath?: () => string } };
    if (electron && typeof electron === 'object' && electron.app && typeof electron.app.getAppPath === 'function') {
      return electron.app.getAppPath();
    }
  } catch {
    /* running outside Electron: use paths below */
  }
  return undefined;
}

/**
 * Candidate helper locations, in priority order. Packaged builds put
 * extraResources at <resourcesPath>/taskbar-helper/taskbar-helper.exe (also accept
 * the legacy native/ subdirectory); dev builds use the dotnet publish output.
 */
export function resolveTaskbarHelperPath(): string {
  const envPath = process.env.NETSCOPE_TASKBAR_HELPER;
  if (envPath && envPath.trim()) return path.resolve(envPath.trim());

  const candidates: string[] = [];
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, 'taskbar-helper', 'taskbar-helper.exe'));
    candidates.push(path.join(resourcesPath, 'native', 'taskbar-helper', 'taskbar-helper.exe'));
  }
  const appPath = appPathFromElectron();
  if (appPath) {
    candidates.push(path.join(appPath, 'electron', 'native', 'taskbar-helper', 'publish', 'taskbar-helper.exe'));
    candidates.push(path.join(appPath, 'electron', 'native', 'taskbar-helper', 'bin', 'Release', 'net10.0', 'win-x64', 'taskbar-helper.exe'));
  }
  candidates.push(path.join(__dirname, '..', 'electron', 'native', 'taskbar-helper', 'publish', 'taskbar-helper.exe'));
  candidates.push(path.join(process.cwd(), 'electron', 'native', 'taskbar-helper', 'publish', 'taskbar-helper.exe'));
  candidates.push(path.join(process.cwd(), 'electron', 'native', 'taskbar-helper', 'bin', 'Release', 'net10.0', 'win-x64', 'taskbar-helper.exe'));

  for (const c of candidates) {
    try {
      if (existsSync(c)) return c;
    } catch {
      /* keep looking */
    }
  }
  return candidates[0] ?? path.join(process.cwd(), 'electron', 'native', 'taskbar-helper', 'publish', 'taskbar-helper.exe');
}

// ---------------------------------------------------------------------------
// State cache + subscribers
// ---------------------------------------------------------------------------

const states = new Map<string, TaskbarEmbedState>();
const lastEventSeq = new Map<string, number>();
const listeners = new Set<TaskbarStateListener>();

function sameState(a: TaskbarEmbedState | undefined, b: TaskbarEmbedState): boolean {
  try {
    return !!a && JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function recordState(handleKey: string, state: TaskbarEmbedState, notify: boolean): void {
  const prev = states.get(handleKey);
  states.set(handleKey, state);
  if (!notify || sameState(prev, state)) return;
  for (const cb of Array.from(listeners)) {
    try {
      cb({ ...state }, handleKey);
    } catch {
      /* a listener must not break the embedder */
    }
  }
}

export function onTaskbarState(callback: TaskbarStateListener): () => void {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

export function getTaskbarEmbedState(handle: Buffer | number): TaskbarEmbedState {
  const key = handleToKey(handle);
  if (!key) return { status: 'idle' };
  const s = states.get(key);
  return s ? { ...s } : { status: 'idle' };
}

function handleToKey(handle: Buffer | number): string | null {
  if (typeof handle === 'number') {
    if (!Number.isFinite(handle) || !Number.isInteger(handle) || handle <= 0) return null;
    return String(handle);
  }
  if (Buffer.isBuffer(handle)) {
    try {
      if (handle.length >= 8) return handle.readBigUInt64LE(0).toString();
      if (handle.length >= 4) return String(handle.readUInt32LE(0));
    } catch {
      return null;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Helper line protocol client
// ---------------------------------------------------------------------------

interface HelperReply {
  id: number;
  ok: boolean;
  reason?: string;
  status?: TaskbarEmbedStatus;
  parentHwnd?: number;
  rect?: TaskbarEmbedRect;
  reasonCode?: TaskbarReasonCode;
  slot?: string;
  placement?: TaskbarPlacement;
  clickThrough?: boolean;
}

interface PendingRequest {
  session: HelperSession;
  resolve: (reply: HelperReply) => void;
  timer: NodeJS.Timeout;
}

interface HelperSession {
  child: ChildProcessWithoutNullStreams;
  path: string;
  lineBuf: string;
  stderrTail: string;
  dead: boolean;
  gotReady: boolean;
  ready: Promise<void>;
  resolveReady: () => void;
  rejectReady: (err: Error) => void;
  readyTimer: NodeJS.Timeout | null;
}

const pending = new Map<number, PendingRequest>();
let nextRequestId = 1;
let activeSession: HelperSession | null = null;
let disposeInFlight: Promise<void> | null = null;
let disposing = false;
const REQUEST_TIMEOUT_MS = 10000;

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null;
}

function parseStatus(v: unknown): TaskbarEmbedStatus | undefined {
  return v === 'idle' || v === 'embedding' || v === 'embedded' || v === 'failed' || v === 'detached'
    ? v
    : undefined;
}

function parseNumber(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^\d+$/.test(v)) {
    const n = Number(v);
    if (Number.isSafeInteger(n)) return n;
  }
  return undefined;
}

function parseReasonCode(v: unknown): TaskbarReasonCode | undefined {
  return v === 'no-space' || v === 'too-thin' || v === 'invalid-placement' ? v : undefined;
}

function parsePlacement(v: unknown): TaskbarPlacement | undefined {
  const r = asRecord(v);
  if (!r) return undefined;
  if (r.mode !== 'auto' && r.mode !== 'left' && r.mode !== 'right' && r.mode !== 'custom') return undefined;
  const out: TaskbarPlacement = { mode: r.mode };
  if (typeof r.ratio === 'number' && Number.isFinite(r.ratio)) out.ratio = r.ratio;
  if (typeof r.offset === 'number' && Number.isFinite(r.offset)) out.offset = Math.round(r.offset);
  return out;
}

function parseRect(v: unknown): TaskbarEmbedRect | undefined {
  const r = asRecord(v);
  if (!r) return undefined;
  const x = parseNumber(r.x), y = parseNumber(r.y), width = parseNumber(r.width), height = parseNumber(r.height);
  if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined;
  return { x, y, width, height };
}

function parseState(raw: unknown): TaskbarEmbedState | null {
  const r = asRecord(raw);
  if (!r) return null;
  const status = parseStatus(r.status);
  if (!status) return null;
  const out: TaskbarEmbedState = { status };
  if (typeof r.reason === 'string' && r.reason.length > 0) out.reason = r.reason;
  const reasonCode = parseReasonCode(r.reasonCode);
  if (reasonCode) out.reasonCode = reasonCode;
  const parent = parseNumber(r.parentHwnd);
  if (parent !== undefined) out.parentHwnd = parent;
  const rect = parseRect(r.rect);
  if (rect) out.rect = rect;
  if (typeof r.slot === 'string' && r.slot.length > 0) out.slot = r.slot;
  const placement = parsePlacement(r.placement);
  if (placement) out.placement = placement;
  return out;
}

function parseReply(r: Record<string, unknown>): HelperReply {
  const out: HelperReply = { id: typeof r.id === 'number' ? r.id : 0, ok: r.ok === true };
  if (typeof r.reason === 'string') out.reason = r.reason;
  const st = parseStatus(r.status);
  if (st) out.status = st;
  const reasonCode = parseReasonCode(r.reasonCode);
  if (reasonCode) out.reasonCode = reasonCode;
  const parent = parseNumber(r.parentHwnd);
  if (parent !== undefined) out.parentHwnd = parent;
  const rect = parseRect(r.rect);
  if (rect) out.rect = rect;
  if (typeof r.slot === 'string' && r.slot.length > 0) out.slot = r.slot;
  const placement = parsePlacement(r.placement);
  if (placement) out.placement = placement;
  return out;
}

function stateFromReply(rep: HelperReply): TaskbarEmbedState | null {
  if (!rep.status) return null;
  const out: TaskbarEmbedState = { status: rep.status };
  if (rep.reason) out.reason = rep.reason;
  if (rep.reasonCode) out.reasonCode = rep.reasonCode;
  if (rep.parentHwnd !== undefined) out.parentHwnd = rep.parentHwnd;
  if (rep.rect) out.rect = rep.rect;
  if (rep.slot) out.slot = rep.slot;
  if (rep.placement) out.placement = rep.placement;
  if (typeof rep.clickThrough === 'boolean') out.clickThrough = rep.clickThrough;
  return out;
}

function layoutResultFromReply(reply: HelperReply): TaskbarLayoutResult {
  const out: TaskbarLayoutResult = {
    ok: reply.ok,
    status: reply.status ?? (reply.ok ? 'embedded' : 'failed'),
  };
  if (reply.reason) out.reason = reply.reason;
  if (reply.reasonCode) out.reasonCode = reply.reasonCode;
  if (reply.parentHwnd !== undefined) out.parentHwnd = reply.parentHwnd;
  if (reply.rect) out.rect = reply.rect;
  if (reply.placement) out.placement = reply.placement;
  if (reply.slot) out.slot = reply.slot;
  return out;
}

function handleLine(session: HelperSession, line: string): void {
  const text = line.trim();
  if (!text) return;
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    return;
  }
  const rec = asRecord(obj);
  if (!rec) return;

  if (rec.event === 'ready') {
    if (!session.gotReady) {
      session.gotReady = true;
      if (session.readyTimer) clearTimeout(session.readyTimer);
      session.resolveReady();
    }
    return;
  }
  if (rec.event === 'state') {
    const st = parseState(rec.state);
    const hv = rec.handle;
    const seq = parseNumber(rec.seq);
    if (st && (typeof hv === 'string' || typeof hv === 'number')) {
      const key = String(hv);
      // The helper emits watcher events from a separate timer. Ignore a late
      // line from the previous layout so it cannot roll the main process back
      // to detached/failed after a newer embedded event.
      if (seq !== undefined) {
        const previous = lastEventSeq.get(key) ?? 0;
        if (seq <= previous) return;
        lastEventSeq.set(key, seq);
      }
      recordState(key, st, true);
    }
    return;
  }
  if (typeof rec.id === 'number') {
    const p = pending.get(rec.id);
    if (p && p.session === session) {
      pending.delete(rec.id);
      clearTimeout(p.timer);
      p.resolve(parseReply(rec));
    }
  }
}

function handleSessionEnd(session: HelperSession, reason: string): void {
  if (session.dead) return;
  session.dead = true;
  if (session.readyTimer) clearTimeout(session.readyTimer);
  if (!session.gotReady) session.rejectReady(new Error(reason));
  if (activeSession === session) activeSession = null;

  for (const [id, p] of Array.from(pending.entries())) {
    if (p.session !== session) continue;
    pending.delete(id);
    clearTimeout(p.timer);
    p.resolve({ id, ok: false, reason });
  }

  if (!disposing) {
    for (const [key, st] of Array.from(states.entries())) {
      if (st.status === 'detached') continue;
      recordState(key, { status: 'failed', reason }, true);
    }
  }
}

function createSession(exePath: string): HelperSession {
  const child = spawn(exePath, [], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    detached: false,
  }) as ChildProcessWithoutNullStreams;

  let resolveReady: () => void = () => {};
  let rejectReady: (err: Error) => void = () => {};
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  const session: HelperSession = {
    child,
    path: exePath,
    lineBuf: '',
    stderrTail: '',
    dead: false,
    gotReady: false,
    ready,
    resolveReady,
    rejectReady,
    readyTimer: null,
  };

  session.readyTimer = setTimeout(() => {
    if (!session.gotReady) {
      session.rejectReady(new Error('taskbar helper did not become ready in time'));
      handleSessionEnd(session, 'taskbar helper did not become ready in time');
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
  }, 5000);

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    session.lineBuf += chunk;
    let nl = session.lineBuf.indexOf('\n');
    while (nl >= 0) {
      const line = session.lineBuf.slice(0, nl);
      session.lineBuf = session.lineBuf.slice(nl + 1);
      handleLine(session, line);
      nl = session.lineBuf.indexOf('\n');
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    session.stderrTail = (session.stderrTail + chunk).slice(-2000);
    if (process.env.NETSCOPE_TASKBAR_VERBOSE === '1') process.stderr.write(chunk);
  });
  child.stdin.on('error', () => {
    /* reported through exit/error handlers */
  });
  child.on('error', (err: Error) => handleSessionEnd(session, `taskbar helper spawn error: ${err.message}`));
  child.on('exit', (code: number | null, signal: NodeJS.Signals | null) =>
    handleSessionEnd(session, `taskbar helper exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`),
  );
  return session;
}

async function ensureSession(helperPathOverride?: string): Promise<HelperSession> {
  const exePath = helperPathOverride && helperPathOverride.trim()
    ? path.resolve(helperPathOverride.trim())
    : resolveTaskbarHelperPath();

  if (activeSession && !activeSession.dead) {
    if (path.resolve(activeSession.path).toLowerCase() !== exePath.toLowerCase()) {
      throw new Error(`taskbar helper already running from ${activeSession.path}; call disposeTaskbarEmbedder() first`);
    }
    await activeSession.ready;
    return activeSession;
  }

  if (!existsSync(exePath)) {
    throw new Error(`taskbar helper not found: ${exePath} (run npm run taskbar:build)`);
  }
  // The helper sequence counter is process-local and starts at 1. A restarted
  // helper must be allowed to emit its new sequence range; retaining the old
  // per-HWND high-water marks would discard every post-restart state event.
  lastEventSeq.clear();
  const session = createSession(exePath);
  activeSession = session;
  try {
    await session.ready;
    return session;
  } catch (e) {
    if (activeSession === session) activeSession = null;
    const tail = session.stderrTail.trim();
    throw new Error(`${(e as Error).message}${tail ? ` stderr: ${tail.slice(-300)}` : ''}`);
  }
}

function request(session: HelperSession, payload: Record<string, unknown>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<HelperReply> {
  return new Promise<HelperReply>((resolve) => {
    const id = nextRequestId++;
    const timer = setTimeout(() => {
      if (pending.delete(id)) resolve({ id, ok: false, reason: 'taskbar helper request timed out' });
    }, timeoutMs);
    pending.set(id, { session, resolve, timer });
    try {
      if (session.dead) {
        pending.delete(id);
        clearTimeout(timer);
        resolve({ id, ok: false, reason: 'taskbar helper is not running' });
        return;
      }
      session.child.stdin.write(JSON.stringify({ ...payload, id }) + '\n');
    } catch (e) {
      pending.delete(id);
      clearTimeout(timer);
      resolve({ id, ok: false, reason: `taskbar helper write failed: ${(e as Error).message}` });
    }
  });
}

function reasonOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function attachOverlayToTaskbar(handle: Buffer | number, opts: AttachOverlayOptions): Promise<AttachOverlayResult> {
  const key = handleToKey(handle);
  if (!key) return { ok: false, status: 'failed', reason: 'invalid overlay handle (expected Buffer or positive number)' };
  if (!opts || !Number.isFinite(opts.width) || !Number.isFinite(opts.height) || opts.width <= 0 || opts.height <= 0) {
    return { ok: false, status: 'failed', reason: 'width and height must be positive numbers' };
  }
  try {
    const session = await ensureSession(opts.helperPath);
    const payload: Record<string, unknown> = {
      cmd: 'attach',
      handle: key,
      width: Math.round(opts.width),
      height: Math.round(opts.height),
    };
    if (opts.minWidth !== undefined) payload.minWidth = Math.round(opts.minWidth);
    if (opts.minHeight !== undefined) payload.minHeight = Math.round(opts.minHeight);
    if (opts.placement !== undefined) payload.placement = opts.placement;
    if (opts.clickThrough !== undefined) payload.clickThrough = opts.clickThrough === true;
    const reply = await request(session, payload);
    const state = stateFromReply(reply);
    if (state) recordState(key, state, true);
    const out: AttachOverlayResult = layoutResultFromReply(reply);
    if (!out.ok && !out.reason) out.reason = 'taskbar attach failed';
    return out;
  } catch (e) {
    const reason = reasonOf(e);
    recordState(key, { status: 'failed', reason }, true);
    return { ok: false, status: 'failed', reason };
  }
}

export async function detachOverlayFromTaskbar(handle: Buffer | number): Promise<void> {
  const key = handleToKey(handle);
  if (!key) return;
  try {
    const session = activeSession;
    if (!session || session.dead) {
      recordState(key, { status: 'detached' }, true);
      return;
    }
    const reply = await request(session, { cmd: 'detach', handle: key });
    if (reply.ok) recordState(key, { status: reply.status ?? 'detached' }, true);
    else recordState(key, { status: reply.status ?? 'failed', reason: reply.reason ?? 'taskbar detach failed' }, true);
  } catch (e) {
    recordState(key, { status: 'failed', reason: reasonOf(e) }, true);
  }
}

export async function setTaskbarOverlaySize(
  handle: Buffer | number,
  width: number,
  height: number,
): Promise<SetTaskbarOverlaySizeResult> {
  const key = handleToKey(handle);
  if (!key) return { ok: false, status: 'failed', reason: 'invalid overlay handle (expected Buffer or positive number)' };
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { ok: false, status: 'failed', reason: 'width and height must be positive numbers' };
  }
  try {
    const session = await ensureSession();
    const reply = await request(session, { cmd: 'size', handle: key, width: Math.round(width), height: Math.round(height) });
    const state = stateFromReply(reply);
    if (state) recordState(key, state, true);
    const out: SetTaskbarOverlaySizeResult = layoutResultFromReply(reply);
    if (!out.ok && !out.reason) out.reason = 'taskbar resize failed';
    return out;
  } catch (e) {
    const reason = reasonOf(e);
    recordState(key, { status: 'failed', reason }, true);
    return { ok: false, status: 'failed', reason };
  }
}

async function requestTaskbarLayout(key: string, payload: Record<string, unknown>): Promise<TaskbarLayoutResult> {
  try {
    const session = await ensureSession();
    const reply = await request(session, payload);
    const state = stateFromReply(reply);
    if (state) recordState(key, state, true);
    const out = layoutResultFromReply(reply);
    if (!out.ok && !out.reason) out.reason = 'taskbar layout request failed';
    return out;
  } catch (e) {
    const reason = reasonOf(e);
    recordState(key, { status: 'failed', reason }, true);
    return { ok: false, status: 'failed', reason };
  }
}

export async function setTaskbarOverlayLayout(
  handle: Buffer | number,
  patch: TaskbarLayoutPatch,
): Promise<TaskbarLayoutResult> {
  const key = handleToKey(handle);
  if (!key) return { ok: false, status: 'failed', reason: 'invalid overlay handle (expected Buffer or positive number)' };
  if (!patch || typeof patch !== 'object') {
    return { ok: false, status: 'failed', reason: 'layout patch must be an object', reasonCode: 'invalid-placement' };
  }
  const payload: Record<string, unknown> = { cmd: 'layout', handle: key };
  const numericFields = ['width', 'height', 'minWidth', 'minHeight'] as const;
  for (const name of numericFields) {
    const v = patch[name];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return { ok: false, status: 'failed', reason: `${name} must be a finite number` };
    }
    if ((name === 'width' || name === 'height') && v <= 0) {
      return { ok: false, status: 'failed', reason: `${name} must be positive` };
    }
    if ((name === 'minWidth' || name === 'minHeight') && v < 0) {
      return { ok: false, status: 'failed', reason: `${name} must be non-negative` };
    }
    payload[name] = Math.round(v);
  }
  if (patch.placement !== undefined) {
    if (!patch.placement || typeof patch.placement !== 'object' || typeof patch.placement.mode !== 'string') {
      return { ok: false, status: 'failed', reason: 'invalid taskbar placement', reasonCode: 'invalid-placement' };
    }
    payload.placement = patch.placement;
  }
  return requestTaskbarLayout(key, payload);
}

export async function setTaskbarOverlayPlacement(
  handle: Buffer | number,
  placement: TaskbarPlacement,
): Promise<TaskbarLayoutResult> {
  return setTaskbarOverlayLayout(handle, { placement });
}

/**
 * Use the helper's native WS_EX_TRANSPARENT style for click-through instead of
 * Electron's win.setIgnoreMouseEvents(). On a child window re-parented into the
 * taskbar, Electron's mouse-forwarding hook is unsafe (0xc000041d crash).
 */
export async function setTaskbarOverlayClickThrough(
  handle: Buffer | number,
  enabled: boolean,
): Promise<{ ok: boolean; reason?: string }> {
  const key = handleToKey(handle);
  if (!key) return { ok: false, reason: 'invalid overlay handle (expected Buffer or positive number)' };
  try {
    const session = await ensureSession();
    const reply = await request(session, { cmd: 'clickthrough', handle: key, enabled: enabled === true });
    const state = stateFromReply(reply);
    if (state) recordState(key, { ...state, clickThrough: enabled === true }, false);
    return reply.ok ? { ok: true } : { ok: false, reason: reply.reason ?? 'taskbar clickthrough failed' };
  } catch (e) {
    return { ok: false, reason: reasonOf(e) };
  }
}

export async function beginTaskbarOverlayDrag(
  handle: Buffer | number,
  pointerPhysicalX: number,
): Promise<TaskbarLayoutResult> {
  const key = handleToKey(handle);
  if (!key) return { ok: false, status: 'failed', reason: 'invalid overlay handle (expected Buffer or positive number)' };
  if (!Number.isFinite(pointerPhysicalX)) return { ok: false, status: 'failed', reason: 'pointerPhysicalX must be a finite number', reasonCode: 'invalid-placement' };
  return requestTaskbarLayout(key, { cmd: 'drag', handle: key, action: 'begin', x: Math.round(pointerPhysicalX) });
}

export async function moveTaskbarOverlayDrag(
  handle: Buffer | number,
  pointerPhysicalX: number,
): Promise<TaskbarLayoutResult> {
  const key = handleToKey(handle);
  if (!key) return { ok: false, status: 'failed', reason: 'invalid overlay handle (expected Buffer or positive number)' };
  if (!Number.isFinite(pointerPhysicalX)) return { ok: false, status: 'failed', reason: 'pointerPhysicalX must be a finite number', reasonCode: 'invalid-placement' };
  return requestTaskbarLayout(key, { cmd: 'drag', handle: key, action: 'move', x: Math.round(pointerPhysicalX) });
}

export async function endTaskbarOverlayDrag(handle: Buffer | number, commit: boolean): Promise<TaskbarLayoutResult> {
  const key = handleToKey(handle);
  if (!key) return { ok: false, status: 'failed', reason: 'invalid overlay handle (expected Buffer or positive number)' };
  return requestTaskbarLayout(key, { cmd: 'drag', handle: key, action: 'end', commit: commit === true });
}

function waitForExit(session: HelperSession, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    if (session.dead) {
      resolve();
      return;
    }
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(t);
      resolve();
    };
    const t = setTimeout(finish, ms);
    session.child.once('exit', finish);
  });
}

/**
 * Stop the persistent helper and wait for it to exit. The helper detaches every
 * remaining overlay on exit before terminating (clean shutdown).
 */
export async function disposeTaskbarEmbedder(): Promise<void> {
  if (disposeInFlight) return disposeInFlight;
  disposeInFlight = (async () => {
    const s = activeSession;
    disposing = true;
    try {
      if (!s || s.dead) return;
      await request(s, { cmd: 'quit' }, 1200);
      await waitForExit(s, 1200);
      if (!s.dead) {
        try {
          s.child.kill();
        } catch {
          /* ignore */
        }
        await waitForExit(s, 500);
      }
    } finally {
      if (activeSession === s) activeSession = null;
      for (const [key, st] of Array.from(states.entries())) {
        if (st.status !== 'detached') recordState(key, { status: 'detached' }, true);
      }
      disposing = false;
    }
  })();
  try {
    await disposeInFlight;
  } finally {
    disposeInFlight = null;
  }
}
