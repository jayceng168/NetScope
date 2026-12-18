import React from 'react';
import type { OverlayData, OverlayItemKey, OverlaySettings } from './types';
import { formatBytes, formatRate, formatWatts, formatWh } from './format';
import {
  getOverlayLayoutMinSize,
  getOverlayLayoutRecommendedSize,
  resolveOverlayLayout,
  type OverlayResolvedLayout,
} from './overlayLayouts';

export * from './overlayLayouts';
import { OVERLAY_LAYOUTS } from './overlayLayouts';

/* ------------------------------------------------------------------ */
/* NetScope 悬浮窗共用组件 v2.2                                        */
/* 真实悬浮窗窗口（overlay.tsx）与设置页预览都渲染这同一个组件：           */
/* 六套桌面 HUD 布局 + 任务栏专用双排四列，不轮显、不隐藏、不裁切。          */
/* ------------------------------------------------------------------ */

export interface OverlayWidgetProps {
  config: OverlaySettings;
  data: OverlayData | null;
  /** true：根元素撑满外部容器（设置页预览用「真实窗口尺寸」的盒子时传）。默认 false：按内容自然尺寸。 */
  fill?: boolean;
  className?: string;
  /** gauge 布局的「真实历史」：真实窗口里累计的最近若干帧 OverlayData；缺省时组件自己累计。 */
  history?: OverlayData[];
}

export const OVERLAY_ITEM_ORDER: OverlayItemKey[] = [
  'cpu',
  'mem',
  'gpu',
  'power',
  'traffic',
  'todayTraffic',
  'todayPower',
];

/** 完整标签：至少要「占用率」「瞬时功率」「上下行速率」一眼明了。 */
export const OVERLAY_ITEM_LABEL: Record<OverlayItemKey, string> = {
  cpu: 'CPU',
  mem: '内存',
  gpu: 'GPU',
  power: '瞬时功率',
  traffic: '上下行速率',
  todayTraffic: '今日流量',
  todayPower: '今日能耗',
};

/** 紧凑布局（任务栏 / 矩阵）用的短标签（含义仍完整）。 */
export const OVERLAY_ITEM_SHORT_LABEL: Record<OverlayItemKey, string> = {
  cpu: 'CPU',
  mem: '内存',
  gpu: 'GPU',
  power: '瞬时功率',
  traffic: '上下行',
  todayTraffic: '今日流量',
  todayPower: '今日能耗',
};

/** 预览 / 空状态示例数据（常态）。 */
export const OVERLAY_DEMO_DATA: OverlayData = {
  now: 1734566400000,
  cpu: 37.4,
  memPercent: 62,
  memUsedGb: 9.8,
  memTotalGb: 16,
  gpu: 14,
  powerWatts: 31.2,
  upRate: 120000,
  downRate: 2300000,
  todayTraffic: 15_834_000_000,
  todayTrafficUp: 1_284_000_000,
  todayTrafficDown: 14_550_000_000,
  todayPowerWh: 2710,
};

/** 预览用高占用示例（演示阈值变色：cpu / mem / gpu 都跨过阈值）。 */
export const OVERLAY_DEMO_DATA_ALT: OverlayData = {
  now: 1734566400000,
  cpu: 87.6,
  memPercent: 91,
  memUsedGb: 14.6,
  memTotalGb: 16,
  gpu: 78,
  powerWatts: 142,
  upRate: 1_840_000,
  downRate: 8_420_000,
  todayTraffic: 64_200_000_000,
  todayTrafficUp: 5_400_000_000,
  todayTrafficDown: 58_800_000_000,
  todayPowerWh: 6840,
};

function clampNum(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/** 预览 / 自测用的 36 个真实采样点历史（有起伏、有趋势，非随机噪声）。 */
export const OVERLAY_DEMO_HISTORY: OverlayData[] = (() => {
  const count = 36;
  const out: OverlayData[] = [];
  for (let i = 0; i < count; i++) {
    const p = i / (count - 1);
    const wave = Math.sin(i / 3.1);
    const slow = Math.cos(i / 7.3);
    const cpu = clampNum(37.4 + wave * 10.5 + slow * 3.8 + p * 5, 1, 100);
    const memPercent = clampNum(62 + wave * 3.1 + p * 4.2, 0, 100);
    const gpu = clampNum(14 + Math.sin(i / 2.3) * 8.5 + Math.sin(i / 5.4) * 4.2, 0, 100);
    const powerWatts = clampNum(31.2 + wave * 5.2 + p * 4.1, 0, 999);
    const upRate = Math.max(20000, 120000 + wave * 52000 + slow * 24000);
    const downRate = Math.max(50000, 2300000 + Math.sin(i / 2.7) * 720000 + p * 420000);
    const todayTraffic = 15_800_000_000 + i * 31_000_000;
    const todayTrafficUp = 1_280_000_000 + i * 2_200_000;
    const todayPowerWh = 2710 + i * 1.7;
    out.push({
      now: OVERLAY_DEMO_DATA.now - (count - 1 - i) * 1000,
      cpu: round1(cpu),
      memPercent: round1(memPercent),
      memUsedGb: round1((memPercent / 100) * 16),
      memTotalGb: 16,
      gpu: round1(gpu),
      powerWatts: round1(powerWatts),
      upRate: Math.round(upRate),
      downRate: Math.round(downRate),
      todayTraffic: Math.round(todayTraffic),
      todayTrafficUp: Math.round(todayTrafficUp),
      todayTrafficDown: Math.round(todayTraffic - todayTrafficUp),
      todayPowerWh: round1(todayPowerWh),
    });
  }
  return out;
})();

/* ------------------------------------------------------------------ */
/* 颜色小工具                                                          */
/* ------------------------------------------------------------------ */

function parseHex(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex || '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function isLightColor(hex: string): boolean {
  const rgb = parseHex(hex);
  if (!rgb) return false;
  const lum = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
  return lum > 0.62;
}

export function hexToRgba(hex: string, alpha: number): string {
  const rgb = parseHex(hex);
  if (!rgb) return `rgba(15, 23, 42, ${alpha})`;
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

/* ------------------------------------------------------------------ */
/* 数值与阈值                                                          */
/* ------------------------------------------------------------------ */

/** 用于阈值判断的 0-100 占用率（仅 CPU / 内存 / GPU）。 */
export function usagePercentOf(key: OverlayItemKey, d: OverlayData | null): number | null {
  if (!d) return null;
  if (key === 'cpu') return d.cpu;
  if (key === 'mem') return d.memPercent;
  if (key === 'gpu') return d.gpu;
  return null;
}

/** 占用率变色：达到高阈用 high，达到中阈用 mid，否则 low。未开启返回 null。 */
export function usageColorOf(key: OverlayItemKey, d: OverlayData | null, config: OverlaySettings): string | null {
  const u = config.usageColor;
  if (!u?.enabled) return null;
  const pct = usagePercentOf(key, d);
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return null;
  if (pct >= u.highThreshold) return u.high;
  if (pct >= u.midThreshold) return u.mid;
  return u.low;
}

/** 把 "12.3 MB" 这样的格式化文本拆成 数字 + 单位（等宽数字与淡色单位分开排版）。 */
function splitNumUnit(text: string): { num: string; unit: string } {
  const m = /^(-?[\d.]+)\s*(.*)$/.exec(text.trim());
  if (!m) return { num: text, unit: '' };
  return { num: m[1], unit: m[2] };
}

/** 无数据时仍保留的单位占位（有数据时由格式化结果替换）。 */
const PLACEHOLDER_UNIT: Record<OverlayItemKey, string> = {
  cpu: '%',
  mem: '%',
  gpu: '%',
  power: 'W',
  traffic: 'B/s',
  todayTraffic: 'GB',
  todayPower: 'Wh',
};

export interface MetricView {
  key: OverlayItemKey;
  label: string;
  /** 主数值文本（去掉单位） */
  num: string;
  /** 单位文本（如 % / W / GB），单独用弱化样式 */
  unit: string;
  /** 次级说明（内存 used/total 等） */
  sub: string | null;
  /** 0-100 的占用率（仅 cpu/mem/gpu；用于微型条形与阈值） */
  percent: number | null;
  /** 是否有微型条形 */
  hasBar: boolean;
  /** 值颜色：阈值色 > 单项色 > null（继承主题） */
  color: string | null;
  /** 无数据（显示占位） */
  missing: boolean;
  /** 流量项：上下行（已格式化文本，含 /s） */
  down: string | null;
  up: string | null;
}

/** 把 OverlayData 转成展示模型：单一来源，真实窗口与预览一致。 */
export function buildMetricView(key: OverlayItemKey, d: OverlayData | null, config: OverlaySettings): MetricView {
  const dynamic = usageColorOf(key, d, config);
  const color = dynamic || config.itemColors?.[key] || null;
  const base: MetricView = {
    key,
    label: OVERLAY_ITEM_LABEL[key],
    num: '—',
    unit: PLACEHOLDER_UNIT[key],
    sub: null,
    percent: null,
    hasBar: key === 'cpu' || key === 'mem' || key === 'gpu',
    color,
    missing: true,
    down: null,
    up: null,
  };
  if (!d) return base;

  switch (key) {
    case 'cpu': {
      if (d.cpu === null || d.cpu === undefined || !Number.isFinite(d.cpu)) return base;
      return { ...base, num: d.cpu.toFixed(1), unit: '%', percent: d.cpu, missing: false };
    }
    case 'mem': {
      if (d.memPercent === null || d.memPercent === undefined || !Number.isFinite(d.memPercent)) return base;
      const sub =
        d.memUsedGb !== null && d.memUsedGb !== undefined && d.memTotalGb !== null && d.memTotalGb !== undefined
          ? `${d.memUsedGb.toFixed(1)} / ${d.memTotalGb.toFixed(0)} GB`
          : null;
      return {
        ...base,
        num: String(Math.round(d.memPercent)),
        unit: '%',
        sub,
        percent: d.memPercent,
        missing: false,
      };
    }
    case 'gpu': {
      if (d.gpu === null || d.gpu === undefined || !Number.isFinite(d.gpu)) return base;
      return { ...base, num: d.gpu.toFixed(0), unit: '%', percent: d.gpu, missing: false };
    }
    case 'power': {
      if (d.powerWatts === null || d.powerWatts === undefined || !Number.isFinite(d.powerWatts)) return base;
      const { num, unit } = splitNumUnit(formatWatts(d.powerWatts));
      return { ...base, num, unit, missing: false };
    }
    case 'traffic': {
      const down = typeof d.downRate === 'number' && Number.isFinite(d.downRate) ? formatRate(d.downRate) : null;
      const up = typeof d.upRate === 'number' && Number.isFinite(d.upRate) ? formatRate(d.upRate) : null;
      return { ...base, num: '', unit: '', missing: down === null && up === null, down, up };
    }
    case 'todayTraffic': {
      if (typeof d.todayTraffic !== 'number' || !Number.isFinite(d.todayTraffic)) return base;
      const { num, unit } = splitNumUnit(formatBytes(d.todayTraffic));
      return { ...base, num, unit, missing: false };
    }
    case 'todayPower': {
      if (d.todayPowerWh === null || d.todayPowerWh === undefined || !Number.isFinite(d.todayPowerWh)) return base;
      const { num, unit } = splitNumUnit(formatWh(d.todayPowerWh));
      return { ...base, num, unit, missing: false };
    }
  }
  return base;
}

/* ------------------------------------------------------------------ */
/* 微型图形                                                            */
/* ------------------------------------------------------------------ */

function MiniBar({ percent, tone }: { percent: number; tone: string | null }) {
  const pct = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  return (
    <span className="ov-minibar" aria-hidden="true">
      <span
        className="ov-minibar-fill"
        style={{ width: `${Math.max(2, pct)}%`, ...(tone ? { background: tone } : null) }}
      />
    </span>
  );
}

/** 上下行箭头：纯 CSS 三角，不依赖字体字形，像素尺寸统一。 */
function Arrow({ dir }: { dir: 'up' | 'down' }) {
  return <span className={`ov-arrow ov-arrow-${dir}`} aria-hidden="true" />;
}

/**
 * 各指标的数值槽宽度（单位 ch，tabular-nums 下 1ch 就是一位数字宽）。
 * 固定数值槽后，实时数据位数变化（9.9 -> 10.4、MB -> GB）不会把整条悬浮窗撑宽/挤窄。
 */
const NUM_WIDTH_CH: Record<OverlayItemKey, number> = {
  cpu: 5,
  mem: 3,
  gpu: 3,
  power: 4,
  traffic: 4,
  todayTraffic: 5,
  todayPower: 5,
};

function cellStyle(v: MetricView): React.CSSProperties {
  return {
    ['--ov-accent' as string]: v.color || 'var(--ov-color)',
    ['--ov-num-w' as string]: `${NUM_WIDTH_CH[v.key]}ch`,
  } as React.CSSProperties;
}

/* ------------------------------------------------------------------ */
/* 指标块 —— 各布局共用的语义内核                                       */
/* ------------------------------------------------------------------ */

interface MetricCellProps {
  v: MetricView;
  /** 用短标签（任务栏 / 矩阵等紧凑布局） */
  short?: boolean;
  /** 可选序号（OSD 行号） */
  index?: number;
  extraClass?: string;
}

function MetricCell({ v, short = false, index, extraClass }: MetricCellProps) {
  const label = short ? OVERLAY_ITEM_SHORT_LABEL[v.key] : v.label;
  const cls = ['ov-cell', `ov-cell-${v.key}`, v.missing ? 'ov-missing' : '', extraClass || ''].filter(Boolean).join(' ');
  const common: React.HTMLAttributes<HTMLSpanElement> & Record<string, unknown> = {
    className: cls,
    style: cellStyle(v),
    'data-ov-item': v.key,
    'data-ov-missing': v.missing ? 'true' : 'false',
    'data-ov-index': index === undefined ? undefined : String(index + 1).padStart(2, '0'),
    title:
      v.key === 'traffic'
        ? `${v.label} 下行 ${v.down || '—'} · 上行 ${v.up || '—'}`
        : v.sub
          ? `${v.label} ${v.num}${v.unit} · ${v.sub}`
          : `${v.label} ${v.num}${v.unit}`,
  };

  if (v.key === 'traffic') {
    const down = v.down ? splitNumUnit(v.down) : { num: '—', unit: PLACEHOLDER_UNIT.traffic };
    const up = v.up ? splitNumUnit(v.up) : { num: '—', unit: PLACEHOLDER_UNIT.traffic };
    return (
      <span {...common}>
        <span className="ov-label">{label}</span>
        <span className="ov-rates">
          <span className="ov-rate ov-rate-down">
            <Arrow dir="down" />
            <span className="ov-num">{down.num}</span>
            <span className="ov-unit">{down.unit}</span>
          </span>
          <span className="ov-rate ov-rate-up">
            <Arrow dir="up" />
            <span className="ov-num">{up.num}</span>
            <span className="ov-unit">{up.unit}</span>
          </span>
        </span>
      </span>
    );
  }

  return (
    <span {...common}>
      <span className="ov-label">{label}</span>
      <span className="ov-readout">
        <span className="ov-num">{v.num}</span>
        {v.unit ? <span className="ov-unit">{v.unit}</span> : null}
      </span>
      {v.sub ? <span className="ov-sub">{v.sub}</span> : null}
      {v.hasBar && v.percent !== null ? <MiniBar percent={v.percent} tone={v.color} /> : null}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* gauge 的历史微曲线                                                 */
/* ------------------------------------------------------------------ */

function seriesFor(key: OverlayItemKey, samples: OverlayData[]): number[] {
  const out: number[] = [];
  for (const d of samples) {
    let n: number | null | undefined;
    switch (key) {
      case 'cpu':
        n = d.cpu;
        break;
      case 'mem':
        n = d.memPercent;
        break;
      case 'gpu':
        n = d.gpu;
        break;
      case 'power':
        n = d.powerWatts;
        break;
      case 'traffic':
        n = (d.downRate || 0) + (d.upRate || 0);
        break;
      case 'todayTraffic':
        n = d.todayTraffic;
        break;
      case 'todayPower':
        n = d.todayPowerWh;
        break;
    }
    if (typeof n === 'number' && Number.isFinite(n)) out.push(n);
  }
  return out;
}

/** 真实历史微曲线：SVG polyline + 淡色面积，数据来自传入/累计的 OverlayData[]。 */
function Sparkline({ values, sparkKey }: { values: number[]; sparkKey: string }) {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length < 2) {
    return (
      <svg className="ov-spark ov-spark-empty" viewBox="0 0 120 30" preserveAspectRatio="none" aria-hidden="true" data-ov-spark={sparkKey}>
        <line x1="1" y1="24" x2="119" y2="24" strokeDasharray="2 3" />
      </svg>
    );
  }
  const hi = Math.max(...clean);
  const lo = Math.min(...clean);
  const span = hi - lo || 1;
  const xs = (i: number) => 1 + (i / (clean.length - 1)) * 118;
  const ys = (v: number) => 27 - ((v - lo) / span) * 23;
  const pts = clean.map((v, i) => `${xs(i).toFixed(1)},${ys(v).toFixed(1)}`).join(' ');
  const area = `M ${xs(0).toFixed(1)} 28 L ${clean.map((v, i) => `${xs(i).toFixed(1)} ${ys(v).toFixed(1)}`).join(' L ')} L ${xs(clean.length - 1).toFixed(1)} 28 Z`;
  return (
    <svg className="ov-spark" viewBox="0 0 120 30" preserveAspectRatio="none" aria-hidden="true" data-ov-spark={sparkKey} data-ov-spark-points={clean.length}>
      <path className="ov-spark-area" d={area} />
      <polyline className="ov-spark-line" points={pts} fill="none" />
      <circle className="ov-spark-dot" cx={xs(clean.length - 1)} cy={ys(clean[clean.length - 1])} r="1.8" />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* 六套桌面布局的容器                                                  */
/* ------------------------------------------------------------------ */

function InlineLayout({ views }: { views: MetricView[] }) {
  return (
    <div className="ov-inner ov-inline-row">
      {views.map((v, i) => (
        <MetricCell key={v.key} v={v} index={i} />
      ))}
    </div>
  );
}

function BlockLayout({ views }: { views: MetricView[] }) {
  return (
    <div className="ov-inner ov-block-grid">
      {views.map((v, i) => (
        <MetricCell key={v.key} v={v} index={i} />
      ))}
    </div>
  );
}

function StackLayout({ views }: { views: MetricView[] }) {
  return (
    <div className="ov-inner ov-stack-row">
      {views.map((v, i) => (
        <MetricCell key={v.key} v={v} index={i} />
      ))}
    </div>
  );
}

function OsdLayout({ views }: { views: MetricView[] }) {
  return (
    <div className="ov-osd">
      <div className="ov-osd-head" aria-hidden="true">
        <span className="ov-osd-mark" />
        <span className="ov-osd-title">NetScope</span>
        <span className="ov-osd-sub">OSD · LIVE</span>
      </div>
      <div className="ov-osd-list">
        {views.map((v, i) => (
          <MetricCell key={v.key} v={v} index={i} short={false} extraClass="ov-osd-row" />
        ))}
      </div>
    </div>
  );
}

function MatrixLayout({ views }: { views: MetricView[] }) {
  return (
    <div className="ov-inner ov-matrix-grid">
      {views.map((v, i) => (
        <MetricCell key={v.key} v={v} index={i} short />
      ))}
      <span className="ov-matrix-brand" aria-hidden="true">
        <span className="ov-matrix-brand-name">NETSCOPE</span>
        <span className="ov-matrix-brand-tag">REALTIME · 01</span>
      </span>
    </div>
  );
}

function GaugeHero({ v, values }: { v: MetricView; values: number[] }) {
  return (
    <span
      className={`ov-cell ov-cell-${v.key} ov-gauge-hero${v.missing ? ' ov-missing' : ''}`}
      style={cellStyle(v)}
      data-ov-item={v.key}
      data-ov-missing={v.missing ? 'true' : 'false'}
      title={`${v.label} ${v.num}${v.unit}${v.sub ? ' · ' + v.sub : ''}`}
    >
      <span className="ov-gauge-hero-head">
        <span className="ov-label">{v.label}</span>
        <span className="ov-gauge-state">占用率</span>
      </span>
      <span className="ov-readout">
        <span className="ov-num">{v.num}</span>
        <span className="ov-unit">{v.unit}</span>
      </span>
      <Sparkline values={values} sparkKey={v.key} />
      <span className="ov-gauge-foot">
        <span className="ov-sub">{v.sub || '最近 36 帧'}</span>
        {v.hasBar && v.percent !== null ? <MiniBar percent={v.percent} tone={v.color} /> : null}
      </span>
    </span>
  );
}

function GaugeLayout({ views, samples }: { views: MetricView[]; samples: OverlayData[] }) {
  const heroes = views.filter((v) => v.key === 'cpu' || v.key === 'mem' || v.key === 'gpu');
  const rest = views.filter((v) => v.key !== 'cpu' && v.key !== 'mem' && v.key !== 'gpu');
  return (
    <div className="ov-gauge-board">
      <div className="ov-gauge-head" aria-hidden="true">
        <span className="ov-gauge-title">NETSCOPE · TELEMETRY</span>
        <span className="ov-gauge-live">
          <span className="ov-gauge-live-dot" /> LIVE · {samples.length} SAMPLES
        </span>
      </div>
      {heroes.length > 0 ? (
        <div className="ov-gauge-heroes">
          {heroes.map((v) => (
            <GaugeHero key={v.key} v={v} values={seriesFor(v.key, samples)} />
          ))}
        </div>
      ) : null}
      {rest.length > 0 ? (
        <div className="ov-gauge-strip">
          {rest.map((v, i) => (
            <MetricCell key={v.key} v={v} index={i} extraClass="ov-gauge-stat" />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function TaskbarLayout({ views }: { views: MetricView[] }) {
  return (
    <div className="ov-inner ov-tb-grid">
      {views.map((v, i) => (
        <MetricCell key={v.key} v={v} index={i} short extraClass="ov-tb-cell" />
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 尺寸 tier：拖拽时按实际宽高实时重排（RESIZE OBSERVER）               */
/* ------------------------------------------------------------------ */

type DensityTier = 'wide' | 'compact';
interface DensityState {
  tier: DensityTier;
  fontSize: number;
}

function useDensityTier(
  rootRef: React.RefObject<HTMLDivElement | null>,
  layout: OverlayResolvedLayout,
  fontSize: number,
  itemCount: number,
  fill: boolean,
  hasWidth: boolean,
  hasHeight: boolean,
): DensityState {
  const [density, setDensity] = React.useState<DensityState>({
    tier: 'wide',
    fontSize: layout === 'taskbar' ? Math.min(fontSize, 13) : fontSize,
  });
  const rec = getOverlayLayoutRecommendedSize(layout, fontSize, itemCount);

  React.useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => {
      /* offsetWidth/offsetHeight 不受页面 transform:scale 影响（studio 预览会缩放）。 */
      const width = root.offsetWidth;
      const height = root.offsetHeight;
      if (!width || !height) return;
      /* 有效字号保护：用户把字号拉到超大、窗口又只有推荐尺寸的 5 成左右时，
         按真实宽高相对最小尺寸的比例缩回能容纳的字号（不藏项、不裁切）。
         任务栏固定槽位永远不超 13px；低于最小尺寸的 240px 人工极限不在此承诺。 */
      const cappedFontSize = layout === 'taskbar' ? Math.min(fontSize, 13) : fontSize;
      const need = getOverlayLayoutMinSize(layout, cappedFontSize, itemCount);
      /* 只对外部确定的尺寸轴做适配：fill=两轴都外部；手动 width/height=对应轴。
         自动 max-content 轴不能拿自己量出来的宽度反推字号（会形成缩字→变窄→再缩字反馈环）；
         该轴只允许被外层实际 viewport 限制。 */
      let fit = Infinity;
      if (fill || hasWidth) fit = Math.min(fit, width / need.width);
      else fit = Math.min(fit, (window.innerWidth || document.documentElement.clientWidth || width) / need.width);
      if (fill || hasHeight) fit = Math.min(fit, height / need.height);
      else fit = Math.min(fit, (window.innerHeight || document.documentElement.clientHeight || height) / need.height);
      const effectiveFontSize =
        fit < 0.98 ? Math.max(8, Math.floor(cappedFontSize * fit * 10) / 10) : cappedFontSize;
      let nextTier: DensityTier;
      /* 少于七项时直接使用疏排的宽版：内容本来就少，不需要四列紧凑回退。 */
      if (itemCount > 0 && itemCount < 7) {
        nextTier = 'wide';
      } else if (layout === 'taskbar') {
        nextTier = height < rec.height - 0.5 ? 'compact' : 'wide';
      } else {
        nextTier = width < rec.width - 0.5 ? 'compact' : 'wide';
      }
      setDensity((prev) =>
        prev.tier === nextTier && Math.abs(prev.fontSize - effectiveFontSize) < 0.05
          ? prev
          : { tier: nextTier, fontSize: effectiveFontSize },
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    window.addEventListener('resize', measure);
    let alive = true;
    if (document.fonts && typeof document.fonts.ready?.then === 'function') {
      void document.fonts.ready.then(() => {
        if (alive) measure();
      });
    }
    return () => {
      alive = false;
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [layout, rootRef, rec.height, rec.width, fontSize, itemCount, fill, hasWidth, hasHeight]);

  return density;
}

/* ------------------------------------------------------------------ */
/* OverlayWidget                                                       */
/* ------------------------------------------------------------------ */

function sameSample(a: OverlayData | undefined, b: OverlayData): boolean {
  if (!a) return false;
  return a.now === b.now && a.cpu === b.cpu && a.memPercent === b.memPercent && a.gpu === b.gpu && a.powerWatts === b.powerWatts && a.upRate === b.upRate && a.downRate === b.downRate;
}

export default function OverlayWidget({ config, data, fill = false, className, history }: OverlayWidgetProps) {
  const light = isLightColor(config.bgColor || config.color);
  const fontSize = Math.max(8, Number(config.fontSize) || 13);
  const layout: OverlayResolvedLayout = resolveOverlayLayout(config.displayStyle, config.mode);
  const items = (config.items || []).filter((k): k is OverlayItemKey => k in OVERLAY_ITEM_LABEL);
  const views = items.map((key) => buildMetricView(key, data, config));

  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const density = useDensityTier(rootRef, layout, fontSize, items.length, fill, Number(config.width) > 0, config.height !== null && config.height !== undefined && Number(config.height) > 0);
  const tier = density.tier;
  const effectiveFontSize = density.fontSize;

  /* 没有外部 history 时，组件自己把每次到来的 data 累计成尾部窗口（最多 36 帧）。 */
  const autoHistoryRef = React.useRef<OverlayData[]>([]);
  if (data) {
    const arr = autoHistoryRef.current;
    const last = arr[arr.length - 1];
    if (last && last.now === data.now) arr[arr.length - 1] = data;
    else if (!sameSample(last, data)) arr.push(data);
    while (arr.length > 36) arr.shift();
  }
  const samples = history && history.length ? history : autoHistoryRef.current;

  const viewport = typeof document !== 'undefined' ? document.documentElement?.clientWidth || window.innerWidth || 0 : 0;
  const requestedWidth = Number(config.width) > 0 ? Number(config.width) : 0;
  const boundedWidth = viewport > 0 && requestedWidth > viewport ? viewport : requestedWidth;
  const widthOverride = !fill && boundedWidth > 0 ? `${boundedWidth}px` : undefined;
  /* 自动宽高的 gauge 没有外部宽度可依：大字号下 58.5em 的自然宽会被 compact 的
     width:100% 压回容器宽，内容随之溢出。仅对七项自动 gauge 以最小尺寸保底
     （viewport 内 min），手动 width 或 fill 的尺寸轴不动。 */
  const autoGaugeMinWidth =
    layout === 'gauge' && items.length === 7 && !fill && requestedWidth <= 0
      ? `min(100vw, ${getOverlayLayoutMinSize(layout, fontSize, items.length).width}px)`
      : undefined;
  const heightOverride =
    !fill && config.height !== null && config.height !== undefined && Number(config.height) > 0
      ? `${Number(config.height)}px`
      : undefined;

  const cls = [
    'ov-root',
    `ov-${config.style}`,
    `ov-layout-${layout}`,
    config.mode === 'taskbar' ? 'ov-taskbar' : 'ov-float',
    light ? 'ov-light' : 'ov-dark',
    fill ? 'ov-fill' : '',
    className || '',
  ]
    .filter(Boolean)
    .join(' ');

  const stateProps = {
    'data-ov-root': '',
    'data-ov-layout': layout,
    'data-ov-mode': config.mode,
    'data-ov-tier': tier,
    'data-ov-count': String(items.length),
    'data-ov-font-size': String(effectiveFontSize),
  };

  let body: React.ReactNode;
  if (items.length === 0) {
    body = <span className="ov-empty">请在设置中选择显示内容</span>;
  } else if (layout === 'inline') {
    body = <InlineLayout views={views} />;
  } else if (layout === 'block') {
    body = <BlockLayout views={views} />;
  } else if (layout === 'stack') {
    body = <StackLayout views={views} />;
  } else if (layout === 'osd') {
    body = <OsdLayout views={views} />;
  } else if (layout === 'matrix') {
    body = <MatrixLayout views={views} />;
  } else if (layout === 'gauge') {
    body = <GaugeLayout views={views} samples={samples} />;
  } else {
    body = <TaskbarLayout views={views} />;
  }

  return (
    <div
      ref={rootRef}
      className={cls}
      role="status"
      aria-label={`NetScope 实时状态，${OVERLAY_LAYOUTS.find((l) => l.id === layout)?.label || '任务栏双排'}，${items.length} 项`}
      {...stateProps}
      style={{
        ['--ov-color' as string]: config.color,
        ['--ov-bg' as string]: hexToRgba(config.bgColor || '#0f172a', (config.bgOpacity ?? 86) / 100),
        ['--ov-font-size' as string]: `${effectiveFontSize}px`,
        ...(widthOverride ? { width: widthOverride } : null),
        ...(heightOverride ? { height: heightOverride } : null),
        ...(autoGaugeMinWidth ? { minWidth: autoGaugeMinWidth } : null),
      }}
    >
      {body}
    </div>
  );
}
