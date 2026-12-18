/* AUTO-GENERATED from renderer/src/overlayLayouts.ts by scripts/sync-overlay-layouts.cjs. */
/* Do not edit by hand: change renderer/src/overlayLayouts.ts and run `npm run sync:overlay-layouts` (also runs before build:electron). */
/* ------------------------------------------------------------------ */
/* NetScope 悬浮窗 v2.0 —— 布局元数据与尺寸契约（纯数据，无 DOM 依赖）   */
/*                                                                     */
/* 这个文件只导出「布局是什么」和「它至少/推荐多宽多高」，供：             */
/*   - OverlayWidget / overlay.css 的布局实现使用                         */
/*   - handles 的拖拽尺寸约束、overlay.tsx 的 reportOverlayMetrics 使用    */
/*   - studio 的布局选择器、预览盒尺寸使用                                  */
/* 不要在这里 import react / electron —— 它要被渲染器与主进程侧的约定共用。  */
/* ------------------------------------------------------------------ */

export type OverlayLayoutId = 'inline' | 'block' | 'stack' | 'osd' | 'matrix' | 'gauge';
export type OverlayResolvedLayout = OverlayLayoutId | 'taskbar';

export interface OverlayLayoutMeta {
  id: OverlayResolvedLayout;
  /** 编辑器布局选择器上的中文名 */
  label: string;
  /** 一句话卖点（布局选择器副标题） */
  hint: string;
  /** 七项全开、默认字号 13px 时，不裁切不换行的最小外框（CSS px / DIP） */
  minWidth: number;
  minHeight: number;
  /** 七项全开、默认字号 13px 时，最舒服的推荐外框（CSS px / DIP） */
  recommendedWidth: number;
  recommendedHeight: number;
}

/**
 * 六个桌面布局（按编辑器选择器展示顺序）。
 * 尺寸是 13px 基准；其它字号请用 getOverlayLayoutMinSize / getOverlayLayoutRecommendedSize。
 */
export const OVERLAY_LAYOUTS: readonly OverlayLayoutMeta[] = [
  {
    id: 'inline',
    label: '单行仪表条',
    hint: '七项同排的一条横向 HUD 仪表带，细线分隔、底部用量刻度',
    minWidth: 640,
    minHeight: 84,
    recommendedWidth: 960,
    recommendedHeight: 84,
  },
  {
    id: 'block',
    label: '分块卡片',
    hint: '每项一张独立小卡，色条、标签、大数字与用量条分区清晰',
    minWidth: 620,
    minHeight: 120,
    recommendedWidth: 760,
    recommendedHeight: 120,
  },
  {
    id: 'stack',
    label: '双行读数',
    hint: '标签在上、大数值在下，七列等高仪表柱，适合贴边摆放',
    minWidth: 600,
    minHeight: 114,
    recommendedWidth: 700,
    recommendedHeight: 114,
  },
  {
    id: 'osd',
    label: '垂直游戏OSD',
    hint: '游戏内 OSD 的竖向读数列表：右侧对齐数字、逐行色标与横向用量刻度',
    minWidth: 260,
    minHeight: 240,
    recommendedWidth: 300,
    recommendedHeight: 240,
  },
  {
    id: 'matrix',
    label: '紧凑矩阵',
    hint: '四列两行数据矩阵：等宽数字格、细网格、单块小体积显示全部七项',
    minWidth: 300,
    minHeight: 124,
    recommendedWidth: 620,
    recommendedHeight: 136,
  },
  {
    id: 'gauge',
    label: '历史微曲线仪表',
    hint: '三块带真实历史微曲线的用量仪表 + 右侧四项摘要，实时趋势一眼可见',
    minWidth: 760,
    minHeight: 192,
    recommendedWidth: 760,
    recommendedHeight: 192,
  },
] as const;

export const OVERLAY_LAYOUT_IDS: readonly OverlayLayoutId[] = [
  'inline',
  'block',
  'stack',
  'osd',
  'matrix',
  'gauge',
];

/** 任务栏专用「任务栏双排」：由 mode==='taskbar' 决定，不属于可选的桌面 displayStyle。 */
export const OVERLAY_TASKBAR_LAYOUT: OverlayLayoutMeta = {
  id: 'taskbar',
  label: '任务栏双排',
  hint: '任务栏专用：两排四列，470 宽内七项含上下行常驻，40 推荐 / 32 最小',
  minWidth: 470,
  minHeight: 32,
  recommendedWidth: 470,
  recommendedHeight: 40,
};

export const OVERLAY_TASKBAR_WIDTH = 470;
export const OVERLAY_TASKBAR_HEIGHT_MIN = 32;
export const OVERLAY_TASKBAR_HEIGHT_RECOMMENDED = 40;

const LAYOUT_BY_ID: Record<string, OverlayLayoutMeta> = {};
for (const meta of [...OVERLAY_LAYOUTS, OVERLAY_TASKBAR_LAYOUT]) LAYOUT_BY_ID[meta.id] = meta;

/** 显示文案里的已解析布局：mode==='taskbar' 永远用任务栏专用双排四列布局。 */
export function resolveOverlayLayout(displayStyle: string | null | undefined, mode: string | null | undefined): OverlayResolvedLayout {
  if (mode === 'taskbar') return 'taskbar';
  if (displayStyle && (OVERLAY_LAYOUT_IDS as readonly string[]).includes(displayStyle)) {
    return displayStyle as OverlayLayoutId;
  }
  return 'inline';
}

export function getOverlayLayoutMeta(layout: OverlayResolvedLayout): OverlayLayoutMeta {
  return LAYOUT_BY_ID[layout] || LAYOUT_BY_ID.inline;
}

/** 字号缩放系数：13px 是基准。尺寸函数只做保守的线性外推。 */
function fontScale(fontSize?: number | null): number {
  const fs = Number(fontSize);
  if (!Number.isFinite(fs) || fs <= 0) return 1;
  /* 实测 8px 字号不是按比例等比缩小（字形最小宽度固定，0.8 系数会少 3–29px）；
     30px 的线性 1.9 也少 inline 约120px。把两端外推放大：<13 不缩，大字号到 2.2。 */
  return Math.min(2.2, Math.max(1, fs / 13));
}

/** 把调用方传入的项数夹到 1..7；未传或非法值按七项全开处理。 */
function normalItemCount(itemCount?: number | null): number {
  const n = Number(itemCount);
  if (!Number.isFinite(n) || n <= 0) return 7;
  return Math.min(7, Math.max(1, Math.round(n)));
}

/** 横排类布局：空白列和分隔开销随项数减少；OSD 竖排保留宽度，不走这个系数。 */
function itemCountScale(itemCount?: number | null): number {
  const n = normalItemCount(itemCount);
  if (n >= 7) return 1;
  /* 单一项也不能窄于文字本身：实测 inline 单条网速 202px 时 KB/s 溢出 13px，
     改从 44% 起，单一项 inline 约 333px、gauge 约 395px，仍比七项紧凑。 */
  return 0.44 + 0.56 * n / 7;
}

/** 垂直游戏 OSD 的「按行数减高度」：一项按实测最小行高 64，七项回到元数据整高。 */
function osdHeightFor(baseHeight: number, itemCount: number, floor: number): number {
  if (itemCount >= 7) return Math.ceil(baseHeight);
  const low = Math.min(baseHeight, floor);
  return Math.ceil(low + (baseHeight - low) * (itemCount - 1) / 6);
}

export interface OverlaySize {
  width: number;
  height: number;
}

/** 最小可用外框：低于此值应走主进程回退，而不是隐藏/翻页/裁切。 */
export function getOverlayLayoutMinSize(layout: OverlayResolvedLayout, fontSize?: number | null, itemCount?: number | null): OverlaySize {
  const m = getOverlayLayoutMeta(layout);
  const n = normalItemCount(itemCount);
  if (m.id === 'taskbar') {
    /* 任务栏固定两排：按实际占用列数收紧，至少留两列（网速要跨 2 列）。
       列数 = ceil((n+1)/2)：1→2列、2→2、3→2、4→3、5→3、6→4、7→4，七项仍 470 宽。 */
    const cols = Math.max(2, Math.ceil((n + 1) / 2));
    return { width: Math.ceil(OVERLAY_TASKBAR_WIDTH * cols / 4), height: OVERLAY_TASKBAR_HEIGHT_MIN };
  }
  const s = fontScale(fontSize);
  if (m.id === 'osd') {
    /* 竖排按行数减高度、保留宽度：不能把 260 宽的竖排版压成 82 宽的细条。 */
    return { width: Math.ceil(m.minWidth * s), height: osdHeightFor(Math.ceil(m.minHeight * s), n, Math.ceil(64 * s)) };
  }
  if (m.id === 'matrix') {
    /* 矩阵按实际占用的列数收紧：1 项 1 列，2 项 2 列，>=4 项回到原 4 列。 */
    const cols = Math.min(4, n);
    const rows = Math.ceil(n / cols);
    return {
      width: Math.max(Math.ceil(120 * s), Math.ceil(m.minWidth * s * cols / 4)),
      height: Math.max(rows === 1 ? Math.ceil(72 * s) : 0, Math.ceil(m.minHeight * s * rows / 2)),
    };
  }
  const c = itemCountScale(itemCount);
  return { width: Math.ceil(m.minWidth * s * c), height: Math.ceil(m.minHeight * s) };
}

/** 推荐外框：七项全开、最舒服的默认尺寸。 */
export function getOverlayLayoutRecommendedSize(layout: OverlayResolvedLayout, fontSize?: number | null, itemCount?: number | null): OverlaySize {
  const m = getOverlayLayoutMeta(layout);
  const n = normalItemCount(itemCount);
  if (m.id === 'taskbar') {
    const cols = Math.max(2, Math.ceil((n + 1) / 2));
    return { width: Math.ceil(OVERLAY_TASKBAR_WIDTH * cols / 4), height: OVERLAY_TASKBAR_HEIGHT_RECOMMENDED };
  }
  const s = fontScale(fontSize);
  if (m.id === 'osd') {
    return { width: Math.ceil(m.recommendedWidth * s), height: osdHeightFor(Math.ceil(m.recommendedHeight * s), n, Math.ceil(80 * s)) };
  }
  if (m.id === 'matrix') {
    const cols = Math.min(4, n);
    const rows = Math.ceil(n / cols);
    return {
      width: Math.max(Math.ceil(180 * s), Math.ceil(m.recommendedWidth * s * cols / 4)),
      height: Math.max(rows === 1 ? Math.ceil(96 * s) : 0, Math.ceil(m.recommendedHeight * s * rows / 2)),
    };
  }
  const c = itemCountScale(itemCount);
  return { width: Math.ceil(m.recommendedWidth * s * c), height: Math.ceil(m.recommendedHeight * s) };
}

/** 同时给出 min / recommended，方便拖拽预览和 studio 一次取齐。 */
export function getOverlayLayoutSizes(layout: OverlayResolvedLayout, fontSize?: number | null, itemCount?: number | null): { min: OverlaySize; recommended: OverlaySize } {
  return {
    min: getOverlayLayoutMinSize(layout, fontSize, itemCount),
    recommended: getOverlayLayoutRecommendedSize(layout, fontSize, itemCount),
  };
}

/** overlay.tsx 的 reportOverlayMetrics payload 形状（与 engine 约定）。 */
export interface OverlayLayoutConstraints {
  layout: OverlayResolvedLayout;
  fontSize: number;
  itemCount: number;
  minWidth: number;
  minHeight: number;
  recommendedWidth: number;
  recommendedHeight: number;
}

export function getOverlayLayoutConstraints(
  layout: OverlayResolvedLayout,
  fontSize?: number | null,
  itemCount: number = 7,
): OverlayLayoutConstraints {
  const min = getOverlayLayoutMinSize(layout, fontSize, itemCount);
  const rec = getOverlayLayoutRecommendedSize(layout, fontSize, itemCount);
  return {
    layout,
    fontSize: Number(fontSize) > 0 ? Number(fontSize) : 13,
    itemCount,
    minWidth: min.width,
    minHeight: min.height,
    recommendedWidth: rec.width,
    recommendedHeight: rec.height,
  };
}
