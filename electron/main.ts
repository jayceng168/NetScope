import { app, BrowserWindow, dialog, ipcMain, Tray, Menu, nativeImage, shell, screen } from 'electron';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { monitorEventLoopDelay, PerformanceObserver } from 'node:perf_hooks';
import { Session as InspectorSession } from 'node:inspector';
import { AppDatabase, HardwareSummary, RangeQuery, retentionCutoffMinute, resolveRange } from './db';
import { CaptureService } from './capture';
import { ProxySoftwareClient } from './proxy';
import { resolveAppMeta } from './names';
import { TrafficLimitService } from './limits';
import {
  attachOverlayToTaskbar,
  beginTaskbarOverlayDrag,
  detachOverlayFromTaskbar,
  disposeTaskbarEmbedder,
  endTaskbarOverlayDrag,
  moveTaskbarOverlayDrag,
  onTaskbarState,
  setTaskbarOverlayClickThrough,
  setTaskbarOverlayLayout,
  type TaskbarEmbedState,
  type TaskbarLayoutResult,
  type TaskbarPlacement,
} from './taskbar';
import { defaultFloatBounds, type DisplayLike } from './overlay-geometry';
import { getOverlayLayoutConstraints, resolveOverlayLayout } from './overlay-layouts';
import {
  computeFloatBounds,
  computeTaskbarGeometry,
  desiredSize,
  initialHostState,
  nextSavedPosition,
  pickTaskbarDisplay,
  resizeFloatBounds,
  statusFromState,
  type OverlayHostState,
  type OverlayInteraction,
  type OverlayStatus,
  type OverlayTaskbarStatus,
  type OverlayTaskbarPlacement,
} from './overlay-host';
import {
  isOverlayResizeEdge,
  moveRectByDelta,
  OVERLAY_MANUAL_SIZE_MAX,
  OVERLAY_MANUAL_SIZE_MIN,
  resizeRectByEdge,
  type OverlayResizeEdge,
} from './overlay-interaction';

export type OverlayMode = 'float' | 'taskbar';
export type OverlayStyle = 'glass' | 'solid' | 'outline';
export type OverlayDisplayStyle = 'inline' | 'block' | 'stack' | 'osd' | 'matrix' | 'gauge';
export type OverlayTaskbarPosition = 'auto' | 'left' | 'right' | 'custom';
export type OverlayItemKey = 'cpu' | 'mem' | 'gpu' | 'power' | 'traffic' | 'todayTraffic' | 'todayPower';

export interface OverlayUsageColor {
  enabled: boolean;
  low: string;
  mid: string;
  high: string;
  midThreshold: number;
  highThreshold: number;
}

export interface OverlaySettings {
  enabled: boolean;
  mode: OverlayMode;
  x: number | null;
  y: number | null;
  locked: boolean;
  items: OverlayItemKey[];
  color: string;
  style: OverlayStyle;
  displayStyle: OverlayDisplayStyle;
  /** v1.2.0 任务栏位置：自动 / 最左 / 最右 / 自定义（滑杆+偏移）。 */
  taskbarPosition: OverlayTaskbarPosition;
  /** 0..1，仅 taskbarPosition==='custom' 生效。 */
  taskbarRatio: number;
  /** 整数物理 px，仅 custom 生效。 */
  taskbarOffset: number;
  usageColor: OverlayUsageColor;
  bgColor: string;
  bgOpacity: number;
  itemColors: Partial<Record<OverlayItemKey, string>>;
  fontSize: number;
  width: number | null;
  height: number | null;
}

interface Settings {
  retentionDays: number;
  closeToTray: boolean;
  launchAtLogin: boolean;
  countLoopback: boolean;
  cpuTdp: number | null;
  /** 是否读取系统记录（SRUM 网络使用 + 能耗记录）用于回填本软件未记录到的时段 */
  readSystemRecords: boolean;
  /** 静默模式：开机静默启动；关闭窗口同样最小化到系统托盘，后台采集继续 */
  silentMode: boolean;
  /** 桌面悬浮窗：任务栏模式 / 悬浮模式，可自定义显示项与配色 */
  overlay: OverlaySettings;
}

const OVERLAY_ITEM_KEYS: OverlayItemKey[] = ['cpu', 'mem', 'gpu', 'power', 'traffic', 'todayTraffic', 'todayPower'];

const DEFAULT_OVERLAY_SETTINGS: OverlaySettings = {
  enabled: false,
  mode: 'float',
  x: null,
  y: null,
  locked: false,
  items: ['cpu', 'mem', 'gpu', 'power', 'traffic', 'todayTraffic', 'todayPower'],
  color: '#38bdf8',
  style: 'glass',
  displayStyle: 'inline',
  taskbarPosition: 'auto',
  taskbarRatio: 0.5,
  taskbarOffset: 0,
  usageColor: { enabled: false, low: '#22c55e', mid: '#f59e0b', high: '#ef4444', midThreshold: 60, highThreshold: 85 },
  bgColor: '#0f172a',
  bgOpacity: 86,
  itemColors: {},
  fontSize: 13,
  width: null,
  height: null,
};

const DEFAULT_SETTINGS: Settings = {
  retentionDays: 7,
  closeToTray: true,
  launchAtLogin: false,
  countLoopback: false,
  cpuTdp: null,
  readSystemRecords: true,
  silentMode: false,
  overlay: DEFAULT_OVERLAY_SETTINGS,
};

// 允许通过环境变量指定数据目录（便携模式 / 自动化测试），须在 app ready 之前设置
const envUserData = process.env.NETSCOPE_USER_DATA || process.env.VERGESCOPE_USER_DATA;
if (envUserData) {
  try {
    app.setPath('userData', path.resolve(envUserData));
  } catch {
    /* ignore */
  }
}

// 用户自定义数据目录：在默认 userData 目录（%APPDATA%\NetScope）下保留一个引导文件，
// 必须在 app ready 之前读取并 setPath，之后所有数据库 / 设置 / 采集服务日志都会使用新目录。
const DEFAULT_DATA_DIR = path.join(app.getPath('appData'), 'NetScope');
const DATA_LOCATION_FILE = path.join(DEFAULT_DATA_DIR, 'data-location.json');

function readDataLocationFile(): string | null {
  try {
    if (!fs.existsSync(DATA_LOCATION_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(DATA_LOCATION_FILE, 'utf8')) as { dataDir?: unknown };
    if (typeof raw.dataDir !== 'string' || !raw.dataDir.trim()) return null;
    const dir = path.resolve(raw.dataDir.trim());
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return null;
    return dir;
  } catch {
    return null;
  }
}

if (!envUserData) {
  const savedDataDir = readDataLocationFile();
  if (savedDataDir) {
    try {
      app.setPath('userData', savedDataDir);
    } catch {
      /* ignore */
    }
  }
}

function isCustomDataDir(): boolean {
  try {
    return path.resolve(app.getPath('userData')) !== path.resolve(DEFAULT_DATA_DIR);
  } catch {
    return false;
  }
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let db: AppDatabase;
let capture: CaptureService;
let proxyClient: ProxySoftwareClient;
let limitService: TrafficLimitService;
let settings: Settings = { ...DEFAULT_SETTINGS };
let settingsFile = '';
let settingsWritesClosed = false;
let isQuitting = false;
let quittingInProgress = false;
let pruneTimer: NodeJS.Timeout | null = null;
let trayTimer: NodeJS.Timeout | null = null;
const iconCache = new Map<string, string | null>();
let overlayWindow: BrowserWindow | null = null;
let overlayTimer: NodeJS.Timeout | null = null;

function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
}

function loadSettings(): Settings {
  settingsFile = path.join(app.getPath('userData'), 'settings.json');
  try {
    if (fs.existsSync(settingsFile)) {
      const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as Partial<Settings>;
      return normalizeSettings({ ...DEFAULT_SETTINGS, ...raw });
    }
  } catch {
    /* use defaults */
  }
  return { ...DEFAULT_SETTINGS };
}

function normalizeSettings(s: Settings): Settings {
  const retentionDays = Number.isFinite(s.retentionDays) ? Math.round(s.retentionDays) : 7;
  let cpuTdp: number | null = null;
  if (s.cpuTdp != null) {
    const n = Number(s.cpuTdp);
    if (Number.isFinite(n) && n >= 5 && n <= 500) cpuTdp = Math.round(n);
  }
  return {
    retentionDays: Math.max(1, Math.min(36500, retentionDays)),
    closeToTray: Boolean(s.closeToTray),
    launchAtLogin: Boolean(s.launchAtLogin),
    countLoopback: Boolean(s.countLoopback),
    cpuTdp,
    // 系统记录（SRUM）固定读取、只用于回填本软件开始记录之前的时段；显示口径由流量明细的「数据来源」开关切换。
    readSystemRecords: true,
    silentMode: Boolean(s.silentMode),
    overlay: normalizeOverlaySettings(s.overlay),
  };
}

function normalizeOverlaySettings(raw: unknown): OverlaySettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<OverlaySettings>;
  const items = Array.isArray(o.items)
    ? OVERLAY_ITEM_KEYS.filter((k) => o.items!.includes(k))
    : [...OVERLAY_ITEM_KEYS];
  const x = typeof o.x === 'number' && Number.isFinite(o.x) ? Math.round(o.x) : null;
  const y = typeof o.y === 'number' && Number.isFinite(o.y) ? Math.round(o.y) : null;
  const color = typeof o.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(o.color) ? o.color : DEFAULT_OVERLAY_SETTINGS.color;
  const style: OverlayStyle = o.style === 'solid' || o.style === 'outline' ? o.style : 'glass';
  const displayStyle: OverlayDisplayStyle =
    o.displayStyle === 'block' ||
    o.displayStyle === 'stack' ||
    o.displayStyle === 'osd' ||
    o.displayStyle === 'matrix' ||
    o.displayStyle === 'gauge'
      ? o.displayStyle
      : 'inline';
  const taskbarPosition: OverlayTaskbarPosition =
    o.taskbarPosition === 'left' || o.taskbarPosition === 'right' || o.taskbarPosition === 'custom' ? o.taskbarPosition : 'auto';
  const taskbarRatio =
    typeof o.taskbarRatio === 'number' && Number.isFinite(o.taskbarRatio) ? Math.max(0, Math.min(1, o.taskbarRatio)) : 0.5;
  const taskbarOffset =
    typeof o.taskbarOffset === 'number' && Number.isFinite(o.taskbarOffset)
      ? Math.max(-100000, Math.min(100000, Math.round(o.taskbarOffset)))
      : 0;
  const bgColor = typeof o.bgColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(o.bgColor) ? o.bgColor : DEFAULT_OVERLAY_SETTINGS.bgColor;
  const bgOpacity =
    typeof o.bgOpacity === 'number' && Number.isFinite(o.bgOpacity) ? Math.max(0, Math.min(100, Math.round(o.bgOpacity))) : 86;
  const itemColors: Partial<Record<OverlayItemKey, string>> = {};
  if (o.itemColors && typeof o.itemColors === 'object') {
    for (const k of OVERLAY_ITEM_KEYS) {
      const c = (o.itemColors as Partial<Record<OverlayItemKey, string>>)[k];
      if (typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c)) itemColors[k] = c;
    }
  }
  const fontSize =
    typeof o.fontSize === 'number' && Number.isFinite(o.fontSize) ? Math.max(8, Math.min(30, Math.round(o.fontSize))) : 13;
  // v1.2 六布局字号可到 30：推荐外框最大 1824×456。旧上限 1200×200 会把
  // osd 的推荐高 240（以及大字号下的推荐尺寸）截小，manual 值重启后又被压回。
  // 全局硬边界与 studio 设置页、overlay-interaction 的拖动上限同一组常量：宽 60–2400、高 20–600。
  const width = typeof o.width === 'number' && Number.isFinite(o.width)
    ? Math.max(OVERLAY_MANUAL_SIZE_MIN.width, Math.min(OVERLAY_MANUAL_SIZE_MAX.width, Math.round(o.width)))
    : null;
  const height = typeof o.height === 'number' && Number.isFinite(o.height)
    ? Math.max(OVERLAY_MANUAL_SIZE_MIN.height, Math.min(OVERLAY_MANUAL_SIZE_MAX.height, Math.round(o.height)))
    : null;
  const usageRaw = (o.usageColor && typeof o.usageColor === 'object' ? o.usageColor : {}) as Partial<OverlayUsageColor>;
  const hexOr = (v: unknown, fallback: string): string =>
    typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : fallback;
  let midThreshold =
    typeof usageRaw.midThreshold === 'number' && Number.isFinite(usageRaw.midThreshold)
      ? Math.max(1, Math.min(99, Math.round(usageRaw.midThreshold)))
      : 60;
  let highThreshold =
    typeof usageRaw.highThreshold === 'number' && Number.isFinite(usageRaw.highThreshold)
      ? Math.max(2, Math.min(100, Math.round(usageRaw.highThreshold)))
      : 85;
  if (highThreshold <= midThreshold) highThreshold = Math.min(100, midThreshold + 1);
  const usageColor: OverlayUsageColor = {
    enabled: Boolean(usageRaw.enabled),
    low: hexOr(usageRaw.low, '#22c55e'),
    mid: hexOr(usageRaw.mid, '#f59e0b'),
    high: hexOr(usageRaw.high, '#ef4444'),
    midThreshold,
    highThreshold,
  };
  return {
    enabled: Boolean(o.enabled),
    mode: o.mode === 'taskbar' ? 'taskbar' : 'float',
    x,
    y,
    locked: Boolean(o.locked),
    items,
    color,
    style,
    displayStyle,
    taskbarPosition,
    taskbarRatio,
    taskbarOffset,
    usageColor,
    bgColor,
    bgOpacity,
    itemColors,
    fontSize,
    width,
    height,
  };
}

function saveSettings(): void {
  if (!settingsFile || settingsWritesClosed) return;
  const targetFile = settingsFile;
  const snapshot = JSON.stringify(settings, null, 2);
  settingsWriteChain = settingsWriteChain
    .catch(() => undefined)
    .then(async () => {
      try {
        await fs.promises.mkdir(path.dirname(targetFile), { recursive: true });
        await fs.promises.writeFile(targetFile, snapshot, 'utf8');
      } catch {
        /* ignore */
      }
    });
}

async function drainSettingsWrites(): Promise<void> {
  while (true) {
    const pending = settingsWriteChain;
    await pending.catch(() => undefined);
    if (pending === settingsWriteChain) return;
  }
}

function overlayUsesFloatingWindow(): boolean {
  return settings.overlay.mode === 'float' || overlayHost.taskbarStatus === 'failed';
}

let taskbarEditTimer: ReturnType<typeof setTimeout> | null = null;
let taskbarClickThroughSent: { handle: string; value: boolean } | null = null;
let crashWatchdog: ChildProcess | null = null;
let crashHeartbeatTimer: ReturnType<typeof setInterval> | null = null;

function crashGuardFile(): string {
  return path.join(app.getPath('userData'), 'crash-guard.log');
}

function logCrashGuard(message: string): void {
  try {
    fs.appendFileSync(crashGuardFile(), `${new Date().toISOString()} ${message}\n`);
  } catch {
    /* ignore */
  }
}

function crashGuardBootFile(): string {
  return path.join(app.getPath('userData'), 'crash-guard-boots.json');
}

function crashGuardHeartbeatFile(): string {
  return path.join(app.getPath('userData'), 'crash-guard-heartbeat');
}

function touchCrashGuardHeartbeat(): void {
  try {
    fs.writeFileSync(crashGuardHeartbeatFile(), String(Date.now()), 'utf8');
  } catch {
    /* ignore */
  }
}

function recordCrashGuardBoot(): void {
  try {
    const now = Date.now();
    let list: number[] = [];
    try {
      const raw = JSON.parse(fs.readFileSync(crashGuardBootFile(), 'utf8'));
      if (Array.isArray(raw)) list = raw.filter((x): x is number => typeof x === 'number' && now - x < 120000);
    } catch {
      /* first run */
    }
    list.push(now);
    fs.writeFileSync(crashGuardBootFile(), JSON.stringify(list.slice(-20)), 'utf8');
  } catch {
    /* ignore */
  }
}

/**
 * 独立看门狗：主进程异常退出（例如原生崩溃）后 1 秒内重新拉起 NetScope。
 * 正常退出会在 shutdown() 中先 kill 掉这个子进程，所以不会误重启。
 * 只使用 ELECTRON_RUN_AS_NODE 的纯 Node 子进程，不创建任何窗口。
 */
const CRASH_WATCHDOG_SOURCE = [
  "const fs = require('node:fs');",
  "const { spawn } = require('node:child_process');",
  'const pid = Number(process.argv[1]);',
  'const exe = process.argv[2];',
  'const bootFile = process.argv[3];',
  'const heartbeatFile = process.argv[4];',
  'const args = process.argv.slice(5);',
  'let lastWake = Date.now();',
  'let staleCount = 0;',
  'let fired = false;',
  'const spawnNow = () => {',
  '  let recent = [];',
  '  try { recent = JSON.parse(fs.readFileSync(bootFile, "utf8")).filter((x) => Date.now() - x < 120000); } catch {}',
  '  if (recent.length < 5) {',
  '    try {',
  '      const env = Object.assign({}, process.env);',
  '      delete env.ELECTRON_RUN_AS_NODE;',
  '      const c = spawn(exe, args, { detached: true, stdio: "ignore", windowsHide: true, env });',
  '      c.unref();',
  '      try { fs.appendFileSync(bootFile.replace("crash-guard-boots.json", "crash-guard.log"), new Date().toISOString() + " watchdog respawn\\n"); } catch {}',
  '    } catch {}',
  '  }',
  '};',
  'const timer = setInterval(() => {',
  '  if (fired) return;',
  '  const now = Date.now();',
  '  if (now - lastWake > 5000) { lastWake = now; return; }',
  '  lastWake = now;',
  '  let alive = true;',
  '  try { process.kill(pid, 0); } catch { alive = false; }',
  '  let stale = false;',
  '  try { stale = now - fs.statSync(heartbeatFile).mtimeMs > 45000; } catch {}',
  '  if (alive && stale) staleCount += 1; else staleCount = 0;',
  '  if (alive && staleCount < 3) return;',
  '  fired = true;',
  '  clearInterval(timer);',
  '  if (alive) { try { process.kill(pid, "SIGKILL"); } catch {} }',
  '  setTimeout(() => { spawnNow(); process.exit(0); }, 400);',
  '}, 1000);',
].join('\n');

function startCrashWatchdog(): void {
  if (process.env.NETSCOPE_DISABLE_WATCHDOG === '1') return;
  if (crashWatchdog) return;
  try {
    recordCrashGuardBoot();
    touchCrashGuardHeartbeat();
    if (crashHeartbeatTimer) clearInterval(crashHeartbeatTimer);
    crashHeartbeatTimer = setInterval(touchCrashGuardHeartbeat, 2000);
    crashHeartbeatTimer.unref();
    crashWatchdog = spawn(
      process.execPath,
      ['-e', CRASH_WATCHDOG_SOURCE, String(process.pid), process.execPath, crashGuardBootFile(), crashGuardHeartbeatFile(), ...process.argv.slice(1)],
      { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } },
    );
    crashWatchdog.unref();
    crashWatchdog.on('exit', () => { crashWatchdog = null; });
    logCrashGuard('watchdog started');
  } catch (e) {
    crashWatchdog = null;
    logCrashGuard(`watchdog start failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function stopCrashWatchdog(): void {
  if (crashHeartbeatTimer) clearInterval(crashHeartbeatTimer);
  crashHeartbeatTimer = null;
  try {
    if (crashWatchdog) crashWatchdog.kill();
  } catch {
    /* ignore */
  }
  crashWatchdog = null;
  // 正常退出会清掉短时间启动计数，避免正常重启占用“连续崩溃”的额度。
  try {
    fs.rmSync(crashGuardBootFile(), { force: true });
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(crashGuardHeartbeatFile(), { force: true });
  } catch {
    /* ignore */
  }
}

function finishTaskbarEdit(): void {
  if (!taskbarEditTimer) return;
  clearTimeout(taskbarEditTimer);
  taskbarEditTimer = null;
  if (overlayWindow) applyOverlayWindowInteraction(overlayWindow);
}

function allowTaskbarDrag(): boolean {
  const win = overlayWindow;
  if (!win || win.isDestroyed() || !settings.overlay.enabled || settings.overlay.locked ||
      settings.overlay.mode !== 'taskbar' || overlayHost.taskbarStatus !== 'embedded') return false;
  if (taskbarEditTimer) clearTimeout(taskbarEditTimer);
  taskbarEditTimer = setTimeout(() => {
    if (overlayTaskbarGesture || overlayTaskbarGestureStarting) overlayCancelInteractions();
    finishTaskbarEdit();
  }, 15000);
  applyOverlayWindowInteraction(win);
  return true;
}

function applyOverlayWindowInteraction(win: BrowserWindow, floatingLayout = overlayUsesFloatingWindow()): void {
  if (!win || win.isDestroyed()) return;
  if ((floatingLayout || settings.overlay.locked) && taskbarEditTimer) {
    clearTimeout(taskbarEditTimer);
    taskbarEditTimer = null;
  }
  const clickThrough = settings.overlay.locked || (!floatingLayout && !taskbarEditTimer);
  if (floatingLayout) {
    try {
      // Let Windows route both buttons directly to Explorer or the underlying app.
      win.setIgnoreMouseEvents(clickThrough);
    } catch {
      /* ignore transient window teardown */
    }
    return;
  }
  // 不能对已 SetParent 的任务栏子窗口调用 Electron 的 setIgnoreMouseEvents：
  // Chromium 的鼠标转发钩子在这类被重新挂接的窗口上会在 user32 回调里崩溃
  // （0xc000041d，v1.2.2 三次 Application Error）。改用 helper 对该 HWND 设置
  // 原生 WS_EX_TRANSPARENT 样式，命中测试直接穿透到下层应用/任务栏。
  const handle = overlayHost.attachedHandle;
  if (!handle) return;
  if (taskbarClickThroughSent && taskbarClickThroughSent.handle === handle && taskbarClickThroughSent.value === clickThrough) return;
  taskbarClickThroughSent = { handle, value: clickThrough };
  try {
    void setTaskbarOverlayClickThrough(win.getNativeWindowHandle(), clickThrough).then((r) => {
      if (!r.ok && taskbarClickThroughSent && taskbarClickThroughSent.handle === handle && taskbarClickThroughSent.value === clickThrough) {
        taskbarClickThroughSent = null;
      }
    }).catch(() => {
      if (taskbarClickThroughSent && taskbarClickThroughSent.handle === handle) taskbarClickThroughSent = null;
    });
  } catch {
    taskbarClickThroughSent = null;
  }
}

function applyLoginSetting(): void {
  try {
    const baseArgs = app.isPackaged ? [] : [app.getAppPath()];
    app.setLoginItemSettings({
      openAtLogin: settings.launchAtLogin || settings.silentMode,
      path: process.execPath,
      args: settings.silentMode ? [...baseArgs, '--silent'] : baseArgs,
    });
  } catch {
    /* ignore */
  }
}

function resolveRangeFromQuery(q: RangeQuery | undefined) {
  return resolveRange(q ?? { preset: 'today' }, settings.retentionDays);
}

function pruneNow(): number {
  try {
    return db.pruneBefore(retentionCutoffMinute(settings.retentionDays));
  } catch {
    return 0;
  }
}

function assetPath(name: string): string {
  const candidates = [
    path.join(app.getAppPath(), 'build', name),
    path.join(process.resourcesPath, 'build', name),
    path.join(__dirname, '..', 'build', name),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[0];
}

/**
 * 采集服务的 /status 里 network 为 System.Text.Json 默认的 PascalCase（Primary/Adapters…），
 * 渲染层类型是 camelCase；在边界统一归一化，避免两套命名互相污染。
 */
function normalizeNetwork(raw: any): any {
  if (!raw || typeof raw !== 'object') return null;
  const adaptersRaw = Array.isArray(raw.adapters) ? raw.adapters : Array.isArray(raw.Adapters) ? raw.Adapters : [];
  const adapters = adaptersRaw.map((a: any) => ({
    name: String(a?.name ?? a?.Name ?? ''),
    description: String(a?.description ?? a?.Description ?? ''),
    type: String(a?.type ?? a?.Type ?? ''),
    status: String(a?.status ?? a?.Status ?? ''),
    ipv4: Array.isArray(a?.ipv4) ? a.ipv4 : Array.isArray(a?.Ipv4) ? a.Ipv4 : [],
    ipv6: Array.isArray(a?.ipv6) ? a.ipv6 : Array.isArray(a?.Ipv6) ? a.Ipv6 : [],
    gateways: Array.isArray(a?.gateways) ? a.gateways : Array.isArray(a?.Gateways) ? a.Gateways : [],
  }));
  return {
    primary: String(raw.primary ?? raw.Primary ?? ''),
    primaryIpv4: String(raw.primaryIpv4 ?? raw.PrimaryIpv4 ?? ''),
    gateway: String(raw.gateway ?? raw.Gateway ?? ''),
    hasGateway: Boolean(raw.hasGateway ?? raw.HasGateway ?? false),
    adapters,
  };
}

/** 硬件功耗汇总：DB 聚合结果 + 采集服务状态（后端/可用性/电池）。 */
function hardwareSummaryFor(range: ReturnType<typeof resolveRange>): HardwareSummary {
  const summary = db.getHardwareSummary(range, settings.readSystemRecords);
  const hw = capture.status?.hardware;
  if (hw) {
    summary.available = Boolean(hw.available);
    summary.active = Boolean(hw.active);
    summary.backend = hw.backend || '';
    summary.error = hw.error ?? null;
    summary.battery = hw.battery ?? null;
  }
  return summary;
}

function createWindow(): void {
  const iconPath = assetPath('icon.ico');
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 1020,
    minHeight: 680,
    frame: false,
    backgroundColor: '#f3f4f8',
    title: 'NetScope',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  mainWindow.setMenuBarVisibility(false);

  const devUrl = process.env.NETSCOPE_DEV_URL || process.env.VERGE_DEV_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(app.getAppPath(), 'dist', 'index.html'));
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });
  mainWindow.on('maximize', () => mainWindow?.webContents.send('win:maximized', true));
  mainWindow.on('unmaximize', () => mainWindow?.webContents.send('win:maximized', false));
  mainWindow.on('show', () => capture?.setActive(true));
  mainWindow.on('hide', () => {
    capture?.setActive(false);
  });
  mainWindow.on('close', (e) => {
    if (isQuitting) return;
    // 关闭窗口统一最小化到系统托盘（无论是否开启静默后台运行）。
    if (settings.closeToTray || settings.silentMode) {
      e.preventDefault();
      mainWindow?.hide();
    }
  });
  mainWindow.on('closed', () => {
    capture?.setActive(false);
    mainWindow = null;
  });
}

/* ------------------------------------------------------------------ */
/* 桌面悬浮窗（v1.1.3 重构：受管生命周期 + 真实状态）                    */
/* ------------------------------------------------------------------ */

type OverlayRect = { x: number; y: number; width: number; height: number };

let overlayHost: OverlayHostState = initialHostState();
let overlayResizeTimer: NodeJS.Timeout | null = null;
let overlayApplyingBounds = 0;
let overlayEnvInstalled = false;
let overlayTaskbarStateUnsubscribe: (() => void) | null = null;
let overlayDestroyPromise: Promise<void> = Promise.resolve();
let overlayFallbackActive = false;
let overlayRebuildToken = 0;
let overlayLayoutSignature = '';
let overlayTaskbarLayoutSeq = 0;
let overlayTaskbarLayoutChain: Promise<void> = Promise.resolve();
let overlayTaskbarRecoveryTimer: NodeJS.Timeout | null = null;
let overlayInteractionGeneration = 0;

// Settings edits arrive from a debounced editor and can be much more frequent
// than disk writes. Keep the main process event loop free while preserving the
// ordering of snapshots (the last queued snapshot always wins).
let settingsWriteChain: Promise<void> = Promise.resolve();

/* ---------------- v1.2.0 悬浮窗直接操纵（主进程是唯一几何权威） ---------------- */

interface OverlayInteractOutcome {
  ok: boolean;
  error?: string;
  rect: OverlayRect | null;
  status: OverlayStatus;
}

interface OverlayFloatGesture {
  kind: 'resize' | 'move';
  win: BrowserWindow;
  startRect: OverlayRect;
  lastRect: OverlayRect;
  edge: OverlayResizeEdge | null;
  startCursorX: number;
  startCursorY: number;
  timer: NodeJS.Timeout | null;
}

interface OverlayTaskbarGesture {
  win: BrowserWindow;
  handle: Buffer;
  timer: NodeJS.Timeout | null;
  chain: Promise<void>;
  lastPlacement: TaskbarPlacement | null;
  originalPlacement: OverlayTaskbarPlacement | null;
  startPhysicalX: number;
  generation: number;
  ending: boolean;
  cancelRequested: boolean;
}

let overlayFloatGesture: OverlayFloatGesture | null = null;
let overlayTaskbarGesture: OverlayTaskbarGesture | null = null;
let overlayTaskbarGestureStarting = false;
let overlayTaskbarGestureStartingGeneration: number | null = null;

const OVERLAY_INTERACTION_TICK_MS = 16;

function overlayInteractionOutcome(ok: boolean, error?: string): OverlayInteractOutcome {
  const rect = overlayCurrentRect();
  return {
    ok,
    ...(error ? { error } : {}),
    rect: rect ? { ...rect } : null,
    status: currentOverlayStatus(),
  };
}

function overlayCursorPoint(): { x: number; y: number } | null {
  try {
    const p = screen.getCursorScreenPoint();
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    return { x: Math.round(p.x), y: Math.round(p.y) };
  } catch {
    return null;
  }
}

function overlayRequestPoint(req: { screenX?: unknown; screenY?: unknown } | null | undefined): { x: number; y: number } | null {
  if (req && typeof req.screenX === 'number' && Number.isFinite(req.screenX) && typeof req.screenY === 'number' && Number.isFinite(req.screenY)) {
    return { x: Math.round(req.screenX), y: Math.round(req.screenY) };
  }
  return overlayCursorPoint();
}

function overlayWorkAreaForPoint(point: { x: number; y: number }): { area: OverlayRect; scaleFactor: number } {
  try {
    const d = screen.getDisplayNearestPoint(point);
    return { area: { ...d.workArea }, scaleFactor: d.scaleFactor || 1 };
  } catch {
    return { area: overlayPrimaryWorkArea(), scaleFactor: 1 };
  }
}

/** 当前 displayStyle + fontSize 的约束（DIP）；与 renderer overlayLayouts.ts 同值。 */
function overlayLayoutConstraintsNow(): { min: { width: number; height: number }; recommended: { width: number; height: number } } {
  const c = getOverlayLayoutConstraints(
    resolveOverlayLayout(settings.overlay.displayStyle, settings.overlay.mode),
    settings.overlay.fontSize,
    settings.overlay.items.length,
  );
  return {
    min: { width: c.minWidth, height: c.minHeight },
    recommended: { width: c.recommendedWidth, height: c.recommendedHeight },
  };
}

function overlayTaskbarPlacementFromSettings(): OverlayTaskbarPlacement {
  const p = settings.overlay.taskbarPosition;
  if (p === 'left' || p === 'right') return { mode: p };
  if (p === 'custom') return { mode: 'custom', ratio: settings.overlay.taskbarRatio, offset: settings.overlay.taskbarOffset };
  return { mode: 'auto' };
}

function overlayTaskbarPlacementKey(p: OverlayTaskbarPlacement | null | undefined): string {
  if (!p) return '';
  if (p.mode === 'custom') return `custom:${Number(p.ratio ?? 0.5).toFixed(6)}:${Math.round(Number(p.offset ?? 0))}`;
  return p.mode;
}

function overlayTaskbarPhysicalMinSize(): { minWidth: number; minHeight: number } {
  let scale = 1;
  try {
    const d = pickTaskbarDisplay(overlayDisplays()) ?? overlayDisplays()[0];
    if (d && d.scaleFactor && d.scaleFactor > 0) scale = d.scaleFactor;
  } catch {
    /* ignore */
  }
  const c = overlayLayoutConstraintsNow().min;
  return { minWidth: Math.max(1, Math.round(c.width * scale)), minHeight: Math.max(1, Math.round(c.height * scale)) };
}

function overlayTaskbarLayoutPatch(): {
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  placement: OverlayTaskbarPlacement;
} {
  const size = overlayTaskbarPhysicalSize();
  const min = overlayTaskbarPhysicalMinSize();
  return { width: size.width, height: size.height, minWidth: min.minWidth, minHeight: min.minHeight, placement: overlayTaskbarPlacementFromSettings() };
}

function overlayResetFloatGesture(): void {
  const g = overlayFloatGesture;
  if (!g) return;
  if (g.timer) clearInterval(g.timer);
  g.timer = null;
  overlayFloatGesture = null;
}

function overlayStopTaskbarGestureTimer(g: OverlayTaskbarGesture): void {
  if (g.timer) clearInterval(g.timer);
  g.timer = null;
}

/** 取消任何进行中的直接操纵（窗口销毁 / 锁定 / 模式切换时）：不提交，回滚。 */
function overlayCancelInteractions(): void {
  // Invalidate an async taskbar begin request as well as an already-created
  // gesture. The begin call may still be waiting on the helper when the user
  // locks the overlay or switches mode.
  overlayInteractionGeneration++;
  if (overlayFloatGesture) overlayEndFloatGesture(false);
  if (overlayTaskbarGesture) {
    void overlayEndTaskbarGesture(false);
  }
  // Keep the starting guard until its helper request and any rollback settle.
  // Otherwise a new begin can overlap the old HWND drag in the native helper.
  overlayHost.interaction = 'idle';
}

function overlayTickFloatGesture(): void {
  const g = overlayFloatGesture;
  if (!g || !overlayWindow || overlayWindow !== g.win || g.win.isDestroyed()) return;
  if (!settings.overlay.enabled) {
    overlayEndFloatGesture(false);
    return;
  }
  if (settings.overlay.locked) {
    overlayEndFloatGesture(false);
    return;
  }
  const p = overlayCursorPoint();
  if (!p) return;
  const { area, scaleFactor } = overlayWorkAreaForPoint(p);
  const dx = p.x - g.startCursorX;
  const dy = p.y - g.startCursorY;
  let next: OverlayRect;
  if (g.kind === 'resize' && g.edge) {
    next = resizeRectByEdge(g.startRect, g.edge, dx, dy, overlayLayoutConstraintsNow().min, area, OVERLAY_MANUAL_SIZE_MAX);
  } else {
    next = moveRectByDelta(g.startRect, dx, dy, area);
  }
  if (next.x === g.lastRect.x && next.y === g.lastRect.y && next.width === g.lastRect.width && next.height === g.lastRect.height) return;
  g.lastRect = next;
  overlayHost.rect = { ...next };
  overlayHost.scaleFactor = scaleFactor;
  applyFloatBounds(g.win, next);
  pushOverlayStatus();
}

function overlayStartFloatGesture(kind: 'resize' | 'move', req: Record<string, unknown>): OverlayInteractOutcome {
  if (overlayFloatGesture || overlayTaskbarGesture || overlayTaskbarGestureStarting) return overlayInteractionOutcome(false, '另一个拖动正在进行');
  const win = overlayWindow;
  if (!win || win.isDestroyed() || !settings.overlay.enabled) return overlayInteractionOutcome(false, '悬浮窗未显示');
  if (settings.overlay.locked) return overlayInteractionOutcome(false, '已锁定，无法调整');
  if (settings.overlay.mode === 'taskbar' && overlayHost.taskbarStatus !== 'failed') {
    return overlayInteractionOutcome(false, '任务栏模式下不支持桌面边角缩放');
  }
  if (kind === 'resize' && !isOverlayResizeEdge(req.edge)) return overlayInteractionOutcome(false, '无效的缩放手柄');
  const point = overlayRequestPoint(req);
  if (!point) return overlayInteractionOutcome(false, '无法读取光标位置');
  const startRect = win.getBounds();
  if (overlayResizeTimer) {
    clearTimeout(overlayResizeTimer);
    overlayResizeTimer = null;
  }
  const g: OverlayFloatGesture = {
    kind,
    win,
    startRect: { ...startRect },
    lastRect: { ...startRect },
    edge: kind === 'resize' ? (req.edge as OverlayResizeEdge) : null,
    startCursorX: point.x,
    startCursorY: point.y,
    timer: null,
  };
  overlayFloatGesture = g;
  overlayHost.interaction = kind === 'resize' ? 'resizing' : 'moving';
  const wa = overlayWorkAreaForPoint(point);
  overlayHost.scaleFactor = wa.scaleFactor;
  overlayHost.rect = { ...startRect };
  g.timer = setInterval(overlayTickFloatGesture, OVERLAY_INTERACTION_TICK_MS);
  overlayTickFloatGesture();
  pushOverlayStatus();
  return overlayInteractionOutcome(true);
}

function overlayEndFloatGesture(commit: boolean): void {
  const g = overlayFloatGesture;
  if (!g) return;
  if (g.timer) clearInterval(g.timer);
  g.timer = null;
  overlayFloatGesture = null;
  const rect = g.lastRect;
  if (commit && settings.overlay.enabled && !settings.overlay.locked) {
    if (g.kind === 'resize') {
      // 北/西边拖拽会同时改变左上角；原实现只存 width/height，重新启用后
      // x/y 仍为 null，窗口会按默认位置跳回右下角（v12-120-08 实测 878,586→1744,1180）。
      settings = {
        ...settings,
        overlay: { ...settings.overlay, x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      };
      overlayHost.manualSize = true;
    } else {
      settings = { ...settings, overlay: { ...settings.overlay, x: rect.x, y: rect.y } };
    }
    overlayHost.rect = { ...rect };
    saveSettings();
    sendOverlayConfig();
    broadcastSettingsChanged();
  } else {
    try {
      if (!g.win.isDestroyed()) applyFloatBounds(g.win, g.startRect);
    } catch {
      /* ignore */
    }
    overlayHost.rect = { ...g.startRect };
  }
  overlayHost.interaction = 'idle';
  pushOverlayStatus();
  pushOverlayData();
}

function overlayApplyTaskbarLayoutResult(result: TaskbarLayoutResult | null | undefined, win: BrowserWindow): void {
  if (!overlayWindow || overlayWindow.isDestroyed() || overlayWindow !== win) return;
  if (result && result.ok) {
    overlayTaskbarEmbeddedSuccess(result.rect as OverlayRect | undefined, result);
    try {
      const d = screen.getDisplayMatching(win.getBounds());
      overlayHost.scaleFactor = d.scaleFactor || 1;
    } catch {
      /* ignore */
    }
    pushOverlayStatus();
  } else if (result) {
    markOverlayTaskbarFailed(result.reason || overlayTaskbarReasonText(result.reasonCode), win, result.reasonCode);
  }
}

function overlayTaskbarReasonText(code: string | undefined): string {
  if (code === 'no-space') return '任务栏没有足够的可用空间，已回退为可见桌面浮窗';
  if (code === 'too-thin') return '任务栏厚度不足，已回退为可见桌面浮窗';
  if (code === 'invalid-placement') return '任务栏位置无效，已回退为可见桌面浮窗';
  return '任务栏嵌入失败，已回退为可见桌面浮窗';
}

function overlayTaskbarPointerPhysicalX(point: { x: number; y: number }): number {
  try {
    const p = screen.dipToScreenPoint(point);
    if (p && Number.isFinite(p.x)) return Math.round(p.x);
  } catch {
    /* ignore */
  }
  return Math.round(point.x);
}

async function overlayStartTaskbarGesture(req: Record<string, unknown>): Promise<OverlayInteractOutcome> {
  if (overlayFloatGesture || overlayTaskbarGesture || overlayTaskbarGestureStarting) return overlayInteractionOutcome(false, '另一个拖动正在进行');
  const win = overlayWindow;
  if (!win || win.isDestroyed() || !settings.overlay.enabled) return overlayInteractionOutcome(false, '悬浮窗未显示');
  if (settings.overlay.locked) return overlayInteractionOutcome(false, '已锁定，无法调整');
  if (settings.overlay.mode !== 'taskbar' || overlayHost.taskbarStatus !== 'embedded') {
    // 任务栏嵌入失败后已回退成普通桌面窗口：按桌面移动处理（renderer 仍会发 taskbar-drag-*）。
    return overlayStartFloatGesture('move', req);
  }
  if (!taskbarEditTimer) return overlayInteractionOutcome(false, '请先在悬浮窗设置中临时开启拖动');
  const point = overlayRequestPoint(req);
  if (!point) return overlayInteractionOutcome(false, '无法读取光标位置');
  let handle: Buffer;
  try {
    handle = win.getNativeWindowHandle();
  } catch {
    return overlayInteractionOutcome(false, '无法读取窗口句柄');
  }
  const startPhysicalX = overlayTaskbarPointerPhysicalX(point);
  const originalPlacement = overlayTaskbarPlacementFromSettings();
  const generation = ++overlayInteractionGeneration;
  overlayTaskbarGestureStarting = true;
  overlayTaskbarGestureStartingGeneration = generation;
  overlayHost.interaction = 'taskbar-dragging';
  pushOverlayStatus();
  try {
    const result = await beginTaskbarOverlayDrag(handle, startPhysicalX);
    if (
      generation !== overlayInteractionGeneration ||
      settings.overlay.locked ||
      settings.overlay.mode !== 'taskbar' ||
      overlayWindow !== win ||
      win.isDestroyed()
    ) {
      if (result?.ok && overlayTaskbarGestureStartingGeneration === generation && !overlayTaskbarGesture) {
        try {
          await endTaskbarOverlayDrag(handle, false);
        } catch {
          /* helper may already have cancelled the drag */
        }
      }
      if (overlayTaskbarGestureStartingGeneration === generation) {
        overlayTaskbarGestureStarting = false;
        overlayTaskbarGestureStartingGeneration = null;
        if (overlayHost.interaction === 'taskbar-dragging') overlayHost.interaction = 'idle';
      }
      return overlayInteractionOutcome(false, '窗口已关闭');
    }
    if (!result || !result.ok) {
      if (overlayTaskbarGestureStartingGeneration === generation) {
        overlayTaskbarGestureStarting = false;
        overlayTaskbarGestureStartingGeneration = null;
        if (overlayHost.interaction === 'taskbar-dragging') overlayHost.interaction = 'idle';
      }
      markOverlayTaskbarFailed(result?.reason || overlayTaskbarReasonText(result?.reasonCode), win, result?.reasonCode);
      return overlayInteractionOutcome(false, result?.reason || '任务栏拖动开始失败');
    }
    const g: OverlayTaskbarGesture = {
      win,
      handle,
      timer: null,
      chain: Promise.resolve(),
      lastPlacement: (result.placement as TaskbarPlacement | undefined) ?? null,
      originalPlacement,
      startPhysicalX,
      generation,
      ending: false,
      cancelRequested: false,
    };
    overlayTaskbarGesture = g;
    if (overlayTaskbarGestureStartingGeneration === generation) {
      overlayTaskbarGestureStarting = false;
      overlayTaskbarGestureStartingGeneration = null;
    }
    overlayTaskbarEmbeddedSuccess(result.rect as OverlayRect | undefined, result);
    g.timer = setInterval(() => void overlayTickTaskbarGesture(), OVERLAY_INTERACTION_TICK_MS);
    return overlayInteractionOutcome(true);
  } catch (e) {
    if (overlayTaskbarGestureStartingGeneration === generation) {
      overlayTaskbarGestureStarting = false;
      overlayTaskbarGestureStartingGeneration = null;
      if (overlayHost.interaction === 'taskbar-dragging') overlayHost.interaction = 'idle';
    }
    return overlayInteractionOutcome(false, e instanceof Error ? e.message : String(e));
  }
}

function overlayTickTaskbarGesture(): void {
  const g = overlayTaskbarGesture;
  if (!g || g.ending) return;
  if (g.generation !== overlayInteractionGeneration || settings.overlay.locked || settings.overlay.mode !== 'taskbar') {
    void overlayEndTaskbarGesture(false);
    return;
  }
  g.chain = g.chain.then(async () => {
    if (overlayTaskbarGesture !== g || g.ending || g.generation !== overlayInteractionGeneration || settings.overlay.locked) return;
    const point = overlayCursorPoint();
    if (!point) return;
    const physicalX = overlayTaskbarPointerPhysicalX(point);
    try {
      const result = await moveTaskbarOverlayDrag(g.handle, physicalX);
      if (overlayTaskbarGesture !== g || g.generation !== overlayInteractionGeneration || settings.overlay.locked) return;
      if (result && result.ok) {
        g.lastPlacement = (result.placement as TaskbarPlacement | undefined) ?? g.lastPlacement;
        overlayApplyTaskbarLayoutResult(result, g.win);
      } else if (result) {
        if (
          result.status === 'embedded' &&
          (result.reasonCode === 'no-space' || result.reasonCode === 'too-thin' || result.reasonCode === 'invalid-placement')
        ) {
          // The helper keeps the last valid child slot while a pointer is over an
          // unavailable gap. Keep the drag alive so the overlay does not fall back
          // or jump to the other side; the next pointer tick can re-enter the gap.
          markOverlayTaskbarFailed(result.reason || overlayTaskbarReasonText(result.reasonCode), g.win, result.reasonCode);
          return;
        }
        void overlayEndTaskbarGesture(false);
        markOverlayTaskbarFailed(result.reason || overlayTaskbarReasonText(result.reasonCode), g.win, result.reasonCode);
      }
    } catch (e) {
      if (overlayTaskbarGesture !== g || g.generation !== overlayInteractionGeneration || settings.overlay.locked) return;
      void overlayEndTaskbarGesture(false);
      markOverlayTaskbarFailed(e instanceof Error ? e.message : String(e), g.win);
    }
  });
}

function overlayPersistTaskbarPlacement(placement: TaskbarPlacement | null | undefined): void {
  if (!placement) return;
  const ratio = typeof placement.ratio === 'number' && Number.isFinite(placement.ratio) ? Math.max(0, Math.min(1, placement.ratio)) : settings.overlay.taskbarRatio;
  const offset = typeof placement.offset === 'number' && Number.isFinite(placement.offset) ? Math.round(placement.offset) : settings.overlay.taskbarOffset;
  settings = { ...settings, overlay: { ...settings.overlay, taskbarPosition: 'custom', taskbarRatio: ratio, taskbarOffset: offset } };
  saveSettings();
  sendOverlayConfig();
  broadcastSettingsChanged();
}

async function overlayEndTaskbarGesture(commit: boolean): Promise<OverlayInteractOutcome> {
  const g = overlayTaskbarGesture;
  if (!g) return overlayInteractionOutcome(false, '没有进行中的任务栏拖动');
  if (g.ending) {
    if (!commit) g.cancelRequested = true;
    return overlayInteractionOutcome(true);
  }
  g.ending = true;
  finishTaskbarEdit();
  if (!commit) g.cancelRequested = true;
  overlayStopTaskbarGestureTimer(g);
  try {
    await g.chain;
  } catch {
    /* ignore */
  }
  if (overlayTaskbarGesture !== g) return overlayInteractionOutcome(true);
  const canCommitBeforeEnd = (): boolean =>
    commit &&
    !g.cancelRequested &&
    overlayTaskbarGesture === g &&
    g.generation === overlayInteractionGeneration &&
    !settings.overlay.locked &&
    settings.overlay.mode === 'taskbar' &&
    overlayWindow === g.win &&
    !g.win.isDestroyed();
  const commitToHelper = canCommitBeforeEnd();
  let result: TaskbarLayoutResult | null = null;
  try {
    result = await endTaskbarOverlayDrag(g.handle, commitToHelper);
  } catch {
    /* ignore transient helper teardown */
  }
  const stillOwnsGesture = overlayTaskbarGesture === g;
  const shouldCommit =
    commitToHelper &&
    stillOwnsGesture &&
    !g.cancelRequested &&
    g.generation === overlayInteractionGeneration &&
    !settings.overlay.locked &&
    settings.overlay.mode === 'taskbar' &&
    overlayWindow === g.win &&
    !g.win.isDestroyed();
  if (commitToHelper && !shouldCommit && stillOwnsGesture) {
    // Lock/mode/window ownership changed while helper end(commit=true) was in flight.
    // The helper has already stopped dragging, so restore the pre-drag placement explicitly.
    try {
      result = await setTaskbarOverlayLayout(g.handle, { placement: g.originalPlacement ?? { mode: 'auto' } });
    } catch {
      result = null;
    }
  }
  if (!stillOwnsGesture || overlayTaskbarGesture !== g) return overlayInteractionOutcome(true);
  overlayTaskbarGesture = null;
  if (overlayHost.interaction === 'taskbar-dragging') overlayHost.interaction = 'idle';
  const canApplyResult =
    g.generation === overlayInteractionGeneration &&
    settings.overlay.mode === 'taskbar' &&
    overlayWindow === g.win &&
    !g.win.isDestroyed();
  if (result && result.ok && canApplyResult) {
    overlayApplyTaskbarLayoutResult(result, g.win);
  }
  if (shouldCommit) {
    if (result && result.ok) {
      overlayPersistTaskbarPlacement(result.placement ?? g.lastPlacement);
    } else if (result) {
      markOverlayTaskbarFailed(result.reason || overlayTaskbarReasonText(result.reasonCode), g.win, result.reasonCode);
    }
  }
  pushOverlayStatus();
  pushOverlayData();
  return overlayInteractionOutcome(true);
}

function overlayResetAutoSize(): void {
  if (overlayFloatGesture) overlayEndFloatGesture(false);
  if (overlayTaskbarGesture || overlayTaskbarGestureStarting) overlayCancelInteractions();
  // “恢复自动尺寸”回到自动布局的基准位置：清掉手动尺寸以及为手动尺寸保留的锚点。
  settings = { ...settings, overlay: { ...settings.overlay, x: null, y: null, width: null, height: null } };
  overlayHost.contentSize = null;
  overlayHost.manualSize = false;
  saveSettings();
  sendOverlayConfig();
  syncOverlayWindow();
  broadcastSettingsChanged();
}

function overlayResetPosition(): void {
  if (overlayFloatGesture) overlayEndFloatGesture(false);
  settings = {
    ...settings,
    overlay: { ...settings.overlay, x: null, y: null, taskbarPosition: 'auto', taskbarRatio: 0.5, taskbarOffset: 0 },
  };
  saveSettings();
  sendOverlayConfig();
  syncOverlayWindow();
  broadcastSettingsChanged();
}

function overlaySetLocked(locked: boolean): void {
  if (locked) overlayCancelInteractions();
  settings = { ...settings, overlay: { ...settings.overlay, locked } };
  saveSettings();
  sendOverlayConfig();
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    try {
      overlayWindow.setMovable(!locked && overlayUsesFloatingWindow());
    } catch {
      /* ignore */
    }
    applyOverlayWindowInteraction(overlayWindow);
  }
  pushOverlayStatus();
  broadcastSettingsChanged();
}

async function handleOverlayInteract(raw: unknown): Promise<OverlayInteractOutcome> {
  const req = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const type = typeof req.type === 'string' ? req.type : '';
  switch (type) {
    case 'resize-start':
      return overlayStartFloatGesture('resize', req);
    case 'resize-move':
      if (!overlayFloatGesture || overlayFloatGesture.kind !== 'resize') return overlayInteractionOutcome(false, '没有进行中的缩放');
      overlayTickFloatGesture();
      return overlayInteractionOutcome(true);
    case 'resize-end':
      if (!overlayFloatGesture || overlayFloatGesture.kind !== 'resize') return overlayInteractionOutcome(false, '没有进行中的缩放');
      overlayEndFloatGesture(!req.cancel);
      return overlayInteractionOutcome(true);
    case 'move-start':
      return overlayStartFloatGesture('move', req);
    case 'move-move':
      if (!overlayFloatGesture || overlayFloatGesture.kind !== 'move') return overlayInteractionOutcome(false, '没有进行中的移动');
      overlayTickFloatGesture();
      return overlayInteractionOutcome(true);
    case 'move-end':
      if (!overlayFloatGesture || overlayFloatGesture.kind !== 'move') return overlayInteractionOutcome(false, '没有进行中的移动');
      overlayEndFloatGesture(!req.cancel);
      return overlayInteractionOutcome(true);
    case 'taskbar-drag-start':
      return overlayStartTaskbarGesture(req);
    case 'taskbar-drag-move':
      if (overlayTaskbarGesture) {
        overlayTickTaskbarGesture();
        return overlayInteractionOutcome(true);
      }
      if (overlayFloatGesture && overlayFloatGesture.kind === 'move') {
        overlayTickFloatGesture();
        return overlayInteractionOutcome(true);
      }
      return overlayInteractionOutcome(false, '没有进行中的任务栏拖动');
    case 'taskbar-drag-end':
      if (overlayTaskbarGesture) return overlayEndTaskbarGesture(!req.cancel);
      if (overlayFloatGesture && overlayFloatGesture.kind === 'move') {
        overlayEndFloatGesture(!req.cancel);
        return overlayInteractionOutcome(true);
      }
      return overlayInteractionOutcome(false, '没有进行中的任务栏拖动');
    case 'reset-size':
      if (settings.overlay.locked) return overlayInteractionOutcome(false, '已锁定，无法调整');
      overlayResetAutoSize();
      return overlayInteractionOutcome(true);
    case 'reset-position':
      overlayResetPosition();
      return overlayInteractionOutcome(true);
    case 'set-locked':
      overlaySetLocked(Boolean(req.locked));
      return overlayInteractionOutcome(true);
    default:
      return overlayInteractionOutcome(false, '未知的悬浮窗交互操作');
  }
}

function overlayDisplays(): DisplayLike[] {
  try {
    const all = screen.getAllDisplays();
    let primaryId: number | null = null;
    try {
      primaryId = screen.getPrimaryDisplay().id;
    } catch {
      /* ignore */
    }
    const ordered = primaryId === null ? all : [...all.filter((d) => d.id === primaryId), ...all.filter((d) => d.id !== primaryId)];
    return ordered.map((d) => ({
      id: d.id,
      bounds: { ...d.bounds },
      workArea: { ...d.workArea },
      scaleFactor: d.scaleFactor,
    }));
  } catch {
    return [];
  }
}

function overlayPrimaryWorkArea(): OverlayRect {
  try {
    return { ...screen.getPrimaryDisplay().workArea };
  } catch {
    return { x: 0, y: 0, width: 1920, height: 1080 };
  }
}

/** 当前应使用的窗口尺寸：用户手动值 > renderer 实测内容尺寸 > displayStyle fallback。 */
function overlayDesiredSize(): { width: number; height: number } {
  if (settings.overlay.mode === 'taskbar') {
    // 任务栏布局有自己独立的紧凑尺寸契约（470×40 / 470×32）：绝不复用 float 的
    // contentSize 或用户拖出来的 width/height，否则会把横排宽度带进任务栏。
    const c = getOverlayLayoutConstraints('taskbar', settings.overlay.fontSize, settings.overlay.items.length);
    overlayHost.manualSize = false;
    return { width: c.recommendedWidth, height: c.recommendedHeight };
  }
  overlayHost.manualSize = settings.overlay.width !== null || settings.overlay.height !== null;
  return desiredSize(
    overlayHost.contentSize,
    settings.overlay.width,
    settings.overlay.height,
    settings.overlay.displayStyle,
    settings.overlay.mode,
    settings.overlay.fontSize,
    settings.overlay.items.length,
  );
}

function overlayWindowSize(): { width: number; height: number } {
  return overlayDesiredSize();
}

/** 当前窗口矩形（优先真实 getBounds，退回 state）。 */
function overlayCurrentRect(): OverlayRect | null {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    try {
      return overlayWindow.getBounds();
    } catch {
      /* ignore */
    }
  }
  return overlayHost.rect;
}

/** float 模式目标 bounds（含多屏/DPI 推理）。 */
function computeOverlayBounds(): OverlayRect {
  const displays = overlayDisplays();
  const size = overlayDesiredSize();
  try {
    if (settings.overlay.mode === 'taskbar') {
      const g = computeTaskbarGeometry(displays, size);
      if (g) {
        const tr = g.taskbar;
        const w = Math.max(120, Math.min(size.width, Math.max(120, tr.width)));
        const h = Math.max(16, Math.min(size.height, tr.height - 2));
        return { x: tr.x, y: Math.round(tr.y + (tr.height - h) / 2), width: w, height: h };
      }
    }
    return computeFloatBounds({
      mode: 'float',
      displays,
      savedX: settings.overlay.x,
      savedY: settings.overlay.y,
      size,
    });
  } catch {
    return defaultFloatBounds(overlayPrimaryWorkArea(), size);
  }
}

interface OverlaySlowCache {
  at: number;
  fromMinute: number;
  toMinute: number;
  readSystemRecords: boolean;
  trafficTotal: number;
  trafficUp: number;
  trafficDown: number;
  todayPowerWh: number | null;
}
let overlaySlowCache: OverlaySlowCache | null = null;
const OVERLAY_SLOW_TTL_MS = 120000;

function buildOverlayData(): Record<string, unknown> {
  const __t0 = performance.now();
  let trafficTotal = 0;
  let trafficUp = 0;
  let trafficDown = 0;
  let todayPowerWh: number | null = null;
  try {
    const range = resolveRange({ preset: 'today' }, settings.retentionDays);
    const now = Date.now();
    if (
      overlaySlowCache &&
      now - overlaySlowCache.at < OVERLAY_SLOW_TTL_MS &&
      overlaySlowCache.fromMinute === range.fromMinute &&
      overlaySlowCache.toMinute === range.toMinute &&
      overlaySlowCache.readSystemRecords === settings.readSystemRecords
    ) {
      trafficTotal = overlaySlowCache.trafficTotal;
      trafficUp = overlaySlowCache.trafficUp;
      trafficDown = overlaySlowCache.trafficDown;
      todayPowerWh = overlaySlowCache.todayPowerWh;
    } else {
      const t = db.getTrafficSummary(range, 1, settings.readSystemRecords);
      trafficTotal = t.total;
      trafficUp = t.totalUp;
      trafficDown = t.totalDown;
      const hw = hardwareSummaryFor(range);
      let pWh = hw.totalWh;
      if (!(pWh > 0)) {
        try {
          pWh = db.getPowerSummary(range, 1).totalMj / 3600000;
        } catch {
          /* keep 0 */
        }
      }
      todayPowerWh = Number.isFinite(pWh) ? pWh : null;
      overlaySlowCache = {
        at: now,
        fromMinute: range.fromMinute,
        toMinute: range.toMinute,
        readSystemRecords: settings.readSystemRecords,
        trafficTotal,
        trafficUp,
        trafficDown,
        todayPowerWh,
      };
    }
  } catch {
    /* keep defaults */
  }
  const live = capture.getOverlayMetrics();
  const __ms = Math.round((performance.now() - __t0) * 10) / 10;
  if (process.env.NETSCOPE_DEBUG_OVERLAY_TIMING === '1') {
    try {
      fs.appendFileSync(path.join(app.getPath('userData'), 'overlay-timing.log'), `${Date.now()} ${__ms}ms\n`);
    } catch {
      /* ignore */
    }
  }
  return {
    now: Date.now(),
    cpu: live?.cpu ?? null,
    memPercent: live?.memPercent ?? null,
    memUsedGb: live?.memUsedGb ?? null,
    memTotalGb: live?.memTotalGb ?? null,
    gpu: live?.gpu ?? null,
    powerWatts: live?.powerWatts ?? null,
    upRate: live?.upRate ?? 0,
    downRate: live?.downRate ?? 0,
    todayTraffic: trafficTotal,
    todayTrafficUp: trafficUp,
    todayTrafficDown: trafficDown,
    todayPowerWh,
  };
}

function sendOverlayConfig(): void {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    try {
      overlayWindow.webContents.send('overlay:config', settings.overlay);
    } catch {
      /* ignore transient send errors */
    }
  }
}

function pushOverlayData(): void {
  const __pushT0 = performance.now();
  // 拖动期间每秒的多项 DB 查询会阻塞主线程并让拖动抖动：暂停数据刷新，结束后立刻补一帧。
  if (overlayFloatGesture || overlayTaskbarGesture || overlayTaskbarGestureStarting) return;
  const hasOverlay = Boolean(overlayWindow && !overlayWindow.isDestroyed());
  // 主窗口的悬浮窗配置页「实时预览」用同一份真实数据。只有主窗口真正可见时才发：
  // 隐藏/托盘/--silent 时也每秒 build 两次是白白耗 CPU（每份含 3 次 DB 汇总）。
  const hasVisibleMain = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible());
  if (!hasOverlay && !hasVisibleMain) return;
  const payload = buildOverlayData();
  if (hasOverlay) {
    try {
      overlayWindow!.webContents.send('overlay:data', payload);
    } catch {
      /* ignore transient send errors */
    }
  }
  if (hasVisibleMain) {
    try {
      mainWindow!.webContents.send('overlay:data', payload);
    } catch {
      /* ignore */
    }
  }
  if (process.env.NETSCOPE_DEBUG_OVERLAY_TIMING === '1') {
   	try { fs.appendFileSync(path.join(app.getPath('userData'), 'overlay-timing.log'), `${Date.now()} push ${Math.round((performance.now() - __pushT0) * 10) / 10}ms\n`); } catch { /* ignore */ }
  }
}

function startOverlayTicker(): void {
  if (overlayTimer) return;
  // 悬浮窗 1 秒刷新会让 GPU/renderer 持续重绘（实测整机约 1.5%）；2 秒足够“实时”。
  overlayTimer = setInterval(() => pushOverlayData(), 2000);
}

function stopOverlayTicker(): void {
  if (overlayTimer) {
    clearInterval(overlayTimer);
    overlayTimer = null;
  }
}

/** 对外 OverlayStatus（真实状态：不乐观、不假装成功）。 */
function currentOverlayStatus(): OverlayStatus {
  try {
    const r = overlayCurrentRect();
    const d = r ? screen.getDisplayMatching(r) : screen.getPrimaryDisplay();
    if (d && Number.isFinite(d.scaleFactor) && d.scaleFactor > 0) overlayHost.scaleFactor = d.scaleFactor;
  } catch {
    /* ignore */
  }
  return statusFromState(overlayHost, {
    enabled: settings.overlay.enabled,
    mode: settings.overlay.mode,
    locked: settings.overlay.locked,
    x: settings.overlay.x,
    y: settings.overlay.y,
    width: settings.overlay.width,
    height: settings.overlay.height,
  });
}

function pushOverlayStatus(): void {
  const st = currentOverlayStatus();
  for (const win of [overlayWindow, mainWindow]) {
    try {
      if (win && !win.isDestroyed()) win.webContents.send('overlay:status', st);
    } catch {
      /* ignore */
    }
  }
}

/** 把 overlay states 推给 mainWindow 的配置页。 */
function notifyOverlayChanged(): void {
  pushOverlayStatus();
  broadcastSettingsChanged();
}

/** 窗口的 HWND 十进制字符串（与 taskbar helper 的 handle 参数同格式）。 */
function overlayHandleString(win: BrowserWindow): string | null {
  try {
    const buf = win.getNativeWindowHandle();
    if (buf && typeof buf.readBigInt64LE === 'function' && buf.length >= 8) return buf.readBigInt64LE(0).toString();
  } catch {
    /* ignore */
  }
  return null;
}

/** helper 的 rect 是屏幕物理像素，对外 OverlayStatus.rect 统一为 DIP。 */
function overlayDipRect(rect: OverlayRect | null | undefined): OverlayRect | null {
  if (!rect) return null;
  try {
    const d = screen.screenToDipRect(overlayWindow && !overlayWindow.isDestroyed() ? overlayWindow : null, rect);
    return { x: Math.round(d.x), y: Math.round(d.y), width: Math.round(d.width), height: Math.round(d.height) };
  } catch {
    return { ...rect };
  }
}

/** 传给 taskbar helper 的期望尺寸是物理像素（helper 按任务栏窗口的 DPI 计算槽位）。 */
function overlayTaskbarPhysicalSize(size = overlayDesiredSize()): { width: number; height: number } {
  let scale = 1;
  try {
    const displays = overlayDisplays();
    const d = pickTaskbarDisplay(displays) ?? displays[0];
    if (d && d.scaleFactor && d.scaleFactor > 0) scale = d.scaleFactor;
  } catch {
    /* ignore */
  }
  return { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) };
}

function overlayTaskbarSizeKey(size = overlayDesiredSize()): string {
  const p = overlayTaskbarPhysicalSize(size);
  return `${p.width}x${p.height}`;
}

function overlayTaskbarEmbeddedSuccess(
  rectFromHelper?: OverlayRect | null,
  meta?: { slot?: string; reasonCode?: string; placement?: TaskbarPlacement | OverlayTaskbarPlacement | null; parentHwnd?: number },
): void {
  overlayHost.taskbarStatus = 'embedded';
  overlayHost.taskbarReason = null;
  overlayHost.taskbarReasonCode = null;
  if (meta) {
    if (typeof meta.slot === 'string') overlayHost.taskbarSlot = meta.slot;
    if (meta.placement) overlayHost.taskbarPlacement = meta.placement as OverlayTaskbarPlacement;
    if (typeof meta.parentHwnd === 'number' && Number.isFinite(meta.parentHwnd)) overlayHost.taskbarParentHwnd = meta.parentHwnd;
  }
  overlayHost.lastAttachedSize = overlayTaskbarSizeKey();
  const dip = overlayDipRect(rectFromHelper);
  if (dip) {
    overlayHost.embeddedRect = dip;
    overlayHost.rect = dip;
  }
  if (overlayWindow && !overlayWindow.isDestroyed()) applyOverlayWindowInteraction(overlayWindow, false);
}

/**
 * taskbar 嵌入失败时的降级：不再原地 detach 复用已经被 SetParent 过的旧 hwnd
 * （实测解除嵌入后 GetAncestor 仍可能指向 taskbar 子树，setBounds 也回不到桌面）。
 * 改为等 detach 完成后销毁旧窗口，并新建一个真正的普通桌面顶层窗口；
 * 对外状态仍是 failed + 原因（UI 显示），窗口几何/交互按 float 规则。
 */
function fallbackOverlayToFloat(): void {
  const win = overlayWindow;
  if (!win || win.isDestroyed() || settings.overlay.mode !== 'taskbar' || overlayFallbackActive) return;
  const reason = overlayHost.taskbarReason || '任务栏嵌入失败';
  const reasonCode = overlayHost.taskbarReasonCode;
  const placement = overlayHost.taskbarPlacement;
  const contentSize = overlayHost.contentSize;
  const token = ++overlayRebuildToken;
  overlayFallbackActive = true;
  destroyOverlayWindow();
  // destroyOverlayWindow 会清空 host 状态；等待销毁期间仍对外呈现 failed 原因。
  overlayFallbackActive = true;
  overlayHost.taskbarStatus = 'failed';
  overlayHost.taskbarReason = reason;
  overlayHost.taskbarReasonCode = reasonCode;
  overlayHost.taskbarPlacement = placement;
  overlayHost.lastMode = 'taskbar';
  overlayHost.contentSize = contentSize;
  pushOverlayStatus();
  void overlayDestroyPromise.then(() => {
    if (token !== overlayRebuildToken) return;
    overlayFallbackActive = false;
    if (!settings.overlay.enabled || settings.overlay.mode !== 'taskbar') return;
    createOverlayWindow(reason);
  });
}

function markOverlayTaskbarFailed(reason: string | undefined, win: BrowserWindow, reasonCode?: string): void {
  if (!overlayWindow || overlayWindow.isDestroyed() || overlayWindow !== win) return;
  if (settings.overlay.mode !== 'taskbar') return;
  if (
    overlayHost.taskbarStatus === 'embedded' &&
    (reasonCode === 'no-space' || reasonCode === 'too-thin' || reasonCode === 'invalid-placement')
  ) {
    // A transient layout miss must not detach/destroy a still-live embedded
    // window. Keep the last valid slot and let the helper retry in place.
    overlayHost.taskbarReason = reason || '任务栏正在重新布局';
    overlayHost.taskbarReasonCode = reasonCode;
    overlayHost.lastAttachedSize = '';
    pushOverlayStatus();
    return;
  }
  overlayHost.taskbarStatus = 'failed';
  overlayHost.taskbarReason = reason || '任务栏嵌入失败';
  overlayHost.taskbarReasonCode = reasonCode || null;
  overlayHost.lastAttachedSize = '';
  fallbackOverlayToFloat();
  pushOverlayStatus();
}

/** 由 helper 的真实状态事件驱动（可能早于 attach promise resolve）。 */
function applyTaskbarStateEvent(state: TaskbarEmbedState, handle: string): void {
  const win = overlayWindow;
  if (!win || win.isDestroyed()) return;
  if (settings.overlay.mode !== 'taskbar') return;
  const mine = overlayHandleString(win);
  if (!mine || mine !== handle) return;
  if (state.status === 'embedding') {
    overlayHost.taskbarStatus = 'embedding';
    overlayHost.taskbarReason = null;
    overlayHost.taskbarReasonCode = null;
  } else if (state.status === 'embedded') {
    overlayTaskbarEmbeddedSuccess(state.rect as OverlayRect | undefined, state);
  } else if (state.status === 'failed') {
    markOverlayTaskbarFailed(state.reason || '任务栏嵌入失败', win, state.reasonCode);
  } else if (state.status === 'detached') {
    // 失败已进入桌面浮窗降级：保留 failed 状态与原因，不被后续 detached/idle 冲掉。
    if (overlayHost.taskbarStatus !== 'failed') {
      overlayHost.taskbarStatus = 'detached';
      overlayHost.taskbarReason = null;
    }
  } else if (state.status === 'idle') {
    if (overlayHost.taskbarStatus !== 'embedded' && overlayHost.taskbarStatus !== 'failed') overlayHost.taskbarStatus = 'idle';
  }
  pushOverlayStatus();
}

/** 订阅 helper 的真实状态迁移（全局只装一次）。 */
function installOverlayEnvironmentListeners(): void {
  if (overlayEnvInstalled) return;
  overlayEnvInstalled = true;
  try {
    screen.on('display-added', overlayOnDisplayMetricsChanged);
    screen.on('display-removed', overlayOnDisplayMetricsChanged);
    screen.on('display-metrics-changed', overlayOnDisplayMetricsChanged);
  } catch {
    /* ignore */
  }
  try {
    overlayTaskbarStateUnsubscribe = onTaskbarState((state, handle) => applyTaskbarStateEvent(state, handle));
  } catch {
    overlayTaskbarStateUnsubscribe = null;
  }
}

function attachOverlayTaskbar(win: BrowserWindow, seq: number): void {
  // 新的 attach 让此前在途的尺寸/位置重排结果失效，避免旧响应写回到新窗口。
  overlayTaskbarLayoutSeq++;
  let handle: Buffer;
  try {
    handle = win.getNativeWindowHandle();
  } catch (e) {
    markOverlayTaskbarFailed(`读取窗口句柄失败：${e instanceof Error ? e.message : String(e)}`, win);
    return;
  }
  const hstr = overlayHandleString(win);
  if (!hstr) {
    markOverlayTaskbarFailed('无法读取窗口句柄', win);
    return;
  }
  overlayHost.attachedHandle = hstr;
  taskbarClickThroughSent = null;
  overlayHost.taskbarStatus = 'embedding';
  overlayHost.taskbarReason = null;
  overlayHost.taskbarReasonCode = null;
  overlayFallbackActive = false;
  pushOverlayStatus();

  const requestKey = overlayTaskbarSizeKey();
  let p: Promise<TaskbarLayoutResult & { parentHwnd?: number }>;
  try {
    p = attachOverlayToTaskbar(handle, overlayTaskbarLayoutPatch()) as Promise<TaskbarLayoutResult & { parentHwnd?: number }>;
  } catch (e) {
    p = Promise.resolve({ ok: false, status: 'failed' as OverlayTaskbarStatus, reason: e instanceof Error ? e.message : String(e) });
  }
  void p
    .then((r) => {
      // stale 回调：窗口已重建 / 模式已切换
      if (seq !== overlayHost.attachSeq) return;
      if (!overlayWindow || overlayWindow.isDestroyed() || overlayWindow !== win) return;
      if (settings.overlay.mode !== 'taskbar') return;
      if (r && r.ok) {
        overlayTaskbarEmbeddedSuccess(r.rect as OverlayRect | undefined, r);
        overlayHost.lastAttachedSize = requestKey;
        if (overlayTaskbarSizeKey() !== requestKey) applyTaskbarEmbeddedSize(win);
      } else {
        markOverlayTaskbarFailed(r?.reason, win, r?.reasonCode);
      }
      pushOverlayStatus();
    })
    .catch((e) => {
      if (seq !== overlayHost.attachSeq) return;
      markOverlayTaskbarFailed(e instanceof Error ? e.message : String(e), win);
    });
}

/** 已 embedded 后，内容尺寸/任务栏位置变化 → 让 helper 重排（物理像素）；失败按失败回退。
 *  helper 的请求可能并发且响应不保证先后：用单调序号 + 串行链，只有最后一次请求的结果
 *  能写回 host，避免旧响应把新拖动/滑杆的位置覆盖回去（位置回弹）。 */
function applyTaskbarEmbeddedSize(win: BrowserWindow): void {
  if (!overlayWindow || overlayWindow.isDestroyed() || overlayWindow !== win) return;
  const key = overlayTaskbarSizeKey();
  const desiredPlacement = overlayTaskbarPlacementFromSettings();
  const placementChanged = overlayTaskbarPlacementKey(overlayHost.taskbarPlacement) !== overlayTaskbarPlacementKey(desiredPlacement);
  if (overlayHost.lastAttachedSize === key && !placementChanged) return;
  const patch = overlayTaskbarLayoutPatch();
  overlayHost.lastAttachedSize = key;
  const seq = ++overlayTaskbarLayoutSeq;
  overlayTaskbarLayoutChain = overlayTaskbarLayoutChain
    .then(async () => {
      if (seq !== overlayTaskbarLayoutSeq) return;
      if (!overlayWindow || overlayWindow.isDestroyed() || overlayWindow !== win) return;
      if (settings.overlay.mode !== 'taskbar') return;
      try {
        const r = await setTaskbarOverlayLayout(win.getNativeWindowHandle(), patch);
        if (seq !== overlayTaskbarLayoutSeq) return;
        if (!overlayWindow || overlayWindow.isDestroyed() || overlayWindow !== win) return;
        if (settings.overlay.mode !== 'taskbar') return;
        if (r && r.ok) {
          overlayTaskbarEmbeddedSuccess(r.rect as OverlayRect | undefined, r);
        } else {
          markOverlayTaskbarFailed(r?.reason || overlayTaskbarReasonText(r?.reasonCode) || '任务栏尺寸调整失败', win, r?.reasonCode);
        }
        pushOverlayStatus();
      } catch (e) {
        if (seq !== overlayTaskbarLayoutSeq) return;
        markOverlayTaskbarFailed(e instanceof Error ? e.message : String(e), win);
      }
    })
    .catch(() => undefined);
}

/** 把 taskbar 模式的窗口 detach 回普通浮窗（等 native 完成或超时，不阻塞事件循环）。 */
function detachOverlayTaskbarQuietly(win: BrowserWindow): Promise<void> {
  try {
    const h = win.getNativeWindowHandle();
    return Promise.race([
      Promise.resolve(detachOverlayFromTaskbar(h)).catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 2000)),
    ]);
  } catch {
    return Promise.resolve();
  }
}

/** taskbar→float：等 detach 后销毁被嵌过的旧窗口，重建全新 hwnd 的普通桌面窗口。 */
function rebuildOverlayWindowAsFloat(): void {
  const win = overlayWindow;
  if (!win || win.isDestroyed() || settings.overlay.mode !== 'float') return;
  const contentSize = overlayHost.contentSize;
  const token = ++overlayRebuildToken;
  destroyOverlayWindow();
  overlayHost.contentSize = contentSize;
  pushOverlayStatus();
  void overlayDestroyPromise.then(() => {
    if (token !== overlayRebuildToken) return;
    if (!settings.overlay.enabled || settings.overlay.mode !== 'float') return;
    createOverlayWindow();
  });
}

/** 防止 'moved' / setBounds 回环：设置 bounds 时静默。 */
function applyFloatBounds(win: BrowserWindow, b: OverlayRect): void {
  overlayApplyingBounds++;
  try {
    const cur = win.getBounds();
    if (cur.x !== b.x || cur.y !== b.y || cur.width !== b.width || cur.height !== b.height) {
      win.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
    }
    overlayHost.rect = { ...b };
  } catch {
    /* ignore */
  } finally {
    setTimeout(() => {
      overlayApplyingBounds = Math.max(0, overlayApplyingBounds - 1);
    }, 200);
  }
}

function destroyOverlayWindow(): void {
  finishTaskbarEdit();
  stopOverlayTicker();
  if (overlayTaskbarRecoveryTimer) {
    clearTimeout(overlayTaskbarRecoveryTimer);
    overlayTaskbarRecoveryTimer = null;
  }
  overlayCancelInteractions();
  if (overlayResizeTimer) {
    clearTimeout(overlayResizeTimer);
    overlayResizeTimer = null;
  }
  overlayHost.attachSeq++;
  overlayTaskbarLayoutSeq++;
  const win = overlayWindow;
  overlayWindow = null;
  overlayHost.windowAlive = false;
  overlayHost.phase = 'disabled';
  overlayHost.taskbarStatus = 'idle';
  overlayHost.taskbarReason = null;
  overlayHost.taskbarReasonCode = null;
  overlayHost.taskbarSlot = null;
  overlayHost.taskbarPlacement = null;
  overlayHost.taskbarParentHwnd = null;
  overlayHost.interaction = 'idle';
  overlayHost.minSize = null;
  overlayHost.recommendedSize = null;
  overlayHost.embeddedRect = null;
  overlayHost.attachedHandle = null;
  taskbarClickThroughSent = null;
  overlayHost.rect = null;
  overlayHost.contentSize = null;
  overlayHost.lastMode = null;
  overlayHost.lastAttachedSize = '';
  overlayFallbackActive = false;
  if (win && !win.isDestroyed()) {
    // 先 detach（最多等 2s）再 destroy，避免留下 taskbar 子窗口残片。
    overlayDestroyPromise = detachOverlayTaskbarQuietly(win).then(() => {
      try {
        if (!win.isDestroyed()) win.destroy();
      } catch {
        /* ignore */
      }
    });
  } else {
    overlayDestroyPromise = Promise.resolve();
  }
}

function broadcastSettingsChanged(): void {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app:settings-changed', settings);
  } catch {
    /* ignore */
  }
}

/** 针对当前 settings 重新同步悬浮窗窗口（唯一入口）。 */
function syncOverlayWindow(): void {
  if (overlayFloatGesture || overlayTaskbarGesture || overlayTaskbarGestureStarting) overlayCancelInteractions();
  // 布局/字号/模式变化后旧的“内容自然尺寸”不再可信：清掉让 recommended 尺寸接管，
  // 等 renderer 重新测量后（reportOverlaySize）再按新布局收敛，避免尺寸被上一套布局撑住。
  const layoutSignature = `${settings.overlay.displayStyle}|${settings.overlay.mode}|${settings.overlay.fontSize}`;
  if (overlayLayoutSignature !== layoutSignature) {
    overlayLayoutSignature = layoutSignature;
    overlayHost.contentSize = null;
    overlayHost.minSize = null;
    overlayHost.recommendedSize = null;
  }
  // “活动”只代表主窗口正在前台被看：悬浮窗只是读数的轻量消费者，不应把整套
  // 1 秒级全量采样（CPU 枚举 / LHM 传感器）一直留在 active。主窗口隐藏时走
  // capture.ts 的降频路径，由悬浮窗 ticker 单独刷新。
  capture?.setActive(Boolean(mainWindow && mainWindow.isVisible()));
  if (!settings.overlay.enabled) {
    if (overlayWindow) destroyOverlayWindow();
    pushOverlayStatus();
    return;
  }
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    createOverlayWindow();
    return;
  }
  reconcileOverlayWindow();
  sendOverlayConfig();
  pushOverlayData();
  startOverlayTicker();
}

/** 已有窗口时：根据当前 settings（mode/locked/size）同步窗口状态。 */
function reconcileOverlayWindow(): void {
  const win = overlayWindow;
  if (!win || win.isDestroyed()) return;
  const mode = settings.overlay.mode;
  const drift = overlayHost.lastMode !== null && overlayHost.lastMode !== mode;

  if (mode === 'taskbar') {
    if (overlayHost.taskbarStatus === 'failed' && !drift) {
      // 已回退为新建的桌面浮窗：状态与原因保留给 UI，不再重复重建/重撞任务栏。
      try {
        win.setMovable(!settings.overlay.locked);
      } catch {
        /* ignore transient window teardown */
      }
      applyOverlayWindowInteraction(win, true);
      overlayHost.lastMode = mode;
      pushOverlayStatus();
      return;
    }
    applyOverlayWindowInteraction(win);
    if (overlayHost.lastMode !== mode || drift) {
      try {
        win.setMovable(false);
        win.setAlwaysOnTop(false);
      } catch {
        /* ignore */
      }
    }
    if (overlayHost.taskbarStatus === 'idle' || overlayHost.taskbarStatus === 'detached' || drift || (overlayHost.taskbarStatus === 'failed' && drift)) {
      overlayHost.attachSeq++;
      attachOverlayTaskbar(win, overlayHost.attachSeq);
    } else if (
      overlayHost.taskbarStatus === 'embedded' &&
      (overlayHost.lastAttachedSize !== overlayTaskbarSizeKey() ||
        overlayTaskbarPlacementKey(overlayHost.taskbarPlacement) !== overlayTaskbarPlacementKey(overlayTaskbarPlacementFromSettings()))
    ) {
      applyTaskbarEmbeddedSize(win);
    }
  } else {
    // float 模式
    if (overlayHost.taskbarStatus === 'embedded' || overlayHost.taskbarStatus === 'embedding') {
      overlayHost.attachSeq++;
      // 不复用被 SetParent 过的旧 hwnd：销毁后重建普通桌面窗口。
      rebuildOverlayWindowAsFloat();
      return;
    } else {
      if (overlayHost.taskbarStatus === 'failed') {
        overlayHost.taskbarStatus = 'detached';
        overlayHost.taskbarReason = null;
        overlayHost.lastAttachedSize = '';
      }
      try {
        win.setMovable(!settings.overlay.locked);
        win.setAlwaysOnTop(true, 'screen-saver');
      } catch {
        /* ignore */
      }
      applyOverlayWindowInteraction(win);
      const b = computeFloatBounds({
        mode: 'float',
        displays: overlayDisplays(),
        savedX: settings.overlay.x,
        savedY: settings.overlay.y,
        size: overlayDesiredSize(),
      });
      applyFloatBounds(win, b);
    }
  }
  overlayHost.lastMode = mode;
  pushOverlayStatus();
}

/** 按 renderer 实测内容尺寸调整窗口（防抖合并，避免连续 report 时抖动）。 */
function queueOverlayContentSize(w: number, h: number): void {
  if (!Number.isFinite(w) || !Number.isFinite(h)) return;
  // 拖动中 renderer 的 ResizeObserver 会因窗口变化再报尺寸：忽略自动测量，避免与手动尺寸反弹。
  if (overlayFloatGesture || overlayTaskbarGesture || overlayTaskbarGestureStarting) return;
  const width = Math.round(w);
  const height = Math.round(h);
  if (width <= 0 || height <= 0) return;
  if (overlayHost.contentSize && overlayHost.contentSize.width === width && overlayHost.contentSize.height === height) return;
  overlayHost.contentSize = { width, height };
  if (overlayResizeTimer) clearTimeout(overlayResizeTimer);
  overlayResizeTimer = setTimeout(() => {
    overlayResizeTimer = null;
    applyOverlayContentSize();
  }, 80);
}

function applyOverlayContentSize(): void {
  const win = overlayWindow;
  if (!win || win.isDestroyed() || !settings.overlay.enabled) return;
  if (overlayFloatGesture || overlayTaskbarGesture || overlayTaskbarGestureStarting) return;
  if (settings.overlay.mode !== 'taskbar' && (settings.overlay.width !== null || settings.overlay.height !== null)) return; // 用户手动尺寸优先（仅 float）
  if (settings.overlay.mode === 'taskbar' && overlayHost.taskbarStatus === 'embedded') {
    applyTaskbarEmbeddedSize(win);
    return;
  }
  if (settings.overlay.mode === 'taskbar' && overlayHost.taskbarStatus === 'embedding') return; // attach resolve 后自查尺寸
  const cur = win.getBounds();
  const next = resizeFloatBounds(cur, overlayDesiredSize(), overlayDisplays());
  applyFloatBounds(win, next);
  pushOverlayStatus();
}

function overlayOnDisplayMetricsChanged(): void {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  if (overlayFloatGesture || overlayTaskbarGesture || overlayTaskbarGestureStarting) overlayCancelInteractions();
  if (settings.overlay.mode === 'taskbar' && overlayHost.taskbarStatus === 'embedded') {
    // The helper owns the parent relationship and already watches DPI/taskbar
    // metrics. Do not mark the live window detached on every display event:
    // that used to trigger a detach/attach race and make the overlay vanish.
    if (overlayTaskbarRecoveryTimer) clearTimeout(overlayTaskbarRecoveryTimer);
    const win = overlayWindow;
    overlayTaskbarRecoveryTimer = setTimeout(() => {
      overlayTaskbarRecoveryTimer = null;
      if (!overlayWindow || overlayWindow.isDestroyed() || overlayWindow !== win) return;
      if (settings.overlay.mode !== 'taskbar' || overlayHost.taskbarStatus !== 'embedded') return;
      overlayHost.lastAttachedSize = '';
      applyTaskbarEmbeddedSize(win);
    }, 120);
    return;
  }
  syncOverlayWindow();
}

/** 悬浮窗原生右键菜单：锁定/解锁、恢复自动尺寸、重置位置。 */
function showOverlayContextMenu(win: BrowserWindow): void {
  if (!win || win.isDestroyed()) return;
  const locked = settings.overlay.locked;
  const menu = Menu.buildFromTemplate([
    {
      label: locked ? '解锁位置' : '锁定位置',
      click: () => overlaySetLocked(!settings.overlay.locked),
    },
    {
      label: '恢复自动尺寸',
      click: () => overlayResetAutoSize(),
    },
    {
      label: '重置位置',
      click: () => overlayResetPosition(),
    },
  ]);
  try {
    menu.popup({ window: win });
  } catch {
    /* ignore */
  }
}

function createOverlayWindow(fallbackReason: string | null = null): void {
  if (overlayWindow && !overlayWindow.isDestroyed()) return;
  overlayHost.attachSeq++;
  overlayHost.phase = 'creating';
  overlayHost.windowAlive = false;
  overlayHost.taskbarStatus = fallbackReason !== null ? 'failed' : 'idle';
  overlayHost.taskbarReason = fallbackReason;
  overlayHost.taskbarReasonCode = null;
  overlayHost.taskbarSlot = null;
  overlayHost.taskbarPlacement = null;
  overlayHost.taskbarParentHwnd = null;
  overlayHost.minSize = null;
  overlayHost.recommendedSize = null;
  overlayHost.interaction = 'idle';
  overlayHost.embeddedRect = null;
  overlayHost.attachedHandle = null;
  taskbarClickThroughSent = null;
  overlayHost.lastAttachedSize = '';
  const floatLayout = fallbackReason !== null || settings.overlay.mode !== 'taskbar';
  const bounds = fallbackReason !== null
    ? computeFloatBounds({
        mode: 'float',
        displays: overlayDisplays(),
        savedX: settings.overlay.x,
        savedY: settings.overlay.y,
        size: overlayDesiredSize(),
      })
    : computeOverlayBounds();
  overlayHost.lastMode = settings.overlay.mode;
  const win = new BrowserWindow({
    ...bounds,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: floatLayout && !settings.overlay.locked,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: floatLayout,
    hasShadow: false,
    title: 'NetScope 悬浮窗',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  overlayWindow = win;
  overlayHost.windowAlive = true;
  overlayHost.rect = { ...bounds };
  win.setSkipTaskbar(true);
  applyOverlayWindowInteraction(win, floatLayout);
  if (floatLayout) {
    try {
      win.setAlwaysOnTop(true, 'screen-saver');
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    } catch {
      /* ignore */
    }
  }
  const devUrl = process.env.NETSCOPE_DEV_URL || process.env.VERGE_DEV_URL;
  if (devUrl) {
    try {
      void win.loadURL(new URL('overlay.html', devUrl.endsWith('/') ? devUrl : devUrl + '/').toString());
    } catch {
      void win.loadFile(path.join(app.getAppPath(), 'dist', 'overlay.html'));
    }
  } else {
    void win.loadFile(path.join(app.getAppPath(), 'dist', 'overlay.html'));
  }
  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return;
    try {
      win.showInactive();
    } catch {
      /* ignore */
    }
    overlayHost.phase = 'ready';
  });
  win.webContents.once('did-finish-load', () => {
    sendOverlayConfig();
    pushOverlayData();
    pushOverlayStatus();
  });
  win.webContents.on('context-menu', () => showOverlayContextMenu(win));
  win.on('moved', () => {
    if (!overlayWindow || overlayWindow !== win || win.isDestroyed()) return;
    if (overlayApplyingBounds > 0) return;
    if (!floatLayout || settings.overlay.locked) return;
    const [x, y] = win.getPosition();
    const next = nextSavedPosition(floatLayout ? 'float' : settings.overlay.mode, settings.overlay.locked, x, y);
    if (!next) return;
    if (settings.overlay.x === next.x && settings.overlay.y === next.y) return;
    settings = { ...settings, overlay: { ...settings.overlay, x: next.x, y: next.y } };
    overlayHost.rect = { ...(overlayHost.rect ?? win.getBounds()), x: next.x, y: next.y } as OverlayRect;
    saveSettings();
    notifyOverlayChanged();
    pushOverlayStatus();
  });
  win.on('closed', () => {
    if (overlayWindow !== win) return;
    overlayWindow = null;
    overlayHost.windowAlive = false;
    overlayHost.phase = 'disabled';
    stopOverlayTicker();
    overlayHost.attachSeq++;
    overlayHost.taskbarStatus = 'idle';
    overlayHost.taskbarReason = null;
    overlayHost.taskbarReasonCode = null;
    overlayHost.taskbarSlot = null;
    overlayHost.taskbarPlacement = null;
    overlayHost.taskbarParentHwnd = null;
    overlayHost.interaction = 'idle';
    overlayHost.minSize = null;
    overlayHost.recommendedSize = null;
    overlayHost.embeddedRect = null;
    overlayHost.attachedHandle = null;
    taskbarClickThroughSent = null;
    overlayHost.rect = null;
    overlayHost.lastMode = null;
    overlayHost.lastAttachedSize = '';
    pushOverlayStatus();
  });
  startOverlayTicker();
  pushOverlayStatus();

  if (!floatLayout) {
    overlayHost.attachSeq++;
    attachOverlayTaskbar(win, overlayHost.attachSeq);
  } else {
    try {
      win.setMovable(!settings.overlay.locked);
    } catch {
      /* ignore */
    }
    applyOverlayWindowInteraction(win, true);
  }
}
function showMainWindow(): void {
  if (!tray) createTray();
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/** 静默后台：关闭前台界面（窗口 + 托盘图标），但主进程与采集继续运行。 */
function closeForegroundForSilent(): void {
  try {
    if (tray) {
      tray.destroy();
      tray = null;
    }
  } catch {
    /* ignore */
  }
  const win = mainWindow;
  mainWindow = null;
  try {
    win?.destroy();
  } catch {
    /* ignore */
  }
  capture?.setActive(false);
}

function createTray(): void {
  const trayPath = assetPath('tray.png');
  const icoPath = assetPath('icon.ico');
  let image = nativeImage.createFromPath(trayPath);
  if (image.isEmpty()) image = nativeImage.createFromPath(icoPath);
  if (image.isEmpty()) {
    // last-resort 1x1 transparent icon so tray creation never crashes
    image = nativeImage.createFromDataURL(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    );
  }
  tray = new Tray(image.resize({ width: 16, height: 16, quality: 'best' }));
  tray.setToolTip('NetScope');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示 NetScope', click: () => showMainWindow() },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          // 静默后台运行开启时，「退出」关闭前台界面与托盘图标，采集继续在后台运行。
          if (settings.silentMode) { closeForegroundForSilent(); return; }
          isQuitting = true;
          app.quit();
        },
      },
    ]),
  );
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());
}

async function getIcons(paths: string[]): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  const unique = Array.from(new Set((paths || []).filter((p) => typeof p === 'string' && p.length > 0))).slice(0, 80);
  for (const p of unique) {
    if (iconCache.has(p)) {
      out[p] = iconCache.get(p) ?? null;
      continue;
    }
    let url: string | null = null;
    try {
      if (fs.existsSync(p)) {
        const img = await app.getFileIcon(p, { size: 'normal' });
        if (!img.isEmpty()) {
          url = img.resize({ width: 32, height: 32 }).toDataURL();
        }
      }
    } catch {
      url = null;
    }
    if (iconCache.size > 400) iconCache.clear();
    iconCache.set(p, url);
    out[p] = url;
  }
  return out;
}

let dataDirChanging = false;

function validateDataDirTarget(raw: unknown): { target?: string; error?: string } {
  if (typeof raw !== 'string' || !raw.trim()) return { error: '未选择目录' };
  let target: string;
  try {
    target = path.resolve(raw.trim());
  } catch {
    return { error: '无效的目录路径' };
  }
  const cur = path.resolve(app.getPath('userData'));
  const isDefault = target === path.resolve(DEFAULT_DATA_DIR);
  if (target === cur) return { error: '该目录已是当前数据目录' };
  if (target === path.parse(target).root) return { error: '不能选择磁盘根目录' };
  if (target.startsWith(cur + path.sep) || cur.startsWith(target + path.sep)) {
    return { error: '不能选择当前数据目录的上级或子目录' };
  }
  try {
    if (fs.existsSync(target)) {
      if (!fs.statSync(target).isDirectory()) return { error: '选择的不是文件夹' };
      if (!isDefault) {
        if (fs.existsSync(path.join(target, 'netscope.db'))) return { error: '目标目录已有 NetScope 数据（netscope.db），请选择空目录' };
        if (fs.readdirSync(target).length > 0) return { error: '目标目录不是空目录，请选择空目录' };
      }
    } else {
      fs.mkdirSync(target, { recursive: true });
    }
  } catch (e) {
    return { error: `无法使用该目录：${e instanceof Error ? e.message : String(e)}` };
  }
  return { target };
}

async function switchDataDir(target: string): Promise<{ ok: boolean; error?: string; dataDir?: string }> {
  if (dataDirChanging) return { ok: false, error: '正在切换数据目录，请稍候' };
  dataDirChanging = true;
  try {
    const current = path.resolve(app.getPath('userData'));
    await capture.stop();
    try {
      db.close();
    } catch {
      /* ignore */
    }
    overlayCancelInteractions();
    saveSettings();
    settingsWritesClosed = true;
    await drainSettingsWrites();
    fs.mkdirSync(target, { recursive: true });
    for (const name of ['netscope.db', 'netscope.db-wal', 'netscope.db-shm', 'settings.json', 'capture.log', 'traffic-limits.json']) {
      const src = path.join(current, name);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(target, name));
    }
    if (target === path.resolve(DEFAULT_DATA_DIR)) {
      try {
        if (fs.existsSync(DATA_LOCATION_FILE)) fs.unlinkSync(DATA_LOCATION_FILE);
      } catch {
        /* ignore */
      }
    } else {
      fs.mkdirSync(path.dirname(DATA_LOCATION_FILE), { recursive: true });
      fs.writeFileSync(DATA_LOCATION_FILE, JSON.stringify({ dataDir: target, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
    }
    setTimeout(() => {
      try {
        app.relaunch();
      } finally {
        app.exit(0);
      }
    }, 800);
    return { ok: true, dataDir: target };
  } catch (e) {
    dataDirChanging = false;
    settingsWritesClosed = false;
    saveSettings();
    return { ok: false, error: `切换数据目录失败：${e instanceof Error ? e.message : String(e)}` };
  }
}

/**
 * renderer 的 OverlayWidget 在 layout/fontSize 变化后回报自测约束（DIP）。
 * 只接受与当前配置匹配的一份；minSize/recommendedSize 进 overlayHost 状态给 UI。
 */
function overlayApplyReportedMetrics(raw: unknown): void {
  if (!raw || typeof raw !== 'object') return;
  const m = raw as Record<string, unknown>;
  const wantLayout = resolveOverlayLayout(settings.overlay.displayStyle, settings.overlay.mode);
  if (typeof m.layout === 'string' && m.layout !== wantLayout) return;
  if (typeof m.fontSize === 'number' && Math.abs(m.fontSize - settings.overlay.fontSize) > 0.01) return;
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const minWidth = Math.round(num(m.minWidth));
  const minHeight = Math.round(num(m.minHeight));
  const recommendedWidth = Math.round(num(m.recommendedWidth));
  const recommendedHeight = Math.round(num(m.recommendedHeight));
  if (minWidth <= 0 || minHeight <= 0 || recommendedWidth <= 0 || recommendedHeight <= 0) return;
  if (minWidth > 10000 || minHeight > 10000 || recommendedWidth > 20000 || recommendedHeight > 20000) return;
  overlayHost.minSize = { width: minWidth, height: minHeight };
  overlayHost.recommendedSize = { width: Math.max(minWidth, recommendedWidth), height: Math.max(minHeight, recommendedHeight) };
  pushOverlayStatus();
  if (
    (settings.overlay.mode === 'taskbar' ||
      (settings.overlay.width === null && settings.overlay.height === null)) &&
    !overlayFloatGesture &&
    !overlayTaskbarGesture &&
    !overlayTaskbarGestureStarting
  ) {
    setTimeout(() => {
      if (!overlayFloatGesture && !overlayTaskbarGesture && !overlayTaskbarGestureStarting) applyOverlayContentSize();
    }, 0);
  }
}

function registerIpc(): void {
  ipcMain.handle('app:getSettings', () => ({
    settings,
    meta: {
      version: app.getVersion(),
      dataDir: app.getPath('userData'),
      dbFile: db.file,
      isPackaged: app.isPackaged,
      defaultDataDir: DEFAULT_DATA_DIR,
      isCustomDataDir: isCustomDataDir(),
      dataLocationFile: DATA_LOCATION_FILE,
    },
  }));

  ipcMain.handle('overlay:getStatus', () => currentOverlayStatus());
  ipcMain.handle('overlay:getState', () => ({ config: settings.overlay, data: buildOverlayData(), status: currentOverlayStatus() }));
  ipcMain.on('overlay:resize', (event, w: unknown, h: unknown) => {
    if (!overlayWindow || overlayWindow.isDestroyed() || event.sender !== overlayWindow.webContents) return;
    if (typeof w === 'number' && typeof h === 'number') queueOverlayContentSize(w, h);
  });
  ipcMain.on('overlay:metrics', (event, metrics: unknown) => {
    if (!overlayWindow || overlayWindow.isDestroyed() || event.sender !== overlayWindow.webContents) return;
    overlayApplyReportedMetrics(metrics);
  });
  ipcMain.handle('overlay:allowTaskbarDrag', (event) =>
    event.sender === mainWindow?.webContents && allowTaskbarDrag());
  ipcMain.handle('overlay:interact', async (event, req: unknown) => {
    if (!overlayWindow || overlayWindow.isDestroyed() || event.sender !== overlayWindow.webContents) {
      return { ok: false, error: '无权限', rect: null, status: currentOverlayStatus() };
    }
    return handleOverlayInteract(req);
  });
  ipcMain.handle('overlay:update', (_e, patch: Partial<OverlaySettings>) => {
    if (settingsWritesClosed) return settings.overlay;
    settings = normalizeSettings({ ...settings, overlay: { ...settings.overlay, ...(patch || {}) } });
    saveSettings();
    syncOverlayWindow();
    broadcastSettingsChanged();
    return settings.overlay;
  });

  ipcMain.handle('app:updateSettings', async (_e, patch: Partial<Settings>) => {
    if (settingsWritesClosed) return settings;
    const prev = settings;
    settings = normalizeSettings({ ...settings, ...patch });
    saveSettings();
    if (JSON.stringify(settings.overlay) !== JSON.stringify(prev.overlay)) syncOverlayWindow();
    if (settings.silentMode !== prev.silentMode && !tray) createTray();
    if (settings.launchAtLogin !== prev.launchAtLogin || settings.silentMode !== prev.silentMode) applyLoginSetting();
    if (settings.retentionDays !== prev.retentionDays) {
      pruneNow();
      capture.setRetention(settings.retentionDays);
      capture.requestFullPowerSync();
      capture.requestFullHardwareSync();
    }
    const captureChanged =
      settings.countLoopback !== prev.countLoopback ||
      settings.cpuTdp !== prev.cpuTdp ||
      settings.readSystemRecords !== prev.readSystemRecords;
    if (captureChanged) {
      capture.setOptions({
        countLoopback: settings.countLoopback,
        cpuTdp: settings.cpuTdp,
        readSystemRecords: settings.readSystemRecords,
      });
      // 异步重启：设置立即生效并返回，界面无需等待采集服务重启完成；
      // 连续切换时会由 CaptureService.restart 串行合并，最终按最新参数生效。
      void capture.restart();
    }
    return settings;
  });

  ipcMain.handle('app:openDataDir', async () => {
    const dir = app.getPath('userData');
    await shell.openPath(dir);
    return dir;
  });

  ipcMain.handle('app:chooseDataDir', async () => {
    const options = {
      title: '选择数据目录（空目录）',
      properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>,
      defaultPath: app.getPath('documents'),
    };
    const res = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    return { canceled: false, path: res.filePaths[0] };
  });

  ipcMain.handle('app:changeDataDir', async (_e, rawTarget: string) => {
    const checked = validateDataDirTarget(rawTarget);
    if (checked.error || !checked.target) return { ok: false, error: checked.error ?? '无效的目录' };
    return switchDataDir(checked.target);
  });

  ipcMain.handle('app:quit', () => {
    // 静默后台运行开启时，「退出」关闭前台界面与托盘图标，采集继续在后台运行。
    if (settings.silentMode) { closeForegroundForSilent(); return true; }
    isQuitting = true;
    app.quit();
    return true;
  });

  ipcMain.handle('app:clearData', () => {
    db.clearData();
    capture.requestFullPowerSync();
    capture.requestFullHardwareSync();
    return db.getStorageStats();
  });

  ipcMain.handle('app:exportCsv', async (_e, payload: { fileName?: string; content?: string; filePath?: string }) => {
    if (!payload || typeof payload.content !== 'string') throw new Error('无效的导出内容');
    if (payload.content.length > 32 * 1024 * 1024) throw new Error('导出内容过大（超过 32 MB）');
    const safeName = String(payload.fileName || 'netscope-export.csv').replace(/[\\/:*?"<>|]+/g, '_');
    let target = typeof payload.filePath === 'string' && payload.filePath ? payload.filePath : '';
    if (!target) {
      const options = {
        title: '导出 CSV',
        defaultPath: path.join(app.getPath('downloads'), safeName),
        filters: [{ name: 'CSV 文件', extensions: ['csv'] }],
      };
      const res = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options);
      if (res.canceled || !res.filePath) return { canceled: true };
      target = res.filePath;
    }
    // UTF-8 BOM 便于 Excel 正确识别中文
    const body = payload.content.startsWith('\ufeff') ? payload.content : '\ufeff' + payload.content;
    fs.writeFileSync(target, body, 'utf8');
    return { canceled: false, path: target };
  });

  ipcMain.handle('app:restartCapture', async () => {
    await capture.restart();
    return capture.getSummary();
  });

  ipcMain.handle('data:overview', () => {
    const range = resolveRange({ preset: 'today' }, settings.retentionDays);
    return {
      now: Date.now(),
      live: capture.getLiveEnriched(),
      capture: capture.getSummary(),
      clash: proxyClient.getStatus(),
      settings,
      trafficToday: db.getTrafficSummary(range, 60, settings.readSystemRecords),
      powerToday: db.getPowerSummary(range, 60),
      hardware: hardwareSummaryFor(range),
      network: normalizeNetwork(capture.status?.network),
      proxyDetection: capture.status?.proxyDetection ?? null,
      range,
    };
  });

  ipcMain.handle('data:traffic', (_e, query: RangeQuery) => {
    const range = resolveRangeFromQuery(query);
    return db.getTrafficSummary(range, 80, settings.readSystemRecords);
  });

  ipcMain.handle('data:trafficSeries', (_e, query: RangeQuery, appIds: string[]) => {
    const range = resolveRangeFromQuery(query);
    const ids = (appIds || []).filter((x) => typeof x === 'string').slice(0, 8);
    return { range, series: db.getTrafficSeries(range, ids, settings.readSystemRecords) };
  });

  ipcMain.handle('data:trafficDetail', (_e, appId: string, query: RangeQuery) => {
    if (typeof appId !== 'string' || !appId) return null;
    const range = resolveRangeFromQuery(query);
    return db.getAppTrafficDetail(appId, range, settings.readSystemRecords);
  });

  ipcMain.handle('data:power', (_e, query: RangeQuery) => {
    const range = resolveRangeFromQuery(query);
    return db.getPowerSummary(range, 80);
  });

  ipcMain.handle('data:powerSeries', (_e, query: RangeQuery, appIds: string[]) => {
    const range = resolveRangeFromQuery(query);
    const ids = (appIds || []).filter((x) => typeof x === 'string').slice(0, 8);
    return { range, series: db.getPowerSeries(range, ids) };
  });

  ipcMain.handle('data:hardware', (_e, query: RangeQuery) => {
    const range = resolveRangeFromQuery(query);
    return hardwareSummaryFor(range);
  });

  ipcMain.handle('data:periodStats', (_e, days: number) => {
    const n = Number.isFinite(Number(days)) ? Number(days) : 7;
    return db.getPeriodStats(n, settings.readSystemRecords);
  });

  ipcMain.handle('data:risk', (_e, query: RangeQuery) => {
    const range = resolveRangeFromQuery(query);
    return { range, events: db.getRiskEvents(range), stats: db.getRiskStats(range) };
  });

  ipcMain.handle('limits:get', () => limitService.getState());
  ipcMain.handle('limits:save', async (_e, rules: unknown) => {
    limitService.setRules(rules);
    await limitService.reconcile(true);
    return limitService.getState();
  });

  ipcMain.handle('data:live', () => ({
    now: Date.now(),
    live: capture.getLiveEnriched(),
    clash: proxyClient.getStatus(),
    capture: capture.getSummary(),
    network: normalizeNetwork(capture.status?.network),
    proxyDetection: capture.status?.proxyDetection ?? null,
  }));

  ipcMain.handle('data:storage', () => ({
    storage: db.getStorageStats(),
    srum: capture.status?.srum ?? null,
    capture: capture.getSummary(),
  }));

  ipcMain.handle('data:icons', async (_e, paths: string[]) => getIcons(paths));

  ipcMain.handle('clash:refresh', async () => proxyClient.getStatus());

  ipcMain.on('win:minimize', () => mainWindow?.minimize());
  ipcMain.on('win:toggleMaximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.on('win:close', () => mainWindow?.close());
  ipcMain.handle('win:isMaximized', () => mainWindow?.isMaximized() ?? false);
}

function updateTray(): void {
  const __updT0 = performance.now();
  if (!tray) return;
  const live = capture.getOverlayMetrics();
  let tip = 'NetScope';
  if (capture.ready && live) {
    const sysProxy = live.systemProxyEnabled && live.systemProxyServer ? `系统代理 ${live.systemProxyServer}` : '直连';
    tip = `NetScope · ${sysProxy}\n↓ ${formatBytes(live.downRate)}/s  ↑ ${formatBytes(live.upRate)}/s`;
  } else if (capture.error) {
    tip = `NetScope\n${capture.error}`;
  }
  try {
    tray.setToolTip(tip.slice(0, 120));
  } catch {
    /* ignore */
  }
  if (process.env.NETSCOPE_DEBUG_OVERLAY_TIMING === '1') {
    try { fs.appendFileSync(path.join(app.getPath('userData'), 'overlay-timing.log'), `${Date.now()} tray ${Math.round((performance.now() - __updT0) * 10) / 10}ms\n`); } catch { /* ignore */ }
  }
}

async function shutdown(): Promise<void> {
  stopCrashWatchdog();
  saveSettings();
  settingsWritesClosed = true;
  try {
    proxyClient.stop();
  } catch {
    /* ignore */
  }
  if (trayTimer) clearInterval(trayTimer);
  if (pruneTimer) clearInterval(pruneTimer);
  destroyOverlayWindow();
  try {
    await overlayDestroyPromise;
    await disposeTaskbarEmbedder();
  } catch {
    /* ignore */
  }
  try {
    await limitService.stop();
  } catch {
    /* ignore */
  }
  try {
    await capture.stop();
  } catch {
    /* ignore */
  }
  try {
    db.close();
  } catch {
    /* ignore */
  }
  await drainSettingsWrites();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());

  app.whenReady().then(() => {
    settings = loadSettings();
    db = new AppDatabase(path.join(app.getPath('userData'), 'netscope.db'));
    pruneNow();
    capture = new CaptureService(db, settings.retentionDays, {
      countLoopback: settings.countLoopback,
      cpuTdp: settings.cpuTdp,
      readSystemRecords: settings.readSystemRecords,
    });
    proxyClient = new ProxySoftwareClient();
    limitService = new TrafficLimitService(path.join(app.getPath('userData'), 'traffic-limits.json'), db);
    registerIpc();
    const silentStart = process.argv.includes('--silent');
    if (!silentStart) createWindow();
    createTray();
    installOverlayEnvironmentListeners();
    syncOverlayWindow();
    applyLoginSetting();
    proxyClient.start();
    capture.start();
    limitService.start(5000);
    pruneTimer = setInterval(() => pruneNow(), 30 * 60 * 1000);
    trayTimer = setInterval(() => updateTray(), 10000);
    startCrashWatchdog();
    if (process.env.NETSCOPE_DEBUG_OVERLAY_TIMING === '1') {
      const eld = monitorEventLoopDelay({ resolution: 20 });
      eld.enable();
      const gcObs = new PerformanceObserver((list) => {
        try {
          for (const e of list.getEntries()) {
            fs.appendFileSync(path.join(app.getPath('userData'), 'overlay-timing.log'), `${Date.now()} gc ${Math.round(e.duration * 10) / 10}ms\n`);
          }
        } catch { /* ignore */ }
      });
      gcObs.observe({ entryTypes: ['gc'] });
      setInterval(() => {
        try { fs.appendFileSync(path.join(app.getPath('userData'), 'overlay-timing.log'), `${Date.now()} eld max=${Math.round(eld.max / 1e6 * 10) / 10}ms mean=${Math.round(eld.mean / 1e6 * 10) / 10}ms\n`); } catch { /* ignore */ }
        eld.reset();
      }, 5000).unref();
    }
    if (process.env.NETSCOPE_DEBUG_PROFILE === '1') {
      const sp = new InspectorSession();
      sp.connect();
      sp.post('Profiler.enable');
      sp.post('Profiler.start');
      setTimeout(() => {
        sp.post('Profiler.stop', (_err: unknown, result: any) => {
          try { fs.writeFileSync(path.join(app.getPath('userData'), 'main-cpu-profile.json'), JSON.stringify(result.profile)); } catch { /* ignore */ }
          try { sp.disconnect(); } catch { /* ignore */ }
        });
      }, 90000);
    }
    process.on('uncaughtException', (err) => {
      logCrashGuard(`uncaughtException: ${err?.stack || err}`);
      setTimeout(() => app.exit(1), 200);
    });
    process.on('unhandledRejection', (reason) => {
      logCrashGuard(`unhandledRejection: ${reason instanceof Error ? reason.stack || reason.message : String(reason)}`);
    });
    app.on('render-process-gone', (_event, _wc, details) => {
      logCrashGuard(`render-process-gone: ${details.reason} exitCode=${details.exitCode}`);
      if (!isQuitting && _wc && !_wc.isDestroyed()) {
        setTimeout(() => {
          try { _wc.reload(); } catch { /* ignore */ }
        }, 500);
      }
    });
    app.on('child-process-gone', (_event, details) => {
      logCrashGuard(`child-process-gone: ${details.type} ${details.reason} exitCode=${details.exitCode}`);
      if (!isQuitting && details.type === 'GPU' && mainWindow && !mainWindow.isDestroyed()) {
        setTimeout(() => {
          try { mainWindow?.webContents.reload(); } catch { /* ignore */ }
        }, 500);
      }
    });
  });

  app.on('activate', () => showMainWindow());

  app.on('window-all-closed', () => {
    if (isQuitting || (!settings.closeToTray && !settings.silentMode)) {
      isQuitting = true;
      app.quit();
    }
  });

  app.on('before-quit', (e) => {
    if (quittingInProgress) return;
    quittingInProgress = true;
    isQuitting = true;
    e.preventDefault();
    void shutdown().finally(() => {
      app.quit();
    });
  });
}

// keep unused import referenced for type-only builds
void resolveAppMeta;
