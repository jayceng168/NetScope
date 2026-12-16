import React from 'react';
import { ArrowDown, Download, FileDown, Globe, Network, Search, TrendingUp, Upload } from 'lucide-react';
import {
  Area,
  AreaChart,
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
import type { RangeQuery, TrafficApp, TrafficSummary } from '../types';
import {
  AppIcon,
  ChartTip,
  EmptyState,
  Notice,
  Pager,
  Segmented,
  SectionCard,
  SplitBar,
  Spinner,
  StatTile,
  usePaged,
} from '../components';
import { buildCsv, formatBytes, formatPercent, paletteColor, rangeTitle } from '../format';

interface Props {
  query: RangeQuery;
  retentionDays: number;
  refreshKey: number;
  icons: Record<string, string | null>;
  ensureIcons: (paths: (string | null | undefined)[]) => void;
  toast: (msg: string, tone?: 'ok' | 'err' | 'info') => void;
  systemRecordsEnabled?: boolean;
}

type SortKey = 'name' | 'down' | 'up' | 'total' | 'proxy' | 'direct';
type TrafficSourceView = 'all' | 'own' | 'system';

interface SeriesMap {
  [appId: string]: {
    up: number[];
    down: number[];
    ownUp?: number[];
    ownDown?: number[];
    systemUp?: number[];
    systemDown?: number[];
  };
}

function TrafficPage({ query, retentionDays, refreshKey, icons, ensureIcons, toast, systemRecordsEnabled }: Props) {
  const [summary, setSummary] = React.useState<TrafficSummary | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [series, setSeries] = React.useState<SeriesMap>({});
  const [sortKey, setSortKey] = React.useState<SortKey>('total');
  const [sortDir, setSortDir] = React.useState<'desc' | 'asc'>('desc');
  const [keyword, setKeyword] = React.useState('');
  const [sourceView, setSourceView] = React.useState<TrafficSourceView>('all');

  const qKey = `${query.preset ?? 'today'}|${query.days ?? ''}|${query.from ?? ''}|${query.to ?? ''}|${retentionDays}|${refreshKey}`;

  const load = React.useCallback(async () => {
    try {
      const s = await api.getTraffic(query);
      setSummary(s);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qKey]);

  React.useEffect(() => {
    setLoading(true);
    setSelected([]);
    setSeries({});
    setKeyword('');
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [load]);

  const viewData = React.useMemo(() => {
    if (!summary) return null;
    const sysTotal = (summary.systemUpBytes ?? 0) + (summary.systemDownBytes ?? 0);
    const ownT = summary.ownTotal ?? Math.max(0, summary.total - sysTotal);
    const ownU = summary.ownUpBytes ?? Math.max(0, summary.totalUp - (summary.systemUpBytes ?? 0));
    const ownD = summary.ownDownBytes ?? Math.max(0, summary.totalDown - (summary.systemDownBytes ?? 0));
    let buckets = summary.buckets;
    let apps = summary.apps.filter((a) => a.total > 0 || a.up > 0 || a.down > 0);
    let totalValue = summary.total;
    let upValue = summary.totalUp;
    let downValue = summary.totalDown;
    let peak = summary.peak;
    if (sourceView === 'own') {
      buckets = summary.buckets.map((b) => {
        const up = b.ownUp ?? 0;
        const down = b.ownDown ?? 0;
        return { ...b, up, down, total: up + down };
      });
      apps = summary.apps
        .map((a) => {
          const up = a.ownUp ?? 0;
          const down = a.ownDown ?? 0;
          return { ...a, up, down, total: a.ownTotal ?? up + down };
        })
        .filter((a) => a.total > 0 || a.up > 0 || a.down > 0);
      totalValue = ownT;
      upValue = ownU;
      downValue = ownD;
      peak = null;
      for (const b of buckets) if (b.total > 0 && (!peak || b.total > peak.total)) peak = { label: b.label, total: b.total };
    } else if (sourceView === 'system') {
      buckets = summary.buckets.map((b) => {
        const up = b.systemUp ?? 0;
        const down = b.systemDown ?? 0;
        return { ...b, up, down, total: up + down };
      });
      apps = summary.apps
        .map((a) => ({
          ...a,
          up: a.systemUp ?? 0,
          down: a.systemDown ?? 0,
          total: a.systemTotal ?? 0,
          proxyUp: 0,
          proxyDown: 0,
          directUp: 0,
          directDown: 0,
        }))
        .filter((a) => a.total > 0 || a.up > 0 || a.down > 0);
      totalValue = sysTotal;
      upValue = summary.systemUpBytes ?? 0;
      downValue = summary.systemDownBytes ?? 0;
      peak = null;
      for (const b of buckets) if (b.total > 0 && (!peak || b.total > peak.total)) peak = { label: b.label, total: b.total };
    }
    return { total: totalValue, totalUp: upValue, totalDown: downValue, buckets, apps, peak };
  }, [summary, sourceView]);
  const apps = viewData?.apps ?? [];
  const total = viewData?.total ?? 0;

  React.useEffect(() => {
    ensureIcons(apps.slice(0, 40).map((a) => a.path));
  }, [apps, ensureIcons]);

  // default selection: top 3 apps of the current range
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
      .getTrafficSeries(query, activeIds)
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
      const val = (x: TrafficApp): number => {
        if (sortKey === 'proxy') return (x.proxyUp ?? 0) + (x.proxyDown ?? 0);
        if (sortKey === 'direct') return (x.directUp ?? 0) + (x.directDown ?? 0);
        return x[sortKey] as number;
      };
      return (val(a) - val(b)) * dir;
    });
  }, [apps, sortKey, sortDir, keyword]);

  const { page, pages, slice, setPage } = usePaged(sorted, 12);
  const [exporting, setExporting] = React.useState(false);

  const exportCsv = async () => {
    if (!summary || sorted.length === 0) {
      toast('当前时间范围内没有可导出的流量数据', 'info');
      return;
    }
    setExporting(true);
    try {
      const content = buildCsv(
        [
          '应用名称',
          '路径',
          '下载(字节)',
          '上传(字节)',
          '总流量(字节)',
          '代理上传(字节)',
          '代理下载(字节)',
          '直连上传(字节)',
          '直连下载(字节)',
          '下载',
          '上传',
          '总流量',
          '代理流量',
          '直连流量',
          '占比(%)',
        ],
        sorted.map((a) => {
          const proxyTotal = (a.proxyUp ?? 0) + (a.proxyDown ?? 0);
          const directTotal = (a.directUp ?? 0) + (a.directDown ?? 0);
          return [
            a.name,
            a.path ?? '',
            a.down,
            a.up,
            a.total,
            a.proxyUp ?? 0,
            a.proxyDown ?? 0,
            a.directUp ?? 0,
            a.directDown ?? 0,
            formatBytes(a.down),
            formatBytes(a.up),
            formatBytes(a.total),
            formatBytes(proxyTotal),
            formatBytes(directTotal),
            total > 0 ? ((a.total / total) * 100).toFixed(2) : '0',
          ];
        }),
      );
      const res = await api.exportCsv({
        fileName: `netscope-traffic-${summary.range.fromDate}_${summary.range.toDate}.csv`,
        content,
      });
      if (!res.canceled) toast(`已导出 ${sorted.length} 款应用的流量数据`, 'ok');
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
      path: a.path,
      value: a.total,
      color: paletteColor(i),
    }));
    const rest = apps.slice(6).reduce((s, a) => s + a.total, 0);
    if (rest > 0) top.push({ id: '__other__', name: '其他应用', path: null, value: rest, color: '#a3a9bd' });
    return top;
  }, [apps]);

  const trendData = React.useMemo(() => {
    if (!summary) return [];
    return summary.buckets.map((b, i) => {
      const row: Record<string, number | string> = { label: b.label };
      for (const id of activeIds) {
        const s = series[id];
        if (!s) {
          row[id] = 0;
        } else if (sourceView === 'own') {
          row[id] = (s.ownUp?.[i] ?? 0) + (s.ownDown?.[i] ?? 0);
        } else if (sourceView === 'system') {
          row[id] = (s.systemUp?.[i] ?? 0) + (s.systemDown?.[i] ?? 0);
        } else {
          row[id] = (s.up[i] ?? 0) + (s.down[i] ?? 0);
        }
      }
      return row;
    });
  }, [summary, series, activeIds, sourceView]);

  const compareData = React.useMemo(() => {
    if (!summary) return [];
    return summary.buckets.map((b) => {
      const row: Record<string, number | string> = { label: b.label };
      if (sourceView !== 'system') row.own = Math.max(0, (b.ownUp ?? 0) + (b.ownDown ?? 0));
      if (sourceView !== 'own') row.system = (b.systemUp ?? 0) + (b.systemDown ?? 0);
      return row;
    });
  }, [summary, sourceView]);

  const appName = (id: string) => apps.find((a) => a.appId === id)?.name ?? id;

  if (!summary && loading) {
    return (
      <div className="page-loading">
        <Spinner size={22} /> 正在读取流量记录…
      </div>
    );
  }

  if (!summary && error) {
    return (
      <Notice tone="err">
        读取流量数据失败：{error}
        <button type="button" className="link-btn" onClick={() => void load()}>
          重试
        </button>
      </Notice>
    );
  }

  if (!summary) return null;

  const empty = total <= 0;
  const sortArrow = (key: SortKey) => (sortKey === key ? (sortDir === 'desc' ? ' ↓' : ' ↑') : '');
  const systemTotal = (summary.systemUpBytes ?? 0) + (summary.systemDownBytes ?? 0);
  const ownTotal = summary.ownTotal ?? Math.max(0, summary.total - systemTotal);
  const ownUp = summary.ownUpBytes ?? Math.max(0, summary.totalUp - (summary.systemUpBytes ?? 0));
  const ownDown = summary.ownDownBytes ?? Math.max(0, summary.totalDown - (summary.systemDownBytes ?? 0));
  const compareDiff = ownTotal - systemTotal;
  const isSystemView = sourceView === 'system';
  const isOwnView = sourceView === 'own';
  const proxyTotal = isSystemView ? 0 : summary.proxyTotal ?? 0;
  const directTotal = isSystemView ? 0 : isOwnView ? Math.max(0, ownTotal - proxyTotal) : summary.directTotal ?? 0;
  const viewProxyUp = isOwnView ? Math.min(ownUp, summary.proxyUp ?? 0) : summary.proxyUp ?? 0;
  const viewProxyDown = isOwnView ? Math.min(ownDown, summary.proxyDown ?? 0) : summary.proxyDown ?? 0;
  const viewDirectUp = isOwnView ? Math.max(0, ownUp - viewProxyUp) : summary.directUp ?? 0;
  const viewDirectDown = isOwnView ? Math.max(0, ownDown - viewProxyDown) : summary.directDown ?? 0;
  const viewPeak = viewData?.peak ?? null;

  return (
    <div className="page-stack">
      {error && <Notice tone="warn">刷新数据时出错：{error}（显示的是上次成功获取的数据）</Notice>}

      <div className="source-view-bar">
        <span className="source-view-label">数据来源</span>
        <Segmented<TrafficSourceView>
          value={sourceView}
          onChange={setSourceView}
          size="sm"
          options={[
            { value: 'all', label: '全部来源', title: '本软件记录 + 系统记录' },
            { value: 'own', label: '仅本软件', title: '只看本软件 ETW 实测记录' },
            {
              value: 'system',
              label: '仅系统记录',
              disabled: systemRecordsEnabled === false || systemTotal <= 0,
              title:
                systemRecordsEnabled === false
                  ? '系统记录当前不可用'
                  : systemTotal <= 0
                    ? '当前时间范围没有系统记录'
                    : '只看 Windows SRUM 系统记录',
            },
          ]}
        />
        <span className="source-view-hint">控制本页统计、图表与对比卡的取数口径；选择「仅本软件」或「仅系统记录」时，对比卡也只显示所选来源。</span>
      </div>

      <div className="tiles-row">
        <StatTile
          label="总流量"
          value={formatBytes(total)}
          sub={rangeTitle(summary.range)}
          icon={<TrendingUp size={16} />}
          tone="accent"
        />
        <StatTile
          label="下载"
          value={formatBytes(viewData?.totalDown ?? 0)}
          sub={`占比 ${formatPercent(viewData?.totalDown ?? 0, total)}`}
          icon={<Download size={16} />}
          tone="down"
        />
        <StatTile
          label="上传"
          value={formatBytes(viewData?.totalUp ?? 0)}
          sub={`占比 ${formatPercent(viewData?.totalUp ?? 0, total)}`}
          icon={<Upload size={16} />}
          tone="up"
        />
        <StatTile
          label="峰值时段"
          value={viewPeak && viewPeak.total > 0 ? formatBytes(viewPeak.total) : '—'}
          sub={viewPeak && viewPeak.total > 0 ? `${viewPeak.label} · 共 ${apps.length} 款应用` : '暂无数据'}
          icon={<ArrowDown size={16} />}
          tone="default"
        />
      </div>

      {sourceView !== 'own' && (systemTotal > 0 || systemRecordsEnabled === false) && (
        <div className="data-source-notes">
          {systemTotal > 0 && (
            <div className="data-source-note">
              {isSystemView ? '当前为仅系统记录视图（Windows SRUM）：' : '含系统记录回填：'}上行 {formatBytes(summary.systemUpBytes ?? 0)} · 下行 {formatBytes(summary.systemDownBytes ?? 0)}
              （仅回填本软件开始记录之前的时段，由 Windows SRUM 网络记录补齐；之后以本软件 ETW 记录为准）
              <br />
              系统记录只到应用级：其中「代理内核 / 系统内核」的汇总流量无法拆分到实际软件，已按原样显示，未做推断。
            </div>
          )}
          {systemRecordsEnabled === false && (
            <div className="data-source-note data-source-note-muted">系统记录当前不可用（仅显示本软件 ETW 记录）</div>
          )}
        </div>
      )}

      {!empty && (
        <SectionCard
          className="compare-card"
          title={sourceView === 'all' ? '本软件记录 vs 系统记录' : sourceView === 'own' ? '本软件记录' : '系统记录'}
          subtitle={
            sourceView === 'all'
              ? '两种来源分开统计、分别对比；曲线用两种颜色区分 · 本软件 = ETW 实测（自开始记录起） · 系统记录 = Windows SRUM（仅回填此前时段）'
              : sourceView === 'own'
                ? '当前筛选：仅本软件 · 只显示本软件 ETW 实测（自开始记录起）'
                : '当前筛选：仅系统记录 · 只显示 Windows SRUM 系统记录（仅回填此前时段）'
          }
        >
          <div className="compare-metrics">
            {sourceView !== 'system' && (
            <div className="compare-metric compare-metric-own">
              <span className="compare-metric-head">
                <i className="legend-dot" style={{ background: '#2563eb' }} /> 本软件记录（ETW 实测）
              </span>
              <span className="compare-metric-value">{formatBytes(ownTotal)}</span>
              <span className="compare-metric-sub">
                ↑ {formatBytes(ownUp)} · ↓ {formatBytes(ownDown)} · 占 {formatPercent(ownTotal, summary.total)}
              </span>
            </div>
            )}
            {sourceView !== 'own' && (
            <div className="compare-metric compare-metric-system">
              <span className="compare-metric-head">
                <i className="legend-dot" style={{ background: '#f59e0b' }} /> 系统记录（Windows SRUM）
              </span>
              <span className="compare-metric-value">{formatBytes(systemTotal)}</span>
              <span className="compare-metric-sub">
                {systemRecordsEnabled === false
                  ? '系统记录当前不可用'
                  : `↑ ${formatBytes(summary.systemUpBytes ?? 0)} · ↓ ${formatBytes(summary.systemDownBytes ?? 0)} · 占 ${formatPercent(systemTotal, summary.total)}`}
              </span>
            </div>
            )}
            {sourceView === 'all' && (
            <div className="compare-metric compare-metric-diff">
              <span className="compare-metric-head">差值（本软件 − 系统）</span>
              <span className="compare-metric-value">
                {compareDiff === 0 ? '0 B' : `${compareDiff > 0 ? '+' : '−'}${formatBytes(Math.abs(compareDiff))}`}
              </span>
              <span className="compare-metric-sub">两个来源互不混算，可分别核对</span>
            </div>
            )}
          </div>
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={compareData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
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
                tickFormatter={(v: number) => formatBytes(v)}
                tick={{ fontSize: 11, fill: 'var(--text-3)' }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                content={(p: any) => (
                  <ChartTip
                    {...p}
                    format={(e) => ({
                      label: e.dataKey === 'own' ? '本软件记录（ETW 实测）' : '系统记录（Windows SRUM）',
                      value: formatBytes(Number(e.value ?? 0)),
                      color: e.dataKey === 'own' ? '#2563eb' : '#f59e0b',
                    })}
                  />
                )}
              />
              {sourceView !== 'system' && <Line type="monotone" dataKey="own" name="本软件记录（ETW 实测）" stroke="#2563eb" strokeWidth={2} dot={false} isAnimationActive={false} />}
              {sourceView !== 'own' && <Line type="monotone" dataKey="system" name="系统记录（Windows SRUM）" stroke="#f59e0b" strokeWidth={2} strokeDasharray="5 3" dot={false} isAnimationActive={false} />}
            </LineChart>
          </ResponsiveContainer>
          <div className="chart-legend">
            {sourceView !== 'system' && <span>
              <i className="legend-dot" style={{ background: '#2563eb' }} /> 本软件记录（ETW 实测）
            </span>}
            {sourceView !== 'own' && <span>
              <i className="legend-dot" style={{ background: '#f59e0b' }} /> 系统记录（Windows SRUM）
            </span>}
          </div>
        </SectionCard>
      )}

      {!empty && !isSystemView && (
        <SectionCard
          className="split-card"
          title={
            <span className="title-with-icon">
              <Globe size={16} /> 流量出口拆分
            </span>
          }
          subtitle="按代理端口 / 系统代理识别的代理流量，与其余直连流量（含 TUN 虚拟网卡下的直连）；全部软件流量 · IPv4/IPv6 TCP/UDP · 直连 / 代理 / TUN 均计入"
        >
          <div className="exit-split">
            <div className="exit-split-stats">
              <div className="exit-split-item proxy">
                <span className="exit-split-label">
                  <i className="legend-dot" style={{ background: 'var(--accent)' }} /> 代理流量
                </span>
                <span className="exit-split-value">{formatBytes(proxyTotal)}</span>
                <span className="exit-split-sub">
                  占 {formatPercent(proxyTotal, total)} · ↓ {formatBytes(viewProxyDown)} · ↑ {formatBytes(viewProxyUp)}
                </span>
              </div>
              <div className="exit-split-item direct">
                <span className="exit-split-label">
                  <i className="legend-dot" style={{ background: 'var(--up)' }} /> 直连流量
                </span>
                <span className="exit-split-value">{formatBytes(directTotal)}</span>
                <span className="exit-split-sub">
                  占 {formatPercent(directTotal, total)} · ↓ {formatBytes(viewDirectDown)} · ↑ {formatBytes(viewDirectUp)}
                </span>
              </div>
            </div>
            <div className="exit-split-visual">
              <SplitBar a={proxyTotal} b={directTotal} height={12} showLabels={false} />
              <div className="exit-split-legend">
                <span>
                  <i className="legend-dot" style={{ background: 'var(--accent)' }} /> 代理 {formatPercent(proxyTotal, total)}
                </span>
                <span>
                  <i className="legend-dot" style={{ background: 'var(--up)' }} /> 直连 {formatPercent(directTotal, total)}
                </span>
                <span className="exit-split-note">
                  <Network size={13} /> 代理流量仅按识别到的代理端口 / 系统代理归属，未走代理的流量计为直连
                </span>
              </div>
            </div>
          </div>
        </SectionCard>
      )}

      {!empty && isSystemView && (
        <div className="data-source-note data-source-note-muted">
          当前为「仅系统记录」视图：Windows SRUM 只提供应用级汇总流量，无法区分代理 / 直连出口，因此该视图下不显示「流量出口拆分」。
        </div>
      )}

      {empty ? (
        <SectionCard>
          <EmptyState
            icon={<Download size={28} />}
            title={`${rangeTitle(summary.range)} 暂无流量记录`}
            desc="采集服务运行后，全部软件的上传 / 下载流量（直连 / 代理 / TUN 均计入）会按分钟汇总。若刚启动，请等待 1–2 分钟后再查看。"
          />
        </SectionCard>
      ) : (
        <>
          <div className="chart-grid traffic-charts">
            <SectionCard
              title="流量趋势"
              subtitle={`${summary.range.granularity === 'hour' ? '按小时' : '按天'}汇总 · 下载 / 上传 · 当前口径：${
                sourceView === 'own' ? '仅本软件' : sourceView === 'system' ? '仅系统记录' : '全部来源'
              }`}
            >
              <ResponsiveContainer width="100%" height={260}>
                <AreaChart data={viewData?.buckets ?? []} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="tDown" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#5b5bd6" stopOpacity={0.38} />
                      <stop offset="100%" stopColor="#5b5bd6" stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id="tUp" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#12b8a6" stopOpacity={0.34} />
                      <stop offset="100%" stopColor="#12b8a6" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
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
                    tickFormatter={(v: number) => formatBytes(v)}
                    tick={{ fontSize: 11, fill: 'var(--text-3)' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    content={(p: any) => (
                      <ChartTip
                        {...p}
                        format={(e) => ({
                          label: e.dataKey === 'down' ? '下载' : '上传',
                          value: formatBytes(Number(e.value ?? 0)),
                          color: e.dataKey === 'down' ? '#5b5bd6' : '#12b8a6',
                        })}
                      />
                    )}
                  />
                  <Area
                    type="monotone"
                    dataKey="down"
                    name="下载"
                    stroke="#5b5bd6"
                    strokeWidth={2}
                    fill="url(#tDown)"
                    isAnimationActive={false}
                  />
                  <Area
                    type="monotone"
                    dataKey="up"
                    name="上传"
                    stroke="#12b8a6"
                    strokeWidth={2}
                    fill="url(#tUp)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
              <div className="chart-legend">
                <span>
                  <i className="legend-dot" style={{ background: '#5b5bd6' }} /> 下载
                </span>
                <span>
                  <i className="legend-dot" style={{ background: '#12b8a6' }} /> 上传
                </span>
              </div>
            </SectionCard>

            <SectionCard title="流量构成" subtitle="按应用占总流量比例">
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
                              value: `${formatBytes(Number(e.value ?? 0))} · ${formatPercent(Number(e.value ?? 0), total)}`,
                              color: String(e.payload?.color ?? '#5b5bd6'),
                            })}
                          />
                        )}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="donut-center">
                    <span className="donut-center-value">{formatBytes(total)}</span>
                    <span className="donut-center-label">总流量</span>
                  </div>
                </div>
                <div className="donut-legend">
                  {donutData.map((d) => (
                    <div className="donut-legend-row" key={d.id}>
                      <i className="legend-dot" style={{ background: d.color }} />
                      <span className="donut-legend-name" title={d.name}>
                        {d.name}
                      </span>
                      <span className="donut-legend-val">{formatBytes(d.value)}</span>
                      <span className="donut-legend-pct">{formatPercent(d.value, total)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </SectionCard>
          </div>

          <SectionCard
            title="应用流量排行"
            subtitle={`全部软件流量 · IPv4/IPv6 TCP/UDP · 直连 / 代理 / TUN 均计入 · 共 ${apps.length} 款应用产生流量 · 勾选可在下方对比趋势（最多 5 款）`}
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
                  title="按当前筛选与排序导出应用流量明细（CSV，含代理上传 / 代理下载 / 直连上传 / 直连下载列，可用 Excel 打开）"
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
                    <th className="col-num sortable" onClick={() => onSort('down')}>
                      下载{sortArrow('down')}
                    </th>
                    <th className="col-num sortable" onClick={() => onSort('up')}>
                      上传{sortArrow('up')}
                    </th>
                    <th className="col-num sortable" onClick={() => onSort('total')}>
                      总流量{sortArrow('total')}
                    </th>
                    {!isSystemView && (
                      <>
                        <th className="col-num sortable" onClick={() => onSort('proxy')}>
                          代理{sortArrow('proxy')}
                        </th>
                        <th className="col-num sortable" onClick={() => onSort('direct')}>
                          直连{sortArrow('direct')}
                        </th>
                        <th className="col-split">代理 / 直连</th>
                      </>
                    )}
                    <th className="col-share">占比</th>
                  </tr>
                </thead>
                <tbody>
                  {slice.map((a) => {
                    const checked = activeIds.includes(a.appId);
                    const appProxy = (a.proxyUp ?? 0) + (a.proxyDown ?? 0);
                    const appDirect = (a.directUp ?? 0) + (a.directDown ?? 0);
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
                        <td className="col-num">{formatBytes(a.down)}</td>
                        <td className="col-num">{formatBytes(a.up)}</td>
                        <td className="col-num strong">{formatBytes(a.total)}</td>
                        {!isSystemView && (
                          <>
                            <td className="col-num" title={`代理上传 ${formatBytes(a.proxyUp ?? 0)} · 代理下载 ${formatBytes(a.proxyDown ?? 0)}`}>
                              {formatBytes(appProxy)}
                            </td>
                            <td className="col-num" title={`直连上传 ${formatBytes(a.directUp ?? 0)} · 直连下载 ${formatBytes(a.directDown ?? 0)}`}>
                              {formatBytes(appDirect)}
                            </td>
                            <td className="col-split">
                              <div className="split-cell" title={`代理 ${formatBytes(appProxy)}（${formatPercent(appProxy, a.total)}）· 直连 ${formatBytes(appDirect)}（${formatPercent(appDirect, a.total)}）`}>
                                <SplitBar
                                  a={appProxy}
                                  b={appDirect}
                                  height={6}
                                  showLabels={false}
                                  aColor="var(--accent)"
                                  bColor="var(--up)"
                                />
                                <span className="split-cell-pct">代理 {formatPercent(appProxy, a.total)}</span>
                              </div>
                            </td>
                          </>
                        )}
                        <td className="col-share">
                          <div className="share-cell">
                            <div className="share-bar">
                              <i style={{ width: `${Math.max(1, Math.min(100, (a.total / total) * 100))}%` }} />
                            </div>
                            <span>{formatPercent(a.total, total)}</span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {slice.length === 0 && (
                    <tr>
                      <td colSpan={isSystemView ? 6 : 9}>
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
            title="应用流量趋势对比"
            subtitle={`${summary.range.granularity === 'hour' ? '按小时' : '按天'}统计 · 下载 + 上传总量 · 当前口径：${
              sourceView === 'own' ? '仅本软件' : sourceView === 'system' ? '仅系统记录' : '全部来源'
            }`}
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
                  tickFormatter={(v: number) => formatBytes(v)}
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
                          value: formatBytes(Number(e.value ?? 0)),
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
          </SectionCard>
        </>
      )}
    </div>
  );
}

export default React.memo(TrafficPage);
