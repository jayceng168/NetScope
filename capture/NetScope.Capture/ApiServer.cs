using System.Net;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;

namespace NetScope.Capture;

public static class LiveActivity
{
    public static long LastLiveAtMs;
}

public sealed class ApiServer : IDisposable
{
    private readonly HttpListener _listener = new();
    private readonly int _port;
    private readonly string _token;
    private readonly EtwCapture _etw;
    private readonly SrumReader _srum;
    private readonly CpuSampler _cpu;
    private readonly HardwareMonitor _hardware;
    private readonly RiskMonitor _risk;
    private readonly ProxyDetector _proxy;
    private readonly Action _shutdown;
    private readonly string _version;
    private readonly bool _elevated;
    private CancellationTokenSource _cts = new();
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        WriteIndented = false,
    };

    public ApiServer(int port, string token, EtwCapture etw, SrumReader srum, CpuSampler cpu, HardwareMonitor hardware, RiskMonitor risk, ProxyDetector proxy, Action shutdown, string version, bool elevated)
    {
        _port = port;
        _token = token;
        _etw = etw;
        _srum = srum;
        _cpu = cpu;
        _hardware = hardware;
        _risk = risk;
        _proxy = proxy;
        _shutdown = shutdown;
        _version = version;
        _elevated = elevated;
    }

    public void Start()
    {
        _listener.Prefixes.Add($"http://127.0.0.1:{_port}/");
        _listener.Start();
        _ = Task.Run(Loop);
    }

    private async Task Loop()
    {
        while (!_cts.IsCancellationRequested)
        {
            HttpListenerContext ctx;
            try
            {
                ctx = await _listener.GetContextAsync().ConfigureAwait(false);
            }
            catch
            {
                break;
            }
            _ = Task.Run(() => Handle(ctx));
        }
    }

    private bool Authorized(HttpListenerRequest req)
    {
        var header = req.Headers["X-Auth-Token"];
        if (!string.IsNullOrEmpty(header) && header == _token) return true;
        var q = req.QueryString["token"];
        return !string.IsNullOrEmpty(q) && q == _token;
    }

    private void Handle(HttpListenerContext ctx)
    {
        var perfStart = System.Diagnostics.Stopwatch.GetTimestamp();
        var perfPath = "/other";
        var req = ctx.Request;
        var res = ctx.Response;
        try
        {
            if (!Authorized(req))
            {
                Write(res, 401, new { error = "unauthorized" });
                return;
            }
            var path = req.Url?.AbsolutePath ?? "/";
            perfPath = path;
            var q = req.QueryString;
            switch (path)
            {
                case "/status":
                    Write(res, 200, BuildStatus());
                    break;
                case "/live":
                    // Only an active UI poll counts as activity. NetScope's background
                    // poller still fetches /live with active=0 to keep cached numbers warm;
                    // counting that as activity would defeat HardwareMonitor/CpuSampler's
                    // idle throttling and keep them sampling at full rate forever.
                    if (q["active"] != "0")
                        LiveActivity.LastLiveAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    Write(res, 200, BuildLive());
                    break;
                case "/buckets":
                {
                    long since = 0;
                    long.TryParse(q["since"], out since);
                    var buckets = _etw.GetBuckets(since);
                    var arr = new List<object[]>(buckets.Count);
                    foreach (var b in buckets) arr.Add(new object[] { b.App, b.Minute, b.Up, b.Down, b.ProxyUp, b.ProxyDown });
                    Write(res, 200, new { now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), buckets = arr });
                    break;
                }
                case "/connections":
                {
                    long since = 0;
                    long.TryParse(q["since"], out since);
                    var connections = _etw.GetConnections(since);
                    var arr = new List<object[]>(connections.Count);
                    foreach (var c in connections)
                        arr.Add(new object[] { c.App, c.Minute, c.Proto, c.RemoteIp, c.RemotePort, c.Up, c.Down, c.IsProxy ? 1 : 0 });
                    Write(res, 200, new { now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), connections = arr });
                    break;
                }
                case "/power":
                {
                    long since = 0;
                    long.TryParse(q["since"], out since);
                    if (!_srum.WaitReady(25000))
                    {
                        Write(res, 503, new { error = "srum not ready" });
                        return;
                    }
                    var rows = _srum.Snapshot(since);
                    var stats = _srum.GetStats();
                    Write(res, 200, new { stats, buckets = rows });
                    break;
                }
                case "/system-traffic":
                {
                    long since = 0;
                    long.TryParse(q["since"], out since);
                    if (!_srum.WaitNetworkReady(30000))
                    {
                        Write(res, 503, new { error = "srum network not ready" });
                        return;
                    }
                    Write(res, 200, new
                    {
                        now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                        buckets = _srum.SnapshotNetwork(since),
                        stats = _srum.GetStats(),
                    });
                    break;
                }
                case "/hardware-buckets":
                {
                    long since = 0;
                    long.TryParse(q["since"], out since);
                    var rows = _hardware.GetBuckets(since);
                    var arr = new List<object>(rows.Count);
                    foreach (var r in rows)
                    {
                        arr.Add(new
                        {
                            minute = r.Minute,
                            component = r.Component,
                            wattsAvg = Math.Round(r.WattsAvg, 3),
                            wattsMax = Math.Round(r.WattsMax, 3),
                            energyWh = Math.Round(r.EnergyWh, 4),
                            source = r.Source,
                            tempC = r.TempC.HasValue ? Math.Round(r.TempC.Value, 1) : (double?)null,
                        });
                    }
                    Write(res, 200, new { now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), buckets = arr });
                    break;
                }
                case "/hardware":
                    Write(res, 200, new { live = _hardware.GetLive(), status = _hardware.GetStatus() });
                    break;
                case "/risk":
                    Write(res, 200, new
                    {
                        now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                        status = _risk.GetStatus(),
                        events = _risk.GetEvents().Select(e => new
                        {
                            ts = e.Ts,
                            severity = e.Severity,
                            category = e.Category,
                            action = e.Action,
                            appName = e.AppName,
                            path = e.Path,
                            pid = e.Pid,
                            detail = e.Detail,
                            cmdline = e.Cmdline,
                            source = e.Source,
                            ruleId = e.RuleId,
                            eventKey = e.EventKey,
                        }).ToList(),
                    });
                    break;
                case "/shutdown":
                    Write(res, 200, new { ok = true });
                    // Signal the main loop immediately so its ETW / driver cleanup has the
                    // whole caller grace period (was a 150ms delayed signal that raced the
                    // caller's fixed 150ms delay + hard kill).
                    _shutdown();
                    break;
                default:
                    Write(res, 404, new { error = "not found" });
                    break;
            }
        }
        catch (Exception ex)
        {
            try { Write(res, 500, new { error = ex.Message }); } catch { }
        }
        finally
        {
            PerfDiag.Add("api " + perfPath, perfStart);
        }
    }

    private object BuildStatus()
    {
        var power = SystemInfo.GetPower();
        var proxy = SystemInfo.GetSystemProxy();
        var tun = SystemInfo.GetTun();
        var network = SystemInfo.GetNetwork();
        return new
        {
            ok = true,
            version = _version,
            pid = Environment.ProcessId,
            elevated = _elevated,
            now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            etw = _etw.GetStats(),
            srum = _srum.GetStats(),
            power = new { acOnline = power.acOnline, hasBattery = power.hasBattery, batteryPercent = power.batteryPercent },
            systemProxy = new { enabled = proxy.enabled, server = proxy.server, pac = proxy.pac },
            tun = new { present = tun.present, name = tun.name, description = tun.description },
            network,
            proxyDetection = _proxy.GetStatus(),
            hardware = _hardware.GetStatus(),
            risk = _risk.GetStatus(),
            cpuCores = _cpu.Cores,
            apps = _etw.GetApps().Select(a => new { id = a.Id, name = a.Name, path = a.Path }).ToList(),
        };
    }

    private object BuildLive()
    {
        var __p = System.Diagnostics.Stopwatch.GetTimestamp();
        var rates = _etw.GetLiveRatesByApp();
        PerfDiag.Add("live:rates", __p); __p = System.Diagnostics.Stopwatch.GetTimestamp();
        Dictionary<string, (double up, double down)> proxyRates;
        try { proxyRates = _etw.GetLiveProxyRatesByApp(); } catch { proxyRates = new Dictionary<string, (double, double)>(); }
        PerfDiag.Add("live:proxyrates", __p); __p = System.Diagnostics.Stopwatch.GetTimestamp();
        var (cpuPerApp, totalCpu, cores) = _cpu.Snapshot();
        PerfDiag.Add("live:cpuSnapshot", __p); __p = System.Diagnostics.Stopwatch.GetTimestamp();
        var map = new Dictionary<string, (double up, double down, double pUp, double pDown, double cpu)>(StringComparer.Ordinal);
        foreach (var (app, up, down) in rates)
        {
            proxyRates.TryGetValue(app, out var pr);
            map[app] = (up, down, pr.up, pr.down, cpuPerApp.TryGetValue(app, out var c) ? c : 0);
        }
        foreach (var kv in cpuPerApp)
        {
            if (kv.Value < 0.15) continue;
            if (map.TryGetValue(kv.Key, out var e)) map[kv.Key] = (e.up, e.down, e.pUp, e.pDown, kv.Value);
            else map[kv.Key] = (0, 0, 0, 0, kv.Value);
        }
        double totalUp = 0, totalDown = 0, totalProxyUp = 0, totalProxyDown = 0;
        var apps = new List<object>(map.Count);
        foreach (var kv in map.OrderByDescending(x => x.Value.up + x.Value.down))
        {
            var known = _etw.GetKnownApp(kv.Key);
            var app = known ?? AppIdentity.Normalize(kv.Key);
            var name = known != null && known.Name.Length > 0 ? known.Name : AppIdentity.DefaultName(kv.Key);
            if (name.Length == 0) name = kv.Key;
            totalUp += kv.Value.up;
            totalDown += kv.Value.down;
            totalProxyUp += kv.Value.pUp;
            totalProxyDown += kv.Value.pDown;
            apps.Add(new
            {
                app = kv.Key,
                name,
                path = app.Path,
                upRate = Math.Round(kv.Value.up, 1),
                downRate = Math.Round(kv.Value.down, 1),
                proxyUpRate = Math.Round(kv.Value.pUp, 1),
                proxyDownRate = Math.Round(kv.Value.pDown, 1),
                cpuPercent = Math.Round(kv.Value.cpu, 2),
            });
        }
        PerfDiag.Add("live:map", __p); __p = System.Diagnostics.Stopwatch.GetTimestamp();
        var power = SystemInfo.GetPower();
        var proxy = SystemInfo.GetSystemProxy();
        var tun = SystemInfo.GetTun();
        var network = SystemInfo.GetNetwork();
        PerfDiag.Add("live:sysinfo", __p); __p = System.Diagnostics.Stopwatch.GetTimestamp();
        object hardwareLive;
        try { hardwareLive = _hardware.GetLive(); } catch (Exception ex) { hardwareLive = new { error = ex.Message }; }
        PerfDiag.Add("live:hardware", __p); __p = System.Diagnostics.Stopwatch.GetTimestamp();
        return new
        {
            ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            windowSec = 3,
            totalUpRate = Math.Round(totalUp, 1),
            totalDownRate = Math.Round(totalDown, 1),
            totalProxyUpRate = Math.Round(totalProxyUp, 1),
            totalProxyDownRate = Math.Round(totalProxyDown, 1),
            apps,
            cpu = new { totalPercent = Math.Round(totalCpu, 2), cores },
            power = new { acOnline = power.acOnline, hasBattery = power.hasBattery, batteryPercent = power.batteryPercent },
            systemProxy = new { enabled = proxy.enabled, server = proxy.server },
            tun = new { present = tun.present, name = tun.name },
            network,
            hardware = hardwareLive,
        };
    }

    private static void Write(HttpListenerResponse res, int status, object payload)
    {
        var __p = System.Diagnostics.Stopwatch.GetTimestamp();
        try
        {
            var json = JsonSerializer.Serialize(payload, JsonOpts);
            var bytes = Encoding.UTF8.GetBytes(json);
            res.StatusCode = status;
            res.ContentType = "application/json; charset=utf-8";
            res.ContentEncoding = Encoding.UTF8;
            res.ContentLength64 = bytes.Length;
            res.OutputStream.Write(bytes, 0, bytes.Length);
            res.OutputStream.Close();
            PerfDiag.Add("write", __p);
        }
        catch { /* client disconnected */ }
    }

    public void Dispose()
    {
        _cts.Cancel();
        try { _listener.Stop(); } catch { }
        try { _listener.Close(); } catch { }
    }
}
