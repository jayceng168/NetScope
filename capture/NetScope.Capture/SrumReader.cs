using System.Diagnostics;
using System.Globalization;
using System.Text;

namespace NetScope.Capture;

/// <summary>
/// Imports per-application energy records from Windows SRUM (System Resource
/// Usage Monitor) through the documented `powercfg /srumutil` export. SRUM is
/// Windows' own Energy Estimation Engine and records real measured/estimated
/// energy per application, including CPU, display, disk and network components.
/// </summary>
public sealed class SrumReader : IDisposable
{
    private readonly object _lock = new();
    private Dictionary<string, PowerBucket> _buckets = new();
    private readonly ManualResetEventSlim _ready = new(false);
    private readonly ManualResetEventSlim _networkReady = new(false);
    private Dictionary<string, NetBucket> _netBuckets = new(StringComparer.Ordinal);
    private Timer? _timer;
    private int _importing;
    private int _networkImporting;

    private sealed class PowerBucket
    {
        public string App = "";
        public long Minute;
        public double TotalMj;
        public double CpuMj;
        public double DisplayMj;
        public double DiskMj;
        public double NetworkMj;
        public double OtherMj;
        public double ActiveMs;
    }

    public bool Available { get; private set; }
    public string? Error { get; private set; }
    public long LastImportAt { get; private set; }
    public long LastDurationMs { get; private set; }
    public long LatestMinute { get; private set; }
    public long EarliestMinute { get; private set; }
    public long RowsParsed { get; private set; }
    public long RowsSkipped { get; private set; }
    public int ImportCount { get; private set; }
    public int BucketCount => _buckets.Count;
    public bool Enabled { get; }
    public bool NetworkAvailable { get; private set; }
    public string? NetworkError { get; private set; }
    public long NetworkImportAt { get; private set; }
    public long NetworkDurationMs { get; private set; }
    public long NetworkRows { get; private set; }
    public long NetworkSkipped { get; private set; }
    public int NetworkImportCount { get; private set; }
    public long NetworkEarliestMinute { get; private set; }
    public long NetworkLatestMinute { get; private set; }
    public int NetworkBucketCount => _netBuckets.Count;

    public SrumReader(bool enabled = true)
    {
        Enabled = enabled;
    }

    public void Start()
    {
        if (!Enabled)
        {
            _ready.Set();
            _networkReady.Set();
            return;
        }
        _timer = new Timer(_ => TriggerImport(), null, 0, 300000);
    }

    public bool WaitReady(int timeoutMs) => !Enabled || _ready.Wait(timeoutMs);

    public bool WaitNetworkReady(int timeoutMs) => !Enabled || _networkReady.Wait(timeoutMs);

    private void TriggerImport()
    {
        if (Interlocked.Exchange(ref _importing, 1) == 1) return;
        try { ImportOnce(); }
        finally { Interlocked.Exchange(ref _importing, 0); }
    }

    private void ImportOnce()
    {
        try { ImportEnergyOnce(); }
        catch (Exception ex)
        {
            lock (_lock)
            {
                Error = ex.Message;
                LastImportAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            }
            try { _ready.Set(); } catch { }
        }
        try { ImportNetworkOnce(); }
        catch (Exception ex)
        {
            lock (_lock)
            {
                NetworkError = ex.Message;
                NetworkImportAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            }
            try { _networkReady.Set(); } catch { }
        }
    }

    private void ImportEnergyOnce()
    {
        var sw = Stopwatch.StartNew();
        string? tmp = null;
        try
        {
            var dir = Path.Combine(Path.GetTempPath(), "NetScope");
            Directory.CreateDirectory(dir);
            tmp = Path.Combine(dir, $"srum-{Environment.ProcessId}-{Environment.TickCount64}.csv");
            var powercfg = Path.Combine(Environment.SystemDirectory, "powercfg.exe");
            var psi = new ProcessStartInfo
            {
                FileName = powercfg,
                Arguments = $"/srumutil /output \"{tmp}\" /csv",
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            };
            using (var p = Process.Start(psi))
            {
                if (p == null) throw new Exception("无法启动 powercfg.exe");
                var stdout = p.StandardOutput.ReadToEndAsync();
                var stderr = p.StandardError.ReadToEndAsync();
                if (!p.WaitForExit(120000))
                {
                    try { p.Kill(true); } catch { }
                    throw new Exception("powercfg /srumutil 导出超时");
                }
                if (p.ExitCode != 0)
                    throw new Exception($"powercfg /srumutil 失败 (exit {p.ExitCode}): {Truncate(stderr.Result + stdout.Result, 300)}");
            }
            if (!File.Exists(tmp)) throw new Exception("SRUM 导出文件不存在");
            if (new FileInfo(tmp).Length == 0)
            {
                lock (_lock)
                {
                    Available = true;
                    Error = null;
                    _buckets = new Dictionary<string, PowerBucket>();
                    RowsParsed = 0;
                    LatestMinute = 0;
                    EarliestMinute = 0;
                    LastImportAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    LastDurationMs = sw.ElapsedMilliseconds;
                    ImportCount++;
                }
                _ready.Set();
                return;
            }

            var next = new Dictionary<string, PowerBucket>(4096);
            long rows = 0, skipped = 0;
            long minMinute = long.MaxValue, maxMinute = 0;
            int idxApp = -1, idxTime = -1, idxActive = -1, idxCpu = -1, idxDisplay = -1, idxDisk = -1,
                idxNet = -1, idxMbb = -1, idxOther = -1, idxSoc = -1, idxEmi = -1, idxTotal = -1;
            bool headerSeen = false;
            var formats = new[]
            {
                "yyyy-MM-dd:HH:mm:ss.ffff", "yyyy-MM-dd:HH:mm:ss.fff", "yyyy-MM-dd:HH:mm:ss",
                "yyyy-MM-dd HH:mm:ss.ffff", "yyyy-MM-dd HH:mm:ss", "yyyy-MM-dd:HH:mm",
            };

            foreach (var line in File.ReadLines(tmp, Encoding.UTF8))
            {
                if (line.Length == 0) continue;
                if (!headerSeen)
                {
                    var cols = ParseCsvLine(line);
                    for (int i = 0; i < cols.Count; i++)
                    {
                        var c = cols[i].Trim().Trim('\uFEFF');
                        switch (c)
                        {
                            case "AppId": idxApp = i; break;
                            case "TimeStamp": idxTime = i; break;
                            case "TimeInMSec": idxActive = i; break;
                            case "CPUEnergyConsumption": idxCpu = i; break;
                            case "DisplayEnergyConsumption": idxDisplay = i; break;
                            case "DiskEnergyConsumption": idxDisk = i; break;
                            case "NetworkEnergyConsumption": idxNet = i; break;
                            case "MBBEnergyConsumption": idxMbb = i; break;
                            case "OtherEnergyConsumption": idxOther = i; break;
                            case "SocEnergyConsumption": idxSoc = i; break;
                            case "EmiEnergyConsumption": idxEmi = i; break;
                            case "TotalEnergyConsumption": idxTotal = i; break;
                        }
                    }
                    if (idxApp < 0 || idxTime < 0 || idxTotal < 0)
                        throw new Exception("SRUM CSV 缺少必要列 (AppId/TimeStamp/TotalEnergyConsumption)");
                    headerSeen = true;
                    continue;
                }
                rows++;
                var f = ParseCsvLine(line);
                if (f.Count <= Math.Max(idxApp, Math.Max(idxTime, idxTotal)))
                {
                    skipped++;
                    continue;
                }
                var appRaw = f[idxApp];
                if (string.IsNullOrWhiteSpace(appRaw)) { skipped++; continue; }
                if (!DateTime.TryParseExact(f[idxTime].Trim(), formats, CultureInfo.InvariantCulture,
                        DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var dt))
                {
                    skipped++;
                    continue;
                }
                var minute = new DateTimeOffset(DateTime.SpecifyKind(dt, DateTimeKind.Utc)).ToUnixTimeMilliseconds() / 60000;

                double D(int idx) => idx >= 0 && idx < f.Count && double.TryParse(f[idx], NumberStyles.Float, CultureInfo.InvariantCulture, out var v) ? v : 0;
                var active = D(idxActive);
                var cpu = D(idxCpu);
                var display = D(idxDisplay);
                var disk = D(idxDisk);
                var network = D(idxNet) + D(idxMbb);
                var otherRaw = D(idxOther) + D(idxSoc) + D(idxEmi);
                var total = D(idxTotal);
                if (total <= 0) total = cpu + display + disk + network + otherRaw;
                if (total <= 0) { skipped++; continue; }
                var other = Math.Max(0, total - cpu - display - disk - network);
                if (other <= 0 && otherRaw > 0 && total > 0) other = 0;

                var app = AppIdentity.Normalize(appRaw);
                var key = app.Id + "|" + minute;
                if (!next.TryGetValue(key, out var b))
                {
                    b = new PowerBucket { App = app.Id, Minute = minute };
                    next[key] = b;
                }
                b.TotalMj += total;
                b.CpuMj += cpu;
                b.DisplayMj += display;
                b.DiskMj += disk;
                b.NetworkMj += network;
                b.OtherMj += other;
                b.ActiveMs += active;
                if (minute < minMinute) minMinute = minute;
                if (minute > maxMinute) maxMinute = minute;
            }

            lock (_lock)
            {
                _buckets = next;
                Available = true;
                Error = null;
                RowsParsed = rows;
                RowsSkipped = skipped;
                LatestMinute = maxMinute;
                EarliestMinute = minMinute == long.MaxValue ? 0 : minMinute;
                LastImportAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                LastDurationMs = sw.ElapsedMilliseconds;
                ImportCount++;
            }
            _ready.Set();
        }
        catch (Exception ex)
        {
            lock (_lock)
            {
                Error = ex.Message;
                LastImportAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                LastDurationMs = sw.ElapsedMilliseconds;
            }
            _ready.Set();
        }
        finally
        {
            try { if (tmp != null && File.Exists(tmp)) File.Delete(tmp); } catch { }
        }
    }

    private void ImportNetworkOnce()
    {
        if (Interlocked.Exchange(ref _networkImporting, 1) == 1) return;
        var sw = Stopwatch.StartNew();
        bool ok = false;
        try
        {
            var res = SrumNetworkReader.Read();
            lock (_lock)
            {
                _netBuckets = res.Buckets;
                NetworkAvailable = true;
                NetworkError = null;
                NetworkRows = res.Rows;
                NetworkSkipped = res.Skipped;
                NetworkEarliestMinute = res.EarliestMinute;
                NetworkLatestMinute = res.LatestMinute;
                NetworkImportAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                NetworkDurationMs = sw.ElapsedMilliseconds;
                NetworkImportCount++;
                ok = true;
            }
        }
        catch (Exception ex)
        {
            lock (_lock)
            {
                NetworkError = ex.Message;
                NetworkImportAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                NetworkDurationMs = sw.ElapsedMilliseconds;
            }
        }
        finally
        {
            try { _networkReady.Set(); } catch { }
            Interlocked.Exchange(ref _networkImporting, 0);
        }
        if (ok)
        {
            try { GC.Collect(2, GCCollectionMode.Optimized, false); } catch { }
        }
    }

    public List<object> Snapshot(long sinceMinute)
    {
        lock (_lock)
        {
            return _buckets.Values
                .Where(b => b.Minute >= sinceMinute)
                .Select(b => (object)new
                {
                    app = b.App,
                    minute = b.Minute,
                    totalMj = Math.Round(b.TotalMj, 2),
                    cpuMj = Math.Round(b.CpuMj, 2),
                    displayMj = Math.Round(b.DisplayMj, 2),
                    diskMj = Math.Round(b.DiskMj, 2),
                    networkMj = Math.Round(b.NetworkMj, 2),
                    otherMj = Math.Round(b.OtherMj, 2),
                    activeMs = Math.Round(b.ActiveMs, 2),
                })
                .ToList();
        }
    }

    public List<object> SnapshotNetwork(long sinceMinute)
    {
        lock (_lock)
        {
            return _netBuckets.Values
                .Where(b => b.Minute >= sinceMinute)
                .OrderBy(b => b.Minute)
                .ThenBy(b => b.App, StringComparer.Ordinal)
                .Select(b => (object)new
                {
                    app = b.App,
                    name = b.Name,
                    path = b.Path,
                    minute = b.Minute,
                    upBytes = b.UpBytes,
                    downBytes = b.DownBytes,
                })
                .ToList();
        }
    }

    public object GetStats()
    {
        lock (_lock)
        {
            return new
            {
                enabled = Enabled,
                available = Enabled && Available,
                loading = Enabled && !_ready.IsSet,
                error = Enabled ? Error : null,
                importedAt = LastImportAt,
                durationMs = LastDurationMs,
                latestMinute = LatestMinute,
                earliestMinute = EarliestMinute,
                rows = RowsParsed,
                skipped = RowsSkipped,
                buckets = _buckets.Count,
                importCount = ImportCount,
                networkAvailable = Enabled && NetworkAvailable,
                networkError = Enabled ? NetworkError : null,
                networkImportAt = NetworkImportAt,
                networkDurationMs = NetworkDurationMs,
                networkRows = NetworkRows,
                networkSkipped = NetworkSkipped,
                networkBuckets = _netBuckets.Count,
                networkEarliestMinute = NetworkEarliestMinute,
                networkLatestMinute = NetworkLatestMinute,
                networkImportCount = NetworkImportCount,
            };
        }
    }

    private static string Truncate(string s, int max) => s.Length <= max ? s : s[..max];

    private static List<string> ParseCsvLine(string line)
    {
        var result = new List<string>(32);
        var sb = new StringBuilder();
        bool inQuotes = false;
        for (int i = 0; i < line.Length; i++)
        {
            char ch = line[i];
            if (inQuotes)
            {
                if (ch == '"')
                {
                    if (i + 1 < line.Length && line[i + 1] == '"') { sb.Append('"'); i++; }
                    else inQuotes = false;
                }
                else sb.Append(ch);
            }
            else if (ch == '"') inQuotes = true;
            else if (ch == ',') { result.Add(sb.ToString()); sb.Clear(); }
            else sb.Append(ch);
        }
        result.Add(sb.ToString());
        return result;
    }

    public void Dispose()
    {
        try { _timer?.Dispose(); } catch { }
    }
}

public sealed class NetBucket
{
    public string App { get; set; } = "";
    public string Name { get; set; } = "";
    public string Path { get; set; } = "";
    public long Minute { get; set; }
    public long UpBytes { get; set; }
    public long DownBytes { get; set; }
}
