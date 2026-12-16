using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace NetScope.Capture;

/// <summary>
/// Generic local proxy detector. Collects proxy ports from CLI extra ports, the
/// WinINET system proxy registry settings, the machine-wide WinHTTP proxy
/// configuration, proxy environment variables, and TCP listening ports owned by
/// known proxy software (GetExtendedTcpTable). Refreshes every 10 seconds and is
/// safe to call from any thread.
/// </summary>
public sealed class ProxyDetector : IDisposable
{
    // Proxy kernel processes (traffic from these must never be double counted).
    // Case-insensitive substring match against exe name / path, per contract 3.1.
    private static readonly string[] CoreTokens =
    {
        "mihomo", "clash", "verge-mihomo", "v2ray", "xray", "sing-box", "hysteria",
        "trojan", "naive", "sslocal", "ss-local", "privoxy", "wireguard", "warp-svc",
        "openvpn", "tailscaled",
    };

    // Known proxy clients (for the `detected` display list, contract 3.1).
    private static readonly string[] ClientTokens =
    {
        "clash-verge", "mihomo-party", "v2rayn", "v2ray", "xray", "sing-box", "nekoray",
        "nekobox", "hiddify", "hysteria", "warp", "shadowrocket", "clash", "mihomo",
    };

    // GUI / helper processes that match a core token (e.g. "clash-verge" contains
    // "clash") but are not the proxy kernel itself. They are still skipped as
    // proxy cores for traffic accounting, but their random local IPC listeners are
    // not treated as proxy ports and they are not listed under `cores`.
    private static readonly string[] GuiOnlyTokens =
    {
        "clash-verge", "mihomo-party", "v2rayn", "nekoray", "nekobox", "hiddify", "shadowrocket",
    };

    private static readonly Regex HostPortRegex = new(
        @"(?:\[[0-9a-fA-F:]+\]|[A-Za-z0-9_.-]+):(\d{1,5})(?![0-9])",
        RegexOptions.Compiled | RegexOptions.CultureInvariant);

    private readonly object _scanLock = new();
    private readonly int[] _extraPorts;
    private int _started;
    private volatile State _state = new(Array.Empty<int>(), new HashSet<int>(), Array.Empty<string>(), Array.Empty<DetectedProc>(), Array.Empty<CoreProc>(), 0);
    private bool _disposed;

    private sealed record State(
        int[] Ports,
        HashSet<int> PortSet,
        string[] Sources,
        DetectedProc[] Detected,
        CoreProc[] Cores,
        long UpdatedAt);

    private sealed record DetectedProc(string Name, int Pid, int[] Ports);
    private sealed record CoreProc(int Pid, string Name);

    public ProxyDetector(IEnumerable<int>? extraPorts = null)
    {
        var list = new List<int>();
        if (extraPorts != null)
        {
            foreach (var p in extraPorts)
            {
                if (p > 0 && p < 65536 && !list.Contains(p)) list.Add(p);
            }
        }
        _extraPorts = list.ToArray();
    }

    /// <summary>Current proxy ports (sorted, logical host-order).</summary>
    public int[] Ports => _state.Ports;

    /// <summary>Immediately scan once, then refresh every 10 seconds.</summary>
    public void Start()
    {
        if (Interlocked.Exchange(ref _started, 1) != 0) return;
        RefreshNow();
        // Timer is stored in a field so it is not collected; period 10s.
        _timerInstance = new Timer(_ => { try { RefreshNow(); } catch { /* keep refreshing */ } }, null, 10_000, 10_000);
    }

    private Timer? _timerInstance;

    public void RefreshNow()
    {
        if (_disposed) return;
        lock (_scanLock)
        {
            if (_disposed) return;
            try
            {
                var ports = new SortedSet<int>();
                var sources = new List<string>();

                // 1) CLI extra ports.
                if (_extraPorts.Length > 0)
                {
                    foreach (var p in _extraPorts) ports.Add(p);
                    sources.Add("extra");
                }

                // 2) WinINET / system proxy registry (HKCU Internet Settings).
                try
                {
                    var regPorts = ReadWinInetProxyPorts();
                    if (regPorts.Count > 0)
                    {
                        foreach (var p in regPorts) ports.Add(p);
                        sources.Add("wininet");
                    }
                }
                catch { /* ignore */ }

                // 3) Machine-wide WinHTTP default proxy configuration.
                try
                {
                    var winhttpPorts = ReadWinHttpProxyPorts();
                    if (winhttpPorts.Count > 0)
                    {
                        foreach (var p in winhttpPorts) ports.Add(p);
                        sources.Add("winhttp");
                    }
                }
                catch { /* ignore */ }

                // 4) Environment variables: HTTP_PROXY / HTTPS_PROXY / ALL_PROXY (both cases).
                try
                {
                    var envPorts = ReadEnvironmentProxyPorts();
                    if (envPorts.Count > 0)
                    {
                        foreach (var p in envPorts) ports.Add(p);
                        sources.Add("env");
                    }
                }
                catch { /* ignore */ }

                // 5) TCP listening ports owned by proxy software.
                var detected = new List<DetectedProc>();
                var cores = new List<CoreProc>();
                try
                {
                    ScanProcesses(ports, sources, detected, cores);
                }
                catch { /* ignore */ }

                var sortedPorts = ports.ToArray();
                var state = new State(
                    sortedPorts,
                    new HashSet<int>(sortedPorts),
                    sources.ToArray(),
                    detected.OrderBy(d => d.Name, StringComparer.OrdinalIgnoreCase).ThenBy(d => d.Pid).ToArray(),
                    cores.OrderBy(c => c.Name, StringComparer.OrdinalIgnoreCase).ThenBy(c => c.Pid).ToArray(),
                    DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                _state = state;
            }
            catch
            {
                // Never let a scan failure crash the capture service; keep last state.
            }
        }
    }

    public bool IsProxyPort(int port)
    {
        if (port <= 0 || port >= 65536) return false;
        return _state.PortSet.Contains(port);
    }

    public bool IsProxyCore(AppIdentity.AppRef app)
    {
        if (app == null) return false;
        var text = BuildMatchText(app.Name, app.Path, app.Id);
        if (text.Length == 0) return false;
        foreach (var t in CoreTokens)
        {
            if (text.Contains(t, StringComparison.OrdinalIgnoreCase)) return true;
        }
        return false;
    }

    public object GetStatus()
    {
        var s = _state;
        return new
        {
            ports = s.Ports,
            sources = s.Sources,
            detected = s.Detected.Select(d => new { name = d.Name, pid = d.Pid, ports = d.Ports }).ToArray(),
            cores = s.Cores.Select(c => new { pid = c.Pid, name = c.Name }).ToArray(),
            updatedAt = s.UpdatedAt,
        };
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        try { _timerInstance?.Dispose(); } catch { }
        _timerInstance = null;
    }

    // ------------------------------------------------------------------ sources

    private static List<int> ReadWinInetProxyPorts()
    {
        var result = new List<int>();
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Internet Settings");
            if (key == null) return result;
            var enableObj = key.GetValue("ProxyEnable");
            bool enabled = false;
            if (enableObj is int i) enabled = i != 0;
            else if (enableObj is long l) enabled = l != 0;
            else if (enableObj is string es) enabled = es == "1" || es.Equals("true", StringComparison.OrdinalIgnoreCase);
            if (!enabled) return result;
            var server = key.GetValue("ProxyServer") as string ?? "";
            AddPortsFromProxyString(server, result);
        }
        catch { /* ignore */ }
        return result;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct WINHTTP_PROXY_INFO
    {
        public uint dwAccessType;
        public IntPtr lpszProxy;
        public IntPtr lpszProxyBypass;
    }

    [DllImport("winhttp.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool WinHttpGetDefaultProxyConfiguration(ref WINHTTP_PROXY_INFO pProxyInfo);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GlobalFree(IntPtr hMem);

    private static List<int> ReadWinHttpProxyPorts()
    {
        var result = new List<int>();
        var info = new WINHTTP_PROXY_INFO();
        try
        {
            if (!WinHttpGetDefaultProxyConfiguration(ref info)) return result;
            // WINHTTP_ACCESS_TYPE_NAMED_PROXY = 2
            if (info.dwAccessType == 2 && info.lpszProxy != IntPtr.Zero)
            {
                var proxy = Marshal.PtrToStringUni(info.lpszProxy) ?? "";
                AddPortsFromProxyString(proxy, result);
            }
        }
        catch { /* ignore */ }
        finally
        {
            try { if (info.lpszProxy != IntPtr.Zero) GlobalFree(info.lpszProxy); } catch { }
            try { if (info.lpszProxyBypass != IntPtr.Zero) GlobalFree(info.lpszProxyBypass); } catch { }
        }
        return result;
    }

    private static List<int> ReadEnvironmentProxyPorts()
    {
        var result = new List<int>();
        string[] names = { "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy" };
        foreach (var n in names)
        {
            string? v = null;
            try { v = Environment.GetEnvironmentVariable(n); } catch { }
            if (string.IsNullOrWhiteSpace(v)) continue;
            AddPortsFromProxyString(v, result);
        }
        return result;
    }

    /// <summary>
    /// Extract port numbers from proxy strings such as "127.0.0.1:7897",
    /// "http=127.0.0.1:7897;https=127.0.0.1:7898", "http://127.0.0.1:7897/",
    /// "socks5://user:pass@[::1]:1080".
    /// </summary>
    internal static void AddPortsFromProxyString(string? raw, List<int> output)
    {
        if (string.IsNullOrWhiteSpace(raw)) return;
        try
        {
            foreach (Match m in HostPortRegex.Matches(raw))
            {
                if (!int.TryParse(m.Groups[1].Value, out var p)) continue;
                if (p <= 0 || p >= 65536) continue;
                if (!output.Contains(p)) output.Add(p);
            }
        }
        catch { /* ignore */ }
    }

    // -------------------------------------------------------- listening sockets

    private const int AF_INET = 2;
    private const int AF_INET6 = 23;
    private const int TCP_TABLE_OWNER_PID_LISTENER = 3;

    [DllImport("iphlpapi.dll", SetLastError = true)]
    private static extern uint GetExtendedTcpTable(IntPtr pTcpTable, ref int pdwSize, bool bOrder, int ulAf, int tableClass, uint reserved);

    [StructLayout(LayoutKind.Sequential)]
    private struct MIB_TCPROW_OWNER_PID
    {
        public uint state;
        public uint localAddr;
        public uint localPort;
        public uint remoteAddr;
        public uint remotePort;
        public uint owningPid;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MIB_TCP6ROW_OWNER_PID
    {
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 16)]
        public byte[] localAddr;
        public uint localScopeId;
        public uint localPort;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 16)]
        public byte[] remoteAddr;
        public uint remoteScopeId;
        public uint remotePort;
        public uint state;
        public uint owningPid;
    }

    private static int Swap16(int v) => ((v & 0xFF) << 8) | ((v >> 8) & 0xFF);

    private static Dictionary<int, List<int>> GetListeningTcpPortsByPid()
    {
        var map = new Dictionary<int, List<int>>();
        try
        {
            ReadTcpTable(AF_INET, map);
        }
        catch { /* ignore */ }
        try
        {
            ReadTcpTable(AF_INET6, map);
        }
        catch { /* ignore */ }
        return map;
    }

    private static void ReadTcpTable(int family, Dictionary<int, List<int>> map)
    {
        int size = 0;
        uint ret = GetExtendedTcpTable(IntPtr.Zero, ref size, false, family, TCP_TABLE_OWNER_PID_LISTENER, 0);
        if (size <= 0) return;
        for (int attempt = 0; attempt < 3; attempt++)
        {
            IntPtr buf = Marshal.AllocHGlobal(size);
            try
            {
                ret = GetExtendedTcpTable(buf, ref size, false, family, TCP_TABLE_OWNER_PID_LISTENER, 0);
                if (ret == 122) continue; // ERROR_INSUFFICIENT_BUFFER, size updated
                if (ret != 0) return;
                int count = Marshal.ReadInt32(buf);
                int rowSize = family == AF_INET
                    ? Marshal.SizeOf<MIB_TCPROW_OWNER_PID>()
                    : Marshal.SizeOf<MIB_TCP6ROW_OWNER_PID>();
                IntPtr rowPtr = IntPtr.Add(buf, 4);
                for (int i = 0; i < count; i++)
                {
                    int pid;
                    int rawPort;
                    if (family == AF_INET)
                    {
                        var row = Marshal.PtrToStructure<MIB_TCPROW_OWNER_PID>(rowPtr);
                        pid = unchecked((int)row.owningPid);
                        rawPort = unchecked((int)row.localPort);
                    }
                    else
                    {
                        var row = Marshal.PtrToStructure<MIB_TCP6ROW_OWNER_PID>(rowPtr);
                        pid = unchecked((int)row.owningPid);
                        rawPort = unchecked((int)row.localPort);
                    }
                    rowPtr = IntPtr.Add(rowPtr, rowSize);
                    if (pid <= 0) continue;
                    int port = Swap16(rawPort & 0xFFFF);
                    if (port <= 0 || port >= 65536) continue;
                    if (!map.TryGetValue(pid, out var list))
                    {
                        list = new List<int>();
                        map[pid] = list;
                    }
                    if (!list.Contains(port)) list.Add(port);
                }
                return;
            }
            finally
            {
                Marshal.FreeHGlobal(buf);
            }
        }
    }

    private static string BuildMatchText(string? name, string? path, string? id)
    {
        var parts = new List<string>(3);
        if (!string.IsNullOrEmpty(name)) parts.Add(name);
        if (!string.IsNullOrEmpty(path)) parts.Add(path);
        if (!string.IsNullOrEmpty(id)) parts.Add(id);
        return string.Join("|", parts);
    }

    private static bool MatchesAny(string text, string[] tokens)
    {
        foreach (var t in tokens)
        {
            if (text.Contains(t, StringComparison.OrdinalIgnoreCase)) return true;
        }
        return false;
    }

    private static bool IsGuiOnly(string text) => MatchesAny(text, GuiOnlyTokens);

    private void ScanProcesses(SortedSet<int> ports, List<string> sources, List<DetectedProc> detected, List<CoreProc> cores)
    {
        var listeners = GetListeningTcpPortsByPid();
        bool listeningContributed = false;
        Process[] procs;
        try { procs = Process.GetProcesses(); }
        catch { return; }

        foreach (var p in procs)
        {
            try
            {
                int pid = p.Id;
                string name = "";
                string path = "";
                try { name = p.ProcessName; } catch { }
                if (string.IsNullOrEmpty(name))
                {
                    try { name = Path.GetFileNameWithoutExtension(p.MainModule?.FileName ?? ""); } catch { }
                }
                try { path = p.MainModule?.FileName ?? ""; } catch { /* protected process */ }
                if (name.Length == 0 && path.Length == 0) continue;

                var text = BuildMatchText(name, path, null);
                bool isCore = MatchesAny(text, CoreTokens);
                bool isClient = MatchesAny(text, ClientTokens);
                if (!isCore && !isClient) continue;

                var procPorts = listeners.TryGetValue(pid, out var pl) ? pl.OrderBy(x => x).ToArray() : Array.Empty<int>();
                detected.Add(new DetectedProc(name.Length > 0 ? name : path, pid, procPorts));

                // Only the process name decides whether this is a GUI/helper
                // process: the real core can live under a "clash-verge-service"
                // folder (e.g. C:\ProgramData\clash-verge-service\cores\verge-mihomo.exe),
                // so matching the full path against GUI tokens would wrongly
                // exclude the proxy kernel.
                bool guiOnly = IsGuiOnly(name.Length > 0 ? name : Path.GetFileNameWithoutExtension(path));
                if (isCore && !guiOnly)
                {
                    cores.Add(new CoreProc(pid, name.Length > 0 ? name : path));
                    foreach (var port in procPorts)
                    {
                        ports.Add(port);
                        listeningContributed = true;
                    }
                }
            }
            catch { /* ignore one process */ }
            finally { p.Dispose(); }
        }
        if (listeningContributed) sources.Add("listening");
    }
}
