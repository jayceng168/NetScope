/**
 * NetScope v1.2 — 悬浮窗直接操纵（边角缩放 / 内容拖动 / 任务栏水平拖动）。
 *
 * 本模块只负责 renderer 侧的「手势 → overlayInteract IPC」翻译：
 *   - 8 个边角命中区由 overlay.tsx 渲染（class / data-ov-handle），本文件的 CSS 定义命中厚度与方向光标；
 *   - pointerdown 先进入 armed，指针移动超过 3px 才发 *-start（避免单击/双击误触）；
 *   - 几何与夹取完全由主进程（唯一权威）计算，主进程用 screen.getCursorScreenPoint() 轮询 DIP 光标；
 *   - pointerup 提交；pointercancel / Esc / 失捕获 = cancel 回滚；双击 = reset-size 回到自动尺寸。
 *
 * 所有 IPC 统一走 window.netscope.overlayInteract(req)（见 electron/preload.ts 与 api.ts）。
 */
import * as React from 'react';
import { api } from './api';
import type {
  OverlayInteractRequest,
  OverlayInteractResult,
  OverlayMode,
  OverlayResizeEdge,
} from './types';

export const OVERLAY_RESIZE_EDGES: readonly OverlayResizeEdge[] = [
  'n',
  'ne',
  'e',
  'se',
  's',
  'sw',
  'w',
  'nw',
];

/** 每个命中区的方向光标；与 CSS .ov-resize-handle-<edge> 的 cursor 保持一致。 */
export const OVERLAY_HANDLE_CURSORS: Record<OverlayResizeEdge, string> = {
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  nw: 'nwse-resize',
  se: 'nwse-resize',
};

export type OverlayGestureState =
  | 'idle'
  | 'armed'
  | 'resizing'
  | 'moving'
  | 'taskbar-dragging';

type SessionKind = 'resize' | 'move' | 'taskbar';

const START_TYPE: Record<SessionKind, OverlayInteractRequest['type']> = {
  resize: 'resize-start',
  move: 'move-start',
  taskbar: 'taskbar-drag-start',
};

const MOVE_TYPE: Record<SessionKind, OverlayInteractRequest['type']> = {
  resize: 'resize-move',
  move: 'move-move',
  taskbar: 'taskbar-drag-move',
};

const END_TYPE: Record<SessionKind, OverlayInteractRequest['type']> = {
  resize: 'resize-end',
  move: 'move-end',
  taskbar: 'taskbar-drag-end',
};

/** 指针位移超过它才算拖动：小于 = 普通点击（留给双击判定）。 */
export const OVERLAY_DRAG_THRESHOLD_PX = 3;

export function isOverlayResizeEdge(value: string | null | undefined): value is OverlayResizeEdge {
  return typeof value === 'string' && (OVERLAY_RESIZE_EDGES as readonly string[]).includes(value);
}

export function gestureForKind(kind: SessionKind): OverlayGestureState {
  if (kind === 'resize') return 'resizing';
  if (kind === 'taskbar') return 'taskbar-dragging';
  return 'moving';
}

/** 防御性调用：旧 preload 没有 overlayInteract 时返回 null，不抛错。 */
export async function requestOverlayInteraction(
  req: OverlayInteractRequest,
): Promise<OverlayInteractResult | null> {
  try {
    const interact = api.overlayInteract;
    if (typeof interact !== 'function') return null;
    return await interact(req);
  } catch {
    return null;
  }
}

interface InteractionSession {
  kind: SessionKind;
  edge?: OverlayResizeEdge;
  pointerId: number;
  startScreenX: number;
  startScreenY: number;
  startClientX: number;
  startClientY: number;
  started: boolean;
  target: HTMLDivElement;
}

export interface UseOverlayInteractionOptions {
  mode: OverlayMode;
  locked: boolean;
  onResult?: (result: OverlayInteractResult) => void;
}

export interface OverlayInteractionBindings {
  /** 本窗口当前手势（data-ov-gesture）。 */
  gesture: OverlayGestureState;
  /** 解锁时 = true：允许指针命中边角、允许拖动。锁定 = false，完全不启动 pointer capture。 */
  interactive: boolean;
  handlers: {
    onPointerDown: React.PointerEventHandler<HTMLDivElement>;
    onPointerMove: React.PointerEventHandler<HTMLDivElement>;
    onPointerUp: React.PointerEventHandler<HTMLDivElement>;
    onPointerCancel: React.PointerEventHandler<HTMLDivElement>;
    onLostPointerCapture: React.PointerEventHandler<HTMLDivElement>;
    onDoubleClick: React.MouseEventHandler<HTMLDivElement>;
    onDragStart: React.DragEventHandler<HTMLDivElement>;
  };
}

/**
 * 悬浮窗手势 hook。所有 IPC 串行入队（start → end 不会乱序），且不依赖 React state 读最新配置。
 */
export function useOverlayInteraction(
  options: UseOverlayInteractionOptions,
): OverlayInteractionBindings {
  const liveRef = React.useRef(options);
  liveRef.current = options;

  const [gesture, setGesture] = React.useState<OverlayGestureState>('idle');
  const sessionRef = React.useRef<InteractionSession | null>(null);
  const chainRef = React.useRef<Promise<void>>(Promise.resolve());

  const enqueue = React.useCallback((req: OverlayInteractRequest): void => {
    chainRef.current = chainRef.current.then(async () => {
      const result = await requestOverlayInteraction(req);
      if (result) liveRef.current.onResult?.(result);
    });
  }, []);

  const finish = React.useCallback(
    (pointerId: number | null, cancel: boolean): void => {
      const session = sessionRef.current;
      if (!session) return;
      if (pointerId !== null && session.pointerId !== pointerId) return;

      sessionRef.current = null;
      try {
        if (session.target.hasPointerCapture?.(session.pointerId)) {
          session.target.releasePointerCapture(session.pointerId);
        }
      } catch {
        /* 捕获在窗口关闭等场景可能已失效：忽略 */
      }
      setGesture('idle');

      if (!session.started) return;

      // pointerup 可能刚好落在两次主进程轮询之间：先强制 tick 一次读最终光标，再 end。
      enqueue({ type: MOVE_TYPE[session.kind] });
      enqueue({
        type: END_TYPE[session.kind],
        ...(cancel ? { cancel: true } : {}),
      });
    },
    [enqueue],
  );

  const onPointerDown = React.useCallback<React.PointerEventHandler<HTMLDivElement>>((e) => {
    if (e.button !== 0) return; // 右键留给原生菜单（main context-menu）
    if (!e.isPrimary) return;
    if (liveRef.current.locked) return;
    if (sessionRef.current) return;

    const el = e.target as Element | null;
    let edge: OverlayResizeEdge | undefined;
    if (el && typeof (el as HTMLElement).closest === 'function') {
      const handleEl = (el as HTMLElement).closest('[data-ov-handle]') as HTMLElement | null;
      const attr = handleEl?.getAttribute('data-ov-handle') ?? null;
      if (isOverlayResizeEdge(attr)) edge = attr;
    }

    let kind: SessionKind;
    if (liveRef.current.mode === 'taskbar') {
      kind = 'taskbar'; // 任务栏内只做水平位移，不显示/不响应缩放手柄
      edge = undefined;
    } else if (edge) {
      kind = 'resize';
    } else {
      kind = 'move';
    }

    const target = e.currentTarget;
    sessionRef.current = {
      kind,
      edge,
      pointerId: e.pointerId,
      startScreenX: e.screenX,
      startScreenY: e.screenY,
      startClientX: e.clientX,
      startClientY: e.clientY,
      started: false,
      target,
    };

    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      /* 无法捕获仍可继续（普通拖动） */
    }
    setGesture('armed');
  }, []);

  const onPointerMove = React.useCallback<React.PointerEventHandler<HTMLDivElement>>((e) => {
    const session = sessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;
    if (session.started) return; // 主进程已开始 16ms 轮询光标；无需每帧 IPC

    const moved = Math.max(
      Math.abs(e.screenX - session.startScreenX),
      Math.abs(e.screenY - session.startScreenY),
      Math.abs(e.clientX - session.startClientX),
      Math.abs(e.clientY - session.startClientY),
    );
    if (moved < OVERLAY_DRAG_THRESHOLD_PX) return;

    session.started = true;
    setGesture(gestureForKind(session.kind));
    enqueue({
      type: START_TYPE[session.kind],
      ...(session.edge ? { edge: session.edge } : {}),
      // 主进程以起点 + 当前光标位移计算几何：起点必须是 pointerdown 时按下的位置，
      // 不能用越过 3px 阈值的这一帧（否则会吃掉阈值内的位移，缩放/移动都会短一截）。
      screenX: session.startScreenX,
      screenY: session.startScreenY,
    });
  }, [enqueue]);

  const onPointerUp = React.useCallback<React.PointerEventHandler<HTMLDivElement>>((e) => {
    finish(e.pointerId, false);
  }, [finish]);

  const onPointerCancel = React.useCallback<React.PointerEventHandler<HTMLDivElement>>((e) => {
    finish(e.pointerId, true);
  }, [finish]);

  const onLostPointerCapture = React.useCallback<React.PointerEventHandler<HTMLDivElement>>((e) => {
    // pointerup 里 finish 已清 session；这里只处理异常丢失捕获（按取消回滚）。
    finish(e.pointerId, true);
  }, [finish]);

  const onDoubleClick = React.useCallback<React.MouseEventHandler<HTMLDivElement>>((e) => {
    if (e.button !== 0) return;
    if (liveRef.current.locked) return;
    if (liveRef.current.mode !== 'float') return; // 仅桌面浮窗：双击恢复自动尺寸
    if (sessionRef.current) return;
    enqueue({ type: 'reset-size' });
  }, [enqueue]);

  const onDragStart = React.useCallback<React.DragEventHandler<HTMLDivElement>>((e) => {
    e.preventDefault();
  }, []);

  // Esc 取消本次拖动（回滚到开始前 rect）；窗口失焦同样按取消处理，避免悬挂的交互态。
  React.useEffect(() => {
    if (liveRef.current.locked && sessionRef.current) finish(null, true);
  }, [options.locked, finish]);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish(null, true);
    };
    const onBlur = () => finish(null, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onBlur);
    };
  }, [finish]);

  return {
    gesture,
    interactive: !options.locked,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onLostPointerCapture,
      onDoubleClick,
      onDragStart,
    },
  };
}
