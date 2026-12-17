import React from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  BatteryCharging,
  Clock,
  Cpu,
  Download,
  Gauge,
  Globe,
  Layers,
  Network as NetworkIcon,
  Router,
  Shield,
  Upload,
  Wifi,
  Zap,
} from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { Overview, PageId, PeriodStats, RangeQuery } from '../types';
import { api } from '../api';
import { AppIcon, ChartTip, EmptyState, Notice, SectionCard, StatTile, StatusDot } from '../components';
import {
  describeNetworkExit,
  formatBytes,
  formatDuration,
  formatMj,
  formatPercent,
  formatRate,
  formatTime,
  formatWatts,
  formatWh,
  hwHasData,
  hwPeakWatts,
  mjToMwh,
  paletteColor,
} from '../format';

export interface RealtimePoint {
  t: number;
  down: number;
  up: number;
  power?: number;
  cpu?: number;
  gpu?: number | null;
  mem?: number | null;
  memUsedGb?: number | null;
  memTotalGb?: number | null;
}

interface Props {
  overview: Overview | null;
  realtime: RealtimePoint[];
  icons: Record<string, string | null>;
  ensureIcons: (paths: (string | null | undefined)[]) => void;
  onNavigate: (page: PageId, query?: RangeQuery) => void;
  onRestartCapture: () => void;
  restarting: boolean;
  refreshKey?: number;
}

export default function OverviewPage({ overview, realtime, icons, ensureIcons, onNavigate, onRestartCapture, restarting, refreshKey = 0 }: Props) {
  const capture = overview?.capture;
  const clash = overview?.clash;
  const live = overview?.live;
  const traffic = overview?.trafficToday;
  const power = overview?.powerToday;
  const hardware = overview?.hardware;
  const network = overview?.network ?? capture?.network ?? null;
  const proxyDetection = overview?.proxyDetection ?? capture?.proxyDetection ?? null;

  const topTraffic = React.useMemo(() => (traffic?.apps ?? []).filter((a) => a.total > 0).slice(0, 6), [traffic]);
  const topPower = React.useMemo(() => (power?.apps ?? []).filter((a) => a.totalMj > 0).slice(0, 6), [power]);

  const [periodDays, setPeriodDays] = React.useState(7);
  const [periodDaysInput, setPeriodDaysInput] = React.useState('7');
  const [periodStats, setPeriodStats] = React.useState<PeriodStats | null>(null);
  const [periodLoading, setPeriodLoading] = React.useState(true);
  const [periodError, setPeriodError] = React.useState<string | null>(null);
  const [periodInvalid, setPeriodInvalid] = React.useState(false);
  const [periodReload, setPeriodReload] = React.useState(0);

  React.useEffect(() => {
    let cancelled = false;
    setPeriodLoading(true);
    setPeriodError(null);
    api
      .getPeriodStats(periodDays)
      .then((stats) => {
        if (!cancelled) {
          setPeriodStats(stats);
          setPeriodLoading(false);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setPeriodError(e instanceof Error ? e.message : String(e));
          setPeriodLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [periodDays, refreshKey, periodReload]);

  const choosePeriodDays = (n: number) => {
    setPeriodDaysInput(String(n));
    setPeriodDays(n);
    setPeriodInvalid(false);
    setPeriodReload((v) => v + 1);
  };

  const applyPeriodDays = () => {
    const n = Number(periodDaysInput);
    if (!Number.isInteger(n) || n < 1 || n > 36500) {
      setPeriodInvalid(true);
      return;
    }
    setPeriodInvalid(false);
    setPeriodDays(n);
    setPeriodReload((v) => v + 1);
  };

  React.useEffect(() => {
    ensureIcons([...topTraffic.map((a) => a.path), ...topPower.map((a) => a.path)]);
  }, [topTraffic, topPower, ensureIcons]);

  const activeApps = React.useMemo(() => {
    const set = new Set<string>();
    for (const a of traffic?.apps ?? []) if (a.total > 0) set.add(a.appId);
    for (const a of power?.apps ?? []) if (a.totalMj > 0) set.add(a.appId);
    return set.size;
  }, [traffic, power]);

  const downRate = live?.totalDownRate ?? 0;
  const upRate = live?.totalUpRate ?? 0;
  const battery = live?.power ?? capture?.power ?? null;
  const hwLive = live?.hardware ?? null;
  const latestRealtime = realtime.length ? realtime[realtime.length - 1] : null;
  const hwSensors = (overview?.capture?.hardware?.sensors ?? {}) as Record<string, unknown>;
  const numOrNull = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null;
  const cpuUsage = latestRealtime?.cpu ?? live?.cpu?.totalPercent ?? numOrNull(hwSensors.cpuUtilPercent);
  const gpuUsage = latestRealtime?.gpu ?? numOrNull(hwSensors.gpuUtilPercent);
  const memUsage = latestRealtime?.mem ?? numOrNull(hwSensors.memoryUsagePercent);
  const memUsedGb = latestRealtime?.memUsedGb ?? numOrNull(hwSensors.memoryUsedGb);
  const memTotalGb = latestRealtime?.memTotalGb ?? numOrNull(hwSensors.memoryTotalGb);
  const usagePct = (value: number | null | undefined) =>
    value == null || !Number.isFinite(value) ? '—' : `${Math.round(value)}%`;
  const usageWidth = (value: number | null | undefined) => Math.max(0, Math.min(100, value ?? 0));

  const exit = describeNetworkExit({
    tun: capture?.tun ?? live?.tun,
    systemProxy: capture?.systemProxy ?? live?.systemProxy,
  });

  const adapters = network?.adapters ?? [];
  const activeAdapter =
    adapters.find((a) => a.name === network?.primary) ?? adapters.find((a) => a.status === 'Up') ?? null;
  const primaryIpv4 = network?.primaryIpv4 || activeAdapter?.ipv4?.[0] || '';
  const primaryIpv6 = activeAdapter?.ipv6?.[0] || '';
  const gateway = network?.gateway || activeAdapter?.gateways?.[0] || '';
  const hasNetworkInfo = Boolean(network && (network.primary || adapters.length > 0));

  const proxyDetectedNames = (proxyDetection?.detected ?? []).map((d) => d.name).filter(Boolean);
  const proxyRowText = clash?.available
    ? `Clash Verge · ${clash.modeLabel || '未知模式'}`
    : proxyDetectedNames.length > 0
      ? proxyDetectedNames.join('、')
      : '未检测到已知代理软件（不影响统计）';
  const proxyRowTitle = [
    clash?.available && clash.controller ? `控制器：${clash.controller}` : '',
    clash?.available && clash.currentNode ? `当前节点：${clash.currentNode}` : '',
    proxyDetectedNames.length > 0 ? `检测到：${proxyDetectedNames.join('、')}` : '',
    proxyDetection?.ports?.length ? `代理端口：${proxyDetection.ports.join(', ')}` : '',
    proxyDetection?.sources?.length ? `识别来源：${proxyDetection.sources.join('、')}` : '',
  ]
    .filter(Boolean)
    .join('；');

  const hwComps = hardware?.components ?? [];
  const measuredCount =
    hardware?.measuredComponents?.length ?? hwComps.filter((c) => c.source === 'measured' || c.source === 'mixed').length;
  const estimatedCount =
    hardware?.estimatedComponents?.length ?? hwComps.filter((c) => c.source === 'estimated' || c.source === 'mixed').length;
  const hasHw = hwHasData(hardware);
  const hwPeak = hwPeakWatts(hardware);
  const hwTotalWh = hardware?.totalWh ?? 0;
  const hwAvg = hardware?.avgWatts ?? 0;

  const batteryText = battery
    ? battery.hasBattery
      ? `${battery.acOnline ? '接通电源' : '电池供电'} · 电量 ${battery.batteryPercent}%`
      : '无电池（AC 供电）'
    : '—';
  const powerRowText = hwLive
    ? `${batteryText} · 当前整机 ${formatWatts(hwLive.totalWatts)}`
    : hasHw
      ? `${batteryText} · 今日平均 ${formatWatts(hwAvg)}`
      : batteryText;

  const captureTone: 'ok' | 'warn' | 'err' | 'idle' = !capture
    ? 'idle'
    : capture.ready
      ? 'ok'
      : capture.elevationDenied || capture.error
        ? 'err'
        : 'warn';

  const adapterTitle = activeAdapter
    ? [
        activeAdapter.description,
        activeAdapter.type,
        activeAdapter.status,
        activeAdapter.ipv4?.length ? `IPv4：${activeAdapter.ipv4.join(', ')}` : '',
        activeAdapter.ipv6?.length ? `IPv6：${activeAdapter.ipv6.join(', ')}` : '',
        activeAdapter.gateways?.length ? `网关：${activeAdapter.gateways.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : undefined;

  const ipTitle = network
    ? [
        network.primaryIpv4 ? `IPv4：${network.primaryIpv4}` : '无 IPv4',
        activeAdapter?.ipv6?.length ? `IPv6：${activeAdapter.ipv6.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : undefined;

  return (
    <div className="page-stack">
      {capture && !capture.ready && (
        <Notice tone={capture.elevationDenied || capture.error ? 'err' : 'warn'}>
          {capture.elevationDenied ? (
            <span>
              未获得管理员权限，无法读取系统级流量数据。请点击
              <button type="button" className="link-btn" onClick={onRestartCapture} disabled={restarting}>
                {restarting ? '正在重试…' : '重新启动采集'}
              </button>
              ，并在系统弹出的用户账户控制窗口中点击「是」。
            </span>
          ) : capture.error ? (
            <span>
              采集服务未运行：{capture.error}
              <button type="button" className="link-btn" onClick={onRestartCapture} disabled={restarting}>
                {restarting ? '正在重启…' : '重启采集'}
              </button>
            </span>
          ) : (
            <span>正在启动采集服务… 首次启动可能需要几秒钟（如弹出管理员权限确认，请点击「是」）。</span>
          )}
        </Notice>
      )}

      <div className="hero-grid">
        <div className="hero-main-col">
        <SectionCard
          className="hero-live"
          title={
            <span className="title-with-icon">
              <Activity size={17} /> 实时流量
            </span>
          }
          subtitle={`基于 ETW 内核事件，按真实进程归属统计 · 最近 ${Math.max(1, realtime.length)} 秒`}
          extra={
            <div className="live-badges">
              <span className="live-rate down">
                <ArrowDown size={14} /> {formatRate(downRate)}
              </span>
              <span className="live-rate up">
                <ArrowUp size={14} /> {formatRate(upRate)}
              </span>
            </div>
          }
        >
          <div className="hero-chart">
            {realtime.length >= 2 ? (
              <ResponsiveContainer width="100%" height={210}>
                <AreaChart data={realtime} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="gradDown" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#5b5bd6" stopOpacity={0.35} />
                      <stop offset="100%" stopColor="#5b5bd6" stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id="gradUp" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#12b8a6" stopOpacity={0.32} />
                      <stop offset="100%" stopColor="#12b8a6" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--grid-line)" />
                  <XAxis
                    dataKey="t"
                    tickFormatter={(v: number) => formatTime(v)}
                    tick={{ fontSize: 11, fill: 'var(--text-3)' }}
                    axisLine={false}
                    tickLine={false}
                    minTickGap={40}
                  />
                  <YAxis
                    width={72}
                    tickFormatter={(v: number) => formatRate(v)}
                    tick={{ fontSize: 11, fill: 'var(--text-3)' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    content={(p: any) => (
                      <ChartTip
                        {...p}
                        title={p?.label ? formatTime(Number(p.label)) : ''}
                        format={(e) => ({
                          label: e.dataKey === 'down' ? '下载' : '上传',
                          value: formatRate(Number(e.value ?? 0)),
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
                    fill="url(#gradDown)"
                    isAnimationActive={false}
                    dot={false}
                  />
                  <Area
                    type="monotone"
                    dataKey="up"
                    name="上传"
                    stroke="#12b8a6"
                    strokeWidth={2}
                    fill="url(#gradUp)"
                    isAnimationActive={false}
                    dot={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <EmptyState
                icon={<Activity size={26} />}
                title={capture?.ready ? '正在采集实时速率…' : '等待采集服务就绪'}
                desc="采集服务就绪后，这里会每秒刷新所有软件的上传 / 下载速率。"
              />
            )}
          </div>
          <div className="hero-legend">
            <span>
              <i className="legend-dot" style={{ background: '#5b5bd6' }} /> 下载速率
            </span>
            <span>
              <i className="legend-dot" style={{ background: '#12b8a6' }} /> 上传速率
            </span>
            <span className="hero-legend-note">
              <Clock size={13} /> 统计窗口 {live?.windowSec ?? 5} 秒
            </span>
          </div>
        </SectionCard>

        <SectionCard
          className="hero-power"
          title={
            <span className="title-with-icon">
              <Zap size={17} /> 实时功耗
            </span>
          }
          subtitle={`硬件传感器实时采样，整机总功耗与分项 · 最近 ${Math.max(1, realtime.length)} 秒`}
          extra={
            <div className="live-badges">
              <span className="live-rate power">
                <Zap size={14} /> {hwLive ? formatWatts(hwLive.totalWatts) : '—'}
              </span>
            </div>
          }
        >
          <div className="hero-chart hero-power-chart">
            {realtime.length >= 2 ? (
              <ResponsiveContainer width="100%" height={160}>
                <AreaChart data={realtime} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="gradPower" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#f59e0b" stopOpacity={0.32} />
                      <stop offset="100%" stopColor="#f59e0b" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--grid-line)" />
                  <XAxis
                    dataKey="t"
                    tickFormatter={(v: number) => formatTime(v)}
                    tick={{ fontSize: 11, fill: 'var(--text-3)' }}
                    axisLine={false}
                    tickLine={false}
                    minTickGap={40}
                  />
                  <YAxis
                    width={72}
                    tickFormatter={(v: number) => formatWatts(v)}
                    tick={{ fontSize: 11, fill: 'var(--text-3)' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    content={(p: any) => (
                      <ChartTip
                        {...p}
                        title={p?.label ? formatTime(Number(p.label)) : ''}
                        format={(e) => ({
                          label: '整机功耗',
                          value: formatWatts(Number(e.value ?? 0)),
                          color: '#f59e0b',
                        })}
                      />
                    )}
                  />
                  <Area
                    type="monotone"
                    dataKey="power"
                    name="整机功耗"
                    stroke="#f59e0b"
                    strokeWidth={2}
                    fill="url(#gradPower)"
                    isAnimationActive={false}
                    dot={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <EmptyState
                icon={<Zap size={26} />}
                title={capture?.ready ? '正在采集实时功耗…' : '等待硬件传感器就绪'}
                desc="采集服务就绪后，这里会每秒刷新整机总功耗与分项。"
              />
            )}
          </div>
          <div className="hero-legend">
            <span>
              <i className="legend-dot" style={{ background: '#f59e0b' }} /> 整机总功耗
            </span>
            <span className="hero-legend-note">
              <Clock size={13} /> 当前 {hwLive ? formatWatts(hwLive.totalWatts) : '—'}
            </span>
            {hwLive?.components?.slice(0, 4).map((c) => (
              <span key={c.id}>
                {c.label} {formatWatts(c.watts)}
              </span>
            ))}
          </div>
        </SectionCard>
        </div>

        <SectionCard
          className="hero-status"
          title={
            <span className="title-with-icon">
              <Shield size={17} /> 运行状态
            </span>
          }
          extra={
            <button type="button" className="link-btn" onClick={() => onNavigate('live')}>
              实时监控 →
            </button>
          }
        >
          <div className="status-list">
            <div className="status-row">
              <span className="status-key">
                <StatusDot tone={captureTone} /> 采集服务
              </span>
              <span className="status-val">
                {!capture
                  ? '加载中…'
                  : capture.ready
                    ? `运行中${capture.elevated ? ' · 管理员' : ' · 受限'}${capture.helperVersion ? ` · v${capture.helperVersion}` : ''}`
                    : capture.elevationDenied
                      ? '需要管理员权限'
                      : capture.error
                        ? '未运行'
                        : '启动中…'}
              </span>
            </div>
            <div className="status-row">
              <span className="status-key">
                <Globe size={14} /> 网络出口
              </span>
              <span className="status-val" title={exit.detail}>
                <StatusDot tone={exit.kind === 'direct' ? 'idle' : 'ok'} />
                {exit.detail}
              </span>
            </div>
            <div className="status-row">
              <span className="status-key">
                <NetworkIcon size={14} /> 网络适配器
              </span>
              <span className="status-val" title={adapterTitle}>
                {hasNetworkInfo
                  ? activeAdapter
                    ? `${activeAdapter.name}${activeAdapter.description ? ` · ${activeAdapter.description}` : ''}`
                    : network?.primary || '未检测到活动网卡'
                  : '—'}
              </span>
            </div>
            <div className="status-row">
              <span className="status-key">
                <Wifi size={14} /> IPv4 / IPv6
              </span>
              <span className="status-val" title={ipTitle}>
                {hasNetworkInfo
                  ? `${primaryIpv4 || '无 IPv4'}${primaryIpv6 ? ` · ${primaryIpv6}` : ''}`
                  : '—'}
              </span>
            </div>
            <div className="status-row">
              <span className="status-key">
                <Router size={14} /> 默认网关
              </span>
              <span className="status-val" title={gateway || undefined}>
                {hasNetworkInfo ? gateway || '—' : '—'}
              </span>
            </div>
            <div className="status-row">
              <span className="status-key">
                <BatteryCharging size={14} /> 电源状态
              </span>
              <span className="status-val" title={powerRowText}>
                {powerRowText}
              </span>
            </div>
            <div className="status-row">
              <span className="status-key">
                <Gauge size={14} /> 今日活跃应用
              </span>
              <span className="status-val">{activeApps} 个</span>
            </div>
            <div className="status-row">
              <span className="status-key">
                <StatusDot tone={clash?.available || proxyDetectedNames.length > 0 ? 'ok' : 'idle'} /> 代理软件（可选检测）
              </span>
              <span className="status-val" title={proxyRowTitle || proxyRowText}>
                {proxyRowText}
              </span>
            </div>
            {(proxyDetection?.ports?.length ?? 0) > 0 && (
              <div className="status-row">
                <span className="status-key">
                  <Layers size={14} /> 代理端口
                </span>
                <span
                  className="status-val"
                  title={[
                    `代理端口：${proxyDetection?.ports?.join(', ')}`,
                    proxyDetection?.cores?.length
                      ? `代理内核：${proxyDetection?.cores?.map((c) => `${c.name}（PID ${c.pid}）`).join('、')}`
                      : '',
                    proxyDetection?.sources?.length ? `来源：${proxyDetection?.sources?.join('、')}` : '',
                  ]
                    .filter(Boolean)
                    .join('；')}
                >
                  {proxyDetection?.ports?.join(', ')}
                </span>
              </div>
            )}
          </div>
          <div className="resource-usage" aria-label="系统资源占用">
            <div className="resource-usage-title">
              <Activity size={13} /> 系统资源占用
              <span>实时</span>
            </div>
            <div className="resource-usage-grid">
              <div className="resource-item">
                <div className="resource-item-head">
                  <span className="resource-item-label"><Cpu size={13} /> CPU</span>
                  <span className="resource-item-val">{usagePct(cpuUsage)}</span>
                </div>
                <span className="resource-bar"><i style={{ width: `${usageWidth(cpuUsage)}%` }} /></span>
                <span className="resource-sub">{live?.cpu?.cores ? `${live.cpu.cores} 逻辑处理器` : '实时占用'}</span>
              </div>
              <div className="resource-item">
                <div className="resource-item-head">
                  <span className="resource-item-label"><Gauge size={13} /> GPU</span>
                  <span className="resource-item-val">{usagePct(gpuUsage)}</span>
                </div>
                <span className="resource-bar"><i style={{ width: `${usageWidth(gpuUsage)}%` }} /></span>
                <span className="resource-sub">实时占用</span>
              </div>
              <div className="resource-item">
                <div className="resource-item-head">
                  <span className="resource-item-label"><Layers size={13} /> 内存</span>
                  <span className="resource-item-val">{usagePct(memUsage)}</span>
                </div>
                <span className="resource-bar"><i style={{ width: `${usageWidth(memUsage)}%` }} /></span>
                <span className="resource-sub">
                  {memUsedGb != null && memTotalGb != null ? `${memUsedGb.toFixed(1)} / ${memTotalGb.toFixed(1)} GB` : '—'}
                </span>
              </div>
            </div>
          </div>
          <div className="capture-hint">
            全部软件流量通过 ETW 捕获真实进程的网络收发字节，直连 / 代理 / TUN 均计入；软件功耗由 Windows SRUM 能耗数据按进程归属估算；整机功耗由硬件传感器 + 模型估算，代理软件检测仅用于辅助展示出口。
          </div>
        </SectionCard>
      </div>

      <div className="tiles-row tiles-row-6">
        <StatTile
          label="今日总流量"
          value={formatBytes(traffic?.total ?? 0)}
          sub={
            <span className="stat-sub-lines">
              <span>下载 {formatBytes(traffic?.totalDown ?? 0)}</span>
              <span>上传 {formatBytes(traffic?.totalUp ?? 0)}</span>
            </span>
          }
          icon={<Activity size={16} />}
          tone="accent"
        />
        <StatTile
          label="今日下载"
          value={formatBytes(traffic?.totalDown ?? 0)}
          sub={
            <span className="stat-sub-lines">
              <span>代理 {formatBytes(traffic?.proxyDown ?? 0)}</span>
              <span>直连 {formatBytes(traffic?.directDown ?? 0)}</span>
            </span>
          }
          icon={<Download size={16} />}
          tone="down"
        />
        <StatTile
          label="今日上传"
          value={formatBytes(traffic?.totalUp ?? 0)}
          sub={
            <span className="stat-sub-lines">
              <span>代理 {formatBytes(traffic?.proxyUp ?? 0)}</span>
              <span>直连 {formatBytes(traffic?.directUp ?? 0)}</span>
            </span>
          }
          icon={<Upload size={16} />}
          tone="up"
        />
        <StatTile
          label="今日软件功耗"
          value={formatMj(power?.totalMj ?? 0)}
          sub={`SRUM 估算 · ${power?.apps?.length ?? 0} 个应用`}
          icon={<Zap size={16} />}
          tone="power"
        />
        <StatTile
          label="今日整机功耗"
          value={hasHw ? formatWh(hwTotalWh) : '—'}
          sub={
            hasHw ? (
              <span className="stat-sub-lines">
                <span>平均 {formatWatts(hwAvg)}</span>
                <span>峰值 {formatWatts(hwPeak)}</span>
                <span>
                  实测 {measuredCount} 项 · 估算 {estimatedCount} 项
                </span>
              </span>
            ) : (
              '等待硬件功耗采样…'
            )
          }
          icon={<Cpu size={16} />}
          tone="power"
        />
        <StatTile
          label="今日活跃应用"
          value={`${activeApps} 个`}
          sub={`流量 Top1：${topTraffic[0]?.name ?? '—'}`}
          icon={<Activity size={16} />}
          tone="accent"
        />
      </div>

      <SectionCard
        className="period-card"
        title={
          <span className="title-with-icon">
            <Clock size={17} /> 周期统计
          </span>
        }
        subtitle="按天数统计总流量与总功耗"
        extra={
          <div className="period-controls">
            <span className="period-controls-label">最近</span>
            <input
              className="period-days-input"
              type="number"
              min={1}
              max={36500}
              value={periodDaysInput}
              aria-label="周期统计天数"
              onChange={(e) => {
                setPeriodDaysInput(e.target.value);
                if (periodInvalid) setPeriodInvalid(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') applyPeriodDays();
              }}
            />
            <span className="period-controls-unit">天</span>
            <button type="button" className="btn btn-primary btn-sm" onClick={applyPeriodDays}>
              应用
            </button>
            <div className="period-quick">
              {[7, 14, 30].map((n) => (
                <button
                  key={n}
                  type="button"
                  className={`range-tab ${periodDays === n ? 'active' : ''}`}
                  onClick={() => choosePeriodDays(n)}
                >
                  {n} 天
                </button>
              ))}
            </div>
          </div>
        }
      >
        {periodInvalid && <div className="period-invalid">请输入 1–36500 的整数天数</div>}
        {periodError ? (
          <Notice tone="warn">
            <span>
              周期统计读取失败：{periodError}{' '}
              <button type="button" className="link-btn" onClick={() => setPeriodReload((v) => v + 1)}>
                重试
              </button>
            </span>
          </Notice>
        ) : !periodStats ? (
          <div className="period-loading">正在读取周期统计…</div>
        ) : (
          <>
            <div className="period-meta">
              统计区间：{periodStats.fromDate} 至 {periodStats.toDate}（共 {periodStats.days} 天）
              {periodLoading && <span className="period-refreshing"> 刷新中…</span>}
            </div>
            <div className="period-grid">
              <button
                type="button"
                className="period-stat period-stat-click"
                onClick={() => onNavigate('traffic', { preset: 'lastN', days: periodStats.days || periodDays })}
              >
                <span className="period-stat-label">总流量</span>
                <span className="period-stat-value">{formatBytes(periodStats.trafficUp + periodStats.trafficDown)}</span>
                <span className="period-stat-sub">
                  上行 {formatBytes(periodStats.trafficUp)} · 下行 {formatBytes(periodStats.trafficDown)} · 合计{' '}
                  {formatBytes(periodStats.trafficUp + periodStats.trafficDown)}
                </span>
                {periodStats.trafficSystemUp + periodStats.trafficSystemDown > 0 && (
                  <span className="period-stat-sub">
                    含系统记录回填：上行 {formatBytes(periodStats.trafficSystemUp)} · 下行{' '}
                    {formatBytes(periodStats.trafficSystemDown)}
                  </span>
                )}
              </button>
              <button
                type="button"
                className="period-stat period-stat-click"
                onClick={() => onNavigate('power', { preset: 'lastN', days: periodStats.days || periodDays })}
              >
                <span className="period-stat-label">总功耗</span>
                <span className="period-stat-value">{formatWh(periodStats.powerWh)}</span>
                <span className="period-stat-sub">
                  硬件采样 {formatWh(periodStats.hardwareWh)} · 软件功耗 {formatWh(periodStats.softwareWh)}
                </span>
                {periodStats.systemPowerWh > 0 && (
                  <span className="period-stat-sub">含系统记录估算 {formatWh(periodStats.systemPowerWh)}</span>
                )}
              </button>
              <div className="period-stat">
                <span className="period-stat-label">日均流量</span>
                <span className="period-stat-value">
                  {formatBytes((periodStats.trafficUp + periodStats.trafficDown) / Math.max(1, periodStats.days))}
                </span>
                <span className="period-stat-sub">按 {periodStats.days} 天平均</span>
              </div>
              <div className="period-stat">
                <span className="period-stat-label">日均功耗</span>
                <span className="period-stat-value">{formatWh(periodStats.powerWh / Math.max(1, periodStats.days))}</span>
                <span className="period-stat-sub">按 {periodStats.days} 天平均</span>
              </div>
            </div>
            {periodStats.systemRecordsEnabled === false && (
              <div className="period-disclaimer">系统记录当前不可用，功耗仅含本软件硬件采样</div>
            )}
          </>
        )}
      </SectionCard>

      <div className="two-col">
        <SectionCard
          title="今日应用流量 Top"
          subtitle="按真实软件进程统计的上传 + 下载总量，含直连与代理流量"
          extra={
            <button type="button" className="link-btn" onClick={() => onNavigate('traffic', { preset: 'today' })}>
              查看明细 →
            </button>
          }
        >
          {topTraffic.length === 0 ? (
            <EmptyState
              icon={<Download size={24} />}
              title="今日暂无流量数据"
              desc={capture?.ready ? '等待应用产生网络流量，数据会每分钟汇总入库。' : '采集服务就绪后自动开始统计。'}
            />
          ) : (
            <div className="top-list">
              {topTraffic.map((a, i) => (
                <button
                  type="button"
                  key={a.appId}
                  className="top-row"
                  onClick={() => onNavigate('traffic', { preset: 'today' })}
                >
                  <span className="top-rank">{i + 1}</span>
                  <AppIcon name={a.name} path={a.path} icons={icons} size={32} />
                  <span className="top-main">
                    <span className="top-name">{a.name}</span>
                    <span className="top-sub">
                      ↓ {formatBytes(a.down)} · ↑ {formatBytes(a.up)} · 代理 {formatBytes((a.proxyUp ?? 0) + (a.proxyDown ?? 0))}
                    </span>
                    <span className="top-bar">
                      <i style={{ width: `${Math.max(2, Math.min(100, (a.share || 0) * 100))}%`, background: paletteColor(i) }} />
                    </span>
                  </span>
                  <span className="top-val">
                    {formatBytes(a.total)}
                    <small>{formatPercent(a.total, traffic?.total ?? 0)}</small>
                  </span>
                </button>
              ))}
            </div>
          )}
        </SectionCard>

        <SectionCard
          title="今日应用功耗 Top"
          subtitle="Windows SRUM 能耗估算（软件级），约 30–60 秒延迟"
          extra={
            <button type="button" className="link-btn" onClick={() => onNavigate('power', { preset: 'today' })}>
              查看明细 →
            </button>
          }
        >
          {topPower.length === 0 ? (
            <EmptyState
              icon={<Zap size={24} />}
              title="今日暂无功耗数据"
              desc={capture?.ready ? 'SRUM 首次导入需要约 10–30 秒，稍候即可看到各软件功耗。' : '采集服务就绪后自动开始统计。'}
            />
          ) : (
            <div className="top-list">
              {topPower.map((a, i) => (
                <button
                  type="button"
                  key={a.appId}
                  className="top-row"
                  onClick={() => onNavigate('power', { preset: 'today' })}
                >
                  <span className="top-rank">{i + 1}</span>
                  <AppIcon name={a.name} path={a.path} icons={icons} size={32} />
                  <span className="top-main">
                    <span className="top-name">{a.name}</span>
                    <span className="top-sub">活跃 {formatDuration(a.activeMs)}</span>
                    <span className="top-bar">
                      <i style={{ width: `${Math.max(2, Math.min(100, (a.share || 0) * 100))}%`, background: paletteColor(i) }} />
                    </span>
                  </span>
                  <span className="top-val">
                    {formatMj(a.totalMj)}
                    <small>{formatPercent(a.totalMj, power?.totalMj ?? 0)}</small>
                  </span>
                </button>
              ))}
            </div>
          )}
        </SectionCard>
      </div>
    </div>
  );
}
