import React from 'react';
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Info, Loader2, X } from 'lucide-react';
import type { RangePreset, RangeQuery } from './types';
import {
  addDaysKey,
  fallbackColor,
  formatBytes,
  formatPercent,
  pad2,
  retentionMinDateKey,
  sourceLabel,
  sourceTone,
  todayKey,
} from './format';

/* ------------------------------------------------------------------ */
/* App icon                                                            */
/* ------------------------------------------------------------------ */

export function AppIcon({
  name,
  path,
  icons,
  size = 32,
}: {
  name: string;
  path?: string | null;
  icons: Record<string, string | null>;
  size?: number;
}) {
  const src = path ? icons[path] : null;
  const [broken, setBroken] = React.useState(false);
  React.useEffect(() => setBroken(false), [src]);
  if (src && !broken) {
    return (
      <img
        className="app-icon-img"
        src={src}
        alt=""
        width={size}
        height={size}
        style={{ width: size, height: size }}
        onError={() => setBroken(true)}
      />
    );
  }
  const letter = (name || '?').replace(/\.(exe|dll|msi)$/i, '').trim().charAt(0).toUpperCase() || '?';
  return (
    <span
      className="app-icon-fallback"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.44), background: fallbackColor(name || '?') }}
    >
      {letter}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Segmented control                                                   */
/* ------------------------------------------------------------------ */

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  size = 'md',
}: {
  value: T;
  options: { value: T; label: React.ReactNode; disabled?: boolean; title?: string }[];
  onChange: (v: T) => void;
  size?: 'sm' | 'md';
}) {
  return (
    <div className={`segmented segmented-${size}`} role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={value === o.value}
          disabled={o.disabled}
          title={o.title}
          className={`segmented-item ${value === o.value ? 'active' : ''}`}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Range picker                                                        */
/* ------------------------------------------------------------------ */

export function RangePicker({
  query,
  onChange,
  retentionDays,
}: {
  query: RangeQuery;
  onChange: (q: RangeQuery) => void;
  retentionDays: number;
}) {
  const today = todayKey();
  const minKey = retentionMinDateKey(retentionDays);
  const active: RangePreset = query.preset ?? 'today';
  const [lastNDraft, setLastNDraft] = React.useState(() => (query.preset === 'lastN' ? String(query.days ?? 14) : '14'));
  const [lastNInvalid, setLastNInvalid] = React.useState(false);

  React.useEffect(() => {
    if (query.preset === 'lastN' && typeof query.days === 'number') setLastNDraft(String(query.days));
  }, [query.preset, query.days]);

  const applyLastN = () => {
    const n = Number(lastNDraft);
    if (!Number.isInteger(n) || n < 1 || n > 36500) {
      setLastNInvalid(true);
      return;
    }
    setLastNInvalid(false);
    onChange({ preset: 'lastN', days: n });
  };

  const presets: { id: RangePreset; label: string; need: number }[] = [
    { id: 'today', label: '今日', need: 1 },
    { id: 'yesterday', label: '昨日', need: 2 },
    { id: 'last7', label: '近 7 天', need: 7 },
    { id: 'last30', label: '近 30 天', need: 30 },
  ];

  const pickCustom = () => {
    let from = query.from ?? addDaysKey(today, -6);
    if (from < minKey) from = minKey;
    if (from > today) from = today;
    let to = query.to ?? today;
    if (to > today) to = today;
    if (to < from) to = from;
    onChange({ preset: 'custom', from, to });
  };

  const setFrom = (v: string) => {
    if (!v) return;
    let from = v < minKey ? minKey : v > today ? today : v;
    const to = query.to && query.to >= from ? query.to : from;
    onChange({ preset: 'custom', from, to });
  };
  const setTo = (v: string) => {
    if (!v) return;
    let to = v > today ? today : v < minKey ? minKey : v;
    const from = query.from && query.from <= to ? query.from : to;
    onChange({ preset: 'custom', from, to });
  };

  return (
    <div className="range-picker">
      <div className="range-tabs">
        {presets.map((p) => {
          const disabled = retentionDays < p.need;
          return (
            <button
              key={p.id}
              type="button"
              className={`range-tab ${active === p.id ? 'active' : ''}`}
              disabled={disabled}
              title={disabled ? `当前仅保留 ${retentionDays} 天数据，可在「设置」中调整保留天数` : undefined}
              onClick={() => onChange({ preset: p.id })}
            >
              {p.label}
            </button>
          );
        })}
        <button
          type="button"
          className={`range-tab ${active === 'custom' ? 'active' : ''}`}
          onClick={pickCustom}
        >
          自定义
        </button>
        <span className={`range-lastn ${active === 'lastN' ? 'active' : ''}`}>
          <span className="range-lastn-label">最近</span>
          <input
            type="number"
            className={`range-lastn-input ${lastNInvalid ? 'invalid' : ''}`}
            aria-label="最近天数"
            min={1}
            max={36500}
            value={lastNDraft}
            title="输入 1–36500 的整数天数"
            onChange={(e) => {
              setLastNDraft(e.target.value);
              if (lastNInvalid) setLastNInvalid(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                applyLastN();
              }
            }}
          />
          <span className="range-lastn-unit">天</span>
          <button type="button" className="range-tab range-lastn-apply" onClick={applyLastN}>
            应用
          </button>
        </span>
      </div>
      {active === 'lastN' && (
        <div className="range-lastn-current">当前选择：最近 {query.days ?? lastNDraft} 天</div>
      )}
      {active === 'custom' && (
        <div className="range-custom">
          <input
            type="date"
            value={query.from ?? minKey}
            min={minKey}
            max={today}
            onChange={(e) => setFrom(e.target.value)}
          />
          <span className="range-custom-sep">至</span>
          <input
            type="date"
            value={query.to ?? today}
            min={minKey}
            max={today}
            onChange={(e) => setTo(e.target.value)}
          />
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Toggle                                                              */
/* ------------------------------------------------------------------ */

export function Toggle({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      className={`toggle ${checked ? 'on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle-knob" />
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Cards / tiles                                                       */
/* ------------------------------------------------------------------ */

export function SectionCard({
  title,
  subtitle,
  extra,
  children,
  className = '',
  bodyClass = '',
}: {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  extra?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClass?: string;
}) {
  return (
    <section className={`card ${className}`}>
      {(title || extra) && (
        <header className="card-head">
          <div className="card-head-text">
            {title && <h3 className="card-title">{title}</h3>}
            {subtitle && <p className="card-subtitle">{subtitle}</p>}
          </div>
          {extra && <div className="card-extra">{extra}</div>}
        </header>
      )}
      <div className={`card-body ${bodyClass}`}>{children}</div>
    </section>
  );
}

export function StatTile({
  label,
  value,
  sub,
  icon,
  tone = 'default',
}: {
  label: React.ReactNode;
  value: React.ReactNode;
  sub?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: 'default' | 'down' | 'up' | 'power' | 'accent';
}) {
  return (
    <div className={`stat-tile tone-${tone}`}>
      <div className="stat-tile-top">
        <span className="stat-label">{label}</span>
        {icon && <span className="stat-icon">{icon}</span>}
      </div>
      <div className="stat-value">{value}</div>
      {sub !== undefined && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  desc,
  children,
}: {
  icon?: React.ReactNode;
  title: string;
  desc?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="empty-state">
      {icon && <div className="empty-icon">{icon}</div>}
      <div className="empty-title">{title}</div>
      {desc && <div className="empty-desc">{desc}</div>}
      {children}
    </div>
  );
}

export function Spinner({ size = 16 }: { size?: number }) {
  return <Loader2 className="spin" size={size} />;
}

export function StatusDot({ tone }: { tone: 'ok' | 'warn' | 'err' | 'idle' }) {
  return <span className={`status-dot dot-${tone}`} />;
}

/* ------------------------------------------------------------------ */
/* Modal                                                               */
/* ------------------------------------------------------------------ */

export function Modal({
  open,
  title,
  children,
  onClose,
  footer,
  width = 460,
}: {
  open: boolean;
  title: React.ReactNode;
  children: React.ReactNode;
  onClose: () => void;
  footer?: React.ReactNode;
  width?: number;
}) {
  if (!open) return null;
  return (
    <div className="modal-mask" onMouseDown={onClose}>
      <div className="modal" style={{ width }} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = '确认',
  danger,
  busy,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message: React.ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy && <Spinner size={14} />}
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="confirm-message">{message}</div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Inline notice                                                       */
/* ------------------------------------------------------------------ */

export function Notice({
  tone = 'info',
  children,
  icon,
}: {
  tone?: 'info' | 'warn' | 'ok' | 'err';
  children: React.ReactNode;
  icon?: React.ReactNode;
}) {
  const fallback =
    tone === 'warn' || tone === 'err' ? <AlertTriangle size={15} /> : tone === 'ok' ? <CheckCircle2 size={15} /> : <Info size={15} />;
  return (
    <div className={`notice notice-${tone}`}>
      <span className="notice-icon">{icon ?? fallback}</span>
      <div className="notice-text">{children}</div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Recharts tooltip                                                    */
/* ------------------------------------------------------------------ */

export interface TipRow {
  label: string;
  value: string;
  color?: string;
}

export function ChartTip({
  active,
  payload,
  label,
  format,
  title,
}: {
  active?: boolean;
  payload?: { name?: string; value?: number; color?: string; dataKey?: string; payload?: Record<string, unknown> }[];
  label?: string | number;
  format?: (entry: { name?: string; value?: number; dataKey?: string; payload?: Record<string, unknown> }) => TipRow | null;
  title?: string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const rows: TipRow[] = [];
  for (const p of payload) {
    if (p.value === undefined || p.value === null) continue;
    const row = format
      ? format({ name: p.name, value: Number(p.value), dataKey: p.dataKey, payload: p.payload })
      : { label: p.name ?? '', value: String(p.value), color: p.color };
    if (row) rows.push(row);
  }
  if (rows.length === 0) return null;
  return (
    <div className="chart-tip">
      <div className="chart-tip-title">{title ?? label}</div>
      {rows.map((r, i) => (
        <div className="chart-tip-row" key={i}>
          {r.color && <span className="chart-tip-dot" style={{ background: r.color }} />}
          <span className="chart-tip-label">{r.label}</span>
          <span className="chart-tip-value">{r.value}</span>
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Small pager (for long tables)                                       */
/* ------------------------------------------------------------------ */

export function usePaged<T>(items: T[], pageSize: number) {
  const [page, setPage] = React.useState(1);
  const pages = Math.max(1, Math.ceil(items.length / pageSize));
  React.useEffect(() => {
    if (page > pages) setPage(pages);
  }, [page, pages]);
  const safePage = Math.min(page, pages);
  const slice = items.slice((safePage - 1) * pageSize, safePage * pageSize);
  return { page: safePage, pages, slice, setPage };
}

export function Pager({
  page,
  pages,
  onChange,
  total,
}: {
  page: number;
  pages: number;
  onChange: (p: number) => void;
  total?: number;
}) {
  if (pages <= 1) return null;
  return (
    <div className="pager">
      {total !== undefined && <span className="pager-total">共 {total} 项</span>}
      <button type="button" className="icon-btn" disabled={page <= 1} onClick={() => onChange(page - 1)} aria-label="上一页">
        <ChevronLeft size={16} />
      </button>
      <span className="pager-info">
        {page} / {pages}
      </span>
      <button type="button" className="icon-btn" disabled={page >= pages} onClick={() => onChange(page + 1)} aria-label="下一页">
        <ChevronRight size={16} />
      </button>
    </div>
  );
}

export function safeDateInput(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/* ------------------------------------------------------------------ */
/* v1.1: source badge (实测 / 估算 / 实测+估算 / 不可用)                 */
/* ------------------------------------------------------------------ */

export function SourceBadge({
  source,
  label,
  title,
}: {
  source: string | null | undefined;
  label?: string;
  title?: string;
}) {
  const tone = sourceTone(source);
  return (
    <span className={`pill pill-${tone} source-badge`} title={title ?? `数据来源：${label ?? sourceLabel(source)}`}>
      {label ?? sourceLabel(source)}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* v1.1: proxy vs direct split bar                                     */
/* ------------------------------------------------------------------ */

export function SplitBar({
  a,
  b,
  aLabel = '代理',
  bLabel = '直连',
  aColor = 'var(--accent)',
  bColor = 'var(--up)',
  height = 8,
  showLabels = true,
  className = '',
}: {
  a: number;
  b: number;
  aLabel?: string;
  bLabel?: string;
  aColor?: string;
  bColor?: string;
  height?: number;
  showLabels?: boolean;
  className?: string;
}) {
  const total = Math.max(0, a) + Math.max(0, b);
  const pa = total > 0 ? (Math.max(0, a) / total) * 100 : 0;
  const pb = total > 0 ? 100 - pa : 0;
  return (
    <div className={`split-bar-wrap ${className}`.trim()}>
      <div
        className="split-bar"
        style={{ height }}
        role="img"
        aria-label={`${aLabel} ${formatPercent(total > 0 ? a : 0, total)}，${bLabel} ${formatPercent(total > 0 ? b : 0, total)}`}
      >
        {total > 0 ? (
          <>
            {pa > 0 && <span className="split-seg" style={{ width: `${pa}%`, background: aColor }} />}
            {pb > 0 && <span className="split-seg" style={{ width: `${pb}%`, background: bColor }} />}
          </>
        ) : null}
      </div>
      {showLabels && (
        <div className="split-legend">
          <span className="split-legend-item">
            <i style={{ background: aColor }} />
            {aLabel} <b>{total > 0 ? formatPercent(a, total) : '0%'}</b>
            <em>{formatBytes(a)}</em>
          </span>
          <span className="split-legend-item">
            <i style={{ background: bColor }} />
            {bLabel} <b>{total > 0 ? formatPercent(b, total) : '0%'}</b>
            <em>{formatBytes(b)}</em>
          </span>
        </div>
      )}
    </div>
  );
}
