import React from 'react';
import {
  BatteryCharging,
  Database,
  FolderOpen,
  Gauge,
  HardDrive,
  Info,
  Monitor,
  Power,
  RotateCcw,
  Save,
  Settings2,
  Shield,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { api } from '../api';
import type { AppMeta, CaptureSummary, OverlayItemKey, OverlaySettings, Settings, StorageData } from '../types';
import { ConfirmDialog, Notice, SectionCard, Segmented, Spinner, StatusDot, Toggle } from '../components';
import {
  formatBytes,
  formatDateTime,
  formatInt,
  formatMinute,
  formatTime,
  pad2,
  retentionMinDateKey,
  todayKey,
} from '../format';

interface Props {
  settings: Settings;
  meta: AppMeta | null;
  capture: CaptureSummary | null;
  onSettingsChanged: (s: Settings) => void;
  onDataCleared: () => void;
  toast: (msg: string, tone?: 'ok' | 'err' | 'info') => void;
}

const TDP_OPTIONS = [65, 88, 105, 125];
const RETENTION_MAX = 36500;
const RETENTION_SLIDER_MAX = 365;
const RETENTION_PRESETS = [7, 30, 90, 180, 365];
const OVERLAY_COLOR_PRESETS = [
  { color: '#38bdf8', name: '天蓝' },
  { color: '#22c55e', name: '翠绿' },
  { color: '#f59e0b', name: '琥珀' },
  { color: '#ef4444', name: '赤红' },
  { color: '#a855f7', name: '紫罗兰' },
  { color: '#e2e8f0', name: '象牙白' },
];
const OVERLAY_ITEMS: { key: OverlayItemKey; label: string }[] = [
  { key: 'cpu', label: 'CPU 占用' },
  { key: 'mem', label: '内存占用' },
  { key: 'gpu', label: 'GPU 占用' },
  { key: 'power', label: '实时功耗' },
  { key: 'traffic', label: '实时流量' },
  { key: 'todayTraffic', label: '今日总流量' },
  { key: 'todayPower', label: '今日总功耗' },
];

function parseRetentionDays(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const n = Number(text);
  return Number.isInteger(n) && n >= 1 && n <= RETENTION_MAX ? n : null;
}

function SettingsPage({ settings, meta, capture, onSettingsChanged, onDataCleared, toast }: Props) {
  const [retentionDraft, setRetentionDraft] = React.useState(settings.retentionDays);
  const [retentionInput, setRetentionInput] = React.useState(String(settings.retentionDays));
  const [retentionError, setRetentionError] = React.useState<string | null>(null);
  const [savingRetention, setSavingRetention] = React.useState(false);
  const [savingToggle, setSavingToggle] = React.useState<string | null>(null);
  const [storage, setStorage] = React.useState<StorageData | null>(null);
  const [confirmClear, setConfirmClear] = React.useState(false);
  const [clearing, setClearing] = React.useState(false);
  const [restarting, setRestarting] = React.useState(false);
  const [confirmQuit, setConfirmQuit] = React.useState(false);
  const [quitting, setQuitting] = React.useState(false);
  const [confirmChangeDir, setConfirmChangeDir] = React.useState<string | null>(null);
  const [changingDir, setChangingDir] = React.useState(false);

  React.useEffect(() => {
    setRetentionDraft(settings.retentionDays);
    setRetentionInput(String(settings.retentionDays));
    setRetentionError(null);
  }, [settings.retentionDays]);

  const loadStorage = React.useCallback(async () => {
    try {
      const s = await api.getStorage();
      setStorage(s);
    } catch {
      /* ignore */
    }
  }, []);

  React.useEffect(() => {
    void loadStorage();
    const timer = setInterval(() => void loadStorage(), 5000);
    return () => clearInterval(timer);
  }, [loadStorage]);

  const retentionDirty = retentionInput.trim() !== String(settings.retentionDays) || retentionDraft !== settings.retentionDays;
  const reducingRetention = retentionDraft < settings.retentionDays;
  const setRetentionValue = (n: number) => {
    setRetentionDraft(n);
    setRetentionInput(String(n));
    setRetentionError(null);
  };

  const saveRetention = async () => {
    const parsed = parseRetentionDays(retentionInput);
    if (parsed === null) {
      setRetentionError('请输入 1–36500 的整数');
      return;
    }
    const willReduce = parsed < settings.retentionDays;
    setRetentionDraft(parsed);
    setRetentionInput(String(parsed));
    setRetentionError(null);
    setSavingRetention(true);
    try {
      const next = await api.updateSettings({ retentionDays: parsed });
      onSettingsChanged(next);
      setRetentionDraft(next.retentionDays);
      setRetentionInput(String(next.retentionDays));
      toast(
        willReduce
          ? `保留天数已调整为 ${next.retentionDays} 天，超出保留期的记录已清理`
          : `保留天数已更新为 ${next.retentionDays} 天`,
        'ok',
      );
      void loadStorage();
    } catch (e) {
      toast(`保存失败：${e instanceof Error ? e.message : String(e)}`, 'err');
    } finally {
      setSavingRetention(false);
    }
  };

  const updateToggle = async (
    key: 'closeToTray' | 'launchAtLogin' | 'countLoopback' | 'silentMode',
    value: boolean,
  ) => {
    setSavingToggle(key);
    try {
      const next = await api.updateSettings({ [key]: value });
      onSettingsChanged(next);
      let message: string;
      if (key === 'closeToTray') {
        message = value ? '已开启：关闭窗口时最小化到系统托盘' : '已关闭：关闭窗口时退出程序';
      } else if (key === 'launchAtLogin') {
        message = value ? '已开启开机自启动' : '已关闭开机自启动';
      } else if (key === 'countLoopback') {
        message = value
          ? '已开启：其它本机回环流量将额外计入，采集服务正在自动重启以生效'
          : '已关闭：仅代理端口回环计入，采集服务正在自动重启以生效';
      } else {
        message = value ? '已开启静默后台运行：关闭窗口会最小化到系统托盘，后台继续记录' : '已关闭静默后台运行';
      }
      toast(message, 'ok');
    } catch (e) {
      toast(`保存失败：${e instanceof Error ? e.message : String(e)}`, 'err');
    } finally {
      setSavingToggle(null);
    }
  };

  const updateOverlay = async (patch: Partial<OverlaySettings>) => {
    setSavingToggle('overlay');
    try {
      const next = await api.updateSettings({ overlay: { ...settings.overlay, ...patch } });
      onSettingsChanged(next);
    } catch (e) {
      toast(`保存失败：${e instanceof Error ? e.message : String(e)}`, 'err');
    } finally {
      setSavingToggle(null);
    }
  };

  const toggleOverlayItem = (key: OverlayItemKey) => {
    const has = settings.overlay.items.includes(key);
    void updateOverlay({ items: has ? settings.overlay.items.filter((x) => x !== key) : [...settings.overlay.items, key] });
  };

  const quitApp = async () => {
    setQuitting(true);
    try {
      await api.quitApp();
      setQuitting(false);
      setConfirmQuit(false);
      if (settings.silentMode) toast('静默后台运行已开启：前台界面已关闭，采集继续在后台运行', 'ok');
    } catch (e) {
      setQuitting(false);
      setConfirmQuit(false);
      toast(`退出失败：${e instanceof Error ? e.message : String(e)}`, 'err');
    }
  };

  const updateTdp = async (raw: string) => {
    const value = raw === 'auto' ? null : Number(raw);
    setSavingToggle('cpuTdp');
    try {
      const next = await api.updateSettings({ cpuTdp: value });
      onSettingsChanged(next);
      toast(
        `CPU 估算 TDP 已更新为 ${next.cpuTdp === null ? '自动' : `${next.cpuTdp} W`}，采集服务正在自动重启以生效`,
        'ok',
      );
    } catch (e) {
      toast(`保存失败：${e instanceof Error ? e.message : String(e)}`, 'err');
    } finally {
      setSavingToggle(null);
    }
  };

  const openDataDir = async () => {
    try {
      const dir = await api.openDataDir();
      toast(`已打开数据目录：${dir}`, 'ok');
    } catch (e) {
      toast(`无法打开目录：${e instanceof Error ? e.message : String(e)}`, 'err');
    }
  };

  const chooseDataDir = async () => {
    try {
      const res = await api.chooseDataDir();
      if (res.canceled || !res.path) return;
      setConfirmChangeDir(res.path);
    } catch (e) {
      toast(`无法选择目录：${e instanceof Error ? e.message : String(e)}`, 'err');
    }
  };

  const changeDataDir = async () => {
    if (!confirmChangeDir) return;
    setChangingDir(true);
    try {
      const res = await api.changeDataDir(confirmChangeDir);
      if (!res.ok) {
        toast(`更改数据目录失败：${res.error ?? '未知错误'}`, 'err');
        setChangingDir(false);
        return;
      }
      toast('数据目录已切换，正在重启 NetScope…', 'ok');
      setConfirmChangeDir(null);
    } catch (e) {
      toast(`更改数据目录失败：${e instanceof Error ? e.message : String(e)}`, 'err');
      setChangingDir(false);
    }
  };

  const clearData = async () => {
    setClearing(true);
    try {
      await api.clearData();
      setConfirmClear(false);
      toast('历史流量与功耗记录已清空', 'ok');
      void loadStorage();
      onDataCleared();
    } catch (e) {
      toast(`清空失败：${e instanceof Error ? e.message : String(e)}`, 'err');
    } finally {
      setClearing(false);
    }
  };

  const restartCapture = async () => {
    setRestarting(true);
    try {
      const s = await api.restartCapture();
      toast(s.ready ? '采集服务已重新启动' : s.elevationDenied ? '未获得管理员权限' : '采集服务正在重启…', s.ready ? 'ok' : 'info');
      void loadStorage();
    } catch (e) {
      toast(`重启失败：${e instanceof Error ? e.message : String(e)}`, 'err');
    } finally {
      setRestarting(false);
    }
  };

  const stats = storage?.storage;
  const minDate = retentionMinDateKey(retentionDraft);
  const earliest = stats?.trafficMinMinute ?? stats?.powerMinMinute ?? stats?.hardwareMinMinute ?? null;
  const tdpValue =
    settings.cpuTdp === null || settings.cpuTdp === undefined
      ? 'auto'
      : TDP_OPTIONS.includes(settings.cpuTdp)
        ? String(settings.cpuTdp)
        : 'custom';

  return (
    <div className="page-stack settings-stack">
      <SectionCard
        title={
          <span className="title-with-icon">
            <Database size={17} /> 数据保留
          </span>
        }
        subtitle="流量、软件功耗与硬件功耗记录共用保留期，默认保存最近 7 天，不设上限（最大 36500 天，约 100 年），数据仅保存在本机。超出保留期的数据会自动清理。"
      >
        <div className="retention-panel">
          <div className="retention-value">
            <span className="retention-num">{retentionDraft}</span>
            <span className="retention-unit">天</span>
            <span className="retention-note">
              保留窗口：{minDate} 至 {todayKey()}（共 {retentionDraft} 天）
            </span>
          </div>
          <div className="retention-slider">
            <input
              type="range"
              min={1}
              max={RETENTION_SLIDER_MAX}
              step={1}
              value={Math.min(retentionDraft, RETENTION_SLIDER_MAX)}
              style={{ ['--pct' as string]: `${((Math.min(Math.max(retentionDraft, 1), RETENTION_SLIDER_MAX) - 1) / (RETENTION_SLIDER_MAX - 1)) * 100}%` }}
              onChange={(e) => setRetentionValue(Number(e.target.value))}
              aria-label="数据保留天数"
            />
            <div className="slider-marks">
              {RETENTION_PRESETS.map((n) => (
                <button
                  type="button"
                  key={n}
                  className={`slider-mark ${retentionDraft === n ? 'active' : ''}`}
                  onClick={() => setRetentionValue(n)}
                >
                  {n} 天
                </button>
              ))}
            </div>
          </div>
          <div className="retention-actions">
            <div className="retention-input">
              <label htmlFor="retention-days">自定义天数</label>
              <div className="number-input">
                <input
                  id="retention-days"
                  type="number"
                  min={1}
                  max={RETENTION_MAX}
                  value={retentionInput}
                  onChange={(e) => {
                    const text = e.target.value;
                    setRetentionInput(text);
                    setRetentionError(null);
                    if (text.trim() === '') return;
                    const v = Number(text);
                    if (Number.isInteger(v) && v >= 1 && v <= RETENTION_MAX) setRetentionDraft(v);
                  }}
                  onBlur={() => {
                    const v = parseRetentionDays(retentionInput);
                    if (v === null) setRetentionError('请输入 1–36500 的整数');
                    else {
                      setRetentionDraft(v);
                      setRetentionInput(String(v));
                      setRetentionError(null);
                    }
                  }}
                  aria-invalid={retentionError ? true : undefined}
                />
                <span>天</span>
              </div>
              {retentionError && <div className="retention-error">{retentionError}</div>}
            </div>
            <button type="button" className="btn btn-primary" disabled={!retentionDirty || savingRetention} onClick={() => void saveRetention()}>
              {savingRetention ? <Spinner size={14} /> : <Save size={14} />} 应用
            </button>
          </div>
          {retentionDirty && (
            <div className="retention-hint">
              {reducingRetention
                ? `保存后立即清理早于 ${minDate} 的历史记录，且无法恢复。`
                : `保存后保留窗口将扩展到 ${retentionDraft} 天（过去未采集的数据无法补录）。`}
            </div>
          )}
        </div>
        <div className="settings-grid">
          <div className="settings-item">
            <div className="settings-item-label">最早记录</div>
            <div className="settings-item-value">{earliest ? formatMinute(earliest) : '暂无数据'}</div>
          </div>
          <div className="settings-item">
            <div className="settings-item-label">流量记录行数</div>
            <div className="settings-item-value">{formatInt(stats?.trafficRows ?? 0)}</div>
          </div>
          <div className="settings-item">
            <div className="settings-item-label">软件功耗行数</div>
            <div className="settings-item-value">{formatInt(stats?.powerRows ?? 0)}</div>
          </div>
          <div className="settings-item">
            <div className="settings-item-label">硬件功耗行数</div>
            <div className="settings-item-value">{formatInt(stats?.hardwareRows ?? 0)}</div>
          </div>
          {stats?.systemTrafficRows !== undefined && (
            <div className="settings-item">
              <div className="settings-item-label">系统回填流量记录</div>
              <div className="settings-item-value">{formatInt(stats.systemTrafficRows)} 行</div>
            </div>
          )}
          <div className="settings-item">
            <div className="settings-item-label">已识别应用</div>
            <div className="settings-item-value">{formatInt(stats?.appCount ?? 0)} 个</div>
          </div>
          <div className="settings-item">
            <div className="settings-item-label">数据库大小</div>
            <div className="settings-item-value">{formatBytes(stats?.dbBytes ?? 0)}</div>
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title={
          <span className="title-with-icon">
            <Settings2 size={17} /> 常规
          </span>
        }
      >
        <div className="setting-rows">
          <div className="setting-row">
            <div>
              <div className="setting-row-title">关闭窗口时最小化到系统托盘</div>
              <div className="setting-row-desc">开启后点击关闭按钮仅隐藏窗口到系统托盘，采集服务继续在后台运行；可在托盘图标右键菜单中选择「退出」彻底退出。此行为对「静默后台运行」同样生效，关闭窗口始终最小化到系统托盘。</div>
            </div>
            <Toggle
              checked={settings.closeToTray}
              disabled={savingToggle === 'closeToTray'}
              onChange={(v) => void updateToggle('closeToTray', v)}
            />
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">静默后台运行</div>
              <div className="setting-row-desc">
                开启后：开机自动静默启动（不显示主窗口，可在系统托盘看到图标）；关闭窗口同样最小化到系统托盘。点击「退出」会关闭前台界面（窗口与托盘图标），后台记录继续运行。需要查看界面时从
                系统托盘或开始菜单再次启动 NetScope 即可。静默模式下强制开启开机自启。
              </div>
            </div>
            <div className="setting-toggle-wrap">
              {savingToggle === 'silentMode' && <span className="setting-saving">正在应用…</span>}
              <Toggle
                checked={settings.silentMode}
                disabled={savingToggle === 'silentMode'}
                onChange={(v) => void updateToggle('silentMode', v)}
              />
            </div>
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">开机自启动</div>
              <div className="setting-row-desc">
                登录 Windows 后自动启动 NetScope 并开始统计流量与功耗（启动时可能会请求管理员权限）。
                {settings.silentMode && <span className="setting-row-note"> 静默后台运行已开启，开机自启已强制启用</span>}
              </div>
            </div>
            <Toggle
              checked={settings.silentMode || settings.launchAtLogin}
              disabled={settings.silentMode || savingToggle === 'launchAtLogin'}
              onChange={(v) => void updateToggle('launchAtLogin', v)}
            />
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">退出程序</div>
              <div className="setting-row-desc">
                {settings.silentMode
                  ? '静默后台运行已开启：点击「退出」会关闭前台界面与托盘图标，后台记录继续运行。如需彻底退出，请先关闭「静默后台运行」开关。'
                  : '完全退出程序，包括后台采集；若只想隐藏界面直接关闭窗口即可。'}
              </div>
            </div>
            <button type="button" className="btn btn-danger-ghost" onClick={() => setConfirmQuit(true)}>
              <Power size={14} />{' '}
              {settings.silentMode ? '退出 NetScope（关闭前台，后台继续记录）' : '退出 NetScope（停止后台采集）'}
            </button>
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title={
          <span className="title-with-icon">
            <Monitor size={17} /> 桌面悬浮窗
          </span>
        }
        subtitle="在桌面或任务栏上显示实时状态的小窗口；所有选项保存后立即生效。"
        extra={<span className="pill pill-plain">{settings.overlay.enabled ? '已开启' : '已关闭'}</span>}
      >
        <div className="setting-rows">
          <div className="setting-row">
            <div>
              <div className="setting-row-title">启用桌面悬浮窗</div>
              <div className="setting-row-desc">开启后在屏幕上显示无边框的悬浮窗，实时显示 CPU、内存、GPU、功耗和流量。</div>
            </div>
            <Toggle
              checked={settings.overlay.enabled}
              disabled={savingToggle === 'overlay'}
              onChange={(v) => void updateOverlay({ enabled: v })}
            />
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">显示模式</div>
              <div className="setting-row-desc">「桌面悬浮」可拖动到任意位置；「任务栏内」固定贴在主屏幕任务栏上。</div>
            </div>
            <Segmented
              value={settings.overlay.mode}
              options={[
                { value: 'float', label: '桌面悬浮' },
                { value: 'taskbar', label: '任务栏内' },
              ]}
              onChange={(v) => void updateOverlay({ mode: v })}
              size="sm"
            />
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">显示内容</div>
              <div className="setting-row-desc">选择悬浮窗上显示的指标。</div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '6px 18px' }}>
              {OVERLAY_ITEMS.map((item) => (
                <label key={item.key} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input type="checkbox" checked={settings.overlay.items.includes(item.key)} onChange={() => toggleOverlayItem(item.key)} />
                  {item.label}
                </label>
              ))}
            </div>
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">位置与锁定</div>
              <div className="setting-row-desc">
                桌面悬浮模式下，直接拖动悬浮窗即可调整位置（自动记住）。锁定位置后将不能再拖动。
                {settings.overlay.mode === 'float' && (
                  <span>
                    {' '}
                    当前：{settings.overlay.x === null || settings.overlay.y === null ? '默认位置' : `x=${settings.overlay.x}, y=${settings.overlay.y}`}
                  </span>
                )}
              </div>
            </div>
            <div className="setting-row-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void updateOverlay({ x: null, y: null })}>
                恢复默认位置
              </button>
              <span>锁定位置</span>
              <Toggle checked={settings.overlay.locked} onChange={(v) => void updateOverlay({ locked: v })} />
            </div>
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">样式</div>
              <div className="setting-row-desc">悬浮窗的底色与描边外观。</div>
            </div>
            <Segmented
              value={settings.overlay.style}
              options={[
                { value: 'glass', label: '玻璃' },
                { value: 'solid', label: '纯色' },
                { value: 'outline', label: '描边' },
              ]}
              onChange={(v) => void updateOverlay({ style: v })}
              size="sm"
            />
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">颜色</div>
              <div className="setting-row-desc">预设 6 种颜色，也可以使用自定义颜色。</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {OVERLAY_COLOR_PRESETS.map((c) => (
                <button
                  key={c.color}
                  type="button"
                  title={c.name}
                  aria-label={c.name}
                  onClick={() => void updateOverlay({ color: c.color })}
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: '50%',
                    background: c.color,
                    border: settings.overlay.color === c.color ? '2px solid #1d4ed8' : '1px solid rgba(128,128,128,.45)',
                  }}
                />
              ))}
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                自定义
                <input type="color" value={settings.overlay.color} onChange={(e) => void updateOverlay({ color: e.target.value })} />
              </label>
            </div>
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title={
          <span className="title-with-icon">
            <Gauge size={17} /> 采集与统计口径
          </span>
        }
        subtitle="以下选项影响流量与硬件功耗的统计口径，保存后采集服务会自动重启并等待就绪（约需数秒）。"
      >
        <div className="setting-rows">
          <div className="setting-row">
            <div>
              <div className="setting-row-title">统计本机回环流量</div>
              <div className="setting-row-desc">
                代理端口回环始终计入（用于识别代理转发流量并归为代理流量）；开启后额外计入其它本机回环通信（如本机服务之间的 127.0.0.1
                流量）。关闭时仅过滤代理端口回环，其它本机通信不计入。修改后需重启采集生效，采集服务会自动重启。
              </div>
            </div>
            <Toggle
              checked={settings.countLoopback}
              disabled={savingToggle === 'countLoopback'}
              onChange={(v) => void updateToggle('countLoopback', v)}
            />
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">CPU 估算 TDP</div>
              <div className="setting-row-desc">
                仅影响硬件与整机功耗中 CPU 的估算值（估算功率 = 使用率 × TDP 模型），不影响 GPU 等传感器实测组件。选择「自动」时由采集服务按
                CPU 型号与核心数自动推断。修改后需重启采集生效，采集服务会自动重启。
              </div>
            </div>
            <div className="select-wrap">
              <select
                className="select-input"
                value={tdpValue}
                disabled={savingToggle === 'cpuTdp'}
                onChange={(e) => void updateTdp(e.target.value)}
                aria-label="CPU 估算 TDP"
              >
                <option value="auto">自动</option>
                {TDP_OPTIONS.map((w) => (
                  <option key={w} value={String(w)}>
                    {w} W
                  </option>
                ))}
                {tdpValue === 'custom' && <option value="custom">{settings.cpuTdp} W（当前自定义）</option>}
              </select>
              {savingToggle === 'cpuTdp' && <Spinner size={14} />}
            </div>
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title={
          <span className="title-with-icon">
            <HardDrive size={17} /> 数据与存储
          </span>
        }
        extra={
          <span className="pill pill-plain">
            <StatusDot tone="ok" /> 本地 SQLite · {formatBytes(stats?.dbBytes ?? 0)}
          </span>
        }
      >
        <div className="setting-rows">
          <div className="setting-row">
            <div>
              <div className="setting-row-title">数据目录</div>
              <div className="setting-row-desc mono break-all">{meta?.dataDir ?? '—'}</div>
              <div className="setting-row-desc mono break-all">数据库：{meta?.dbFile ?? '—'}</div>
              <div className="setting-row-desc">
                默认目录：{meta?.defaultDataDir ?? '—'}。可更改到其他空目录：切换时会把当前数据库、设置和采集日志复制到新目录，并自动重启 NetScope 生效。
              </div>
            </div>
            <div className="setting-row-actions">
              <button type="button" className="btn btn-ghost" onClick={() => void openDataDir()}>
                <FolderOpen size={14} /> 打开目录
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => void chooseDataDir()} disabled={changingDir}>
                <FolderOpen size={14} /> 更改目录…
              </button>
              {meta?.isCustomDataDir && meta.defaultDataDir && (
                <button type="button" className="btn btn-ghost" onClick={() => setConfirmChangeDir(meta.defaultDataDir!)} disabled={changingDir}>
                  恢复默认
                </button>
              )}
            </div>
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">清空历史记录</div>
              <div className="setting-row-desc">
                删除所有已保存的流量、软件功耗与硬件功耗记录（不影响应用列表和设置），采集服务会继续运行并重新累计。流量最早{' '}
                {stats?.trafficMinMinute ? formatMinute(stats.trafficMinMinute) : '—'}，最新 {stats?.trafficMaxMinute ? formatMinute(stats.trafficMaxMinute) : '—'}；软件功耗最早{' '}
                {stats?.powerMinMinute ? formatMinute(stats.powerMinMinute) : '—'}，最新 {stats?.powerMaxMinute ? formatMinute(stats.powerMaxMinute) : '—'}；硬件功耗最早{' '}
                {stats?.hardwareMinMinute ? formatMinute(stats.hardwareMinMinute) : '—'}，最新 {stats?.hardwareMaxMinute ? formatMinute(stats.hardwareMaxMinute) : '—'}。
              </div>
            </div>
            <button type="button" className="btn btn-danger-ghost" onClick={() => setConfirmClear(true)}>
              <Trash2 size={14} /> 清空数据
            </button>
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title={
          <span className="title-with-icon">
            <Shield size={17} /> 采集服务
          </span>
        }
        extra={
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void restartCapture()} disabled={restarting}>
            {restarting ? <Spinner size={13} /> : <RotateCcw size={13} />} 重启采集
          </button>
        }
      >
        <div className="settings-grid">
          <div className="settings-item">
            <div className="settings-item-label">运行状态</div>
            <div className="settings-item-value">
              <StatusDot tone={capture?.ready ? 'ok' : capture?.error || capture?.elevationDenied ? 'err' : 'warn'} />
              {capture?.ready ? '运行中' : capture?.elevationDenied ? '需要管理员权限' : capture?.error ? '未运行' : '启动中…'}
            </div>
          </div>
          <div className="settings-item">
            <div className="settings-item-label">权限</div>
            <div className="settings-item-value">
              {capture?.elevated ? '管理员' : capture?.ready ? '受限（未提权）' : '—'}
            </div>
          </div>
          <div className="settings-item">
            <div className="settings-item-label">版本</div>
            <div className="settings-item-value">{capture?.helperVersion ? `v${capture.helperVersion}` : '—'}</div>
          </div>
          <div className="settings-item">
            <div className="settings-item-label">ETW / SRUM</div>
            <div className="settings-item-value">
              {capture?.etw?.active ? 'ETW 正常' : 'ETW 未激活'} · {capture?.srum?.available ? 'SRUM 可用' : capture?.srum?.loading ? 'SRUM 导入中' : 'SRUM 不可用'}
            </div>
          </div>
          <div className="settings-item">
            <div className="settings-item-label">硬件采样</div>
            <div className="settings-item-value">
              <StatusDot tone={capture?.hardware?.active ? 'ok' : capture?.hardware?.available ? 'warn' : 'idle'} />
              {capture?.hardware?.active
                ? `采样中${capture.hardware.backend ? ` · ${capture.hardware.backend}` : ''}`
                : capture?.hardware?.available
                  ? '可用（未激活）'
                  : '不可用'}
            </div>
          </div>
          <div className="settings-item">
            <div className="settings-item-label">代理检测（可选）</div>
            <div className="settings-item-value">
              {capture?.proxyDetection && capture.proxyDetection.ports.length > 0
                ? `${capture.proxyDetection.detected.length} 个客户端 · ${capture.proxyDetection.ports.length} 个端口`
                : '未检测到已知代理软件'}
            </div>
          </div>
        </div>
        {capture?.error && (
          <div className="settings-inline-notice">
            <Notice tone="err">{capture.error}</Notice>
          </div>
        )}
      </SectionCard>

      <SectionCard
        title={
          <span className="title-with-icon">
            <Info size={17} /> 关于与统计口径
          </span>
        }
        extra={<span className="pill pill-accent">NetScope {meta?.version ? `v${meta.version}` : ''}</span>}
      >
        <div className="about-grid">
          <div className="about-block">
            <h4>
              <Zap size={15} /> 流量统计原理
            </h4>
            <p>
              NetScope 通过 Windows 内核网络 ETW 提供程序（Microsoft-Windows-Kernel-Network）实时捕获 TCP / UDP 收发事件，并按发起连接的 PID 归属到真实软件进程。
              因此无论使用<strong>系统代理</strong>、<strong>TUN 虚拟网卡</strong>还是<strong>直连</strong>，流量都会记到实际发起请求的软件（如浏览器、Steam、网盘客户端）上，而不是代理内核或虚拟网卡。
              代理端口回环始终计入并归为代理流量；其它本机回环通信默认过滤，可在上方「统计本机回环流量」中开启。采集服务会基于检测到的代理监听端口，把全流量拆分为代理流量与直连流量。
              此外，Windows 系统网络记录（SRUM）仅用于回填「本软件开始记录之前」的历史时段；本软件开始记录之后一律以 ETW 为准，不重复计算。
              系统记录只有应用级汇总：系统记录中记为「代理内核 / 系统内核」的流量无法拆分到实际软件，已按原样显示。
            </p>
          </div>
          <div className="about-block">
            <h4>
              <BatteryCharging size={15} /> 功耗统计原理
            </h4>
            <p>
              功耗分为两套口径：<strong>软件功耗</strong>来自 Windows SRUM（系统资源使用监视器）的能耗估算，由系统按进程记录 CPU、显示、磁盘、网络等组件的 mWh 等价值，约每分钟导入一次并按软件汇总，存在约 30–60 秒延迟；
              <strong>硬件与整机功耗</strong>来自硬件传感器采样（LibreHardwareMonitor / nvidia-smi / 电池等）与模型估算（CPU 基于使用率 × 估算 TDP，内存/存储/其他基于容量与活动模型，标注「估算」），按分钟汇总为 CPU/GPU/内存/存储/其他组件。
              两者口径不同：软件功耗是 SRUM 逐应用估算，整机功耗是硬件传感器 + 模型估算，不应简单相减当作损耗；主板、风扇、显示器、外设等未覆盖硬件不计入整机功率。
              缺少本软件硬件采样的时段还会用系统能耗记录折算补齐。
            </p>
          </div>
          <div className="about-block">
            <h4>
              <Shield size={15} /> 数据与隐私
            </h4>
            <p>
              所有流量、功耗与设置数据仅保存在本机 SQLite 数据库中（{meta?.dataDir ?? '用户数据目录'}），不会上传到任何服务器。采集服务以管理员权限运行，仅监听 127.0.0.1 并需要随机令牌访问，用于读取内核事件与 SRUM 数据。
              流量来自 ETW 内核事件（系统记录用于回填开始记录之前的时段）；功耗由硬件传感器采样（LibreHardwareMonitor / nvidia-smi / 电池等）与软件能耗（SRUM）组成。
              系统记录（SRUM）仅用于「本软件开始记录之前」的历史时段：用系统网络记录回填流量、用系统能耗记录补齐功耗与软件功耗；本软件开始记录之后一律以本软件 ETW / 硬件采样为准，不重复计算。
            </p>
          </div>
          <div className="about-block">
            <h4>
              <Info size={15} /> 其他说明
            </h4>
            <p>
              代理软件（如 Clash Verge 等）仅作为<strong>可选的代理软件检测</strong>：用于识别代理监听端口、把流量拆分为代理 / 直连，并在检测到外部控制接口时只读展示当前模式、节点与实时连接；未安装或未启动任何代理软件时，全流量与功耗统计仍可独立工作。
              历史记录默认保留最近 7 天，可在上方调整，不设上限（最大 36500 天，约 100 年）；调整后超出新保留期的数据会被立即清理。软件版本 {meta?.version ? `v${meta.version}` : '—'}。
              「静默后台运行」开启后：开机自动静默启动（不显示主窗口，可在系统托盘看到图标）；关闭窗口同样最小化到系统托盘；点击「退出」会关闭前台界面（窗口与托盘图标），后台记录继续运行；需要查看界面时从系统托盘或开始菜单再次启动 NetScope 即可。静默模式下强制开启开机自启。
            </p>
          </div>
        </div>
        <div className="footnote">
          最近一次内核网络事件：{formatTime(capture?.etw?.lastEventAt ?? null)} · 最近一次 SRUM 导入：{formatDateTime(capture?.srum?.importedAt ?? null)} · 最近一次硬件采样：
          {formatTime(capture?.hardware?.lastSampleAt ?? null)}
        </div>
      </SectionCard>

      <ConfirmDialog
        open={confirmQuit}
        title={settings.silentMode ? '关闭 NetScope 前台界面' : '退出 NetScope'}
        message={
          settings.silentMode
            ? '静默后台运行已开启：确认后前台窗口与托盘图标将关闭，后台记录继续运行。需要再次查看时，从开始菜单启动 NetScope。如需彻底退出，请先关闭「静默后台运行」开关。'
            : '确定要完全退出 NetScope 吗？后台采集也会停止，流量与功耗将停止记录。'
        }
        confirmLabel={settings.silentMode ? '关闭前台并继续记录' : '退出 NetScope'}
        danger
        busy={quitting}
        onConfirm={() => void quitApp()}
        onCancel={() => setConfirmQuit(false)}
      />

      <ConfirmDialog
        open={confirmClear}
        title="清空历史数据"
        message={
          <>
            确定要删除全部已保存的流量、软件功耗与硬件功耗记录吗？此操作不可恢复。
            <br />
            将删除约 {formatInt(stats?.trafficRows ?? 0)} 行流量记录、{formatInt(stats?.powerRows ?? 0)} 行软件功耗记录和 {formatInt(stats?.hardwareRows ?? 0)}{' '}
            行硬件功耗记录；采集服务会继续运行并重新累计今日数据。
          </>
        }
        confirmLabel="清空并继续采集"
        danger
        busy={clearing}
        onConfirm={() => void clearData()}
        onCancel={() => setConfirmClear(false)}
      />

      <ConfirmDialog
        open={confirmChangeDir !== null}
        title="更改数据目录"
        message={
          <>
            确定把数据目录更改为 <span className="mono">{confirmChangeDir}</span> 吗？
            <br />
            当前数据库（流量、功耗、风险记录）、设置和采集日志会被复制到新目录，接着 NetScope 会自动重启并使用新目录。原目录的文件会保留，不会删除。
          </>
        }
        confirmLabel="更改并重启"
        busy={changingDir}
        onConfirm={() => void changeDataDir()}
        onCancel={() => setConfirmChangeDir(null)}
      />
    </div>
  );
}

export default React.memo(SettingsPage);
