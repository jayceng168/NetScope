import { spawn, ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as http from 'node:http';
import * as net from 'node:net';
import * as crypto from 'node:crypto';
import { app } from 'electron';
import { readProxyPorts, ProxySoftwareStatus } from './proxy';
import { AppDatabase, HardwareBattery, HardwareRawRow, minuteOf, retentionCutoffMinute } from './db';
import { resolveAppMeta } from './names';

/**
 * 采集服务 /status、/live 里的 network 为 System.Text.Json 默认 PascalCase，
 * 而渲染层与 IPC 约定使用 camelCase；在进入渲染层之前统一归一化。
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

export interface HelperEtwStats {
  active: boolean;
  sessionName: string;
  startedAt: number;
  lastEventAt: number;
  events: number;
  counted: number;
  ignored: number;
  excludedProtocolCopied: number;
  errors: number;
  tcpBytes: number;
  udpBytes: number;
  buckets: number;
  error: string | null;
  unknownEvents?: Record<string, number>;
  proxyBytes?: number;
  directBytes?: number;
  loopbackFiltered?: number;
  loopbackIncluded?: boolean;
  coreSkipped?: number;
  proxyPorts?: number[];
}

export interface NetworkAdapterInfo {
  name: string;
  description: string;
  type: string;
  status: string;
  ipv4: string[];
  ipv6: string[];
  gateways: string[];
}

export interface NetworkInfo {
  primary: string;
  primaryIpv4: string;
  gateway: string;
  hasGateway: boolean;
  adapters: NetworkAdapterInfo[];
}

export interface ProxyDetectionStatus {
  ports: number[];
  sources: string[];
  detected: { name: string; pid: number; ports: number[] }[];
  cores: { pid: number; name: string }[];
  updatedAt: number;
}

export interface HardwareComponentLive {
  id: string;
  label: string;
  watts: number;
  source: 'measured' | 'estimated' | 'unavailable';
  tempC: number | null;
  detail?: string;
}

export interface HardwareLive {
  ts: number;
  totalWatts: number;
  components: HardwareComponentLive[];
  battery: HardwareBattery;
  sensors?: Record<string, unknown>;
}

export interface HardwareStatus {
  available: boolean;
  active: boolean;
  error: string | null;
  backend: string;
  totalWatts: number;
  lastSampleAt: number;
  sampleCount: number;
  components: HardwareComponentLive[];
  battery: HardwareBattery;
  sensors?: Record<string, unknown>;
}

export interface HelperStatus {
  ok: boolean;
  version: string;
  pid: number;
  elevated: boolean;
  now: number;
  etw: HelperEtwStats;
  srum: {
    available: boolean;
    loading: boolean;
    error: string | null;
    importedAt: number;
    durationMs: number;
    latestMinute: number;
    earliestMinute: number;
    rows: number;
    skipped: number;
    buckets: number;
    importCount: number;
  };
  power: { acOnline: boolean; hasBattery: boolean; batteryPercent: number };
  systemProxy: { enabled: boolean; server: string; pac: string };
  tun: { present: boolean; name: string; description: string };
  cpuCores: number;
  apps?: { id: string; name: string; path: string }[];
  proxyDetection?: ProxyDetectionStatus;
  hardware?: HardwareStatus;
  network?: NetworkInfo;
  risk?: { active: boolean; error: string | null; startedAtMs: number; eventCount: number; ruleCount: number; backends: string };
}

export interface LiveApp {
  app: string;
  name: string;
  path: string;
  upRate: number;
  downRate: number;
  proxyUpRate: number;
  proxyDownRate: number;
  cpuPercent: number;
  powerWattsEst: number;
}

export interface LiveSnapshot {
  ts: number;
  windowSec: number;
  totalUpRate: number;
  totalDownRate: number;
  totalProxyUpRate: number;
  totalProxyDownRate: number;
  apps: LiveApp[];
  cpu: { totalPercent: number; cores: number };
  power: { acOnline: boolean; hasBattery: boolean; batteryPercent: number };
  systemProxy: { enabled: boolean; server: string };
  tun: { present: boolean; name: string };
  hardware: HardwareLive | null;
  network: NetworkInfo | null;
  proxyDetection: ProxyDetectionStatus | null;
}

interface RawLiveApp {
  app: string;
  name: string;
  path: string;
  upRate: number;
  downRate: number;
  proxyUpRate?: number;
  proxyDownRate?: number;
  cpuPercent: number;
}

interface RawLive {
  ts: number;
  windowSec: number;
  totalUpRate: number;
  totalDownRate: number;
  totalProxyUpRate?: number;
  totalProxyDownRate?: number;
  apps: RawLiveApp[];
  cpu: { totalPercent: number; cores: number };
  power: { acOnline: boolean; hasBattery: boolean; batteryPercent: number };
  systemProxy: { enabled: boolean; server: string };
  tun: { present: boolean; name: string };
  hardware?: HardwareLive | null;
  network?: NetworkInfo | null;
  proxyDetection?: ProxyDetectionStatus | null;
}

export interface CaptureOptions {
  countLoopback: boolean;
  cpuTdp: number | null;
  readSystemRecords: boolean;
}

function httpGetJson<T = unknown>(port: number, urlPath: string, token: string, timeoutMs = 2000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const req = http.get(
      {
        host: '127.0.0.1',
        port,
        path: urlPath,
        headers: { 'X-Auth-Token': token, Accept: 'application/json' },
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 160)}`));
            return;
          }
          try {
            resolve(JSON.parse(data) as T);
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        });
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('timeout'));
    });
    req.on('error', reject);
  });
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('no free port'))));
    });
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function helperCandidates(): string[] {
  const list: string[] = [];
  if (app.isPackaged) list.push(path.join(process.resourcesPath, 'capture', 'NetScope.Capture.exe'));
  list.push(path.join(app.getAppPath(), 'capture', 'publish', 'NetScope.Capture.exe'));
  list.push(
    path.join(app.getAppPath(), 'capture', 'NetScope.Capture', 'bin', 'Release', 'net10.0', 'win-x64', 'NetScope.Capture.exe'),
  );
  list.push(path.join(app.getAppPath(), 'capture', 'NetScope.Capture', 'bin', 'Release', 'net10.0', 'NetScope.Capture.exe'));
  return list;
}

function envFlag(...names: string[]): string | undefined {
  for (const n of names) {
    const v = process.env[n];
    if (v && v.trim()) return v.trim();
  }
  return undefined;
}

export class CaptureService {
  private db: AppDatabase;
  private child: ChildProcess | null = null;
  private port = 0;
  private token = '';
  private stopping = false;
  private starting = false;
  private elevationDenied = false;
  private startRetryAt = 0;
  private retentionDays = 7;
  private options: CaptureOptions = { countLoopback: false, cpuTdp: null, readSystemRecords: true };

  ready = false;
  error: string | null = null;
  status: HelperStatus | null = null;
  live: RawLive | null = null;

  private liveBusy = false;
  private trafficBusy = false;
  private powerBusy = false;
  private hardwareBusy = false;
  private statusBusy = false;
  private liveFailures = 0;
  private statusFailures = 0;
  private lastStatusAt = 0;
  private lastLiveAt = 0;
  private lastTrafficAt = 0;
  private lastPowerAt = 0;
  private lastHardwareAt = 0;
  private lastHardwareMinute = 0;
  private lastSystemTrafficAt = 0;
  private lastRiskAt = 0;
  private fullPowerPending = true;
  private fullHardwarePending = true;
  private fullSystemTrafficPending = true;
  private timers: NodeJS.Timeout[] = [];
  private started = false;
  private restarting = false;
  private restartPending = false;
  private systemTrafficBusy = false;
  private riskBusy = false;
  /** 界面是否可见（活动）：不可见时降低轮询频率 */
  private active = true;
  private lastLivePollAt = 0;
  private lastHardwarePollAt = 0;

  constructor(db: AppDatabase, retentionDays: number, options?: Partial<CaptureOptions>) {
    this.db = db;
    this.retentionDays = retentionDays;
    if (options) this.options = { ...this.options, ...options };
  }

  setOptions(options: Partial<CaptureOptions>): void {
    this.options = { ...this.options, ...options };
  }

  getOptions(): CaptureOptions {
    return { ...this.options };
  }

  setRetention(days: number): void {
    this.retentionDays = Math.max(1, Math.min(36500, Math.round(days)));
    this.fullPowerPending = true;
    this.fullHardwarePending = true;
  }

  start(): void {
    if (this.stopping) return;
    if (this.started) return;
    this.started = true;
    this.timers.push(setInterval(() => void this.healthTick(), 2000));
    this.timers.push(
      setInterval(() => {
        if (this.active || Date.now() - this.lastLivePollAt >= 2000) {
          this.lastLivePollAt = Date.now();
          void this.pollLive();
        }
      }, 1000),
    );
    this.timers.push(setInterval(() => {
      if (this.active || Date.now() - this.lastTrafficAt >= 15000) void this.pollTraffic();
    }, 2000));
    this.timers.push(setInterval(() => {
      if (this.active || Date.now() - this.lastPowerAt >= 60000) void this.pollPower();
    }, 15000));
    this.timers.push(
      setInterval(() => {
        if (this.active || Date.now() - this.lastHardwarePollAt >= 60000) {
          this.lastHardwarePollAt = Date.now();
          void this.pollHardware();
        }
      }, 3000),
    );
    this.timers.push(setInterval(() => {
      if (this.active || Date.now() - this.lastSystemTrafficAt >= 300000) void this.pollSystemTraffic();
    }, 60000));
    this.timers.push(setInterval(() => {
      if (this.active || Date.now() - this.lastRiskAt >= 15000) void this.pollRisk();
    }, 3000));
    void this.launch();
  }

  setActive(active: boolean): void {
    this.active = active;
    if (active) {
      this.lastLivePollAt = Date.now();
      this.lastHardwarePollAt = Date.now();
      void this.pollLive();
      void this.pollHardware();
    }
  }

  private async launch(): Promise<void> {
    if (this.stopping || this.starting || this.ready) return;
    this.starting = true;
    this.elevationDenied = false;
    try {
      const envExe = envFlag('NETSCOPE_HELPER_EXE', 'VERGESCOPE_HELPER_EXE');
      const exe = (envExe && fs.existsSync(envExe) ? envExe : null) ?? helperCandidates().find((p) => fs.existsSync(p));
      if (!exe) {
        this.error = '未找到采集服务程序 (NetScope.Capture.exe)，请先执行 capture:build 或重新安装应用。';
        this.starting = false;
        this.startRetryAt = Date.now() + 30000;
        return;
      }
      this.port = await getFreePort();
      this.token = crypto.randomBytes(16).toString('hex');
      const dataDir = app.getPath('userData');
      const args = [
        '--port',
        String(this.port),
        '--token',
        this.token,
        '--data-dir',
        dataDir,
        '--parent-pid',
        String(process.pid),
        '--proxy-ports',
        readProxyPorts().join(','),
      ];
      if (this.options.countLoopback) args.push('--count-loopback');
      if (this.options.cpuTdp != null && Number.isFinite(this.options.cpuTdp) && this.options.cpuTdp > 0) {
        args.push('--cpu-tdp', String(Math.round(this.options.cpuTdp)));
      }
      if (!this.options.readSystemRecords) args.push('--no-system-records');
      // 开发 / 测试环境可通过环境变量跳过 UAC 自提权（此时 ETW 与 SRUM 不可用，仅用于界面联调）
      if (envFlag('NETSCOPE_NO_ELEVATE', 'VERGESCOPE_NO_ELEVATE') === '1') args.push('--no-elevate');
      let exitCode: number | null = null;
      try {
        this.child = spawn(exe, args, { windowsHide: true, stdio: 'ignore', detached: false });
      } catch (err) {
        this.error = `无法启动采集服务：${err instanceof Error ? err.message : String(err)}`;
        this.starting = false;
        this.startRetryAt = Date.now() + 15000;
        return;
      }
      this.child.on('exit', (code) => {
        exitCode = code ?? -1;
        if (code === 3) {
          this.elevationDenied = true;
          this.error = '未获得管理员权限：请在 UAC 弹窗中点击“是”，或右键以管理员身份运行 NetScope。';
        }
        this.child = null;
      });
      this.child.on('error', (err) => {
        this.error = `采集服务进程错误：${err.message}`;
      });

      const deadline = Date.now() + 75000;
      while (Date.now() < deadline && !this.stopping) {
        if (this.elevationDenied) break;
        try {
          const st = await httpGetJson<HelperStatus>(this.port, '/status', this.token, 1200);
          if (st && st.ok) {
            this.onReady(st);
            return;
          }
        } catch {
          /* keep waiting for UAC / helper startup */
        }
        if (exitCode != null && exitCode !== 0 && exitCode !== 3) {
          this.error = `采集服务异常退出 (code ${exitCode})，请查看 ${path.join(dataDir, 'capture.log')}`;
          break;
        }
        await delay(500);
      }
      if (!this.stopping && !this.ready) {
        if (!this.error) {
          this.error = '采集服务启动超时：请确认已在 UAC 弹窗中允许管理员权限。';
        }
        this.starting = false;
        this.startRetryAt = Date.now() + (this.elevationDenied ? 600000 : 15000);
      }
    } catch (err) {
      this.error = `启动采集服务失败：${err instanceof Error ? err.message : String(err)}`;
      this.starting = false;
      this.startRetryAt = Date.now() + 15000;
    }
  }

  private onReady(st: HelperStatus): void {
    this.ready = true;
    this.starting = false;
    this.error = null;
    this.status = st;
    this.statusFailures = 0;
    this.liveFailures = 0;
    this.lastStatusAt = Date.now();
    this.applyHints(st);
    this.fullPowerPending = true;
    this.fullHardwarePending = true;
    this.lastHardwareMinute = 0;
    this.fullSystemTrafficPending = true;
    void this.pollTraffic();
    void this.pollLive();
    void this.pollPower();
    void this.pollHardware();
    void this.pollSystemTraffic();
  }

  private applyHints(st: HelperStatus): void {
    if (st.apps && st.apps.length) {
      try {
        this.db.applyAppHints(st.apps);
      } catch {
        /* ignore metadata errors */
      }
    }
  }

  private async healthTick(): Promise<void> {
    if (this.stopping) return;
    if (this.ready) {
      if (Date.now() - this.lastStatusAt < 5000 || this.statusBusy) return;
      this.statusBusy = true;
      try {
        const st = await httpGetJson<HelperStatus>(this.port, '/status', this.token, 2500);
        this.status = st;
        this.lastStatusAt = Date.now();
        this.statusFailures = 0;
        this.error = null;
        this.applyHints(st);
      } catch {
        this.statusFailures++;
        if (this.statusFailures >= 3) {
          this.markDisconnected('采集服务连接中断，正在尝试重新连接…');
        }
      } finally {
        this.statusBusy = false;
      }
      return;
    }
    if (this.starting) return;
    if (this.elevationDenied) return;
    if (Date.now() < this.startRetryAt) return;
    void this.launch();
  }

  private markDisconnected(message: string): void {
    this.ready = false;
    this.live = null;
    this.error = message;
    this.startRetryAt = Date.now() + 2500;
  }

  private async pollLive(): Promise<void> {
    if (!this.ready || this.liveBusy) return;
    this.liveBusy = true;
    try {
      const raw = await httpGetJson<RawLive>(
        this.port,
        `/live?active=${this.active ? 1 : 0}`,
        this.token,
        1500,
      );
      this.live = raw;
      this.lastLiveAt = Date.now();
      this.liveFailures = 0;
    } catch {
      this.liveFailures++;
      if (this.liveFailures >= 5 && this.ready) {
        this.markDisconnected('实时数据中断，正在尝试重新连接…');
      }
    } finally {
      this.liveBusy = false;
    }
  }

  private async pollTraffic(): Promise<void> {
    if (!this.ready || this.trafficBusy) return;
    this.trafficBusy = true;
    try {
      const currentMinute = minuteOf(Date.now());
      const since = currentMinute - 5;
      const data = await httpGetJson<{ now: number; buckets: (string | number)[][] }>(
        this.port,
        `/buckets?since=${since}`,
        this.token,
        2500,
      );
      if (Array.isArray(data.buckets) && data.buckets.length) {
        this.db.upsertTraffic(
          data.buckets.map((b) => ({
            appId: String(b[0]),
            minute: Number(b[1]),
            up: Number(b[2]) || 0,
            down: Number(b[3]) || 0,
            proxyUp: Number(b[4]) || 0,
            proxyDown: Number(b[5]) || 0,
          })),
        );
      }
      try {
        const conn = await httpGetJson<{ now: number; connections: (string | number)[][] }>(
          this.port,
          `/connections?since=${since}`,
          this.token,
          2500,
        );
        if (Array.isArray(conn.connections) && conn.connections.length) {
          this.db.upsertConnections(
            conn.connections.map((c) => ({
              appId: String(c[0]),
              minute: Number(c[1]),
              proto: String(c[2]),
              remoteIp: String(c[3]),
              remotePort: Number(c[4]) || 0,
              up: Number(c[5]) || 0,
              down: Number(c[6]) || 0,
              isProxy: Number(c[7]) === 1,
            })),
          );
        }
      } catch {
        /* connection details degrade independently from top-level traffic buckets */
      }
      this.lastTrafficAt = Date.now();
    } catch {
      /* transient; health tick handles disconnects */
    } finally {
      this.trafficBusy = false;
    }
  }

  private async pollSystemTraffic(): Promise<void> {
    if (!this.ready || this.systemTrafficBusy) return;
    if (!this.options.readSystemRecords) return;
    this.systemTrafficBusy = true;
    try {
      const data = await httpGetJson<{
        now: number;
        buckets: { appId?: string; app?: string; name?: string; path?: string; minute: number; upBytes?: number; downBytes?: number; up?: number; down?: number }[];
        stats?: unknown;
      }>(this.port, '/system-traffic', this.token, 15000);
      const rows = (data.buckets || [])
        .map((b) => ({
          appId: String(b.appId ?? b.app ?? ''),
          minute: Number(b.minute),
          upBytes: Number(b.upBytes ?? b.up ?? 0),
          downBytes: Number(b.downBytes ?? b.down ?? 0),
          name: b.name ?? null,
          path: b.path ?? null,
        }))
        .filter((r) => r.appId && Number.isFinite(r.minute));
      if (rows.length) this.db.replaceSystemTraffic(rows);
      this.lastSystemTrafficAt = Date.now();
      this.fullSystemTrafficPending = false;
    } catch {
      /* retried on next tick */
    } finally {
      this.systemTrafficBusy = false;
    }
  }

  private async pollRisk(): Promise<void> {
    if (!this.ready || this.riskBusy) return;
    this.riskBusy = true;
    try {
      const data = await httpGetJson<{
        events?: {
          ts: number;
          severity?: string;
          category?: string;
          action?: string;
          appName?: string;
          path?: string | null;
          pid?: number | null;
          detail?: string;
          cmdline?: string | null;
          source?: string;
          ruleId?: string;
          eventKey?: string;
        }[];
      }>(this.port, '/risk', this.token, 5000);
      if (Array.isArray(data.events) && data.events.length) {
        this.db.insertRiskEvents(
          data.events.map((e) => ({
            ts: Number(e.ts) || Date.now(),
            severity: e.severity ?? 'low',
            category: e.category ?? '',
            action: e.action ?? '',
            appName: e.appName ?? '',
            path: e.path ?? null,
            pid: e.pid ?? null,
            detail: e.detail ?? '',
            cmdline: e.cmdline ?? null,
            source: e.source ?? '',
            ruleId: e.ruleId ?? '',
            eventKey: e.eventKey,
          })),
        );
      }
      this.lastRiskAt = Date.now();
    } catch {
      /* retried on next tick */
    } finally {
      this.riskBusy = false;
    }
  }

  private async pollPower(): Promise<void> {
    if (!this.ready || this.powerBusy) return;
    const srum = this.status?.srum;
    if (srum && !srum.available && srum.error) return; // SRUM unavailable on this machine
    this.powerBusy = true;
    try {
      const currentMinute = minuteOf(Date.now());
      const cutoff = retentionCutoffMinute(this.retentionDays);
      const full = this.fullPowerPending;
      const since = full ? cutoff : Math.max(cutoff, currentMinute - 24 * 60);
      const data = await httpGetJson<{
        stats: unknown;
        buckets: {
          app: string;
          minute: number;
          totalMj: number;
          cpuMj: number;
          displayMj: number;
          diskMj: number;
          networkMj: number;
          otherMj: number;
          activeMs: number;
        }[];
      }>(this.port, `/power?since=${since}`, this.token, 32000);
      if (Array.isArray(data.buckets) && data.buckets.length) {
        let through = 0;
        for (const b of data.buckets) if (b.minute > through) through = b.minute;
        // 以 SRUM 快照为准做窗口内替换：SRUM 整点整理后，当前小时的实时行会被合并成
        // 一条小时级记录并从导出中消失；窗口替换会移除已消失的实时行，避免重复统计。
        this.db.syncPower(
          since,
          through,
          data.buckets.map((b) => ({
            appId: b.app,
            minute: b.minute,
            cpuMj: b.cpuMj,
            displayMj: b.displayMj,
            diskMj: b.diskMj,
            netMj: b.networkMj,
            otherMj: b.otherMj,
            totalMj: b.totalMj,
            activeMs: b.activeMs,
          })),
        );
      }
      this.lastPowerAt = Date.now();
      if (full) this.fullPowerPending = false;
    } catch {
      /* retried on next tick */
    } finally {
      this.powerBusy = false;
    }
  }

  private async pollHardware(): Promise<void> {
    if (!this.ready || this.hardwareBusy) return;
    const hw = this.status?.hardware;
    if (hw && !hw.available && hw.error) return;
    this.hardwareBusy = true;
    try {
      const currentMinute = minuteOf(Date.now());
      const cutoff = retentionCutoffMinute(this.retentionDays);
      const full = this.fullHardwarePending || !this.lastHardwareMinute;
      const since = full ? cutoff : Math.max(cutoff, Math.min(this.lastHardwareMinute - 1, currentMinute - 1));
      const data = await httpGetJson<{ now: number; buckets: HardwareRawRow[] }>(
        this.port,
        `/hardware-buckets?since=${since}`,
        this.token,
        5000,
      );
      if (Array.isArray(data.buckets) && data.buckets.length) {
        this.db.upsertHardware(data.buckets);
        for (const b of data.buckets) {
          const m = Number(b.minute);
          if (Number.isFinite(m) && m > this.lastHardwareMinute) this.lastHardwareMinute = m;
        }
      }
      this.lastHardwareAt = Date.now();
      if (full) this.fullHardwarePending = false;
    } catch {
      /* retried on next tick */
    } finally {
      this.hardwareBusy = false;
    }
  }

  requestFullPowerSync(): void {
    this.fullPowerPending = true;
    void this.pollPower();
  }

  requestFullHardwareSync(): void {
    this.fullHardwarePending = true;
    this.fullSystemTrafficPending = true;
    void this.pollHardware();
  }

  /**
   * 重启采集服务。多次调用会串行合并：正在重启时再次调用只标记 pending，
   * 等当前启动流程结束后再按最新 options 重启一次，避免连续切换设置时请求被丢弃。
   */
  async restart(): Promise<void> {
    if (this.restarting) {
      this.restartPending = true;
      return;
    }
    this.restarting = true;
    try {
      do {
        this.restartPending = false;
        await this.doRestartOnce();
      } while (this.restartPending && !this.stopping);
    } finally {
      this.restarting = false;
    }
  }

  private async doRestartOnce(): Promise<void> {
    // 首次启动或上一次重启的 launch 仍在进行时，先等它结束，避免与它的轮询竞争。
    const waitStart = Date.now();
    while (this.starting && Date.now() - waitStart < 10000) await delay(100);
    if (this.stopping) return;
    this.ready = false;
    this.starting = false;
    this.elevationDenied = false;
    this.startRetryAt = 0;
    this.error = null;
    this.live = null;
    this.status = null;
    this.fullPowerPending = true;
    this.fullHardwarePending = true;
    this.lastHardwareMinute = 0;
    if (this.port && this.token) {
      try {
        await httpGetJson(this.port, '/shutdown', this.token, 800);
      } catch {
        /* ignore */
      }
    }
    try {
      this.child?.kill();
    } catch {
      /* ignore */
    }
    this.child = null;
    await delay(300);
    await this.launch();
  }

  getLiveEnriched(): LiveSnapshot | null {
    if (!this.live) return null;
    const raw = this.live;
    const hw = raw.hardware ?? null;
    const cpuComp = hw?.components?.find((c) => c.id === 'cpu');
    const cpuWatts = cpuComp && cpuComp.watts > 0 ? cpuComp.watts : 0;
    return {
      ts: raw.ts,
      windowSec: raw.windowSec,
      totalUpRate: raw.totalUpRate,
      totalDownRate: raw.totalDownRate,
      totalProxyUpRate: raw.totalProxyUpRate ?? 0,
      totalProxyDownRate: raw.totalProxyDownRate ?? 0,
      apps: raw.apps.map((a) => {
        const meta = resolveAppMeta(a.app, { name: a.name, path: a.path });
        const cpuPercent = Number(a.cpuPercent) || 0;
        const powerWattsEst = cpuWatts > 0 && cpuPercent > 0 ? Math.round(((cpuPercent / 100) * cpuWatts) * 100) / 100 : 0;
        return {
          app: a.app,
          name: meta.name,
          path: a.path || meta.path || '',
          upRate: a.upRate,
          downRate: a.downRate,
          proxyUpRate: Number(a.proxyUpRate) || 0,
          proxyDownRate: Number(a.proxyDownRate) || 0,
          cpuPercent,
          powerWattsEst,
        };
      }),
      cpu: raw.cpu,
      power: raw.power,
      systemProxy: raw.systemProxy,
      tun: raw.tun,
      hardware: hw,
      network: normalizeNetwork(raw.network),
      proxyDetection: raw.proxyDetection ?? null,
    };
  }

  /**
   * 轻量高频指标：只读已缓存对象上的少数字段，不遍历/映射 apps（getLiveEnriched 每次会为所有应用新建数组对象）。
   * 供每秒级托盘、悬浮窗推送和设置页预览使用，避免长跑时周期性 GC 尖峰。
   */
  getOverlayMetrics(): {
    cpu: number | null;
    memPercent: number | null;
    memUsedGb: number | null;
    memTotalGb: number | null;
    gpu: number | null;
    powerWatts: number | null;
    upRate: number;
    downRate: number;
    systemProxyEnabled: boolean;
    systemProxyServer: string;
  } | null {
    const raw = this.live;
    if (!raw) return null;
    const sensors = (raw.hardware?.sensors ?? {}) as Record<string, unknown>;
    const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    return {
      cpu: num(raw.cpu?.totalPercent),
      memPercent: num(sensors.memoryUsagePercent),
      memUsedGb: num(sensors.memoryUsedGb),
      memTotalGb: num(sensors.memoryTotalGb),
      gpu: num(sensors.gpuUtilPercent),
      powerWatts: num(raw.hardware?.totalWatts),
      upRate: raw.totalUpRate ?? 0,
      downRate: raw.totalDownRate ?? 0,
      systemProxyEnabled: Boolean(raw.systemProxy?.enabled),
      systemProxyServer: raw.systemProxy?.server ?? '',
    };
  }

  getSummary(): Record<string, unknown> {
    return {
      ready: this.ready,
      starting: this.starting,
      error: this.error,
      elevationDenied: this.elevationDenied,
      helperVersion: this.status?.version ?? null,
      elevated: this.status?.elevated ?? false,
      etw: this.status?.etw ?? null,
      srum: this.status?.srum ?? null,
      power: this.status?.power ?? null,
      systemProxy: this.status?.systemProxy ?? null,
      tun: this.status?.tun ?? null,
      network: normalizeNetwork(this.status?.network),
      proxyDetection: this.status?.proxyDetection ?? null,
      hardware: this.status?.hardware ?? null,
      risk: this.status?.risk ?? null,
      lastLiveAt: this.lastLiveAt,
      lastTrafficAt: this.lastTrafficAt,
      lastPowerAt: this.lastPowerAt,
      lastHardwareAt: this.lastHardwareAt,
      lastSystemTrafficAt: this.lastSystemTrafficAt,
      lastRiskAt: this.lastRiskAt,
      port: this.port || null,
    };
  }

  async stop(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    // best-effort final data flush
    if (this.ready) {
      try {
        await this.pollTraffic();
      } catch {
        /* ignore */
      }
      try {
        await this.pollHardware();
      } catch {
        /* ignore */
      }
    }
    if (this.port && this.token) {
      try {
        await httpGetJson(this.port, '/shutdown', this.token, 800);
      } catch {
        /* ignore */
      }
    }
    // Wait for the helper to finish its own graceful shutdown (ETW session + LHM driver
    // cleanup) before the hard-kill fallback. A fixed 150ms delay raced the helper's
    // 150ms shutdown signal and could kill it first, leaving an orphan ETW session.
    const quitDeadline = Date.now() + 3000;
    while (this.child && Date.now() < quitDeadline) await delay(50);
    try {
      this.child?.kill();
    } catch {
      /* ignore */
    }
  }
}

export type { ProxySoftwareStatus };
