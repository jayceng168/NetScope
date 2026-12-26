import React from 'react';
import { ArrowDown, Download, FileDown, Gauge, Globe, Network, Plus, Search, Trash2, TrendingUp, Upload } from 'lucide-react';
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
import type { AppTrafficDetail, RangeQuery, TrafficApp, TrafficLimitRule, TrafficLimitState, TrafficSummary } from '../types';
import {
  AppIcon,
  ChartTip,
  EmptyState,
  Modal,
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
import './traffic-page.css';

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

const LIMIT_WEEKDAYS = [
  { value: 1, label: '一' },
  { value: 2, label: '二' },
  { value: 3, label: '三' },
  { value: 4, label: '四' },
  { value: 5, label: '五' },
  { value: 6, label: '六' },
  { value: 0, label: '日' },
];

function limitRuleSummary(r: TrafficLimitRule): string {
  const parts: string[] = [];
  if (r.quotaBytes != null) parts.push(`流量上限 ${formatBytes(r.quotaBytes)}`);
  if (r.speedBps != null) parts.push(`速度上限 ${formatBytes(r.speedBps)}/s`);
  return parts.join(' · ') || '未设置上限';
}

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
  const [limitState, setLimitState] = React.useState<TrafficLimitState>({ rules: [], statuses: [], enforcement: '' });
  const [limitSelected, setLimitSelected] = React.useState<string[]>([]);
  const [limitDialogOpen, setLimitDialogOpen] = React.useState(false);
  const [limitEditingId, setLimitEditingId] = React.useState<string | null>(null);
  const [limitQuota, setLimitQuota] = React.useState('');
  const [limitQuotaUnit, setLimitQuotaUnit] = React.useState<'MB' | 'GB'>('GB');
  const [limitSpeed, setLimitSpeed] = React.useState('');
  const [limitSpeedUnit, setLimitSpeedUnit] = React.useState<'KB/s' | 'MB/s'>('MB/s');
  const [limitStartDate, setLimitStartDate] = React.useState('');
  const [limitEndDate, setLimitEndDate] = React.useState('');
  const [limitStartTime, setLimitStartTime] = React.useState('');
  const [limitEndTime, setLimitEndTime] = React.useState('');
  const [limitWeekdays, setLimitWeekdays] = React.useState<number[]>([]);
  const [limitSaving, setLimitSaving] = React.useState(false);
  const [detailAppId, setDetailAppId] = React.useState<string | null>(null);
  const [detail, setDetail] = React.useState<AppTrafficDetail | null>(null);
  const [detailLoading, setDetailLoading] = React.useState(false);
  const [detailError, setDetailError] = React.useState<string | null>(null);
  const [detailFilter, setDetailFilter] = React.useState('');

  const qKey = `${query.preset ?? 'today'}|${query.days ?? ''}|${query.from ?? ''}|${query.to ?? ''}|${retentionDays}|${refreshKey}`;

  const detailConnections = React.useMemo(() => {
    const list = detail?.connections ?? [];
    const kw = detailFilter.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((c) =>
      `${c.remoteIp}:${c.remotePort} ${c.proto} ${c.isProxy ? '代理入口 代理' : '直连'}`.toLowerCase().includes(kw),
    );
  }, [detail, detailFilter]);

  React.useEffect(() => {
    setDetailFilter('');
    if (!detailAppId) {
      setDetail(null);
      return;
    }
    let alive = true;
    setDetailLoading(true);
    setDetailError(null);
    api
      .getTrafficDetail(detailAppId, query)
      .then((d) => {
        if (!alive) return;
        setDetail(d);
        if (!d) setDetailError('该应用在当前时间范围内没有流量记录');
      })
      .catch((e) => {
        if (alive) setDetailError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (alive) setDetailLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailAppId, qKey]);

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

  const reloadLimits = React.useCallback(async () => {
    try {
      setLimitState(await api.getTrafficLimits());
    } catch {
      /* keep last state */
    }
  }, []);

  React.useEffect(() => {
    void reloadLimits();
    const timer = setInterval(() => void reloadLimits(), 5000);
    return () => clearInterval(timer);
  }, [reloadLimits]);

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

  const limitRuleForApp = React.useMemo(() => {
    const m = new Map<string, TrafficLimitRule>();
    for (const r of limitState.rules) if (r.enabled) for (const id of r.appIds) if (!m.has(id)) m.set(id, r);
    return m;
  }, [limitState.rules]);
  const allLimitSelected = sorted.length > 0 && sorted.every((a) => limitSelected.includes(a.appId));
  const toggleLimitSelect = (id: string) => {
    setLimitSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };
  const toggleAllLimitSelect = () => {
    setLimitSelected(allLimitSelected ? [] : sorted.map((a) => a.appId));
  };

  const resetLimitForm = () => {
    setLimitEditingId(null);
    setLimitQuota('');
    setLimitQuotaUnit('GB');
    setLimitSpeed('');
    setLimitSpeedUnit('MB/s');
    setLimitStartDate('');
    setLimitEndDate('');
    setLimitStartTime('');
    setLimitEndTime('');
    setLimitWeekdays([]);
  };
  const openLimitDialog = (rule?: TrafficLimitRule) => {
    if (rule) {
      setLimitEditingId(rule.id);
      setLimitSelected(rule.appIds);
      setLimitQuota(rule.quotaBytes != null ? String(Number((rule.quotaBytes / 1024 ** 3).toFixed(2))) : '');
      setLimitQuotaUnit('GB');
      setLimitSpeed(rule.speedBps != null ? String(Number((rule.speedBps / 1024 ** 2).toFixed(2))) : '');
      setLimitSpeedUnit('MB/s');
      setLimitStartDate(rule.startDate ?? '');
      setLimitEndDate(rule.endDate ?? '');
      setLimitStartTime(rule.startTime ?? '');
      setLimitEndTime(rule.endTime ?? '');
      setLimitWeekdays(rule.weekdays ?? []);
    } else {
      resetLimitForm();
      if (limitSelected.length === 0) {
        toast('请先在排行表中勾选要限制的应用（可用表头全选）', 'info');
        return;
      }
    }
    setLimitDialogOpen(true);
  };

  const saveLimitRule = async () => {
    const editing = limitEditingId ? limitState.rules.find((r) => r.id === limitEditingId) : undefined;
    if (limitSelected.length === 0) {
      toast('请先勾选要限制的应用', 'info');
      return;
    }
    const quotaNum = limitQuota.trim() === '' ? null : Number(limitQuota);
    const speedNum = limitSpeed.trim() === '' ? null : Number(limitSpeed);
    if (quotaNum != null && (!Number.isFinite(quotaNum) || quotaNum <= 0)) {
      toast('请输入大于 0 的流量上限，或留空表示不限', 'err');
      return;
    }
    if (speedNum != null && (!Number.isFinite(speedNum) || speedNum <= 0)) {
      toast('请输入大于 0 的速度上限，或留空表示不限', 'err');
      return;
    }
    if (quotaNum == null && speedNum == null) {
      toast('至少填写流量上限或速度上限中的一项', 'err');
      return;
    }
    if ((limitStartDate && !limitEndDate) || (!limitStartDate && limitEndDate)) {
      toast('日期范围的开始和结束日期需要同时填写（或都留空）', 'err');
      return;
    }
    if (limitStartDate && limitEndDate && limitStartDate > limitEndDate) {
      toast('开始日期不能晚于结束日期', 'err');
      return;
    }
    if ((!!limitStartTime && !limitEndTime) || (!limitStartTime && !!limitEndTime)) {
      toast('每日时段的开始和结束时间需要同时填写（或都留空）', 'err');
      return;
    }
    const quotaBytes = quotaNum == null ? null : Math.round(quotaNum * (limitQuotaUnit === 'GB' ? 1024 ** 3 : 1024 ** 2));
    const speedBps = speedNum == null ? null : Math.round(speedNum * (limitSpeedUnit === 'MB/s' ? 1024 ** 2 : 1024));
    const appNames = limitSelected.map((id) => apps.find((a) => a.appId === id)?.name ?? id);
    const rule: TrafficLimitRule = {
      id: editing?.id ?? `limit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      appIds: [...limitSelected],
      appNames,
      quotaBytes,
      speedBps,
      startDate: limitStartDate || null,
      endDate: limitEndDate || null,
      startTime: limitStartTime || null,
      endTime: limitEndTime || null,
      weekdays: limitWeekdays,
      enabled: editing?.enabled ?? true,
      createdAt: editing?.createdAt ?? Date.now(),
    };
    const next = editing
      ? limitState.rules.map((r) => (r.id === editing.id ? rule : r))
      : [...limitState.rules, rule];
    setLimitSaving(true);
    try {
      const state = await api.saveTrafficLimits(next);
      setLimitState(state);
      setLimitDialogOpen(false);
      toast(editing ? '限制规则已更新' : '限制规则已保存', 'ok');
    } catch (e) {
      toast(`保存限制规则失败：${e instanceof Error ? e.message : String(e)}`, 'err');
    } finally {
      setLimitSaving(false);
    }
  };

  const deleteLimitRule = async (rule: TrafficLimitRule) => {
    try {
      const state = await api.saveTrafficLimits(limitState.rules.filter((r) => r.id !== rule.id));
      setLimitState(state);
      toast('限制规则已删除', 'ok');
    } catch (e) {
      toast(`删除限制规则失败：${e instanceof Error ? e.message : String(e)}`, 'err');
    }
  };

  const toggleLimitRule = async (rule: TrafficLimitRule) => {
    try {
      const state = await api.saveTrafficLimits(limitState.rules.map((r) => (r.id === rule.id ? { ...r, enabled: !r.enabled } : r)));
      setLimitState(state);
    } catch (e) {
      toast(`切换限制规则失败：${e instanceof Error ? e.message : String(e)}`, 'err');
    }
  };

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
    <div className="page-stack traffic-page">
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
            <div className="limit-toolbar">
              <span className="limit-toolbar-count traffic-selection-count" aria-live="polite">
                <span className="traffic-count-chip traffic-count-chip-compare" data-testid="traffic-compare-count">
                  对比 <strong>{activeIds.length}/5</strong>
                </span>
                <span className="traffic-count-chip traffic-count-chip-limit" data-testid="traffic-limit-count">
                  限流已选 <strong>{limitSelected.length} 款</strong>
                </span>
              </span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => openLimitDialog()}>
                <Gauge size={14} /> 设置流量 / 速度限制
              </button>
              <span className="limit-toolbar-hint">
                「对比」列：勾选要加入趋势图对比的应用（最多 5 款）。「限流」列：勾选要设置流量 / 速度上限的应用，可表头全选。
              </span>
            </div>
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th
                      className="col-check traffic-check-th traffic-check-th-compare"
                      scope="col"
                      title="对比：勾选要加入趋势图对比的应用（最多 5 款）"
                    >
                      <span className="traffic-col-label">对比</span>
                    </th>
                    <th
                      className="col-check traffic-check-th traffic-check-th-limit"
                      scope="col"
                      title="限流：勾选要设置流量 / 速度上限的应用（可表头全选）"
                    >
                      <span className="traffic-col-head">
                        <span className="traffic-col-label">限流</span>
                        <input
                          type="checkbox"
                          aria-label="全选限制对象"
                          data-testid="traffic-limit-select-all"
                          checked={allLimitSelected}
                          onChange={toggleAllLimitSelect}
                        />
                      </span>
                    </th>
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
                        <td className="col-check">
                          <input
                            type="checkbox"
                            aria-label={`${a.name} 加入限制选择`}
                            checked={limitSelected.includes(a.appId)}
                            onChange={() => toggleLimitSelect(a.appId)}
                          />
                        </td>
                        <td className="col-app">
                          <div className="app-cell">
                            <AppIcon name={a.name} path={a.path} icons={icons} size={32} />
                            <div className="app-cell-text">
                              <button
                                type="button"
                                className="app-cell-name app-detail-link"
                                title="点击查看该应用的流量明细"
                                onClick={() => setDetailAppId(a.appId)}
                              >
                                {a.name}
                              </button>
                              {limitRuleForApp.has(a.appId) && <span className="limit-badge">已设限</span>}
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
                      <td colSpan={isSystemView ? 7 : 10}>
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
            className="limit-rules-card"
            title="流量 / 速度限制"
            subtitle={`已配置 ${limitState.rules.length} 条规则 · 流量达上限 → 阻断该应用联网 · 速度上限 → Windows QoS 限速 · 每 5 秒核对生效`}
          >
            {limitState.rules.length === 0 ? (
              <EmptyState title="还没有流量限制规则" desc="在「应用流量排行」里勾选应用，再点「设置流量 / 速度限制」。" />
            ) : (
              <div className="limit-rule-list">
                {limitState.rules.map((r) => {
                  const st = limitState.statuses.find((s) => s.id === r.id);
                  const dateText = r.startDate || r.endDate ? `${r.startDate ?? '不限'} → ${r.endDate ?? '不限'}` : '不限日期';
                  const timeText = r.startTime && r.endTime ? `每日 ${r.startTime}–${r.endTime}` : '全天';
                  const weekText = r.weekdays.length
                    ? `周${r.weekdays.map((w) => LIMIT_WEEKDAYS.find((x) => x.value === w)?.label ?? w).join('、')}`
                    : '每天';
                  return (
                    <div key={r.id} className={`limit-rule ${r.enabled ? '' : 'limit-rule-off'}`}>
                      <div className="limit-rule-main">
                        <div className="limit-rule-title">
                          {r.appNames.join('、') || r.appIds.join('、')}
                          <span className="limit-rule-state">
                            {!r.enabled
                              ? '已停用'
                              : !st?.activeNow
                                ? '不在生效时间'
                                : st?.blocked || st?.quotaExceeded
                                  ? '已达流量上限，已阻断'
                                  : r.speedBps != null
                                    ? st?.speedApplied
                                      ? '限速生效中'
                                      : '限速未生效'
                                    : '生效中'}
                          </span>
                        </div>
                        <div className="limit-rule-detail">
                          {limitRuleSummary(r)} · {dateText} · {timeText} · {weekText} · 已用 {formatBytes(st?.quotaUsedBytes ?? 0)}
                          {r.speedBps != null ? (st?.speedApplied ? ' · 限速已生效' : ' · 限速未生效') : ''}
                          {st?.blocked ? ' · 已阻断联网' : ''}
                          {st?.error ? ` · 错误：${st.error}` : ''}
                        </div>
                      </div>
                      <div className="limit-rule-actions">
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => openLimitDialog(r)}>编辑</button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void toggleLimitRule(r)}>{r.enabled ? '停用' : '启用'}</button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void deleteLimitRule(r)}><Trash2 size={14} /> 删除</button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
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

      <Modal
        open={detailAppId !== null}
        title={`${detail?.app.name ?? apps.find((a) => a.appId === detailAppId)?.name ?? detailAppId ?? ''} · 流量明细`}
        onClose={() => setDetailAppId(null)}
        width={900}
        footer={<button type="button" className="btn btn-ghost" onClick={() => setDetailAppId(null)}>关闭</button>}
      >
        {detailLoading && !detail ? (
          <div className="page-loading"><Spinner size={22} /> 正在读取该应用的明细…</div>
        ) : detailError && !detail ? (
          <Notice tone="err">{detailError}</Notice>
        ) : detail ? (
          <div className="app-detail">
            <div className="app-detail-head">
              <span className="app-detail-path" title={detail.app.path ?? ''}>{detail.app.path ?? '未知路径'}</span>
              <span className="app-detail-range">{rangeTitle(detail.range)}</span>
            </div>
            <div className="app-detail-stats">
              <StatTile label="总流量" value={formatBytes(detail.app.total)} sub={`占比 ${formatPercent(detail.app.total, total)}`} />
              <StatTile label="下载" value={formatBytes(detail.app.down)} />
              <StatTile label="上传" value={formatBytes(detail.app.up)} />
              <StatTile label="代理" value={formatBytes((detail.app.proxyUp ?? 0) + (detail.app.proxyDown ?? 0))} />
              <StatTile label="直连" value={formatBytes((detail.app.directUp ?? 0) + (detail.app.directDown ?? 0))} />
            </div>
            <h4 className="app-detail-heading">流量去向 · 按远端地址（连接级明细）</h4>
            {!detail.connections || detail.connections.length === 0 ? (
              <EmptyState
                title="暂无连接级明细"
                desc="连接级明细从 v1.2.4 开始采集，此前的历史流量只有汇总记录；新产生的流量会在这里列出远端地址、端口和协议。"
              />
            ) : (
              <>
                <div className="app-detail-hint">
                  来自本机 ETW 网络事件，按分钟聚合同一应用与远端地址。直连流量显示真实远端 IP 和端口；经代理的流量在本地只能看到代理入口（127.0.0.1:端口），系统事件无法得知代理后的最终目标。地址为 IP/端口，不含域名。
                </div>
                <div className="app-detail-tools">
                  <input
                    className="input app-detail-filter"
                    placeholder="筛选地址 / 端口 / 协议…"
                    value={detailFilter}
                    onChange={(e) => setDetailFilter(e.target.value)}
                  />
                  <span className="app-detail-count">共 {detail.connections.length} 个远端地址（按流量降序，最多显示 200 个）</span>
                </div>
                <div className="table-scroll app-detail-table-wrap">
                  <table className="data-table app-detail-table app-conn-table">
                    <thead>
                      <tr>
                        <th>远端地址</th>
                        <th>类型</th>
                        <th>协议</th>
                        <th className="col-num">上传</th>
                        <th className="col-num">下载</th>
                        <th className="col-num">合计</th>
                        <th className="col-num">占比</th>
                        <th className="col-num">活跃</th>
                        <th>时段</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detailConnections.map((c) => {
                        const f = (m: number) => {
                          const d = new Date(m * 60000);
                          return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
                        };
                        return (
                          <tr key={`${c.proto}-${c.remoteIp}-${c.remotePort}-${c.isProxy ? 'p' : 'd'}`}>
                            <td className="app-conn-addr">{c.remoteIp}:{c.remotePort}</td>
                            <td><span className={c.isProxy ? 'conn-badge conn-badge-proxy' : 'conn-badge'}>{c.isProxy ? '代理入口' : '直连'}</span></td>
                            <td>{c.proto.toUpperCase()}</td>
                            <td className="col-num">{formatBytes(c.up)}</td>
                            <td className="col-num">{formatBytes(c.down)}</td>
                            <td className="col-num strong">{formatBytes(c.total)}</td>
                            <td className="col-num">{formatPercent(c.total, detail.app.total)}</td>
                            <td className="col-num">{c.activeMinutes} 分钟</td>
                            <td>{f(c.firstMinute)} – {f(c.lastMinute)}</td>
                          </tr>
                        );
                      })}
                      {detailConnections.length === 0 && (
                        <tr><td colSpan={9}><EmptyState title="没有匹配的远端地址" desc="换一个筛选词试试。" /></td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            )}
            <h4 className="app-detail-heading">按{detail.range.granularity === 'hour' ? '小时' : '天'}分布</h4>
            <div className="table-scroll app-detail-table-wrap">
              <table className="data-table app-detail-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th className="col-num">下载</th>
                    <th className="col-num">上传</th>
                    <th className="col-num">合计</th>
                    <th className="col-num">代理</th>
                    <th className="col-num">直连</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.buckets.filter((b) => b.total > 0).map((b) => (
                    <tr key={b.key}>
                      <td>{b.label}</td>
                      <td className="col-num">{formatBytes(b.down)}</td>
                      <td className="col-num">{formatBytes(b.up)}</td>
                      <td className="col-num strong">{formatBytes(b.total)}</td>
                      <td className="col-num">{formatBytes((b.proxyUp ?? 0) + (b.proxyDown ?? 0))}</td>
                      <td className="col-num">{formatBytes((b.directUp ?? 0) + (b.directDown ?? 0))}</td>
                    </tr>
                  ))}
                  {detail.buckets.every((b) => b.total <= 0) && (
                    <tr><td colSpan={6}><EmptyState title="当前时间范围没有该应用的流量" desc="换一个时间范围或数据来源看看。" /></td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <h4 className="app-detail-heading">流量最高的 30 个分钟记录（本软件实测）</h4>
            {detail.minutes.length === 0 ? (
              <EmptyState title="没有分钟级记录" desc="当前时间范围只有系统记录，系统记录只按小时回填。" />
            ) : (
              <div className="table-scroll app-detail-table-wrap">
                <table className="data-table app-detail-table">
                  <thead>
                    <tr>
                      <th>时间</th>
                      <th className="col-num">下载</th>
                      <th className="col-num">上传</th>
                      <th className="col-num">合计</th>
                      <th className="col-num">代理</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.minutes.map((m) => {
                      const d = new Date(m.minute * 60000);
                      const ts = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
                      return (
                        <tr key={m.minute}>
                          <td>{ts}</td>
                          <td className="col-num">{formatBytes(m.down)}</td>
                          <td className="col-num">{formatBytes(m.up)}</td>
                          <td className="col-num strong">{formatBytes(m.total)}</td>
                          <td className="col-num">{formatBytes(m.proxyUp + m.proxyDown)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={limitDialogOpen}
        title={limitEditingId ? '编辑流量 / 速度限制' : '设置流量 / 速度限制'}
        onClose={() => setLimitDialogOpen(false)}
        width={560}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setLimitDialogOpen(false)} disabled={limitSaving}>取消</button>
            <button type="button" className="btn btn-primary" onClick={() => void saveLimitRule()} disabled={limitSaving}>
              {limitSaving && <Spinner size={14} />} 保存规则
            </button>
          </>
        }
      >
        <div className="limit-form">
          <div className="limit-form-selected">已选应用：{limitSelected.map((id) => apps.find((a) => a.appId === id)?.name ?? id).join('、') || '无'}</div>
          <div className="limit-form-row">
            <label>流量上限</label>
            <input type="number" min="0" step="any" value={limitQuota} onChange={(e) => setLimitQuota(e.target.value)} placeholder="留空 = 不限" />
            <select value={limitQuotaUnit} onChange={(e) => setLimitQuotaUnit(e.target.value as 'MB' | 'GB')}>
              <option value="GB">GB</option>
              <option value="MB">MB</option>
            </select>
            <span className="limit-form-note">自创建规则起累计，达到后阻断该应用联网</span>
          </div>
          <div className="limit-form-row">
            <label>速度上限</label>
            <input type="number" min="0" step="any" value={limitSpeed} onChange={(e) => setLimitSpeed(e.target.value)} placeholder="留空 = 不限" />
            <select value={limitSpeedUnit} onChange={(e) => setLimitSpeedUnit(e.target.value as 'KB/s' | 'MB/s')}>
              <option value="MB/s">MB/s</option>
              <option value="KB/s">KB/s</option>
            </select>
            <span className="limit-form-note">Windows QoS 策略，仅对所选应用生效</span>
          </div>
          <div className="limit-form-row">
            <label>生效日期</label>
            <input type="date" value={limitStartDate} onChange={(e) => setLimitStartDate(e.target.value)} />
            <span>至</span>
            <input type="date" value={limitEndDate} onChange={(e) => setLimitEndDate(e.target.value)} />
          </div>
          <div className="limit-form-row">
            <label>每日时段</label>
            <input type="time" value={limitStartTime} onChange={(e) => setLimitStartTime(e.target.value)} />
            <span>至</span>
            <input type="time" value={limitEndTime} onChange={(e) => setLimitEndTime(e.target.value)} />
            <span className="limit-form-note">留空 = 全天（支持跨午夜）</span>
          </div>
          <div className="limit-form-row">
            <label>生效星期</label>
            <div className="limit-weekday-row">
              {LIMIT_WEEKDAYS.map((w) => (
                <button
                  key={w.value}
                  type="button"
                  className={`weekday-btn ${limitWeekdays.includes(w.value) ? 'on' : ''}`}
                  onClick={() => setLimitWeekdays((cur) => (cur.includes(w.value) ? cur.filter((x) => x !== w.value) : [...cur, w.value]))}
                >
                  {w.label}
                </button>
              ))}
            </div>
            <span className="limit-form-note">不选 = 每天</span>
          </div>
        </div>
      </Modal>
    </div>
  );
}

export default React.memo(TrafficPage);
