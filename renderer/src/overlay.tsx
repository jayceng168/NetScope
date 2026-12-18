import React from 'react';
import { createRoot } from 'react-dom/client';
import { api } from './api';
import type { OverlayData, OverlaySettings, OverlayStatus } from './types';
import OverlayWidget from './OverlayWidget';
import {
  getOverlayLayoutConstraints,
  resolveOverlayLayout,
} from './overlayLayouts';
import { OVERLAY_RESIZE_EDGES, useOverlayInteraction } from './overlay-interaction';
import './overlay.css';
import './overlay-interaction.css';

/* ------------------------------------------------------------------ */
/* 悬浮窗独立入口：仅取 overlay:getState / overlay:data / overlay:config */
/* 并把渲染内容的自然尺寸回报给主进程（窗口按内容自适应，不裁字）。       */
/* v1.2：解锁后直接拖动 8 个边角缩放、拖内容移动、双击恢复自动尺寸。      */
/* ------------------------------------------------------------------ */

/** 页面级基础样式：仅本窗口入口使用（不放进 overlay.css，避免污染设置页预览）。 */
const PAGE_STYLE: React.CSSProperties = {
  margin: 0,
  padding: 0,
  width: '100%',
  height: '100%',
  background: 'transparent',
  overflow: 'hidden',
};

function applyPageBase(): void {
  document.documentElement.style.width = '100%';
  document.documentElement.style.height = '100%';
  document.documentElement.style.background = 'transparent';
  document.documentElement.style.overflow = 'hidden';
  document.body.style.width = '100%';
  document.body.style.height = '100%';
  document.body.style.margin = '0';
  document.body.style.padding = '0';
  document.body.style.background = 'transparent';
  document.body.style.overflow = 'hidden';
  // React 挂在 #root；必须把这一层也设为 100%，.ov-shell / .ov-root.ov-fill 的 height:100% 才有确定父高度。
  const root = document.getElementById('root');
  if (root) {
    root.style.width = '100%';
    root.style.height = '100%';
    root.style.minWidth = '0';
    root.style.minHeight = '0';
  }
}

function reportSize(w: number, h: number): void {
  const fn = (window.netscope as unknown as { reportOverlaySize?: (w: number, h: number) => void })
    ?.reportOverlaySize;
  if (typeof fn === 'function') {
    try {
      fn.call(window.netscope, Math.ceil(w), Math.ceil(h));
    } catch {
      /* 老版本 preload 没有这个方法：忽略 */
    }
  }
}

/** 把 hud 的布局约束（含字号）报给主进程：minSize 用于缩放夹取，recommended 供“恢复自动”。 */
function reportMetrics(config: OverlaySettings): void {
  try {
    const layout = resolveOverlayLayout(config.displayStyle, config.mode);
    const c = getOverlayLayoutConstraints(layout, config.fontSize, config.items.length);
    api.reportOverlayMetrics?.({
      layout,
      fontSize: config.fontSize,
      itemCount: config.items.length,
      minWidth: c.minWidth,
      minHeight: c.minHeight,
      recommendedWidth: c.recommendedWidth,
      recommendedHeight: c.recommendedHeight,
    });
  } catch {
    /* 旧 preload / 旧布局表缺失：不影响渲染 */
  }
}

/**
 * 旧配置升级兜底：主进程的 desiredSize 会按当前布局夹到 min，但随 config 发来的
 * width/height 仍可能是升级前的旧小值（如 240×20）。OverlayWidget 的 inline 宽高
 * 会覆盖窗口实际尺寸，所以仅独立浮窗这里把「非空」维度至少抬到当前布局 min；
 * null（自动）维度原样保留，taskbar 由 fill 接管，完全不改。
 */
function getWidgetConfig(config: OverlaySettings): OverlaySettings {
  if (config.mode === 'taskbar') return config;
  try {
    const layout = resolveOverlayLayout(config.displayStyle, config.mode);
    const c = getOverlayLayoutConstraints(layout, config.fontSize, config.items.length);
    const width = config.width === null ? null : Math.max(Number(config.width) || 0, c.minWidth);
    const height = config.height === null ? null : Math.max(Number(config.height) || 0, c.minHeight);
    if (width === config.width && height === config.height) return config;
    return { ...config, width, height };
  } catch {
    return config;
  }
}

function Overlay() {
  const [config, setConfig] = React.useState<OverlaySettings | null>(null);
  const [data, setData] = React.useState<OverlayData | null>(null);
  const [status, setStatus] = React.useState<OverlayStatus | null>(null);
  const hostRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    applyPageBase();
    let alive = true;
    api
      .getOverlayState()
      .then((s) => {
        if (!alive) return;
        setConfig(s.config);
        setData(s.data);
        if (s.status) setStatus(s.status);
      })
      .catch(() => undefined);
    const getStatus = api.getOverlayStatus;
    if (typeof getStatus === 'function') {
      getStatus()
        .then((st) => {
          if (alive) setStatus(st);
        })
        .catch(() => undefined);
    }
    let offStatus: (() => void) | undefined;
    try {
      offStatus = api.onOverlayStatus?.((st) => {
        if (alive) setStatus(st);
      });
    } catch {
      offStatus = undefined;
    }
    const offData = api.onOverlayData((d) => setData(d));
    const offConfig = api.onOverlayConfig((c) => setConfig(c));
    return () => {
      alive = false;
      offData();
      offConfig();
      if (typeof offStatus === 'function') offStatus();
    };
  }, []);

  /* 量「内容自然尺寸」并回报主进程：取 .ov-root 的 CSS 像素（DIP）外框。
     .ov-root 是 width:max-content；手动宽高由配置 inline 覆盖。
     ResizeObserver 监听根节点：字号 / 布局 / 配置变化导致尺寸变化时都会重新量。 */
  React.useEffect(() => {
    if (!config) return;
    const el = hostRef.current;
    if (!el) return;
    let last = '';
    let raf = 0;
    const measure = () => {
      raf = 0;
      const root = el.querySelector('.ov-root') as HTMLElement | null;
      const target = root ?? el;
      const r = target.getBoundingClientRect();
      const w = Math.ceil(r.width);
      const h = Math.ceil(r.height);
      if (w <= 0 || h <= 0) return;
      // 手动宽度大于实际窗口时，量到的是被窗口压窄的宽度，不是内容自然宽：
      // 不回报（否则主进程会把窗口再撑回 config.width，形成尺寸反馈循环）。
      // 桌面手动宽度只用于浮窗；taskbar 的宽度/高度由宿主槽位决定，不能被残留的桌面 width/height 污染。
      const wantedWidth = config.mode === 'taskbar' ? 0 : Number(config.width);
      if (Number.isFinite(wantedWidth) && wantedWidth > 0 && w < Math.ceil(wantedWidth)) return;
      const key = `${w}x${h}`;
      if (key !== last) {
        last = key;
        reportSize(w, h);
      }
    };
    const schedule = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(measure);
    };
    // 下一帧再量，等 React 的布局效果落稳。
    schedule();
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    const root = el.querySelector('.ov-root');
    if (root) ro.observe(root);
    // 字体加载完成后再量一次
    if (document.fonts && typeof document.fonts.ready?.then === 'function') {
      void document.fonts.ready.then(schedule).catch(() => undefined);
    }
    window.addEventListener('resize', schedule);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [config]);

  /* hud 布局约束 → 主进程：minSize 用于拖拽夹取，recommendedSize 供恢复自动尺寸。 */
  const metricsKey = config
    ? `${config.displayStyle}|${config.mode}|${config.fontSize}|${config.items.length}`
    : '';
  React.useEffect(() => {
    if (config) reportMetrics(config);
  }, [metricsKey]);

  const interaction = useOverlayInteraction({
    mode: config?.mode ?? 'float',
    locked: !!config?.locked,
    onResult: (result) => {
      setStatus(result.status);
    },
  });

  if (!config) return null;

  const widgetConfig = getWidgetConfig(config);
  const locked = !!config.locked;
  const shellStyle = {
    ...PAGE_STYLE,
    position: 'relative',
    '--ov-interact-accent': config.color || '#38bdf8',
  } as React.CSSProperties;
  const rectAttr = status?.rect
    ? `${status.rect.x},${status.rect.y},${status.rect.width},${status.rect.height}`
    : undefined;

  return (
    <div
      ref={hostRef}
      className="ov-shell"
      data-ov-shell=""
      data-testid="ov-shell"
      data-ov-mode={config.mode}
      data-ov-locked={locked ? 'true' : 'false'}
      data-ov-interactive={interaction.interactive ? 'true' : 'false'}
      data-ov-gesture={interaction.gesture}
      data-ov-interaction={status?.interaction ?? 'idle'}
      data-ov-auto-size={status ? String(status.autoSize) : undefined}
      data-ov-rect={rectAttr}
      style={shellStyle}
      {...interaction.handlers}
    >
      <OverlayWidget config={widgetConfig} data={data} fill={config.mode === 'taskbar'} />
      {OVERLAY_RESIZE_EDGES.map((edge) => (
        <div
          key={edge}
          className={`ov-resize-handle ov-resize-handle-${edge}`}
          data-ov-handle={edge}
          data-testid={`ov-handle-${edge}`}
          aria-hidden="true"
        />
      ))}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Overlay />);
