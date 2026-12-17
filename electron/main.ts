import { app, BrowserWindow, dialog, ipcMain, Tray, Menu, nativeImage, shell } from 'electron';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { AppDatabase, HardwareSummary, RangeQuery, retentionCutoffMinute, resolveRange } from './db';
import { CaptureService } from './capture';
import { ProxySoftwareClient } from './proxy';
import { resolveAppMeta } from './names';
import { TrafficLimitService } from './limits';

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
}

const DEFAULT_SETTINGS: Settings = {
  retentionDays: 7,
  closeToTray: true,
  launchAtLogin: false,
  countLoopback: false,
  cpuTdp: null,
  readSystemRecords: true,
  silentMode: false,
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
  mainWindow.on('hide', () => capture?.setActive(false));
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

  ipcMain.handle('app:updateSettings', async (_e, patch: Partial<Settings>) => {
    const prev = settings;
    settings = normalizeSettings({ ...settings, ...patch });
    saveSettings();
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
