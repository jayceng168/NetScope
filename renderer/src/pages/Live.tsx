import React from 'react';
import {
  Activity,
  BatteryCharging,
  CheckCircle2,
  Cpu,
  Globe,
  Layers,
  Network,
  RefreshCw,
  RotateCcw,
  Server,
  Wifi,
  Zap,
} from 'lucide-react';
import { api } from '../api';
import type { HardwareLive, LiveData, NetworkInfo, ProxyDetectionStatus } from '../types';
import { AppIcon, EmptyState, Notice, SectionCard, SourceBadge, Spinner, StatusDot } from '../components';
import {
  formatBytes,
  formatDateTime,
  formatInt,
  formatMinute,
  formatRate,
  formatTime,
  formatWatts,
  hwComponentColor,
  sourceLabel,
} from '../format';

interface Props {
  liveData: LiveData | null;
  icons: Record<string, string | null>;
  ensureIcons: (paths: (string | null | undefined)[]) => void;
  onRestartCapture: () => void;
  restarting: boolean;
  toast: (msg: string, tone?: 'ok' | 'err' | 'info') => void;
}

function baseName(p: string): string {
  if (!p) return '';
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

function processLabel(p: string): string {
  const b = baseName(p);
  return b ? b.replace(/\.exe$/i, '') : '未知进程';
}

function clampRate(v: number): number {
  return Number.isFinite(v) && v > 0 ? v : 0;
}

function batteryLine(b: { hasBattery: boolean; acOnline: boolean; percent: number; rateW: number } | null | undefined): string {
  if (!b) return '—';
  if (!b.hasBattery) return '无电池（台式机 / AC 供电）';
  const base = `${b.acOnline ? '接通电源' : '电池供电'} · 电量 ${b.percent}%`;
  if (b.rateW) return `${base} · ${b.acOnline ? '当前功率' : '放电功率'} ${formatWatts(Math.abs(b.rateW))}`;
  return base;
}

function LivePage({ liveData, icons, ensureIcons, onRestartCapture, restarting, toast }: Props) {
  const [checkingClash, setCheckingClash] = React.useState(false);
  const capture = liveData?.capture;
  const live = liveData?.live;
  const clash = liveData?.clash;
  const etw = capture?.etw;
  const srum = capture?.srum;
  const network: NetworkInfo | null = liveData?.network ?? live?.network ?? capture?.network ?? null;
  const proxyDetection: ProxyDetectionStatus | null =
    live?.proxyDetection ?? capture?.proxyDetection ?? liveData?.proxyDetection ?? null;
  const hwStatus = capture?.hardware ?? null;
  const hwLive: HardwareLive | null =
    live?.hardware ??
    (hwStatus
      ? {
          ts: hwStatus.lastSampleAt ?? 0,
          totalWatts: hwStatus.totalWatts ?? 0,
          components: hwStatus.components ?? [],
          battery: hwStatus.battery ?? {
            hasBattery: false,
            acOnline: true,
            percent: 0,
            rateW: 0,
            source: 'estimated',
            detail: '',
          },
        }
      : null);

  const liveApps = React.useMemo(
    () => [...(live?.apps ?? [])].sort((a, b) => b.downRate + b.upRate - (a.downRate + a.upRate)),
    [live],
  );
  const clashConns = React.useMemo(
    () => [...(clash?.connections ?? [])].sort((a, b) => b.download + b.upload - (a.download + a.upload)),
    [clash],
  );

  React.useEffect(() => {
    ensureIcons([
      ...liveApps.slice(0, 30).map((a) => a.path),
      ...clashConns.slice(0, 40).map((c) => c.processPath),
    ]);
  }, [liveApps, clashConns, ensureIcons]);

  const refreshClash = async () => {
    setCheckingClash(true);
    try {
      const s = await api.refreshClash();
      toast(
        s.available ? `已连接代理软件控制接口（${s.modeLabel}）` : '未检测到可选的代理软件外部控制接口',
        s.available ? 'ok' : 'info',
      );
    } catch (e) {
      toast(`检测失败：${e instanceof Error ? e.message : String(e)}`, 'err');
    } finally {
      setCheckingClash(false);
    }
  };

  const totalUp = clampRate(live?.totalUpRate ?? 0);
  const totalDown = clampRate(live?.totalDownRate ?? 0);
  const totalProxyUp = clampRate(live?.totalProxyUpRate ?? 0);
  const totalProxyDown = clampRate(live?.totalProxyDownRate ?? 0);
  const totalDirectUp = Math.max(0, totalUp - totalProxyUp);
  const totalDirectDown = Math.max(0, totalDown - totalProxyDown);
  const totalRate = totalUp + totalDown;

  const unknownEventCount = React.useMemo(
    () => Object.values(etw?.unknownEvents ?? {}).reduce((s, v) => s + (Number.isFinite(v) ? v : 0), 0),
    [etw],
  );
  const proxyPorts: number[] =
    etw?.proxyPorts && etw.proxyPorts.length > 0 ? etw.proxyPorts : proxyDetection?.ports ?? [];
  const adapters = network?.adapters ?? [];
  const upAdapters = adapters.filter((a) => a.status === 'up' || a.status === 'Up' || a.ipv4.length > 0);

  return (
    <div className="page-stack">
      {capture && !capture.ready && (
        <Notice tone={capture.elevationDenied || capture.error ? 'err' : 'warn'}>
          {capture.elevationDenied
            ? '采集服务需要管理员权限。点击「重启采集」并在 UAC 窗口中点击「是」。'
            : capture.error
              ? `采集服务未运行：${capture.error}`
              : '采集服务正在启动…'}
        </Notice>
      )}

      {/* ===================== ① 网络出口与代理 ===================== */}
      <div className="block-head">
        <div className="block-head-text">
          <h2>
            <Network size={18} /> 网络出口与代理
          </h2>
          <p>通用网络出口展示：系统代理 / TUN 虚拟网卡 / 活动网卡与默认网关；代理软件检测为可选辅助信息</p>
        </div>
      </div>

      <div className="live-status-grid">
        <SectionCard
          className="status-card"
          title={
            <span className="title-with-icon">
              <Network size={16} /> 网络出口
            </span>
          }
          extra={
            <span className={`pill ${capture?.tun?.present ? 'pill-accent' : capture?.systemProxy?.enabled ? 'pill-ok' : 'pill-plain'}`}>
              {capture?.tun?.present
                ? `TUN · ${capture.tun.name || '虚拟网卡'}`
                : capture?.systemProxy?.enabled
                  ? '系统代理'
                  : '直连'}
            </span>
          }
        >
          <div className="kv-list">
            <div className="kv-row">
              <span>系统代理</span>
              <span className="kv-val">
                {capture?.systemProxy?.enabled ? (
                  <>
                    <StatusDot tone="ok" /> 已开启 <span className="mono">{capture.systemProxy.server || '—'}</span>
                  </>
                ) : (
                  <>
                    <StatusDot tone="idle" /> 未开启
                  </>
                )}
              </span>
            </div>
            <div className="kv-row">
              <span>TUN 虚拟网卡</span>
              <span className="kv-val">
                {capture?.tun?.present ? (
                  <>
                    <StatusDot tone="ok" /> {capture.tun.name || '虚拟网卡'}
                  </>
                ) : (
                  <>
                    <StatusDot tone="idle" /> 未检测到
                  </>
                )}
              </span>
            </div>
            <div className="kv-row">
              <span>活动网卡</span>
              <span className="kv-val" title={network?.primary || ''}>
                {network?.primary ? (
                  <>
                    <StatusDot tone="ok" /> {network.primary}
                  </>
                ) : (
                  '—'
                )}
              </span>
            </div>
            <div className="kv-row">
              <span>IPv4 / IPv6</span>
              <span className="kv-val mono" title={`${network?.primaryIpv4 || ''}`}>
                {network?.primaryIpv4 || '—'}
              </span>
            </div>
            <div className="kv-row">
              <span>默认网关</span>
              <span className="kv-val mono">
                {network?.hasGateway ? network.gateway || '—' : network ? '无默认网关' : '—'}
              </span>
            </div>
            <div className="kv-row">
              <span>实时总速率</span>
              <span className="kv-val">
                ↓ {formatRate(totalDown)} · ↑ {formatRate(totalUp)}
              </span>
            </div>
            <div className="kv-row">
              <span>代理 / 直连速率</span>
              <span className="kv-val">
                代理 ↓ {formatRate(totalProxyDown)} ↑ {formatRate(totalProxyUp)} · 直连 ↓ {formatRate(totalDirectDown)} ↑{' '}
                {formatRate(totalDirectUp)}
              </span>
            </div>
            <div className="kv-row">
              <span>统计窗口</span>
              <span className="kv-val">{live?.windowSec ?? 5} 秒滑动平均</span>
            </div>
          </div>
          {upAdapters.length > 0 && (
            <div className="net-adapter-list">
              {upAdapters.slice(0, 4).map((a) => (
                <div className="net-adapter-row" key={a.name}>
                  <span className="net-adapter-name" title={a.description || a.name}>
                    <i className={`adapter-dot ${a.name === network?.primary ? 'primary' : ''}`} />
                    {a.name}
                  </span>
                  <span className="net-adapter-ip mono" title={(a.ipv4 ?? []).join(', ')}>
                    {(a.ipv4 ?? []).join(', ') || '—'}
                  </span>
                  <span className="net-adapter-gw mono" title={(a.gateways ?? []).join(', ')}>
                    {(a.gateways ?? []).join(', ') || '—'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </SectionCard>

        <SectionCard
          className="status-card"
          title={
            <span className="title-with-icon">
              <Globe size={16} /> 代理软件（可选检测）
            </span>
          }
          extra={
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void refreshClash()} disabled={checkingClash}>
              {checkingClash ? <Spinner size={13} /> : <RefreshCw size={13} />} 重新检测
            </button>
          }
        >
          <div className="kv-list">
            <div className="kv-row">
              <span>检测到的客户端</span>
              <span className="kv-val">
                {proxyDetection && proxyDetection.detected.length > 0
                  ? proxyDetection.detected.map((d) => `${d.name}（PID ${d.pid} · 端口 ${d.ports.join('/') || '—'}）`).join('；')
                  : '未检测到'}
              </span>
            </div>
            <div className="kv-row">
              <span>代理内核</span>
              <span className="kv-val">
                {proxyDetection && proxyDetection.cores.length > 0
                  ? proxyDetection.cores.map((c) => `${c.name}（PID ${c.pid}）`).join('；')
                  : '未检测到'}
              </span>
            </div>
            <div className="kv-row">
              <span>代理监听端口</span>
              <span className="kv-val mono">{proxyPorts.length > 0 ? proxyPorts.join(', ') : '—'}</span>
            </div>
            <div className="kv-row">
              <span>端口来源</span>
              <span className="kv-val">
                {proxyDetection && proxyDetection.sources.length > 0 ? proxyDetection.sources.join('、') : '—'}
              </span>
            </div>
            <div className="kv-row">
              <span>检测更新于</span>
              <span className="kv-val">{proxyDetection ? formatTime(proxyDetection.updatedAt) : '—'}</span>
            </div>
            <div className="kv-row">
              <span>代理控制接口（可选）</span>
              <span className="kv-val mono" title={clash?.controller ?? ''}>
                {clash?.available ? clash.controller : '未连接'}
              </span>
            </div>
            <div className="kv-row">
              <span>模式 / 节点（可选）</span>
              <span className="kv-val">
                {clash?.available ? (
                  <>
                    {clash.modeLabel}
                    {clash.currentNode ? ` · ${clash.currentNode}` : ''}
                  </>
                ) : (
                  '—'
                )}
              </span>
            </div>
          </div>
          <p className="footnote">
            代理端口用于把流量区分为“代理 / 直连”并过滤代理回环；即使未检测到任何代理软件，全流量统计仍正常工作。
          </p>
        </SectionCard>
      </div>

      {/* ===================== ② 硬件功耗与传感器 ===================== */}
      <div className="block-head">
        <div className="block-head-text">
          <h2>
            <Cpu size={18} /> 硬件功耗与传感器
          </h2>
          <p>整机实时功率 = 各硬件组件合计（实测来自传感器，估算基于使用率 × TDP / 容量模型）</p>
        </div>
      </div>

      <div className="live-status-grid">
        <SectionCard
          className="status-card"
          title={
            <span className="title-with-icon">
              <Zap size={16} /> 硬件功耗
            </span>
          }
          extra={
            <span className={`pill ${hwLive ? 'pill-ok' : 'pill-warn'}`}>
              {hwLive ? `总功率 ${formatWatts(hwLive.totalWatts)}` : '暂无数据'}
            </span>
          }
        >
          {!hwLive ? (
            <EmptyState
              icon={<Zap size={24} />}
              title="暂无硬件功耗数据"
              desc={hwStatus?.error || '等待采集服务完成首次硬件采样（约每 2 秒刷新一次）。'}
            />
          ) : (
            <>
              <div className="hw-live-total">
                <span className="hw-live-total-value">{formatWatts(hwLive.totalWatts)}</span>
                <span className="hw-live-total-label">当前整机功率（已覆盖组件合计）</span>
              </div>
              <div className="hw-live-list">
                {hwLive.components.map((c, i) => (
                  <div className="hw-live-row" key={c.id}>
                    <span className="hw-live-name">
                      <i className="legend-dot" style={{ background: hwComponentColor(c.id, i) }} />
                      <span>{c.label}</span>
                      {c.detail && (
                        <span className="hw-live-detail" title={c.detail}>
                          {c.detail}
                        </span>
                      )}
                    </span>
                    <span className="hw-live-temp">{c.tempC !== null && c.tempC !== undefined ? `${c.tempC.toFixed(0)} °C` : ''}</span>
                    <SourceBadge source={c.source} />
                    <span className="hw-live-watts">{c.source === 'unavailable' && !c.watts ? '—' : formatWatts(c.watts)}</span>
                  </div>
                ))}
              </div>
              <div className={`hw-battery-strip ${hwLive.battery?.hasBattery ? '' : 'no-battery'}`}>
                <span className="hw-battery-icon">
                  <BatteryCharging size={16} />
                </span>
                <span className="hw-battery-main">{batteryLine(hwLive.battery)}</span>
                {hwLive.battery?.detail && (
                  <span className="hw-battery-detail" title={hwLive.battery.detail}>
                    {hwLive.battery.detail}
                  </span>
                )}
                {hwLive.battery?.source && <SourceBadge source={hwLive.battery.source} />}
              </div>
              <p className="footnote">
                硬件传感器（如 GPU）直接读取功率与温度，其余组件为模型估算（CPU 估算 TDP 可在设置中调整）；主板、风扇、显示器、外设等未覆盖硬件不计入。
              </p>
            </>
          )}
        </SectionCard>

        <SectionCard
          className="status-card"
          title={
            <span className="title-with-icon">
              <Cpu size={16} /> 硬件采样状态
            </span>
          }
          extra={
            <span className={`pill ${hwStatus?.active ? 'pill-ok' : hwStatus?.available ? 'pill-warn' : 'pill-err'}`}>
              {hwStatus?.active ? '采样中' : hwStatus?.available ? '未激活' : '不可用'}
            </span>
          }
        >
          <div className="kv-list">
            <div className="kv-row">
              <span>采样后端</span>
              <span className="kv-val">{hwStatus?.backend || '—'}</span>
            </div>
            <div className="kv-row">
              <span>最近采样</span>
              <span className="kv-val">{formatTime(hwStatus?.lastSampleAt)}</span>
            </div>
            <div className="kv-row">
              <span>累计采样次数</span>
              <span className="kv-val">{formatInt(hwStatus?.sampleCount ?? 0)}</span>
            </div>
            <div className="kv-row">
              <span>当前整机功率</span>
              <span className="kv-val">{hwStatus ? formatWatts(hwStatus.totalWatts ?? 0) : '—'}</span>
            </div>
            <div className="kv-row">
              <span>实测 / 估算组件</span>
              <span className="kv-val">
                {hwLive
                  ? `${hwLive.components.filter((c) => c.source === 'measured').length} 实测 / ${
                      hwLive.components.filter((c) => c.source === 'estimated').length
                    } 估算`
                  : '—'}
              </span>
            </div>
            <div className="kv-row">
              <span>电源状态</span>
              <span className="kv-val">
                {hwLive?.battery
                  ? batteryLine(hwLive.battery)
                  : capture?.power
                    ? capture.power.hasBattery
                      ? `${capture.power.acOnline ? '接通电源' : '电池供电'} · ${capture.power.batteryPercent}%`
                      : '无电池（台式机）'
                    : '—'}
              </span>
            </div>
          </div>
          {hwStatus?.error && <div className="card-error">{hwStatus.error}</div>}
        </SectionCard>
      </div>

      {/* ===================== ③ 采集引擎 ===================== */}
      <div className="block-head">
        <div className="block-head-text">
          <h2>
            <Server size={18} /> 采集引擎
          </h2>
          <p>ETW 全流量捕获（代理 / 直连 / 回环过滤）· SRUM 软件功耗导入 · 硬件采样与采集服务状态</p>
        </div>
      </div>

      <div className="live-status-grid">
        <SectionCard
          className="status-card span-2"
          title={
            <span className="title-with-icon">
              <Activity size={16} /> ETW 流量捕获
            </span>
          }
          extra={
            <span className={`pill ${etw?.active ? 'pill-ok' : 'pill-warn'}`}>
              {etw?.active ? '内核事件监听中' : '未激活'}
            </span>
          }
        >
          <div className="kv-grid-2">
            <div className="kv-list">
              <div className="kv-row">
                <span>会话</span>
                <span className="kv-val mono" title={etw?.sessionName}>
                  {etw?.sessionName || '—'}
                </span>
              </div>
              <div className="kv-row">
                <span>事件数</span>
                <span className="kv-val">
                  {formatInt(etw?.events ?? 0)} <small>已统计 {formatInt(etw?.counted ?? 0)}</small>
                </span>
              </div>
              <div className="kv-row">
                <span>TCP / UDP 字节</span>
                <span className="kv-val">
                  {formatBytes(etw?.tcpBytes ?? 0)} / {formatBytes(etw?.udpBytes ?? 0)}
                </span>
              </div>
              <div className="kv-row">
                <span>代理 / 直连字节</span>
                <span className="kv-val">
                  {formatBytes(etw?.proxyBytes ?? 0)} / {formatBytes(etw?.directBytes ?? 0)}
                </span>
              </div>
              <div className="kv-row">
                <span>回环过滤</span>
                <span className="kv-val">
                  {formatInt(etw?.loopbackFiltered ?? 0)} <small>{etw?.loopbackIncluded ? '已计入其它回环' : '仅过滤代理回环'}</small>
                </span>
              </div>
            </div>
            <div className="kv-list">
              <div className="kv-row">
                <span>内核事件跳过</span>
                <span className="kv-val">{formatInt(etw?.coreSkipped ?? 0)}</span>
              </div>
              <div className="kv-row">
                <span>未知事件</span>
                <span className="kv-val">
                  {unknownEventCount > 0 ? formatInt(unknownEventCount) : '0'}
                  {unknownEventCount > 0 && (
                    <small title={Object.entries(etw?.unknownEvents ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n')}>
                      {' '}
                      · {Object.keys(etw?.unknownEvents ?? {}).length} 类
                    </small>
                  )}
                </span>
              </div>
              <div className="kv-row">
                <span>分钟桶 / 已排除协议复制</span>
                <span className="kv-val">
                  {formatInt(etw?.buckets ?? 0)} / {formatInt(etw?.excludedProtocolCopied ?? 0)}
                </span>
              </div>
              <div className="kv-row">
                <span>代理端口</span>
                <span className="kv-val mono">{proxyPorts.length > 0 ? proxyPorts.join(', ') : '—'}</span>
              </div>
              <div className="kv-row">
                <span>最近事件</span>
                <span className="kv-val">{formatTime(etw?.lastEventAt)}</span>
              </div>
              <div className="kv-row">
                <span>错误 / 忽略</span>
                <span className="kv-val">
                  {formatInt(etw?.errors ?? 0)} / {formatInt(etw?.ignored ?? 0)}
                </span>
              </div>
            </div>
          </div>
          {etw?.error && <div className="card-error">{etw.error}</div>}
        </SectionCard>

        <SectionCard
          className="status-card"
          title={
            <span className="title-with-icon">
              <Server size={16} /> 采集服务
            </span>
          }
          extra={
            <button type="button" className="btn btn-ghost btn-sm" onClick={onRestartCapture} disabled={restarting}>
              {restarting ? <Spinner size={13} /> : <RotateCcw size={13} />} 重启采集
            </button>
          }
        >
          <div className="kv-list">
            <div className="kv-row">
              <span>状态</span>
              <span className="kv-val">
                <StatusDot tone={capture?.ready ? 'ok' : capture?.error ? 'err' : 'warn'} />
                {capture?.ready ? '运行中' : capture?.starting ? '启动中…' : capture?.error ? '未运行' : '未知'}
              </span>
            </div>
            <div className="kv-row">
              <span>权限</span>
              <span className="kv-val">{capture?.elevated ? '管理员（系统级采集）' : capture?.ready ? '受限权限' : '—'}</span>
            </div>
            <div className="kv-row">
              <span>版本 / 端口</span>
              <span className="kv-val">
                {capture?.helperVersion ? `v${capture.helperVersion}` : '—'} · {capture?.port ?? '—'}
              </span>
            </div>
            <div className="kv-row">
              <span>最近实时快照</span>
              <span className="kv-val">{formatTime(capture?.lastLiveAt)}</span>
            </div>
            <div className="kv-row">
              <span>最近流量入库</span>
              <span className="kv-val">{formatTime(capture?.lastTrafficAt)}</span>
            </div>
            <div className="kv-row">
              <span>最近功耗入库</span>
              <span className="kv-val">{formatTime(capture?.lastPowerAt)}</span>
            </div>
            <div className="kv-row">
              <span>硬件采样</span>
              <span className="kv-val">
                {hwStatus?.active ? '采样中' : hwStatus?.available ? '未激活' : '不可用'}
                {hwStatus?.backend ? ` · ${hwStatus.backend}` : ''}
              </span>
            </div>
          </div>
          {capture?.error && <div className="card-error">{capture.error}</div>}
        </SectionCard>

        <SectionCard
          className="status-card"
          title={
            <span className="title-with-icon">
              <BatteryCharging size={16} /> SRUM 软件功耗采集
            </span>
          }
          extra={
            <span className={`pill ${srum?.available ? 'pill-ok' : srum?.loading ? 'pill-warn' : 'pill-err'}`}>
              {srum?.available ? '数据可用' : srum?.loading ? '导入中…' : '不可用'}
            </span>
          }
        >
          <div className="kv-list">
            <div className="kv-row">
              <span>已导入行 / 桶</span>
              <span className="kv-val">
                {formatInt(srum?.rows ?? 0)} / {formatInt(srum?.buckets ?? 0)}
              </span>
            </div>
            <div className="kv-row">
              <span>数据时间范围</span>
              <span className="kv-val">
                {srum?.earliestMinute ? formatMinute(srum.earliestMinute) : '—'} ~ {srum?.latestMinute ? formatMinute(srum.latestMinute) : '—'}
              </span>
            </div>
            <div className="kv-row">
              <span>最近导入</span>
              <span className="kv-val">
                {formatDateTime(srum?.importedAt)} {srum?.durationMs ? `· ${(srum.durationMs / 1000).toFixed(1)}s` : ''}
              </span>
            </div>
            <div className="kv-row">
              <span>累计导入次数</span>
              <span className="kv-val">{formatInt(srum?.importCount ?? 0)}</span>
            </div>
            <div className="kv-row">
              <span>CPU 核心 / 占用</span>
              <span className="kv-val">
                {live?.cpu.cores ?? '—'} 逻辑处理器 · 当前占用 {live?.cpu.totalPercent?.toFixed(1) ?? '0.0'}%
              </span>
            </div>
          </div>
          {srum?.error && <div className="card-error">{srum.error}</div>}
        </SectionCard>
      </div>

      {/* ===================== ④ 应用实时速率 ===================== */}
      <div className="block-head">
        <div className="block-head-text">
          <h2>
            <Wifi size={18} /> 应用实时速率
          </h2>
          <p>当前正在产生网络流量的软件（每秒刷新，按真实进程归属）· 含代理 / 直连速率与估算功率</p>
        </div>
      </div>

      <SectionCard
        title="实时应用速率"
        subtitle="全部软件流量 · IPv4/IPv6 TCP/UDP · 直连/代理/TUN 均计入；代理速率按检测到的代理端口拆分"
        extra={
          <div className="inline-actions">
            <span className="pill pill-accent">
              ↓ {formatRate(totalDown)} · ↑ {formatRate(totalUp)}
            </span>
            <span className="pill pill-plain">
              代理 ↓ {formatRate(totalProxyDown)} · ↑ {formatRate(totalProxyUp)}
            </span>
          </div>
        }
        bodyClass="table-card-body"
      >
        {liveApps.length === 0 ? (
          <EmptyState
            icon={<Wifi size={26} />}
            title={capture?.ready ? '当前没有活跃的网络流量' : '等待采集服务就绪'}
            desc="当软件通过系统代理、TUN 或直连收发数据时，会立即出现在这里。"
          />
        ) : (
          <div className="table-scroll">
            <table className="data-table live-app-table">
              <thead>
                <tr>
                  <th className="col-app">应用</th>
                  <th className="col-num">下载速率</th>
                  <th className="col-num">上传速率</th>
                  <th className="col-num">代理速率</th>
                  <th className="col-num">直连速率</th>
                  <th className="col-num">CPU</th>
                  <th className="col-num">估算功率</th>
                  <th className="col-share">速率占比</th>
                </tr>
              </thead>
              <tbody>
                {liveApps.slice(0, 30).map((a) => {
                  const rate = clampRate(a.downRate) + clampRate(a.upRate);
                  const pDown = clampRate(a.proxyDownRate);
                  const pUp = clampRate(a.proxyUpRate);
                  const dDown = Math.max(0, clampRate(a.downRate) - pDown);
                  const dUp = Math.max(0, clampRate(a.upRate) - pUp);
                  return (
                    <tr key={a.app}>
                      <td className="col-app">
                        <div className="app-cell">
                          <AppIcon name={a.name} path={a.path} icons={icons} size={30} />
                          <div className="app-cell-text">
                            <span className="app-cell-name">{a.name}</span>
                            {a.path && (
                              <span className="app-cell-path" title={a.path}>
                                {a.path}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="col-num strong">{formatRate(a.downRate)}</td>
                      <td className="col-num">{formatRate(a.upRate)}</td>
                      <td className="col-num">
                        <div className="rate-pair">
                          <span>↓ {formatRate(pDown)}</span>
                          <span>↑ {formatRate(pUp)}</span>
                        </div>
                      </td>
                      <td className="col-num">
                        <div className="rate-pair">
                          <span>↓ {formatRate(dDown)}</span>
                          <span>↑ {formatRate(dUp)}</span>
                        </div>
                      </td>
                      <td className="col-num">{a.cpuPercent > 0 ? `${a.cpuPercent.toFixed(1)}%` : '—'}</td>
                      <td className="col-num">{a.powerWattsEst > 0 ? formatWatts(a.powerWattsEst) : '—'}</td>
                      <td className="col-share">
                        <div className="share-cell">
                          <div className="share-bar">
                            <i style={{ width: `${totalRate > 0 ? Math.max(1, (rate / totalRate) * 100) : 0}%` }} />
                          </div>
                          <span>{totalRate > 0 ? `${((rate / totalRate) * 100).toFixed(0)}%` : '0%'}</span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      {/* ===================== 可选：代理软件实时连接 ===================== */}
      {clash?.available && (
        <SectionCard
          title="代理软件实时连接（可选）"
          subtitle="来自代理软件外部控制接口（只读），展示代理模式、当前节点与每条连接的归属进程；未运行代理软件时不影响统计"
          extra={
            <div className="inline-actions">
              <span className="pill pill-accent">{clash.modeLabel}</span>
              {clash.tunEnabled && (
                <span className="pill pill-ok">
                  <Layers size={12} /> TUN
                </span>
              )}
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void refreshClash()} disabled={checkingClash}>
                {checkingClash ? <Spinner size={13} /> : <RefreshCw size={13} />} 重新检测
              </button>
            </div>
          }
          bodyClass="table-card-body"
        >
          <div className="clash-summary">
            <span>
              <CheckCircle2 size={14} /> 已连接
            </span>
            <span>模式：{clash.modeLabel}</span>
            <span>节点：{clash.currentNode || '—'}</span>
            <span>混合端口：{clash.mixedPort || '—'}</span>
            <span>连接数：{clash.totalConnections}</span>
            <span>更新于 {formatTime(clash.updatedAt)}</span>
          </div>
          {clashConns.length === 0 ? (
            <EmptyState icon={<Network size={24} />} title="当前没有活跃连接" desc="当有软件通过代理软件建立连接时，会实时显示在这里。" />
          ) : (
            <div className="table-scroll">
              <table className="data-table conn-table">
                <thead>
                  <tr>
                    <th className="col-app">目标主机</th>
                    <th>应用</th>
                    <th>规则</th>
                    <th>链路</th>
                    <th>网络</th>
                    <th className="col-num">上传 / 下载</th>
                  </tr>
                </thead>
                <tbody>
                  {clashConns.slice(0, 60).map((c) => {
                    const procName = processLabel(c.processPath);
                    return (
                      <tr key={c.id}>
                        <td>
                          <div className="conn-host">
                            <span className="conn-host-name" title={c.host}>
                              {c.host || c.destinationIP || '—'}
                              {c.destinationPort ? `:${c.destinationPort}` : ''}
                            </span>
                            {c.destinationIP && (
                              <span className="conn-host-ip">
                                {c.destinationIP}
                                {c.destinationPort ? `:${c.destinationPort}` : ''}
                              </span>
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="app-cell app-cell-sm">
                            <AppIcon name={procName} path={c.processPath} icons={icons} size={24} />
                            <div className="app-cell-text">
                              <span className="app-cell-name">{procName}</span>
                              {c.processPath && (
                                <span className="app-cell-path" title={c.processPath}>
                                  {c.processPath}
                                </span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td>
                          <span className="rule-badge" title={`${c.ruleType} ${c.rule}`}>
                            {c.ruleType || 'Rule'}
                          </span>
                          <div className="conn-rule" title={c.rule}>
                            {c.rule || '—'}
                          </div>
                        </td>
                        <td>
                          <div className="conn-chains" title={c.chains.join(' → ')}>
                            {c.chains.length > 0 ? c.chains.join(' → ') : '—'}
                          </div>
                        </td>
                        <td>
                          <span className="pill pill-plain">
                            {c.network}
                            {c.type ? ` · ${c.type}` : ''}
                          </span>
                        </td>
                        <td className="col-num">
                          <span className="conn-bytes">
                            ↑ {formatBytes(c.upload)} · ↓ {formatBytes(c.download)}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </SectionCard>
      )}

      <div className="footnote center">
        <Cpu size={12} /> 流量统计基于内核 ETW 事件，与是否运行代理软件无关；代理软件检测仅用于区分代理 / 直连流量与展示可选连接信息
        {clash?.available ? '（连接数据每 3 秒刷新）' : ''}。硬件功耗中实测与估算组件已分别标注，来源见上方徽标（{sourceLabel('measured')} /{' '}
        {sourceLabel('estimated')}）。
      </div>
    </div>
  );
}

export default React.memo(LivePage);
