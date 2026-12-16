import React from 'react';
import {
  BatteryCharging,
  Clock,
  Cpu,
  FileDown,
  Gauge,
  Info,
  Search,
  TrendingUp,
  Zap,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '../api';
import type { HardwareSummary, PowerSummary, RangeQuery } from '../types';
import {
  AppIcon,
  ChartTip,
  EmptyState,
  Notice,
  Pager,
  SectionCard,
  SourceBadge,
  Spinner,
  StatTile,
  usePaged,
} from '../components';
import {
  buildCsv,
  formatAvgPower,
  formatDuration,
  formatMj,
  formatPercent,
  formatWatts,
  formatWh,
  hwComponentColor,
  hwComponentLabel,
  hwHasData,
  hwPeakWatts,
  mjToMwh,
  paletteColor,
  rangeTitle,
} from '../format';

interface Props {
  query: RangeQuery;
  retentionDays: number;
  refreshKey: number;
  icons: Record<string, string | null>;
  ensureIcons: (paths: (string | null | undefined)[]) => void;
  toast: (msg: string, tone?: 'ok' | 'err' | 'info') => void;
  srumError?: string | null;
  srumLoading?: boolean;
  systemRecordsEnabled?: boolean;
  onNavigate?: (page: 'settings') => void;
}

type SortKey = 'name' | 'totalMj' | 'activeMs';

interface SeriesMap {
  [appId: string]: { total: number[] };
}

const COMPONENTS: { key: 'cpuMj' | 'displayMj' | 'diskMj' | 'netMj' | 'otherMj'; label: string; color: string }[] = [
  { key: 'cpuMj', label: 'CPU', color: '#5b5bd6' },
  { key: 'displayMj', label: '显示', color: '#f59f00' },
  { key: 'diskMj', label: '磁盘', color: '#22b8cf' },
  { key: 'netMj', label: '网络', color: '#40c057' },
  { key: 'otherMj', label: '其他', color: '#a3a9bd' },
];

const HW_ORDER = ['cpu', 'gpu', 'memory', 'storage', 'other'];

function PowerPage({
  query,
  retentionDays,
  refreshKey,
  icons,
  ensureIcons,
  toast,
  srumError,
  srumLoading,
  systemRecordsEnabled,
  onNavigate,
}: Props) {
  const [summary, setSummary] = React.useState<PowerSummary | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [series, setSeries] = React.useState<SeriesMap>({});
  const [sortKey, setSortKey] = React.useState<SortKey>('totalMj');
  const [sortDir, setSortDir] = React.useState<'desc' | 'asc'>('desc');
  const [keyword, setKeyword] = React.useState('');

  // v1.1: hardware / whole-machine power
  const [hardware, setHardware] = React.useState<HardwareSummary | null>(null);
  const [hwLoading, setHwLoading] = React.useState(true);
  const [hwError, setHwError] = React.useState<string | null>(null);

  const qKey = `${query.preset ?? 'today'}|${query.days ?? ''}|${query.from ?? ''}|${query.to ?? ''}|${retentionDays}|${refreshKey}`;

  const load = React.useCallback(async () => {
    try {
      const s = await api.getPower(query);
      setSummary(s);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qKey]);

  const loadHardware = React.useCallback(async () => {
    try {
      const h = await api.getHardware(query);
      setHardware(h);
      setHwError(null);
    } catch (e) {
      setHwError(e instanceof Error ? e.message : String(e));
    } finally {
      setHwLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qKey]);

  React.useEffect(() => {
    setLoading(true);
    setSelected([]);
    setSeries({});
    setKeyword('');
    void load();
    const timer = setInterval(() => void load(), 8000);
    return () => clearInterval(timer);
  }, [load]);

  React.useEffect(() => {
    setHwLoading(true);
    void loadHardware();
    const timer = setInterval(() => void loadHardware(), 8000);
    return () => clearInterval(timer);
  }, [loadHardware]);

  const apps = React.useMemo(() => (summary?.apps ?? []).filter((a) => a.totalMj > 0 || a.activeMs > 0), [summary]);
  const totalMj = summary?.totalMj ?? 0;

  React.useEffect(() => {
    ensureIcons(apps.slice(0, 40).map((a) => a.path));
  }, [apps, ensureIcons]);

  React.useEffect(() => {
    if (!summary) return;
    if (selected.length === 0 && apps.length > 0) {
      setSelected(apps.slice(0, 3).map((a) => a.appId));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary]);

  const activeIds = React.useMemo(() => {
    const ids = selected.filter((id) => apps.some((a) => a.appId === id));
    if (ids.length > 0) return ids;
    return apps.slice(0, 3).map((a) => a.appId);
  }, [selected, apps]);
  const activeKey = activeIds.join('|');

  React.useEffect(() => {
    if (!summary || activeIds.length === 0) {
      setSeries({});
      return;
    }
    let cancelled = false;
    api
      .getPowerSeries(query, activeIds)
      .then((r) => {
        if (!cancelled) setSeries(r.series);
      })
      .catch(() => {
        if (!cancelled) setSeries({});
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary?.range.fromMinute, summary?.range.toMinute, activeKey, refreshKey]);

  const toggleApp = (id: string) => {
    const cur = activeIds;
    if (cur.includes(id)) {
      if (cur.length <= 1) {
        toast('至少保留一款应用用于趋势对比', 'info');
        return;
      }
      setSelected(cur.filter((x) => x !== id));
    } else {
      if (cur.length >= 5) {
        toast('最多同时对比 5 款应用', 'info');
        return;
      }
      setSelected([...cur, id]);
    }
  };

  const sorted = React.useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    const list = kw
      ? apps.filter((a) => a.name.toLowerCase().includes(kw) || (a.path ?? '').toLowerCase().includes(kw))
      : apps;
    const dir = sortDir === 'desc' ? -1 : 1;
    return [...list].sort((a, b) => {
      if (sortKey === 'name') return a.name.localeCompare(b.name, 'zh-CN') * dir;
      return (a[sortKey] - b[sortKey]) * dir;
    });
  }, [apps, sortKey, sortDir, keyword]);

  const { page, pages, slice, setPage } = usePaged(sorted, 12);
  const [exporting, setExporting] = React.useState(false);

  const exportCsv = async () => {
    if (!summary || sorted.length === 0) {
      toast('当前时间范围内没有可导出的功耗数据', 'info');
      return;
    }
    setExporting(true);
    try {
      const mwh = (mj: number) => (mj / 3600).toFixed(2);
      const content = buildCsv(
        [
          '应用名称',
          '路径',
          '总功耗(mWh)',
          'CPU(mWh)',
          '显示(mWh)',
          '磁盘(mWh)',
          '网络(mWh)',
          '其他(mWh)',
          '累计应用活跃时长(毫秒)',
          '总功耗',
          '累计应用活跃时长',
          '占比(%)',
        ],
        sorted.map((a) => [
          a.name,
          a.path ?? '',
          mwh(a.totalMj),
          mwh(a.cpuMj),
          mwh(a.displayMj),
          mwh(a.diskMj),
          mwh(a.netMj),
          mwh(a.otherMj),
          a.activeMs,
          formatMj(a.totalMj),
          formatDuration(a.activeMs),
          totalMj > 0 ? ((a.totalMj / totalMj) * 100).toFixed(2) : '0',
        ]),
      );
      const res = await api.exportCsv({
        fileName: `netscope-power-${summary.range.fromDate}_${summary.range.toDate}.csv`,
        content,
      });
      if (!res.canceled) toast(`已导出 ${sorted.length} 款应用的功耗数据`, 'ok');
    } catch (e) {
      toast(`导出失败：${e instanceof Error ? e.message : String(e)}`, 'err');
    } finally {
      setExporting(false);
    }
  };

  const onSort = (key: SortKey) => {
    if (key === sortKey) setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    else {
      setSortKey(key);
      setSortDir(key === 'name' ? 'asc' : 'desc');
    }
  };

  const donutData = React.useMemo(() => {
    const top = apps.slice(0, 6).map((a, i) => ({
      id: a.appId,
      name: a.name,
      value: a.totalMj,
      color: paletteColor(i),
    }));
    const rest = apps.slice(6).reduce((s, a) => s + a.totalMj, 0);
    if (rest > 0) top.push({ id: '__other__', name: '其他应用', value: rest, color: '#a3a9bd' });
    return top;
  }, [apps]);

  const trendData = React.useMemo(() => {
    if (!summary) return [];
    return summary.buckets.map((b, i) => {
      const row: Record<string, number | string> = { label: b.label };
      for (const id of activeIds) {
        row[id] = series[id]?.total[i] ?? 0;
      }
      return row;
    });
  }, [summary, series, activeIds]);

  const appName = (id: string) => apps.find((a) => a.appId === id)?.name ?? id;

  /* ------------------------- hardware derived data ------------------------- */

  const hwComps = React.useMemo(() => {
    const list = hardware?.components ?? [];
    return [...list].sort((a, b) => {
      const ai = HW_ORDER.indexOf(a.id ?? a.component ?? '');
      const bi = HW_ORDER.indexOf(b.id ?? b.component ?? '');
      return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
    });
  }, [hardware]);

  const hwCompId = (c: { id?: string; component?: string; label: string }) => c.id ?? c.component ?? c.label;

  const measuredNames = React.useMemo(() => {
    if (hardware?.measuredComponents?.length) return hardware.measuredComponents.map((x) => hwComponentLabel(x));
    return hwComps
      .filter((c) => c.source === 'measured' || c.source === 'mixed')
      .map((c) => c.label || hwComponentLabel(hwCompId(c)));
  }, [hardware, hwComps]);

  const estimatedNames = React.useMemo(() => {
    if (hardware?.estimatedComponents?.length) return hardware.estimatedComponents.map((x) => hwComponentLabel(x));
    return hwComps
      .filter((c) => c.source === 'estimated' || c.source === 'mixed')
      .map((c) => c.label || hwComponentLabel(hwCompId(c)));
  }, [hardware, hwComps]);

  const measuredCount = measuredNames.length;
  const estimatedCount = estimatedNames.length;
  const hasHw = hwHasData(hardware);
  const hwPeak = hwPeakWatts(hardware);
  const hwTotalWh = hardware?.totalWh ?? 0;
  const hwAvg = hardware?.avgWatts ?? 0;
  const battery = hardware?.battery ?? null;
  const hwSystemFallbackWh = hardware?.systemFallbackWh ?? 0;
  const hwSystemFallbackMinutes = hardware?.systemFallbackMinutes ?? 0;

  const hwSeries = React.useMemo(() => {
    const map = new Map<string, { id: string; label: string; color: string }>();
    for (const c of hwComps) {
      const id = hwCompId(c);
      if (!map.has(id)) {
        map.set(id, {
          id,
          label: c.label || hwComponentLabel(id),
          color: hwComponentColor(id, map.size),
        });
      }
    }
    for (const b of hardware?.buckets ?? []) {
      for (const id of Object.keys(b.components ?? {})) {
        if (!map.has(id)) {
          map.set(id, { id, label: hwComponentLabel(id), color: hwComponentColor(id, map.size) });
        }
      }
    }
    return Array.from(map.values());
  }, [hardware, hwComps]);

  const hwTrendData = React.useMemo(() => {
    const buckets = hardware?.buckets ?? [];
    return buckets.map((b) => {
      const row: Record<string, number | string> = { label: b.label };
      for (const s of hwSeries) row[s.id] = b.components?.[s.id] ?? 0;
      return row;
    });
  }, [hardware, hwSeries]);

  const hwShare = (share: number | undefined | null): number => {
    const v = share ?? 0;
    return v > 1 ? v / 100 : v;
  };

  const batteryText = battery
    ? battery.hasBattery
      ? `${battery.acOnline ? '接通电源' : '电池供电'} · 电量 ${battery.percent}%${
          battery.rateW ? ` · ${battery.acOnline ? '当前功率' : '放电功率'} ${formatWatts(Math.abs(battery.rateW))}` : ''
        }`
      : '无电池（台式机 / AC 供电）'
    : '电池信息：暂无';

  if (!summary && loading) {
    return (
      <div className="page-loading">
        <Spinner size={22} /> 正在读取功耗记录…
      </div>
    );
  }

  if (!summary && error) {
    return (
      <Notice tone="err">
        读取功耗数据失败：{error}
        <button type="button" className="link-btn" onClick={() => void load()}>
          重试
        </button>
      </Notice>
    );
  }

  if (!summary) return null;

  const empty = totalMj <= 0;
  const sortArrow = (key: SortKey) => (sortKey === key ? (sortDir === 'desc' ? ' ↓' : ' ↑') : '');
  const topApp = apps[0];

  return (
    <div className="page-stack">
      {error && <Notice tone="warn">刷新数据时出错：{error}（显示的是上次成功获取的数据）</Notice>}

      {/* ===================== 硬件与整机功耗 ===================== */}
      <div className="block-head">
        <div className="block-head-text">
          <h2>
            <Cpu size={18} /> 硬件与整机功耗
          </h2>
          <p>硬件传感器 + 模型估算 · 覆盖 CPU / GPU / 内存 / 存储 / 其他，实测与估算组件分别标注</p>
        </div>
        <div className="block-head-badges">
          <SourceBadge source="measured" title="由硬件传感器直接读取" />
          <SourceBadge source="estimated" title="基于使用率、TDP 与容量模型估算" />
        </div>
      </div>

      {hwError && (
        <Notice tone="warn">
          读取硬件功耗失败：{hwError}
          {hardware ? '（显示的是上次成功获取的数据）' : ''}
        </Notice>
      )}

      <div className="tiles-row">
        <StatTile
          label="整机平均功率"
          value={hasHw ? formatWatts(hwAvg) : '—'}
          sub={hardware?.range ? rangeTitle(hardware.range) : '当前范围'}
          icon={<Gauge size={16} />}
          tone="power"
        />
        <StatTile
          label="区间总能耗"
          value={formatWh(hwTotalWh)}
          sub={`采样 ${hardware?.sampleCount ?? '—'} 次 · 按分钟汇总`}
          icon={<BatteryCharging size={16} />}
          tone="accent"
        />
        <StatTile
          label="峰值功率"
          value={hasHw ? formatWatts(hwPeak) : '—'}
          sub={hardware?.backend ? `采样后端：${hardware.backend}` : '整机瞬时峰值'}
          icon={<Zap size={16} />}
          tone="power"
        />
        <StatTile
          label="实测 / 估算组件"
          value={hwComps.length > 0 ? `${measuredCount} / ${estimatedCount}` : '—'}
          sub={`实测组件 ${measuredCount} 项 · 估算组件 ${estimatedCount} 项`}
          icon={<Cpu size={16} />}
          tone="default"
        />
      </div>

      {(hwSystemFallbackWh > 0 || systemRecordsEnabled === false) && (
        <div className="data-source-notes">
          {hwSystemFallbackWh > 0 && (
            <div className="data-source-note">
              其中系统记录估算 {formatWh(hwSystemFallbackWh)}（缺少本软件硬件采样的时段由 SRUM 能耗折算补齐
              {hwSystemFallbackMinutes > 0 ? `，共 ${hwSystemFallbackMinutes} 分钟` : ''}）
            </div>
          )}
          {systemRecordsEnabled === false && (
            <div className="data-source-note data-source-note-muted">系统记录当前不可用，仅本软件硬件采样</div>
          )}
        </div>
      )}

      <div className={`hw-battery-strip ${battery?.hasBattery ? '' : 'no-battery'}`}>
        <span className="hw-battery-icon">
          <BatteryCharging size={16} />
        </span>
        <span className="hw-battery-main">{batteryText}</span>
        {battery?.detail && (
          <span className="hw-battery-detail" title={battery.detail}>
            {battery.detail}
          </span>
        )}
        {battery?.source && <SourceBadge source={battery.source} />}
      </div>

      {!hardware && hwLoading ? (
        <SectionCard>
          <div className="page-loading">
            <Spinner size={20} /> 正在读取硬件功耗记录…
          </div>
        </SectionCard>
      ) : !hasHw ? (
        <SectionCard>
          <EmptyState
            icon={<Cpu size={26} />}
            title={`${hardware?.range ? rangeTitle(hardware.range) : '当前范围'} 暂无硬件功耗数据`}
            desc={
              hardware?.error
                ? `硬件功耗采样暂不可用：${hardware.error}`
                : '采集服务运行并完成硬件采样后，这里会按分钟汇总 CPU / GPU / 内存 / 存储等组件的功率与能耗。若刚启动，请稍候片刻；若长时间无数据，请检查实时监控页中的硬件采样状态。'
            }
          />
        </SectionCard>
      ) : (
        <>
          <SectionCard
            title="组件功耗"
            subtitle="各硬件组件在当前范围内的平均功率、能耗、峰值与温度（来源：实测 / 估算）"
          >
            <div className="hw-comp-grid">
              {hwComps.map((c, i) => {
                const id = hwCompId(c);
                const label = c.label || hwComponentLabel(id);
                const color = hwComponentColor(id, i);
                const share = hwShare(c.share);
                const peak = hwPeakWatts(c);
                const unavailable = c.source === 'unavailable' && !(c.avgWatts > 0);
                return (
                  <div className={`hw-comp-card hw-comp-${id}`} key={id}>
                    <div className="hw-comp-head">
                      <span className="hw-comp-name">
                        <i className="legend-dot" style={{ background: color }} /> {label}
                      </span>
                      <SourceBadge source={c.source} />
                    </div>
                    <div className="hw-comp-watts">
                      {unavailable ? '—' : formatWatts(c.avgWatts)}
                      <small>平均功率</small>
                    </div>
                    <div className="hw-comp-meta">
                      <span>
                        能耗 <b>{formatWh(c.energyWh)}</b>
                      </span>
                      <span>
                        峰值 <b>{unavailable ? '—' : formatWatts(peak)}</b>
                      </span>
                      {c.tempC !== null && c.tempC !== undefined && (
                        <span>
                          温度 <b>{c.tempC.toFixed(0)} °C</b>
                        </span>
                      )}
                    </div>
                    <div className="hw-comp-bar">
                      <i style={{ width: `${Math.max(2, Math.min(100, share * 100))}%`, background: color }} />
                    </div>
                    <div className="hw-comp-foot">
                      <span>占整机 {formatPercent(share, 1)}</span>
                      <span>
                        {c.source === 'measured'
                          ? '传感器实测'
                          : c.source === 'estimated'
                            ? '模型估算'
                            : c.source === 'mixed'
                              ? '实测 + 估算'
                              : '不可用'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </SectionCard>

          <div className="chart-grid">
            <SectionCard
              title="硬件功耗趋势"
              subtitle={`${summary.range.granularity === 'hour' ? '按小时' : '按天'}汇总 · 各组件平均功率堆叠（W）`}
            >
              {hwTrendData.length > 0 && hwSeries.length > 0 ? (
                <>
                  <ResponsiveContainer width="100%" height={250}>
                    <BarChart data={hwTrendData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barCategoryGap="22%">
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--grid-line)" />
                      <XAxis
                        dataKey="label"
                        tick={{ fontSize: 11, fill: 'var(--text-3)' }}
                        axisLine={false}
                        tickLine={false}
                        interval="preserveStartEnd"
                        minTickGap={24}
                      />
                      <YAxis
                        width={58}
                        tickFormatter={(v: number) => `${Math.round(v)} W`}
                        tick={{ fontSize: 11, fill: 'var(--text-3)' }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        cursor={{ fill: 'var(--hover-bg)' }}
                        content={(p: any) => (
                          <ChartTip
                            {...p}
                            title={p?.label ? String(p.label) : ''}
                            format={(e) => {
                              const s = hwSeries.find((x) => x.id === e.dataKey);
                              return {
                                label: s?.label ?? String(e.name ?? ''),
                                value: formatWatts(Number(e.value ?? 0)),
                                color: s?.color,
                              };
                            }}
                          />
                        )}
                      />
                      {hwSeries.map((s, i) => (
                        <Bar
                          key={s.id}
                          dataKey={s.id}
                          name={s.label}
                          stackId="hw"
                          fill={s.color}
                          isAnimationActive={false}
                          radius={i === hwSeries.length - 1 ? [3, 3, 0, 0] : [0, 0, 0, 0]}
                        />
                      ))}
                    </BarChart>
                  </ResponsiveContainer>
                  <div className="chart-legend">
                    {hwSeries.map((s) => (
                      <span key={s.id}>
                        <i className="legend-dot" style={{ background: s.color }} /> {s.label}
                      </span>
                    ))}
                  </div>
                </>
              ) : (
                <EmptyState
                  icon={<Cpu size={24} />}
                  title="当前范围暂无分时硬件功耗"
                  desc="硬件功耗按分钟采样并汇总到时间桶，稍候即可看到趋势。"
                />
              )}
            </SectionCard>

            <SectionCard title="组件占比" subtitle="按组件平均功率占整机比例（悬停查看能耗与来源）">
              {hwComps.length > 0 ? (
                <div className="hw-share-list">
                  {hwComps.map((c, i) => {
                    const id = hwCompId(c);
                    const label = c.label || hwComponentLabel(id);
                    const color = hwComponentColor(id, i);
                    const share = hwShare(c.share);
                    return (
                      <div
                        className="hw-share-row"
                        key={id}
                        title={`${label}：平均 ${formatWatts(c.avgWatts)} · 能耗 ${formatWh(c.energyWh)} · 峰值 ${formatWatts(
                          hwPeakWatts(c),
                        )} · ${c.tempC !== null && c.tempC !== undefined ? `温度 ${c.tempC.toFixed(0)} °C · ` : ''}来源 ${c.source}`}
                      >
                        <span className="hw-share-name">
                          <i className="legend-dot" style={{ background: color }} />
                          <span className="hw-share-label">{label}</span>
                          <SourceBadge source={c.source} />
                        </span>
                        <span className="hw-share-bar">
                          <i style={{ width: `${Math.max(1, Math.min(100, share * 100))}%`, background: color }} />
                        </span>
                        <span className="hw-share-pct">{formatPercent(share, 1)}</span>
                        <span className="hw-share-val">{formatWatts(c.avgWatts)}</span>
                      </div>
                    );
                  })}
                  <div className="hw-share-total">
                    <span>整机平均</span>
                    <b>{formatWatts(hwAvg)}</b>
                    <span>·</span>
                    <span>区间总能耗</span>
                    <b>{formatWh(hwTotalWh)}</b>
                  </div>
                </div>
              ) : (
                <EmptyState icon={<Cpu size={24} />} title="暂无组件占比数据" desc="等待硬件功耗采样完成后展示。" />
              )}
            </SectionCard>
          </div>
        </>
      )}

      <div className="hw-notes">
        <div className="hw-notes-title">
          <Info size={15} /> 数据完整性与口径说明
        </div>
        <ul>
          <li>
            <b>实测 / 估算：</b>实测组件：{measuredNames.length > 0 ? measuredNames.join('、') : '无'}；估算组件：
            {estimatedNames.length > 0 ? estimatedNames.join('、') : '无'}。实测来自硬件传感器（如 GPU 功耗），估算基于使用率、TDP
            与容量模型（CPU 估算 TDP 可在设置中调整）。
          </li>
          <li>
            <b>未覆盖硬件：</b>主板、风扇、显示器、外设及电源转换损耗通常不在传感器覆盖范围内，因此整机功耗为“已覆盖组件合计”，可能低于插座实测值。
          </li>
          <li>
            <b>与软件功耗的区别：</b>软件功耗为 Windows SRUM 逐应用估算（按进程归属），整机功耗为硬件传感器 + 模型估算；两者统计口径不同，不应简单相减当作“损耗”。
          </li>
          <li>
            <b>数据来源：</b>硬件功耗由采集服务在后台按分钟采样并汇总，所有数据仅保存在本机。
          </li>
        </ul>
      </div>

      {/* ===================== 软件功耗（SRUM） ===================== */}
      <div className="block-head">
        <div className="block-head-text">
          <h2>
            <Zap size={18} /> 软件功耗（SRUM 应用估算）
          </h2>
          <p>基于 Windows SRUM 能耗估算的软件级功耗统计 · 按进程归属，约 30–60 秒延迟</p>
        </div>
      </div>

      {systemRecordsEnabled === false ? (
        <SectionCard>
          <EmptyState
            icon={<Zap size={28} />}
            title="系统记录当前不可用，软件功耗不可用"
            desc="软件功耗来自 Windows SRUM 能耗记录。"
          >
            <button type="button" className="btn btn-primary" onClick={() => onNavigate?.('settings')}>
              去设置开启
            </button>
          </EmptyState>
        </SectionCard>
      ) : (
        <>
      {srumError && (
        <Notice tone="warn">
          Windows SRUM 能耗数据暂不可用：{srumError}。软件功耗统计依赖系统 SRUM 服务（DPS / SRUDB.dat），部分精简系统或虚拟机可能不支持。
        </Notice>
      )}
      {srumLoading && !srumError && (
        <Notice tone="info">正在首次导入 Windows SRUM 能耗数据（通常需要 10–30 秒），导入完成后各软件功耗会自动出现。</Notice>
      )}

      <div className="tiles-row">
        <StatTile
          label="软件总功耗"
          value={formatMj(totalMj)}
          sub={rangeTitle(summary.range)}
          icon={<Zap size={16} />}
          tone="power"
        />
        <StatTile
          label="软件平均功率"
          value={formatAvgPower(totalMj, summary.activeMs)}
          sub={`应用累计活跃 ${(summary.activeMs / 3600000).toFixed(1)} 小时`}
          icon={<BatteryCharging size={16} />}
          tone="accent"
        />
        <StatTile
          label="最高功耗应用"
          value={topApp ? topApp.name : '—'}
          sub={topApp ? `${formatMj(topApp.totalMj)} · ${formatPercent(topApp.totalMj, totalMj)}` : '暂无数据'}
          icon={<TrendingUp size={16} />}
          tone="default"
        />
        <StatTile
          label="最高功耗时段"
          value={summary.peak && summary.peak.totalMj > 0 ? formatMj(summary.peak.totalMj) : '—'}
          sub={summary.peak && summary.peak.totalMj > 0 ? `${summary.peak.label} · 共 ${apps.length} 款应用` : '暂无数据'}
          icon={<Clock size={16} />}
          tone="default"
        />
      </div>

      {empty ? (
        <SectionCard>
          <EmptyState
            icon={<Zap size={28} />}
            title={`${rangeTitle(summary.range)} 暂无软件功耗记录`}
            desc="软件功耗数据来自 Windows SRUM 能耗估算（约 30–60 秒延迟）。若刚启动，请稍候片刻；若长时间无数据，请检查实时监控页中的 SRUM 状态。"
          />
        </SectionCard>
      ) : (
        <>
          <div className="chart-grid traffic-charts">
            <SectionCard
              title="软件功耗趋势"
              subtitle={`${summary.range.granularity === 'hour' ? '按小时' : '按天'}汇总 · 按能耗组件堆叠（mWh 等价值）`}
            >
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={summary.buckets} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barCategoryGap="22%">
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--grid-line)" />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: 'var(--text-3)' }}
                    axisLine={false}
                    tickLine={false}
                    interval="preserveStartEnd"
                    minTickGap={24}
                  />
                  <YAxis
                    width={72}
                    tickFormatter={(v: number) => formatMj(v)}
                    tick={{ fontSize: 11, fill: 'var(--text-3)' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: 'var(--hover-bg)' }}
                    content={(p: any) => (
                      <ChartTip
                        {...p}
                        format={(e) => {
                          const c = COMPONENTS.find((x) => x.key === e.dataKey);
                          return {
                            label: c?.label ?? String(e.name ?? ''),
                            value: formatMj(Number(e.value ?? 0)),
                            color: c?.color,
                          };
                        }}
                      />
                    )}
                  />
                  {COMPONENTS.map((c) => (
                    <Bar
                      key={c.key}
                      dataKey={c.key}
                      name={c.label}
                      stackId="energy"
                      fill={c.color}
                      isAnimationActive={false}
                      radius={c.key === 'otherMj' ? [3, 3, 0, 0] : [0, 0, 0, 0]}
                    />
                  ))}
                </BarChart>
              </ResponsiveContainer>
              <div className="chart-legend">
                {COMPONENTS.map((c) => (
                  <span key={c.key}>
                    <i className="legend-dot" style={{ background: c.color }} /> {c.label}
                  </span>
                ))}
              </div>
            </SectionCard>

            <SectionCard title="软件功耗构成" subtitle="按应用占总功耗比例">
              <div className="donut-wrap">
                <div className="donut-chart">
                  <ResponsiveContainer width="100%" height={190}>
                    <PieChart>
                      <Pie
                        data={donutData}
                        dataKey="value"
                        nameKey="name"
                        innerRadius={58}
                        outerRadius={84}
                        paddingAngle={2}
                        stroke="none"
                        isAnimationActive={false}
                      >
                        {donutData.map((d) => (
                          <Cell key={d.id} fill={d.color} />
                        ))}
                      </Pie>
                      <Tooltip
                        content={(p: any) => (
                          <ChartTip
                            {...p}
                            format={(e) => ({
                              label: String(e.payload?.name ?? e.name ?? ''),
                              value: `${formatMj(Number(e.value ?? 0))} · ${formatPercent(Number(e.value ?? 0), totalMj)}`,
                              color: String(e.payload?.color ?? '#5b5bd6'),
                            })}
                          />
                        )}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="donut-center">
                    <span className="donut-center-value">{formatMj(totalMj)}</span>
                    <span className="donut-center-label">总功耗</span>
                  </div>
                </div>
                <div className="donut-legend">
                  {donutData.map((d) => (
                    <div className="donut-legend-row" key={d.id}>
                      <i className="legend-dot" style={{ background: d.color }} />
                      <span className="donut-legend-name" title={d.name}>
                        {d.name}
                      </span>
                      <span className="donut-legend-val">{formatMj(d.value)}</span>
                      <span className="donut-legend-pct">{formatPercent(d.value, totalMj)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </SectionCard>
          </div>

          <SectionCard
            title="应用功耗排行"
            subtitle={`共 ${apps.length} 款应用产生能耗记录 · 勾选可在下方对比趋势（最多 5 款）`}
            extra={
              <div className="table-tools">
                <div className="search-box">
                  <Search size={14} />
                  <input
                    type="text"
                    placeholder="搜索应用名称或路径"
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={exporting}
                  onClick={() => void exportCsv()}
                  title="按当前筛选与排序导出应用功耗明细（CSV，可用 Excel 打开）"
                >
                  {exporting ? <Spinner size={13} /> : <FileDown size={14} />} 导出 CSV
                </button>
              </div>
            }
            bodyClass="table-card-body"
          >
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th className="col-check" />
                    <th className="col-app sortable" onClick={() => onSort('name')}>
                      应用{sortArrow('name')}
                    </th>
                    <th className="col-num sortable" onClick={() => onSort('totalMj')}>
                      功耗{sortArrow('totalMj')}
                    </th>
                    <th className="col-share">占比</th>
                    <th className="col-num">平均功率</th>
                    <th className="col-num sortable" onClick={() => onSort('activeMs')}>
                      活跃时长{sortArrow('activeMs')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {slice.map((a) => {
                    const checked = activeIds.includes(a.appId);
                    return (
                      <tr key={a.appId} className={checked ? 'row-selected' : ''}>
                        <td className="col-check">
                          <button
                            type="button"
                            className={`check ${checked ? 'checked' : ''}`}
                            onClick={() => toggleApp(a.appId)}
                            aria-label={checked ? '取消对比' : '加入对比'}
                          >
                            {checked && (
                              <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                                <path d="M1.5 5.2L4 7.6L8.5 2.6" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                              </svg>
                            )}
                          </button>
                        </td>
                        <td className="col-app">
                          <div className="app-cell">
                            <AppIcon name={a.name} path={a.path} icons={icons} size={32} />
                            <div className="app-cell-text">
                              <span className="app-cell-name" title={a.name}>
                                {a.name}
                              </span>
                              {a.path && (
                                <span className="app-cell-path" title={a.path}>
                                  {a.path}
                                </span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="col-num strong">{formatMj(a.totalMj)}</td>
                        <td className="col-share">
                          <div className="share-cell">
                            <div className="share-bar">
                              <i style={{ width: `${Math.max(1, Math.min(100, (a.totalMj / totalMj) * 100))}%` }} />
                            </div>
                            <span>{formatPercent(a.totalMj, totalMj)}</span>
                          </div>
                        </td>
                        <td className="col-num">{formatAvgPower(a.totalMj, a.activeMs)}</td>
                        <td className="col-num">{formatDuration(a.activeMs)}</td>
                      </tr>
                    );
                  })}
                  {slice.length === 0 && (
                    <tr>
                      <td colSpan={6}>
                        <EmptyState title="没有匹配的应用" desc="试试其他关键词。" />
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <Pager page={page} pages={pages} onChange={setPage} total={sorted.length} />
          </SectionCard>

          <SectionCard
            title="应用功耗趋势对比"
            subtitle={`${summary.range.granularity === 'hour' ? '按小时' : '按天'}统计 · 各应用能耗估算值`}
            extra={
              <div className="chip-row">
                {activeIds.map((id) => {
                  const idx = apps.findIndex((a) => a.appId === id);
                  const color = paletteColor(idx < 0 ? 0 : idx);
                  return (
                    <span className="legend-chip" key={id}>
                      <i className="legend-dot" style={{ background: color }} />
                      {appName(id)}
                    </span>
                  );
                })}
              </div>
            }
          >
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={trendData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--grid-line)" />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: 'var(--text-3)' }}
                  axisLine={false}
                  tickLine={false}
                  interval="preserveStartEnd"
                  minTickGap={24}
                />
                <YAxis
                  width={72}
                  tickFormatter={(v: number) => formatMj(v)}
                  tick={{ fontSize: 11, fill: 'var(--text-3)' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  content={(p: any) => (
                    <ChartTip
                      {...p}
                      format={(e) => {
                        const id = String(e.dataKey ?? '');
                        const idx = apps.findIndex((a) => a.appId === id);
                        return {
                          label: appName(id),
                          value: formatMj(Number(e.value ?? 0)),
                          color: paletteColor(idx < 0 ? 0 : idx),
                        };
                      }}
                    />
                  )}
                />
                {activeIds.map((id) => {
                  const idx = apps.findIndex((a) => a.appId === id);
                  return (
                    <Line
                      key={id}
                      type="monotone"
                      dataKey={id}
                      name={appName(id)}
                      stroke={paletteColor(idx < 0 ? 0 : idx)}
                      strokeWidth={2}
                      dot={false}
                      isAnimationActive={false}
                    />
                  );
                })}
              </LineChart>
            </ResponsiveContainer>
            <p className="footnote">
              软件功耗为 Windows SRUM「能耗估算（Energy Estimation）」提供的进程级 mWh 等价值，含 CPU、显示、磁盘、网络与其他组件，按进程归属估算；与上方“硬件与整机功耗”口径不同（整机为硬件传感器 + 模型估算），两者不应简单相减当作损耗。不同硬件与驱动下精度有限，仅用于相对比较与趋势观察。
            </p>
          </SectionCard>
        </>
      )}
        </>
      )}
    </div>
  );
}

export default React.memo(PowerPage);
