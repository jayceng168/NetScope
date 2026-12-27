using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Diagnostics.Tracing;
using Microsoft.Diagnostics.Tracing.Session;

namespace NetScope.Capture;

/// <summary>
/// Resolves a PID to its real executable path. A snapshot refreshes the cache
/// every few seconds, and unknown PIDs are resolved on demand (covers short-lived
/// processes that were alive when their first packet was sent).
/// </summary>
public sealed class ProcessCache
{
    private readonly ConcurrentDictionary<int, Entry> _map = new();
    private long _snapshotAt;

    private sealed class Entry
    {
        public AppIdentity.AppRef App = new("unknown", "未知应用", "");
        public long At;
        public long StartTicks;
    }

    public AppIdentity.AppRef Resolve(int pid)
    {
        if (pid <= 0) return new AppIdentity.AppRef("system", "System", "");
        if (_map.TryGetValue(pid, out var e) && Environment.TickCount64 - e.At < 4000)
            return e.App;
        var app = ResolveSlow(pid);
        _map[pid] = new Entry { App = app, At = Environment.TickCount64 };
        return app;
    }

    private static AppIdentity.AppRef ResolveSlow(int pid)
    {
        if (pid == 4) return new AppIdentity.AppRef("system", "System", "System");
        try
        {
            using var p = Process.GetProcessById(pid);
            string? path = null;
            try { path = p.MainModule?.FileName; } catch { /* protected process */ }
            if (!string.IsNullOrEmpty(path))
            {
                var r = AppIdentity.Normalize(path);
                return r with { Name = AppIdentity.DefaultName(path) };
            }
            var pn = p.ProcessName;
            if (pn.Equals("System", StringComparison.OrdinalIgnoreCase))
                return new AppIdentity.AppRef("system", "System", "System");
            if (pn.Equals("Registry", StringComparison.OrdinalIgnoreCase))
                return new AppIdentity.AppRef("registry", "Registry", "Registry");
            if (pn.Equals("MemCompression", StringComparison.OrdinalIgnoreCase))
                return new AppIdentity.AppRef("memcompression", "MemCompression", "MemCompression");
            if (pn.Equals("Idle", StringComparison.OrdinalIgnoreCase))
                return new AppIdentity.AppRef("system-idle", "System Idle", "");
            var r2 = AppIdentity.Normalize(pn + ".exe");
            return r2 with { Name = pn };
        }
        catch
        {
            return new AppIdentity.AppRef($"pid:{pid}", $"未知进程 (PID {pid})", "");
        }
    }

    /// <summary>
    /// Record a PID -> app mapping discovered from ETW process/image events.
    /// This covers short-lived processes (curl, nslookup, ...) that have already
    /// exited by the time their network events are delivered, so resolving them
    /// through Process.GetProcessById would otherwise yield "pid:NNNN".
    /// </summary>
    public void Record(int pid, AppIdentity.AppRef app)
    {
        if (pid <= 0 || app == null) return;
        _map[pid] = new Entry { App = app, At = Environment.TickCount64 };
    }

    /// <summary>Refresh the PID map from a full process list (call every ~5s).</summary>
    public void Refresh()
    {
        var now = Environment.TickCount64;
        if (now - _snapshotAt < 4000) return;
        _snapshotAt = now;
        var alive = new HashSet<int>();
        Process[] procs;
        try { procs = Process.GetProcesses(); } catch { return; }
        foreach (var p in procs)
        {
            try
            {
                alive.Add(p.Id);
                long startTicks = 0;
                try { startTicks = p.StartTime.Ticks; } catch { }
                var same = _map.TryGetValue(p.Id, out var old) &&
                           old.App.Id != "unknown" &&
                           (startTicks == 0 || old.StartTicks == 0 || old.StartTicks == startTicks);
                if (same)
                {
                    // 已知进程只刷新时间戳：避免每 4 秒对系统全部进程重读 MainModule。
                    old!.At = now;
                    if (old.StartTicks == 0) old.StartTicks = startTicks;
                }
                else
                {
                    var app = ResolveSlow(p.Id);
                    _map[p.Id] = new Entry { App = app, At = now, StartTicks = startTicks };
                }
            }
            catch { /* ignore */ }
            finally { p.Dispose(); }
        }
        foreach (var kv in _map)
        {
            if (!alive.Contains(kv.Key) && now - kv.Value.At > 20000)
                _map.TryRemove(kv.Key, out _);
        }
    }
}

/// <summary>
/// Real-time ETW capture of the Windows Kernel-Network provider. Every TCP/UDP
/// send/receive event carries the originating PID, so bytes are attributed to the
/// real application no matter whether it talks to a local proxy, a TUN adapter,
/// or the internet directly.
/// </summary>
public sealed class EtwCapture : IDisposable
{
    private static readonly Guid KernelNetworkProvider = new("7DD42A49-5329-4832-8DFD-43D979153A88");
    private static readonly Guid KernelProcessProvider = new("22FB2CD6-0E7B-422B-A0C7-2FAD1FD0E716");

    public readonly ProcessCache Processes = new();
    private readonly object _lock = new();
    private readonly Dictionary<string, TrafficBucket> _buckets = new();
    private readonly Dictionary<string, ConnectionBucket> _connections = new();
    private readonly Dictionary<string, LiveCounter> _live = new();
    private readonly Dictionary<string, Queue<(long up, long down)>> _liveHistory = new();
    private readonly Dictionary<string, LiveRate> _rates = new();
    private readonly Dictionary<string, LiveCounter> _liveProxy = new();
    private readonly Dictionary<string, Queue<(long up, long down)>> _liveProxyHistory = new();
    private readonly Dictionary<string, LiveRate> _proxyRates = new();
    private readonly ConcurrentDictionary<string, AppIdentity.AppRef> _knownApps = new();
    private TraceEventSession? _session;
    private Task? _processTask;
    private Timer? _ticker;
    private long _lastCleanupMinute;
    private readonly string _sessionName;
    private readonly ProxyDetector _proxy;
    private readonly bool _countLoopback;

    // stats
    private long _events, _counted, _ignored, _excluded, _unknown, _tcpBytes, _udpBytes, _lastEventTicks;
    private readonly ConcurrentDictionary<string, long> _unknownEvents = new();
    private long _loopback;
    private long _coreSkipped;
    private long _proxyBytes;
    private long _directBytes;
    private string _sampleNames = "";
    public bool Active { get; private set; }
    public string? Error { get; private set; }
    public DateTimeOffset StartedAt { get; private set; }

    /// <summary>One aggregated minute bucket per application.</summary>
    public sealed class TrafficBucket
    {
        public string App = "";
        public long Minute;
        public long Up;
        public long Down;
        public long ProxyUp;
        public long ProxyDown;
    }

    /// <summary>One aggregated minute bucket per application and remote endpoint.</summary>
    public sealed class ConnectionBucket
    {
        public string App = "";
        public long Minute;
        public string Proto = "";
        public string RemoteIp = "";
        public int RemotePort;
        public bool IsProxy;
        public long Up;
        public long Down;
    }

    private sealed class LiveCounter
    {
        public long Up;
        public long Down;
    }

    private sealed class LiveRate
    {
        public double UpRate;
        public double DownRate;
        public long LastActive;
    }

    public sealed record LiveSample(string App, double UpRate, double DownRate);

    public EtwCapture(string sessionName, ProxyDetector proxy, bool countLoopback = false)
    {
        _sessionName = sessionName;
        _proxy = proxy ?? new ProxyDetector();
        _countLoopback = countLoopback;
    }

    /// <summary>
    /// ETW 会话在进程被强杀后会残留（每次启动使用不同 PID 名），而 Kernel-Network 提供者
    /// 能同时启用的会话数有限；这里在启动前把本程序遗留的会话全部停掉，避免
    /// "系统资源不足 (0x800705AA)" 导致流量采集静默失效。
    /// </summary>
    public static int CleanupStaleSessions()
    {
        int stopped = 0;
        try
        {
            var names = TraceEventSession.GetActiveSessionNames();
            if (names == null) return 0;
            foreach (var name in names)
            {
                if (string.IsNullOrEmpty(name)) continue;
                string? pidPart = null;
                if (name.StartsWith("NetScope-Capture-", StringComparison.OrdinalIgnoreCase))
                    pidPart = name.Substring("NetScope-Capture-".Length);
                else if (name.StartsWith("VergeScope-Capture-", StringComparison.OrdinalIgnoreCase))
                    pidPart = name.Substring("VergeScope-Capture-".Length);
                else if (name.Equals("NetScope-Capture", StringComparison.OrdinalIgnoreCase) ||
                         name.Equals("VergeScope-Capture", StringComparison.OrdinalIgnoreCase))
                    pidPart = null; // legacy fixed-name session: no live process can own it
                else
                    continue;

                // 仅清理“属主进程已不存在”的会话；同一台机器上并行运行的另一个
                // 采集实例（如验证脚本自己的 helper）不受影响。
                bool ownerAlive = false;
                if (!string.IsNullOrEmpty(pidPart) && int.TryParse(pidPart, out var pid) && pid > 0)
                {
                    try
                    {
                        using var p = System.Diagnostics.Process.GetProcessById(pid);
                        ownerAlive = !p.HasExited &&
                            (p.ProcessName.StartsWith("NetScope.Capture", StringComparison.OrdinalIgnoreCase) ||
                             p.ProcessName.StartsWith("VergeScope.Capture", StringComparison.OrdinalIgnoreCase));
                    }
                    catch { ownerAlive = false; }
                }
                if (ownerAlive) continue;

                try
                {
                    using var stale = TraceEventSession.GetActiveSession(name);
                    if (stale != null)
                    {
                        stale.Stop();
                        stopped++;
                    }
                }
                catch { /* best effort */ }
            }
        }
        catch { /* best effort */ }
        return stopped;
    }

    public void Start()
    {
        for (int attempt = 0; attempt < 2; attempt++)
        {
            try
            {
                // Make sure the proxy port snapshot is populated before events flow.
                try { _proxy.RefreshNow(); } catch { }
                CleanupStaleSessions();
                _session = new TraceEventSession(_sessionName) { StopOnDispose = true };
                _session.EnableProvider(KernelNetworkProvider, TraceEventLevel.Verbose, 0xFFFFFFFFFFFFFFFFUL);
                // Process/image lifecycle events let us attribute short-lived
                // processes (which exit before their network events are delivered).
                try
                {
                    _session.EnableProvider(KernelProcessProvider, TraceEventLevel.Verbose, 0x50);
                }
                catch { /* optional: traffic attribution falls back to PID resolution */ }
                _session.Source.Dynamic.All += OnEvent;
                _processTask = Task.Factory.StartNew(() =>
                {
                    try { _session.Source.Process(); }
                    catch (Exception ex) { Error = ex.Message; Active = false; }
                }, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
                Active = true;
                StartedAt = DateTimeOffset.Now;
                Processes.Refresh();
                _ticker = new Timer(_ => Tick(), null, 1000, 1000);
                return;
            }
            catch (Exception ex)
            {
                Error = ex.Message;
                Active = false;
                try { _session?.Dispose(); } catch { }
                _session = null;
                // 第一次失败后重新清理一次孤儿会话并重试（例如刚好有残留会话被释放）。
                if (attempt == 0)
                {
                    try { CleanupStaleSessions(); } catch { }
                    try { Thread.Sleep(400); } catch { }
                }
            }
        }
    }

    private void OnEvent(TraceEvent data)
    {
        if (data.ProviderGuid == KernelProcessProvider)
        {
            HandleProcessEvent(data);
            return;
        }
        Interlocked.Increment(ref _events);
        Interlocked.Exchange(ref _lastEventTicks, Environment.TickCount64);
        try
        {
            var name = data.EventName ?? "";
            bool tcp = name.Contains("KERNEL_NETWORK_TASK_TCPIP", StringComparison.OrdinalIgnoreCase);
            bool udp = name.Contains("KERNEL_NETWORK_TASK_UDPIP", StringComparison.OrdinalIgnoreCase);
            if (!tcp && !udp)
            {
                Interlocked.Increment(ref _ignored);
                return;
            }
            if (name.Contains("Protocolcopied", StringComparison.OrdinalIgnoreCase))
            {
                Interlocked.Increment(ref _excluded);
                return;
            }
            bool sent;
            if (name.Contains("Datasent", StringComparison.OrdinalIgnoreCase)) { sent = true; }
            else if (name.Contains("Datareceived", StringComparison.OrdinalIgnoreCase)) { sent = false; }
            else
            {
                Interlocked.Increment(ref _ignored);
                return;
            }

            var names = data.PayloadNames;
            if (names == null) return;
            int pidIdx = -1, sizeIdx = -1;
            for (int i = 0; i < names.Length; i++)
            {
                if (pidIdx < 0 && names[i].Equals("PID", StringComparison.OrdinalIgnoreCase)) pidIdx = i;
                if (sizeIdx < 0 && names[i].Equals("size", StringComparison.OrdinalIgnoreCase)) sizeIdx = i;
            }
            if (pidIdx < 0 || sizeIdx < 0)
            {
                Interlocked.Increment(ref _ignored);
                var key = $"{data.ProviderName}|{data.ID}|{name}|{string.Join(",", names)}";
                _unknownEvents.AddOrUpdate(key, 1, (_, v) => v + 1);
                return;
            }

            int pid;
            long size;
            try
            {
                pid = Convert.ToInt32(data.PayloadValue(pidIdx));
                size = Convert.ToInt64(data.PayloadValue(sizeIdx));
            }
            catch
            {
                Interlocked.Increment(ref _ignored);
                return;
            }
            if (size <= 0 || pid < 0) return;

            if (_sampleNames.Length == 0 && tcp)
                _sampleNames = string.Join(",", names);

            // Classify loopback / proxy traffic (contract 3.2):
            //  - loopback (both src and dst loopback) + sport/dport is a proxy port
            //      -> proxy traffic (counted in Up/Down AND ProxyUp/ProxyDown)
            //  - loopback + non-proxy port:
            //      countLoopback=true  -> direct traffic
            //      countLoopback=false -> dropped, counted as loopbackFiltered
            //  - non-loopback -> direct traffic
            bool isProxy = false;
            bool loopback = false;
            int sportIdx = -1, dportIdx = -1, saddrIdx = -1, daddrIdx = -1;
            for (int i = 0; i < names.Length; i++)
            {
                var n = names[i];
                if (sportIdx < 0 && n.Equals("sport", StringComparison.OrdinalIgnoreCase)) sportIdx = i;
                if (dportIdx < 0 && n.Equals("dport", StringComparison.OrdinalIgnoreCase)) dportIdx = i;
                if (saddrIdx < 0 && n.Equals("saddr", StringComparison.OrdinalIgnoreCase)) saddrIdx = i;
                if (daddrIdx < 0 && n.Equals("daddr", StringComparison.OrdinalIgnoreCase)) daddrIdx = i;
            }
            if (saddrIdx >= 0 && daddrIdx >= 0)
            {
                try
                {
                    var sa = data.PayloadValue(saddrIdx);
                    var da = data.PayloadValue(daddrIdx);
                    loopback = IsLoopbackAddr(sa) && IsLoopbackAddr(da);
                }
                catch { loopback = false; }
            }
            if (loopback)
            {
                bool proxyPort = false;
                if (sportIdx >= 0) proxyPort = IsProxyPortValue(data.PayloadValue(sportIdx));
                if (!proxyPort && dportIdx >= 0) proxyPort = IsProxyPortValue(data.PayloadValue(dportIdx));
                if (proxyPort)
                {
                    isProxy = true;
                }
                else if (!_countLoopback)
                {
                    Interlocked.Increment(ref _loopback);
                    return;
                }
                // else: loopback included as direct traffic (countLoopback=true)
            }

            var app = Processes.Resolve(pid);
            // The proxy kernel forwards proxied traffic; counting it too would
            // double every proxied byte (app -> local proxy -> remote server).
            if (_proxy.IsProxyCore(app))
            {
                Interlocked.Increment(ref _coreSkipped);
                return;
            }
            if (app.Id != "unknown" && app.Id != "system")
                _knownApps[app.Id] = app;
            var minute = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / 60000;
            var key2 = app.Id + "|" + minute;
            string remoteIp = "";
            int remotePort = 0;
            try
            {
                if (sent)
                {
                    if (daddrIdx >= 0) remoteIp = AddrToText(data.PayloadValue(daddrIdx));
                    if (dportIdx >= 0) remotePort = PortToInt(data.PayloadValue(dportIdx));
                }
                else
                {
                    if (saddrIdx >= 0) remoteIp = AddrToText(data.PayloadValue(saddrIdx));
                    if (sportIdx >= 0) remotePort = PortToInt(data.PayloadValue(sportIdx));
                }
            }
            catch { remoteIp = ""; remotePort = 0; }

            lock (_lock)
            {
                if (!_buckets.TryGetValue(key2, out var b))
                {
                    b = new TrafficBucket { App = app.Id, Minute = minute };
                    _buckets[key2] = b;
                }
                if (sent)
                {
                    b.Up += size;
                    if (isProxy) b.ProxyUp += size;
                }
                else
                {
                    b.Down += size;
                    if (isProxy) b.ProxyDown += size;
                }

                if (remoteIp.Length > 0 && remotePort > 0 && remotePort <= 65535)
                {
                    var connKey = app.Id + "|" + minute + "|" + (tcp ? "tcp" : "udp") + "|" + remoteIp + "|" + remotePort + "|" + (isProxy ? "1" : "0");
                    if (!_connections.TryGetValue(connKey, out var cb))
                    {
                        cb = new ConnectionBucket
                        {
                            App = app.Id,
                            Minute = minute,
                            Proto = tcp ? "tcp" : "udp",
                            RemoteIp = remoteIp,
                            RemotePort = remotePort,
                            IsProxy = isProxy,
                        };
                        _connections[connKey] = cb;
                    }
                    if (sent) cb.Up += size; else cb.Down += size;
                }

                if (!_live.TryGetValue(app.Id, out var lc))
                {
                    lc = new LiveCounter();
                    _live[app.Id] = lc;
                }
                if (sent) lc.Up += size; else lc.Down += size;

                if (isProxy)
                {
                    if (!_liveProxy.TryGetValue(app.Id, out var lp))
                    {
                        lp = new LiveCounter();
                        _liveProxy[app.Id] = lp;
                    }
                    if (sent) lp.Up += size; else lp.Down += size;
                }
            }
            Interlocked.Increment(ref _counted);
            if (isProxy) Interlocked.Add(ref _proxyBytes, size);
            else Interlocked.Add(ref _directBytes, size);
            if (tcp) Interlocked.Add(ref _tcpBytes, size); else Interlocked.Add(ref _udpBytes, size);
        }
        catch
        {
            Interlocked.Increment(ref _unknown);
        }
    }

    private static int Swap16(int v) => ((v & 0xFF) << 8) | ((v >> 8) & 0xFF);

    /// <summary>Convert an ETW address payload (IPv4 Int32 or IPv4/IPv6 byte[]) to text.</summary>
    private static string AddrToText(object? val)
    {
        if (val == null) return "";
        try
        {
            if (val is System.Net.IPAddress addr)
            {
                if (addr.IsIPv4MappedToIPv6) addr = addr.MapToIPv4();
                return addr.ToString();
            }
            if (val is byte[] b)
            {
                if (b.Length == 4 || b.Length == 16)
                {
                    var ip = new System.Net.IPAddress(b);
                    if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
                    return ip.ToString();
                }
                return "";
            }
            uint u;
            if (val is int i32) u = unchecked((uint)i32);
            else u = Convert.ToUInt32(val);
            return $"{(u & 0xFF)}.{((u >> 8) & 0xFF)}.{((u >> 16) & 0xFF)}.{((u >> 24) & 0xFF)}";
        }
        catch { return ""; }
    }

    /// <summary>Convert an ETW port payload (network-order Int32 low 16 bits or 2-byte array).</summary>
    private static int PortToInt(object? val)
    {
        if (val == null) return 0;
        try
        {
            if (val is byte[] b && b.Length == 2) return (b[0] << 8) | b[1];
            int raw = Convert.ToInt32(val);
            return Swap16(raw & 0xFFFF);
        }
        catch { return 0; }
    }

    /// <summary>
    /// Track process main-image loads from the Kernel-Process provider so a PID
    /// can be attributed even after the process has exited. Event ID 5 is
    /// ImageLoad (payload: ImageBase, ImageSize, ProcessID, ..., ImageName).
    /// The main image is the ImageLoad whose name ends in ".exe"; DLL loads are
    /// ignored.
    /// </summary>
    private void HandleProcessEvent(TraceEvent data)
    {
        try
        {
            if ((int)data.ID != 5) return;
            if (!(data.PayloadByName("ImageName") is string image) || image.Length == 0) return;
            if (!image.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) return;
            var pidObj = data.PayloadByName("ProcessID");
            if (pidObj == null) return;
            int pid = Convert.ToInt32(pidObj);
            if (pid <= 0) return;
            var app = AppIdentity.Normalize(image);
            if (app.Id == "unknown") return;
            app = app with { Name = AppIdentity.DefaultName(image) };
            Processes.Record(pid, app);
        }
        catch { /* never let lifecycle events disturb traffic capture */ }
    }

    /// <summary>
    /// ETW stores the port in network byte order inside the low 16 bits of an
    /// Int32 (e.g. 7897 arrives as 0xD91E), so test both byte orders.
    /// </summary>
    private bool IsProxyPortValue(object? val)
    {
        if (val == null) return false;
        try
        {
            if (val is byte[] b && b.Length == 2)
            {
                int p = (b[0] << 8) | b[1];
                return _proxy.IsProxyPort(p);
            }
            int raw = Convert.ToInt32(val);
            int lo = raw & 0xFFFF;
            if (_proxy.IsProxyPort(lo)) return true;
            int sw = Swap16(lo);
            return sw != lo && _proxy.IsProxyPort(sw);
        }
        catch { return false; }
    }

    /// <summary>
    /// Loopback test for ETW address payloads. IPv4 arrives as an Int32 whose
    /// memory bytes are the network-order address (127.0.0.1 = 0x0100007F), so
    /// the first octet is the low byte. IPv6 arrives as a 16-byte array in
    /// network order (::1 = 15 zero bytes then 1; IPv4-mapped ::ffff:127.x).
    /// </summary>
    private static bool IsLoopbackAddr(object? val)
    {
        if (val == null) return false;
        if (val is byte[] b)
        {
            if (b.Length == 4) return b[0] == 127;
            if (b.Length == 16)
            {
                bool v4mapped = b[10] == 0xFF && b[11] == 0xFF && b[12] == 127;
                if (v4mapped) return true;
                bool allZero = true;
                for (int i = 0; i < 15; i++) { if (b[i] != 0) { allZero = false; break; } }
                return allZero && b[15] == 1;
            }
            return false;
        }
        try
        {
            if (val is int i32)
            {
                uint a = unchecked((uint)i32);
                return (a & 0xFF) == 127;
            }
            uint u = Convert.ToUInt32(val);
            return (u & 0xFF) == 127;
        }
        catch { return false; }
    }

    private static void AdvanceRates(
        Dictionary<string, LiveCounter> live,
        Dictionary<string, Queue<(long up, long down)>> history,
        Dictionary<string, LiveRate> rates,
        long now)
    {
        // 1s live rates, smoothed over the last 3 seconds per app.
        foreach (var kv in live)
        {
            if (!history.TryGetValue(kv.Key, out var q))
            {
                q = new Queue<(long, long)>(4);
                history[kv.Key] = q;
            }
            q.Enqueue((kv.Value.Up, kv.Value.Down));
            while (q.Count > 3) q.Dequeue();
            double up = 0, down = 0;
            foreach (var s in q) { up += s.Item1; down += s.Item2; }
            up /= q.Count; down /= q.Count;
            rates[kv.Key] = new LiveRate { UpRate = up, DownRate = down, LastActive = now };
        }
        live.Clear();
        foreach (var kv in history)
        {
            if (!rates.TryGetValue(kv.Key, out var r) || now - r.LastActive > 3000)
            {
                // keep decaying to zero
                if (kv.Value.Count > 0)
                {
                    kv.Value.Dequeue();
                    double up = 0, down = 0;
                    foreach (var s in kv.Value) { up += s.Item1; down += s.Item2; }
                    if (kv.Value.Count > 0)
                        rates[kv.Key] = new LiveRate { UpRate = up / kv.Value.Count, DownRate = down / kv.Value.Count, LastActive = now };
                    else
                        rates.Remove(kv.Key);
                }
            }
        }
        // Drop stale zero-rate apps.
        if (rates.Count > 200)
        {
            foreach (var kv in rates.Where(x => now - x.Value.LastActive > 10000).Select(x => x.Key).ToList())
                rates.Remove(kv);
        }
        foreach (var kv in history.Where(x => now - (rates.TryGetValue(x.Key, out var r) ? r.LastActive : 0) > 15000).Select(x => x.Key).ToList())
            history.Remove(kv);
    }

    private void Tick()
    {
        try
        {
            Processes.Refresh();
            var now = Environment.TickCount64;
            var minute = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / 60000;

            lock (_lock)
            {
                AdvanceRates(_live, _liveHistory, _rates, now);
                AdvanceRates(_liveProxy, _liveProxyHistory, _proxyRates, now);

                // Drop minute buckets older than 15 minutes; the UI polls every 2s.
                if (minute != _lastCleanupMinute)
                {
                    _lastCleanupMinute = minute;
                    var cutoff = minute - 15;
                    foreach (var key in _buckets.Where(x => x.Value.Minute < cutoff).Select(x => x.Key).ToList())
                        _buckets.Remove(key);
                    foreach (var key in _connections.Where(x => x.Value.Minute < cutoff).Select(x => x.Key).ToList())
                        _connections.Remove(key);
                }
            }
        }
        catch { /* keep ticking */ }
    }

    public List<TrafficBucket> GetBuckets(long sinceMinute)
    {
        lock (_lock)
        {
            return _buckets.Values
                .Where(b => b.Minute >= sinceMinute)
                .Select(b => new TrafficBucket
                {
                    App = b.App,
                    Minute = b.Minute,
                    Up = b.Up,
                    Down = b.Down,
                    ProxyUp = b.ProxyUp,
                    ProxyDown = b.ProxyDown,
                })
                .ToList();
        }
    }

    public List<ConnectionBucket> GetConnections(long sinceMinute)
    {
        lock (_lock)
        {
            return _connections.Values
                .Where(c => c.Minute >= sinceMinute)
                .Select(c => new ConnectionBucket
                {
                    App = c.App,
                    Minute = c.Minute,
                    Proto = c.Proto,
                    RemoteIp = c.RemoteIp,
                    RemotePort = c.RemotePort,
                    IsProxy = c.IsProxy,
                    Up = c.Up,
                    Down = c.Down,
                })
                .ToList();
        }
    }

    public List<LiveSample> GetLiveRates()
    {
        lock (_lock)
        {
            return _rates.Values
                .Where(r => r.UpRate > 0.5 || r.DownRate > 0.5)
                .Select(r => new LiveSample("", r.UpRate, r.DownRate))
                .ToList();
        }
    }

    public List<(string App, double UpRate, double DownRate)> GetLiveRatesByApp()
    {
        lock (_lock)
        {
            return _rates
                .Where(kv => kv.Value.UpRate > 0.5 || kv.Value.DownRate > 0.5)
                .Select(kv => (kv.Key, kv.Value.UpRate, kv.Value.DownRate))
                .ToList();
        }
    }

    /// <summary>
    /// Proxy-only live rates per app (3s window). Direct + proxy total rates are
    /// returned by <see cref="GetLiveRatesByApp"/>.
    /// </summary>
    public Dictionary<string, (double up, double down)> GetLiveProxyRatesByApp()
    {
        lock (_lock)
        {
            var result = new Dictionary<string, (double up, double down)>();
            foreach (var kv in _proxyRates)
            {
                if (kv.Value.UpRate > 0.5 || kv.Value.DownRate > 0.5)
                    result[kv.Key] = (kv.Value.UpRate, kv.Value.DownRate);
            }
            return result;
        }
    }

    public List<(string Id, string Name, string Path)> GetApps()
    {
        return _knownApps.Values
            .Select(a => (a.Id, a.Name, a.Path))
            .ToList();
    }

    public AppIdentity.AppRef? GetKnownApp(string id)
    {
        return _knownApps.TryGetValue(id, out var a) ? a : null;
    }

    public object GetStats()
    {
        var last = Interlocked.Read(ref _lastEventTicks);
        int bucketCount;
        int connectionCount;
        lock (_lock) { bucketCount = _buckets.Count; connectionCount = _connections.Count; }
        return new
        {
            active = Active,
            sessionName = _sessionName,
            startedAt = StartedAt.ToUnixTimeMilliseconds(),
            lastEventAt = last == 0 ? 0 : DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - (Environment.TickCount64 - last),
            events = Interlocked.Read(ref _events),
            counted = Interlocked.Read(ref _counted),
            ignored = Interlocked.Read(ref _ignored),
            excludedProtocolCopied = Interlocked.Read(ref _excluded),
            loopbackFiltered = Interlocked.Read(ref _loopback),
            loopbackIncluded = _countLoopback,
            coreSkipped = Interlocked.Read(ref _coreSkipped),
            proxyBytes = Interlocked.Read(ref _proxyBytes),
            directBytes = Interlocked.Read(ref _directBytes),
            errors = Interlocked.Read(ref _unknown),
            tcpBytes = Interlocked.Read(ref _tcpBytes),
            udpBytes = Interlocked.Read(ref _udpBytes),
            proxyPorts = _proxy.Ports,
            buckets = bucketCount,
            connectionBuckets = connectionCount,
            samplePayloadNames = _sampleNames,
            unknownEvents = _unknownEvents.ToDictionary(k => k.Key, v => v.Value),
            error = Error,
        };
    }

    public void Dispose()
    {
        try { _ticker?.Dispose(); } catch { }
        try
        {
            _session?.Stop();
        }
        catch { }
        try { _session?.Dispose(); } catch { }
        try { _processTask?.Wait(2000); } catch { }
    }
}

/// <summary>
/// Per-process CPU sampler used for the live monitor and live power estimate.
/// </summary>
public sealed class CpuSampler : IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    private struct FileTime
    {
        public uint Low;
        public uint High;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetSystemTimes(out FileTime idleTime, out FileTime kernelTime, out FileTime userTime);

    [DllImport("ntdll.dll")]
    private static extern int NtQuerySystemInformation(int systemInformationClass, IntPtr systemInformation, int systemInformationLength, out int returnLength);

    private static ulong FileTimeValue(FileTime ft) => ((ulong)ft.High << 32) | ft.Low;

    private IntPtr _processInfoBuffer = IntPtr.Zero;
    private int _processInfoCapacity;

    /// <summary>
    /// One NtQuerySystemInformation call returns every process's kernel/user time.
    /// Process.TotalProcessorTime/StartTime per PID costs ~1.7 s per sweep on a
    /// 400-process machine (each property is an expensive kernel query); the native
    /// snapshot is a few milliseconds and is the difference between 25% and ~1% CPU.
    /// </summary>
    private Dictionary<int, (double totalMs, long create)> ReadNativeProcessTimes()
    {
        var result = new Dictionary<int, (double, long)>();
        int size = _processInfoCapacity > 0 ? _processInfoCapacity : 1 << 20;
        for (int attempt = 0; attempt < 3; attempt++)
        {
            if (_processInfoBuffer == IntPtr.Zero) _processInfoBuffer = Marshal.AllocHGlobal(size);
            int status = NtQuerySystemInformation(5, _processInfoBuffer, size, out int required);
            if (status == unchecked((int)0xC0000004) && required > size)
            {
                Marshal.FreeHGlobal(_processInfoBuffer);
                _processInfoBuffer = IntPtr.Zero;
                size = required + 65536;
                _processInfoCapacity = size;
                continue;
            }
            if (status != 0) return result;
            _processInfoCapacity = size;
            IntPtr ptr = _processInfoBuffer;
            while (true)
            {
                int next = Marshal.ReadInt32(ptr, 0);
                long create = Marshal.ReadInt64(ptr, 32);
                long user = Marshal.ReadInt64(ptr, 40);
                long kernel = Marshal.ReadInt64(ptr, 48);
                long pid = Marshal.ReadIntPtr(ptr, 80).ToInt64();
                if (pid >= 0 && pid <= int.MaxValue)
                    result[(int)pid] = ((user + kernel) / 10000.0, create);
                if (next == 0) break;
                ptr = IntPtr.Add(ptr, next);
            }
            return result;
        }
        return result;
    }

    private readonly ProcessCache _processes;
    private readonly object _lock = new();
    private readonly Dictionary<int, double> _lastMs = new();
    private readonly Dictionary<int, long> _lastStart = new();
    private readonly Stopwatch _sw = Stopwatch.StartNew();
    private double _lastSampleMs;
    private Timer? _timer;
    private Dictionary<string, double> _perApp = new();
    private double _totalPercent;
    private ulong _lastIdle;
    private ulong _lastKernel;
    private ulong _lastUser;
    private bool _hasSystemTimes;
    public int Cores { get; } = Environment.ProcessorCount;

    public CpuSampler(ProcessCache processes)
    {
        _processes = processes;
    }

    public void Start()
    {
        _lastSampleMs = _sw.Elapsed.TotalMilliseconds;
        _timer = new Timer(_ => Sample(), null, 1000, 1000);
    }

    private void Sample()
    {
        try
        {
            var nowMs = _sw.Elapsed.TotalMilliseconds;
            // No active /live poll for 20s: fall back to one sample per 30s instead of 1s.
            if (DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - LiveActivity.LastLiveAtMs > 20000
                && nowMs - _lastSampleMs < 30000)
                return;
            var elapsed = Math.Max(1, nowMs - _lastSampleMs);
            _lastSampleMs = nowMs;
            // 整机 CPU 占有率与任务管理器同源：用 GetSystemTimes 的 idle/kernel/user
            // 总时间差计算，避免逐进程 TotalProcessorTime 汇总在采样窗口上的偏差。
            double systemTotal = -1;
            try
            {
                if (GetSystemTimes(out var idle, out var kernel, out var user))
                {
                    var idleNow = FileTimeValue(idle);
                    var kernelNow = FileTimeValue(kernel);
                    var userNow = FileTimeValue(user);
                    if (_hasSystemTimes && idleNow >= _lastIdle && kernelNow >= _lastKernel && userNow >= _lastUser)
                    {
                        var totalDelta = (kernelNow - _lastKernel) + (userNow - _lastUser);
                        if (totalDelta > 0)
                            systemTotal = Math.Clamp(100.0 * (1.0 - (double)(idleNow - _lastIdle) / totalDelta), 0, 100);
                    }
                    _lastIdle = idleNow;
                    _lastKernel = kernelNow;
                    _lastUser = userNow;
                    _hasSystemTimes = true;
                }
            }
            catch { /* fall back to the process sum below */ }
            var perApp = new Dictionary<string, double>();
            double total = 0;
            var seen = new HashSet<int>();
            var nativeTimes = ReadNativeProcessTimes();
            if (nativeTimes.Count > 0)
            {
                foreach (var kv in nativeTimes)
                {
                    int pid = kv.Key;
                    seen.Add(pid);
                    double cur = kv.Value.totalMs;
                    long startTicks = kv.Value.create;
                    if (_lastMs.TryGetValue(pid, out var prev) && (!_lastStart.TryGetValue(pid, out var ps) || ps == startTicks || startTicks == 0))
                    {
                        var delta = cur - prev;
                        if (delta > 0)
                        {
                            var pct = delta / (elapsed * Cores) * 100.0;
                            total += pct;
                            var app = _processes.Resolve(pid);
                            perApp.TryGetValue(app.Id, out var acc);
                            perApp[app.Id] = acc + pct;
                        }
                    }
                    _lastMs[pid] = cur;
                    if (startTicks != 0) _lastStart[pid] = startTicks; else _lastStart.Remove(pid);
                }
            }
            else
            {
                Process[] procs;
                try { procs = Process.GetProcesses(); } catch { return; }
                foreach (var p in procs)
                {
                    try
                    {
                        int pid = p.Id;
                        seen.Add(pid);
                        double cur;
                        try { cur = p.TotalProcessorTime.TotalMilliseconds; } catch { continue; }
                        long startTicks = 0;
                        try { startTicks = p.StartTime.Ticks; } catch { }
                        if (_lastMs.TryGetValue(pid, out var prev) && (!_lastStart.TryGetValue(pid, out var ps) || ps == startTicks || startTicks == 0))
                        {
                            var delta = cur - prev;
                            if (delta > 0)
                            {
                                var pct = delta / (elapsed * Cores) * 100.0;
                                total += pct;
                                var app = _processes.Resolve(pid);
                                perApp.TryGetValue(app.Id, out var acc);
                                perApp[app.Id] = acc + pct;
                            }
                        }
                        _lastMs[pid] = cur;
                        if (startTicks != 0) _lastStart[pid] = startTicks; else _lastStart.Remove(pid);
                    }
                    catch { }
                    finally { p.Dispose(); }
                }
            }
            foreach (var pid in _lastMs.Keys.Where(k => !seen.Contains(k)).ToList())
            {
                _lastMs.Remove(pid);
                _lastStart.Remove(pid);
            }
            lock (_lock)
            {
                _perApp = perApp;
                _totalPercent = systemTotal >= 0 ? systemTotal : total;
            }
        }
        catch { /* keep sampling */ }
    }

    public (Dictionary<string, double> perApp, double totalPercent, int cores) Snapshot()
    {
        lock (_lock)
        {
            return (new Dictionary<string, double>(_perApp), _totalPercent, Cores);
        }
    }

    public void Dispose()
    {
        try { _timer?.Dispose(); } catch { }
    }
}
