using System.Diagnostics;
using System.Text;

namespace NetScope.Capture;

/// <summary>Lightweight optional diagnostics for locating capture CPU hotspots.</summary>
public static class PerfDiag
{
    private static readonly object Gate = new();
    private static readonly Dictionary<string, (long Count, long Ticks)> Stats = new();
    private static TimeSpan _lastCpu = Process.GetCurrentProcess().TotalProcessorTime;

    public static void Add(string key, long startTimestamp)
    {
        var elapsed = Stopwatch.GetTimestamp() - startTimestamp;
        lock (Gate)
        {
            Stats.TryGetValue(key, out var cur);
            Stats[key] = (cur.Count + 1, cur.Ticks + elapsed);
        }
    }

    public static string Snapshot(int windowMs)
    {
        var cpu = Process.GetCurrentProcess().TotalProcessorTime;
        var cpuMs = Math.Max(0, (cpu - _lastCpu).TotalMilliseconds);
        _lastCpu = cpu;
        var sb = new StringBuilder();
        sb.Append($"perf {windowMs}ms proc={cpuMs:F0}ms ({cpuMs / windowMs * 100:F1}% onecore)");
        lock (Gate)
        {
            foreach (var kv in Stats.OrderByDescending(p => p.Value.Ticks).Take(12))
            {
                var ms = kv.Value.Ticks * 1000.0 / Stopwatch.Frequency;
                sb.Append($" | {kv.Key} n={kv.Value.Count} avg={ms / Math.Max(1, kv.Value.Count):F1}ms total={ms:F0}ms");
            }
            Stats.Clear();
        }
        return sb.ToString();
    }
}
