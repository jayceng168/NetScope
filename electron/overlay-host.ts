/**
 * NetScope 悬浮窗宿主（overlay host）——纯状态机（不依赖 Electron）。
 *
 * 目标（v1.1.3 重构）：
 *  - 生命周期：启用/禁用、模式切换 float ↔ taskbar、窗口销毁与重建都只有一条路径。
 *  - 真实状态：任务栏嵌入成功 / 失败、失败原因、当前矩形、锁定，绝不假装成功。
 *  - 默认位置：桌面悬浮默认在主屏工作区右下角（workArea 内，12px 边距）。
 *  - 多屏/DPI：保存的 x/y 放在对应显示器内夹取；显示器断开后回落到主屏。
 *  - 内容尺寸：renderer 报告内容尺寸后自适应窗口大小，不裁字。
 */

import {
  clampFloatPosition,
  clampSizeToWorkArea,
  defaultFloatBounds,
  displayForRect,
  fitResizedFloat,
  Rect,
  Size,
  taskbarEdgeOf,
  taskbarRectOf,
  DisplayLike,
} from './overlay-geometry';
import { getOverlayLayoutConstraints, resolveOverlayLayout } from './overlay-layouts';

export type OverlayMode = 'float' | 'taskbar';
export type OverlayTaskbarStatus = 'idle' | 'embedding' | 'embedded' | 'failed' | 'detached';
export type OverlayInteraction = 'idle' | 'resizing' | 'moving' | 'taskbar-dragging';

/** 传给 taskbar helper 的规范化位置（与 docs/V1.2-TASKBAR-CONTRACT.md 对齐）。 */
export interface OverlayTaskbarPlacement {
  mode: 'auto' | 'left' | 'right' | 'custom';
  ratio?: number;
  offset?: number;
}

export interface OverlayStatus {
  enabled: boolean;
  mode: OverlayMode;
  embedded: boolean;
  failed: boolean;
  reason: string | null;
  rect: Rect | null;
  locked: boolean;
  x: number | null;
  y: number | null;
  /** 当前是否自动尺寸（width/height 均为 null）。 */
  autoSize: boolean;
  /** renderer 实测自然内容尺寸（DIP）。 */
  contentSize: Size | null;
  /** 当前布局约束（DIP）。 */
  minSize: Size;
  recommendedSize: Size | null;
  /** 当前窗口所在显示器的 DPI 缩放。 */
  scaleFactor: number;
  interaction: OverlayInteraction;
  /** taskbarReasonCode 的通用别名；非任务栏失败时为 null。 */
  reasonCode: string | null;
  /** 任务栏嵌入失败并回退为可见桌面浮窗。 */
  fallback: boolean;
  taskbarSlot: string | null;
  taskbarReasonCode: string | null;
  taskbarPlacement: OverlayTaskbarPlacement | null;
  taskbarParentHwnd: number | null;
}

export type HostPhase = 'disabled' | 'creating' | 'ready' | 'destroying';

export interface OverlayHostState {
  phase: HostPhase;
  /** 当前窗口是否已创建（未销毁）。 */
  windowAlive: boolean;
  /** taskbar 嵌入的最近真实状态（不是乐观值）。 */
  taskbarStatus: OverlayTaskbarStatus;
  taskbarReason: string | null;
  /** 最近一次成功嵌入后 helper 报回的物理矩形（DIP）。 */
  embeddedRect: Rect | null;
  /** 最近一次实测窗口 bounds（来自 setBounds / getBounds）。 */
  rect: Rect | null;
  /** renderer 报告的内容天然尺寸（DIP）；null 表示未知。 */
  contentSize: Size | null;
  /** 用户是否在 settings 里手动指定了 width/height。 */
  manualSize: boolean;
  /** 已嵌入的 native 句柄（hwnd 字符串），切换/销毁时用来 detach。 */
  attachedHandle: string | null;
  /** 正在进行的 attach 代次（防 stale 回调）。 */
  attachSeq: number;
  /** 最近一次按哪个 settings.overlay.mode 同步过（检测模式切换）。 */
  lastMode: OverlayMode | null;
  /** 最近一次成功 attach/size 的尺寸签名（防重复调用 helper 的 size）。 */
  lastAttachedSize: string;
  interaction: OverlayInteraction;
  scaleFactor: number;
  /** renderer 上报的当前布局最小 / 推荐尺寸（DIP）。 */
  minSize: Size | null;
  recommendedSize: Size | null;
  taskbarReasonCode: string | null;
  taskbarSlot: string | null;
  taskbarPlacement: OverlayTaskbarPlacement | null;
  taskbarParentHwnd: number | null;
}

export function initialHostState(): OverlayHostState {
  return {
    phase: 'disabled',
    windowAlive: false,
    taskbarStatus: 'idle',
    taskbarReason: null,
    embeddedRect: null,
    rect: null,
    contentSize: null,
    manualSize: false,
    attachedHandle: null,
    attachSeq: 0,
    lastMode: null,
    lastAttachedSize: '',
    interaction: 'idle',
    scaleFactor: 1,
    minSize: null,
    recommendedSize: null,
    taskbarReasonCode: null,
    taskbarSlot: null,
    taskbarPlacement: null,
    taskbarParentHwnd: null,
  };
}

/** 按 displayStyle 的缺省窗口高度 fallback（renderer 报真实内容尺寸之前的初值）。 */
export function fallbackSizeFor(displayStyle: string | undefined, mode: OverlayMode = 'float', itemCount: number = 7): Size {
  const c = getOverlayLayoutConstraints(resolveOverlayLayout(displayStyle, mode), 13, itemCount);
  return { width: c.recommendedWidth, height: c.recommendedHeight };
}

/**
 * 计算“窗口该多大”：
 *  - 用户手动指定 width/height → 用用户值；
 *  - 否则 renderer 报过内容尺寸 → 用内容尺寸（+ padding 由 renderer 自报含 padding）；
 *  - 否则按 displayStyle 的 fallback。
 */
export function desiredSize(
  contentSize: Size | null,
  manualWidth: number | null,
  manualHeight: number | null,
  displayStyle: string | undefined,
  mode: OverlayMode,
  fontSize: number = 13,
  itemCount: number = 7,
): Size {
  const constraints = getOverlayLayoutConstraints(resolveOverlayLayout(displayStyle, mode), fontSize, itemCount);
  const fb = { width: constraints.recommendedWidth, height: constraints.recommendedHeight };
  const base: Size = contentSize
    ? { width: contentSize.width, height: contentSize.height }
    : fb;
  return {
    width: Math.max(constraints.minWidth, Math.round(manualWidth !== null ? manualWidth : base.width)),
    height: Math.max(constraints.minHeight, Math.round(manualHeight !== null ? manualHeight : base.height)),
  };
}

export interface ComputeBoundsInput {
  mode: OverlayMode;
  displays: DisplayLike[];
  /** 保存的 x/y（settings.overlay.x/y） */
  savedX: number | null;
  savedY: number | null;
  size: Size;
  /** 若传入，则 float 模式在此 rect 基础上保持左上角并夹取（用于尺寸变化）。 */
  currentRect?: Rect | null;
}

/** float 模式：返回最终窗口 bounds；taskbar 模式：返回该屏任务栏矩形（供 embed）。 */
export function computeFloatBounds(input: ComputeBoundsInput): Rect {
  const { displays, savedX, savedY, size } = input;
  if (!displays.length) return { x: 0, y: 0, ...size };
  const primary = displays[0];
  if (savedX === null || savedY === null) {
    // 默认：主屏工作区右下角
    return defaultFloatBounds(primary.workArea, clampSizeToWorkArea(size, primary.workArea));
  }
  const probe: Rect = { x: savedX, y: savedY, width: size.width, height: size.height };
  const idx = displayForRect(probe, displays);
  const target = idx === null ? primary : displays[idx];
  const bounded = clampSizeToWorkArea(size, target.workArea);
  // 保存的是用户亲自拖到的位置：只要求完整可见，不再强留 12px margin，
  // 否则贴边放置后重启会被悄悄向左上拽 12px（x/y 与真实窗口不一致）。
  const pos = clampFloatPosition(savedX, savedY, bounded, target.workArea, 0);
  return { x: pos.x, y: pos.y, width: bounded.width, height: bounded.height };
}

/** 尺寸变化时 float 窗口的新 bounds（左上锚点保留、溢出收回）。 */
export function resizeFloatBounds(current: Rect, newSize: Size, displays: DisplayLike[]): Rect {
  if (!displays.length) return { ...current, ...newSize };
  const idx = displayForRect(current, displays);
  const target = idx === null ? displays[0] : displays[idx];
  return fitResizedFloat(current, newSize, target.workArea, 0);
}

/** 以 taskbar 模式计算：使用主屏？-- 用「有任务栏的显示器」：优先主屏，否则第一块有任务栏的。 */
export function pickTaskbarDisplay(displays: DisplayLike[]): DisplayLike | null {
  if (!displays.length) return null;
  if (taskbarEdgeOf(displays[0])) return displays[0];
  return displays.find((d) => taskbarEdgeOf(d)) ?? null;
}

export function computeTaskbarGeometry(displays: DisplayLike[], size: Size): { taskbar: Rect; display: DisplayLike } | null {
  const d = pickTaskbarDisplay(displays);
  if (!d) return null;
  const tr = taskbarRectOf(d);
  if (!tr) return null;
  // height 不超任务栏；宽度不超任务栏
  const h = Math.max(16, Math.min(size.height, tr.height - 2));
  const w = Math.max(120, Math.min(size.width, Math.max(120, tr.width)));
  return { taskbar: tr, display: d };
}

/** 窗口被拖动后，在「该把新 x/y 存成什么」：只接受 float 模式且未锁定。 */
export function nextSavedPosition(
  mode: OverlayMode,
  locked: boolean,
  x: number,
  y: number,
): { x: number; y: number } | null {
  if (mode !== 'float' || locked) return null;
  return { x: Math.round(x), y: Math.round(y) };
}

/** 非终态可回退检查：taskbar 失败是否应降级 float。 */
export function shouldFallbackToFloat(taskbarStatus: OverlayTaskbarStatus, mode: OverlayMode): boolean {
  return mode === 'taskbar' && taskbarStatus === 'failed';
}

/** 把内部状态映射成对外 OverlayStatus。 */
export function statusFromState(
  s: OverlayHostState,
  settings: {
    enabled: boolean;
    mode: OverlayMode;
    locked: boolean;
    x: number | null;
    y: number | null;
    width?: number | null;
    height?: number | null;
  },
): OverlayStatus {
  const embedded = s.taskbarStatus === 'embedded' && settings.mode === 'taskbar';
  const failed = settings.mode === 'taskbar' && s.taskbarStatus === 'failed';
  const width = settings.width ?? null;
  const height = settings.height ?? null;
  return {
    enabled: settings.enabled,
    mode: settings.mode,
    embedded,
    failed,
    reason: failed ? s.taskbarReason : null,
    rect: s.rect,
    locked: settings.locked,
    x: settings.x,
    y: settings.y,
    autoSize: width === null && height === null,
    contentSize: s.contentSize ? { width: s.contentSize.width, height: s.contentSize.height } : null,
    minSize: s.minSize ? { width: s.minSize.width, height: s.minSize.height } : { width: 200, height: 32 },
    recommendedSize: s.recommendedSize ? { width: s.recommendedSize.width, height: s.recommendedSize.height } : null,
    scaleFactor: Number.isFinite(s.scaleFactor) && s.scaleFactor > 0 ? s.scaleFactor : 1,
    interaction: s.interaction,
    reasonCode: failed ? s.taskbarReasonCode : null,
    fallback: failed,
    taskbarSlot: s.taskbarSlot,
    taskbarReasonCode: failed ? s.taskbarReasonCode : null,
    taskbarPlacement: s.taskbarPlacement,
    taskbarParentHwnd: s.taskbarParentHwnd,
  };
}

/** 把 helper 的 state 事件归一化（native 可能给 hwnd 数字/字符串、rect 缺失）。 */
export interface TaskbarStateEvent {
  status: OverlayTaskbarStatus;
  reason?: string;
  parentHwnd?: string | number;
  rect?: { x: number; y: number; width: number; height: number };
}

export function normalizeTaskbarEvent(ev: TaskbarStateEvent | null | undefined): TaskbarStateEvent | null {
  if (!ev || typeof ev !== 'object') return null;
  const allowed: OverlayTaskbarStatus[] = ['idle', 'embedding', 'embedded', 'failed', 'detached'];
  const status = allowed.includes(ev.status as OverlayTaskbarStatus) ? (ev.status as OverlayTaskbarStatus) : null;
  if (!status) return null;
  return {
    status,
    reason: typeof ev.reason === 'string' ? ev.reason : undefined,
    parentHwnd: ev.parentHwnd !== undefined ? String(ev.parentHwnd) : undefined,
    rect:
      ev.rect && Number.isFinite(ev.rect.x) && Number.isFinite(ev.rect.y) && ev.rect.width > 0 && ev.rect.height > 0
        ? { x: Math.round(ev.rect.x), y: Math.round(ev.rect.y), width: Math.round(ev.rect.width), height: Math.round(ev.rect.height) }
        : undefined,
  };
}

/** clamp 内容尺寸（renderer 上报的自适应）到合理范围。 */
export function clampContentSize(size: Size, workArea: Rect): Size {
  if (!Number.isFinite(size.width) || !Number.isFinite(size.height)) return { width: 120, height: 20 };
  return clampSizeToWorkArea(size, workArea, { width: 120, height: 20 });
}
