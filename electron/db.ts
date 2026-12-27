import { DatabaseSync, StatementSync } from 'node:sqlite';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { canonicalAppId, resolveAppMeta } from './names';

export type RangePreset = 'today' | 'yesterday' | 'last7' | 'last30' | 'lastN' | 'custom';

export interface RangeQuery {
  preset?: RangePreset;
  from?: string;
  to?: string;
  /** preset === 'lastN' 时使用：最近 N 天（含今天） */
  days?: number;
}

export interface RangeDay {
  dateKey: string;
  startMinute: number;
  endMinute: number;
  label: string;
  dayOfMonth: number;
  weekday: string;
}

export interface ResolvedRange {
  preset: string;
  fromMinute: number;
  toMinute: number;
  fromDate: string;
  toDate: string;
  days: RangeDay[];
  granularity: 'hour' | 'day';
  singleDay: boolean;
}

export interface TrafficBucket {
  key: string;
  label: string;
  startMinute: number;
  up: number;
  down: number;
  proxyUp: number;
  proxyDown: number;
  directUp: number;
  directDown: number;
  total: number;
  /** 系统记录（SRUM）回填的字节数（本软件无记录时段） */
  systemUp?: number;
  systemDown?: number;
  /** 本软件 ETW 实测的字节数（total 中不含系统记录的部分） */
  ownUp?: number;
  ownDown?: number;
}

export interface TrafficApp {
  appId: string;
  name: string;
  path: string | null;
  up: number;
  down: number;
  /** 本软件 ETW 实测部分；systemUp/systemDown 为系统记录回填部分。 */
  ownUp?: number;
  ownDown?: number;
  ownTotal?: number;
  systemUp?: number;
  systemDown?: number;
  systemTotal?: number;
  proxyUp: number;
  proxyDown: number;
  directUp: number;
  directDown: number;
  total: number;
  share: number;
}

export interface TrafficSummary {
  range: ResolvedRange;
  buckets: TrafficBucket[];
  apps: TrafficApp[];
  totalUp: number;
  totalDown: number;
  total: number;
  proxyUp: number;
  proxyDown: number;
  proxyTotal: number;
  directUp: number;
  directDown: number;
  directTotal: number;
  peak: { label: string; total: number } | null;
  systemUpBytes?: number;
  systemDownBytes?: number;
  /** 本软件 ETW 实测部分（不含系统记录回填） */
  ownUpBytes?: number;
  ownDownBytes?: number;
  ownTotal?: number;
  systemTotal?: number;
  systemEnabled?: boolean;
  /** 本软件自有流量记录的起点（epoch 分钟）；系统记录只回填此前的时段。 */
  trafficSinceMinute?: number;
}

export interface AppTrafficDetailMinute {
  minute: number;
  up: number;
  down: number;
  total: number;
  proxyUp: number;
  proxyDown: number;
}

export interface AppTrafficDetail {
  range: ResolvedRange;
  app: TrafficApp;
  buckets: TrafficBucket[];
  /** 该应用流量最高的 30 个分钟记录（仅本软件 ETW 实测） */
  minutes: AppTrafficDetailMinute[];
  /** 按远端地址汇总的连接级流量去向（v1.2.4 起采集，旧历史没有此数据） */
  connections: AppConnectionEndpoint[];
}

export interface AppConnectionEndpoint {
  remoteIp: string;
  remotePort: number;
  proto: string;
  isProxy: boolean;
  up: number;
  down: number;
  total: number;
  activeMinutes: number;
  firstMinute: number;
  lastMinute: number;
}

export interface PowerBucket {
  key: string;
  label: string;
  startMinute: number;
  totalMj: number;
  cpuMj: number;
  displayMj: number;
  diskMj: number;
  netMj: number;
  otherMj: number;
  activeMs: number;
}

export interface PowerApp {
  appId: string;
  name: string;
  path: string | null;
  totalMj: number;
  cpuMj: number;
  displayMj: number;
  diskMj: number;
  netMj: number;
  otherMj: number;
  activeMs: number;
  share: number;
}

export interface PowerSummary {
  range: ResolvedRange;
  buckets: PowerBucket[];
  apps: PowerApp[];
  totalMj: number;
  cpuMj: number;
  displayMj: number;
  diskMj: number;
  netMj: number;
  otherMj: number;
  activeMs: number;
  peak: { label: string; totalMj: number } | null;
}

export interface HardwareRawRow {
  minute: number;
  component: string;
  wattsAvg: number;
  wattsMax: number;
  energyWh: number;
  source: string;
  tempC: number | null;
}

export interface HardwareBattery {
  hasBattery: boolean;
  acOnline: boolean;
  percent: number;
  rateW: number;
  source: string;
  detail: string;
}

export interface HardwareComponentSummary {
  id: string;
  component: string;
  label: string;
  energyWh: number;
  avgWatts: number;
  maxWatts: number;
  peakWatts: number;
  source: 'measured' | 'estimated' | 'mixed' | 'unavailable';
  tempC: number | null;
  share: number;
}

export interface HardwareBucket {
  key: string;
  label: string;
  startMinute: number;
  components: Record<string, number>;
  totalWh: number;
  avgWatts: number;
  maxWatts: number;
  energyWh: number;
}

export interface HardwareSummary {
  range: ResolvedRange;
  buckets: HardwareBucket[];
  components: HardwareComponentSummary[];
  totalWh: number;
  avgWatts: number;
  maxWatts: number;
  energyWh: number;
  sampleCount: number;
  available: boolean;
  active: boolean;
  backend: string;
  error: string | null;
  battery: HardwareBattery | null;
  measuredComponents: string[];
  estimatedComponents: string[];
  hasData: boolean;
  systemFallbackWh?: number;
  systemFallbackMinutes?: number;
  systemRecordsEnabled?: boolean;
}

export interface StorageStats {
  trafficRows: number;
  powerRows: number;
  hardwareRows: number;
  appCount: number;
  trafficMinMinute: number | null;
  trafficMaxMinute: number | null;
  powerMinMinute: number | null;
  powerMaxMinute: number | null;
  hardwareMinMinute: number | null;
  hardwareMaxMinute: number | null;
  dbBytes: number;
  file: string;
  systemTrafficRows?: number;
  systemMinMinute?: number | null;
  systemMaxMinute?: number | null;
  riskRows?: number;
  riskMinMinute?: number | null;
  riskMaxMinute?: number | null;
}

export interface PeriodStats {
  days: number;
  fromMinute: number;
  toMinute: number;
  fromDate: string;
  toDate: string;
  trafficUp: number;
  trafficDown: number;
  trafficSystemUp: number;
  trafficSystemDown: number;
  powerWh: number;
  powerSystemWh: number;
  hardwareWh: number;
  softwareWh: number;
  systemRecordsEnabled: boolean;
}

export type RiskSeverity = 'high' | 'medium' | 'low';

export interface RiskEventRow {
  ts: number;
  minute: number;
  severity: RiskSeverity;
  category: string;
  action: string;
  appName: string;
  path: string | null;
  pid: number | null;
  detail: string;
  cmdline: string | null;
  source: string;
  ruleId: string;
  eventKey: string;
}

export interface RiskStats {
  total: number;
  high: number;
  medium: number;
  low: number;
  lastTs: number | null;
}

export interface RiskEventInput {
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
}

export interface AppHint {
  id: string;
  name?: string;
  path?: string | null;
}

const DAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export const HARDWARE_COMPONENTS: { id: string; label: string }[] = [
  { id: 'cpu', label: 'CPU' },
  { id: 'gpu', label: 'GPU' },
  { id: 'memory', label: '内存' },
  { id: 'storage', label: '存储' },
  { id: 'other', label: '其他硬件' },
];

const HARDWARE_LABELS: Record<string, string> = {
  cpu: 'CPU',
  gpu: 'GPU',
  memory: '内存',
  storage: '存储',
  other: '其他硬件',
};

export function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n);
}

export function localDayStartMs(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function addLocalDays(ms: number, days: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
}

export function dateKeyOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function parseDateKey(s: string | undefined): number | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return dt.getTime();
}

export function minuteOf(ms: number): number {
  return Math.floor(ms / 60000);
}

export function retentionCutoffMinute(retentionDays: number, nowMs: number = Date.now()): number {
  const days = Math.max(1, Math.min(36500, Math.round(retentionDays)));
  const start = addLocalDays(localDayStartMs(nowMs), -(days - 1));
  return Math.floor(start / 60000);
}

export function resolveRange(q: RangeQuery, retentionDays: number, nowMs: number = Date.now()): ResolvedRange {
  const daysKept = Math.max(1, Math.min(36500, Math.round(retentionDays)));
  const todayStart = localDayStartMs(nowMs);
  const tomorrowStart = addLocalDays(todayStart, 1);
  const earliest = addLocalDays(todayStart, -(daysKept - 1));
  let preset: string = q.preset ?? 'today';
  let fromMs = todayStart;
  let toMs = tomorrowStart;

  if (preset === 'yesterday') {
    fromMs = addLocalDays(todayStart, -1);
    toMs = todayStart;
  } else if (preset === 'last7') {
    fromMs = addLocalDays(todayStart, -6);
    toMs = tomorrowStart;
  } else if (preset === 'last30') {
    fromMs = addLocalDays(todayStart, -29);
    toMs = tomorrowStart;
  } else if (preset === 'lastN') {
    const n = Math.max(1, Math.min(36500, Math.round(q.days ?? 7)));
    fromMs = addLocalDays(todayStart, -(n - 1));
    toMs = tomorrowStart;
  } else if (preset === 'custom') {
    const f = parseDateKey(q.from);
    const t = parseDateKey(q.to);
    if (f != null && t != null) {
      fromMs = localDayStartMs(f);
      toMs = addLocalDays(localDayStartMs(t), 1);
      if (fromMs > toMs) {
        const tmp = fromMs;
        fromMs = localDayStartMs(t);
        toMs = addLocalDays(localDayStartMs(f), 1);
        void tmp;
      }
    } else {
      preset = 'today';
    }
  } else {
    preset = 'today';
  }

  if (fromMs < earliest) fromMs = earliest;
  if (toMs > tomorrowStart) toMs = tomorrowStart;
  if (fromMs >= toMs) {
    fromMs = todayStart;
    toMs = tomorrowStart;
    preset = 'today';
  }

  const days: RangeDay[] = [];
  let cursor = fromMs;
  let safety = 0;
  while (cursor < toMs && safety < 36500) {
    const next = addLocalDays(cursor, 1);
    const d = new Date(cursor);
    days.push({
      dateKey: dateKeyOf(cursor),
      startMinute: Math.floor(cursor / 60000),
      endMinute: Math.floor(next / 60000),
      label: `${d.getMonth() + 1}/${d.getDate()}`,
      dayOfMonth: d.getDate(),
      weekday: DAY_NAMES[d.getDay()],
    });
    cursor = next;
    safety++;
  }

  const singleDay = days.length === 1;
  return {
    preset,
    fromMinute: Math.floor(fromMs / 60000),
    toMinute: Math.floor(toMs / 60000),
    fromDate: dateKeyOf(fromMs),
    toDate: dateKeyOf(toMs - 1),
    days,
    granularity: singleDay ? 'hour' : 'day',
    singleDay,
  };
}

interface AppRow {
  id: string;
  path: string | null;
  name: string;
  first_seen: number;
  last_seen: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS apps (
  id TEXT PRIMARY KEY,
  path TEXT,
  name TEXT NOT NULL,
  first_seen INTEGER NOT NULL DEFAULT 0,
  last_seen INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS traffic (
  app_id TEXT NOT NULL,
  minute INTEGER NOT NULL,
  up_bytes INTEGER NOT NULL DEFAULT 0,
  down_bytes INTEGER NOT NULL DEFAULT 0,
  proxy_up INTEGER NOT NULL DEFAULT 0,
  proxy_down INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (app_id, minute)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS connection_traffic (
  app_id TEXT NOT NULL,
  minute INTEGER NOT NULL,
  proto TEXT NOT NULL,
  remote_ip TEXT NOT NULL,
  remote_port INTEGER NOT NULL DEFAULT 0,
  is_proxy INTEGER NOT NULL DEFAULT 0,
  up_bytes INTEGER NOT NULL DEFAULT 0,
  down_bytes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (app_id, minute, proto, remote_ip, remote_port, is_proxy)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_connection_traffic_minute ON connection_traffic(minute);
CREATE TABLE IF NOT EXISTS power (
  app_id TEXT NOT NULL,
  minute INTEGER NOT NULL,
  cpu_mj INTEGER NOT NULL DEFAULT 0,
  display_mj INTEGER NOT NULL DEFAULT 0,
  disk_mj INTEGER NOT NULL DEFAULT 0,
  net_mj INTEGER NOT NULL DEFAULT 0,
  other_mj INTEGER NOT NULL DEFAULT 0,
  total_mj INTEGER NOT NULL DEFAULT 0,
  active_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (app_id, minute)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS hardware_power (
  minute INTEGER NOT NULL,
  component TEXT NOT NULL,
  watts_avg REAL NOT NULL DEFAULT 0,
  watts_max REAL NOT NULL DEFAULT 0,
  energy_wh REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'estimated',
  temp_c REAL,
  PRIMARY KEY (minute, component)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_traffic_minute ON traffic(minute);
CREATE INDEX IF NOT EXISTS idx_power_minute ON power(minute);
CREATE INDEX IF NOT EXISTS idx_hardware_minute ON hardware_power(minute);
CREATE INDEX IF NOT EXISTS idx_traffic_minute_cover ON traffic(minute, up_bytes, down_bytes, proxy_up, proxy_down);
CREATE INDEX IF NOT EXISTS idx_traffic_app_cover ON traffic(app_id, minute, up_bytes, down_bytes, proxy_up, proxy_down);
CREATE INDEX IF NOT EXISTS idx_power_minute_cover ON power(minute, cpu_mj, display_mj, disk_mj, net_mj, other_mj, total_mj, active_ms);
CREATE INDEX IF NOT EXISTS idx_power_app_cover ON power(app_id, minute, cpu_mj, display_mj, disk_mj, net_mj, other_mj, total_mj, active_ms);
CREATE TABLE IF NOT EXISTS system_traffic (
  app_id TEXT NOT NULL,
  minute INTEGER NOT NULL,
  up_bytes INTEGER NOT NULL DEFAULT 0,
  down_bytes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (app_id, minute)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_system_traffic_minute ON system_traffic(minute);
CREATE TABLE IF NOT EXISTS risk_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  minute INTEGER NOT NULL,
  severity TEXT NOT NULL DEFAULT 'low',
  category TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT '',
  app_name TEXT NOT NULL DEFAULT '',
  path TEXT,
  pid INTEGER,
  detail TEXT NOT NULL DEFAULT '',
  cmdline TEXT,
  source TEXT NOT NULL DEFAULT '',
  rule_id TEXT NOT NULL DEFAULT '',
  event_key TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_risk_events_ts ON risk_events(ts);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

interface MinuteTotal {
  minute: number;
  watts: number;
  energyWh: number;
}

export class AppDatabase {
  private db: DatabaseSync;
  private stmtUpsertTraffic: StatementSync;
  private stmtUpsertConnection: StatementSync;
  private stmtUpsertPower: StatementSync;
  private stmtUpsertHardware: StatementSync;
  private stmtGetApp: StatementSync;
  private stmtInsertApp: StatementSync;
  private stmtUpdateHint: StatementSync;
  private trafficBoundaryMinute: number | null = null;

  constructor(public readonly file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec(SCHEMA);
    this.migrate();
    this.getTrafficBoundaryMinute();

    this.stmtUpsertTraffic = this.db.prepare(
      `INSERT INTO traffic(app_id, minute, up_bytes, down_bytes, proxy_up, proxy_down) VALUES(?, ?, ?, ?, ?, ?)
       ON CONFLICT(app_id, minute) DO UPDATE SET up_bytes = excluded.up_bytes, down_bytes = excluded.down_bytes,
         proxy_up = excluded.proxy_up, proxy_down = excluded.proxy_down`,
    );
    this.stmtUpsertConnection = this.db.prepare(
      `INSERT INTO connection_traffic(app_id, minute, proto, remote_ip, remote_port, is_proxy, up_bytes, down_bytes)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(app_id, minute, proto, remote_ip, remote_port, is_proxy) DO UPDATE SET
         up_bytes = excluded.up_bytes, down_bytes = excluded.down_bytes`,
    );
    this.stmtUpsertPower = this.db.prepare(
      `INSERT INTO power(app_id, minute, cpu_mj, display_mj, disk_mj, net_mj, other_mj, total_mj, active_ms)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(app_id, minute) DO UPDATE SET
         cpu_mj = excluded.cpu_mj, display_mj = excluded.display_mj, disk_mj = excluded.disk_mj,
         net_mj = excluded.net_mj, other_mj = excluded.other_mj, total_mj = excluded.total_mj,
         active_ms = excluded.active_ms`,
    );
    this.stmtUpsertHardware = this.db.prepare(
      `INSERT INTO hardware_power(minute, component, watts_avg, watts_max, energy_wh, source, temp_c)
       VALUES(?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(minute, component) DO UPDATE SET
         watts_avg = excluded.watts_avg, watts_max = excluded.watts_max, energy_wh = excluded.energy_wh,
         source = excluded.source, temp_c = excluded.temp_c`,
    );
    this.stmtGetApp = this.db.prepare('SELECT id, path, name, first_seen, last_seen FROM apps WHERE id = ?');
    this.stmtInsertApp = this.db.prepare(
      'INSERT INTO apps(id, path, name, first_seen, last_seen) VALUES(?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING',
    );
    this.stmtUpdateHint = this.db.prepare(
      `UPDATE apps SET path = COALESCE(?, path), name = ?, last_seen = MAX(last_seen, ?) WHERE id = ?`,
    );
  }

  /** 旧版数据库升级：为 traffic 表补充代理流量列。 */
  private migrate(): void {
    const cols = this.db.prepare('PRAGMA table_info(traffic)').all() as unknown as { name: string }[];
    const names = new Set(cols.map((c) => c.name));
    if (!names.has('proxy_up')) {
      this.db.exec('ALTER TABLE traffic ADD COLUMN proxy_up INTEGER NOT NULL DEFAULT 0');
    }
    if (!names.has('proxy_down')) {
      this.db.exec('ALTER TABLE traffic ADD COLUMN proxy_down INTEGER NOT NULL DEFAULT 0');
    }
  }

  /**
   * 本软件自有流量记录的起点（分钟）。
   * 系统记录（SRUM）只回填这之前的时段：本软件开始 ETW 记录之后一律以本软件数据为准，
   * 不再用系统记录补差，避免同一份流量被重复计算。
   */
  getTrafficBoundaryMinute(): number {
    if (this.trafficBoundaryMinute != null) return this.trafficBoundaryMinute;
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'traffic_since_minute'").get() as unknown as
      | { value: string }
      | undefined;
    if (row) {
      const n = Number(row.value);
      if (Number.isFinite(n)) return (this.trafficBoundaryMinute = n);
    }
    const m = this.db.prepare('SELECT MIN(minute) AS m FROM traffic').get() as unknown as { m: number | null };
    const v = m.m == null ? Math.floor(Date.now() / 60000) : Number(m.m);
    this.db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('traffic_since_minute', ?)").run(String(v));
    return (this.trafficBoundaryMinute = v);
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      /* ignore */
    }
  }

  private inTransaction(fn: () => void): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      fn();
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* ignore */
      }
      throw err;
    }
  }

  ensureApps(ids: string[], atMs: number = Date.now()): void {
    const now = Math.floor(atMs / 1000);
    for (const raw of ids) {
      const id = canonicalAppId(raw);
      if (!id) continue;
      if (this.stmtGetApp.get(id)) continue;
      const meta = resolveAppMeta(id);
      this.stmtInsertApp.run(id, meta.path, meta.name, now, now);
    }
  }

  applyAppHints(hints: AppHint[]): void {
    if (!hints.length) return;
    const now = Math.floor(Date.now() / 1000);
    this.inTransaction(() => {
      for (const h of hints) {
        const id = canonicalAppId(h.id);
        if (!id) continue;
        const meta = resolveAppMeta(id, { name: h.name, path: h.path ?? null });
        const existing = this.stmtGetApp.get(id) as unknown as AppRow | undefined;
        if (!existing) {
          this.stmtInsertApp.run(id, meta.path, meta.name, now, now);
          continue;
        }
        let newPath: string | null = meta.path;
        if (existing.path && newPath && existing.path.toLowerCase() === newPath.toLowerCase() && existing.path !== newPath) {
          newPath = existing.path; // keep the nicer original casing
        }
        const newName = meta.name;
        if (existing.path !== newPath || existing.name !== newName) {
          this.stmtUpdateHint.run(newPath, newName, now, id);
        }
      }
    });
  }

  upsertTraffic(
    rows: { appId: string; minute: number; up: number; down: number; proxyUp?: number; proxyDown?: number }[],
  ): number {
    if (!rows.length) return 0;
    const clean = rows
      .map((r) => {
        const up = Math.max(0, Math.round(r.up));
        const down = Math.max(0, Math.round(r.down));
        const pUp = Math.min(up, Math.max(0, Math.round(r.proxyUp ?? 0)));
        const pDown = Math.min(down, Math.max(0, Math.round(r.proxyDown ?? 0)));
        return {
          appId: canonicalAppId(r.appId),
          minute: Math.floor(r.minute),
          up,
          down,
          proxyUp: pUp,
          proxyDown: pDown,
        };
      })
      .filter((r) => r.appId && Number.isFinite(r.minute));
    if (!clean.length) return 0;
    const now = Date.now();
    this.inTransaction(() => {
      for (const r of clean) {
        const id = r.appId;
        if (!this.stmtGetApp.get(id)) {
          const meta = resolveAppMeta(id);
          this.stmtInsertApp.run(id, meta.path, meta.name, Math.floor(now / 1000), Math.floor(now / 1000));
        }
        this.stmtUpsertTraffic.run(id, r.minute, r.up, r.down, r.proxyUp, r.proxyDown);
      }
    });
    return clean.length;
  }

  /** 连接级流量明细（按 app + 分钟 + 远端地址聚合）批量写入。 */
  upsertConnections(
    rows: {
      appId: string;
      minute: number;
      proto: string;
      remoteIp: string;
      remotePort: number;
      up: number;
      down: number;
      isProxy?: boolean;
    }[],
  ): number {
    if (!rows.length) return 0;
    const clean = rows
      .map((r) => ({
        appId: canonicalAppId(r.appId),
        minute: Math.floor(Number(r.minute)),
        proto: String(r.proto || '').toLowerCase().slice(0, 8),
        remoteIp: String(r.remoteIp || '').trim().slice(0, 64),
        remotePort: Math.max(0, Math.min(65535, Math.floor(Number(r.remotePort) || 0))),
        isProxy: r.isProxy ? 1 : 0,
        up: Math.max(0, Math.round(Number(r.up) || 0)),
        down: Math.max(0, Math.round(Number(r.down) || 0)),
      }))
      .filter((r) => r.appId && Number.isFinite(r.minute) && r.remoteIp.length > 0 && r.proto.length > 0 && r.remotePort > 0);
    if (!clean.length) return 0;
    const now = Date.now();
    this.inTransaction(() => {
      for (const r of clean) {
        if (!this.stmtGetApp.get(r.appId)) {
          const meta = resolveAppMeta(r.appId);
          this.stmtInsertApp.run(r.appId, meta.path, meta.name, Math.floor(now / 1000), Math.floor(now / 1000));
        }
        this.stmtUpsertConnection.run(r.appId, r.minute, r.proto, r.remoteIp, r.remotePort, r.isProxy, r.up, r.down);
      }
    });
    return clean.length;
  }

  upsertPower(
    rows: {
      appId: string;
      minute: number;
      cpuMj: number;
      displayMj: number;
      diskMj: number;
      netMj: number;
      otherMj: number;
      totalMj: number;
      activeMs: number;
    }[],
  ): number {
    if (!rows.length) return 0;
    const clean = rows
      .map((r) => ({
        appId: canonicalAppId(r.appId),
        minute: Math.floor(r.minute),
        cpuMj: Math.max(0, Math.round(r.cpuMj)),
        displayMj: Math.max(0, Math.round(r.displayMj)),
        diskMj: Math.max(0, Math.round(r.diskMj)),
        netMj: Math.max(0, Math.round(r.netMj)),
        otherMj: Math.max(0, Math.round(r.otherMj)),
        totalMj: Math.max(0, Math.round(r.totalMj)),
        activeMs: Math.max(0, Math.round(r.activeMs)),
      }))
      .filter((r) => r.appId && Number.isFinite(r.minute));
    if (!clean.length) return 0;
    const now = Date.now();
    this.inTransaction(() => {
      for (const r of clean) {
        const id = r.appId;
        if (!this.stmtGetApp.get(id)) {
          const meta = resolveAppMeta(id);
          this.stmtInsertApp.run(id, meta.path, meta.name, Math.floor(now / 1000), Math.floor(now / 1000));
        }
        this.stmtUpsertPower.run(id, r.minute, r.cpuMj, r.displayMj, r.diskMj, r.netMj, r.otherMj, r.totalMj, r.activeMs);
      }
    });
    return clean.length;
  }

  /** 用 SRUM 网络使用快照整表替换 system_traffic（系统记录回填，非本软件实测）。 */
  replaceSystemTraffic(
    rows: { appId: string; minute: number; upBytes: number; downBytes: number; name?: string | null; path?: string | null }[],
  ): number {
    const clean = rows
      .map((r) => ({
        appId: canonicalAppId(r.appId || 'srum:unknown'),
        minute: Math.floor(r.minute),
        up: Math.max(0, Math.round(Number(r.upBytes) || 0)),
        down: Math.max(0, Math.round(Number(r.downBytes) || 0)),
        name: r.name || null,
        path: r.path || null,
      }))
      .filter((r) => r.appId && Number.isFinite(r.minute));
    this.inTransaction(() => {
      this.db.prepare('DELETE FROM system_traffic').run();
      const ins = this.db.prepare(
        'INSERT OR REPLACE INTO system_traffic (app_id, minute, up_bytes, down_bytes) VALUES (?, ?, ?, ?)',
      );
      const now = Math.floor(Date.now() / 1000);
      for (const r of clean) {
        if (!this.stmtGetApp.get(r.appId)) {
          const meta = resolveAppMeta(r.appId, { name: r.name ?? undefined, path: r.path ?? null });
          this.stmtInsertApp.run(r.appId, meta.path, meta.name, now, now);
        }
        ins.run(r.appId, r.minute, r.up, r.down);
      }
    });
    return clean.length;
  }

  /**
   * SRUM 的行为：当前小时的能耗以「每分钟实时行」出现，整点整理时这些实时行会
   * 被合并成一条小时级记录（时间戳为整理时刻），实时行随后从导出中消失。
   * 如果只做 INSERT/UPSERT，数据库会同时保留实时行与合并后的记录，造成重复统计。
   * 因此增量同步时以 SRUM 快照为准，先清空 [sinceMinute, throughMinute] 窗口，
   * 再写入快照中的行，这样被合并掉的实时行会被自动移除，不会重复计入。
   */
  syncPower(
    sinceMinute: number,
    throughMinute: number,
    rows: {
      appId: string;
      minute: number;
      cpuMj: number;
      displayMj: number;
      diskMj: number;
      netMj: number;
      otherMj: number;
      totalMj: number;
      activeMs: number;
    }[],
  ): number {
    const from = Math.floor(sinceMinute);
    const through = Math.floor(throughMinute);
    const clean = rows
      .map((r) => ({
        appId: canonicalAppId(r.appId),
        minute: Math.floor(r.minute),
        cpuMj: Math.max(0, Math.round(r.cpuMj)),
        displayMj: Math.max(0, Math.round(r.displayMj)),
        diskMj: Math.max(0, Math.round(r.diskMj)),
        netMj: Math.max(0, Math.round(r.netMj)),
        otherMj: Math.max(0, Math.round(r.otherMj)),
        totalMj: Math.max(0, Math.round(r.totalMj)),
        activeMs: Math.max(0, Math.round(r.activeMs)),
      }))
      .filter((r) => r.appId && Number.isFinite(r.minute) && r.minute >= from && r.minute <= through);
    if (!Number.isFinite(from) || !Number.isFinite(through) || through < from) return 0;
    const now = Date.now();
    // 高频整窗 DELETE+重插 20k 行会让主进程每秒 CPU 出现 ~0.5s 的尖峰。
    // 先和现有行比较：没有变化就直接返回；有变化只写差异行，并只删除 SRUM 快照中消失的行。
    const existingRows = this.db
      .prepare(
        `SELECT app_id AS appId, minute, cpu_mj AS cpuMj, display_mj AS displayMj, disk_mj AS diskMj,
                net_mj AS netMj, other_mj AS otherMj, total_mj AS totalMj, active_ms AS activeMs
         FROM power WHERE minute >= ? AND minute <= ?`,
      )
      .all(from, through) as unknown as {
        appId: string;
        minute: number;
        cpuMj: number;
        displayMj: number;
        diskMj: number;
        netMj: number;
        otherMj: number;
        totalMj: number;
        activeMs: number;
      }[];
    const existing = new Map<string, (typeof existingRows)[number]>();
    for (const r of existingRows) existing.set(`${r.appId}\u0000${r.minute}`, r);
    const incoming = new Set<string>();
    const changed: typeof clean = [];
    for (const r of clean) {
      const key = `${r.appId}\u0000${r.minute}`;
      incoming.add(key);
      const e = existing.get(key);
      if (
        !e ||
        e.cpuMj !== r.cpuMj ||
        e.displayMj !== r.displayMj ||
        e.diskMj !== r.diskMj ||
        e.netMj !== r.netMj ||
        e.otherMj !== r.otherMj ||
        e.totalMj !== r.totalMj ||
        e.activeMs !== r.activeMs
      ) {
        changed.push(r);
      }
    }
    const removed = existingRows.filter((e) => !incoming.has(`${e.appId}\u0000${e.minute}`));
    if (changed.length === 0 && removed.length === 0) return clean.length;
    this.inTransaction(() => {
      for (const r of changed) {
        const id = r.appId;
        if (!this.stmtGetApp.get(id)) {
          const meta = resolveAppMeta(id);
          this.stmtInsertApp.run(id, meta.path, meta.name, Math.floor(now / 1000), Math.floor(now / 1000));
        }
        this.stmtUpsertPower.run(id, r.minute, r.cpuMj, r.displayMj, r.diskMj, r.netMj, r.otherMj, r.totalMj, r.activeMs);
      }
      const deletePower = this.db.prepare('DELETE FROM power WHERE app_id = ? AND minute = ?');
      for (const e of removed) deletePower.run(e.appId, e.minute);
    });
    return clean.length;
  }

  upsertHardware(rows: HardwareRawRow[]): number {
    if (!rows.length) return 0;
    const clean = rows
      .map((r) => ({
        minute: Math.floor(r.minute),
        component: String(r.component || '').toLowerCase(),
        wattsAvg: Math.max(0, Number(r.wattsAvg) || 0),
        wattsMax: Math.max(0, Number(r.wattsMax) || 0),
        energyWh: Math.max(0, Number(r.energyWh) || 0),
        source: r.source === 'measured' ? 'measured' : 'estimated',
        tempC: r.tempC == null || !Number.isFinite(Number(r.tempC)) ? null : Number(r.tempC),
      }))
      .filter((r) => r.component && Number.isFinite(r.minute));
    if (!clean.length) return 0;
    this.inTransaction(() => {
      for (const r of clean) {
        this.stmtUpsertHardware.run(r.minute, r.component, r.wattsAvg, r.wattsMax, r.energyWh, r.source, r.tempC);
      }
    });
    return clean.length;
  }

  getAppsMap(): Map<string, AppRow> {
    const rows = this.db.prepare('SELECT id, path, name, first_seen, last_seen FROM apps').all() as unknown as AppRow[];
    const map = new Map<string, AppRow>();
    for (const r of rows) map.set(r.id, r);
    return map;
  }

  /** 获取应用的可执行文件路径（供流量限制按应用生效）。 */
  getAppPath(appId: string): string | null {
    const row = this.db.prepare('SELECT path FROM apps WHERE id = ?').get(appId) as { path: string | null } | undefined;
    if (row?.path) return row.path;
    return resolveAppMeta(appId).path;
  }

  /** 某应用自 sinceMinute（含）起的本地流量合计（字节，up+down）。 */
  getTrafficUsageSince(appId: string, sinceMinute: number): number {
    const row = this.db
      .prepare(
        'SELECT COALESCE(SUM(up_bytes), 0) + COALESCE(SUM(down_bytes), 0) AS total FROM traffic WHERE app_id = ? AND minute >= ?',
      )
      .get(appId, Math.max(0, Math.floor(sinceMinute))) as { total: number } | undefined;
    return Number(row?.total) || 0;
  }

  private appLabel(appId: string, apps: Map<string, AppRow>): { name: string; path: string | null } {
    const row = apps.get(appId);
    if (row) return { name: row.name, path: row.path };
    const meta = resolveAppMeta(appId);
    return { name: meta.name, path: meta.path };
  }

  private emptyTrafficBuckets(range: ResolvedRange): { buckets: TrafficBucket[]; hourStarts: number[] } {
    const buckets: TrafficBucket[] = [];
    const hourStarts: number[] = [];
    if (range.singleDay) {
      const d = new Date(range.fromMinute * 60000);
      for (let h = 0; h < 24; h++) {
        const s = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h).getTime();
        const startMinute = Math.floor(s / 60000);
        hourStarts.push(startMinute);
        buckets.push({
          key: pad2(h),
          label: `${pad2(h)}:00`,
          startMinute,
          up: 0,
          down: 0,
          proxyUp: 0,
          proxyDown: 0,
          directUp: 0,
          directDown: 0,
          total: 0,
        });
      }
    } else {
      for (const day of range.days) {
        buckets.push({
          key: day.dateKey,
          label: day.label,
          startMinute: day.startMinute,
          up: 0,
          down: 0,
          proxyUp: 0,
          proxyDown: 0,
          directUp: 0,
          directDown: 0,
          total: 0,
        });
      }
    }
    return { buckets, hourStarts };
  }

  private bucketIndexForMinute(range: ResolvedRange, minute: number): number {
    if (range.singleDay) {
      return new Date(minute * 60000).getHours();
    }
    const key = dateKeyOf(minute * 60000);
    return range.days.findIndex((d) => d.dateKey === key);
  }

  /**
   * 用系统记录（SRUM 网络使用）回填本软件未记录到的时段。
   * 只回填「本软件开始记录之前」的时段（traffic_since_minute 之前）：把该小时的系统记录
   * 按边界前的分钟比例折算；边界之后一律以本软件 ETW 记录为准，不再用系统记录补差。
   */
  private computeSystemFill(range: ResolvedRange): {
    totalUp: number;
    totalDown: number;
    byBucketUp: number[];
    byBucketDown: number[];
    byApp: Map<string, { up: number; down: number }>;
    byAppBucket: Map<string, { up: number[]; down: number[] }>;
    byHour: Map<number, { up: number; down: number }>;
  } | null {
    const count = range.singleDay ? 24 : range.days.length;
    const sysRows = this.db
      .prepare(
        `SELECT app_id, CAST(minute / 60 AS INTEGER) AS h, SUM(up_bytes) AS up, SUM(down_bytes) AS down
         FROM system_traffic WHERE minute >= ? AND minute < ? GROUP BY app_id, h`,
      )
      .all(range.fromMinute, range.toMinute) as unknown as {
      app_id: string;
      h: number;
      up: number;
      down: number;
    }[];
    if (!sysRows.length) return null;
    const nowMinute = Math.floor(Date.now() / 60000);
    const curHour = Math.floor(nowMinute / 60);
    const boundaryMinute = this.getTrafficBoundaryMinute();
    const ret = {
      totalUp: 0,
      totalDown: 0,
      byBucketUp: new Array(count).fill(0) as number[],
      byBucketDown: new Array(count).fill(0) as number[],
      byApp: new Map<string, { up: number; down: number }>(),
      byAppBucket: new Map<string, { up: number[]; down: number[] }>(),
      byHour: new Map<number, { up: number; down: number }>(),
    };
    for (const r of sysRows) {
      const h = Number(r.h);
      const cap = h === curHour ? Math.min(60, nowMinute - h * 60 + 1) : h < curHour ? 60 : 0;
      if (cap <= 0) continue;
      // 系统记录只回填「本软件开始记录」之前的时段；之后不论本软件是否记到，都以 ETW 为准。
      const allowed = Math.min(cap, Math.max(0, boundaryMinute - h * 60));
      if (allowed <= 0) continue;
      const ratio = allowed / cap;
      if (ratio <= 0) continue;
      const up = Math.round((Number(r.up) || 0) * ratio);
      const down = Math.round((Number(r.down) || 0) * ratio);
      if (up + down <= 0) continue;
      ret.totalUp += up;
      ret.totalDown += down;
      const idx = this.bucketIndexForMinute(range, h * 60);
      if (idx >= 0 && idx < count) {
        ret.byBucketUp[idx] += up;
        ret.byBucketDown[idx] += down;
      }
      const a = ret.byApp.get(r.app_id) || { up: 0, down: 0 };
      a.up += up;
      a.down += down;
      ret.byApp.set(r.app_id, a);
      let ab = ret.byAppBucket.get(r.app_id);
      if (!ab) {
        ab = { up: new Array(count).fill(0), down: new Array(count).fill(0) };
        ret.byAppBucket.set(r.app_id, ab);
      }
      if (idx >= 0 && idx < count) {
        ab.up[idx] += up;
        ab.down[idx] += down;
      }
      const hh = ret.byHour.get(h) || { up: 0, down: 0 };
      hh.up += up;
      hh.down += down;
      ret.byHour.set(h, hh);
    }
    return ret;
  }

  getTrafficSummary(range: ResolvedRange, limit = 60, systemEnabled = true): TrafficSummary {
    const { buckets } = this.emptyTrafficBuckets(range);
    const minuteRows = this.db
      .prepare(
        `SELECT minute, SUM(up_bytes) AS up, SUM(down_bytes) AS down,
                SUM(proxy_up) AS pup, SUM(proxy_down) AS pdown
         FROM traffic WHERE minute >= ? AND minute < ? GROUP BY minute`,
      )
      .all(range.fromMinute, range.toMinute) as unknown as {
      minute: number;
      up: number;
      down: number;
      pup: number;
      pdown: number;
    }[];
    let totalUp = 0;
    let totalDown = 0;
    let proxyUp = 0;
    let proxyDown = 0;
    for (const r of minuteRows) {
      const up = Number(r.up) || 0;
      const down = Number(r.down) || 0;
      const pUp = Math.min(up, Number(r.pup) || 0);
      const pDown = Math.min(down, Number(r.pdown) || 0);
      totalUp += up;
      totalDown += down;
      proxyUp += pUp;
      proxyDown += pDown;
      const idx = this.bucketIndexForMinute(range, r.minute);
      if (idx >= 0 && idx < buckets.length) {
        const b = buckets[idx];
        b.up += up;
        b.down += down;
        b.proxyUp += pUp;
        b.proxyDown += pDown;
        b.directUp += up - pUp;
        b.directDown += down - pDown;
        b.total += up + down;
      }
    }
    const ownUpBytes = totalUp;
    const ownDownBytes = totalDown;
    const sf = systemEnabled ? this.computeSystemFill(range) : null;
    if (sf) {
      totalUp += sf.totalUp;
      totalDown += sf.totalDown;
      for (let i = 0; i < buckets.length; i++) {
        const b = buckets[i];
        b.up += sf.byBucketUp[i];
        b.down += sf.byBucketDown[i];
        b.directUp += sf.byBucketUp[i];
        b.directDown += sf.byBucketDown[i];
        b.total += sf.byBucketUp[i] + sf.byBucketDown[i];
        b.systemUp = sf.byBucketUp[i];
        b.systemDown = sf.byBucketDown[i];
      }
    }
    for (const b of buckets) {
      b.ownUp = Math.max(0, b.up - (b.systemUp ?? 0));
      b.ownDown = Math.max(0, b.down - (b.systemDown ?? 0));
    }
    const total = totalUp + totalDown;
    const directUp = Math.max(0, totalUp - proxyUp);
    const directDown = Math.max(0, totalDown - proxyDown);
    let peak: { label: string; total: number } | null = null;
    for (const b of buckets) {
      if (b.total > 0 && (!peak || b.total > peak.total)) peak = { label: b.label, total: b.total };
    }

    const appRows = this.db
      .prepare(
        `SELECT app_id, SUM(up_bytes) AS up, SUM(down_bytes) AS down,
                SUM(proxy_up) AS pup, SUM(proxy_down) AS pdown
         FROM traffic WHERE minute >= ? AND minute < ?
         GROUP BY app_id ORDER BY (SUM(up_bytes) + SUM(down_bytes)) DESC`,
      )
      .all(range.fromMinute, range.toMinute) as unknown as {
      app_id: string;
      up: number;
      down: number;
      pup: number;
      pdown: number;
    }[];
    const appsMap = this.getAppsMap();
    const appAgg = new Map<string, TrafficApp>();
    for (const r of appRows) {
      const up = Number(r.up) || 0;
      const down = Number(r.down) || 0;
      const sum = up + down;
      if (sum <= 0) continue;
      const pUp = Math.min(up, Number(r.pup) || 0);
      const pDown = Math.min(down, Number(r.pdown) || 0);
      const label = this.appLabel(r.app_id, appsMap);
      appAgg.set(r.app_id, {
        appId: r.app_id,
        name: label.name,
        path: label.path,
        up,
        down,
        ownUp: up,
        ownDown: down,
        ownTotal: sum,
        systemUp: 0,
        systemDown: 0,
        systemTotal: 0,
        proxyUp: pUp,
        proxyDown: pDown,
        directUp: up - pUp,
        directDown: down - pDown,
        total: sum,
        share: 0,
      });
    }
    if (sf) {
      for (const [appId, v] of sf.byApp) {
        const existing = appAgg.get(appId);
        if (existing) {
          existing.up += v.up;
          existing.down += v.down;
          existing.systemUp = (existing.systemUp ?? 0) + v.up;
          existing.systemDown = (existing.systemDown ?? 0) + v.down;
          existing.systemTotal = (existing.systemTotal ?? 0) + v.up + v.down;
          existing.directUp += v.up;
          existing.directDown += v.down;
          existing.total = existing.up + existing.down;
        } else {
          const label = this.appLabel(appId, appsMap);
          appAgg.set(appId, {
            appId,
            name: label.name,
            path: label.path,
            up: v.up,
            down: v.down,
            ownUp: 0,
            ownDown: 0,
            ownTotal: 0,
            systemUp: v.up,
            systemDown: v.down,
            systemTotal: v.up + v.down,
            proxyUp: 0,
            proxyDown: 0,
            directUp: v.up,
            directDown: v.down,
            total: v.up + v.down,
            share: 0,
          });
        }
      }
    }
    const apps: TrafficApp[] = Array.from(appAgg.values())
      .filter((a) => a.total > 0)
      .sort((a, b) => b.total - a.total)
      .slice(0, limit)
      .map((a) => ({ ...a, share: total > 0 ? a.total / total : 0 }));
    return {
      range,
      buckets,
      apps,
      totalUp,
      totalDown,
      total,
      proxyUp,
      proxyDown,
      proxyTotal: proxyUp + proxyDown,
      directUp,
      directDown,
      directTotal: directUp + directDown,
      peak,
      systemUpBytes: sf ? sf.totalUp : 0,
      systemDownBytes: sf ? sf.totalDown : 0,
      ownUpBytes,
      ownDownBytes,
      ownTotal: ownUpBytes + ownDownBytes,
      systemTotal: (sf ? sf.totalUp : 0) + (sf ? sf.totalDown : 0),
      systemEnabled,
      trafficSinceMinute: this.getTrafficBoundaryMinute(),
    };
  }

  getPowerSummary(range: ResolvedRange, limit = 60): PowerSummary {
    const buckets: PowerBucket[] = this.emptyTrafficBuckets(range).buckets.map((b) => ({
      key: b.key,
      label: b.label,
      startMinute: b.startMinute,
      totalMj: 0,
      cpuMj: 0,
      displayMj: 0,
      diskMj: 0,
      netMj: 0,
      otherMj: 0,
      activeMs: 0,
    }));
    const minuteRows = this.db
      .prepare(
        `SELECT minute, SUM(cpu_mj) AS cpu, SUM(display_mj) AS display, SUM(disk_mj) AS disk,
                SUM(net_mj) AS net, SUM(other_mj) AS other, SUM(total_mj) AS total, SUM(active_ms) AS active
         FROM power WHERE minute >= ? AND minute < ? GROUP BY minute`,
      )
      .all(range.fromMinute, range.toMinute) as unknown as {
      minute: number;
      cpu: number;
      display: number;
      disk: number;
      net: number;
      other: number;
      total: number;
      active: number;
    }[];
    let totalMj = 0;
    let cpuMj = 0;
    let displayMj = 0;
    let diskMj = 0;
    let netMj = 0;
    let otherMj = 0;
    let activeMs = 0;
    for (const r of minuteRows) {
      const vals = {
        cpu: Number(r.cpu) || 0,
        display: Number(r.display) || 0,
        disk: Number(r.disk) || 0,
        net: Number(r.net) || 0,
        other: Number(r.other) || 0,
        total: Number(r.total) || 0,
        active: Number(r.active) || 0,
      };
      totalMj += vals.total;
      cpuMj += vals.cpu;
      displayMj += vals.display;
      diskMj += vals.disk;
      netMj += vals.net;
      otherMj += vals.other;
      activeMs += vals.active;
      const idx = this.bucketIndexForMinute(range, r.minute);
      if (idx >= 0 && idx < buckets.length) {
        const b = buckets[idx];
        b.cpuMj += vals.cpu;
        b.displayMj += vals.display;
        b.diskMj += vals.disk;
        b.netMj += vals.net;
        b.otherMj += vals.other;
        b.totalMj += vals.total;
        b.activeMs += vals.active;
      }
    }
    let peak: { label: string; totalMj: number } | null = null;
    for (const b of buckets) {
      if (b.totalMj > 0 && (!peak || b.totalMj > peak.totalMj)) peak = { label: b.label, totalMj: b.totalMj };
    }
    const appRows = this.db
      .prepare(
        `SELECT app_id, SUM(cpu_mj) AS cpu, SUM(display_mj) AS display, SUM(disk_mj) AS disk,
                SUM(net_mj) AS net, SUM(other_mj) AS other, SUM(total_mj) AS total, SUM(active_ms) AS active
         FROM power WHERE minute >= ? AND minute < ? GROUP BY app_id ORDER BY SUM(total_mj) DESC`,
      )
      .all(range.fromMinute, range.toMinute) as unknown as {
      app_id: string;
      cpu: number;
      display: number;
      disk: number;
      net: number;
      other: number;
      total: number;
      active: number;
    }[];
    const appsMap = this.getAppsMap();
    const apps: PowerApp[] = [];
    for (const r of appRows) {
      const total = Number(r.total) || 0;
      if (total <= 0) continue;
      const label = this.appLabel(r.app_id, appsMap);
      apps.push({
        appId: r.app_id,
        name: label.name,
        path: label.path,
        totalMj: total,
        cpuMj: Number(r.cpu) || 0,
        displayMj: Number(r.display) || 0,
        diskMj: Number(r.disk) || 0,
        netMj: Number(r.net) || 0,
        otherMj: Number(r.other) || 0,
        activeMs: Number(r.active) || 0,
        share: totalMj > 0 ? total / totalMj : 0,
      });
      if (apps.length >= limit) break;
    }
    return { range, buckets, apps, totalMj, cpuMj, displayMj, diskMj, netMj, otherMj, activeMs, peak };
  }

  getTrafficSeries(
    range: ResolvedRange,
    appIds: string[],
    systemEnabled = true,
  ): Record<
    string,
    { up: number[]; down: number[]; proxyUp: number[]; proxyDown: number[]; directUp: number[]; directDown: number[]; ownUp: number[]; ownDown: number[]; systemUp: number[]; systemDown: number[] }
  > {
    const result: Record<
      string,
      { up: number[]; down: number[]; proxyUp: number[]; proxyDown: number[]; directUp: number[]; directDown: number[]; ownUp: number[]; ownDown: number[]; systemUp: number[]; systemDown: number[] }
    > = {};
    const count = range.singleDay ? 24 : range.days.length;
    const zero = () => new Array(count).fill(0);
    for (const id of appIds) {
      result[id] = {
        up: zero(),
        down: zero(),
        proxyUp: zero(),
        proxyDown: zero(),
        directUp: zero(),
        directDown: zero(),
        ownUp: zero(),
        ownDown: zero(),
        systemUp: zero(),
        systemDown: zero(),
      };
    }
    if (!appIds.length) return result;
    const placeholders = appIds.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT app_id, minute, up_bytes AS up, down_bytes AS down, proxy_up AS pup, proxy_down AS pdown FROM traffic
         WHERE minute >= ? AND minute < ? AND app_id IN (${placeholders})`,
      )
      .all(range.fromMinute, range.toMinute, ...appIds) as unknown as {
      app_id: string;
      minute: number;
      up: number;
      down: number;
      pup: number;
      pdown: number;
    }[];
    for (const r of rows) {
      const series = result[r.app_id];
      if (!series) continue;
      const idx = this.bucketIndexForMinute(range, r.minute);
      if (idx >= 0 && idx < series.up.length) {
        const up = Number(r.up) || 0;
        const down = Number(r.down) || 0;
        const pUp = Math.min(up, Number(r.pup) || 0);
        const pDown = Math.min(down, Number(r.pdown) || 0);
        series.up[idx] += up;
        series.down[idx] += down;
        series.ownUp[idx] += up;
        series.ownDown[idx] += down;
        series.proxyUp[idx] += pUp;
        series.proxyDown[idx] += pDown;
        series.directUp[idx] += up - pUp;
        series.directDown[idx] += down - pDown;
      }
    }
    if (systemEnabled) {
      const sf = this.computeSystemFill(range);
      if (sf) {
        for (const appId of appIds) {
          const ab = sf.byAppBucket.get(appId);
          const series = result[appId];
          if (!ab || !series) continue;
          for (let i = 0; i < series.up.length; i++) {
            series.up[i] += ab.up[i];
            series.down[i] += ab.down[i];
            series.systemUp[i] += ab.up[i];
            series.systemDown[i] += ab.down[i];
            series.directUp[i] += ab.up[i];
            series.directDown[i] += ab.down[i];
          }
        }
      }
    }
    return result;
  }

  getPowerSeries(range: ResolvedRange, appIds: string[]): Record<string, { total: number[] }> {
    const result: Record<string, { total: number[] }> = {};
    const count = range.singleDay ? 24 : range.days.length;
    for (const id of appIds) result[id] = { total: new Array(count).fill(0) };
    if (!appIds.length) return result;
    const placeholders = appIds.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT app_id, minute, total_mj AS total FROM power
         WHERE minute >= ? AND minute < ? AND app_id IN (${placeholders})`,
      )
      .all(range.fromMinute, range.toMinute, ...appIds) as unknown as { app_id: string; minute: number; total: number }[];
    for (const r of rows) {
      const series = result[r.app_id];
      if (!series) continue;
      const idx = this.bucketIndexForMinute(range, r.minute);
      if (idx >= 0 && idx < series.total.length) series.total[idx] += Number(r.total) || 0;
    }
    return result;
  }

  /** 单个应用的流量明细：按时间桶的完整通道拆分 + 流量最高的分钟记录。 */
  getAppTrafficDetail(appId: string, range: ResolvedRange, systemEnabled = true): AppTrafficDetail | null {
    const summary = this.getTrafficSummary(range, 100000, systemEnabled);
    const app = summary.apps.find((a) => a.appId === appId);
    if (!app) return null;
    const s = this.getTrafficSeries(range, [appId], systemEnabled)[appId];
    const buckets: TrafficBucket[] = summary.buckets.map((b, i) => ({
      key: b.key,
      label: b.label,
      startMinute: b.startMinute,
      up: s?.up[i] ?? 0,
      down: s?.down[i] ?? 0,
      total: (s?.up[i] ?? 0) + (s?.down[i] ?? 0),
      proxyUp: s?.proxyUp[i] ?? 0,
      proxyDown: s?.proxyDown[i] ?? 0,
      directUp: s?.directUp[i] ?? 0,
      directDown: s?.directDown[i] ?? 0,
      ownUp: s?.ownUp[i] ?? 0,
      ownDown: s?.ownDown[i] ?? 0,
      systemUp: s?.systemUp[i] ?? 0,
      systemDown: s?.systemDown[i] ?? 0,
    }));
    const rows = this.db
      .prepare(
        `SELECT minute, SUM(up_bytes) AS up, SUM(down_bytes) AS down,
                SUM(proxy_up) AS pup, SUM(proxy_down) AS pdown
         FROM traffic WHERE app_id = ? AND minute >= ? AND minute < ? GROUP BY minute
         ORDER BY (SUM(up_bytes) + SUM(down_bytes)) DESC LIMIT 30`,
      )
      .all(appId, range.fromMinute, range.toMinute) as unknown as {
      minute: number;
      up: number;
      down: number;
      pup: number;
      pdown: number;
    }[];
    const minutes: AppTrafficDetailMinute[] = rows.map((r) => {
      const up = Number(r.up) || 0;
      const down = Number(r.down) || 0;
      return {
        minute: Number(r.minute),
        up,
        down,
        total: up + down,
        proxyUp: Math.min(up, Number(r.pup) || 0),
        proxyDown: Math.min(down, Number(r.pdown) || 0),
      };
    });
    const connRows = this.db
      .prepare(
        `SELECT remote_ip, remote_port, proto, is_proxy,
                SUM(up_bytes) AS up, SUM(down_bytes) AS down,
                COUNT(DISTINCT minute) AS active_minutes,
                MIN(minute) AS first_minute, MAX(minute) AS last_minute
         FROM connection_traffic
         WHERE app_id = ? AND minute >= ? AND minute < ?
         GROUP BY remote_ip, remote_port, proto, is_proxy
         ORDER BY (SUM(up_bytes) + SUM(down_bytes)) DESC LIMIT 200`,
      )
      .all(appId, range.fromMinute, range.toMinute) as unknown as {
      remote_ip: string;
      remote_port: number;
      proto: string;
      is_proxy: number;
      up: number;
      down: number;
      active_minutes: number;
      first_minute: number;
      last_minute: number;
    }[];
    const connections: AppConnectionEndpoint[] = connRows.map((r) => {
      const up = Number(r.up) || 0;
      const down = Number(r.down) || 0;
      return {
        remoteIp: String(r.remote_ip),
        remotePort: Number(r.remote_port),
        proto: String(r.proto),
        isProxy: Number(r.is_proxy) === 1,
        up,
        down,
        total: up + down,
        activeMinutes: Number(r.active_minutes) || 0,
        firstMinute: Number(r.first_minute),
        lastMinute: Number(r.last_minute),
      };
    });
    return { range, app, buckets, minutes, connections };
  }

  getTodayMinuteSeries(range: ResolvedRange, systemEnabled = true): { minute: number; up: number; down: number }[] {
    const rows = this.db
      .prepare(
        `SELECT minute, SUM(up_bytes) AS up, SUM(down_bytes) AS down FROM traffic
         WHERE minute >= ? AND minute < ? GROUP BY minute ORDER BY minute`,
      )
      .all(range.fromMinute, range.toMinute) as unknown as { minute: number; up: number; down: number }[];
    const map = new Map<number, { minute: number; up: number; down: number }>();
    for (const r of rows) map.set(r.minute, { minute: r.minute, up: Number(r.up) || 0, down: Number(r.down) || 0 });
    if (systemEnabled) {
      const sf = this.computeSystemFill(range);
      if (sf) {
        for (const [h, v] of sf.byHour) {
          const hourStart = h * 60;
          const start = Math.max(hourStart, range.fromMinute);
          const end = Math.min(hourStart + 60, range.toMinute);
          const span = Math.max(1, end - start);
          const perUp = Math.round(v.up / span);
          const perDown = Math.round(v.down / span);
          for (let m = start; m < end; m++) {
            const cur = map.get(m) || { minute: m, up: 0, down: 0 };
            cur.up += perUp;
            cur.down += perDown;
            map.set(m, cur);
          }
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => a.minute - b.minute);
  }

  /**
   * 硬件功耗汇总：按时间桶聚合组件平均功率(W)、整机平均/峰值功率(W)与能耗(Wh)。
   * hardware_power 每行代表某分钟某组件的聚合值；整机功率 = 同一分钟各组件之和。
   */
  getHardwareSummary(range: ResolvedRange, systemEnabled = true): HardwareSummary {
    const emptyBuckets = this.emptyTrafficBuckets(range).buckets.map<HardwareBucket>((b) => ({
      key: b.key,
      label: b.label,
      startMinute: b.startMinute,
      components: {},
      totalWh: 0,
      avgWatts: 0,
      maxWatts: 0,
      energyWh: 0,
    }));
    const rows = this.db
      .prepare(
        `SELECT minute, component, watts_avg, watts_max, energy_wh, source, temp_c FROM hardware_power
         WHERE minute >= ? AND minute < ? ORDER BY minute`,
      )
      .all(range.fromMinute, range.toMinute) as unknown as {
      minute: number;
      component: string;
      watts_avg: number;
      watts_max: number;
      energy_wh: number;
      source: string;
      temp_c: number | null;
    }[];

    interface CompAgg {
      energyWh: number;
      wattsAvgSum: number;
      rowCount: number;
      wattsMax: number;
      tempSum: number;
      tempCount: number;
      measuredRows: number;
      estimatedRows: number;
    }
    interface BucketAgg {
      compWattsSum: Record<string, number>;
      compRowCount: Record<string, number>;
      totalWh: number;
      minuteTotals: Map<number, number>;
      minuteEnergy: Map<number, number>;
    }
    const comps = new Map<string, CompAgg>();
    const bucketAggs: BucketAgg[] = emptyBuckets.map(() => ({
      compWattsSum: {},
      compRowCount: {},
      totalWh: 0,
      minuteTotals: new Map(),
      minuteEnergy: new Map(),
    }));
    const minuteTotalMap = new Map<number, number>();
    let sampleCount = 0;

    for (const r of rows) {
      const minute = Number(r.minute);
      const comp = String(r.component);
      const wattsAvg = Math.max(0, Number(r.watts_avg) || 0);
      const wattsMax = Math.max(0, Number(r.watts_max) || 0);
      const energyWh = Math.max(0, Number(r.energy_wh) || 0);
      const source = r.source === 'measured' ? 'measured' : 'estimated';
      const temp = r.temp_c == null ? null : Number(r.temp_c);
      sampleCount++;

      let ca = comps.get(comp);
      if (!ca) {
        ca = {
          energyWh: 0,
          wattsAvgSum: 0,
          rowCount: 0,
          wattsMax: 0,
          tempSum: 0,
          tempCount: 0,
          measuredRows: 0,
          estimatedRows: 0,
        };
        comps.set(comp, ca);
      }
      ca.energyWh += energyWh;
      ca.wattsAvgSum += wattsAvg;
      ca.rowCount++;
      if (wattsMax > ca.wattsMax) ca.wattsMax = wattsMax;
      if (temp != null && Number.isFinite(temp)) {
        ca.tempSum += temp;
        ca.tempCount++;
      }
      if (source === 'measured') ca.measuredRows++;
      else ca.estimatedRows++;

      minuteTotalMap.set(minute, (minuteTotalMap.get(minute) || 0) + wattsAvg);

      const idx = this.bucketIndexForMinute(range, minute);
      if (idx >= 0 && idx < bucketAggs.length) {
        const ba = bucketAggs[idx];
        ba.compWattsSum[comp] = (ba.compWattsSum[comp] || 0) + wattsAvg;
        ba.compRowCount[comp] = (ba.compRowCount[comp] || 0) + 1;
        ba.totalWh += energyWh;
        const prev = ba.minuteTotals.get(minute) || 0;
        ba.minuteTotals.set(minute, prev + wattsAvg);
        ba.minuteEnergy.set(minute, (ba.minuteEnergy.get(minute) || 0) + energyWh);
      }
    }

    const components: HardwareComponentSummary[] = [];
    let totalWh = 0;
    for (const c of comps) {
      totalWh += c[1].energyWh;
    }
    for (const [comp, ca] of comps) {
      const label = HARDWARE_LABELS[comp] || comp.toUpperCase();
      let source: 'measured' | 'estimated' | 'mixed' = 'estimated';
      if (ca.measuredRows > 0 && ca.estimatedRows === 0) source = 'measured';
      else if (ca.measuredRows > 0 && ca.estimatedRows > 0) source = 'mixed';
      const avgWatts = ca.rowCount > 0 ? ca.wattsAvgSum / ca.rowCount : 0;
      components.push({
        id: comp,
        component: comp,
        label,
        energyWh: ca.energyWh,
        avgWatts,
        maxWatts: ca.wattsMax,
        peakWatts: ca.wattsMax,
        source,
        tempC: ca.tempCount > 0 ? ca.tempSum / ca.tempCount : null,
        share: totalWh > 0 ? ca.energyWh / totalWh : 0,
      });
    }
    // 按契约组件顺序排序
    const order = HARDWARE_COMPONENTS.map((h) => h.id);
    components.sort((a, b) => {
      const ia = order.indexOf(a.id);
      const ib = order.indexOf(b.id);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });

    let maxWatts = 0;
    let avgWatts = 0;
    if (minuteTotalMap.size > 0) {
      let sum = 0;
      for (const v of minuteTotalMap.values()) {
        sum += v;
        if (v > maxWatts) maxWatts = v;
      }
      avgWatts = sum / minuteTotalMap.size;
    }
    const fallbackWhByBucket: number[] = new Array(emptyBuckets.length).fill(0);
    const fallbackCountByBucket: number[] = new Array(emptyBuckets.length).fill(0);
    let systemFallbackWh = 0;
    let systemFallbackMinutes = 0;
    if (systemEnabled) {
      const pRows = this.db
        .prepare('SELECT minute, SUM(total_mj) AS mj FROM power WHERE minute >= ? AND minute < ? GROUP BY minute')
        .all(range.fromMinute, range.toMinute) as unknown as { minute: number; mj: number }[];
      for (const r of pRows) {
        const m = Number(r.minute);
        if (minuteTotalMap.has(m)) continue;
        const wh = (Number(r.mj) || 0) / 3600000;
        if (wh <= 0) continue;
        systemFallbackWh += wh;
        // SRUM 的能耗按整小时聚合。这里的一条记录代表该小时（60 分钟），
        // 以便与硬件采样的「分钟」平均功率按同一量纲合并。
        systemFallbackMinutes += 60;
        const bi = this.bucketIndexForMinute(range, m);
        if (bi >= 0 && bi < fallbackWhByBucket.length) {
          fallbackWhByBucket[bi] += wh;
          fallbackCountByBucket[bi] += 60;
        }
      }
      if (systemFallbackWh > 0) {
        totalWh += systemFallbackWh;
        const totalMinutes = minuteTotalMap.size + systemFallbackMinutes;
        if (totalMinutes > 0) avgWatts = (avgWatts * minuteTotalMap.size + systemFallbackWh * 60) / totalMinutes;
      }
    }
    const buckets: HardwareBucket[] = emptyBuckets.map((b, i) => {
      const ba = bucketAggs[i];
      const compAvg: Record<string, number> = {};
      for (const comp of Object.keys(ba.compWattsSum)) {
        compAvg[comp] = ba.compRowCount[comp] > 0 ? ba.compWattsSum[comp] / ba.compRowCount[comp] : 0;
      }
      let bAvg = 0;
      let bMax = 0;
      if (ba.minuteTotals.size > 0) {
        let s = 0;
        for (const v of ba.minuteTotals.values()) {
          s += v;
          if (v > bMax) bMax = v;
        }
        bAvg = s / ba.minuteTotals.size;
      }
      const fwh = fallbackWhByBucket[i] || 0;
      const fct = fallbackCountByBucket[i] || 0;
      const avgWithFallback =
        ba.minuteTotals.size + fct > 0 ? (bAvg * ba.minuteTotals.size + fwh * 60) / (ba.minuteTotals.size + fct) : bAvg;
      return {
        ...b,
        components: compAvg,
        totalWh: ba.totalWh + fwh,
        avgWatts: avgWithFallback,
        maxWatts: bMax,
        energyWh: ba.totalWh + fwh,
      };
    });

    const measuredComponents = components.filter((c) => c.source === 'measured' || c.source === 'mixed').map((c) => c.id);
    const estimatedComponents = components.filter((c) => c.source === 'estimated' || c.source === 'mixed').map((c) => c.id);

    return {
      range,
      buckets,
      components,
      totalWh,
      avgWatts,
      maxWatts,
      energyWh: totalWh,
      sampleCount,
      available: false,
      active: false,
      backend: '',
      error: null,
      battery: null,
      measuredComponents,
      estimatedComponents,
      hasData: rows.length > 0,
      systemFallbackWh,
      systemFallbackMinutes,
      systemRecordsEnabled: systemEnabled,
    };
  }

  /** 按 N 天返回总流量/总功耗统计（含系统记录回填部分）。 */
  getPeriodStats(days: number, systemEnabled = true): PeriodStats {
    const n = Math.max(1, Math.min(36500, Math.round(days)));
    const range = resolveRange({ preset: 'lastN', days: n }, Math.max(1, n));
    const ts = this.getTrafficSummary(range, 1, systemEnabled);
    const pw = this.getPowerSummary(range, 1);
    const hw = this.getHardwareSummary(range, systemEnabled);
    const softwareWh = pw.totalMj / 3600000;
    return {
      days: n,
      fromMinute: range.fromMinute,
      toMinute: range.toMinute,
      fromDate: dateKeyOf(range.fromMinute * 60000),
      toDate: dateKeyOf(Math.max(range.fromMinute, range.toMinute - 1) * 60000),
      trafficUp: ts.totalUp,
      trafficDown: ts.totalDown,
      trafficSystemUp: ts.systemUpBytes || 0,
      trafficSystemDown: ts.systemDownBytes || 0,
      powerWh: hw.energyWh,
      powerSystemWh: hw.systemFallbackWh || 0,
      hardwareWh: hw.energyWh - (hw.systemFallbackWh || 0),
      softwareWh,
      systemRecordsEnabled: systemEnabled,
    };
  }

  insertRiskEvents(events: RiskEventInput[]): number {
    if (!events.length) return 0;
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO risk_events(ts, minute, severity, category, action, app_name, path, pid, detail, cmdline, source, rule_id, event_key)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let inserted = 0;
    this.inTransaction(() => {
      for (const e of events) {
        const ts = Number(e.ts) || Date.now();
        const severity = e.severity === 'high' || e.severity === 'medium' ? e.severity : 'low';
        const r = stmt.run(
          ts,
          Math.floor(ts / 60000),
          severity,
          String(e.category ?? ''),
          String(e.action ?? ''),
          String(e.appName ?? ''),
          e.path ?? null,
          e.pid ?? null,
          String(e.detail ?? ''),
          e.cmdline ?? null,
          String(e.source ?? ''),
          String(e.ruleId ?? ''),
          String(e.eventKey ?? `${ts}-${Math.random().toString(36).slice(2)}`),
        );
        inserted += Number(r.changes);
      }
    });
    return inserted;
  }

  getRiskEvents(range: ResolvedRange, limit = 1000): RiskEventRow[] {
    const rows = this.db
      .prepare(
        `SELECT ts, minute, severity, category, action, app_name AS appName, path, pid, detail, cmdline, source, rule_id AS ruleId, event_key AS eventKey
         FROM risk_events WHERE ts >= ? AND ts < ? ORDER BY ts DESC LIMIT ?`,
      )
      .all(range.fromMinute * 60000, range.toMinute * 60000, limit) as unknown as RiskEventRow[];
    return rows;
  }

  getRiskStats(range: ResolvedRange): RiskStats {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN severity = 'high' THEN 1 ELSE 0 END), 0) AS high,
                COALESCE(SUM(CASE WHEN severity = 'medium' THEN 1 ELSE 0 END), 0) AS medium,
                COALESCE(SUM(CASE WHEN severity = 'low' THEN 1 ELSE 0 END), 0) AS low,
                MAX(ts) AS lastTs
         FROM risk_events WHERE ts >= ? AND ts < ?`,
      )
      .get(range.fromMinute * 60000, range.toMinute * 60000) as unknown as {
      total: number;
      high: number;
      medium: number;
      low: number;
      lastTs: number | null;
    };
    return {
      total: Number(r.total) || 0,
      high: Number(r.high) || 0,
      medium: Number(r.medium) || 0,
      low: Number(r.low) || 0,
      lastTs: r.lastTs == null ? null : Number(r.lastTs),
    };
  }

  pruneBefore(minute: number): number {
    const a = this.db.prepare('DELETE FROM traffic WHERE minute < ?').run(minute);
    const ac = this.db.prepare('DELETE FROM connection_traffic WHERE minute < ?').run(minute);
    const b = this.db.prepare('DELETE FROM power WHERE minute < ?').run(minute);
    const c = this.db.prepare('DELETE FROM hardware_power WHERE minute < ?').run(minute);
    const d = this.db.prepare('DELETE FROM system_traffic WHERE minute < ?').run(minute);
    const e = this.db.prepare('DELETE FROM risk_events WHERE minute < ?').run(minute);
    return Number(a.changes) + Number(ac.changes) + Number(b.changes) + Number(c.changes) + Number(d.changes) + Number(e.changes);
  }

  clearData(): void {
    this.inTransaction(() => {
      this.db.exec('DELETE FROM traffic; DELETE FROM connection_traffic; DELETE FROM power; DELETE FROM hardware_power; DELETE FROM system_traffic; DELETE FROM risk_events;');
    });
  }

  getStorageStats(): StorageStats {
    const t = this.db.prepare('SELECT COUNT(*) AS c, MIN(minute) AS mn, MAX(minute) AS mx FROM traffic').get() as unknown as {
      c: number;
      mn: number | null;
      mx: number | null;
    };
    const p = this.db.prepare('SELECT COUNT(*) AS c, MIN(minute) AS mn, MAX(minute) AS mx FROM power').get() as unknown as {
      c: number;
      mn: number | null;
      mx: number | null;
    };
    const h = this.db
      .prepare('SELECT COUNT(*) AS c, MIN(minute) AS mn, MAX(minute) AS mx FROM hardware_power')
      .get() as unknown as { c: number; mn: number | null; mx: number | null };
    const a = this.db.prepare('SELECT COUNT(*) AS c FROM apps').get() as unknown as { c: number };
    const s = this.db
      .prepare('SELECT COUNT(*) AS c, MIN(minute) AS mn, MAX(minute) AS mx FROM system_traffic')
      .get() as unknown as { c: number; mn: number | null; mx: number | null };
    const rk = this.db
      .prepare('SELECT COUNT(*) AS c, MIN(minute) AS mn, MAX(minute) AS mx FROM risk_events')
      .get() as unknown as { c: number; mn: number | null; mx: number | null };
    let bytes = 0;
    try {
      bytes = fs.statSync(this.file).size;
      const wal = this.file + '-wal';
      if (fs.existsSync(wal)) bytes += fs.statSync(wal).size;
    } catch {
      /* ignore */
    }
    return {
      trafficRows: Number(t.c) || 0,
      powerRows: Number(p.c) || 0,
      hardwareRows: Number(h.c) || 0,
      appCount: Number(a.c) || 0,
      trafficMinMinute: t.mn == null ? null : Number(t.mn),
      trafficMaxMinute: t.mx == null ? null : Number(t.mx),
      powerMinMinute: p.mn == null ? null : Number(p.mn),
      powerMaxMinute: p.mx == null ? null : Number(p.mx),
      hardwareMinMinute: h.mn == null ? null : Number(h.mn),
      hardwareMaxMinute: h.mx == null ? null : Number(h.mx),
      dbBytes: bytes,
      file: this.file,
      systemTrafficRows: Number(s.c) || 0,
      systemMinMinute: s.mn == null ? null : Number(s.mn),
      systemMaxMinute: s.mx == null ? null : Number(s.mx),
      riskRows: Number(rk.c) || 0,
      riskMinMinute: rk.mn == null ? null : Number(rk.mn),
      riskMaxMinute: rk.mx == null ? null : Number(rk.mx),
    };
  }
}
