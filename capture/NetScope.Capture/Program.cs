using System.Diagnostics;
using System.Security.Principal;
using System.Text;

namespace NetScope.Capture;

internal static class Program
{
    private const string Version = "1.2.0";
    private static string? _logPath;
    private static readonly object LogLock = new();

    private static int Main(string[] args)
    {
        var opts = ParseArgs(args);
        if (opts.ContainsKey("version"))
        {
            Console.WriteLine(Version);
            return 0;
        }
        var dataDir = opts.TryGetValue("data-dir", out var dd) && dd.Length > 0
            ? dd
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "NetScope");
        try { Directory.CreateDirectory(dataDir); } catch { }
        _logPath = Path.Combine(dataDir, "capture.log");
        try
        {
            if (File.Exists(_logPath) && new FileInfo(_logPath).Length > 2_000_000) File.Delete(_logPath);
        }
        catch { }

        bool elevated = IsAdministrator();
        bool elevatedFlag = opts.ContainsKey("elevated");
        bool noElevate = opts.ContainsKey("no-elevate");
        if (!elevated && !elevatedFlag && !noElevate)
        {
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = Environment.ProcessPath!,
                    Arguments = BuildArgs(args) + " --elevated",
                    UseShellExecute = true,
                    Verb = "runas",
                    WindowStyle = ProcessWindowStyle.Hidden,
                };
                Process.Start(psi);
                return 0;
            }
            catch (Exception ex)
            {
                Log("elevation failed: " + ex.Message);
                return 3;
            }
        }

        if (!opts.TryGetValue("port", out var portStr) || !int.TryParse(portStr, out var port))
        {
            Log("missing --port");
            return 2;
        }
        var token = opts.GetValueOrDefault("token", "");
        int parentPid = 0;
        if (opts.TryGetValue("parent-pid", out var pp)) int.TryParse(pp, out parentPid);
        bool countLoopback = opts.ContainsKey("count-loopback");
        bool noSystemRecords = opts.ContainsKey("no-system-records");
        int? cpuTdp = null;
        if (opts.TryGetValue("cpu-tdp", out var tdpStr) && int.TryParse(tdpStr, out var tdpVal) && tdpVal >= 5 && tdpVal <= 1000)
            cpuTdp = tdpVal;

        Log($"starting v{Version} pid={Environment.ProcessId} port={port} elevated={elevated} parent={parentPid} countLoopback={countLoopback} cpuTdp={cpuTdp?.ToString() ?? "auto"} systemRecords={(noSystemRecords ? "off" : "on")}");
        try
        {
            var staleEtw = EtwCapture.CleanupStaleSessions();
            if (staleEtw > 0) Log($"cleaned {staleEtw} stale ETW session(s)");
        }
        catch { /* best effort */ }
        var shutdown = new ManualResetEventSlim(false);

        var proxyPorts = new List<int>();
        if (opts.TryGetValue("proxy-ports", out var ppList))
        {
            foreach (var s in ppList.Split(',', StringSplitOptions.RemoveEmptyEntries))
                if (int.TryParse(s.Trim(), out var p) && p > 0 && p < 65536) proxyPorts.Add(p);
        }
        var proxyDetector = new ProxyDetector(proxyPorts);
        // 会话名带 PID：同一台机器上可以并行运行多个采集实例（验证脚本、开发版与安装版），
        // 启动时只清理“属主进程已不存在”的孤儿会话，不再互相踢掉。
        var etw = new EtwCapture($"NetScope-Capture-{Environment.ProcessId}", proxyDetector, countLoopback);
        var srum = new SrumReader(enabled: !noSystemRecords);
        var cpu = new CpuSampler(etw.Processes);
        var hardware = new HardwareMonitor(cpu, cpuTdp);
        var risk = new RiskMonitor();
        var api = new ApiServer(port, token, etw, srum, cpu, hardware, risk, proxyDetector, () => shutdown.Set(), Version, elevated);

        try
        {
            proxyDetector.Start();
            Log("proxy detector started");
            etw.Start();
            Log("etw started: " + (etw.Active ? "ok" : "failed: " + etw.Error));
            srum.Start();
            cpu.Start();
            hardware.Start();
            Log("hardware monitor started: " + (hardware.Active ? "ok" : "failed: " + hardware.Error));
            risk.Start();
            Log("risk monitor started: " + (risk.Active ? "ok" : "failed: " + risk.Error));
            api.Start();
            Log("api listening on 127.0.0.1:" + port);
            var perfTimer = new Timer(_ => { try { Log(PerfDiag.Snapshot(15000)); } catch { } }, null, 15000, 15000);
        }
        catch (Exception ex)
        {
            Log("startup failed: " + ex);
            try { api.Dispose(); } catch { }
            try { risk.Dispose(); } catch { }
            try { hardware.Dispose(); } catch { }
            try { etw.Dispose(); } catch { }
            try { proxyDetector.Dispose(); } catch { }
            try { srum.Dispose(); } catch { }
            try { cpu.Dispose(); } catch { }
            return 4;
        }

        if (parentPid > 0)
        {
            var parentWatch = new Timer(_ =>
            {
                try
                {
                    using var p = Process.GetProcessById(parentPid);
                    if (p.HasExited) shutdown.Set();
                }
                catch
                {
                    shutdown.Set();
                }
            }, null, 2000, 2000);
            AppDomain.CurrentDomain.ProcessExit += (_, _) => shutdown.Set();
            shutdown.Wait();
            parentWatch.Dispose();
        }
        else
        {
            Console.CancelKeyPress += (_, e) => { e.Cancel = true; shutdown.Set(); };
            shutdown.Wait();
        }

        Log("shutting down");
        try { api.Dispose(); } catch { }
        try { risk.Dispose(); } catch { }
        try { hardware.Dispose(); } catch { }
        try { etw.Dispose(); } catch { }
        try { proxyDetector.Dispose(); } catch { }
        try { srum.Dispose(); } catch { }
        try { cpu.Dispose(); } catch { }
        Log("bye");
        return 0;
    }

    private static bool IsAdministrator()
    {
        try
        {
            using var identity = WindowsIdentity.GetCurrent();
            var principal = new WindowsPrincipal(identity);
            return principal.IsInRole(WindowsBuiltInRole.Administrator);
        }
        catch
        {
            return false;
        }
    }

    private static Dictionary<string, string> ParseArgs(string[] args)
    {
        var dict = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        for (int i = 0; i < args.Length; i++)
        {
            var a = args[i];
            if (!a.StartsWith("--", StringComparison.Ordinal)) continue;
            var key = a[2..];
            if (key.Length == 0) continue;
            string? value = null;
            var eq = key.IndexOf('=');
            if (eq >= 0)
            {
                value = key[(eq + 1)..];
                key = key[..eq];
            }
            else if (i + 1 < args.Length && !args[i + 1].StartsWith("--", StringComparison.Ordinal))
            {
                value = args[++i];
            }
            dict[key] = value ?? "";
        }
        return dict;
    }

    private static string BuildArgs(string[] args)
    {
        var sb = new StringBuilder();
        foreach (var a in args)
        {
            if (sb.Length > 0) sb.Append(' ');
            if (a.Length > 0 && (a.Contains(' ') || a.Contains('"') || a.Contains('\t')))
                sb.Append('"').Append(a.Replace("\"", "\\\"")).Append('"');
            else
                sb.Append(a);
        }
        return sb.ToString();
    }

    public static void Log(string message)
    {
        try
        {
            if (_logPath == null) return;
            lock (LogLock)
            {
                File.AppendAllText(_logPath, $"{DateTimeOffset.Now:yyyy-MM-dd HH:mm:ss.fff} {message}{Environment.NewLine}", Encoding.UTF8);
            }
        }
        catch { /* ignore */ }
    }
}
