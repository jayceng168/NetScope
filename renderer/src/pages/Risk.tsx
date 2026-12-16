import React from 'react';
import { AlertTriangle, RefreshCw, ShieldAlert, ShieldCheck, Siren } from 'lucide-react';
import { api } from '../api';
import type { RangeQuery, RiskEvent, RiskResponse } from '../types';
import { Notice, RangePicker, SectionCard, Spinner, StatTile } from '../components';
import { formatDateTime, formatInt } from '../format';

interface Props {
  retentionDays: number;
  refreshKey: number;
}

const SEV_META: Record<string, { label: string; cls: string }> = {
  high: { label: '高危', cls: 'risk-sev-high' },
  medium: { label: '中危', cls: 'risk-sev-medium' },
  low: { label: '低危', cls: 'risk-sev-low' },
};

const CATEGORY_LABEL: Record<string, string> = {
  process: '进程行为',
  autostart: '开机自启',
  service: '系统服务',
};

export default function RiskPage({ retentionDays, refreshKey }: Props) {
  const [query, setQuery] = React.useState<RangeQuery>({ preset: 'today' });
  const [data, setData] = React.useState<RiskResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [sev, setSev] = React.useState<'all' | 'high' | 'medium' | 'low'>('all');
  const [cat, setCat] = React.useState<string>('all');
  const [expanded, setExpanded] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.getRisk(query);
      setData(r);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [query]);

  React.useEffect(() => {
    void load();
  }, [load, refreshKey]);

  if (!data && loading) {
    return (
      <div className="page-loading">
        <Spinner size={22} /> 正在读取风险操作记录…
      </div>
    );
  }
  if (!data && error) {
    return (
      <Notice tone="err">
        读取风险记录失败：{error}
        <button type="button" className="link-btn" onClick={() => void load()}>
          重试
        </button>
      </Notice>
    );
  }

  const stats = data?.stats ?? { total: 0, high: 0, medium: 0, low: 0, lastTs: null };
  const events = data?.events ?? [];
  const categories = Array.from(new Set(events.map((e) => e.category)));
  const filtered = events.filter((e) => (sev === 'all' || e.severity === sev) && (cat === 'all' || e.category === cat));
  const shown = filtered.slice(0, 300);

  return (
    <div className="page-stack">
      {error && <Notice tone="warn">刷新数据时出错：{error}（显示的是上次成功获取的数据）</Notice>}

      <div className="tiles-row tiles-row-4">
        <StatTile label="风险事件" value={formatInt(stats.total)} sub="当前时间范围" icon={<ShieldAlert size={16} />} tone="accent" />
        <StatTile label="高危" value={formatInt(stats.high)} sub="建议立即核查" icon={<Siren size={16} />} tone="down" />
        <StatTile label="中危" value={formatInt(stats.medium)} sub="需要关注" icon={<AlertTriangle size={16} />} tone="power" />
        <StatTile label="低危" value={formatInt(stats.low)} sub="一般记录" icon={<ShieldCheck size={16} />} tone="up" />
      </div>

      <SectionCard
        title="风险操作记录"
        subtitle="所有程序的风险操作审计：可疑进程命令行 · 开机自启项变化 · 系统服务变化（WMI 事件 + 注册表/服务轮询）"
        extra={
          <button type="button" className="btn btn-ghost" onClick={() => void load()} title="刷新">
            <RefreshCw size={13} className={loading ? 'spin' : ''} /> 刷新
          </button>
        }
      >
        <div className="risk-toolbar">
          <RangePicker query={query} onChange={setQuery} retentionDays={retentionDays} />
          <div className="risk-filter-group">
            <span className="risk-filter-label">级别</span>
            {(['all', 'high', 'medium', 'low'] as const).map((s) => (
              <button
                key={s}
                type="button"
                className={`range-tab ${sev === s ? 'active' : ''}`}
                onClick={() => setSev(s)}
              >
                {s === 'all' ? '全部' : SEV_META[s].label}
              </button>
            ))}
          </div>
          <div className="risk-filter-group">
            <span className="risk-filter-label">类别</span>
            <button type="button" className={`range-tab ${cat === 'all' ? 'active' : ''}`} onClick={() => setCat('all')}>
              全部
            </button>
            {categories.map((c) => (
              <button key={c} type="button" className={`range-tab ${cat === c ? 'active' : ''}`} onClick={() => setCat(c)}>
                {CATEGORY_LABEL[c] ?? c}
              </button>
            ))}
          </div>
        </div>

        {shown.length === 0 ? (
          <div className="risk-empty">
            {events.length === 0 ? '这段时间内没有记录到风险操作。' : '当前筛选条件下没有匹配的记录。'}
          </div>
        ) : (
          <div className="risk-list">
            {shown.map((e: RiskEvent) => {
              const m = SEV_META[e.severity] ?? SEV_META.low;
              const open = expanded === e.eventKey;
              return (
                <div key={e.eventKey} className={`risk-item ${m.cls}`}>
                  <div className="risk-item-main">
                    <span className={`risk-badge ${m.cls}`}>{m.label}</span>
                    <span className="risk-item-action">{e.action}</span>
                    <span className="risk-item-cat">{CATEGORY_LABEL[e.category] ?? e.category}</span>
                    <span className="risk-item-app">
                      {e.appName || '系统'} {e.pid ? `· PID ${e.pid}` : ''}
                    </span>
                    <span className="risk-item-time">{formatDateTime(e.ts)}</span>
                    <button type="button" className="link-btn" onClick={() => setExpanded(open ? null : e.eventKey)}>
                      {open ? '收起' : '详情'}
                    </button>
                  </div>
                  <div className="risk-item-detail">{e.detail}</div>
                  {open && (
                    <div className="risk-item-extra">
                      {e.cmdline && (
                        <div className="risk-cmdline">
                          <span>命令行</span>
                          <code>{e.cmdline}</code>
                        </div>
                      )}
                      <div className="risk-meta">
                        来源：{e.source} · 规则：{e.ruleId}
                        {e.path ? ` · 路径：${e.path}` : ''}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
            {filtered.length > shown.length && (
              <div className="risk-empty">仅显示前 {shown.length} 条（共 {filtered.length} 条）。</div>
            )}
          </div>
        )}
      </SectionCard>

      <SectionCard title="监测范围与规则" subtitle="风险记录只做本机展示，不上传任何数据">
        <div className="risk-scope-grid">
          <div>
            <b>进程行为</b>：WMI Win32_ProcessStartTrace 捕获所有新进程的命令行，匹配 18 条规则（PowerShell 编码/隐藏命令、下载执行、LSASS 内存导出、卷影副本删除、事件日志清空、服务创建、计划任务、注册表 Run 修改、临时目录执行等）。
          </div>
          <div>
            <b>开机自启</b>：轮询 HKCU/HKLM 的 Run / RunOnce（含 WOW6432Node）注册表项与启动文件夹，新增 / 删除 / 修改均记录。
          </div>
          <div>
            <b>系统服务</b>：轮询 Win32_Service 快照，新增 / 删除服务记录（临时目录或 PowerShell 路径提高为高危）。
          </div>
        </div>
      </SectionCard>
    </div>
  );
}
