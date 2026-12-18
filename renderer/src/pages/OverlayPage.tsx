import React from 'react';
import {
  Activity,
  Check,
  ChevronRight,
  CircleDot,
  Columns3,
  Gauge,
  Info,
  Layers,
  Lock,
  LockOpen,
  Maximize2,
  Monitor,
  Move,
  Palette,
  RefreshCw,
  RotateCcw,
  Rows3,
  Ruler,
  SlidersHorizontal,
  Sparkles,
  StretchHorizontal,
  Type,
} from 'lucide-react';
import { api } from '../api';
import type {
  OverlayData,
  OverlayDisplayStyle,
  OverlayItemKey,
  OverlaySettings,
  OverlayStatus,
  OverlayTaskbarPosition,
  OverlayUsageColor,
  Settings,
} from '../types';
import OverlayWidget, { OVERLAY_DEMO_DATA, OVERLAY_DEMO_DATA_ALT } from '../OverlayWidget';
import { OVERLAY_LAYOUTS, getOverlayLayoutConstraints, getOverlayLayoutMeta, resolveOverlayLayout } from '../overlayLayouts';
import { Segmented, Toggle } from '../components';
import '../overlay.css';
import '../overlay-page.css';

interface Props {
  settings: Settings;
  onSettingsChanged: (s: Settings) => void;
  toast: (msg: string, tone?: 'ok' | 'err' | 'info') => void;
}

type OverlaySavePhase = 'idle' | 'saving' | 'saved' | 'error';

interface OverlaySaveQueueObserver {
  onPhase: (phase: OverlaySavePhase, error?: string) => void;
  onSaved: (settings: OverlaySettings) => void;
  onDraft?: (patch: Partial<OverlaySettings>) => void;
  onFailure?: (message: string) => void;
}

interface OverlaySaveScheduler {
  setTimeout: (callback: () => void, delay: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

interface OverlaySaveQueue {
  start: () => void;
  edit: (patch: Partial<OverlaySettings>) => void;
  retry: () => void;
  dispose: () => void;
  hasUnsaved: () => boolean;
}

let detachedOverlayDraft: Partial<OverlaySettings> | null = null;

function mergeOverlayPatches(
  older: Partial<OverlaySettings> | null,
  newer: Partial<OverlaySettings> | null,
): Partial<OverlaySettings> | null {
  if (!older) return newer ? { ...newer } : null;
  if (!newer) return { ...older };
  return { ...older, ...newer };
}

/** The save queue is kept outside React so its ordering can be tested directly. */
export function createOverlaySaveQueue(
  save: (patch: Partial<OverlaySettings>) => Promise<OverlaySettings>,
  observer: OverlaySaveQueueObserver,
  scheduler: OverlaySaveScheduler = {
    setTimeout: (callback, delay) => window.setTimeout(callback, delay),
    clearTimeout: (handle) => window.clearTimeout(handle as number),
  },
): OverlaySaveQueue {
  let pending: Partial<OverlaySettings> | null = null;
  let failed: Partial<OverlaySettings> | null = null;
  let failureMessage: string | null = null;
  let busy = false;
  let started = false;
  let disposed = false;
  let generation = 0;
  let timer: unknown = null;

  const emitPhase = (phase: OverlaySavePhase, error?: string): void => {
    if (!disposed) observer.onPhase(phase, error);
  };

  const schedule = (delay: number): void => {
    if (timer !== null) return;
    timer = scheduler.setTimeout(() => {
      timer = null;
      void flush();
    }, delay);
  };

  const flush = async (): Promise<void> => {
    if (busy) return;
    const patch = mergeOverlayPatches(failed, pending);
    if (!patch) return;
    failed = null;
    pending = null;
    failureMessage = null;
    busy = true;
    const requestGeneration = generation;
    emitPhase('saving');
    try {
      const next = await save(patch);
      if (!disposed && requestGeneration === generation && !pending) observer.onSaved(next);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (pending) {
        // The failed snapshot is older; newer edits win for overlapping keys.
        pending = mergeOverlayPatches(patch, pending);
        failureMessage = message;
      } else {
        failed = mergeOverlayPatches(patch, failed);
        failureMessage = message;
      }
    } finally {
      busy = false;
      if (disposed) {
        if (pending) {
          schedule(0);
        } else if (failed) {
          detachedOverlayDraft = mergeOverlayPatches(detachedOverlayDraft, failed);
          failed = null;
        }
        return;
      }
      if (pending) {
        emitPhase('saving');
        if (timer !== null) {
          scheduler.clearTimeout(timer);
          timer = null;
        }
        schedule(0);
      } else if (failed) {
        const message = failureMessage ?? '保存失败';
        emitPhase('error', message);
        observer.onFailure?.(message);
      } else {
        failureMessage = null;
        emitPhase('saved');
      }
    }
  };

  return {
    start: () => {
      if (started && !disposed) return;
      started = true;
      // React StrictMode replays effect setup/cleanup in development. Re-arm
      // this queue when the same committed component is attached again.
      disposed = false;
      pending = mergeOverlayPatches(detachedOverlayDraft, pending);
      detachedOverlayDraft = null;
      if (pending) {
        observer.onDraft?.(pending);
        emitPhase('saving');
        void flush();
      }
    },
    edit: (patch) => {
      if (disposed || !patch || Object.keys(patch).length === 0) return;
      pending = mergeOverlayPatches(failed, pending);
      failed = null;
      pending = mergeOverlayPatches(pending, patch);
      failureMessage = null;
      generation++;
      emitPhase('saving');
      if (timer === null) schedule(160);
    },
    retry: () => {
      if (disposed || !failed) return;
      pending = mergeOverlayPatches(failed, pending);
      failed = null;
      failureMessage = null;
      if (timer !== null) {
        scheduler.clearTimeout(timer);
        timer = null;
      }
      emitPhase('saving');
      void flush();
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (timer !== null) {
        scheduler.clearTimeout(timer);
        timer = null;
      }
      pending = mergeOverlayPatches(failed, pending);
      failed = null;
      if (pending && !busy) void flush();
    },
    hasUnsaved: () => busy || Boolean(pending) || Boolean(failed),
  };
}

/* ------------------------------------------------------------------ */
/* 选项常量                                                            */
/* ------------------------------------------------------------------ */

const OVERLAY_COLOR_PRESETS = [
  { color: '#38bdf8', name: '天蓝' },
  { color: '#22c55e', name: '翠绿' },
  { color: '#f59e0b', name: '琥珀' },
  { color: '#ef4444', name: '赤红' },
  { color: '#a855f7', name: '紫罗兰' },
  { color: '#e2e8f0', name: '象牙白' },
];

const OVERLAY_ITEMS: { key: OverlayItemKey; label: string; short: string }[] = [
  { key: 'cpu', label: 'CPU 占用', short: 'CPU' },
  { key: 'mem', label: '内存占用', short: '内存' },
  { key: 'gpu', label: 'GPU 占用', short: 'GPU' },
  { key: 'power', label: '瞬时功率', short: '功率' },
  { key: 'traffic', label: '上下行', short: '流量' },
  { key: 'todayTraffic', label: '今日总流量', short: '今日流量' },
  { key: 'todayPower', label: '今日能耗', short: '今日能耗' },
];

const USAGE_COLOR_PRESETS = [
  { name: '经典', low: '#22c55e', mid: '#f59e0b', high: '#ef4444' },
  { name: '蓝橙红', low: '#3b82f6', mid: '#f59e0b', high: '#ef4444' },
  { name: '青蓝紫', low: '#06b6d4', mid: '#6366f1', high: '#d946ef' },
  { name: '绿黄红', low: '#10b981', mid: '#eab308', high: '#dc2626' },
  { name: '冷暖', low: '#38bdf8', mid: '#fbbf24', high: '#fb7185' },
  { name: '冰火', low: '#67e8f9', mid: '#fde047', high: '#f97316' },
];

/* 宽高输入的全局硬边界：要覆盖 hud 尺寸表在 30px 字号下的极端推荐值（约 1824×456），
   以及最少项/最小字号下的极端最小值（约 66 宽）。布局级上下限由 layoutConstraints 动态给出。 */
const OVERLAY_WIDTH_MIN = 60;
const OVERLAY_WIDTH_MAX = 2400;
const OVERLAY_HEIGHT_MIN = 20;
const OVERLAY_HEIGHT_MAX = 600;

interface HudPreset {
  id: string;
  name: string;
  note: string;
  swatch: [string, string, string];
  patch: Pick<
    OverlaySettings,
    'displayStyle' | 'style' | 'color' | 'bgColor' | 'bgOpacity' | 'fontSize' | 'usageColor'
  >;
}

function usageColors(low: string, mid: string, high: string): OverlayUsageColor {
  return { enabled: true, low, mid, high, midThreshold: 60, highThreshold: 85 };
}

/** 成熟游戏 HUD 风格预设。只含外观字段，绝不含 items —— 绝不改动用户勾选的指标。 */
const HUD_PRESETS: HudPreset[] = [
  {
    id: 'esports',
    name: '电竞战队',
    note: '冷蓝高帧 · 玻璃质感',
    swatch: ['#38bdf8', '#0ea5e9', '#f8fafc'],
    patch: {
      displayStyle: 'inline',
      style: 'glass',
      color: '#38bdf8',
      bgColor: '#07111f',
      bgOpacity: 78,
      fontSize: 13,
      usageColor: usageColors('#34d399', '#fbbf24', '#fb7185'),
    },
  },
  {
    id: 'cyber',
    name: '赛博霓虹',
    note: '霓虹紫粉 · 分块卡片',
    swatch: ['#c084fc', '#e879f9', '#22d3ee'],
    patch: {
      displayStyle: 'block',
      style: 'glass',
      color: '#c084fc',
      bgColor: '#150a26',
      bgOpacity: 82,
      fontSize: 13,
      usageColor: usageColors('#22d3ee', '#e879f9', '#fb7185'),
    },
  },
  {
    id: 'radar',
    name: '战术雷达',
    note: '磷光绿 · 矩阵终端',
    swatch: ['#86efac', '#4ade80', '#052e16'],
    patch: {
      displayStyle: 'matrix',
      style: 'solid',
      color: '#86efac',
      bgColor: '#04130a',
      bgOpacity: 100,
      fontSize: 12,
      usageColor: usageColors('#4ade80', '#facc15', '#fb7185'),
    },
  },
  {
    id: 'osd',
    name: '战机 OSD',
    note: '琥珀抬头显示 · 垂直',
    swatch: ['#fbbf24', '#f59e0b', '#1a1204'],
    patch: {
      displayStyle: 'osd',
      style: 'outline',
      color: '#fbbf24',
      bgColor: '#1a1204',
      bgOpacity: 70,
      fontSize: 13,
      usageColor: usageColors('#a3e635', '#fbbf24', '#f87171'),
    },
  },
  {
    id: 'cockpit',
    name: '座舱仪表',
    note: '冰青微曲线 · 仪表盘',
    swatch: ['#22d3ee', '#2dd4bf', '#06151e'],
    patch: {
      displayStyle: 'gauge',
      style: 'glass',
      color: '#22d3ee',
      bgColor: '#06151e',
      bgOpacity: 80,
      fontSize: 12,
      usageColor: usageColors('#2dd4bf', '#facc15', '#f43f5e'),
    },
  },
  {
    id: 'mono',
    name: '极简终端',
    note: '月白单色 · 双行读数',
    swatch: ['#e2e8f0', '#94a3b8', '#0c0e14'],
    patch: {
      displayStyle: 'stack',
      style: 'solid',
      color: '#e2e8f0',
      bgColor: '#0c0e14',
      bgOpacity: 94,
      fontSize: 12,
      usageColor: usageColors('#a7f3d0', '#fde68a', '#fca5a5'),
    },
  },
];

/* ------------------------------------------------------------------ */
/* 小型纯函数                                                          */
/* ------------------------------------------------------------------ */

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function isSameColor(a: string | undefined, b: string | undefined): boolean {
  return (a || '').toLowerCase() === (b || '').toLowerCase();
}

function isUsagePresetActive(u: OverlayUsageColor, p: (typeof USAGE_COLOR_PRESETS)[number]): boolean {
  return isSameColor(u.low, p.low) && isSameColor(u.mid, p.mid) && isSameColor(u.high, p.high);
}

function isPresetActive(o: OverlaySettings, p: HudPreset): boolean {
  const q = p.patch;
  return (
    o.displayStyle === q.displayStyle &&
    o.style === q.style &&
    isSameColor(o.color, q.color) &&
    isSameColor(o.bgColor, q.bgColor) &&
    o.bgOpacity === q.bgOpacity &&
    o.fontSize === q.fontSize &&
    o.usageColor.enabled === q.usageColor.enabled &&
    isSameColor(o.usageColor.low, q.usageColor.low) &&
    isSameColor(o.usageColor.mid, q.usageColor.mid) &&
    isSameColor(o.usageColor.high, q.usageColor.high) &&
    o.usageColor.midThreshold === q.usageColor.midThreshold &&
    o.usageColor.highThreshold === q.usageColor.highThreshold
  );
}

interface RuntimeView {
  state: 'disabled' | 'starting' | 'float' | 'embedded' | 'embedding' | 'failed' | 'checking';
  tone: 'idle' | 'info' | 'ok' | 'warn' | 'err';
  title: string;
  detail: string;
}

const INTERACTION_TEXT: Record<string, string> = {
  idle: '空闲',
  resizing: '正在缩放…',
  moving: '正在拖动…',
  'taskbar-dragging': '正在任务栏拖动…',
};

const TASKBAR_SLOT_TEXT: Record<string, string> = {
  'after-tasklist': '任务列表右侧',
  'largest-gap': '最大可用空位',
  'left-most-gap': '最左可用空位',
  'right-most-gap': '最右可用空位',
  'custom-gap': '自定义空位',
};

const TASKBAR_REASON_TEXT: Record<string, string> = {
  'no-space': '任务栏没有足够空位',
  'too-thin': '任务栏厚度不足',
  'invalid-placement': '位置参数无效',
};

/** 把主进程回报的 OverlayStatus 翻成用户能看懂的真实状态（不是乐观值）。 */
function describeRuntime(overlay: OverlaySettings, status: OverlayStatus | null): RuntimeView {
  if (!overlay.enabled) {
    return {
      state: 'disabled',
      tone: 'idle',
      title: '悬浮窗已关闭',
      detail: '打开「启用悬浮窗」后，会按当前设置出现在桌面或任务栏上。',
    };
  }

  if (overlay.mode === 'taskbar') {
    if (!status) {
      return {
        state: 'checking',
        tone: 'info',
        title: '正在确认任务栏状态…',
        detail: '正在等待悬浮窗的启动结果，稍候会自动更新。',
      };
    }
    if (status.failed) {
      const why = status.reason || TASKBAR_REASON_TEXT[status.taskbarReasonCode || ''] || '未获取到具体原因';
      const tail = status.fallback ? '已自动回退为桌面悬浮窗，仍可正常使用。' : '已自动切换到桌面悬浮，仍可正常使用。';
      return { state: 'failed', tone: 'err', title: '任务栏嵌入失败', detail: `${why} · ${tail}` };
    }
    if (status.embedded) {
      const slot = status.taskbarSlot ? ` · 落点 ${TASKBAR_SLOT_TEXT[status.taskbarSlot] || status.taskbarSlot}` : '';
      const r = status.rect;
      const geo = r ? ` · ${Math.round(r.width)} × ${Math.round(r.height)} @ ${Math.round(r.x)}, ${Math.round(r.y)}` : '';
      return { state: 'embedded', tone: 'ok', title: '已嵌入任务栏', detail: `已确认悬浮窗位于主屏幕任务栏内${slot}${geo}。` };
    }
    if (!status.enabled) {
      return {
        state: 'starting',
        tone: 'info',
        title: '正在启动悬浮窗…',
        detail: '设置已生效，正在创建悬浮窗并尝试放入任务栏。',
      };
    }
    return {
      state: 'embedding',
      tone: 'warn',
      title: '正在嵌入任务栏…',
      detail: '正在放入主屏幕任务栏，尚未确认结果；状态会自动更新。',
    };
  }

  if (!status || !status.enabled) {
    return {
      state: 'starting',
      tone: 'info',
      title: '正在启动悬浮窗…',
      detail: '设置已生效，正在创建桌面悬浮窗。',
    };
  }
  const r = status.rect;
  const size = r ? `窗口 ${Math.round(r.width)} × ${Math.round(r.height)}` : '窗口已创建';
  const pos = r ? ` · 位置 ${Math.round(r.x)}, ${Math.round(r.y)}` : '';
  const lock = status.locked ? ' · 已锁定' : ' · 可拖动';
  const moving = status.interaction && status.interaction !== 'idle' ? ` · ${INTERACTION_TEXT[status.interaction] || status.interaction}` : '';
  return { state: 'float', tone: 'ok', title: '桌面悬浮中', detail: `${size}${pos}${lock}${moving}` };
}

/* ------------------------------------------------------------------ */
/* 布局缩略图                                                          */
/* ------------------------------------------------------------------ */

function LayoutThumb({ layout }: { layout: OverlayDisplayStyle }) {
  if (layout === 'inline') {
    return (
      <span className="op-lthumb op-lthumb-inline" aria-hidden="true">
        <span><em>CPU</em><b>37%</b></span>
        <i />
        <span><em>内存</em><b>62%</b></span>
        <i />
        <span><em>GPU</em><b>14%</b></span>
      </span>
    );
  }
  if (layout === 'block') {
    return (
      <span className="op-lthumb op-lthumb-block" aria-hidden="true">
        <span><em>CPU</em><b>37%</b></span>
        <span><em>内存</em><b>62%</b></span>
        <span><em>GPU</em><b>14%</b></span>
      </span>
    );
  }
  if (layout === 'stack') {
    return (
      <span className="op-lthumb op-lthumb-stack" aria-hidden="true">
        <span><em>CPU</em><b>37%</b></span>
        <span><em>内存</em><b>62%</b></span>
        <span><em>GPU</em><b>14%</b></span>
      </span>
    );
  }
  if (layout === 'osd') {
    return (
      <span className="op-lthumb op-lthumb-osd" aria-hidden="true">
        <span><em>CPU</em><b>37%</b></span>
        <span><em>内存</em><b>62%</b></span>
        <span><em>GPU</em><b>14%</b></span>
        <span><em>功率</em><b>31W</b></span>
      </span>
    );
  }
  if (layout === 'matrix') {
    return (
      <span className="op-lthumb op-lthumb-matrix" aria-hidden="true">
        <span><em>CPU</em><b>37</b></span>
        <span><em>内存</em><b>62</b></span>
        <span><em>GPU</em><b>14</b></span>
        <span><em>功率</em><b>31</b></span>
        <span><em>流量</em><b>2.3</b></span>
        <span><em>今日</em><b>15.8</b></span>
      </span>
    );
  }
  return (
    <span className="op-lthumb op-lthumb-gauge" aria-hidden="true">
      <span>
        <em>CPU</em>
        <b>37%</b>
        <svg viewBox="0 0 54 14" preserveAspectRatio="none"><polyline points="0,10 8,7 16,11 24,5 32,8 40,3 54,6" /></svg>
      </span>
      <span>
        <em>内存</em>
        <b>62%</b>
        <svg viewBox="0 0 54 14" preserveAspectRatio="none"><polyline points="0,8 10,10 20,6 30,9 40,4 54,7" /></svg>
      </span>
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* 卡片小标题                                                          */
/* ------------------------------------------------------------------ */

function SectionHead({
  icon,
  title,
  desc,
  aside,
}: {
  icon: React.ReactNode;
  title: string;
  desc: string;
  aside?: React.ReactNode;
}) {
  return (
    <header className="op-sec-head">
      <div className="op-sec-headline">
        <span className="op-sec-icon" aria-hidden="true">
          {icon}
        </span>
        <div className="op-sec-headtext">
          <h2 className="op-sec-title">{title}</h2>
          <p className="op-sec-desc">{desc}</p>
        </div>
      </div>
      {aside ? <div className="op-sec-aside">{aside}</div> : null}
    </header>
  );
}

/* ------------------------------------------------------------------ */
/* 主组件                                                               */
/* ------------------------------------------------------------------ */

export default function OverlayPage({ settings, onSettingsChanged, toast }: Props) {
  /* ----- 本地草稿 + 自动保存（按 160ms 合并，保存失败保留草稿可重试） ----- */
  const [local, setLocal] = React.useState<OverlaySettings>(settings.overlay);
  const localRef = React.useRef<OverlaySettings>(local);
  const settingsRef = React.useRef(settings);
  settingsRef.current = settings;
  const callbacksRef = React.useRef({ onSettingsChanged, toast });
  callbacksRef.current = { onSettingsChanged, toast };

  const [savePhase, setSavePhase] = React.useState<OverlaySavePhase>('idle');
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const mountedRef = React.useRef(false);
  const queueRef = React.useRef<OverlaySaveQueue | null>(null);
  if (!queueRef.current) {
    queueRef.current = createOverlaySaveQueue(
      (patch) => api.updateOverlay(patch),
      {
        onPhase: (phase, error) => {
          if (!mountedRef.current) return;
          setSaveError(error ?? null);
          setSavePhase(phase);
        },
        onSaved: (next) => {
          if (!mountedRef.current) return;
          localRef.current = next;
          setLocal(next);
          settingsRef.current = { ...settingsRef.current, overlay: next };
          callbacksRef.current.onSettingsChanged(settingsRef.current);
        },
        onDraft: (patch) => {
          if (!mountedRef.current) return;
          const next = { ...localRef.current, ...patch };
          localRef.current = next;
          setLocal(next);
        },
        onFailure: (message) => {
          if (mountedRef.current) callbacksRef.current.toast(`保存失败：${message}`, 'err');
        },
      },
    );
  }

  const edit = (updater: (prev: OverlaySettings) => Partial<OverlaySettings>): void => {
    const prev = localRef.current;
    const patch = updater(prev);
    if (!patch || Object.keys(patch).length === 0) return;
    const next = { ...prev, ...patch };
    localRef.current = next;
    setLocal(next);
    queueRef.current?.edit(patch);
  };

  const retrySave = (): void => {
    queueRef.current?.retry();
  };

  /* 外部 settings 变化（其它页面/主进程广播）时同步草稿。自己保存时引用相同，不会抖动。 */
  React.useEffect(() => {
    if (queueRef.current?.hasUnsaved()) return;
    if (localRef.current === settings.overlay) return;
    localRef.current = settings.overlay;
    setLocal(settings.overlay);
  }, [settings.overlay]);

  /* 主进程在拖动/缩放/任务栏拖移结束后会回写 settings 并广播 app:settings-changed；
     这里再直接订阅一次，保证即使父组件还没回填，本地草稿也能拿到新位置。 */
  React.useEffect(() => {
    let off: (() => void) | null = null;
    try {
      if (typeof api.onSettingsChanged === 'function') {
        off = api.onSettingsChanged((next) => {
          if (!mountedRef.current) return;
          const incoming = next?.overlay;
          if (!incoming) return;
          if (queueRef.current?.hasUnsaved()) return;
          if (localRef.current === incoming) return;
          localRef.current = incoming;
          setLocal(incoming);
        });
      }
    } catch {
      /* optional */
    }
    return () => {
      if (off) off();
    };
  }, []);

  React.useEffect(() => {
    mountedRef.current = true;
    queueRef.current?.start();
    return () => {
      mountedRef.current = false;
      queueRef.current?.dispose();
    };
  }, []);

  /* ----- 实时预览数据：getOverlayState 轮询 + 状态事件订阅 ----- */
  const [liveData, setLiveData] = React.useState<OverlayData | null>(null);
  const [liveStatus, setLiveStatus] = React.useState<OverlayStatus | null>(null);
  const [statusBusy, setStatusBusy] = React.useState(false);
  const [previewSource, setPreviewSource] = React.useState<'live' | 'normal' | 'high'>('live');
  const previewViewportRef = React.useRef<HTMLDivElement | null>(null);
  const [previewAvail, setPreviewAvail] = React.useState(0);

  React.useLayoutEffect(() => {
    const node = previewViewportRef.current;
    if (!node) return;
    const measure = (): void => {
      const width = Math.floor(node.clientWidth);
      setPreviewAvail((prev) => (prev === width ? prev : width));
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(measure);
      observer.observe(node);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  React.useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const st = await api.getOverlayState();
        if (!alive) return;
        setLiveData(st?.data ?? null);
        if (st?.status) setLiveStatus(st.status);
        try {
          const status = await api.getOverlayStatus?.();
          if (alive && status) setLiveStatus(status);
        } catch {
          /* 旧 preload 没有 getOverlayStatus：忽略 */
        }
      } catch {
        /* 实时数据拿不到 → 自动降级为明确标注的示例数据 */
      }
    };
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 2000);
    let offStatus = (): void => undefined;
    let offData = (): void => undefined;
    try {
      if (typeof api.onOverlayStatus === 'function') {
        offStatus = api.onOverlayStatus((s) => {
          if (alive && s) setLiveStatus(s);
        });
      }
    } catch {
      /* optional */
    }
    try {
      if (typeof api.onOverlayData === 'function') {
        offData = api.onOverlayData((d) => {
          if (alive) setLiveData(d);
        });
      }
    } catch {
      /* optional */
    }
    return () => {
      alive = false;
      window.clearInterval(timer);
      offStatus();
      offData();
    };
  }, []);

  const refreshStatus = async (): Promise<void> => {
    setStatusBusy(true);
    try {
      const st = await api.getOverlayStatus?.();
      if (st) setLiveStatus(st);
    } catch {
      /* 保留上一次已知状态 */
    } finally {
      setStatusBusy(false);
    }
  };

  /* ----- 派生值 ----- */
  const overlay = local;
  const colors = overlay.itemColors ?? {};
  const usage = overlay.usageColor;
  const hasLive = liveData !== null;
  const activeSource: 'live' | 'normal' | 'high' = previewSource === 'live' && !hasLive ? 'normal' : previewSource;
  const previewData: OverlayData =
    activeSource === 'live' ? (liveData as OverlayData) : activeSource === 'high' ? OVERLAY_DEMO_DATA_ALT : OVERLAY_DEMO_DATA;
  const isDemo = activeSource !== 'live';

  const layoutMeta = getOverlayLayoutMeta(resolveOverlayLayout(overlay.displayStyle, overlay.mode));
  const layoutConstraints = getOverlayLayoutConstraints(
    resolveOverlayLayout(overlay.displayStyle, overlay.mode),
    overlay.fontSize,
    overlay.items.length,
  );
  const autoWidth = Math.round(layoutConstraints.recommendedWidth || layoutConstraints.minWidth || 360);
  const autoHeight = Math.round(layoutConstraints.recommendedHeight || layoutConstraints.minHeight || 40);

  /* 只有主进程回报的 minSize 仍与当前布局/字号相符时，rect 才算是这份配置的实测尺寸；
     切换布局或字号后的短暂旧状态不能拿来做预览（回退到 hud 尺寸函数的推荐值）。 */
  const liveRectMatches =
    liveStatus?.minSize?.width === layoutConstraints.minWidth && liveStatus?.minSize?.height === layoutConstraints.minHeight;
  const minSizeNow =
    liveRectMatches && liveStatus?.minSize
      ? liveStatus.minSize
      : { width: layoutConstraints.minWidth, height: layoutConstraints.minHeight };
  const recommendedNow =
    liveRectMatches && liveStatus?.recommendedSize
      ? liveStatus.recommendedSize
      : { width: autoWidth, height: autoHeight };
  const contentNow = liveRectMatches ? (liveStatus?.contentSize ?? null) : null;
  const liveRect =
    liveStatus?.enabled && liveRectMatches && liveStatus.rect && liveStatus.rect.width > 0 && liveStatus.rect.height > 0
      ? liveStatus.rect
      : null;
  const embeddedSlotWidth =
    overlay.mode === 'taskbar' && liveStatus?.embedded && liveStatus.rect ? Math.round(liveStatus.rect.width) : null;
  const previewWidth =
    embeddedSlotWidth !== null && embeddedSlotWidth > 0
      ? embeddedSlotWidth
      : (overlay.width ?? (liveRect ? Math.round(liveRect.width) : overlay.mode === 'taskbar' ? Math.min(470, autoWidth) : autoWidth));
  const previewHeight = overlay.height ?? (liveRect ? Math.round(liveRect.height) : autoHeight);
  const previewScale = previewAvail > 0 && previewWidth > 0 ? Math.min(1, previewAvail / previewWidth) : 1;
  const widthSliderMin = Math.max(OVERLAY_WIDTH_MIN, Math.min(layoutConstraints.minWidth, OVERLAY_WIDTH_MAX));
  const widthSliderMax = Math.max(OVERLAY_WIDTH_MAX, Math.ceil(layoutConstraints.recommendedWidth));
  const heightSliderMin = Math.max(OVERLAY_HEIGHT_MIN, Math.min(layoutConstraints.minHeight, OVERLAY_HEIGHT_MAX));
  const heightSliderMax = Math.max(OVERLAY_HEIGHT_MAX, Math.ceil(layoutConstraints.recommendedHeight));

  const runtime = describeRuntime(overlay, liveStatus);
  const thresholdInvalid = usage.midThreshold >= usage.highThreshold;
  const zeroItems = overlay.items.length === 0;
  const isTaskbar = overlay.mode === 'taskbar';
  const lockDisabled = isTaskbar;
  const isAutoSize = overlay.width === null && overlay.height === null;

  const styleLabel = overlay.style === 'glass' ? '玻璃' : overlay.style === 'solid' ? '纯色' : '描边';
  const scaleFactor = liveStatus?.scaleFactor ?? 1;
  const interaction = liveStatus?.interaction ?? 'idle';
  const taskbarPosition: OverlayTaskbarPosition = overlay.taskbarPosition ?? 'auto';
  const taskbarRatio = clamp(Number(overlay.taskbarRatio ?? 0.5), 0, 1);
  const taskbarOffset = Math.round(Number(overlay.taskbarOffset ?? 0));
  const taskbarReason = liveStatus?.taskbarReasonCode ?? liveStatus?.reasonCode ?? null;

  const rect = liveRect;
  const factSize = rect ? `${Math.round(rect.width)} × ${Math.round(rect.height)}` : `${Math.round(previewWidth)} × ${Math.round(previewHeight)}`;
  const factPos = rect ? `${Math.round(rect.x)}, ${Math.round(rect.y)}` : overlay.x === null || overlay.y === null ? '默认位置' : `${overlay.x}, ${overlay.y}`;

  const jumpTo = (id: string): void => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  /* ----- 修改处理 ----- */
  const setEnabled = (v: boolean): void => edit(() => ({ enabled: v }));
  const setMode = (mode: OverlaySettings['mode']): void => edit(() => ({ mode }));
  const setDisplayStyle = (displayStyle: OverlayDisplayStyle): void => edit(() => ({ displayStyle }));
  const setStyle = (style: OverlaySettings['style']): void => edit(() => ({ style }));
  const setColor = (color: string): void => edit(() => ({ color }));
  const setBgColor = (bgColor: string): void => edit(() => ({ bgColor }));
  const setBgOpacity = (bgOpacity: number): void => edit(() => ({ bgOpacity: clamp(Math.round(bgOpacity), 0, 100) }));
  const setFontSize = (fontSize: number): void => edit(() => ({ fontSize: clamp(Math.round(fontSize), 8, 30) }));
  const setWidth = (width: number): void => edit(() => ({ width: clamp(Math.round(width), widthSliderMin, widthSliderMax) }));
  const setHeight = (height: number): void => edit(() => ({ height: clamp(Math.round(height), heightSliderMin, heightSliderMax) }));

  const toggleItem = (key: OverlayItemKey): void =>
    edit((prev) => ({
      items: prev.items.includes(key) ? prev.items.filter((x) => x !== key) : [...prev.items, key],
    }));

  const selectAllItems = (): void => edit(() => ({ items: OVERLAY_ITEMS.map((i) => i.key) }));

  const setItemColor = (key: OverlayItemKey, color: string): void =>
    edit((prev) => ({ itemColors: { ...(prev.itemColors ?? {}), [key]: color } }));

  const clearItemColor = (key: OverlayItemKey): void =>
    edit((prev) => {
      const next = { ...(prev.itemColors ?? {}) };
      delete next[key];
      return { itemColors: next };
    });

  const patchUsage = (patch: Partial<OverlayUsageColor>): void =>
    edit((prev) => ({ usageColor: { ...prev.usageColor, ...patch } }));

  const applyUsagePreset = (p: (typeof USAGE_COLOR_PRESETS)[number]): void =>
    patchUsage({ low: p.low, mid: p.mid, high: p.high });

  const resetPosition = (): void => edit(() => ({ x: null, y: null }));
  const toggleLocked = (v: boolean): void => edit(() => ({ locked: v }));
  const resetSize = (): void => edit(() => ({ width: null, height: null }));
  const applyRecommendedSize = (): void => edit(() => ({ width: recommendedNow.width, height: recommendedNow.height }));
  const applyHudPreset = (p: HudPreset): void => edit(() => ({ ...p.patch }));

  const setTaskbarPosition = (taskbarPosition: OverlayTaskbarPosition): void => edit(() => ({ taskbarPosition }));
  const setTaskbarRatio = (v: number): void => edit(() => ({ taskbarPosition: 'custom', taskbarRatio: clamp(v, 0, 1) }));
  const setTaskbarOffset = (v: number): void =>
    edit(() => ({ taskbarPosition: 'custom', taskbarOffset: clamp(Math.round(v), -2000, 2000) }));

  /* ----- 渲染 ----- */
  const saveText =
    savePhase === 'saving'
      ? '正在保存…'
      : savePhase === 'saved'
        ? '已保存'
        : savePhase === 'error'
          ? '保存失败'
          : '更改自动保存';

  return (
    <div className="op-page" data-testid="overlay-page">
      {/* ============================ 顶栏 ============================ */}
      <header className="op-masthead">
        <div className="op-masthead-left">
          <span className="op-masthead-mark" aria-hidden="true">
            <SlidersHorizontal size={18} />
          </span>
          <div className="op-masthead-text">
            <div className="op-masthead-titlerow">
              <h1 className="op-masthead-title">悬浮窗编辑台</h1>
              <span className="op-masthead-tag">OVERLAY STUDIO</span>
            </div>
            <p className="op-masthead-sub">
              首屏即可看到外观预览。选布局、挑 HUD 风格、微调配色——所有修改即时保存并应用到悬浮窗。
            </p>
          </div>
        </div>
        <div className="op-masthead-actions">
          <span
            className={`op-save-chip op-save-${savePhase}`}
            data-testid="overlay-save-state"
            data-state={savePhase}
            role="status"
          >
            {savePhase === 'saving' ? <span className="op-spin" aria-hidden="true" /> : savePhase === 'saved' ? <Check size={13} /> : null}
            {saveText}
          </span>
          <span className="op-enable-box">
            <span className="op-enable-label">启用悬浮窗</span>
            <span data-testid="overlay-enabled-toggle" data-checked={overlay.enabled}>
              <Toggle checked={overlay.enabled} onChange={setEnabled} />
            </span>
          </span>
        </div>
      </header>

      {/* ============================ 快速定位 ============================ */}
      <nav className="op-quicknav" aria-label="悬浮窗设置分区">
        <span className="op-quicknav-label">
          <Layers size={12} /> 快速定位
        </span>
        <button type="button" onClick={() => jumpTo('op-sec-layout')}>布局与质感</button>
        <button type="button" onClick={() => jumpTo('op-sec-presets')}>HUD 风格预设</button>
        <button type="button" onClick={() => jumpTo('op-sec-items')}>显示内容</button>
        <button type="button" onClick={() => jumpTo('op-sec-colors')}>配色与质感</button>
        <button type="button" onClick={() => jumpTo('op-sec-usage')}>占用率变色</button>
        <button type="button" onClick={() => jumpTo('op-sec-size')}>字号与尺寸</button>
        <button type="button" onClick={() => jumpTo('op-sec-position')}>位置与任务栏</button>
      </nav>

      <div className="op-workbench">
        {/* ============================ 左列：预览 + 六布局 ============================ */}
        <aside className="op-preview-col" aria-label="预览与布局">
          <section className="op-preview-card" aria-label="悬浮窗外观预览">
            <div className="op-preview-head">
              <div className="op-preview-heading">
                <span className="op-eyebrow">LIVE CANVAS</span>
                <h2 className="op-preview-title">外观预览</h2>
              </div>
              <div className="op-source-tabs" role="tablist" aria-label="预览数据源">
                {hasLive && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeSource === 'live'}
                    className={`op-source-tab ${activeSource === 'live' ? 'is-active' : ''}`}
                    data-testid="overlay-preview-source-live"
                    onClick={() => setPreviewSource('live')}
                  >
                    <Activity size={12} /> 实时
                  </button>
                )}
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeSource === 'normal'}
                  className={`op-source-tab ${activeSource === 'normal' ? 'is-active' : ''}`}
                  data-testid="overlay-preview-source-normal"
                  onClick={() => setPreviewSource('normal')}
                >
                  常态示例
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeSource === 'high'}
                  className={`op-source-tab ${activeSource === 'high' ? 'is-active' : ''}`}
                  data-testid="overlay-preview-source-high"
                  onClick={() => setPreviewSource('high')}
                >
                  高占用示例
                </button>
              </div>
            </div>

            <div className="op-mode-row" role="radiogroup" aria-label="悬浮窗放置方式">
              <button
                type="button"
                role="radio"
                aria-checked={overlay.mode === 'float'}
                className={`op-mode-card ${overlay.mode === 'float' ? 'is-active' : ''}`}
                data-testid="overlay-mode-float"
                onClick={() => setMode('float')}
              >
                <Monitor size={15} />
                <span>
                  <strong>桌面悬浮</strong>
                  <small>可拖动 · 可缩放</small>
                </span>
                <span className="op-radio-mark" aria-hidden="true">{overlay.mode === 'float' ? <Check size={11} /> : null}</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={overlay.mode === 'taskbar'}
                className={`op-mode-card ${overlay.mode === 'taskbar' ? 'is-active' : ''}`}
                data-testid="overlay-mode-taskbar"
                onClick={() => setMode('taskbar')}
              >
                <SlidersHorizontal size={15} />
                <span>
                  <strong>任务栏内</strong>
                  <small>嵌入任务栏 · 默认点击穿透</small>
                </span>
                <span className="op-radio-mark" aria-hidden="true">{overlay.mode === 'taskbar' ? <Check size={11} /> : null}</span>
              </button>
            </div>

            <div className="op-stage" data-testid="overlay-preview">
              <div className="op-stage-chrome" aria-hidden="true">
                <span className="op-stage-dots"><i /><i /><i /></span>
                <span className="op-stage-label">
                  窗口预览 · {isTaskbar ? '任务栏双排' : layoutMeta?.label || '单行仪表条'} · {styleLabel}
                </span>
              </div>
              <div className="op-stage-glow" aria-hidden="true" />
              <div
                className="op-preview-viewport"
                data-testid="overlay-preview-viewport"
                data-preview-scale={previewScale.toFixed(3)}
                data-preview-width={previewWidth}
                data-preview-height={previewHeight}
                ref={previewViewportRef}
              >
                <div
                  className="op-preview-slot"
                  style={{ width: `${Math.ceil(previewWidth * previewScale)}px`, height: `${Math.ceil(previewHeight * previewScale)}px` }}
                >
                  <div
                    className="op-preview-bounds"
                    data-testid="overlay-preview-widget"
                    style={{ width: `${previewWidth}px`, height: `${previewHeight}px`, transform: `scale(${previewScale})` }}
                  >
                    <OverlayWidget config={overlay} data={previewData} fill className="op-preview-widget" />
                  </div>
                </div>
              </div>
              <div
                className={`op-source-badge ${isDemo ? 'is-demo' : 'is-live'}`}
                data-testid="overlay-preview-source"
                data-source={isDemo ? 'demo' : 'live'}
                role="status"
              >
                {isDemo ? <Info size={12} /> : <CircleDot size={12} />}
                {isDemo ? '示例数据 · 非真实采集' : '本机数据'}
              </div>
              {isDemo ? (
                <div className="op-stage-note">当前显示的是示例数据，仅用于预览外观，不代表本机实时状态。</div>
              ) : (
                <div className="op-stage-note is-live-note">数据直接来自本机，约每秒刷新一次。</div>
              )}
            </div>

            <div
              className={`op-runtime op-runtime-${runtime.tone}`}
              data-testid="overlay-taskbar-status"
              data-state={runtime.state}
              data-tone={runtime.tone}
              role="status"
            >
              <span className="op-runtime-signal" aria-hidden="true"><CircleDot size={15} /></span>
              <div className="op-runtime-text">
                <div className="op-runtime-title">{runtime.title}</div>
                <div className="op-runtime-detail">{runtime.detail}</div>
              </div>
              <div className="op-runtime-meta">
                {interaction !== 'idle' ? (
                  <span className="op-runtime-flag" data-testid="overlay-interaction-state" data-interaction={interaction}>
                    {INTERACTION_TEXT[interaction] || interaction}
                  </span>
                ) : null}
                {liveStatus?.fallback ? <span className="op-runtime-flag">已回退桌面</span> : null}
                {taskbarReason ? (
                  <code className="op-reason-code" data-testid="overlay-reason-code">{taskbarReason}</code>
                ) : null}
                <button
                  type="button"
                  className="op-text-btn"
                  data-testid="overlay-status-refresh"
                  onClick={() => void refreshStatus()}
                  disabled={statusBusy}
                >
                  <RefreshCw size={12} className={statusBusy ? 'op-spin-icon' : undefined} /> 重新检测
                </button>
              </div>
            </div>

            <div className="op-factgrid" aria-label="当前外观与实测状态">
              <div className="op-fact">
                <span className="op-fact-label">当前布局</span>
                <strong className="op-fact-value" data-testid="overlay-fact-layout">{isTaskbar ? '任务栏双排' : layoutMeta?.label || overlay.displayStyle}</strong>
              </div>
              <div className="op-fact">
                <span className="op-fact-label">实际尺寸 (DIP)</span>
                <strong className="op-fact-value" data-testid="overlay-fact-size">{factSize}</strong>
              </div>
              <div className="op-fact">
                <span className="op-fact-label">实际位置 (DIP)</span>
                <strong className="op-fact-value" data-testid="overlay-fact-position">{factPos}</strong>
              </div>
              <div className="op-fact">
                <span className="op-fact-label">缩放 / 交互</span>
                <strong className="op-fact-value" data-testid="overlay-fact-scale">{scaleFactor.toFixed(2)}× · {INTERACTION_TEXT[interaction] || interaction}</strong>
              </div>
            </div>

            <div className="op-entrystrip">
              <span className="op-entrystrip-label">位置和尺寸入口</span>
              <div className="op-entrygrid">
                <button type="button" className="op-entrybtn" data-testid="overlay-entry-size" onClick={() => jumpTo('op-sec-size')}>
                  <span className="op-entryico" aria-hidden="true"><Ruler size={15} /></span>
                  <span className="op-entrytext">
                    <strong>字号与尺寸</strong>
                    <small>{isAutoSize ? '当前：自动尺寸' : `当前：${overlay.width ?? '自动'} × ${overlay.height ?? '自动'}`} · 去调整</small>
                  </span>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
                <button type="button" className="op-entrybtn" data-testid="overlay-entry-position" onClick={() => jumpTo('op-sec-position')}>
                  <span className="op-entryico" aria-hidden="true"><Move size={15} /></span>
                  <span className="op-entrytext">
                    <strong>位置与锁定</strong>
                    <small>{isTaskbar ? '任务栏位置' : '桌面拖动位置'} · 去调整</small>
                  </span>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
              </div>
            </div>
          </section>

          <section className="op-layout-deck" id="op-sec-layout">
            <header className="op-layout-head">
              <div>
                <span className="op-eyebrow">LAYOUTS</span>
                <h2 className="op-layout-title">布局与质感</h2>
              </div>
              <span className="op-count-badge">6 种布局</span>
            </header>
            <div className="op-layout-grid" role="radiogroup" aria-label="六种悬浮窗布局">
              {OVERLAY_LAYOUTS.map((opt) => {
                const active = overlay.displayStyle === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={`${opt.label}布局：${opt.hint}`}
                    className={`op-layout-tile ${active ? 'is-active' : ''}`}
                    data-testid={`overlay-layout-${opt.id}`}
                    data-layout={opt.id}
                    onClick={() => setDisplayStyle(opt.id as OverlayDisplayStyle)}
                  >
                    <span className="op-layout-thumb"><LayoutThumb layout={opt.id as OverlayDisplayStyle} /></span>
                    <span className="op-layout-name">{opt.label}</span>
                    <span className="op-layout-hint">{opt.hint}</span>
                    <span className="op-radio-mark" aria-hidden="true">{active ? <Check size={11} /> : null}</span>
                  </button>
                );
              })}
            </div>
            {isTaskbar ? (
              <div className="op-layout-note">
                <Info size={12} /> 任务栏内模式自动使用「任务栏双排」布局，以上布局样式在切回桌面悬浮后生效。
              </div>
            ) : null}
          </section>
        </aside>

        {/* ============================ 右列：编辑区 ============================ */}
        <main className="op-edit-col">
          {/* ----- 01 HUD 风格预设 ----- */}
          <section className="op-card" id="op-sec-presets">
            <SectionHead
              icon={<Sparkles size={16} />}
              title="HUD 风格预设"
              desc="多套成熟游戏 HUD 皮肤，一键成套应用。只改外观，不动你勾选的指标。"
              aside={<span className="op-count-badge">一键换装</span>}
            />
            <div className="op-preset-grid">
              {HUD_PRESETS.map((p) => {
                const active = isPresetActive(overlay, p);
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`op-preset ${active ? 'is-active' : ''}`}
                    data-testid={`overlay-preset-${p.id}`}
                    data-preset={p.id}
                    aria-pressed={active}
                    title={`${p.name}：${p.note}`}
                    onClick={() => applyHudPreset(p)}
                  >
                    <span className="op-preset-swatch" aria-hidden="true">
                      <i style={{ background: p.swatch[0] }} />
                      <i style={{ background: p.swatch[1] }} />
                      <i style={{ background: p.swatch[2] }} />
                    </span>
                    <span className="op-preset-copy">
                      <strong className="op-preset-name">{p.name}</strong>
                      <small className="op-preset-note">{p.note}</small>
                    </span>
                    <span className="op-preset-check" aria-hidden="true">{active ? <Check size={12} /> : null}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* ----- 02 显示内容 ----- */}
          <section className="op-card" id="op-sec-items" data-testid="overlay-items-section">
            <SectionHead
              icon={<Gauge size={16} />}
              title="显示内容"
              desc="七项指标同一屏常驻：不分页、不轮播，无数据时也保留占位。勾选几项就同时显示几项。"
              aside={<span className="op-count-badge" data-testid="overlay-items-count">{overlay.items.length} / 7 常驻</span>}
            />
            <div className="op-items-grid" data-testid="overlay-items">
              {OVERLAY_ITEMS.map((item) => {
                const checked = overlay.items.includes(item.key);
                return (
                  <label key={item.key} className={`op-item-check ${checked ? 'is-checked' : ''}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleItem(item.key)}
                      data-testid={`overlay-item-${item.key}`}
                    />
                    <span className="op-item-box" aria-hidden="true">{checked ? <Check size={12} /> : null}</span>
                    <span className="op-item-text">{item.label}</span>
                  </label>
                );
              })}
            </div>
            <div className="op-items-foot">
              <button type="button" className="op-text-btn" onClick={selectAllItems}>全选 7 项</button>
              <span className="op-hint">默认 7 项全选，七项同时常驻同屏；无数据时各项仍显示占位，不消失。</span>
            </div>
            {zeroItems ? (
              <div className="op-inline-alert" data-testid="overlay-items-empty-warning">
                <Info size={13} /> 尚未选择显示内容，悬浮窗现在只显示占位提示。
              </div>
            ) : null}
          </section>

          {/* ----- 03 配色与质感 ----- */}
          <section className="op-card" id="op-sec-colors">
            <SectionHead
              icon={<Palette size={16} />}
              title="配色与质感"
              desc="表面质感、主题色、背景与逐项文字颜色。全部自定义项都保留。"
            />
            <div className="op-card-body">
              <div className="op-field-row">
                <div className="op-field-copy">
                  <div className="op-field-title">表面质感</div>
                  <div className="op-field-desc">玻璃带模糊底、纯色更利落、描边更轻盈。</div>
                </div>
                <div data-testid="overlay-style-control">
                  <Segmented
                    value={overlay.style}
                    options={[
                      { value: 'glass', label: '玻璃' },
                      { value: 'solid', label: '纯色' },
                      { value: 'outline', label: '描边' },
                    ]}
                    onChange={setStyle}
                    size="sm"
                  />
                </div>
              </div>

              <div className="op-field-row">
                <div className="op-field-copy">
                  <div className="op-field-title">主题色（强调色）</div>
                  <div className="op-field-desc">用于悬浮窗的描边与高光。点选预设，或用右侧自定义取色。</div>
                </div>
                <div className="op-color-row" data-testid="overlay-color-presets">
                  {OVERLAY_COLOR_PRESETS.map((c, i) => {
                    const active = isSameColor(overlay.color, c.color);
                    return (
                      <button
                        key={c.color}
                        type="button"
                        className={`op-swatch ${active ? 'is-active' : ''}`}
                        style={{ background: c.color }}
                        title={c.name}
                        aria-label={`${c.name} ${c.color}`}
                        aria-pressed={active}
                        data-testid={`overlay-color-preset-${i}`}
                        onClick={() => setColor(c.color)}
                      >
                        {active ? <Check size={13} /> : null}
                      </button>
                    );
                  })}
                  <label className="op-color-custom">
                    <span>自定义</span>
                    <input
                      type="color"
                      value={overlay.color}
                      aria-label="自定义主题色"
                      data-testid="overlay-color-custom"
                      onChange={(e) => setColor(e.target.value)}
                    />
                    <code>{overlay.color}</code>
                  </label>
                </div>
              </div>

              <div className="op-two-col">
                <div className="op-subblock">
                  <div className="op-subtitle">背景</div>
                  <div className="op-field-row is-tight">
                    <div className="op-field-copy">
                      <div className="op-field-title">背景颜色</div>
                    </div>
                    <label className="op-color-custom">
                      <input
                        type="color"
                        value={overlay.bgColor}
                        aria-label="背景颜色"
                        data-testid="overlay-bg-color-input"
                        onChange={(e) => setBgColor(e.target.value)}
                      />
                      <code>{overlay.bgColor}</code>
                    </label>
                  </div>
                  <div className="op-slider-field">
                    <div className="op-slider-head">
                      <span className="op-field-title">背景透明度</span>
                      <span className="op-value-pill" data-testid="overlay-bg-opacity-value">{overlay.bgOpacity}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={overlay.bgOpacity}
                      aria-label="背景透明度 0 到 100"
                      data-testid="overlay-bg-opacity"
                      onChange={(e) => setBgOpacity(Number(e.target.value))}
                    />
                    <div className="op-slider-scale"><span>0% 完全透明</span><span>100% 不透明</span></div>
                  </div>
                </div>

                <div className="op-subblock">
                  <div className="op-subtitle">逐项文字颜色</div>
                  <div className="op-field-desc">为每个显示项单独设置文字颜色；未设置时跟随主题。</div>
                  <div className="op-item-colors">
                    {OVERLAY_ITEMS.map((item) => (
                      <div className="op-item-color-row" key={item.key}>
                        <span className="op-item-color-name">{item.short}</span>
                        <input
                          type="color"
                          value={colors[item.key] ?? '#ffffff'}
                          aria-label={`${item.label}文字颜色`}
                          data-testid={`overlay-item-color-${item.key}`}
                          onChange={(e) => setItemColor(item.key, e.target.value)}
                        />
                        <button
                          type="button"
                          className="op-link-btn"
                          disabled={!colors[item.key]}
                          onClick={() => clearItemColor(item.key)}
                          title="恢复为默认颜色"
                          data-testid={`overlay-item-color-reset-${item.key}`}
                        >
                          {colors[item.key] ? '恢复默认' : '跟随主题'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* ----- 04 占用率变色 ----- */}
          <section className="op-card" id="op-sec-usage" data-testid="overlay-usage-section">
            <SectionHead
              icon={<Activity size={16} />}
              title="占用率变色"
              desc="CPU / 内存 / GPU 按占用率自动换色：达到中阈用中色，达到高阈用高色，优先于逐项颜色。"
              aside={
                <span className="op-switch-line" data-testid="overlay-usage-color-toggle">
                  <span className="op-switch-label">启用</span>
                  <Toggle checked={usage.enabled} onChange={(v) => patchUsage({ enabled: v })} />
                </span>
              }
            />
            <div className={`op-card-body ${usage.enabled ? '' : 'op-disabled-zone'}`}>
              <div className="op-usage-grid">
                <div className="op-subblock">
                  <div className="op-subtitle">一键预设</div>
                  <div className="op-usage-presets">
                    {USAGE_COLOR_PRESETS.map((p, i) => {
                      const active = isUsagePresetActive(usage, p);
                      return (
                        <button
                          key={p.name}
                          type="button"
                          className={`op-usage-preset ${active ? 'is-active' : ''}`}
                          onClick={() => applyUsagePreset(p)}
                          title={`${p.name}：低 ${p.low} / 中 ${p.mid} / 高 ${p.high}`}
                          aria-pressed={active}
                          data-testid={`overlay-usage-preset-${i}`}
                          data-preset={p.name}
                        >
                          <span className="op-usage-dots" aria-hidden="true">
                            <i style={{ background: p.low }} />
                            <i style={{ background: p.mid }} />
                            <i style={{ background: p.high }} />
                          </span>
                          {p.name}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="op-subblock">
                  <div className="op-subtitle">三档颜色与阈值</div>
                  <div className="op-usage-controls">
                    <label className="op-mini-color">
                      <span className="op-dot" style={{ background: usage.low }} />
                      低
                      <input type="color" value={usage.low} aria-label="低占用颜色" data-testid="overlay-usage-low-color"
                        onChange={(e) => patchUsage({ low: e.target.value })} />
                    </label>
                    <label className="op-mini-color">
                      <span className="op-dot" style={{ background: usage.mid }} />
                      中
                      <input type="color" value={usage.mid} aria-label="中占用颜色" data-testid="overlay-usage-mid-color"
                        onChange={(e) => patchUsage({ mid: e.target.value })} />
                    </label>
                    <label className="op-mini-color">
                      <span className="op-dot" style={{ background: usage.high }} />
                      高
                      <input type="color" value={usage.high} aria-label="高占用颜色" data-testid="overlay-usage-high-color"
                        onChange={(e) => patchUsage({ high: e.target.value })} />
                    </label>
                    <span className="op-threshold-label">中阈</span>
                    <input
                      type="number"
                      className={`op-number-input ${thresholdInvalid ? 'is-invalid' : ''}`}
                      min={1}
                      max={99}
                      value={usage.midThreshold}
                      aria-label="中阈值百分比"
                      data-testid="overlay-usage-mid-threshold"
                      aria-invalid={thresholdInvalid}
                      onChange={(e) => patchUsage({ midThreshold: Number(e.target.value) })}
                    />
                    <span className="op-threshold-unit">%</span>
                    <span className="op-threshold-label">高阈</span>
                    <input
                      type="number"
                      className={`op-number-input ${thresholdInvalid ? 'is-invalid' : ''}`}
                      min={2}
                      max={100}
                      value={usage.highThreshold}
                      aria-label="高阈值百分比"
                      data-testid="overlay-usage-high-threshold"
                      aria-invalid={thresholdInvalid}
                      onChange={(e) => patchUsage({ highThreshold: Number(e.target.value) })}
                    />
                    <span className="op-threshold-unit">%</span>
                  </div>
                  <div className="op-usage-bar" aria-hidden="true">
                    <span style={{ width: `${clamp(usage.midThreshold, 1, 99)}%`, background: usage.low }}>
                      <b>低</b> &lt;{usage.midThreshold}%
                    </span>
                    <span style={{ width: `${clamp(usage.highThreshold - usage.midThreshold, 1, 99)}%`, background: usage.mid }}>
                      <b>中</b> {usage.midThreshold}–{usage.highThreshold}%
                    </span>
                    <span style={{ width: `${clamp(100 - usage.highThreshold, 1, 99)}%`, background: usage.high }}>
                      <b>高</b> ≥{usage.highThreshold}%
                    </span>
                  </div>
                  {thresholdInvalid ? (
                    <div className="op-inline-alert is-error" data-testid="overlay-usage-threshold-error" role="alert">
                      <Info size={13} /> 阈值顺序有误：中阈值必须小于高阈值（当前 {usage.midThreshold}% / {usage.highThreshold}%）。
                    </div>
                  ) : (
                    <div className="op-hint">拖到阈值即变色；阈值按 0–100 的百分比填写，中阈需小于高阈。</div>
                  )}
                </div>
              </div>
              {!usage.enabled ? <div className="op-disabled-note">占用率变色当前已关闭，以上颜色与阈值仍会保存，打开后立即生效。</div> : null}
            </div>
          </section>

          {/* ----- 05 字号与尺寸 ----- */}
          <section className="op-card" id="op-sec-size">
            <SectionHead
              icon={<Ruler size={16} />}
              title="字号与尺寸"
              desc="字体大小与背景宽高独立设置；留「自动」时按显示内容与布局计算。"
              aside={
                <button
                  type="button"
                  className="op-ghost-btn"
                  data-testid="overlay-reset-size"
                  onClick={resetSize}
                  title="自动尺寸重置：宽、高都回到自动"
                >
                  <RotateCcw size={13} /> 恢复自动尺寸
                </button>
              }
            />
            <div className="op-card-body">
              <div className="op-two-col">
                <div className="op-subblock">
                  <div className="op-slider-head">
                    <span className="op-subtitle"><Type size={14} /> 字体大小</span>
                    <span className="op-value-pill" data-testid="overlay-font-size-value">{overlay.fontSize}px</span>
                  </div>
                  <input
                    type="range"
                    min={8}
                    max={30}
                    step={1}
                    value={overlay.fontSize}
                    aria-label="字体大小 8 到 30 像素"
                    data-testid="overlay-font-size"
                    onChange={(e) => setFontSize(Number(e.target.value))}
                  />
                  <div className="op-slider-scale"><span>8px</span><span>30px</span></div>
                </div>

                <div className="op-subblock">
                  <div className="op-subtitle"><Maximize2 size={14} /> 背景大小</div>
                  <div className="op-size-row">
                    <span className="op-size-name">宽</span>
                    <input
                      type="range"
                      min={widthSliderMin}
                      max={widthSliderMax}
                      step={4}
                      value={overlay.width ?? autoWidth}
                      aria-label={`背景宽度 ${widthSliderMin} 到 ${widthSliderMax} 像素，当前布局推荐 ${autoWidth} 像素`}
                      data-testid="overlay-width"
                      onChange={(e) => setWidth(Number(e.target.value))}
                    />
                    <span className="op-size-value" data-testid="overlay-width-value">
                      {overlay.width === null ? `自动 · 约 ${autoWidth}px` : `${overlay.width}px`}
                    </span>
                    <button
                      type="button"
                      className={`op-mini-btn ${overlay.width === null ? 'is-current' : ''}`}
                      onClick={() => edit(() => ({ width: null }))}
                      data-testid="overlay-width-auto"
                    >
                      自动
                    </button>
                  </div>
                  <div className="op-size-row">
                    <span className="op-size-name">高</span>
                    <input
                      type="range"
                      min={heightSliderMin}
                      max={heightSliderMax}
                      step={2}
                      value={overlay.height ?? autoHeight}
                      aria-label={`背景高度 ${heightSliderMin} 到 ${heightSliderMax} 像素，当前布局推荐 ${autoHeight} 像素`}
                      data-testid="overlay-height"
                      onChange={(e) => setHeight(Number(e.target.value))}
                    />
                    <span className="op-size-value" data-testid="overlay-height-value">
                      {overlay.height === null ? `自动 · 约 ${autoHeight}px` : `${overlay.height}px`}
                    </span>
                    <button
                      type="button"
                      className={`op-mini-btn ${overlay.height === null ? 'is-current' : ''}`}
                      onClick={() => edit(() => ({ height: null }))}
                      data-testid="overlay-height-auto"
                    >
                      自动
                    </button>
                  </div>
                  <div className="op-size-actions">
                    <span className={`op-size-state ${isAutoSize ? 'is-auto' : ''}`} data-testid="overlay-size-auto-state">
                      {isAutoSize ? '当前：自动尺寸' : '当前：固定尺寸'}
                    </span>
                    <button
                      type="button"
                      className="op-text-btn"
                      data-testid="overlay-apply-recommended-size"
                      onClick={applyRecommendedSize}
                    >
                      应用推荐尺寸 {recommendedNow.width} × {recommendedNow.height}
                    </button>
                  </div>
                </div>
              </div>
              <div className="op-status-line" data-testid="overlay-status-metrics">
                <span>实测内容 <b data-testid="overlay-status-content-size">{contentNow ? `${Math.round(contentNow.width)} × ${Math.round(contentNow.height)}` : '—'}</b></span>
                <span>最小 <b data-testid="overlay-status-min-size">{Math.round(minSizeNow.width)} × {Math.round(minSizeNow.height)}</b></span>
                <span>推荐 <b data-testid="overlay-status-recommended-size">{Math.round(recommendedNow.width)} × {Math.round(recommendedNow.height)}</b></span>
                <span>DPI <b>{scaleFactor.toFixed(2)}×</b></span>
                <span>自动尺寸 <b>{liveStatus?.autoSize === undefined ? (isAutoSize ? '是' : '否') : liveStatus.autoSize ? '是' : '否'}</b></span>
              </div>
              <div className="op-hint">
                宽 {widthSliderMin}–{widthSliderMax}px，高 {heightSliderMin}–{heightSliderMax}px（上下限随当前布局、字号与显示项数动态计算）；点「自动」或「恢复自动尺寸」把宽高都交回自动计算，双击悬浮窗也可恢复自动。
              </div>
            </div>
          </section>

          {/* ----- 06 位置与任务栏 ----- */}
          <section className="op-card" id="op-sec-position">
            <SectionHead
              icon={overlay.locked ? <Lock size={16} /> : <LockOpen size={16} />}
              title="位置与任务栏"
              desc="桌面悬浮可直接拖动；任务栏模式可设自动 / 左 / 右，或用滑杆自定义位置。"
              aside={
                <span className="op-switch-line">
                  <span className="op-switch-label">锁定位置</span>
                  <span data-testid="overlay-lock-toggle" data-checked={overlay.locked}>
                    <Toggle checked={overlay.locked} onChange={toggleLocked} disabled={lockDisabled} />
                  </span>
                </span>
              }
            />
            <div className="op-card-body">
              <div className="op-drag-hint" data-testid="overlay-drag-hint">
                <span className="op-drag-hint-icon" aria-hidden="true"><Move size={15} /></span>
                <span>
                  {isTaskbar ? '任务栏默认放行左键和右键。解锁后可在下方临时开启拖动。' : '解锁后拖动内容可移动，拖动边缘或四角可缩放，双击恢复自动尺寸。锁定后点击会穿透到下方应用。'}
                </span>
              </div>

              <div className="op-position-row">
                <div className="op-position-facts">
                  <span className="op-position-ico" aria-hidden="true"><SlidersHorizontal size={14} /></span>
                  {overlay.x === null || overlay.y === null ? (
                    <span>当前位置：<b>默认位置</b>（主屏右下角，留 12px）</span>
                  ) : (
                    <span>当前位置：<b>x {overlay.x} · y {overlay.y}</b></span>
                  )}
                  {rect ? (
                    <span className="op-position-note">实测 {Math.round(rect.width)} × {Math.round(rect.height)} @ {Math.round(rect.x)}, {Math.round(rect.y)} · DPI {scaleFactor.toFixed(2)}×</span>
                  ) : null}
                  {isTaskbar ? <span className="op-position-note">任务栏内模式由任务栏管理位置。</span> : null}
                </div>
                <div className="op-position-actions">
                  <button
                    type="button"
                    className="op-ghost-btn"
                    data-testid="overlay-reset-position"
                    onClick={resetPosition}
                    disabled={isTaskbar}
                  >
                    <RotateCcw size={13} /> 恢复默认位置
                  </button>
                </div>
              </div>

              <div className="op-subblock-divider"><span>任务栏位置</span><i /></div>
              <div className="op-taskbar-box" data-testid="overlay-taskbar-position">
                {isTaskbar && <div className="op-slider-head">
                  <span className="op-hint">拖动结束或 15 秒后自动恢复点击穿透</span>
                  <button type="button" className="op-taskbar-choice" disabled={overlay.locked || !liveStatus?.embedded}
                    onClick={async () => {
                      const ok = await api.allowTaskbarDrag().catch(() => false);
                      toast(ok ? '请在 15 秒内左右拖动任务栏信息栏' : '请确认信息栏已嵌入任务栏并解锁', ok ? 'info' : 'err');
                    }}>{overlay.locked ? '位置已锁定' : '临时开启拖动'}</button>
                </div>}
                <div className="op-taskbar-choices" role="radiogroup" aria-label="任务栏位置">
                  {([
                    ['auto', '自动', '找最合适空位'],
                    ['left', '靠左', '最左可用空位'],
                    ['right', '靠右', '最右可用空位'],
                    ['custom', '自定义', '滑杆 + 偏移'],
                  ] as [OverlayTaskbarPosition, string, string][]).map(([value, label, sub]) => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={taskbarPosition === value}
                      className={`op-taskbar-choice ${taskbarPosition === value ? 'is-active' : ''}`}
                      data-testid={`overlay-taskbar-position-${value}`}
                      data-position={value}
                      onClick={() => setTaskbarPosition(value)}
                    >
                      <strong>{label}</strong>
                      <small>{sub}</small>
                    </button>
                  ))}
                </div>

                <div className={`op-taskbar-custom ${taskbarPosition === 'custom' ? 'is-on' : ''}`}>
                  <div className="op-slider-head">
                    <span className="op-field-title">自定义位置（比例）</span>
                    <span className="op-value-pill" data-testid="overlay-taskbar-ratio-value">
                      {Math.round(taskbarRatio * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={taskbarRatio}
                    aria-label="任务栏自定义位置比例 0 到 100%"
                    data-testid="overlay-taskbar-ratio"
                    onChange={(e) => setTaskbarRatio(Number(e.target.value))}
                  />
                  <div className="op-slider-scale"><span>0% 最左</span><span>100% 最右</span></div>
                  <div className="op-taskbar-offsetrow">
                    <label className="op-threshold-label" htmlFor="op-taskbar-offset">偏移</label>
                    <input
                      id="op-taskbar-offset"
                      type="number"
                      className="op-number-input"
                      min={-2000}
                      max={2000}
                      step={1}
                      value={taskbarOffset}
                      aria-label="任务栏位置偏移（物理像素）"
                      data-testid="overlay-taskbar-offset"
                      onChange={(e) => setTaskbarOffset(Number(e.target.value))}
                    />
                    <span className="op-threshold-unit">px</span>
                    <span className="op-hint">负值向左、正值向右（物理 px）；拖动后主进程会反算并回写比例与偏移。</span>
                  </div>
                </div>

                <div className="op-taskbar-readout" data-testid="overlay-taskbar-readout">
                  <span>实际落点：<b data-testid="overlay-taskbar-slot">{liveStatus?.taskbarSlot ? (TASKBAR_SLOT_TEXT[liveStatus.taskbarSlot] || liveStatus.taskbarSlot) : (liveStatus?.embedded ? '已嵌入' : '—')}</b></span>
                  {liveStatus?.taskbarPlacement ? (
                    <code>
                      {liveStatus.taskbarPlacement.mode}
                      {liveStatus.taskbarPlacement.mode === 'custom'
                        ? ` · ${Math.round((liveStatus.taskbarPlacement.ratio ?? 0) * 100)}% · ${liveStatus.taskbarPlacement.offset ?? 0}px`
                        : ''}
                    </code>
                  ) : null}
                </div>
                {taskbarReason ? (
                  <div className="op-inline-alert is-error" data-testid="overlay-taskbar-reason" role="alert">
                    <Info size={13} /> 任务栏定位失败：{TASKBAR_REASON_TEXT[taskbarReason] || taskbarReason}（{taskbarReason}）{liveStatus?.fallback ? ' · 已回退为桌面悬浮窗' : ''}
                  </div>
                ) : null}
                <div className="op-hint">
                  自动：优先紧邻任务列表的可用空位；左 / 右：整条任务栏最左 / 最右可用空位；自定义：0–100% 比例 + 偏移，自动吸附到最近能放下的合法空位。实际落点以状态回传为准。
                </div>
              </div>

              <div className="op-hint">提示：切回「桌面悬浮」后，可拖动悬浮窗或点击「恢复默认位置」。</div>
            </div>
          </section>
        </main>
      </div>

      {saveError ? (
        <div className="op-save-error" data-testid="overlay-save-error" role="alert">
          <span className="op-save-error-icon"><Info size={15} /></span>
          <div className="op-save-error-text">
            <strong>保存失败，修改尚未写入</strong>
            <span>{saveError}</span>
          </div>
          <button type="button" className="op-text-btn is-danger" data-testid="overlay-save-retry" onClick={retrySave}>重试</button>
        </div>
      ) : null}

      <div className="op-footnote">
        <span className="op-footnote-ico" aria-hidden="true"><Lock size={12} /></span>
        所有悬浮窗设置只保存在本机，修改后立即应用，无需重启。
      </div>
    </div>
  );
}
