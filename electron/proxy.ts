import * as fs from 'node:fs';
import * as path from 'node:path';
import * as http from 'node:http';
import * as os from 'node:os';

export interface ProxyConnection {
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

export interface ProxySoftwareStatus {
  available: boolean;
  /** 检测到的代理软件名称（可选检测，如 Clash Verge / mihomo） */
  software: string;
  mode: string;
  modeLabel: string;
  mixedPort: number;
  tunEnabled: boolean;
  tunDevice: string;
  currentNode: string;
  connections: ProxyConnection[];
  totalConnections: number;
  updatedAt: number;
  error: string | null;
  controller: string | null;
}

interface Candidate {
  kind: 'pipe' | 'tcp';
  pipe?: string;
  host?: string;
  port?: number;
  secret: string;
  label: string;
}

const MODE_LABELS: Record<string, string> = {
  rule: '规则模式',
  global: '全局模式',
  direct: '直连模式',
  script: '脚本模式',
};

const CONFIG_DIRS = (): string[] => {
  const roaming = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return [
    path.join(roaming, 'io.github.clash-verge-rev.clash-verge-rev'),
    path.join(roaming, 'io.github.clash-verge-rev'),
    path.join(roaming, 'clash-verge-rev'),
    path.join(roaming, 'clash-verge'),
    path.join(roaming, 'Clash Verge'),
    path.join(roaming, 'mihomo-party'),
    path.join(roaming, 'Mihomo Party'),
  ];
};

const CONFIG_FILES = ['clash-verge.yaml', 'config.yaml', 'clash.yaml'];

const PROXY_PORT_KEYS = ['mixed-port', 'port', 'socks-port', 'redir-port', 'tproxy-port'];
const DEFAULT_PROXY_PORTS = [7897, 7890, 7891, 7898];

/**
 * Local proxy ports read from optional proxy-software runtime configs.
 * These are only hints for the capture helper's generic ProxyDetector (which
 * additionally discovers system proxy, WinHTTP, env vars and listening proxy
 * processes on its own). The app works without any proxy software installed.
 */
export function readProxyPorts(): number[] {
  const ports = new Set<number>();
  for (const dir of CONFIG_DIRS()) {
    for (const file of CONFIG_FILES) {
      try {
        const p = path.join(dir, file);
        if (!fs.existsSync(p)) continue;
        const text = fs.readFileSync(p, 'utf8');
        for (const key of PROXY_PORT_KEYS) {
          const raw = readKey(text, key);
          const n = raw ? parseInt(raw, 10) : NaN;
          if (Number.isFinite(n) && n > 0 && n < 65536) ports.add(n);
        }
      } catch {
        /* ignore unreadable config */
      }
    }
  }
  for (const p of DEFAULT_PROXY_PORTS) ports.add(p);
  return [...ports];
}

function unquote(v: string): string {
  let s = v.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1);
  }
  return s.trim();
}

function readKey(text: string, key: string): string | null {
  const re = new RegExp(`^\\s*${key.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\s*:\\s*(.*)$`, 'm');
  const m = re.exec(text);
  if (!m) return null;
  let value = m[1];
  const trimmed = value.trim();
  if (!trimmed.startsWith('"') && !trimmed.startsWith("'")) {
    const hash = trimmed.indexOf(' #');
    if (hash >= 0) value = trimmed.slice(0, hash);
  } else {
    value = trimmed;
  }
  return unquote(value);
}

/**
 * Optional read-only client for mihomo-based proxy software (Clash Verge,
 * mihomo-party, ...). Purely informational: traffic/power accounting never
 * depends on it, and absence of any proxy software is a normal state.
 */
export class ProxySoftwareClient {
  private candidates: Candidate[] = [];
  private active: Candidate | null = null;
  private discoveredAt = 0;
  private busy = false;
  private timer: NodeJS.Timeout | null = null;
  private status: ProxySoftwareStatus = {
    available: false,
    software: '',
    mode: 'unknown',
    modeLabel: '未知',
    mixedPort: 0,
    tunEnabled: false,
    tunDevice: '',
    currentNode: '',
    connections: [],
    totalConnections: 0,
    updatedAt: 0,
    error: null,
    controller: null,
  };

  start(): void {
    if (this.timer) return;
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), 4000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  getStatus(): ProxySoftwareStatus {
    return this.status;
  }

  private discover(): Candidate[] {
    const out: Candidate[] = [];
    const seen = new Set<string>();
    const add = (c: Candidate) => {
      const key = `${c.kind}|${c.pipe ?? ''}|${c.host ?? ''}|${c.port ?? ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(c);
    };
    for (const dir of CONFIG_DIRS()) {
      if (!fs.existsSync(dir)) continue;
      for (const file of CONFIG_FILES) {
        const full = path.join(dir, file);
        if (!fs.existsSync(full)) continue;
        let text = '';
        try {
          text = fs.readFileSync(full, 'utf8');
        } catch {
          continue;
        }
        const secret = readKey(text, 'secret') ?? '';
        const pipe = readKey(text, 'external-controller-pipe');
        if (pipe) {
          const normalized = pipe.replace(/\//g, '\\');
          if (normalized.includes('sidecar-release-')) {
            add({
              kind: 'pipe',
              pipe: normalized.replace('sidecar-release-', 'production-'),
              secret,
              label: 'named-pipe',
            });
          }
          add({ kind: 'pipe', pipe: normalized, secret, label: 'named-pipe' });
        }
        const controller = readKey(text, 'external-controller');
        if (controller && controller.includes(':')) {
          const [hostRaw, portRaw] = controller.split(':');
          let host = hostRaw.trim();
          if (host === '0.0.0.0' || host === '') host = '127.0.0.1';
          const port = Number(portRaw.trim());
          if (Number.isFinite(port) && port > 0) {
            add({ kind: 'tcp', host, port, secret, label: 'tcp' });
          }
        }
        if (out.length && file === 'clash-verge.yaml') break; // prefer the active runtime config
      }
      if (out.length) break;
    }
    return out;
  }

  private request(candidate: Candidate, urlPath: string, timeoutMs = 2500): Promise<any> {
    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (candidate.secret) headers.Authorization = `Bearer ${candidate.secret}`;
      const options: http.RequestOptions =
        candidate.kind === 'pipe'
          ? { socketPath: candidate.pipe, path: urlPath, method: 'GET', headers }
          : { host: candidate.host, port: candidate.port, path: urlPath, method: 'GET', headers };
      const req = http.request(options, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          data += c;
        });
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(`HTTP ${res.statusCode}`));
            return;
          }
          try {
            resolve(data ? JSON.parse(data) : {});
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        });
      });
      req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      req.end();
    });
  }

  async refresh(): Promise<ProxySoftwareStatus> {
    if (this.busy) return this.status;
    this.busy = true;
    try {
      if (!this.candidates.length || Date.now() - this.discoveredAt > 30000) {
        this.candidates = this.discover();
        this.discoveredAt = Date.now();
        if (
          this.active &&
          !this.candidates.some(
            (c) => c.label === this.active?.label && c.pipe === this.active?.pipe && c.port === this.active?.port,
          )
        ) {
          this.active = null;
        }
      }
      const ordered: Candidate[] = [];
      if (this.active) ordered.push(this.active);
      for (const c of this.candidates) {
        if (!this.active || c.pipe !== this.active.pipe || c.port !== this.active.port) ordered.push(c);
      }
      let configs: any = null;
      let used: Candidate | null = null;
      let lastErr: string | null = null;
      for (const c of ordered) {
        try {
          configs = await this.request(c, '/configs', 1800);
          used = c;
          break;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
      }
      if (!configs || !used) {
        this.active = null;
        this.status = {
          ...this.status,
          available: false,
          connections: [],
          totalConnections: 0,
          updatedAt: Date.now(),
          error: this.candidates.length
            ? '已发现代理软件配置，但控制接口暂时不可用'
            : '未检测到受支持的代理软件（可选检测，不影响流量与功耗统计）',
          controller: null,
        };
        return this.status;
      }
      this.active = used;
      const [connData, proxyData] = await Promise.all([
        this.request(used, '/connections', 2500).catch(() => null),
        this.request(used, '/proxies', 2500).catch(() => null),
      ]);
      const mode = typeof configs.mode === 'string' ? configs.mode : 'unknown';
      const rawConns: any[] = Array.isArray(connData?.connections) ? connData.connections : [];
      const connections: ProxyConnection[] = rawConns
        .map((c) => {
          const meta = c.metadata ?? {};
          return {
            id: String(c.id ?? ''),
            host: String(meta.host || meta.sniffHost || meta.destinationIP || ''),
            destinationIP: String(meta.destinationIP || ''),
            destinationPort: String(meta.destinationPort || ''),
            network: String(meta.network || ''),
            type: String(meta.type || ''),
            processPath: String(meta.processPath || ''),
            chains: Array.isArray(c.chains) ? c.chains.map(String) : [],
            rule: String(c.rule || ''),
            ruleType: String(c.ruleType || ''),
            upload: Number(c.upload) || 0,
            download: Number(c.download) || 0,
            start: String(c.start || ''),
          };
        })
        .sort((a, b) => (a.start < b.start ? 1 : a.start > b.start ? -1 : 0));

      let currentNode = '';
      const proxies = proxyData?.proxies ?? {};
      const selectors = Object.entries(proxies).filter(
        ([, v]) => v && typeof v === 'object' && (v as any).type === 'Selector',
      ) as [string, any][];
      if (selectors.length) {
        const preferredNames =
          mode === 'global'
            ? ['GLOBAL', '🚀 节点选择', 'Proxy', '节点选择']
            : ['🚀 节点选择', 'Proxy', '节点选择', 'GLOBAL'];
        let pick: [string, any] | undefined;
        for (const name of preferredNames) {
          pick = selectors.find(([k]) => k === name);
          if (pick) break;
        }
        if (!pick) pick = selectors[0];
        currentNode = String(pick?.[1]?.now ?? '');
      }

      this.status = {
        available: true,
        software: 'mihomo 内核代理软件',
        mode,
        modeLabel: MODE_LABELS[mode] ?? mode,
        mixedPort: Number(configs['mixed-port']) || 0,
        tunEnabled: Boolean(configs.tun && configs.tun.enable),
        tunDevice: String(configs.tun?.device ?? ''),
        currentNode,
        connections,
        totalConnections: connections.length,
        updatedAt: Date.now(),
        error: null,
        controller: used.label,
      };
      void lastErr;
      return this.status;
    } catch (err) {
      this.status = {
        ...this.status,
        available: false,
        updatedAt: Date.now(),
        error: err instanceof Error ? err.message : String(err),
      };
      return this.status;
    } finally {
      this.busy = false;
    }
  }
}

export function getProxyStatusLabel(s: ProxySoftwareStatus): string {
  return s.available ? s.modeLabel : '未检测到';
}

/** @deprecated 兼容旧命名，仅用于内部过渡 */
export type ClashStatus = ProxySoftwareStatus;
