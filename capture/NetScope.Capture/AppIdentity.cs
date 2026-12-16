using System.Runtime.InteropServices;
using System.Text;

namespace NetScope.Capture;

/// <summary>
/// Canonical application identity shared by ETW traffic and SRUM power records.
/// The canonical id is a lower-cased path (or package/virtual id) so that both
/// sources join onto the same "real software" entry.
/// </summary>
public static class AppIdentity
{
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern uint QueryDosDevice(string lpDeviceName, StringBuilder lpTargetPath, int ucchMax);

    private static readonly object MapLock = new();
    private static Dictionary<string, string>? _deviceToDrive;

    public sealed record AppRef(string Id, string Name, string Path);

    private static Dictionary<string, string> DeviceMap()
    {
        if (_deviceToDrive != null) return _deviceToDrive;
        lock (MapLock)
        {
            if (_deviceToDrive != null) return _deviceToDrive;
            var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (char c = 'A'; c <= 'Z'; c++)
            {
                var sb = new StringBuilder(1024);
                try
                {
                    if (QueryDosDevice(c + ":", sb, sb.Capacity) > 0)
                    {
                        foreach (var target in sb.ToString().Split('\0', StringSplitOptions.RemoveEmptyEntries))
                        {
                            if (target.StartsWith(@"\Device\", StringComparison.OrdinalIgnoreCase))
                                map[target.TrimEnd('\\')] = c + ":";
                        }
                    }
                }
                catch { /* ignore */ }
            }
            _deviceToDrive = map;
            return map;
        }
    }

    /// <summary>Normalize a raw path / SRUM AppId into (id, display path, basename).</summary>
    public static AppRef Normalize(string? raw)
    {
        var s = (raw ?? "").Trim().Trim('"');
        if (s.Length == 0) return new AppRef("unknown", "未知应用", "");

        // SRUM represents service instances of svchost as "svchost.exe [group] [service]".
        // Aggregate them to the executable so they line up with ETW process paths.
        var bracket = s.IndexOf(" [", StringComparison.Ordinal);
        if (bracket > 0) s = s[..bracket].Trim();

        // Package / virtual identifiers (e.g. Microsoft.YourPhone_1.25_x64__8weky...).
        if (!LooksLikePath(s))
        {
            var id = s.ToLowerInvariant();
            var display = s;
            if (s.StartsWith("Microsoft.", StringComparison.OrdinalIgnoreCase) || s.Contains("_", StringComparison.Ordinal))
            {
                var us = s.IndexOf('_');
                if (us > 0) display = s[..us];
            }
            return new AppRef(id, display, "");
        }

        s = s.Replace('/', '\\');
        if (s.StartsWith(@"\\?\", StringComparison.Ordinal)) s = s[4..];

        var winDir = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        if (s.StartsWith(@"\SystemRoot\", StringComparison.OrdinalIgnoreCase))
            s = winDir + "\\" + s[@"\SystemRoot\".Length..];
        else if (s.StartsWith(@"\Windows\", StringComparison.OrdinalIgnoreCase))
            s = winDir + s[@"\Windows".Length..];

        if (s.StartsWith(@"\Device\", StringComparison.OrdinalIgnoreCase))
        {
            var map = DeviceMap();
            foreach (var kv in map)
            {
                if (s.StartsWith(kv.Key + "\\", StringComparison.OrdinalIgnoreCase))
                {
                    s = kv.Value + s[kv.Key.Length..];
                    break;
                }
            }
        }

        try { s = Environment.ExpandEnvironmentVariables(s); } catch { /* ignore */ }

        // Collapse redundant separators (but keep UNC prefix intact).
        if (!s.StartsWith(@"\\", StringComparison.Ordinal))
        {
            while (s.Contains(@"\\")) s = s.Replace(@"\\", @"\");
        }

        var trimmed = s.TrimEnd('\\');
        var slash = trimmed.LastIndexOf('\\');
        var baseName = slash >= 0 ? trimmed[(slash + 1)..] : trimmed;
        if (baseName.Length == 0) baseName = trimmed;

        // Protected kernel pseudo processes reported by SRUM without a path.
        if (!trimmed.Contains('\\') && !trimmed.Contains(':'))
            return new AppRef(trimmed.ToLowerInvariant(), trimmed, "");

        return new AppRef(trimmed.ToLowerInvariant(), baseName, trimmed);
    }

    private static bool LooksLikePath(string s)
    {
        if (s.Contains('\\') || s.Contains('/')) return true;
        if (s.Length >= 2 && s[1] == ':' && char.IsLetter(s[0])) return true;
        return false;
    }

    /// <summary>Friendly display name used before the UI's own dictionary is applied.</summary>
    public static string DefaultName(string raw)
    {
        var r = Normalize(raw);
        var n = r.Name;
        if (n.Length == 0) return raw;
        if (n.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) n = n[..^4];
        return n;
    }
}
