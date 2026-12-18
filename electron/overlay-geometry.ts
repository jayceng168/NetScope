/**
 * 悬浮窗几何与状态纯逻辑（不依赖 Electron 运行时）。
 *
 * 目的：把多屏 / 混合 DPI / 负坐标 / workArea 夹取 / 右下默认定位 / 尺寸变化锚点
 * 全放到可单测的纯函数里，main.ts 只负责调用 screen / BrowserWindow。
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayLike {
  /** Electron display id（可选，仅用于把主屏排到 displays[0]）。 */
  id?: number;
  bounds: Rect;
  workArea: Rect;
  /** 每屏 DIP 缩放（仅用于记录/日志，坐标一律是 DIP） */
  scaleFactor?: number;
}

export type TaskbarEdge = 'top' | 'bottom' | 'left' | 'right';

/** 由 workArea 与 bounds 的差推导任务栏在哪条边（没有差则返回 null）。 */
export function taskbarEdgeOf(display: DisplayLike): TaskbarEdge | null {
  const b = display.bounds;
  const w = display.workArea;
  if (w.y > b.y) return 'top';
  if (w.y + w.height < b.y + b.height) return 'bottom';
  if (w.x > b.x) return 'left';
  if (w.x + w.width < b.x + b.width) return 'right';
  return null;
}

/** workArea 之外、bounds 之内的那条任务栏矩形（找不到返回 null）。 */
export function taskbarRectOf(display: DisplayLike): Rect | null {
  const b = display.bounds;
  const w = display.workArea;
  const edge = taskbarEdgeOf(display);
  if (!edge) return null;
  if (edge === 'top') return { x: b.x, y: b.y, width: b.width, height: w.y - b.y };
  if (edge === 'bottom') return { x: b.x, y: w.y + w.height, width: b.width, height: b.y + b.height - (w.y + w.height) };
  if (edge === 'left') return { x: b.x, y: b.y, width: w.x - b.x, height: b.height };
  return { x: w.x + w.width, y: b.y, width: b.x + b.width - (w.x + w.width), height: b.height };
}

export interface Size {
  width: number;
  height: number;
}

export const DEFAULT_MARGIN = 12;

/** 把尺寸夹到「该屏 workArea 可用」范围：不超屏、不小于最小。 */
export function clampSizeToWorkArea(size: Size, workArea: Rect, min = { width: 120, height: 20 }): Size {
  const maxW = Math.max(min.width, Math.floor(workArea.width));
  const maxH = Math.max(min.height, Math.floor(workArea.height));
  return {
    width: Math.round(Math.max(min.width, Math.min(size.width, maxW))),
    height: Math.round(Math.max(min.height, Math.min(size.height, maxH))),
  };
}

/**
 * 默认位置（未设置 x/y 时）：**工作区右下角**，四周留 margin。
 * 注意用 workArea（不是 bounds），否则会被任务栏盖住。
 */
export function defaultFloatBounds(workArea: Rect, size: Size, margin = DEFAULT_MARGIN): Rect {
  const s = clampSizeToWorkArea(size, workArea);
  return {
    x: Math.round(workArea.x + workArea.width - s.width - margin),
    y: Math.round(workArea.y + workArea.height - s.height - margin),
    width: s.width,
    height: s.height,
  };
}

/** 点 (px,py) 是否在一个显示器（bounds）内。 */
export function pointInRect(px: number, py: number, r: Rect): boolean {
  return px >= r.x && px < r.x + r.width && py >= r.y && py < r.y + r.height;
}

/**
 * 选择「承载这个已保存位置」的显示器：
 * 1. 用窗口中心点所在显示器；
 * 2. 中心不在任何屏 → 用与窗口矩形交集最大的屏；
 * 3. 都找不到 → null（调用方回落主屏）。
 */
export function displayForRect(rect: Rect, displays: DisplayLike[]): number | null {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  for (let i = 0; i < displays.length; i++) {
    if (pointInRect(cx, cy, displays[i].bounds)) return i;
  }
  let best = -1;
  let bestArea = 0;
  for (let i = 0; i < displays.length; i++) {
    const b = displays[i].bounds;
    const ix = Math.max(0, Math.min(rect.x + rect.width, b.x + b.width) - Math.max(rect.x, b.x));
    const iy = Math.max(0, Math.min(rect.y + rect.height, b.y + b.height) - Math.max(rect.y, b.y));
    const area = ix * iy;
    if (area > bestArea) {
      bestArea = area;
      best = i;
    }
  }
  return best >= 0 ? best : null;
}

/**
 * 把任意已保存位置夹回指定 workArea 内（完全可见，至少留 24px 可抓取）。
 * 返回标准化的左上角。
 */
export function clampFloatPosition(x: number, y: number, size: Size, workArea: Rect, margin = DEFAULT_MARGIN): { x: number; y: number } {
  const maxX = workArea.x + workArea.width - size.width - margin;
  const maxY = workArea.y + workArea.height - size.height - margin;
  const minX = workArea.x + margin;
  const minY = workArea.y + margin;
  // 屏比窗口还小时，取 minX/minY（不越出屏的左上）。
  const cx = maxX < minX ? workArea.x : Math.min(Math.max(x, minX), maxX);
  const cy = maxY < minY ? workArea.y : Math.min(Math.max(y, minY), maxY);
  return { x: Math.round(cx), y: Math.round(cy) };
}

/**
 * float 模式最终窗口 bounds：给了已保存 x/y → 按所在显示器夹取；没给 → 主屏右下默认。
 * displays[0] 约定为主显示器。
 */
export function resolveFloatBounds(opts: {
  savedX: number | null;
  savedY: number | null;
  size: Size;
  displays: DisplayLike[];
  margin?: number;
}): Rect {
  const { savedX, savedY, size, displays } = opts;
  const margin = opts.margin ?? DEFAULT_MARGIN;
  if (!displays.length) {
    return { x: 0, y: 0, ...size };
  }
  const primary = displays[0];
  if (savedX === null || savedY === null) {
    return defaultFloatBounds(primary.workArea, size, margin);
  }
  const probe: Rect = { x: savedX, y: savedY, width: size.width, height: size.height };
  const idx = displayForRect(probe, displays);
  const target = idx === null ? primary : displays[idx];
  const pos = clampFloatPosition(savedX, savedY, size, target.workArea, margin);
  return { x: pos.x, y: pos.y, width: size.width, height: size.height };
}

/**
 * 尺寸变化时保持锚点：float 窗口左上角不变，但若变大会越出 workArea 右/下边，则往回收。
 */
export function fitResizedFloat(cur: Rect, newSize: Size, workArea: Rect, margin = DEFAULT_MARGIN): Rect {
  const s = clampSizeToWorkArea(newSize, workArea);
  const pos = clampFloatPosition(cur.x, cur.y, s, workArea, margin);
  return { x: pos.x, y: pos.y, width: s.width, height: s.height };
}

/** 任务栏内模式的落位：直接就是任务栏矩形内部（native 侧会再按任务栏坐标重算）。 */
export function taskbarOverlayBounds(taskbar: Rect, size: Size): Rect {
  const h = Math.max(16, Math.min(size.height, taskbar.height - 2));
  const w = Math.max(120, Math.min(size.width, Math.max(120, taskbar.width)));
  const y = Math.round(taskbar.y + (taskbar.height - h) / 2);
  return { x: taskbar.x, y, width: w, height: h };
}

/** 物理像素 ↔ DIP，用于日志/验证。 */
export function dipToPhysical(v: number, scaleFactor: number): number {
  return Math.round(v * scaleFactor);
}
