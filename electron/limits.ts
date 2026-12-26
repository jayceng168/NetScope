import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import type { AppDatabase } from './db';

const execFileAsync = promisify(execFile);

export interface TrafficLimitRule {
  id: string;
  appIds: string[];
  appNames: string[];
  /** 流量上限（字节，累计）；null = 不限制 */
  quotaBytes: number | null;
  /** 速度上限（字节/秒）；null = 不限制 */
  speedBps: number | null;
  /** 生效日期区间（YYYY-MM-DD，含端点）；null/空 = 不限 */
  startDate: string | null;
  endDate: string | null;
  /** 每日生效时段（HH:mm，左闭右开，可跨午夜）；null = 全天 */
  startTime: string | null;
  endTime: string | null;
  /** 生效星期：0=周日 … 6=周六；空数组 = 每天 */
  weekdays: number[];
  enabled: boolean;
  createdAt: number;
}

export interface TrafficLimitStatus {
  id: string;
  activeNow: boolean;
  quotaUsedBytes: number;
  quotaExceeded: boolean;
  speedApplied: boolean;
  blocked: boolean;
  error: string | null;
}

export interface TrafficLimitState {
  rules: TrafficLimitRule[];
  statuses: TrafficLimitStatus[];
  enforcement: 'windows-qos+firewall';
}

function asDateString(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v.trim())) return null;
  return v.trim();
}

function asTimeString(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{1,2}:\d{2}$/.test(v.trim())) return null;
  const [h, m] = v.trim().split(':').map(Number);
  if (h > 23 || m > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function normalizeRule(raw: any): TrafficLimitRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const appIds: string[] = Array.isArray(raw.appIds)
    ? Array.from(new Set((raw.appIds as any[]).filter((x): x is string => typeof x === 'string' && x.length > 0)))
    : [];
  if (appIds.length === 0) return null;
  const appNames = Array.isArray(raw.appNames) ? raw.appNames.map((x: any) => String(x ?? '')) : [];
  const quotaBytes = Number.isFinite(Number(raw.quotaBytes)) && Number(raw.quotaBytes) > 0 ? Math.round(Number(raw.quotaBytes)) : null;
  const speedBps = Number.isFinite(Number(raw.speedBps)) && Number(raw.speedBps) > 0 ? Math.round(Number(raw.speedBps)) : null;
  const weekdays: number[] = Array.isArray(raw.weekdays)
    ? Array.from(new Set((raw.weekdays as any[]).map(Number).filter((n: number): n is number => Number.isInteger(n) && n >= 0 && n <= 6)))
    : [];
  const id = typeof raw.id === 'string' && raw.id ? raw.id : `limit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    id: id.slice(0, 80),
    appIds: appIds.slice(0, 200),
    appNames: appNames.slice(0, 200),
    quotaBytes,
    speedBps,
    startDate: asDateString(raw.startDate),
    endDate: asDateString(raw.endDate),
    startTime: asTimeString(raw.startTime),
    endTime: asTimeString(raw.endTime),
    weekdays,
    enabled: raw.enabled !== false,
    createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now(),
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 规则是否在给定时间生效（日期区间 + 星期 + 每日时段，可组合）。 */
export function isRuleActive(rule: TrafficLimitRule, now: Date = new Date()): boolean {
  if (!rule.enabled) return false;
  const dateKey = localDateKey(now);
  if (rule.startDate && dateKey < rule.startDate) return false;
  if (rule.endDate && dateKey > rule.endDate) return false;
  if (rule.weekdays && rule.weekdays.length > 0 && !rule.weekdays.includes(now.getDay())) return false;
  if (rule.startTime && rule.endTime) {
    const cur = now.getHours() * 60 + now.getMinutes();
    const [sh, sm] = rule.startTime.split(':').map(Number);
    const [eh, em] = rule.endTime.split(':').map(Number);
    const start = sh * 60 + sm;
    const end = eh * 60 + em;
    if (start <= end) {
      if (cur < start || cur >= end) return false;
    } else if (cur < start && cur >= end) {
      // 跨午夜：例如 22:00–06:00，只有 cur>=start 或 cur<end 才有效
      return false;
    }
  }
  return true;
}

function psq(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

async function runPowerShell(script: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      windowsHide: true,
      timeout: 20000,
    });
    return { ok: true };
  } catch (e: any) {
    const msg = String(e?.stderr || e?.message || e || '').trim();
    return { ok: false, error: msg.slice(0, 500) || 'PowerShell 执行失败' };
  }
}

interface AppliedItem {
  key: string;
  signature: string;
  name: string;
  path: string;
}

/**
 * 流量限制 / 速度限制的执行器。
 * - 流量上限：达到后通过 Windows 防火墙出站+入站规则阻断该应用。
 * - 速度上限：通过 Windows QoS 策略（New-NetQosPolicy）限制该应用吞吐。
 * 规则保存在 userData/traffic-limits.json，每秒不轮询；由 main 每 5 秒 reconcile。
 */
export class TrafficLimitService {
  private rules: TrafficLimitRule[] = [];
  private speedApplied = new Map<string, AppliedItem>();
  private blockApplied = new Map<string, AppliedItem>();
  private errors = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private reconcileChain: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string, private readonly db: AppDatabase) {
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      const list = Array.isArray(raw) ? raw : raw?.rules;
      if (Array.isArray(list)) this.rules = list.map(normalizeRule).filter(Boolean) as TrafficLimitRule[];
    } catch {
      this.rules = [];
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.rules, null, 2), 'utf8');
    } catch {
      /* ignore */
    }
  }

  getRules(): TrafficLimitRule[] {
    return this.rules;
  }

  setRules(raw: unknown): TrafficLimitRule[] {
    const list = Array.isArray(raw) ? raw : [];
    this.rules = list.map(normalizeRule).filter(Boolean).slice(0, 200) as TrafficLimitRule[];
    this.save();
    return this.rules;
  }

  private usageForRule(rule: TrafficLimitRule): number {
    let sum = 0;
    const since = Math.floor(Number(rule.createdAt || 0) / 60000);
    for (const appId of rule.appIds) {
      try {
        sum += this.db.getTrafficUsageSince(appId, since);
      } catch {
        /* ignore */
      }
    }
    return sum;
  }

  getState(): TrafficLimitState {
    const now = new Date();
    const statuses: TrafficLimitStatus[] = this.rules.map((rule) => {
      const used = this.usageForRule(rule);
      const activeNow = isRuleActive(rule, now);
      const exceeded = activeNow && rule.quotaBytes != null && used >= rule.quotaBytes;
      const blocked = activeNow && rule.appIds.some((_, i) => this.blockApplied.has(`${rule.id}|${i}`));
      const speedApplied =
        activeNow &&
        !exceeded &&
        rule.speedBps != null &&
        rule.appIds.length > 0 &&
        rule.appIds.every((_, i) => this.speedApplied.has(`${rule.id}|${i}`));
      const errs = rule.appIds.map((_, i) => this.errors.get(`${rule.id}|${i}`)).filter(Boolean);
      return {
        id: rule.id,
        activeNow,
        quotaUsedBytes: used,
        quotaExceeded: exceeded,
        speedApplied,
        blocked,
        error: errs.length ? (errs[0] as string) : null,
      };
    });
    return { rules: this.rules, statuses, enforcement: 'windows-qos+firewall' };
  }

  start(intervalMs = 5000): void {
    if (this.timer) return;
    void this.reconcile();
    this.timer = setInterval(() => void this.reconcile(), intervalMs);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.cleanupAll();
  }

  private desiredFor(now: Date): { speed: Map<string, AppliedItem>; block: Map<string, AppliedItem> } {
    const speed = new Map<string, AppliedItem>();
    const block = new Map<string, AppliedItem>();
    for (const rule of this.rules) {
      if (!isRuleActive(rule, now)) continue;
      const used = this.usageForRule(rule);
      const exceeded = rule.quotaBytes != null && used >= rule.quotaBytes;
      for (let i = 0; i < rule.appIds.length; i++) {
        const appId = rule.appIds[i];
        const appPath = this.db.getAppPath(appId) || '';
        const base = `NetScope-Limit-${rule.id}-${i}`;
        if (rule.speedBps != null && !exceeded && appPath) {
          const item: AppliedItem = { key: `${rule.id}|${i}`, signature: `${rule.speedBps}|${appPath}`, name: `${base}-speed`, path: appPath };
          speed.set(item.key, item);
        }
        if (exceeded && appPath) {
          const item: AppliedItem = { key: `${rule.id}|${i}`, signature: appPath, name: `${base}-block`, path: appPath };
          block.set(item.key, item);
        }
      }
    }
    return { speed, block };
  }

  /** 对齐期望状态：新增/更新应用，撤销不再需要的规则。调用会排队串行执行。 */
  reconcile(force = false): Promise<void> {
    const task = this.reconcileChain.then(() => this.reconcileOnce(force));
    this.reconcileChain = task.catch(() => undefined);
    return task;
  }

  private async reconcileOnce(force: boolean): Promise<void> {
    this.ticking = true;
    try {
      const { speed, block } = this.desiredFor(new Date());
      const desiredKeys = new Set([...speed.keys(), ...block.keys()]);
      for (const k of [...this.errors.keys()]) {
        if (!desiredKeys.has(k)) this.errors.delete(k);
      }
      for (const [key, cur] of [...this.speedApplied]) {
        if (!speed.has(key) || force || speed.get(key)!.signature !== cur.signature) {
          await this.removeSpeed(cur);
          this.speedApplied.delete(key);
        }
      }
      for (const [key, item] of speed) {
        if (!this.speedApplied.has(key) || force) {
          const ok = await this.applySpeed(item);
          if (ok) this.speedApplied.set(key, item);
        }
      }
      for (const [key, cur] of [...this.blockApplied]) {
        if (!block.has(key) || force || block.get(key)!.signature !== cur.signature) {
          await this.removeBlock(cur);
          this.blockApplied.delete(key);
        }
      }
      for (const [key, item] of block) {
        if (!this.blockApplied.has(key) || force) {
          const ok = await this.applyBlock(item);
          if (ok) this.blockApplied.set(key, item);
        }
      }
    } finally {
      this.ticking = false;
    }
  }

  private async applySpeed(item: AppliedItem): Promise<boolean> {
    const script =
      `$ErrorActionPreference='Stop'; ` +
      `Get-NetQosPolicy -Name ${psq(item.name)} -PolicyStore ActiveStore -ErrorAction SilentlyContinue | Remove-NetQosPolicy -Confirm:$false -ErrorAction SilentlyContinue; ` +
      `New-NetQosPolicy -Name ${psq(item.name)} -AppPathNameMatchCondition ${psq(item.path)} -ThrottleRateActionBitsPerSecond ${Number(item.signature.split('|')[0]) * 8} -PolicyStore ActiveStore -Confirm:$false | Out-Null`;
    const r = await runPowerShell(script);
    if (!r.ok) this.errors.set(item.key, r.error ?? '设置速度限制失败');
    else this.errors.delete(item.key);
    return r.ok;
  }

  private async removeSpeed(item: AppliedItem): Promise<void> {
    await runPowerShell(`Get-NetQosPolicy -Name ${psq(item.name)} -PolicyStore ActiveStore -ErrorAction SilentlyContinue | Remove-NetQosPolicy -Confirm:$false -ErrorAction SilentlyContinue`);
  }

  private async applyBlock(item: AppliedItem): Promise<boolean> {
    const script =
      `$ErrorActionPreference='Stop'; ` +
      `Get-NetFirewallRule -DisplayName ${psq(item.name)} -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue; ` +
      `New-NetFirewallRule -DisplayName ${psq(item.name)} -Direction Outbound -Action Block -Program ${psq(item.path)} -Profile Any -Enabled True | Out-Null; ` +
      `New-NetFirewallRule -DisplayName ${psq(item.name)} -Direction Inbound -Action Block -Program ${psq(item.path)} -Profile Any -Enabled True | Out-Null`;
    const r = await runPowerShell(script);
    if (!r.ok) this.errors.set(item.key, r.error ?? '设置流量限制阻断失败');
    else this.errors.delete(item.key);
    return r.ok;
  }

  private async removeBlock(item: AppliedItem): Promise<void> {
    await runPowerShell(`Get-NetFirewallRule -DisplayName ${psq(item.name)} -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue`);
  }

  private async cleanupAll(): Promise<void> {
    for (const [, item] of [...this.speedApplied]) await this.removeSpeed(item);
    for (const [, item] of [...this.blockApplied]) await this.removeBlock(item);
    this.speedApplied.clear();
    this.blockApplied.clear();
  }
}
