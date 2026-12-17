import React from 'react';
import { Monitor, Palette, Type } from 'lucide-react';
import { api } from '../api';
import type { OverlayDisplayStyle, OverlayItemKey, OverlaySettings, OverlayUsageColor, Settings } from '../types';
import { SectionCard, Segmented, Toggle } from '../components';

interface Props {
  settings: Settings;
  onSettingsChanged: (s: Settings) => void;
  toast: (msg: string, tone?: 'ok' | 'err' | 'info') => void;
}

const OVERLAY_COLOR_PRESETS = [
  { color: '#38bdf8', name: '天蓝' },
  { color: '#22c55e', name: '翠绿' },
  { color: '#f59e0b', name: '琥珀' },
  { color: '#ef4444', name: '赤红' },
  { color: '#a855f7', name: '紫罗兰' },
  { color: '#e2e8f0', name: '象牙白' },
];

const OVERLAY_ITEMS: { key: OverlayItemKey; label: string }[] = [
  { key: 'cpu', label: 'CPU 占用' },
  { key: 'mem', label: '内存占用' },
  { key: 'gpu', label: 'GPU 占用' },
  { key: 'power', label: '实时功耗' },
  { key: 'traffic', label: '实时流量' },
  { key: 'todayTraffic', label: '今日总流量' },
  { key: 'todayPower', label: '今日总功耗' },
];

const OVERLAY_DISPLAY_STYLES: { value: OverlayDisplayStyle; label: string }[] = [
  { value: 'inline', label: '单行' },
  { value: 'block', label: '分块' },
  { value: 'stack', label: '双行' },
];

const USAGE_COLOR_PRESETS = [
  { name: '经典', low: '#22c55e', mid: '#f59e0b', high: '#ef4444' },
  { name: '蓝橙红', low: '#3b82f6', mid: '#f59e0b', high: '#ef4444' },
  { name: '青蓝紫', low: '#06b6d4', mid: '#6366f1', high: '#d946ef' },
  { name: '绿黄红', low: '#10b981', mid: '#eab308', high: '#dc2626' },
  { name: '冷暖', low: '#38bdf8', mid: '#fbbf24', high: '#fb7185' },
  { name: '冰火', low: '#67e8f9', mid: '#fde047', high: '#f97316' },
];

export default function OverlayPage({ settings, onSettingsChanged, toast }: Props) {
  const [saving, setSaving] = React.useState(false);
  const overlay = settings.overlay;
  const colors = overlay.itemColors ?? {};

  const updateOverlay = async (patch: Partial<OverlaySettings>) => {
    setSaving(true);
    try {
      const next = await api.updateSettings({ overlay: { ...settings.overlay, ...patch } });
      onSettingsChanged(next);
    } catch (e) {
      toast(`保存失败：${e instanceof Error ? e.message : String(e)}`, 'err');
    } finally {
      setSaving(false);
    }
  };

  const toggleOverlayItem = (key: OverlayItemKey) => {
    const has = overlay.items.includes(key);
    void updateOverlay({ items: has ? overlay.items.filter((x) => x !== key) : [...overlay.items, key] });
  };

  const setItemColor = (key: OverlayItemKey, color: string) => {
    void updateOverlay({ itemColors: { ...colors, [key]: color } });
  };

  const clearItemColor = (key: OverlayItemKey) => {
    const next = { ...colors };
    delete next[key];
    void updateOverlay({ itemColors: next });
  };

  const patchUsageColor = (patch: Partial<OverlayUsageColor>) => {
    void updateOverlay({ usageColor: { ...overlay.usageColor, ...patch } });
  };

  const autoWidth = Math.max(300, Math.min(920, 120 + overlay.items.length * 104));
  const autoHeight = overlay.mode === 'taskbar' ? 34 : 62;

  return (
    <div className="page-stack">
      <SectionCard
        title={
          <span className="title-with-icon">
            <Monitor size={17} /> 桌面悬浮窗
          </span>
        }
        subtitle="在桌面或任务栏上显示实时状态的小窗口；所有选项保存后立即生效。"
        extra={<span className="pill pill-plain">{overlay.enabled ? '已开启' : '已关闭'}</span>}
      >
        <div className="setting-rows">
          <div className="setting-row">
            <div>
              <div className="setting-row-title">启用桌面悬浮窗</div>
              <div className="setting-row-desc">开启后在屏幕上显示无边框的悬浮窗，实时显示 CPU、内存、GPU、功耗和流量。</div>
            </div>
            <Toggle checked={overlay.enabled} disabled={saving} onChange={(v) => void updateOverlay({ enabled: v })} />
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">显示模式</div>
              <div className="setting-row-desc">「桌面悬浮」可拖动到任意位置；「任务栏内」固定贴在主屏幕任务栏上。</div>
            </div>
            <Segmented
              value={overlay.mode}
              options={[
                { value: 'float', label: '桌面悬浮' },
                { value: 'taskbar', label: '任务栏内' },
              ]}
              onChange={(v) => void updateOverlay({ mode: v })}
              size="sm"
            />
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">显示内容</div>
              <div className="setting-row-desc">选择悬浮窗上显示的指标。</div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '6px 18px' }}>
              {OVERLAY_ITEMS.map((item) => (
                <label key={item.key} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input type="checkbox" checked={overlay.items.includes(item.key)} onChange={() => toggleOverlayItem(item.key)} />
                  {item.label}
                </label>
              ))}
            </div>
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">位置与锁定</div>
              <div className="setting-row-desc">
                桌面悬浮模式下，直接拖动悬浮窗即可调整位置（自动记住）。锁定位置后将不能再拖动。
                {overlay.mode === 'float' && (
                  <span>
                    {' '}
                    当前：{overlay.x === null || overlay.y === null ? '默认位置' : `x=${overlay.x}, y=${overlay.y}`}
                  </span>
                )}
              </div>
            </div>
            <div className="setting-row-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void updateOverlay({ x: null, y: null })}>
                恢复默认位置
              </button>
              <span>锁定位置</span>
              <Toggle checked={overlay.locked} onChange={(v) => void updateOverlay({ locked: v })} />
            </div>
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">样式</div>
              <div className="setting-row-desc">悬浮窗的描边与背景质感；背景颜色与透明度可在下方「外观与配色」中自定义。</div>
            </div>
            <Segmented
              value={overlay.style}
              options={[
                { value: 'glass', label: '玻璃' },
                { value: 'solid', label: '纯色' },
                { value: 'outline', label: '描边' },
              ]}
              onChange={(v) => void updateOverlay({ style: v })}
              size="sm"
            />
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">显示样式</div>
              <div className="setting-row-desc">单行：标签与数值同一行；分块：每项独立小卡片；双行：标签在上、数值在下。</div>
            </div>
            <Segmented
              value={overlay.displayStyle}
              options={OVERLAY_DISPLAY_STYLES}
              onChange={(v) => void updateOverlay({ displayStyle: v })}
              size="sm"
            />
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title={
          <span className="title-with-icon">
            <Palette size={17} /> 外观与配色
          </span>
        }
        subtitle="颜色、透明度、字体大小和背景尺寸均为独立设置，保存后立即应用到悬浮窗。"
      >
        <div className="setting-rows">
          <div className="setting-row">
            <div>
              <div className="setting-row-title">主题色（强调色）</div>
              <div className="setting-row-desc">用于悬浮窗的描边与高光。</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {OVERLAY_COLOR_PRESETS.map((c) => (
                <button
                  key={c.color}
                  type="button"
                  title={c.name}
                  aria-label={c.name}
                  onClick={() => void updateOverlay({ color: c.color })}
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: '50%',
                    background: c.color,
                    border: overlay.color === c.color ? '2px solid #1d4ed8' : '1px solid rgba(128,128,128,.45)',
                  }}
                />
              ))}
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                自定义
                <input type="color" value={overlay.color} onChange={(e) => void updateOverlay({ color: e.target.value })} />
              </label>
            </div>
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">背景颜色</div>
              <div className="setting-row-desc">悬浮窗的底色。</div>
            </div>
            <input type="color" value={overlay.bgColor} onChange={(e) => void updateOverlay({ bgColor: e.target.value })} />
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">背景透明度</div>
              <div className="setting-row-desc">0% 完全透明，100% 不透明。</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={overlay.bgOpacity}
                onChange={(e) => void updateOverlay({ bgOpacity: Number(e.target.value) })}
              />
              <span style={{ width: 42, textAlign: 'right' }}>{overlay.bgOpacity}%</span>
            </div>
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">每种显示信息的颜色</div>
              <div className="setting-row-desc">为每个显示项单独设置文字颜色；未设置时跟随主题。</div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '6px 18px' }}>
              {OVERLAY_ITEMS.map((item) => (
                <div key={item.key} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <span style={{ width: 70 }}>{item.label}</span>
                  <input
                    type="color"
                    value={colors[item.key] ?? '#ffffff'}
                    onChange={(e) => setItemColor(item.key, e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={!colors[item.key]}
                    onClick={() => clearItemColor(item.key)}
                    title="恢复为默认颜色"
                  >
                    默认
                  </button>
                </div>
              ))}
            </div>
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">占用率变色</div>
              <div className="setting-row-desc">
                开启后，CPU / 内存 / GPU 的数值按占用率自动变色：低于中阈用低色，达到中阈用中色，达到高阈用高色（占用率变色优先于上面的单项颜色）。
              </div>
            </div>
            <Toggle checked={overlay.usageColor.enabled} onChange={(v) => patchUsageColor({ enabled: v })} />
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">占用率颜色与阈值</div>
              <div className="setting-row-desc">可点预设一键套用，也可自定义三档颜色和阈值（百分比）。</div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {USAGE_COLOR_PRESETS.map((p) => (
                  <button
                    key={p.name}
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => patchUsageColor({ low: p.low, mid: p.mid, high: p.high })}
                    title={`${p.name}：低 ${p.low} / 中 ${p.mid} / 高 ${p.high}`}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, flexWrap: 'wrap' }}>
                <label>
                  低 <input type="color" value={overlay.usageColor.low} onChange={(e) => patchUsageColor({ low: e.target.value })} />
                </label>
                <label>
                  中 <input type="color" value={overlay.usageColor.mid} onChange={(e) => patchUsageColor({ mid: e.target.value })} />
                </label>
                <label>
                  高 <input type="color" value={overlay.usageColor.high} onChange={(e) => patchUsageColor({ high: e.target.value })} />
                </label>
                <label>
                  中阈
                  <input
                    type="number"
                    min={1}
                    max={99}
                    value={overlay.usageColor.midThreshold}
                    style={{ width: 52 }}
                    onChange={(e) => patchUsageColor({ midThreshold: Number(e.target.value) })}
                  />
                  %
                </label>
                <label>
                  高阈
                  <input
                    type="number"
                    min={2}
                    max={100}
                    value={overlay.usageColor.highThreshold}
                    style={{ width: 52 }}
                    onChange={(e) => patchUsageColor({ highThreshold: Number(e.target.value) })}
                  />
                  %
                </label>
              </div>
            </div>
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">字体大小</div>
              <div className="setting-row-desc">悬浮窗上数值文字的大小（8–30px）。</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="range"
                min={8}
                max={30}
                step={1}
                value={overlay.fontSize}
                onChange={(e) => void updateOverlay({ fontSize: Number(e.target.value) })}
              />
              <span style={{ width: 42, textAlign: 'right' }}>{overlay.fontSize}px</span>
            </div>
          </div>
          <div className="setting-row">
            <div>
              <div className="setting-row-title">背景大小</div>
              <div className="setting-row-desc">调整悬浮窗的宽度与高度；点「自动」恢复按显示内容自动计算尺寸。</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>宽 {overlay.width === null ? '自动' : `${overlay.width}px`}</span>
              <input
                type="range"
                min={240}
                max={1200}
                step={4}
                value={overlay.width ?? autoWidth}
                onChange={(e) => void updateOverlay({ width: Number(e.target.value) })}
              />
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void updateOverlay({ width: null })}>
                自动
              </button>
              <span>高 {overlay.height === null ? '自动' : `${overlay.height}px`}</span>
              <input
                type="range"
                min={20}
                max={200}
                step={2}
                value={overlay.height ?? autoHeight}
                onChange={(e) => void updateOverlay({ height: Number(e.target.value) })}
              />
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void updateOverlay({ height: null })}>
                自动
              </button>
            </div>
          </div>
        </div>
      </SectionCard>

      <div style={{ color: 'var(--muted)', fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
        <Type size={13} /> 所有悬浮窗设置只保存在本机，修改后立即应用，无需重启。
      </div>
    </div>
  );
}
