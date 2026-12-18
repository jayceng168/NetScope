/**
 * v1.2.0 悬浮窗交互几何（纯函数，不依赖 Electron）。
 *
 * 主进程的桌面边角拖动只负责采光标并调用这里：所有输入输出均为 DIP 整数矩形。
 * 把几何单独成模块，便于隔离测试（不启动 Electron、不读写用户数据）。
 */

import type { Rect, Size } from './overlay-geometry';

export type OverlayResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export const OVERLAY_RESIZE_EDGES: readonly OverlayResizeEdge[] = [
  'n',
  's',
  'e',
  'w',
  'ne',
  'nw',
  'se',
  'sw',
];

/** 与 main.normalizeOverlaySettings 的持久化硬边界一致：手拖也不得超出它，否则重启会被截断。 */
export const OVERLAY_MANUAL_SIZE_MIN: Size = { width: 60, height: 20 };
export const OVERLAY_MANUAL_SIZE_MAX: Size = { width: 2400, height: 600 };

export function isOverlayResizeEdge(value: unknown): value is OverlayResizeEdge {
  return typeof value === 'string' && (OVERLAY_RESIZE_EDGES as readonly string[]).includes(value);
}

function normalizeWorkArea(workArea: Rect): Rect {
  return {
    x: Math.round(workArea.x),
    y: Math.round(workArea.y),
    width: Math.max(1, Math.round(workArea.width)),
    height: Math.max(1, Math.round(workArea.height)),
  };
}

/**
 * 从 start 矩形按某个边/角拉伸 delta（DIP）。
 * - 对边保持不动；w/n 边移动时同步移动原点。
 * - 尺寸不低于 minSize、不超过 maxSize（默认与 normalizeOverlaySettings 同一硬边界），
 *   不越出 workArea；到边即停，不会把窗口推走。
 */
export function resizeRectByEdge(
  start: Rect,
  edge: OverlayResizeEdge,
  deltaX: number,
  deltaY: number,
  minSize: Size,
  workArea: Rect,
  maxSize: Size = OVERLAY_MANUAL_SIZE_MAX,
): Rect {
  const wa = normalizeWorkArea(workArea);
  const waRight = wa.x + wa.width;
  const waBottom = wa.y + wa.height;
  const minW = Math.min(Math.max(1, Math.round(minSize.width)), wa.width);
  const minH = Math.min(Math.max(1, Math.round(minSize.height)), wa.height);
  const maxW = Math.max(minW, Math.min(Math.max(1, Math.round(maxSize.width)), wa.width));
  const maxH = Math.max(minH, Math.min(Math.max(1, Math.round(maxSize.height)), wa.height));
  let left = Math.round(start.x);
  let top = Math.round(start.y);
  let right = left + Math.round(start.width);
  let bottom = top + Math.round(start.height);
  const dx = Number.isFinite(deltaX) ? Math.round(deltaX) : 0;
  const dy = Number.isFinite(deltaY) ? Math.round(deltaY) : 0;

  if (edge.includes('e')) {
    right = Math.max(left + minW, Math.min(waRight, right + dx));
    right = Math.min(right, left + maxW);
  }
  if (edge.includes('w')) {
    left = Math.min(right - minW, Math.max(wa.x, left + dx));
    left = Math.max(left, right - maxW);
  }
  if (edge.includes('s')) {
    bottom = Math.max(top + minH, Math.min(waBottom, bottom + dy));
    bottom = Math.min(bottom, top + maxH);
  }
  if (edge.includes('n')) {
    top = Math.min(bottom - minH, Math.max(wa.y, top + dy));
    top = Math.max(top, bottom - maxH);
  }
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

/**
 * 直线移动（整窗）：把 start 按 delta 平移后夹进 workArea（保持宽高）。
 * workArea 由调用方按“光标所在屏”取，可跨屏。
 */
export function moveRectByDelta(start: Rect, deltaX: number, deltaY: number, workArea: Rect): Rect {
  const wa = normalizeWorkArea(workArea);
  const width = Math.round(start.width);
  const height = Math.round(start.height);
  const dx = Number.isFinite(deltaX) ? Math.round(deltaX) : 0;
  const dy = Number.isFinite(deltaY) ? Math.round(deltaY) : 0;
  const maxX = Math.max(wa.x, wa.x + wa.width - width);
  const maxY = Math.max(wa.y, wa.y + wa.height - height);
  return {
    x: Math.max(wa.x, Math.min(maxX, Math.round(start.x) + dx)),
    y: Math.max(wa.y, Math.min(maxY, Math.round(start.y) + dy)),
    width,
    height,
  };
}

export function sameRect(a: Rect | null | undefined, b: Rect | null | undefined): boolean {
  if (!a || !b) return a === b;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}
