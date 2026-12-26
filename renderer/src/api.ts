import type {
  AppTrafficDetail,
  AppMeta,
  CaptureSummary,
  ClashStatus,
  HardwareSummary,
  LiveData,
  OverlayInteractRequest,
  OverlayInteractResult,
  OverlayMetrics,
  OverlayData,
  OverlaySettings,
  OverlayState,
  OverlayStatus,
  Overview,
  PeriodStats,
  PowerSummary,
  RangeQuery,
  RiskResponse,
  SeriesResponse,
  Settings,
  StorageData,
  StorageStats,
  TrafficLimitRule,
  TrafficLimitState,
  TrafficSummary,
} from './types';

export interface VergeApi {
  getSettings(): Promise<{ settings: Settings; meta: AppMeta }>;
  updateSettings(patch: Partial<Settings>): Promise<Settings>;
  openDataDir(): Promise<string>;
  chooseDataDir(): Promise<{ canceled: boolean; path?: string }>;
  changeDataDir(target: string): Promise<{ ok: boolean; error?: string; dataDir?: string }>;
  clearData(): Promise<StorageStats>;
  exportCsv(payload: { fileName: string; content: string; filePath?: string }): Promise<{ canceled: boolean; path?: string }>;
  restartCapture(): Promise<CaptureSummary>;
  getOverview(): Promise<Overview>;
  getTraffic(query: RangeQuery): Promise<TrafficSummary>;
  getTrafficDetail(appId: string, query: RangeQuery): Promise<AppTrafficDetail | null>;
  getTrafficSeries(
    query: RangeQuery,
    appIds: string[],
  ): Promise<
    SeriesResponse<{
      up: number[];
      down: number[];
      ownUp: number[];
      ownDown: number[];
      systemUp: number[];
      systemDown: number[];
    }>
  >;
  getPower(query: RangeQuery): Promise<PowerSummary>;
  getPowerSeries(query: RangeQuery, appIds: string[]): Promise<SeriesResponse<{ total: number[] }>>;
  getHardware(query: RangeQuery): Promise<HardwareSummary>;
  getLive(): Promise<LiveData>;
  getStorage(): Promise<StorageData>;
  getPeriodStats(days: number): Promise<PeriodStats>;
  getRisk(query: RangeQuery): Promise<RiskResponse>;
  getTrafficLimits(): Promise<TrafficLimitState>;
  saveTrafficLimits(rules: TrafficLimitRule[]): Promise<TrafficLimitState>;
  getOverlayState(): Promise<OverlayState>;
  updateOverlay(patch: Partial<OverlaySettings>): Promise<OverlaySettings>;
  allowTaskbarDrag(): Promise<boolean>;
  /** 可选：旧版 preload 没有这个通道（由 api 包装层守卫） */
  getOverlayStatus?(): Promise<OverlayStatus>;
  onOverlayStatus?(cb: (status: OverlayStatus) => void): () => void;
  overlayInteract?(req: OverlayInteractRequest): Promise<OverlayInteractResult>;
  reportOverlayMetrics?(metrics: OverlayMetrics): void;
  quitApp(): Promise<void>;
  getIcons(paths: string[]): Promise<Record<string, string | null>>;
  refreshClash(): Promise<ClashStatus>;
  minimizeWindow(): void;
  toggleMaximize(): void;
  closeWindow(): void;
  isMaximized(): Promise<boolean>;
  onMaximizedChange(cb: (maximized: boolean) => void): () => void;
  onOverlayData(cb: (data: OverlayData) => void): () => void;
  onOverlayConfig(cb: (config: OverlaySettings) => void): () => void;
  onSettingsChanged(cb: (settings: Settings) => void): () => void;
}

declare global {
  interface Window {
    netscope: VergeApi;
  }
}

const ns: VergeApi = window.netscope;

/**
 * Thin facade over the preload bridge. Keeps direct method references so the
 * renderer can spread them safely, and guards optional new IPC methods so an
 * older helper/preload cannot crash the whole UI.
 */
export const api: VergeApi = {
  ...ns,
  getTrafficDetail: (appId: string, query: RangeQuery): Promise<AppTrafficDetail | null> => {
    if (typeof ns.getTrafficDetail === 'function') return ns.getTrafficDetail(appId, query);
    return Promise.reject(new Error('当前版本主进程尚未提供 getTrafficDetail 接口'));
  },
  getHardware: (query: RangeQuery): Promise<HardwareSummary> => {
    if (typeof ns.getHardware === 'function') return ns.getHardware(query);
    return Promise.reject(new Error('当前版本主进程尚未提供 getHardware 接口'));
  },
  refreshClash: (): Promise<ClashStatus> => ns.refreshClash(),
  getPeriodStats: (days: number): Promise<PeriodStats> => {
    if (typeof ns.getPeriodStats === 'function') return ns.getPeriodStats(days);
    return Promise.reject(new Error('当前版本主进程尚未提供 getPeriodStats 接口'));
  },
  getRisk: (query: RangeQuery): Promise<RiskResponse> => {
    if (typeof ns.getRisk === 'function') return ns.getRisk(query);
    return Promise.reject(new Error('当前版本主进程尚未提供 getRisk 接口'));
  },
  getTrafficLimits: (): Promise<TrafficLimitState> => {
    if (typeof ns.getTrafficLimits === 'function') return ns.getTrafficLimits();
    return Promise.reject(new Error('当前版本主进程尚未提供 getTrafficLimits 接口'));
  },
  saveTrafficLimits: (rules: TrafficLimitRule[]): Promise<TrafficLimitState> => {
    if (typeof ns.saveTrafficLimits === 'function') return ns.saveTrafficLimits(rules);
    return Promise.reject(new Error('当前版本主进程尚未提供 saveTrafficLimits 接口'));
  },
  getOverlayState: (): Promise<OverlayState> => {
    if (typeof ns.getOverlayState === 'function') return ns.getOverlayState();
    return Promise.reject(new Error('当前版本主进程尚未提供 getOverlayState 接口'));
  },
  updateOverlay: (patch: Partial<OverlaySettings>): Promise<OverlaySettings> => {
    if (typeof ns.updateOverlay === 'function') return ns.updateOverlay(patch);
    return Promise.reject(new Error('当前版本主进程尚未提供 updateOverlay 接口'));
  },
  getOverlayStatus: (): Promise<OverlayStatus> => {
    if (typeof ns.getOverlayStatus === 'function') return ns.getOverlayStatus();
    return Promise.reject(new Error('当前版本主进程尚未提供 getOverlayStatus 接口'));
  },
  allowTaskbarDrag: (): Promise<boolean> => ns.allowTaskbarDrag?.() ?? Promise.resolve(false),
  onOverlayStatus: (cb: (status: OverlayStatus) => void): (() => void) => {
    if (typeof ns.onOverlayStatus === 'function') return ns.onOverlayStatus(cb);
    return () => undefined;
  },
  overlayInteract: (req: OverlayInteractRequest): Promise<OverlayInteractResult> => {
    if (typeof ns.overlayInteract === 'function') return ns.overlayInteract(req);
    return Promise.reject(new Error('当前版本主进程尚未提供 overlayInteract 接口'));
  },
  reportOverlayMetrics: (metrics: OverlayMetrics): void => {
    if (typeof ns.reportOverlayMetrics === 'function') ns.reportOverlayMetrics(metrics);
  },
  quitApp: (): Promise<void> => {
    if (typeof ns.quitApp === 'function') return ns.quitApp();
    return Promise.reject(new Error('当前版本主进程尚未提供 quitApp 接口'));
  },
  chooseDataDir: (): Promise<{ canceled: boolean; path?: string }> => {
    if (typeof ns.chooseDataDir === 'function') return ns.chooseDataDir();
    return Promise.reject(new Error('当前版本主进程尚未提供 chooseDataDir 接口'));
  },
  changeDataDir: (target: string): Promise<{ ok: boolean; error?: string; dataDir?: string }> => {
    if (typeof ns.changeDataDir === 'function') return ns.changeDataDir(target);
    return Promise.reject(new Error('当前版本主进程尚未提供 changeDataDir 接口'));
  },
};
