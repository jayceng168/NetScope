import React from 'react';
import {
  Activity,
  ArrowDownUp,
  BatteryCharging,
  LayoutDashboard,
  Minus,
  Monitor,
  Moon,
  Settings as SettingsIcon,
  ShieldAlert,
  Sun,
  X,
} from 'lucide-react';
import { api } from './api';
import type { AppMeta, CaptureSummary, LiveData, Overview, PageId, RangeQuery, Settings } from './types';
import { RangePicker, Spinner, StatusDot } from './components';
import { describeNetworkExit } from './format';
import OverviewPage, { type RealtimePoint } from './pages/Overview';
import TrafficPage from './pages/Traffic';
import PowerPage from './pages/Power';
import RiskPage from './pages/Risk';
import LivePage from './pages/Live';
import OverlayPage from './pages/OverlayPage';
import SettingsPage from './pages/Settings';

type Theme = 'light' | 'dark';
type ToastTone = 'ok' | 'err' | 'info';

interface ToastItem {
  id: number;
  msg: string;
  tone: ToastTone;
}

const NAV: { id: PageId; label: string; icon: React.ReactNode }[] = [
  { id: 'overview', label: '概览', icon: <LayoutDashboard size={18} /> },
  { id: 'traffic', label: '流量明细', icon: <ArrowDownUp size={18} /> },
  { id: 'power', label: '功耗记录', icon: <BatteryCharging size={18} /> },
  { id: 'risk', label: '风险记录', icon: <ShieldAlert size={18} /> },
  { id: 'live', label: '实时监控', icon: <Activity size={18} /> },
  { id: 'overlay', label: '悬浮窗', icon: <Monitor size={18} /> },
  { id: 'settings', label: '设置', icon: <SettingsIcon size={18} /> },
];

const PAGE_META: Record<PageId, { title: string; subtitle: string }> = {
  overview: { title: '概览', subtitle: '今日流量与整机功耗一览 · 所有数据仅保存在本机' },
  traffic: { title: '流量明细', subtitle: '全部软件流量 · IPv4/IPv6 TCP/UDP · 直连 / 代理 / TUN 均计入' },
  power: { title: '功耗记录', subtitle: '硬件与整机功耗（传感器 + 模型估算）与软件功耗（SRUM 应用估算）' },
  risk: { title: '风险记录', subtitle: '所有程序的风险操作记录 · 可疑进程行为 · 开机自启项 · 系统服务变化' },
  live: { title: '实时监控', subtitle: '网络出口、硬件传感器、采集引擎与实时应用速率' },
  overlay: { title: '悬浮窗', subtitle: '桌面 / 任务栏实时状态悬浮窗 · 外观与显示项自定义' },
  settings: { title: '设置', subtitle: '数据保留、统计口径与启动行为' },
};

function Logo({ size = 34 }: { size?: number }) {
  return (
    <span className="brand-logo" style={{ width: size, height: size, borderRadius: Math.round(size * 0.3) }}>
      <svg viewBox="0 0 24 24" width={Math.round(size * 0.6)} height={Math.round(size * 0.6)} fill="none" stroke="white" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 12h4l2.5-7 5 14 2.5-7H22" />
      </svg>
    </span>
  );
}

export default function App() {
  const [page, setPage] = React.useState<PageId>('overview');
  const [settings, setSettings] = React.useState<Settings | null>(null);
  const [meta, setMeta] = React.useState<AppMeta | null>(null);
  const [overview, setOverview] = React.useState<Overview | null>(null);
  const [liveData, setLiveData] = React.useState<LiveData | null>(null);
  const [realtime, setRealtime] = React.useState<RealtimePoint[]>([]);
  const [icons, setIcons] = React.useState<Record<string, string | null>>({});
  const [theme, setTheme] = React.useState<Theme>(() => {
    try {
      const saved = localStorage.getItem('netscope-theme') ?? localStorage.getItem('vergescope-theme');
      return saved === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const [trafficQuery, setTrafficQuery] = React.useState<RangeQuery>({ preset: 'today' });
  const [powerQuery, setPowerQuery] = React.useState<RangeQuery>({ preset: 'today' });
  const [refreshKey, setRefreshKey] = React.useState(0);
  const [maximized, setMaximized] = React.useState(false);
  const [restarting, setRestarting] = React.useState(false);
  const [bootError, setBootError] = React.useState<string | null>(null);
  const [toasts, setToasts] = React.useState<ToastItem[]>([]);

  const iconReq = React.useRef<Set<string>>(new Set());
  const settingsRef = React.useRef<Settings | null>(null);
  const toastSeq = React.useRef(0);
  const liveRef = React.useRef<LiveData | null>(null);

  React.useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  React.useEffect(() => {
    liveRef.current = liveData;
  }, [liveData]);

  React.useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('netscope-theme', theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  const toast = React.useCallback((msg: string, tone: ToastTone = 'info') => {
    const id = ++toastSeq.current;
    setToasts((prev) => [...prev.slice(-3), { id, msg, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  const ensureIcons = React.useCallback((paths: (string | null | undefined)[]) => {
    const need: string[] = [];
    for (const p of paths) {
      if (p && !iconReq.current.has(p) && need.length < 60) {
        iconReq.current.add(p);
        need.push(p);
      }
    }
    if (need.length === 0) return;
    api
      .getIcons(need)
      .then((map) => {
        if (map && Object.keys(map).length > 0) setIcons((prev) => ({ ...prev, ...map }));
      })
      .catch(() => {
        for (const p of need) iconReq.current.delete(p);
      });
  }, []);

  // initial settings + window state
  React.useEffect(() => {
    let alive = true;
    api
      .getSettings()
      .then((r) => {
        if (!alive) return;
        setSettings(r.settings);
        setMeta(r.meta);
      })
      .catch((e) => {
        if (alive) setBootError(e instanceof Error ? e.message : String(e));
      });
    api
      .isMaximized()
      .then((v) => {
        if (alive) setMaximized(v);
      })
      .catch(() => undefined);
    let off: (() => void) | undefined;
    try {
      off = api.onMaximizedChange((v) => setMaximized(v));
    } catch {
      /* ignore */
    }
    return () => {
      alive = false;
      if (off) off();
    };
  }, []);

  // polling: live every 1s only on visible overview/live pages; overview every 5s (20s while hidden)
  React.useEffect(() => {
    let alive = true;
    let lastOverviewAt = 0;
    const loadLive = async () => {
      try {
        const d = await api.getLive();
        if (!alive) return;
        setLiveData(d);
        if (d.live) {
          const l = d.live;
          const hwSensors = (l.hardware?.sensors ?? {}) as Record<string, unknown>;
          const sensorNum = (value: unknown): number | null =>
            typeof value === 'number' && Number.isFinite(value) ? value : null;
          setRealtime((prev) => {
            const next = [
              ...prev,
              {
                t: Date.now(),
                down: l.totalDownRate,
                up: l.totalUpRate,
                power: l.hardware?.totalWatts ?? 0,
                cpu: Math.round((l.cpu?.totalPercent ?? 0) * 10) / 10,
                gpu: sensorNum(hwSensors.gpuUtilPercent),
                mem: sensorNum(hwSensors.memoryUsagePercent),
                memUsedGb: sensorNum(hwSensors.memoryUsedGb),
                memTotalGb: sensorNum(hwSensors.memoryTotalGb),
              },
            ];
            return next.length > 60 ? next.slice(next.length - 60) : next;
          });
        }
      } catch {
        /* ignore transient errors */
      }
    };
    const loadOverview = async () => {
      lastOverviewAt = Date.now();
      try {
        const o = await api.getOverview();
        if (alive) setOverview(o);
      } catch {
        /* ignore transient errors */
      }
    };
    const refreshVisible = () => {
      if (page === 'overview' || page === 'live') void loadLive();
      void loadOverview();
    };
    refreshVisible();
    const t1 = window.setInterval(() => {
      if (!document.hidden && (page === 'overview' || page === 'live')) void loadLive();
    }, 1000);
    const t2 = window.setInterval(() => {
      // 概览状态要能反映 capture.ready 的翻转；隐藏/最小化时降低到 20 秒一次。
      if (document.hidden && Date.now() - lastOverviewAt < 20000) return;
      void loadOverview();
    }, 5000);
    const onVisibilityChange = () => {
      if (!document.hidden) refreshVisible();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      alive = false;
      window.clearInterval(t1);
      window.clearInterval(t2);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [refreshKey, page]);

  const handleSettingsChanged = React.useCallback((next: Settings) => {
    const prev = settingsRef.current;
    if (prev && prev.retentionDays !== next.retentionDays) {
      setTrafficQuery({ preset: 'today' });
      setPowerQuery({ preset: 'today' });
      setRefreshKey((k) => k + 1);
    }
    if (prev && prev.readSystemRecords !== next.readSystemRecords) {
      setRefreshKey((k) => k + 1);
    }
    settingsRef.current = next;
    setSettings(next);
  }, []);

  React.useEffect(() => {
    let off: (() => void) | undefined;
    try {
      off = api.onSettingsChanged((next) => handleSettingsChanged(next));
    } catch {
      /* ignore */
    }
    return () => {
      if (off) off();
    };
  }, [handleSettingsChanged]);

  const handleDataCleared = React.useCallback(() => {
    setTrafficQuery({ preset: 'today' });
    setPowerQuery({ preset: 'today' });
    setRealtime([]);
    setRefreshKey((k) => k + 1);
  }, []);

  const onNavigate = React.useCallback((p: PageId, q?: RangeQuery) => {
    setPage(p);
    if (p === 'traffic' && q) setTrafficQuery(q);
    if (p === 'power' && q) setPowerQuery(q);
  }, []);

  const restartCapture = React.useCallback(async () => {
    setRestarting(true);
    try {
      const s: CaptureSummary = await api.restartCapture();
      toast(s.ready ? '采集服务已重新启动' : s.elevationDenied ? '未获得管理员权限，请在 UAC 窗口中点击「是」' : '采集服务正在重启…', s.ready ? 'ok' : 'info');
    } catch (e) {
      toast(`重启采集失败：${e instanceof Error ? e.message : String(e)}`, 'err');
    } finally {
      setRestarting(false);
    }
  }, [toast]);

  const handleRestartCapture = React.useCallback(() => {
    void restartCapture();
  }, [restartCapture]);

  const settingsCaptureSource = liveData?.capture ?? overview?.capture ?? null;
  const settingsCaptureKey = JSON.stringify(settingsCaptureSource);
  const settingsCapture = React.useMemo(() => settingsCaptureSource, [settingsCaptureKey]);

  if (!settings) {
    return (
      <div className="boot-screen">
        <Logo size={52} />
        <div className="boot-title">NetScope</div>
        <div className="boot-subtitle">全流量 · 功耗记录</div>
        {bootError ? (
          <div className="boot-error">初始化失败：{bootError}</div>
        ) : (
          <div className="boot-sub">
            <Spinner size={16} /> 正在启动…
          </div>
        )}
      </div>
    );
  }

  const retentionDays = settings.retentionDays;
  const capture =
    (liveData?.capture?.ready ? liveData.capture : undefined) ??
    (overview?.capture?.ready ? overview.capture : undefined) ??
    liveData?.capture ??
    overview?.capture;
  const clash = liveData?.clash ?? overview?.clash;
  const network = liveData?.network ?? liveData?.live?.network ?? overview?.network ?? capture?.network ?? null;
  const proxyDetection =
    liveData?.proxyDetection ?? liveData?.live?.proxyDetection ?? overview?.proxyDetection ?? capture?.proxyDetection ?? null;
  const exit = describeNetworkExit({
    tun: capture?.tun ?? liveData?.live?.tun ?? overview?.capture?.tun,
    systemProxy: capture?.systemProxy ?? liveData?.live?.systemProxy ?? overview?.capture?.systemProxy,
  });
  const metaInfo = PAGE_META[page];
  const showRange = page === 'traffic' || page === 'power';

  const captureTone: 'ok' | 'warn' | 'err' | 'idle' = !capture
    ? 'idle'
    : capture.ready
      ? 'ok'
      : capture.elevationDenied || capture.error
        ? 'err'
        : 'warn';

  const proxyDetectedNames = (proxyDetection?.detected ?? []).map((d) => d.name).filter(Boolean);
  const hasOptionalProxy = Boolean(clash?.available) || proxyDetectedNames.length > 0;
  const proxyTitleParts: string[] = [];
  if (clash?.available) proxyTitleParts.push(`Clash Verge（${clash.modeLabel || '未知模式'}${clash.currentNode ? ` · ${clash.currentNode}` : ''}）`);
  if (proxyDetectedNames.length > 0) proxyTitleParts.push(proxyDetectedNames.join('、'));
  if (proxyDetection?.ports?.length) proxyTitleParts.push(`端口：${proxyDetection.ports.join(', ')}`);

  const exitTone: 'ok' | 'warn' | 'err' | 'idle' = exit.kind === 'direct' ? 'idle' : 'ok';

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <Logo size={36} />
          <div className="brand-text">
            <span className="brand-name">NetScope</span>
            <span className="brand-sub">全流量 · 功耗记录</span>
          </div>
        </div>

        <nav className="nav">
          <div className="nav-section-label">导航</div>
          {NAV.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`nav-item ${page === item.id ? 'active' : ''}`}
              onClick={() => setPage(item.id)}
            >
              <span className="nav-icon">{item.icon}</span>
              <span className="nav-label">{item.label}</span>
              {item.id === 'live' && capture?.ready && <span className="nav-live-dot" title="实时采集中" />}
            </button>
          ))}
        </nav>

        <div className="sidebar-foot">
          <button
            type="button"
            className="theme-switch"
            onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            title={theme === 'light' ? '切换到深色主题' : '切换到浅色主题'}
          >
            {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
            <span>{theme === 'light' ? '深色模式' : '浅色模式'}</span>
          </button>
          <div className="sidebar-meta">
            <span>NetScope {meta?.version ? `v${meta.version}` : ''}</span>
            <span>{retentionDays >= 36500 ? '长期保留' : `保留 ${retentionDays} 天`}</span>
          </div>
        </div>
      </aside>

      <div className="main">
        <div className="titlebar">
          <div className="titlebar-drag" />
          <div className="window-controls">
            <button type="button" className="win-btn" onClick={() => api.minimizeWindow()} aria-label="最小化" title="最小化">
              <Minus size={15} />
            </button>
            <button
              type="button"
              className="win-btn"
              onClick={() => api.toggleMaximize()}
              aria-label={maximized ? '还原' : '最大化'}
              title={maximized ? '还原' : '最大化'}
            >
              {maximized ? (
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2">
                  <rect x="1" y="3.2" width="7.8" height="7.8" rx="1" />
                  <path d="M3.4 3V2a1 1 0 0 1 1-1h6.6a1 1 0 0 1 1 1v6.6a1 1 0 0 1-1 1h-1" />
                </svg>
              ) : (
                <svg width="11" height="11" viewBox="0 0 11 11" fill="none" stroke="currentColor" strokeWidth="1.2">
                  <rect x="0.8" y="0.8" width="9.4" height="9.4" rx="1.2" />
                </svg>
              )}
            </button>
            <button type="button" className="win-btn win-close" onClick={() => api.closeWindow()} aria-label="关闭" title="关闭">
              <X size={16} />
            </button>
          </div>
        </div>

        <header className="topbar">
          <div className="topbar-title">
            <h1>{metaInfo.title}</h1>
            <p>{metaInfo.subtitle}</p>
          </div>
          <div className="topbar-right">
            {showRange ? (
              <RangePicker
                query={page === 'traffic' ? trafficQuery : powerQuery}
                onChange={page === 'traffic' ? setTrafficQuery : setPowerQuery}
                retentionDays={retentionDays}
              />
            ) : (
              <div className="status-chips">
                {settings.silentMode && (
                  <span className="chip" title="静默后台运行已开启：开机自动静默启动，点击退出或关闭窗口都会继续在后台运行">
                    <StatusDot tone="ok" />
                    静默后台运行
                  </span>
                )}
                <span className="chip" title={capture?.error ?? undefined}>
                  <StatusDot tone={captureTone} />
                  {capture?.ready ? '采集运行中' : capture?.elevationDenied ? '采集需要管理员权限' : capture?.error ? '采集未运行' : '采集启动中…'}
                </span>
                <span className="chip chip-exit" title={`网络出口：${exit.detail}${network?.primary ? ` · 活动网卡：${network.primary}` : ''}`}>
                  <StatusDot tone={exitTone} />
                  {exit.label}
                </span>
                {hasOptionalProxy && (
                  <span className="chip chip-optional" title={proxyTitleParts.join('；') || '已检测到代理软件'}>
                    <StatusDot tone="ok" />
                    已检测到代理软件
                  </span>
                )}
              </div>
            )}
          </div>
        </header>

        <main className="content">
          <div className="content-inner" key={page}>
            {page === 'overview' && (
              <OverviewPage
                overview={overview}
                realtime={realtime}
                icons={icons}
                ensureIcons={ensureIcons}
                onNavigate={onNavigate}
                onRestartCapture={handleRestartCapture}
                restarting={restarting}
                refreshKey={refreshKey}
              />
            )}
            {page === 'traffic' && (
              <TrafficPage
                query={trafficQuery}
                retentionDays={retentionDays}
                refreshKey={refreshKey}
                icons={icons}
                ensureIcons={ensureIcons}
                toast={toast}
                systemRecordsEnabled={settings.readSystemRecords}
              />
            )}
            {page === 'power' && (
              <PowerPage
                query={powerQuery}
                retentionDays={retentionDays}
                refreshKey={refreshKey}
                icons={icons}
                ensureIcons={ensureIcons}
                toast={toast}
                srumError={capture?.srum?.error ?? null}
                srumLoading={Boolean(capture?.srum?.loading)}
                systemRecordsEnabled={settings.readSystemRecords}
                onNavigate={onNavigate}
              />
            )}
            {page === 'risk' && <RiskPage retentionDays={retentionDays} refreshKey={refreshKey} />}
            {page === 'live' && (
              <LivePage
                liveData={liveData}
                icons={icons}
                ensureIcons={ensureIcons}
                onRestartCapture={handleRestartCapture}
                restarting={restarting}
                toast={toast}
              />
            )}
            {page === 'overlay' && (
              <OverlayPage settings={settings} onSettingsChanged={handleSettingsChanged} toast={toast} />
            )}
            {page === 'settings' && (
              <SettingsPage
                settings={settings}
                meta={meta}
                capture={settingsCapture}
                onSettingsChanged={handleSettingsChanged}
                onDataCleared={handleDataCleared}
                toast={toast}
              />
            )}
          </div>
        </main>
      </div>

      <div className="toast-container">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone}`}>
            {t.msg}
          </div>
        ))}
      </div>
    </div>
  );
}
