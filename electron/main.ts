import { app, BrowserWindow, dialog, ipcMain, Tray, Menu, nativeImage, shell, screen } from 'electron';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { AppDatabase, HardwareSummary, RangeQuery, retentionCutoffMinute, resolveRange } from './db';
import { CaptureService } from './capture';
import { ProxySoftwareClient } from './proxy';
import { resolveAppMeta } from './names';
import { TrafficLimitService } from './limits';
import { embedOverlayInTaskbarBackground, detachOverlayFromTaskbarBackground } from './taskbar';

export type OverlayMode = 'float' | 'taskbar';
export type OverlayStyle = 'glass' | 'solid' | 'outline';
export type OverlayDisplayStyle = 'inline' | 'block' | 'stack';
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
let isQuitting = false;
let quittingInProgress = false;
let pruneTimer: NodeJS.Timeout | null = null;
let trayTimer: NodeJS.Timeout | null = null;
const iconCache = new Map<string, string | null>();
let overlayWindow: BrowserWindow | null = null;
let overlayTimer: NodeJS.Timeout | null = null;
let overlayAdjusting = false;
let overlayEmbedded = false;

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
  const displayStyle: OverlayDisplayStyle = o.displayStyle === 'block' || o.displayStyle === 'stack' ? o.displayStyle : 'inline';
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
  const width = typeof o.width === 'number' && Number.isFinite(o.width) ? Math.max(240, Math.min(1200, Math.round(o.width))) : null;
  const height = typeof o.height === 'number' && Number.isFinite(o.height) ? Math.max(20, Math.min(200, Math.round(o.height))) : null;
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
  try {
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2), 'utf8');
  } catch {
    /* ignore */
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
    if (!settings.overlay.enabled) capture?.setActive(false);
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
/* 桌面悬浮窗（v1.1）                                                  */
/* ------------------------------------------------------------------ */

interface OverlayRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function overlayWindowSize(): { width: number; height: number } {
  const n = settings.overlay.items.length;
  const width = settings.overlay.width ?? Math.max(300, Math.min(920, 120 + n * 104));
  const height = settings.overlay.height ?? (settings.overlay.mode === 'taskbar' ? 34 : 62);
  return { width, height };
}

function taskbarRectFor(display: { bounds: OverlayRect; workArea: OverlayRect }): OverlayRect | null {
  const b = display.bounds;
  const w = display.workArea;
  if (w.y > b.y) return { x: b.x, y: b.y, width: b.width, height: w.y - b.y };
  if (w.y + w.height < b.y + b.height) return { x: b.x, y: w.y + w.height, width: b.width, height: b.y + b.height - (w.y + w.height) };
  if (w.x > b.x) return { x: b.x, y: b.y, width: w.x - b.x, height: b.height };
  if (w.x + w.width < b.x + b.width) return { x: w.x + w.width, y: b.y, width: b.x + b.width - (w.x + w.width), height: b.height };
  return null;
}

function computeOverlayBounds(): OverlayRect {
  const display = screen.getPrimaryDisplay();
  const wa = display.workArea;
  const size = overlayWindowSize();
  if (settings.overlay.mode === 'taskbar') {
    const tr = taskbarRectFor(display);
    if (tr) {
      const width = Math.max(260, Math.min(size.width, tr.width - 200));
      const height = Math.max(24, Math.min(size.height, tr.height - 2));
      return { x: Math.round(tr.x + tr.width - width - 8), y: Math.round(tr.y + (tr.height - height) / 2), width, height };
    }
  }
  if (settings.overlay.mode === 'float' && settings.overlay.x !== null && settings.overlay.y !== null) {
    const x = Math.max(wa.x - size.width + 48, Math.min(settings.overlay.x, wa.x + wa.width - 48));
    const y = Math.max(wa.y - size.height + 24, Math.min(settings.overlay.y, wa.y + wa.height - 24));
    return { x: Math.round(x), y: Math.round(y), ...size };
  }
  return { x: Math.round(wa.x + wa.width - size.width - 12), y: Math.round(wa.y + wa.height - size.height - 12), ...size };
}

function buildOverlayData(): Record<string, unknown> {
  let trafficTotal = 0;
  let trafficUp = 0;
  let trafficDown = 0;
  let todayPowerWh: number | null = null;
  try {
    const range = resolveRange({ preset: 'today' }, settings.retentionDays);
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
  } catch {
    /* keep defaults */
  }
  const live = capture.getLiveEnriched();
  const sensors = (live?.hardware?.sensors ?? {}) as Record<string, unknown>;
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    now: Date.now(),
    cpu: num(live?.cpu?.totalPercent),
    memPercent: num(sensors.memoryUsagePercent),
    memUsedGb: num(sensors.memoryUsedGb),
    memTotalGb: num(sensors.memoryTotalGb),
    gpu: num(sensors.gpuUtilPercent),
    powerWatts: num(live?.hardware?.totalWatts),
    upRate: live?.totalUpRate ?? 0,
    downRate: live?.totalDownRate ?? 0,
    todayTraffic: trafficTotal,
    todayTrafficUp: trafficUp,
    todayTrafficDown: trafficDown,
    todayPowerWh,
  };
}

function sendOverlayConfig(): void {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send('overlay:config', settings.overlay);
  }
}

function pushOverlayData(): void {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    try {
      overlayWindow.webContents.send('overlay:data', buildOverlayData());
    } catch {
      /* ignore transient send errors */
    }
  }
}

function startOverlayTicker(): void {
  if (overlayTimer) return;
  overlayTimer = setInterval(() => pushOverlayData(), 1000);
}

function stopOverlayTicker(): void {
  if (overlayTimer) {
    clearInterval(overlayTimer);
    overlayTimer = null;
  }
}

function destroyOverlayWindow(): void {
  stopOverlayTicker();
  const win = overlayWindow;
  overlayWindow = null;
  overlayEmbedded = false;
  try {
    win?.destroy();
  } catch {
    /* ignore */
  }
}

function broadcastSettingsChanged(): void {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app:settings-changed', settings);
  } catch {
    /* ignore */
  }
}

/**
 * taskbar 模式：把悬浮窗作为 Shell_TrayWnd 的子窗口嵌进任务栏图标区右侧，
 * 与任务栏图标同级；其余模式恢复成普通置顶悬浮窗。
 */
function applyOverlayTaskbarEmbedding(): void {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  try {
    if (settings.overlay.mode === 'taskbar') {
      overlayWindow.setAlwaysOnTop(false);
      overlayWindow.setMovable(false);
      const size = overlayWindowSize();
      embedOverlayInTaskbarBackground(overlayWindow.getNativeWindowHandle(), size.width, size.height);
      overlayEmbedded = true;
    } else if (overlayEmbedded) {
      detachOverlayFromTaskbarBackground(overlayWindow.getNativeWindowHandle());
      overlayEmbedded = false;
      try {
        overlayWindow.setAlwaysOnTop(true, 'screen-saver');
        overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      } catch {
        /* ignore */
      }
    }
  } catch (e) {
    overlayEmbedded = false;
    console.warn('[overlay] taskbar embedding error:', e instanceof Error ? e.message : String(e));
  }
}

function createOverlayWindow(): void {
  if (overlayWindow && !overlayWindow.isDestroyed()) return;
  const bounds = computeOverlayBounds();
  overlayWindow = new BrowserWindow({
    ...bounds,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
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
  overlayWindow.setSkipTaskbar(true);
  if (settings.overlay.mode === 'taskbar') {
    applyOverlayTaskbarEmbedding();
  } else {
    overlayWindow.setAlwaysOnTop(true, 'screen-saver');
    try {
      overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    } catch {
      /* ignore */
    }
  }
  const devUrl = process.env.NETSCOPE_DEV_URL || process.env.VERGE_DEV_URL;
  if (devUrl) {
    try {
      void overlayWindow.loadURL(new URL('overlay.html', devUrl.endsWith('/') ? devUrl : devUrl + '/').toString());
    } catch {
      void overlayWindow.loadFile(path.join(app.getAppPath(), 'dist', 'overlay.html'));
    }
  } else {
    void overlayWindow.loadFile(path.join(app.getAppPath(), 'dist', 'overlay.html'));
  }
  overlayWindow.once('ready-to-show', () => overlayWindow?.showInactive());
  overlayWindow.webContents.once('did-finish-load', () => {
    sendOverlayConfig();
    pushOverlayData();
  });
  overlayWindow.on('moved', () => {
    if (!overlayWindow || overlayAdjusting) return;
    if (settings.overlay.mode !== 'float' || settings.overlay.locked) return;
    const [x, y] = overlayWindow.getPosition();
    if (settings.overlay.x === x && settings.overlay.y === y) return;
    settings = { ...settings, overlay: { ...settings.overlay, x, y } };
    saveSettings();
    broadcastSettingsChanged();
  });
  overlayWindow.on('closed', () => {
    overlayWindow = null;
    stopOverlayTicker();
  });
  startOverlayTicker();
}

function syncOverlayWindow(): void {
  capture?.setActive(Boolean(settings.overlay.enabled) || Boolean(mainWindow && mainWindow.isVisible()));
  if (!settings.overlay.enabled) {
    destroyOverlayWindow();
    return;
  }
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    createOverlayWindow();
    return;
  }
  const bounds = computeOverlayBounds();
  overlayAdjusting = true;
  try {
    if (settings.overlay.mode === 'taskbar') {
      applyOverlayTaskbarEmbedding();
    } else {
      if (overlayEmbedded) applyOverlayTaskbarEmbedding();
      overlayWindow.setBounds(bounds);
      overlayWindow.setMovable(!settings.overlay.locked);
    }
  } finally {
    setTimeout(() => {
      overlayAdjusting = false;
    }, 250);
  }
  sendOverlayConfig();
  pushOverlayData();
  startOverlayTicker();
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
    return { ok: false, error: `切换数据目录失败：${e instanceof Error ? e.message : String(e)}` };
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

  ipcMain.handle('overlay:getState', () => ({ config: settings.overlay, data: buildOverlayData() }));
  ipcMain.handle('overlay:update', (_e, patch: Partial<OverlaySettings>) => {
    settings = normalizeSettings({ ...settings, overlay: { ...settings.overlay, ...(patch || {}) } });
    saveSettings();
    syncOverlayWindow();
    broadcastSettingsChanged();
    return settings.overlay;
  });

  ipcMain.handle('app:updateSettings', async (_e, patch: Partial<Settings>) => {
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
      storage: db.getStorageStats(),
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
  if (!tray) return;
  const live = capture.getLiveEnriched();
  let tip = 'NetScope';
  if (capture.ready && live) {
    const sysProxy = live.systemProxy?.enabled && live.systemProxy.server ? `系统代理 ${live.systemProxy.server}` : '直连';
    tip = `NetScope · ${sysProxy}\n↓ ${formatBytes(live.totalDownRate)}/s  ↑ ${formatBytes(live.totalUpRate)}/s`;
  } else if (capture.error) {
    tip = `NetScope\n${capture.error}`;
  }
  try {
    tray.setToolTip(tip.slice(0, 120));
  } catch {
    /* ignore */
  }
}

async function shutdown(): Promise<void> {
  try {
    proxyClient.stop();
  } catch {
    /* ignore */
  }
  if (trayTimer) clearInterval(trayTimer);
  if (pruneTimer) clearInterval(pruneTimer);
  destroyOverlayWindow();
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
    syncOverlayWindow();
    applyLoginSetting();
    proxyClient.start();
    capture.start();
    limitService.start(5000);
    pruneTimer = setInterval(() => pruneNow(), 30 * 60 * 1000);
    trayTimer = setInterval(() => updateTray(), 10000);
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
