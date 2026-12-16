import type { ResolvedRange } from './types';

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

export function formatBytes(n: number, digits?: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  let v = n;
  let i = 0;
  while (v >= 1024 && i < BYTE_UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  let d: number;
  if (digits !== undefined) d = digits;
  else if (i === 0) d = 0;
  else if (v >= 100) d = 0;
  else if (v >= 10) d = 1;
  else d = 2;
  return `${v.toFixed(d)} ${BYTE_UNITS[i]}`;
}

export function formatRate(bytesPerSec: number): string {
  return `${formatBytes(bytesPerSec)}/s`;
}

/** mJ -> human readable energy (mWh / Wh / kWh) */
export function formatMj(mj: number): string {
  if (!Number.isFinite(mj) || mj <= 0) return '0 mWh';
  const mwh = mj / 3600;
  if (mwh < 1000) return `${mwh >= 100 ? mwh.toFixed(0) : mwh >= 10 ? mwh.toFixed(1) : mwh.toFixed(2)} mWh`;
  const wh = mwh / 1000;
  if (wh < 1000) return `${wh >= 100 ? wh.toFixed(0) : wh >= 10 ? wh.toFixed(1) : wh.toFixed(2)} Wh`;
  const kwh = wh / 1000;
  return `${kwh >= 100 ? kwh.toFixed(0) : kwh >= 10 ? kwh.toFixed(1) : kwh.toFixed(2)} kWh`;
}

export function mjToMwh(mj: number): number {
  return mj / 3600;
}

export function formatMwh(mwh: number): string {
  return formatMj(mwh * 3600);
}

/** average power in mW over active time (ms); mJ / ms = W */
export function formatAvgPower(mj: number, activeMs: number): string {
  if (!Number.isFinite(mj) || !Number.isFinite(activeMs) || activeMs <= 0 || mj <= 0) return '—';
  const mw = (mj / activeMs) * 1000;
  if (mw >= 1000) return `${(mw / 1000).toFixed(2)} W`;
  if (mw >= 100) return `${mw.toFixed(0)} mW`;
  if (mw >= 10) return `${mw.toFixed(1)} mW`;
  return `${mw.toFixed(2)} mW`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0 分钟';
  const totalMin = Math.floor(ms / 60000);
  if (totalMin < 1) return `${Math.max(1, Math.round(ms / 1000))} 秒`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h <= 0) return `${m} 分钟`;
  if (h >= 48) return `${Math.floor(h / 24)} 天 ${h % 24} 小时`;
  return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

export function formatPercent(part: number, whole: number): string {
  if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) return '0%';
  const p = (part / whole) * 100;
  if (p > 0 && p < 0.1) return '<0.1%';
  return `${p >= 10 ? p.toFixed(0) : p.toFixed(1)}%`;
}

export function formatInt(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return Math.round(n).toLocaleString('zh-CN');
}

export function formatMinute(minute: number | null | undefined): string {
  if (minute === null || minute === undefined || !Number.isFinite(minute)) return '—';
  const d = new Date(minute * 60000);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatTime(ts: number | null | undefined): string {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatDateTime(ts: number | null | undefined): string {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n);
}

export function dateKeyOf(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function todayKey(): string {
  return dateKeyOf(new Date());
}

export function addDaysKey(key: string, delta: number): string {
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  date.setDate(date.getDate() + delta);
  return dateKeyOf(date);
}

export function retentionMinDateKey(retentionDays: number): string {
  return addDaysKey(todayKey(), -(Math.max(1, retentionDays) - 1));
}

function inclusiveDayCount(fromDate: string, toDate: string): number {
  const [fy, fm, fd] = fromDate.split('-').map(Number);
  const [ty, tm, td] = toDate.split('-').map(Number);
  if (!fy || !fm || !fd || !ty || !tm || !td) return 0;
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86400000) + 1;
}

export function rangeTitle(range: ResolvedRange | undefined): string {
  if (!range) return '';
  if (range.preset === 'lastN') {
    const count = range.days?.length || inclusiveDayCount(range.fromDate, range.toDate);
    const label = count > 0 ? `最近 ${count} 天` : '最近 N 天';
    return range.fromDate && range.toDate ? `${label} · ${range.fromDate} 至 ${range.toDate}` : label;
  }
  if (range.singleDay) {
    const day = range.days[0];
    return day ? `${day.dateKey} ${day.weekday}` : range.fromDate;
  }
  return `${range.fromDate} 至 ${range.toDate}`;
}

export function shortPath(p: string | null | undefined): string {
  if (!p) return '';
  return p;
}

export function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

/** RFC 4180 style CSV cell escaping */
export function csvCell(value: string | number | null | undefined): string {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildCsv(headers: string[], rows: (string | number | null | undefined)[][]): string {
  const lines = [headers.map(csvCell).join(',')];
  for (const row of rows) lines.push(row.map(csvCell).join(','));
  return lines.join('\r\n') + '\r\n';
}

const PALETTE = [
  '#5b5bd6',
  '#22b8cf',
  '#f59f00',
  '#f06595',
  '#40c057',
  '#7950f2',
  '#ff6b6b',
  '#12b886',
  '#4dabf7',
  '#e599f7',
  '#fab005',
  '#63e6be',
];

export function paletteColor(index: number): string {
  return PALETTE[index % PALETTE.length];
}

export function fallbackColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return PALETTE[hash % PALETTE.length];
}

/* ------------------------------------------------------------------ */
/* v1.1: power (W / Wh), hardware sources, network exit                */
/* ------------------------------------------------------------------ */

/** watts -> "72.4 W" */
export function formatWatts(w: number | null | undefined, digits?: number): string {
  if (w === null || w === undefined || !Number.isFinite(w)) return '—';
  const v = Math.max(0, w);
  let d: number;
  if (digits !== undefined) d = digits;
  else if (v >= 100) d = 0;
  else if (v >= 10) d = 1;
  else d = 2;
  return `${v.toFixed(d)} W`;
}

/** watt-hours -> "123.4 Wh" / "12.3 kWh" / "45 mWh" */
export function formatWh(wh: number | null | undefined): string {
  if (wh === null || wh === undefined || !Number.isFinite(wh) || wh <= 0) return '0 Wh';
  if (wh < 1) return `${(wh * 1000).toFixed(0)} mWh`;
  if (wh < 1000) return `${wh >= 100 ? wh.toFixed(0) : wh >= 10 ? wh.toFixed(1) : wh.toFixed(2)} Wh`;
  const kwh = wh / 1000;
  return `${kwh >= 100 ? kwh.toFixed(0) : kwh >= 10 ? kwh.toFixed(1) : kwh.toFixed(2)} kWh`;
}

export function sourceLabel(source: string | null | undefined): string {
  switch (source) {
    case 'measured':
      return '实测';
    case 'estimated':
      return '估算';
    case 'mixed':
      return '实测+估算';
    case 'unavailable':
      return '不可用';
    default:
      return '未知';
  }
}

export type SourceTone = 'ok' | 'warn' | 'accent' | 'plain';

export function sourceTone(source: string | null | undefined): SourceTone {
  switch (source) {
    case 'measured':
      return 'ok';
    case 'estimated':
      return 'warn';
    case 'mixed':
      return 'accent';
    default:
      return 'plain';
  }
}

const HW_COMPONENT_COLORS: Record<string, string> = {
  cpu: '#5b5bd6',
  gpu: '#f59f00',
  memory: '#22b8cf',
  storage: '#40c057',
  other: '#a3a9bd',
};

export function hwComponentColor(id: string, index = 0): string {
  return HW_COMPONENT_COLORS[id] ?? paletteColor(index + 3);
}

export function hwComponentLabel(id: string): string {
  switch (id) {
    case 'cpu':
      return 'CPU';
    case 'gpu':
      return 'GPU';
    case 'memory':
      return '内存';
    case 'storage':
      return '存储';
    case 'other':
      return '其他';
    default:
      return id;
  }
}

export function hwPeakWatts(c: { maxWatts?: number; peakWatts?: number } | null | undefined): number {
  if (!c) return 0;
  return c.maxWatts ?? c.peakWatts ?? 0;
}

export function hwHasData(hw: {
  hasData?: boolean;
  totalWh?: number;
  avgWatts?: number;
  components?: { avgWatts?: number; energyWh?: number }[];
  buckets?: { components?: Record<string, number>; totalWh?: number; energyWh?: number; avgWatts?: number }[];
} | null | undefined): boolean {
  if (!hw) return false;
  if (typeof hw.hasData === 'boolean') return hw.hasData;
  if ((hw.totalWh ?? 0) > 0 || (hw.avgWatts ?? 0) > 0) return true;
  if ((hw.components ?? []).some((c) => (c.avgWatts ?? 0) > 0 || (c.energyWh ?? 0) > 0)) return true;
  return (hw.buckets ?? []).some(
    (b) =>
      (b.avgWatts ?? 0) > 0 ||
      (b.totalWh ?? 0) > 0 ||
      (b.energyWh ?? 0) > 0 ||
      Object.values(b.components ?? {}).some((v) => v > 0),
  );
}

export interface ExitDescriptor {
  kind: 'tun' | 'proxy' | 'direct';
  label: string;
  detail: string;
}

export function describeNetworkExit(
  input:
    | {
        tun?: { present: boolean; name: string } | null;
        systemProxy?: { enabled: boolean; server: string } | null;
      }
    | null
    | undefined,
): ExitDescriptor {
  const tun = input?.tun;
  const proxy = input?.systemProxy;
  const proxyText = proxy?.enabled && proxy.server ? `系统代理 ${proxy.server}` : '';
  if (tun?.present) {
    const name = tun.name || '虚拟网卡';
    return {
      kind: 'tun',
      label: `TUN · ${name}`,
      detail: proxyText ? `TUN · ${name} · ${proxyText}` : `TUN · ${name}`,
    };
  }
  if (proxyText) return { kind: 'proxy', label: proxyText, detail: proxyText };
  return { kind: 'direct', label: '直连', detail: '直连（未开启系统代理 / TUN）' };
}
