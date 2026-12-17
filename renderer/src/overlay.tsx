import React from 'react';
import { createRoot } from 'react-dom/client';
import { api } from './api';
import type { OverlayData, OverlayItemKey, OverlaySettings } from './types';
import { formatBytes, formatRate, formatWatts, formatWh } from './format';
import './overlay.css';

const ITEM_LABEL: Record<OverlayItemKey, string> = {
  cpu: 'CPU',
  mem: '内存',
  gpu: 'GPU',
  power: '功耗',
  traffic: '流量',
  todayTraffic: '今日流量',
  todayPower: '今日功耗',
};

function isLightColor(hex: string): boolean {
  const m = /^#([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.62;
}

function hexToRgba(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return `rgba(15, 23, 42, ${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function valueOf(key: OverlayItemKey, d: OverlayData | null): React.ReactNode {
  if (!d) return '—';
  switch (key) {
    case 'cpu':
      return d.cpu === null || d.cpu === undefined ? '—' : `${d.cpu.toFixed(1)}%`;
    case 'mem':
      if (d.memPercent === null || d.memPercent === undefined) return '—';
      return d.memUsedGb !== null && d.memTotalGb !== null
        ? `${d.memPercent.toFixed(0)}% · ${d.memUsedGb.toFixed(1)}/${d.memTotalGb.toFixed(1)}GB`
        : `${d.memPercent.toFixed(0)}%`;
    case 'gpu':
      return d.gpu === null || d.gpu === undefined ? '—' : `${d.gpu.toFixed(0)}%`;
    case 'power':
      return formatWatts(d.powerWatts);
    case 'traffic':
      return `↓${formatRate(d.downRate)} ↑${formatRate(d.upRate)}`;
    case 'todayTraffic':
      return formatBytes(d.todayTraffic);
    case 'todayPower':
      return d.todayPowerWh === null ? '—' : formatWh(d.todayPowerWh);
  }
}

function usagePercentOf(key: OverlayItemKey, d: OverlayData | null): number | null {
  if (!d) return null;
  if (key === 'cpu') return d.cpu;
  if (key === 'mem') return d.memPercent;
  if (key === 'gpu') return d.gpu;
  return null;
}

function usageColorOf(key: OverlayItemKey, d: OverlayData | null, config: OverlaySettings): string | null {
  const u = config.usageColor;
  if (!u?.enabled) return null;
  const pct = usagePercentOf(key, d);
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return null;
  if (pct >= u.highThreshold) return u.high;
  if (pct >= u.midThreshold) return u.mid;
  return u.low;
}

function Overlay() {
  const [config, setConfig] = React.useState<OverlaySettings | null>(null);
  const [data, setData] = React.useState<OverlayData | null>(null);

  React.useEffect(() => {
    let alive = true;
    api
      .getOverlayState()
      .then((s) => {
        if (!alive) return;
        setConfig(s.config);
        setData(s.data);
      })
      .catch(() => undefined);
    const offData = api.onOverlayData((d) => setData(d));
    const offConfig = api.onOverlayConfig((c) => setConfig(c));
    return () => {
      alive = false;
      offData();
      offConfig();
    };
  }, []);

  if (!config) return null;
  const light = isLightColor(config.bgColor || config.color);
  const cls = [
    'ov-root',
    `ov-${config.style}`,
    `ov-${config.displayStyle || 'inline'}`,
    config.mode === 'taskbar' ? 'ov-taskbar' : 'ov-float',
    light ? 'ov-light' : 'ov-dark',
  ].join(' ');
  return (
    <div
      className={cls}
      style={{
        ['--ov-color' as string]: config.color,
        ['--ov-bg' as string]: hexToRgba(config.bgColor || '#0f172a', (config.bgOpacity ?? 86) / 100),
        ['--ov-font-size' as string]: `${config.fontSize ?? 13}px`,
      }}
    >
      <div className="ov-inner">
        {config.items.length === 0 ? (
          <span className="ov-empty">请在设置中选择显示内容</span>
        ) : (
          config.items.map((key) => {
            const dynamicColor = usageColorOf(key, data, config);
            const color = dynamicColor || config.itemColors?.[key];
            return (
              <span className="ov-chip" key={key} style={color ? { color } : undefined}>
                <span className="ov-label">{ITEM_LABEL[key]}</span>
                <span className="ov-value">{valueOf(key, data)}</span>
              </span>
            );
          })
        )}
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Overlay />);
