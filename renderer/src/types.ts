export type RangePreset = 'today' | 'yesterday' | 'last7' | 'last30' | 'custom' | 'lastN';

export interface RangeQuery {
  preset?: RangePreset;
  from?: string;
  to?: string;
  /** preset = 'lastN' 时表示最近 N 天（含今天），1..36500。 */
  days?: number;
}

export interface RangeDay {
  dateKey: string;
  startMinute: number;
  endMinute: number;
  label: string;
  dayOfMonth: number;
  weekday: string;
}

export interface ResolvedRange {
  preset: string;
  fromMinute: number;
  toMinute: number;
  fromDate: string;
  toDate: string;
  days: RangeDay[];
  granularity: 'hour' | 'day';
  singleDay: boolean;
}

export interface TrafficBucket {
  key: string;
  label: string;
  startMinute: number;
  up: number;
  down: number;
  total: number;
  proxyUp: number;
  proxyDown: number;
  directUp: number;
  directDown: number;
  /** 本软件 ETW 实测部分 */
  ownUp?: number;
  ownDown?: number;
  /** 系统记录（SRUM）回填部分 */
  systemUp?: number;
  systemDown?: number;
}

export interface TrafficApp {
  appId: string;
  name: string;
  path: string | null;
  up: number;
  down: number;
  total: number;
  share: number;
  proxyUp: number;
  proxyDown: number;
  directUp: number;
  directDown: number;
  ownUp?: number;
  ownDown?: number;
  ownTotal?: number;
  systemUp?: number;
  systemDown?: number;
  systemTotal?: number;
}

export interface TrafficSummary {
  range: ResolvedRange;
  buckets: TrafficBucket[];
  apps: TrafficApp[];
  totalUp: number;
  totalDown: number;
  total: number;
  proxyUp: number;
  proxyDown: number;
  proxyTotal: number;
  directUp: number;
  directDown: number;
  directTotal: number;
  peak: { label: string; total: number } | null;
  /** range 内由 Windows 系统记录回填的字节数（本软件 ETW 已记录的分钟不计入）。 */
  systemUpBytes?: number;
  systemDownBytes?: number;
  ownUpBytes?: number;
  ownDownBytes?: number;
  ownTotal?: number;
  systemTotal?: number;
  systemRecordsEnabled?: boolean;
  /** 本软件自有流量记录的起点（epoch 分钟）；系统记录只回填此前的时段。 */
  trafficSinceMinute?: number;
}

export interface AppTrafficDetailMinute {
  minute: number;
  up: number;
  down: number;
  total: number;
  proxyUp: number;
  proxyDown: number;
}

export interface AppTrafficDetail {
  range: ResolvedRange;
  app: TrafficApp;
  buckets: TrafficBucket[];
  minutes: AppTrafficDetailMinute[];
  /** 按远端地址汇总的连接级流量去向（v1.2.4 起采集，旧历史没有此数据） */
  connections: AppConnectionEndpoint[];
}

export interface AppConnectionEndpoint {
  remoteIp: string;
  remotePort: number;
  proto: string;
  isProxy: boolean;
  up: number;
  down: number;
  total: number;
  activeMinutes: number;
  firstMinute: number;
  lastMinute: number;
}

export interface PowerBucket {
  key: string;
  label: string;
  startMinute: number;
  totalMj: number;
  cpuMj: number;
  displayMj: number;
  diskMj: number;
  netMj: number;
  otherMj: number;
  activeMs: number;
}

export interface PowerApp {
  appId: string;
  name: string;
  path: string | null;
  totalMj: number;
  cpuMj: number;
  displayMj: number;
  diskMj: number;
  netMj: number;
  otherMj: number;
  activeMs: number;
  share: number;
}

export interface PowerSummary {
  range: ResolvedRange;
  buckets: PowerBucket[];
  apps: PowerApp[];
  totalMj: number;
  cpuMj: number;
  displayMj: number;
  diskMj: number;
  netMj: number;
  otherMj: number;
  activeMs: number;
  peak: { label: string; totalMj: number } | null;
  systemRecordsEnabled?: boolean;
}

/* ------------------------------------------------------------------ */
/* Hardware / whole-machine power (v1.1)                               */
/* ------------------------------------------------------------------ */

export type HardwareSource = 'measured' | 'estimated' | 'unavailable';
export type HardwareSummarySource = 'measured' | 'estimated' | 'mixed';

export interface HardwareComponentSummary {
  id: string;
  component: string;
  label: string;
  energyWh: number;
  avgWatts: number;
  maxWatts: number;
  peakWatts: number;
  source: HardwareSummarySource | 'unavailable';
  tempC: number | null;
  share: number;
}

export interface HardwareBucket {
  key: string;
  label: string;
  startMinute: number;
  /** Per-component average watts for this bucket (W). */
  components: Record<string, number>;
  totalWh: number;
  avgWatts: number;
  maxWatts: number;
  energyWh: number;
}

export interface HardwareSummary {
  range: ResolvedRange;
  buckets: HardwareBucket[];
  components: HardwareComponentSummary[];
  totalWh: number;
  avgWatts: number;
  maxWatts: number;
  energyWh?: number;
  peakWatts?: number;
  measuredComponents: string[];
  estimatedComponents: string[];
  hasData: boolean;
  available: boolean;
  active: boolean;
  backend: string;
  error: string | null;
  sampleCount: number;
  battery: HardwareBattery | null;
  /** 本软件硬件采样缺失的分钟，由系统能耗记录折算补齐的部分。 */
  systemFallbackWh?: number;
  systemFallbackMinutes?: number;
  systemRecordsEnabled?: boolean;
}

export interface HardwareLiveComponent {
  id: string;
  label: string;
  watts: number;
  source: HardwareSource;
  tempC: number | null;
  detail?: string;
}

export interface HardwareBattery {
  hasBattery: boolean;
  acOnline: boolean;
  percent: number;
  rateW: number;
  source?: string;
  detail?: string;
}

export interface HardwareLive {
  ts: number;
  totalWatts: number;
  components: HardwareLiveComponent[];
  battery: HardwareBattery;
  sensors?: Record<string, unknown>;
}

export interface HardwareStatus {
  available: boolean;
  active: boolean;
  error: string | null;
  backend: string;
  totalWatts: number;
  lastSampleAt: number;
  sampleCount: number;
  components: HardwareLiveComponent[];
  battery: HardwareBattery;
  sensors?: Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* Network / proxy detection (v1.1)                                    */
/* ------------------------------------------------------------------ */

export interface ProxyDetectionStatus {
  ports: number[];
  sources: string[];
  detected: { name: string; pid: number; ports: number[] }[];
  cores: { pid: number; name: string }[];
  updatedAt: number;
}

export interface NetworkAdapter {
  name: string;
  description: string;
  type: string;
  status: string;
  ipv4: string[];
  ipv6: string[];
  gateways: string[];
}

export interface NetworkInfo {
  primary: string;
  primaryIpv4: string;
  gateway: string;
  hasGateway: boolean;
  adapters: NetworkAdapter[];
}

export interface StorageStats {
  trafficRows: number;
  powerRows: number;
  appCount: number;
  trafficMinMinute: number | null;
  trafficMaxMinute: number | null;
  powerMinMinute: number | null;
  powerMaxMinute: number | null;
  hardwareRows?: number;
  hardwareMinMinute?: number | null;
  hardwareMaxMinute?: number | null;
  systemTrafficRows?: number;
  systemMinMinute?: number;
  systemMaxMinute?: number;
  dbBytes: number;
  file: string;
}

export type OverlayMode = 'float' | 'taskbar';
export type OverlayStyle = 'glass' | 'solid' | 'outline';
/** v1.2 六种布局：前三项与旧版同名，旧配置可直接沿用。 */
export type OverlayDisplayStyle = 'inline' | 'block' | 'stack' | 'osd' | 'matrix' | 'gauge';
export type OverlayItemKey = 'cpu' | 'mem' | 'gpu' | 'power' | 'traffic' | 'todayTraffic' | 'todayPower';
export type OverlayLayoutId = OverlayDisplayStyle;
export type OverlayTaskbarPosition = 'auto' | 'left' | 'right' | 'custom';
export interface OverlayTaskbarPlacementState {
  mode: OverlayTaskbarPosition;
  ratio?: number;
  offset?: number;
}
export type OverlayResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
export type OverlayInteraction = 'idle' | 'resizing' | 'moving' | 'taskbar-dragging';

export interface OverlayInteractRequest {
  type:
    | 'resize-start'
    | 'resize-move'
    | 'resize-end'
    | 'move-start'
    | 'move-move'
    | 'move-end'
    | 'taskbar-drag-start'
    | 'taskbar-drag-move'
    | 'taskbar-drag-end'
    | 'reset-size'
    | 'reset-position'
    | 'set-locked';
  edge?: OverlayResizeEdge;
  locked?: boolean;
  screenX?: number;
  screenY?: number;
  cancel?: boolean;
}

export interface OverlayInteractResult {
  ok: boolean;
  error?: string;
  rect: { x: number; y: number; width: number; height: number } | null;
  status: OverlayStatus;
}

/** 悬浮窗 renderer 上报给主进程的实测尺寸约束（DIP）。 */
export interface OverlayMetrics {
  layout?: string;
  fontSize?: number;
  itemCount?: number;
  minWidth: number;
  minHeight: number;
  recommendedWidth?: number;
  recommendedHeight?: number;
}

export interface OverlayUsageColor {
  enabled: boolean;
  low: string;
  mid: string;
  high: string;
  midThreshold: number;
  highThreshold: number;
}

export interface OverlaySettings {
  enabled: boolean;
  mode: OverlayMode;
  x: number | null;
  y: number | null;
  locked: boolean;
  items: OverlayItemKey[];
  color: string;
  style: OverlayStyle;
  displayStyle: OverlayDisplayStyle;
  /** 任务栏模式下横向定位：自动 / 靠左 / 靠右 / 自定义比例（滑杆 0..1 展示 0–100%）。 */
  taskbarPosition: OverlayTaskbarPosition;
  taskbarRatio: number;
  taskbarOffset: number;
  usageColor: OverlayUsageColor;
  bgColor: string;
  bgOpacity: number;
  itemColors: Partial<Record<OverlayItemKey, string>>;
  fontSize: number;
  width: number | null;
  height: number | null;
}

export interface OverlayData {
  now: number;
  cpu: number | null;
  memPercent: number | null;
  memUsedGb: number | null;
  memTotalGb: number | null;
  gpu: number | null;
  powerWatts: number | null;
  upRate: number;
  downRate: number;
  todayTraffic: number;
  todayTrafficUp: number;
  todayTrafficDown: number;
  todayPowerWh: number | null;
}

/**
 * 悬浮窗宿主回报的真实状态（由主进程 overlay host 产生，不是页面乐观值）。
 * - embedded：任务栏内模式确实已嵌入真正的任务栏；
 * - failed：最近一次尝试失败（失败原因在 reason）；
 * - rect：最近一次实测窗口 bounds（DIP）。
 */
export interface OverlayStatus {
  enabled: boolean;
  mode: OverlayMode;
  embedded: boolean;
  failed: boolean;
  reason: string | null;
  rect: { x: number; y: number; width: number; height: number } | null;
  locked: boolean;
  x: number | null;
  y: number | null;
  /** width===null && height===null：窗口由内容自动决定尺寸。 */
  autoSize: boolean;
  contentSize: { width: number; height: number } | null;
  minSize: { width: number; height: number };
  recommendedSize: { width: number; height: number } | null;
  scaleFactor: number;
  interaction: OverlayInteraction;
  /** 任务栏失败机读码（'no-space' | 'too-thin' | 'invalid-placement' | 'helper-not-found' | ...） */
  reasonCode: string | null;
  /** 任务栏嵌入失败已回退为可见桌面浮窗（此时 failed=true 且 reason 有值）。 */
  fallback: boolean;
  /** v1.2 taskbar 契约：实际落点槽位 / 机读失败原因 / 实际生效的 placement / 宿主 hwnd。 */
  taskbarSlot?: string | null;
  taskbarReasonCode?: 'no-space' | 'too-thin' | 'invalid-placement' | null;
  taskbarPlacement?: OverlayTaskbarPlacementState | null;
  taskbarParentHwnd?: number | null;
}

export interface OverlayState {
  config: OverlaySettings;
  data: OverlayData | null;
  status?: OverlayStatus;
}

export interface Settings {
  retentionDays: number;
  closeToTray: boolean;
  launchAtLogin: boolean;
  countLoopback: boolean;
  cpuTdp: number | null;
  readSystemRecords: boolean;
  silentMode: boolean;
  overlay: OverlaySettings;
}

export interface PeriodStats {
  days: number;
  fromMinute: number;
  toMinute: number;
  fromDate: string; // YYYY-MM-DD
  toDate: string;
  trafficUp: number;        // 总上行字节（本软件记录 + 系统回填）
  trafficDown: number;
  trafficSystemUp: number;  // 其中系统回填
  trafficSystemDown: number;
  powerWh: number;          // 总功耗 Wh（本软件硬件采样 + 系统估算回填）
  hardwareWh: number;       // 本软件硬件采样 Wh
  systemPowerWh: number;    // 系统能耗记录折算回填 Wh
  softwareWh: number;       // 软件功耗 SRUM 合计 Wh（关闭系统记录时为 0）
  systemRecordsEnabled: boolean;
}

export interface AppMeta {
  version: string;
  dataDir: string;
  dbFile: string;
  isPackaged: boolean;
  defaultDataDir?: string;
  isCustomDataDir?: boolean;
  dataLocationFile?: string;
}

export type RiskSeverity = 'high' | 'medium' | 'low';

export interface RiskEvent {
  ts: number;
  minute: number;
  severity: RiskSeverity;
  category: string;
  action: string;
  appName: string;
  path: string | null;
  pid: number | null;
  detail: string;
  cmdline: string | null;
  source: string;
  ruleId: string;
  eventKey: string;
}

export interface RiskStats {
  total: number;
  high: number;
  medium: number;
  low: number;
  lastTs: number | null;
}

export interface RiskResponse {
  range: ResolvedRange;
  events: RiskEvent[];
  stats: RiskStats;
}

export interface HelperStatus {
  ok: boolean;
  version: string;
  pid: number;
  elevated: boolean;
  now: number;
  etw: {
    active: boolean;
    sessionName: string;
    startedAt: number;
    lastEventAt: number;
    events: number;
    counted: number;
    ignored: number;
    excludedProtocolCopied: number;
    errors: number;
    tcpBytes: number;
    udpBytes: number;
    buckets: number;
    error: string | null;
    unknownEvents?: Record<string, number>;
    proxyBytes?: number;
    directBytes?: number;
    loopbackFiltered?: number;
    loopbackIncluded?: boolean;
    coreSkipped?: number;
    proxyPorts?: number[];
  };
  srum: {
    available: boolean;
    loading: boolean;
    error: string | null;
    importedAt: number;
    durationMs: number;
    latestMinute: number;
    earliestMinute: number;
    rows: number;
    skipped: number;
    buckets: number;
    importCount: number;
    enabled?: boolean;
    networkAvailable?: boolean;
    networkError?: string | null;
    networkImportAt?: number;
    networkRows?: number;
    networkBuckets?: number;
    networkEarliestMinute?: number;
    networkLatestMinute?: number;
  };
  power: { acOnline: boolean; hasBattery: boolean; batteryPercent: number };
  systemProxy: { enabled: boolean; server: string; pac: string };
  tun: { present: boolean; name: string; description: string };
  cpuCores: number;
  apps?: { id: string; name: string; path: string }[];
  proxyDetection?: ProxyDetectionStatus;
  hardware?: HardwareStatus;
  network?: NetworkInfo;
}

export interface LiveApp {
  app: string;
  name: string;
  path: string;
  upRate: number;
  downRate: number;
  proxyUpRate: number;
  proxyDownRate: number;
  cpuPercent: number;
  powerWattsEst: number;
}

export interface LiveSnapshot {
  ts: number;
  windowSec: number;
  totalUpRate: number;
  totalDownRate: number;
  totalProxyUpRate: number;
  totalProxyDownRate: number;
  apps: LiveApp[];
  cpu: { totalPercent: number; cores: number };
  power: { acOnline: boolean; hasBattery: boolean; batteryPercent: number };
  systemProxy: { enabled: boolean; server: string };
  tun: { present: boolean; name: string };
  hardware: HardwareLive | null;
  network: NetworkInfo | null;
  proxyDetection: ProxyDetectionStatus | null;
}

export interface CaptureSummary {
  ready: boolean;
  starting: boolean;
  error: string | null;
  elevationDenied: boolean;
  helperVersion: string | null;
  elevated: boolean;
  etw: HelperStatus['etw'] | null;
  srum: HelperStatus['srum'] | null;
  power: HelperStatus['power'] | null;
  systemProxy: HelperStatus['systemProxy'] | null;
  tun: HelperStatus['tun'] | null;
  proxyDetection?: ProxyDetectionStatus | null;
  hardware?: HardwareStatus | null;
  network?: NetworkInfo | null;
  lastLiveAt: number;
  lastTrafficAt: number;
  lastPowerAt: number;
  lastHardwareAt?: number;
  port: number | null;
}

export interface ClashConnection {
  id: string;
  host: string;
  destinationIP: string;
  destinationPort: string;
  network: string;
  type: string;
  processPath: string;
  chains: string[];
  rule: string;
  ruleType: string;
  upload: number;
  download: number;
  start: string;
}

export interface ClashStatus {
  available: boolean;
  mode: string;
  modeLabel: string;
  mixedPort: number;
  tunEnabled: boolean;
  tunDevice: string;
  currentNode: string;
  connections: ClashConnection[];
  totalConnections: number;
  updatedAt: number;
  error: string | null;
  controller: string | null;
}

export interface Overview {
  now: number;
  live: LiveSnapshot | null;
  capture: CaptureSummary;
  clash: ClashStatus;
  settings: Settings;
  storage?: StorageStats;
  trafficToday: TrafficSummary;
  powerToday: PowerSummary;
  hardware: HardwareSummary;
  network: NetworkInfo | null;
  proxyDetection: ProxyDetectionStatus | null;
  range: ResolvedRange;
}

export interface LiveData {
  now: number;
  live: LiveSnapshot | null;
  clash: ClashStatus;
  capture: CaptureSummary;
  network?: NetworkInfo | null;
  proxyDetection?: ProxyDetectionStatus | null;
}

export interface StorageData {
  storage: StorageStats;
  srum: HelperStatus['srum'] | null;
  capture: CaptureSummary;
}

export interface SeriesResponse<T> {
  range: ResolvedRange;
  series: Record<string, T>;
}

export interface TrafficLimitRule {
  id: string;
  appIds: string[];
  appNames: string[];
  quotaBytes: number | null;
  speedBps: number | null;
  startDate: string | null;
  endDate: string | null;
  startTime: string | null;
  endTime: string | null;
  weekdays: number[];
  enabled: boolean;
  createdAt: number;
}

export interface TrafficLimitStatus {
  id: string;
  activeNow: boolean;
  quotaUsedBytes: number;
  quotaExceeded: boolean;
  speedApplied: boolean;
  blocked: boolean;
  error: string | null;
}

export interface TrafficLimitState {
  rules: TrafficLimitRule[];
  statuses: TrafficLimitStatus[];
  enforcement: string;
}

export type PageId = 'overview' | 'traffic' | 'power' | 'risk' | 'live' | 'overlay' | 'settings';
