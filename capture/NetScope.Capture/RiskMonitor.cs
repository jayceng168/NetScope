using System.Diagnostics;
using System.Management;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace NetScope.Capture;

/// <summary>
/// 风险操作记录：监听进程创建（WMI Win32_ProcessStartTrace）、开机自启项变化（注册表 Run + 启动文件夹）和系统服务变化（Win32_Service 快照）。
/// 对命中规则的操作生成风险事件；不阻塞采集主流程，异常只记录在状态里。
/// </summary>
public sealed class RiskMonitor : IDisposable
{
    public sealed class RiskEvent
    {
        public long Ts { get; set; }
        public string Severity { get; set; } = "low";
        public string Category { get; set; } = "";
        public string Action { get; set; } = "";
        public string AppName { get; set; } = "";
        public string? Path { get; set; }
        public int? Pid { get; set; }
        public string Detail { get; set; } = "";
        public string? Cmdline { get; set; }
        public string Source { get; set; } = "";
        public string RuleId { get; set; } = "";
        public string EventKey { get; set; } = "";
    }

    private readonly List<RiskEvent> _events = new();
    private readonly HashSet<string> _seen = new(StringComparer.Ordinal);
    private readonly object _lock = new();
    private ManagementEventWatcher? _procWatcher;
    private Timer? _timer;
    private bool _active;
    private string? _error;
    private long _startedAtMs;
    private Dictionary<string, string> _runSnapshot = new(StringComparer.OrdinalIgnoreCase);
    private Dictionary<string, string> _serviceSnapshot = new(StringComparer.OrdinalIgnoreCase);
    private HashSet<string> _startupSnapshot = new(StringComparer.OrdinalIgnoreCase);
    private int _ruleCount = 0;

    public bool Active => _active;
    public string? Error => _error;
    public long StartedAtMs => _startedAtMs;

    public RiskMonitor()
    {
        _ruleCount = CommandRules.Length;
    }

    public void Start()
    {
        try
        {
            _startedAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            _runSnapshot = SnapshotRunKeys();
            _serviceSnapshot = SnapshotServices();
            _startupSnapshot = SnapshotStartupFolders();

            var query = new WqlEventQuery("SELECT * FROM Win32_ProcessStartTrace");
            _procWatcher = new ManagementEventWatcher(query);
            _procWatcher.EventArrived += OnProcessStart;
            _procWatcher.Start();

            _timer = new Timer(_ => SafePoll(), null, 2500, 2500);
            _active = true;
        }
        catch (Exception ex)
        {
            _error = ex.Message;
            _active = false;
        }
    }

    private void OnProcessStart(object sender, EventArrivedEventArgs e)
    {
        try
        {
            var pid = Convert.ToInt32(e.NewEvent["ProcessID"]);
            var name = Convert.ToString(e.NewEvent["ProcessName"]) ?? "";
            string? cmdline = null;
            string? path = null;
            try
            {
                using var searcher = new ManagementObjectSearcher(
                    $"SELECT ExecutablePath, CommandLine FROM Win32_Process WHERE ProcessId = {pid}");
                foreach (ManagementObject mo in searcher.Get())
                {
                    path = Convert.ToString(mo["ExecutablePath"]);
                    cmdline = Convert.ToString(mo["CommandLine"]);
                    break;
                }
            }
            catch { /* 进程可能已退出 */ }
            EvaluateCommand(pid, name, path, cmdline ?? "");
        }
        catch { /* ignore monitoring errors */ }
    }

    private static readonly (string Id, string Severity, string Action, string Pattern)[] CommandRules =
    {
        ("ps-encoded", "high", "PowerShell 编码/隐藏命令", @"(?i)(powershell|pwsh)(\.exe)?.{0,120}(-enc|-encodedcommand|-e\s+\S+|(?<![\w-])-w(indowstyle)?\s+hidden)"),
        ("ps-download-iex", "high", "下载后直接执行脚本", @"(?i)(downloadstring|downloadfile|invoke-expression|(?<![\w])iex\s*\(|frombase64string).{0,200}(http|https|file://)"),
        ("mshta-remote", "high", "mshta 执行远程脚本", @"(?i)mshta(\.exe)?\s+(http|https|javascript|vbscript)"),
        ("regsvr32-remote", "high", "regsvr32 远程脚本", @"(?i)regsvr32(\.exe)?.*(/i:http|scrobj\.dll)"),
        ("lsass-dump", "high", "导出 LSASS 进程内存", @"(?i)(procdump|comsvcs\.dll|rundll32).{0,120}(lsass|minidump)"),
        ("shadow-delete", "high", "删除卷影副本/备份", @"(?i)(vssadmin(\.exe)?\s+delete\s+shadows|wbadmin(\.exe)?\s+delete|bcdedit(\.exe)?\s+/set\s+recoveryenabled\s+no)"),
        ("eventlog-clear", "high", "清空 Windows 事件日志", @"(?i)wevtutil(\.exe)?\s+cl|Clear-EventLog"),
        ("defender-disable", "high", "关闭 Defender 防护", @"(?i)(set-mppreference.*disable|sc\s+(stop|delete)\s+windefend|add-mppreference.*exclusion)"),
        ("firewall-change", "medium", "修改 Windows 防火墙规则", @"(?i)netsh(\.exe)?\s+advfirewall|netsh\s+firewall\s+set"),
        ("service-create", "medium", "创建或修改系统服务", @"(?i)sc(\.exe)?\s+(create|config|delete)\s+\w+"),
        ("scheduled-task", "medium", "创建计划任务", @"(?i)(schtasks(\.exe)?\s+/(create|change|delete)|register-scheduledtask)"),
        ("registry-run", "medium", "修改开机自启注册表项", @"(?i)reg(\.exe)?\s+add\s+[^\r\n]*\\Run(Once)?\b"),
        ("user-add", "medium", "创建用户或加入管理员组", @"(?i)(net(\.exe)?\s+user\s+\S+\s+/add|net\s+localgroup\s+administrators\s+\S+\s+/add)"),
        ("temp-exec", "medium", "从临时目录启动可执行文件", @"(?i)[\\/]appdata[\\/]local[\\/]temp[\\/]|\\temp\\[^\s]+\.(exe|bat|cmd|ps1|vbs|js)\b"),
        ("bits-certutil", "medium", "BITS/证书工具下载", @"(?i)(bitsadmin(\.exe)?\s+/transfer|certutil(\.exe)?\s+-urlcache)"),
        ("wmic-create", "medium", "WMIC 创建进程", @"(?i)wmic(\.exe)?\s+process\s+call\s+create"),
        ("taskkill-force", "low", "强制结束进程", @"(?i)taskkill(\.exe)?\s+/f|taskkill\s+\.{0,80}/im"),
        ("icacls-weak", "medium", "修改文件/目录访问控制权限", @"(?i)(icacls(\.exe)?\s+.*(grant|setowner)|takeown(\.exe)?\s+/f)"),
    };

    private static readonly Regex[] RuleRegexes = CommandRules.Select(r => new Regex(r.Pattern, RegexOptions.Compiled)).ToArray();

    private void EvaluateCommand(int pid, string name, string? path, string cmdline)
    {
        var hit = false;
        for (int i = 0; i < RuleRegexes.Length; i++)
        {
            try
            {
                if (!RuleRegexes[i].IsMatch(name + " " + (cmdline ?? ""))) continue;
                var rule = CommandRules[i];
                AddEvent(rule.Severity, "process", "可疑进程： " + rule.Action, name, path, pid,
                    $"进程 {name}（PID {pid}）的命令行命中规则 {rule.Id}", cmdline, "Win32_ProcessStartTrace", rule.Id);
                hit = true;
            }
            catch { }
        }
        if (!hit && !string.IsNullOrWhiteSpace(cmdline) && cmdline!.Length > 400)
        {
            // 很长又不命中规则的命令行无记录价值。
        }
    }

    private void SafePoll()
    {
        try
        {
            PollRunKeys();
            PollStartupFolders();
            PollServices();
        }
        catch (Exception ex) { _error = ex.Message; }
    }

    private static Dictionary<string, string> SnapshotRunKeys()
    {
        var d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        void AddFrom(RegistryKey root, string sub)
        {
            try
            {
                using var k = root.OpenSubKey(sub);
                if (k == null) return;
                foreach (var n in k.GetValueNames())
                {
                    try { d[$"{root.Name}|{sub}|{n}"] = Convert.ToString(k.GetValue(n)) ?? ""; } catch { }
                }
            }
            catch { }
        }
        AddFrom(Registry.CurrentUser, @"Software\Microsoft\Windows\CurrentVersion\Run");
        AddFrom(Registry.CurrentUser, @"Software\Microsoft\Windows\CurrentVersion\RunOnce");
        AddFrom(Registry.LocalMachine, @"Software\Microsoft\Windows\CurrentVersion\Run");
        AddFrom(Registry.LocalMachine, @"Software\Microsoft\Windows\CurrentVersion\RunOnce");
        AddFrom(Registry.LocalMachine, @"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run");
        AddFrom(Registry.LocalMachine, @"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\RunOnce");
        return d;
    }

    private void PollRunKeys()
    {
        var now = SnapshotRunKeys();
        foreach (var kv in now)
        {
            if (!_runSnapshot.ContainsKey(kv.Key))
                AddEvent("medium", "autostart", "新增开机启动项（注册表 Run）", Path.GetFileNameWithoutExtension(kv.Value), null, null,
                    $"{kv.Key} = {kv.Value}", null, "RegistryRun", "autostart-add");
        }
        foreach (var kv in _runSnapshot)
        {
            if (!now.ContainsKey(kv.Key))
                AddEvent("low", "autostart", "删除开机启动项（注册表 Run）", "", null, null,
                    $"{kv.Key} 原值 = {kv.Value}", null, "RegistryRun", "autostart-remove");
            else if (!string.Equals(now[kv.Key], kv.Value, StringComparison.OrdinalIgnoreCase))
                AddEvent("medium", "autostart", "修改开机启动项（注册表 Run）", "", null, null,
                    $"{kv.Key}：{kv.Value} → {now[kv.Key]}", null, "RegistryRun", "autostart-change");
        }
        _runSnapshot = now;
    }

    private static HashSet<string> SnapshotStartupFolders()
    {
        var s = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var folder in new[]
                 {
                     Environment.GetFolderPath(Environment.SpecialFolder.Startup),
                     Environment.GetFolderPath(Environment.SpecialFolder.CommonStartup)
                 })
        {
            try { if (Directory.Exists(folder)) foreach (var f in Directory.GetFiles(folder)) s.Add(f); } catch { }
        }
        return s;
    }

    private void PollStartupFolders()
    {
        var now = SnapshotStartupFolders();
        foreach (var f in now) if (!_startupSnapshot.Contains(f))
            AddEvent("medium", "autostart", "新增启动文件夹项", Path.GetFileName(f), f, null, f, null, "StartupFolder", "startup-add");
        foreach (var f in _startupSnapshot) if (!now.Contains(f))
            AddEvent("low", "autostart", "删除启动文件夹项", Path.GetFileName(f), f, null, f, null, "StartupFolder", "startup-remove");
        _startupSnapshot = now;
    }

    private static Dictionary<string, string> SnapshotServices()
    {
        // Reading the Services registry hive is ~100x cheaper than a Win32_Service WMI
        // query (hundreds of milliseconds every 2.5s made this the biggest idle cost).
        var d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            using var root = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services");
            if (root != null)
            {
                foreach (var name in root.GetSubKeyNames())
                {
                    try
                    {
                        using var k = root.OpenSubKey(name);
                        if (k == null) continue;
                        var display = Convert.ToString(k.GetValue("DisplayName")) ?? "";
                        var image = Convert.ToString(k.GetValue("ImagePath")) ?? "";
                        d[name] = display + "|" + image;
                    }
                    catch { }
                }
            }
        }
        catch { }
        return d;
    }

    private void PollServices()
    {
        var now = SnapshotServices();
        foreach (var kv in now)
        {
            if (_serviceSnapshot.ContainsKey(kv.Key)) continue;
            var parts = kv.Value.Split('|', 2);
            var disp = parts[0];
            var path = parts.Length > 1 ? parts[1] : "";
            var sev = path.Contains("\\Temp\\", StringComparison.OrdinalIgnoreCase) || path.Contains("powershell", StringComparison.OrdinalIgnoreCase) ? "high" : "medium";
            AddEvent(sev, "service", "安装/注册新的系统服务", disp, null, null,
                $"服务 {kv.Key}：{disp} · {path}", null, "Win32_Service", "service-new");
        }
        foreach (var kv in _serviceSnapshot) if (!now.ContainsKey(kv.Key))
            AddEvent("low", "service", "删除系统服务", kv.Key, null, null, kv.Value, null, "Win32_Service", "service-delete");
        _serviceSnapshot = now;
    }

    private void AddEvent(string severity, string category, string action, string appName, string? path, int? pid,
        string detail, string? cmdline, string source, string ruleId)
    {
        var ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var keyRaw = $"{ts}|{ruleId}|{pid}|{detail}";
        var key = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(keyRaw))).Substring(0, 24);
        lock (_lock)
        {
            if (!_seen.Add(key)) return;
            _events.Add(new RiskEvent
            {
                Ts = ts, Severity = severity, Category = category, Action = action, AppName = appName ?? "",
                Path = path, Pid = pid, Detail = detail, Cmdline = cmdline, Source = source,
                RuleId = ruleId, EventKey = key,
            });
            if (_events.Count > 5000) _events.RemoveRange(0, _events.Count - 5000);
        }
        Program.Log($"risk event [{severity}] {category} {action} pid={pid} {detail}");
    }

    public List<RiskEvent> GetEvents()
    {
        lock (_lock) return _events.ToList();
    }

    public object GetStatus() => new
    {
        active = _active,
        error = _error,
        startedAtMs = _startedAtMs,
        eventCount = _events.Count,
        ruleCount = _ruleCount,
        backends = "Win32_ProcessStartTrace + 注册表 Run 轮询 + 启动文件夹轮询 + Win32_Service 轮询",
    };

    public void Dispose()
    {
        try { _timer?.Dispose(); } catch { }
        try { _procWatcher?.Stop(); } catch { }
        try { _procWatcher?.Dispose(); } catch { }
        _active = false;
    }
}
