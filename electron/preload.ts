import { contextBridge, ipcRenderer } from 'electron';

const api = {
  getSettings: () => ipcRenderer.invoke('app:getSettings'),
  updateSettings: (patch: Record<string, unknown>) => ipcRenderer.invoke('app:updateSettings', patch),
  openDataDir: () => ipcRenderer.invoke('app:openDataDir'),
  chooseDataDir: () => ipcRenderer.invoke('app:chooseDataDir'),
  changeDataDir: (target: string) => ipcRenderer.invoke('app:changeDataDir', target),
  clearData: () => ipcRenderer.invoke('app:clearData'),
  exportCsv: (payload: { fileName?: string; content: string; filePath?: string }) =>
    ipcRenderer.invoke('app:exportCsv', payload),
  restartCapture: () => ipcRenderer.invoke('app:restartCapture'),
  getOverview: () => ipcRenderer.invoke('data:overview'),
  getTraffic: (query: unknown) => ipcRenderer.invoke('data:traffic', query),
  getTrafficSeries: (query: unknown, appIds: string[]) => ipcRenderer.invoke('data:trafficSeries', query, appIds),
  getTrafficDetail: (appId: string, query: unknown) => ipcRenderer.invoke('data:trafficDetail', appId, query),
  getPower: (query: unknown) => ipcRenderer.invoke('data:power', query),
  getPowerSeries: (query: unknown, appIds: string[]) => ipcRenderer.invoke('data:powerSeries', query, appIds),
  getHardware: (query: unknown) => ipcRenderer.invoke('data:hardware', query),
  getPeriodStats: (days: number) => ipcRenderer.invoke('data:periodStats', days),
  getRisk: (query: unknown) => ipcRenderer.invoke('data:risk', query),
  getTrafficLimits: () => ipcRenderer.invoke('limits:get'),
  saveTrafficLimits: (rules: unknown) => ipcRenderer.invoke('limits:save', rules),
  getOverlayState: () => ipcRenderer.invoke('overlay:getState'),
  getOverlayStatus: () => ipcRenderer.invoke('overlay:getStatus'),
  allowTaskbarDrag: () => ipcRenderer.invoke('overlay:allowTaskbarDrag'),
  updateOverlay: (patch: unknown) => ipcRenderer.invoke('overlay:update', patch),
  reportOverlaySize: (w: number, h: number) => ipcRenderer.send('overlay:resize', w, h),
  overlayInteract: (req: unknown) => ipcRenderer.invoke('overlay:interact', req),
  reportOverlayMetrics: (metrics: unknown) => ipcRenderer.send('overlay:metrics', metrics),
  getLive: () => ipcRenderer.invoke('data:live'),
  getStorage: () => ipcRenderer.invoke('data:storage'),
  getIcons: (paths: string[]) => ipcRenderer.invoke('data:icons', paths),
  refreshClash: () => ipcRenderer.invoke('clash:refresh'),
  minimizeWindow: () => ipcRenderer.send('win:minimize'),
  toggleMaximize: () => ipcRenderer.send('win:toggleMaximize'),
  closeWindow: () => ipcRenderer.send('win:close'),
  isMaximized: () => ipcRenderer.invoke('win:isMaximized'),
  quitApp: () => ipcRenderer.invoke('app:quit'),
  onMaximizedChange: (cb: (maximized: boolean) => void) => {
    const listener = (_e: unknown, value: boolean) => cb(value);
    ipcRenderer.on('win:maximized', listener);
    return () => ipcRenderer.removeListener('win:maximized', listener);
  },
  onOverlayData: (cb: (data: unknown) => void) => {
    const listener = (_e: unknown, value: unknown) => cb(value);
    ipcRenderer.on('overlay:data', listener);
    return () => ipcRenderer.removeListener('overlay:data', listener);
  },
  onOverlayConfig: (cb: (config: unknown) => void) => {
    const listener = (_e: unknown, value: unknown) => cb(value);
    ipcRenderer.on('overlay:config', listener);
    return () => ipcRenderer.removeListener('overlay:config', listener);
  },
  onOverlayStatus: (cb: (status: unknown) => void) => {
    const listener = (_e: unknown, value: unknown) => cb(value);
    ipcRenderer.on('overlay:status', listener);
    return () => ipcRenderer.removeListener('overlay:status', listener);
  },
  onSettingsChanged: (cb: (settings: unknown) => void) => {
    const listener = (_e: unknown, value: unknown) => cb(value);
    ipcRenderer.on('app:settings-changed', listener);
    return () => ipcRenderer.removeListener('app:settings-changed', listener);
  },
};

contextBridge.exposeInMainWorld('netscope', api);

export type NetScopeApi = typeof api;
