using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using LibreHardwareMonitor.Hardware;
using Microsoft.Win32;

namespace NetScope.Capture;

/// <summary>
/// One minute x component hardware power bucket.
/// </summary>
public sealed record HardwareBucketRow(long Minute, string Component, double WattsAvg, double WattsMax, double EnergyWh, string Source, double? TempC);

/// <summary>
/// Hardware power monitor: LibreHardwareMonitorLib for measured GPU/CPU power + sensors,
/// nvidia-smi fallback for GPU, and model based estimates for CPU/memory/storage/other.
/// Battery is reported separately and never added to the component total.
/// </summary>
public sealed class HardwareMonitor : IDisposable
{
    // 有实时页面时按 1s 刷新（与任务管理器刷新节奏一致）；静默空闲时按 30s 省电采样。
    private const double SampleIntervalMs = 1000;
    private const int IdleSampleIntervalMs = 30000;
    private const double LhmMinValidWatts = 0.5;
    private const double OtherWatts = 15.0;
    private const double StorageWattsPerDisk = 2.0;
    private const double MemoryBaseWatts = 2.5;
    private const double MemoryWattsPerGb = 0.35;
    private const int RetentionDays = 31;
    private const long NvidiaSmiMinIntervalMs = 2000;

    // Test hook: force the degraded (no LHM) path without touching production behavior.
    internal static bool DisableLhmForTest { get; set; }

    private readonly CpuSampler _cpu;
    private readonly int? _cpuTdpOverride;
    private readonly object _lock = new();
    private readonly object _startLock = new();
    private readonly object _smiLock = new();
    private readonly ManualResetEventSlim _stop = new(false);
    private readonly ManualResetEventSlim _initDone = new(false);

    private Computer? _computer;
    private Thread? _samplerThread;
    private Thread? _batteryThread;
    private volatile bool _started;
    private volatile bool _disposed;
    private volatile bool _lhmActive;
    private volatile bool _stopRequested;
    private volatile string? _error;
    private int _lhmConsecutiveErrors;

    private List<ComponentSample> _components = new();
    private double _totalWatts;
    private long _lastSampleAtMs;
    private long _sampleCount;
    private Dictionary<string, object?> _sensors = new();
    private BatteryReading _battery = new(false, true, null, null, "unavailable", "电池信息尚未采集");
    private readonly Dictionary<(long Minute, string Component), BucketAcc> _buckets = new();
    private long _lastPruneMinute;

    private NvidiaSmiResult? _smiResult;
    private long _smiLastAttemptMs = long.MinValue;
    private bool _smiRunning;
    private string _smiStatus = "not-needed";

    public HardwareMonitor(CpuSampler cpu, int? cpuTdpWatts = null)
    {
        _cpu = cpu ?? throw new ArgumentNullException(nameof(cpu));
        _cpuTdpOverride = cpuTdpWatts;
    }

    /// <summary>True when LibreHardwareMonitorLib opened successfully and sampling is active.</summary>
    public bool Active => _lhmActive;

    /// <summary>Last initialization / sampling error, if any.</summary>
    public string? Error => _error;

    public void Start()
    {
        lock (_startLock)
        {
            if (_started) return;
            _started = true;
        }

        _samplerThread = new Thread(SamplerLoop) { IsBackground = true, Name = "NetScope-Hardware" };
        _samplerThread.Start();
        _batteryThread = new Thread(BatteryLoop) { IsBackground = true, Name = "NetScope-Battery" };
        _batteryThread.Start();
        try { _initDone.Wait(10000); } catch { }
    }

    private void SamplerLoop()
    {
        try
        {
            InitializeLhm();
        }
        catch (Exception ex)
        {
            _lhmActive = false;
            _error = "LibreHardwareMonitor 初始化失败: " + ex.Message;
        }
        finally
        {
            try { _initDone.Set(); } catch { }
        }

        try { SampleOnce(); } catch (Exception ex) { HandleSampleException(ex); }

        while (!_stopRequested)
        {
            try
            {
                var idle = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - LiveActivity.LastLiveAtMs > 20000;
                var wait = idle ? IdleSampleIntervalMs : (int)SampleIntervalMs;
                if (_stop.Wait(wait)) break;
            }
            catch
            {
                break;
            }
            if (_stopRequested) break;
            try { SampleOnce(); } catch (Exception ex) { HandleSampleException(ex); }
        }
    }

    private void InitializeLhm()
    {
        var disabledByEnv = Environment.GetEnvironmentVariable("NETSCOPE_HARDWARE_DISABLE_LHM") == "1";
        if (DisableLhmForTest || disabledByEnv)
        {
            _lhmActive = false;
            _error = "LibreHardwareMonitor 已禁用（测试降级开关）";
            return;
        }

        var computer = new Computer
        {
            IsCpuEnabled = true,
            IsGpuEnabled = true,
            IsMemoryEnabled = true,
            IsMotherboardEnabled = true,
            IsStorageEnabled = true,
            // 只保留功耗与温度有用的类别：网卡/控制器/PSU 传感器用不上，少枚举可降低内存与 CPU；
            // 电池信息由 BatteryInfo（WMI）单独读取。
            IsNetworkEnabled = false,
            IsControllerEnabled = false,
            IsBatteryEnabled = false,
            IsPsuEnabled = false,
        };
        try
        {
            computer.Open();
            _computer = computer;
            _lhmActive = true;
            _lhmConsecutiveErrors = 0;
            _error = null;
        }
        catch (Exception ex)
        {
            _lhmActive = false;
            _error = "LibreHardwareMonitor 初始化失败: " + ex.Message;
            try { computer.Close(); } catch { }
        }
    }

    private void HandleSampleException(Exception ex)
    {
        _error = "硬件功耗采样失败: " + ex.Message;
    }

    private void BatteryLoop()
    {
        while (!_stopRequested)
        {
            try
            {
                var reading = BatteryInfo.GetSnapshot();
                lock (_lock) { _battery = reading; }
            }
            catch (Exception ex)
            {
                bool acOnline = true;
                try { acOnline = SystemInfo.GetPower().acOnline; } catch { }
                lock (_lock)
                {
                    _battery = new BatteryReading(false, acOnline, null, null, "unavailable", "电池信息读取失败: " + ex.Message);
                }
            }
            try
            {
                if (_stop.Wait(30000)) break;
            }
            catch
            {
                break;
            }
        }
    }

    private void SampleOnce()
    {
        var now = DateTimeOffset.UtcNow;
        long nowMs = now.ToUnixTimeMilliseconds();
        long minute = now.ToUnixTimeSeconds() / 60;
        double dt = 2.0;
        if (_sampleCount > 0 && _lastSampleAtMs > 0)
        {
            dt = Math.Clamp((nowMs - _lastSampleAtMs) / 1000.0, 0.2, 10.0);
        }

        double cpuUtil = 0;
        try
        {
            var snap = _cpu.Snapshot();
            if (double.IsFinite(snap.totalPercent)) cpuUtil = Math.Clamp(snap.totalPercent, 0, 100);
        }
        catch { /* keep estimate at 0% util */ }

        LhmReading? lhm = null;
        if (_lhmActive && _computer != null)
        {
            try
            {
                lhm = ReadLhm(_computer);
                _lhmConsecutiveErrors = 0;
                _error = null;
            }
            catch (Exception ex)
            {
                _lhmConsecutiveErrors++;
                _error = "LibreHardwareMonitor 访问异常: " + ex.Message;
                if (_lhmConsecutiveErrors >= 3)
                {
                    _lhmActive = false;
                    var broken = _computer;
                    _computer = null;
                    if (broken != null)
                    {
                        try { broken.Close(); } catch { }
                    }
                }
            }
        }

        // ---------- CPU ----------
        string cpuName = lhm?.CpuName ?? "";
        if (cpuName.Length == 0) cpuName = GetCpuNameFromRegistry();
        int tdp = ResolveTdp(cpuName, _cpuTdpOverride);
        double? cpuTemp = lhm?.CpuTempC;
        ComponentSample cpuComp;
        if (lhm?.CpuPackagePowerW is double pkg && pkg > LhmMinValidWatts)
        {
            cpuComp = new ComponentSample("cpu", "CPU", Round2(pkg), "measured", TempOrNull(cpuTemp),
                $"LHM {lhm.CpuPowerSensor ?? "Package"} 实测" + (cpuName.Length > 0 ? $" · {cpuName}" : ""));
        }
        else
        {
            double idle = 0.30 * tdp;
            double max = 1.35 * tdp;
            double watts = idle + (max - idle) * cpuUtil / 100.0;
            cpuComp = new ComponentSample("cpu", "CPU", Round2(watts), "estimated", TempOrNull(cpuTemp),
                $"估算: TDP {tdp}W · 空闲 {idle:0.0}W / 满载 {max:0.0}W · CPU {cpuUtil:0.0}%" + (cpuName.Length > 0 ? $" · {cpuName}" : ""));
        }

        // ---------- GPU ----------
        double? gpuTemp = lhm?.GpuTempC;
        double? gpuHot = lhm?.GpuHotSpotC;
        double? gpuFanPercent = null;
        double? gpuUtil = null;
        double? gpuMemUsedMb = null;
        string gpuName = lhm?.GpuName ?? "";
        string gpuPowerSensor = lhm?.GpuPowerSensor ?? "";
        ComponentSample gpuComp;
        var smi = GetNvidiaSmiCached(nowMs);
        if (lhm?.GpuPowerW is double gpuP && gpuP > LhmMinValidWatts)
        {
            if (smi != null && smi.Ok)
            {
                gpuTemp ??= smi.TempC;
                gpuFanPercent ??= smi.FanPercent;
                gpuUtil = smi.UtilPercent;
                gpuMemUsedMb = smi.MemoryUsedMb;
            }
            gpuComp = new ComponentSample("gpu", "GPU", Round2(gpuP), "measured", TempOrNull(gpuTemp),
                $"LHM {gpuPowerSensor} 实测" + (gpuName.Length > 0 ? $" · {gpuName}" : ""));
        }
        else
        {
            if (smi != null && smi.Ok && smi.PowerW is double sp && sp > LhmMinValidWatts)
            {
                gpuTemp ??= smi.TempC;
                gpuFanPercent = smi.FanPercent;
                gpuUtil = smi.UtilPercent;
                gpuMemUsedMb = smi.MemoryUsedMb;
                gpuComp = new ComponentSample("gpu", "GPU", Round2(sp), "measured", TempOrNull(gpuTemp),
                    "nvidia-smi 实测" + (gpuName.Length > 0 ? $" · {gpuName}" : ""));
            }
            else
            {
                if (smi != null)
                {
                    gpuTemp ??= smi.TempC;
                    gpuFanPercent = smi.FanPercent;
                    gpuUtil = smi.UtilPercent;
                    gpuMemUsedMb = smi.MemoryUsedMb;
                }
                gpuComp = new ComponentSample("gpu", "GPU", 0, "unavailable", TempOrNull(gpuTemp),
                    "未检测到可用的 GPU 功率传感器（LHM 无数据，nvidia-smi 不可用）");
            }
        }

        // ---------- Memory ----------
        var memStat = GetMemoryStatus();
        // 内存占用与任务管理器同口径：GlobalMemoryStatusEx 的 dwMemoryLoad（含 Windows 占用）。
        double? usedGb = memStat.UsedGb ?? lhm?.MemoryUsedGb;
        double? totalGb = memStat.TotalGb ?? lhm?.MemoryTotalGb;
        double? memUsage = memStat.UsagePercent ?? lhm?.MemoryUsagePercent;
        ComponentSample memComp;
        if (lhm?.MemoryPowerW is double mp && mp > LhmMinValidWatts)
        {
            memComp = new ComponentSample("memory", "内存", Round2(mp), "measured", null,
                $"LHM {lhm.MemoryPowerSensor ?? "Power"} 实测 · 已用 {usedGb ?? 0:0.0}GB / 共 {totalGb ?? 0:0.0}GB");
        }
        else
        {
            double memWatts = MemoryBaseWatts + MemoryWattsPerGb * (usedGb ?? 0);
            memComp = new ComponentSample("memory", "内存", Round2(memWatts), "estimated", null,
                $"估算 2.5 + 0.35×已用 {usedGb ?? 0:0.0}GB（共 {totalGb ?? 0:0.0}GB）");
        }

        // ---------- Storage ----------
        int storageCount = lhm != null && lhm.StorageCount > 0 ? lhm.StorageCount : 1;
        double storageWatts = StorageWattsPerDisk * Math.Max(1, storageCount);
        double? storageTemp = lhm != null && lhm.StorageTemps.Count > 0 ? lhm.StorageTemps.Average() : null;
        string storageDetail = lhm != null && lhm.StorageCount > 0
            ? $"估算 {storageCount} 块磁盘 × 2.0W"
            : "LHM 不可用，按最少 1 块磁盘估算 × 2.0W";
        var storageComp = new ComponentSample("storage", "存储", Round2(storageWatts), "estimated", TempOrNull(storageTemp), storageDetail);

        // ---------- Other ----------
        var otherComp = new ComponentSample("other", "其他", OtherWatts, "estimated", null, "主板/风扇/网卡等固定估算 15W（不含显示器）");

        var comps = new List<ComponentSample> { cpuComp, gpuComp, memComp, storageComp, otherComp };
        double total = 0;
        foreach (var c in comps) total += c.Watts;
        total = Round2(total);

        var sensors = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["cpuName"] = cpuName.Length > 0 ? cpuName : null,
            ["cpuTempC"] = Round1OrNull(cpuTemp),
            ["cpuUtilPercent"] = Math.Round(cpuUtil, 2),
            ["cpuTdpWatts"] = tdp,
            ["cpuPowerSource"] = cpuComp.Source,
            ["cpuPowerSensor"] = lhm?.CpuPowerSensor,
            ["gpuName"] = gpuName.Length > 0 ? gpuName : null,
            ["gpuTempC"] = Round1OrNull(gpuTemp),
            ["gpuHotSpotC"] = Round1OrNull(gpuHot),
            ["gpuFanRpm"] = lhm?.GpuFanRpm.HasValue == true ? Math.Round(lhm.GpuFanRpm.Value, 0) : null,
            ["gpuFanPercent"] = gpuFanPercent.HasValue ? Math.Round(gpuFanPercent.Value, 0) : null,
            ["gpuPowerW"] = gpuComp.Watts > 0 ? gpuComp.Watts : null,
            ["gpuPowerSource"] = gpuComp.Source,
            ["gpuPowerSensor"] = gpuComp.Source == "measured" ? (gpuPowerSensor.Length > 0 ? gpuPowerSensor : "nvidia-smi") : null,
            ["gpuUtilPercent"] = gpuUtil.HasValue ? Math.Round(gpuUtil.Value, 1) : null,
            ["gpuMemoryUsedMb"] = gpuMemUsedMb.HasValue ? Math.Round(gpuMemUsedMb.Value, 0) : null,
            ["memoryUsedGb"] = usedGb.HasValue ? Math.Round(usedGb.Value, 2) : null,
            ["memoryTotalGb"] = totalGb.HasValue ? Math.Round(totalGb.Value, 2) : null,
            ["memoryUsagePercent"] = memUsage.HasValue ? Math.Round(memUsage.Value, 1) : null,
            ["storageCount"] = lhm?.StorageCount ?? 0,
            ["storageTempsC"] = lhm != null && lhm.StorageTemps.Count > 0
                ? lhm.StorageTemps.Select(t => Math.Round(t, 1)).ToArray()
                : Array.Empty<double>(),
            ["motherboardTempC"] = Round1OrNull(lhm?.MotherboardTempC),
            ["lhmHardwareCount"] = lhm?.HardwareCount ?? 0,
            ["lhmSensorCount"] = lhm?.SensorCount ?? 0,
            ["nvidiaSmi"] = GetSmiStatus(),
        };

        lock (_lock)
        {
            _components = comps;
            _totalWatts = total;
            _lastSampleAtMs = nowMs;
            _sampleCount++;
            _sensors = sensors;
            foreach (var c in comps)
            {
                var key = (minute, c.Id);
                if (!_buckets.TryGetValue(key, out var acc))
                {
                    acc = new BucketAcc(minute, c.Id);
                    _buckets[key] = acc;
                }
                acc.Add(c.Watts, c.Source, c.TempC, dt);
            }
            if (_sampleCount == 1 || minute - _lastPruneMinute >= 30)
            {
                _lastPruneMinute = minute;
                PruneBuckets(minute - RetentionDays * 24L * 60L);
            }
        }
    }

    private void PruneBuckets(long cutoffMinute)
    {
        if (_buckets.Count == 0) return;
        List<(long Minute, string Component)>? remove = null;
        foreach (var kv in _buckets)
        {
            if (kv.Key.Minute < cutoffMinute)
            {
                remove ??= new List<(long, string)>();
                remove.Add(kv.Key);
            }
        }
        if (remove != null)
        {
            foreach (var k in remove) _buckets.Remove(k);
        }
    }

    private string GetSmiStatus()
    {
        lock (_smiLock) { return _smiStatus; }
    }

    private NvidiaSmiResult? GetNvidiaSmiCached(long nowMs)
    {
        NvidiaSmiResult? cached;
        bool launch = false;
        lock (_smiLock)
        {
            cached = _smiResult;
            var smiInterval = nowMs - LiveActivity.LastLiveAtMs > 20000 ? 15000 : NvidiaSmiMinIntervalMs;
            if (!_smiRunning && (_smiLastAttemptMs == long.MinValue || nowMs - _smiLastAttemptMs >= smiInterval))
            {
                _smiRunning = true;
                _smiLastAttemptMs = nowMs;
                _smiStatus = "querying";
                launch = true;
            }
        }
        if (launch)
        {
            _ = Task.Run(() =>
            {
                var res = QueryNvidiaSmi();
                lock (_smiLock)
                {
                    _smiResult = res;
                    _smiRunning = false;
                    _smiStatus = res.Ok ? "ok" : "unavailable: " + (res.Error ?? "unknown");
                }
            });
        }
        return cached;
    }

    private static NvidiaSmiResult QueryNvidiaSmi()
    {
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = "nvidia-smi",
                Arguments = "--query-gpu=power.draw,temperature.gpu,fan.speed,utilization.gpu,memory.used --format=csv,noheader,nounits",
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true,
            };
            using var p = new Process { StartInfo = psi };
            if (!p.Start()) return NvidiaSmiResult.Fail("无法启动 nvidia-smi");
            var outTask = p.StandardOutput.ReadToEndAsync();
            _ = p.StandardError.ReadToEndAsync();
            if (!p.WaitForExit(2000))
            {
                try { p.Kill(true); } catch { }
                return NvidiaSmiResult.Fail("nvidia-smi 超时(2s)");
            }
            string output = "";
            try
            {
                if (outTask.Wait(500)) output = outTask.Result;
            }
            catch { }
            var line = output.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries).FirstOrDefault();
            if (string.IsNullOrWhiteSpace(line)) return NvidiaSmiResult.Fail("nvidia-smi 无输出");
            var parts = line.Split(',').Select(x => x.Trim()).ToArray();
            if (parts.Length < 5) return NvidiaSmiResult.Fail("nvidia-smi 输出格式异常");
            double? Parse(string s)
            {
                return double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var v) && double.IsFinite(v) && v >= 0
                    ? v
                    : (double?)null;
            }
            var power = Parse(parts[0]);
            if (power == null) return NvidiaSmiResult.Fail("nvidia-smi 无功率数据");
            return new NvidiaSmiResult
            {
                Ok = true,
                PowerW = power,
                TempC = Parse(parts[1]),
                FanPercent = Parse(parts[2]),
                UtilPercent = Parse(parts[3]),
                MemoryUsedMb = Parse(parts[4]),
            };
        }
        catch (Exception ex)
        {
            return NvidiaSmiResult.Fail(ex.Message);
        }
    }

    // ------------------------------------------------------------------
    // LibreHardwareMonitor traversal (sampler thread only)
    // ------------------------------------------------------------------

    private static void UpdateHardware(IHardware hw)
    {
        hw.Update();
        foreach (var sub in hw.SubHardware)
        {
            try { UpdateHardware(sub); } catch { }
        }
    }

    private static List<ISensor> CollectSensors(IHardware hw)
    {
        var list = new List<ISensor>();
        try
        {
            foreach (var s in hw.Sensors) list.Add(s);
        }
        catch { }
        try
        {
            foreach (var sub in hw.SubHardware)
            {
                foreach (var s in sub.Sensors) list.Add(s);
                foreach (var subsub in sub.SubHardware)
                {
                    foreach (var s in subsub.Sensors) list.Add(s);
                }
            }
        }
        catch { }
        return list;
    }

    private static LhmReading ReadLhm(Computer computer)
    {
        var r = new LhmReading();
        GpuReading? bestGpu = null;
        int bestGpuPrio = int.MaxValue;
        double? cpuTemp = null;
        int cpuTempScore = int.MaxValue;
        double? memUsed = null;
        int memUsedScore = int.MaxValue;
        double? memTotal = null;
        double? memUsage = null;
        double? memPower = null;
        string? memPowerSensor = null;
        double? mbTemp = null;
        int mbTempScore = int.MaxValue;

        foreach (var hw in computer.Hardware)
        {
            r.HardwareCount++;
            UpdateHardware(hw);
            var sensors = CollectSensors(hw);
            r.SensorCount += sensors.Count;
            var typeName = hw.HardwareType.ToString();

            if (hw.HardwareType == HardwareType.Cpu)
            {
                if (r.CpuName.Length == 0) r.CpuName = hw.Name ?? "";
                foreach (var s in sensors)
                {
                    try
                    {
                        if (s.SensorType == SensorType.Power && s.Value is float pv && float.IsFinite(pv) && pv > LhmMinValidWatts)
                        {
                            var name = s.Name ?? "";
                            if (name.Contains("Package", StringComparison.OrdinalIgnoreCase))
                            {
                                if (r.CpuPackagePowerW == null || pv > r.CpuPackagePowerW)
                                {
                                    r.CpuPackagePowerW = pv;
                                    r.CpuPowerSensor = name;
                                }
                            }
                        }
                        else if (s.SensorType == SensorType.Temperature && s.Value is float tv && float.IsFinite(tv) && tv > 0.5f)
                        {
                            var name = (s.Name ?? "").ToLowerInvariant();
                            int score = name.Contains("package") || name.Contains("tctl") ? 0 : name.Contains("core") ? 1 : 2;
                            if (score < cpuTempScore)
                            {
                                cpuTempScore = score;
                                cpuTemp = tv;
                            }
                        }
                    }
                    catch { }
                }
            }
            else if (typeName.StartsWith("Gpu", StringComparison.Ordinal))
            {
                var gpu = new GpuReading
                {
                    Name = hw.Name ?? "",
                    IsDiscrete = typeName == "GpuNvidia" || typeName == "GpuAmd",
                };
                double? power = null;
                int powerScore = int.MaxValue;
                string? powerSensor = null;
                double? temp = null;
                int tempScore = int.MaxValue;
                double? hot = null;
                int hotScore = int.MaxValue;
                double? fan = null;
                int fanScore = int.MaxValue;
                foreach (var s in sensors)
                {
                    try
                    {
                        var name = s.Name ?? "";
                        var lname = name.ToLowerInvariant();
                        if (s.SensorType == SensorType.Power && s.Value is float pv && float.IsFinite(pv) && pv > LhmMinValidWatts)
                        {
                            int score = GpuPowerScore(lname);
                            if (score < powerScore || (score == powerScore && power.HasValue && pv > power.Value))
                            {
                                powerScore = score;
                                power = pv;
                                powerSensor = name;
                            }
                        }
                        else if (s.SensorType == SensorType.Temperature && s.Value is float tv && float.IsFinite(tv) && tv > 0.5f)
                        {
                            if (lname.Contains("hot") || lname.Contains("junction"))
                            {
                                int score = lname.Contains("hot spot") || lname.Contains("hotspot") ? 0 : 1;
                                if (score < hotScore) { hotScore = score; hot = tv; }
                            }
                            else if (!lname.Contains("memory") && !lname.Contains("vram"))
                            {
                                int score = lname == "gpu core" ? 0 : lname.Contains("core") ? 1 : lname.Contains("package") ? 2 : lname.Contains("gpu") ? 3 : 4;
                                if (score < tempScore) { tempScore = score; temp = tv; }
                            }
                        }
                        else if (s.SensorType == SensorType.Fan && s.Value is float fv && float.IsFinite(fv) && fv > 0)
                        {
                            int score = lname.Contains("gpu") || lname.Contains("fan") ? 0 : 1;
                            if (score < fanScore) { fanScore = score; fan = fv; }
                        }
                    }
                    catch { }
                }
                gpu.PowerW = power;
                gpu.PowerSensor = powerSensor;
                gpu.TempC = temp;
                gpu.HotSpotC = hot;
                gpu.FanRpm = fan;
                int prio = power.HasValue && gpu.IsDiscrete ? 0 : power.HasValue ? 1 : gpu.IsDiscrete ? 2 : 3;
                if (bestGpu == null || prio < bestGpuPrio)
                {
                    bestGpuPrio = prio;
                    bestGpu = gpu;
                }
            }
            else if (hw.HardwareType == HardwareType.Memory)
            {
                foreach (var s in sensors)
                {
                    try
                    {
                        var lname = (s.Name ?? "").ToLowerInvariant();
                        if (s.SensorType == SensorType.Power && s.Value is float pv && float.IsFinite(pv) && pv > LhmMinValidWatts)
                        {
                            if (memPower == null || pv > memPower)
                            {
                                memPower = pv;
                                memPowerSensor = s.Name;
                            }
                        }
                        else if (s.SensorType == SensorType.Data && s.Value is float dv && float.IsFinite(dv) && dv > 0)
                        {
                            if (lname.Contains("used") && !lname.Contains("virtual") && !lname.Contains("page") && !lname.Contains("commit"))
                            {
                                int score = lname == "memory used" ? 0 : lname.Contains("physical") ? 1 : 2;
                                if (score < memUsedScore) { memUsedScore = score; memUsed = dv; }
                            }
                            else if (lname.Contains("total") && !lname.Contains("virtual") && !lname.Contains("page"))
                            {
                                if (memTotal == null || dv > memTotal) memTotal = dv;
                            }
                        }
                        else if (s.SensorType == SensorType.Load && s.Value is float lv && float.IsFinite(lv) && lv >= 0)
                        {
                            if (lname.Contains("memory") && !lname.Contains("virtual") && !lname.Contains("page"))
                            {
                                if (memUsage == null) memUsage = lv;
                            }
                        }
                    }
                    catch { }
                }
            }
            else if (hw.HardwareType == HardwareType.Storage)
            {
                r.StorageCount++;
                double? diskTemp = null;
                int diskScore = int.MaxValue;
                foreach (var s in sensors)
                {
                    try
                    {
                        if (s.SensorType != SensorType.Temperature || s.Value is not float tv || !float.IsFinite(tv) || tv <= 0.5f) continue;
                        var lname = (s.Name ?? "").ToLowerInvariant();
                        int score = lname == "temperature" ? 0 : lname.StartsWith("temperature") ? 1 : 2;
                        if (score < diskScore) { diskScore = score; diskTemp = tv; }
                    }
                    catch { }
                }
                if (diskTemp.HasValue) r.StorageTemps.Add(diskTemp.Value);
            }
            else if (hw.HardwareType == HardwareType.Motherboard)
            {
                foreach (var s in sensors)
                {
                    try
                    {
                        if (s.SensorType != SensorType.Temperature || s.Value is not float tv || !float.IsFinite(tv) || tv <= 0.5f) continue;
                        var lname = (s.Name ?? "").ToLowerInvariant();
                        int score = lname.Contains("system") || lname.Contains("motherboard") || lname.Contains("chipset") ? 0 : 1;
                        if (score < mbTempScore) { mbTempScore = score; mbTemp = tv; }
                    }
                    catch { }
                }
            }
        }

        r.CpuTempC = cpuTemp;
        r.MemoryPowerW = memPower;
        r.MemoryPowerSensor = memPowerSensor;
        r.MemoryUsedGb = memUsed;
        r.MemoryTotalGb = memTotal;
        r.MemoryUsagePercent = memUsage;
        r.MotherboardTempC = mbTemp;
        if (bestGpu != null)
        {
            r.GpuName = bestGpu.Name;
            r.GpuPowerW = bestGpu.PowerW;
            r.GpuPowerSensor = bestGpu.PowerSensor;
            r.GpuTempC = bestGpu.TempC;
            r.GpuHotSpotC = bestGpu.HotSpotC;
            r.GpuFanRpm = bestGpu.FanRpm;
        }
        return r;
    }

    private static int GpuPowerScore(string lowerName)
    {
        if (lowerName.Contains("gpu package")) return 0;
        if (lowerName.Contains("gpu power")) return 1;
        if (lowerName.Contains("board power")) return 2;
        if (lowerName.Contains("package")) return 3;
        if (lowerName.Contains("power")) return 4;
        return 5;
    }

    // ------------------------------------------------------------------
    // TDP lookup
    // ------------------------------------------------------------------

    private static readonly (string Key, int Tdp)[] CpuTdpTable = BuildTdpTable();

    private static (string Key, int Tdp)[] BuildTdpTable()
    {
        var raw = new (string Key, int Tdp)[]
        {
            // AMD Ryzen desktop (AM5)
            ("7950X3D", 120), ("7900X3D", 120), ("7800X3D", 120), ("7950X", 170), ("7900X", 170), ("7900", 65),
            ("7700X", 105), ("7700", 65), ("7600X", 105), ("7600", 65), ("7500F", 65), ("7500", 65),
            ("9950X3D", 170), ("9900X3D", 120), ("9800X3D", 120), ("9950X", 170), ("9900X", 120), ("9700X", 65), ("9600X", 65),
            ("8700G", 65), ("8600G", 65), ("8500G", 65),
            // AMD Ryzen desktop (AM4)
            ("5950X", 105), ("5900X", 105), ("5800X3D", 105), ("5800X", 105), ("5700X3D", 105), ("5700X", 65),
            ("5600X3D", 105), ("5600X", 65), ("5600", 65), ("5500", 65), ("5700G", 65), ("5600G", 65),
            ("3950X", 105), ("3900X", 105), ("3800X", 105), ("3700X", 65), ("3600X", 95), ("3600", 65), ("3300X", 65),
            ("2700X", 105), ("2600X", 95), ("2600", 65), ("1600", 65),
            // Intel Core 12-14th gen
            ("14900KS", 150), ("14900K", 125), ("14900", 65), ("14700K", 125), ("14700", 65), ("14600K", 125), ("14600", 65),
            ("14500", 65), ("14400", 65), ("13900KS", 150), ("13900K", 125), ("13900", 65), ("13700K", 125), ("13700", 65),
            ("13600K", 125), ("13600", 65), ("13500", 65), ("13400", 65), ("12900KS", 150), ("12900K", 125), ("12900", 65),
            ("12700K", 125), ("12700", 65), ("12600K", 125), ("12600", 65), ("12400", 65), ("12100", 60),
            // Intel Core 10-11th gen
            ("11900K", 125), ("11700K", 125), ("11600K", 125), ("10900K", 125), ("10700K", 125), ("10600K", 125), ("10400", 65),
            // Intel Core 8-9th gen
            ("9900K", 95), ("9700K", 95), ("9400F", 65), ("8700K", 95), ("8400", 65),
            // Intel Core Ultra
            ("285K", 125), ("265K", 125), ("245K", 125), ("285H", 45), ("265H", 45), ("155H", 28), ("125H", 28),
            // Common mobile
            ("13900HX", 55), ("13700HX", 55), ("13650HX", 55), ("13900H", 45), ("13700H", 45), ("12700H", 45), ("12500H", 45),
            ("11800H", 45), ("5800H", 45), ("5600H", 45), ("4800H", 45), ("7945HX", 55), ("7845HX", 55), ("7745HX", 55),
        };
        return raw.OrderByDescending(x => x.Key.Length).ToArray();
    }

    internal static int ResolveTdp(string? cpuName, int? overrideTdp)
    {
        if (overrideTdp is int t && t >= 5 && t <= 1000) return t;
        if (!string.IsNullOrWhiteSpace(cpuName))
        {
            var sb = new StringBuilder(cpuName.Length);
            foreach (var ch in cpuName.ToUpperInvariant())
            {
                if (char.IsLetterOrDigit(ch)) sb.Append(ch);
            }
            var norm = sb.ToString();
            foreach (var (key, tdp) in CpuTdpTable)
            {
                if (norm.Contains(key, StringComparison.Ordinal)) return tdp;
            }
        }
        return 65;
    }

    private static string GetCpuNameFromRegistry()
    {
        try
        {
            using var key = Registry.LocalMachine.OpenSubKey(@"HARDWARE\DESCRIPTION\System\CentralProcessor\0");
            var name = key?.GetValue("ProcessorNameString") as string;
            return (name ?? "").Trim();
        }
        catch
        {
            return "";
        }
    }

    // ------------------------------------------------------------------
    // Memory status fallback
    // ------------------------------------------------------------------

    [StructLayout(LayoutKind.Sequential)]
    private struct MEMORYSTATUSEX
    {
        public uint dwLength;
        public uint dwMemoryLoad;
        public ulong ullTotalPhys;
        public ulong ullAvailPhys;
        public ulong ullTotalPageFile;
        public ulong ullAvailPageFile;
        public ulong ullTotalVirtual;
        public ulong ullAvailVirtual;
        public ulong ullAvailExtendedVirtual;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX lpBuffer);

    private static (double? UsedGb, double? TotalGb, double? UsagePercent) GetMemoryStatus()
    {
        try
        {
            var m = new MEMORYSTATUSEX { dwLength = (uint)Marshal.SizeOf<MEMORYSTATUSEX>() };
            if (GlobalMemoryStatusEx(ref m) && m.ullTotalPhys > 0)
            {
                double total = m.ullTotalPhys / 1073741824.0;
                double used = (m.ullTotalPhys - m.ullAvailPhys) / 1073741824.0;
                return (used, total, m.dwMemoryLoad);
            }
        }
        catch { }
        return (null, null, null);
    }

    // ------------------------------------------------------------------
    // Public snapshots
    // ------------------------------------------------------------------

    public object GetLive()
    {
        lock (_lock)
        {
            var comps = _components.Count > 0 ? _components : EmptyComponents();
            return new
            {
                ts = _lastSampleAtMs > 0 ? _lastSampleAtMs : DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                totalWatts = _totalWatts,
                components = comps.Select(ProjectComponent).ToList(),
                battery = ProjectBattery(_battery),
                sensors = new Dictionary<string, object?>(_sensors),
            };
        }
    }

    public object GetStatus()
    {
        lock (_lock)
        {
            var comps = _components.Count > 0 ? _components : EmptyComponents();
            return new
            {
                available = _started && !_disposed,
                active = _lhmActive,
                error = _error,
                backend = BuildBackend(),
                totalWatts = _totalWatts,
                lastSampleAt = _lastSampleAtMs,
                sampleCount = _sampleCount,
                components = comps.Select(ProjectComponent).ToList(),
                battery = ProjectBattery(_battery),
                sensors = new Dictionary<string, object?>(_sensors),
            };
        }
    }

    public List<HardwareBucketRow> GetBuckets(long sinceMinute)
    {
        lock (_lock)
        {
            var list = new List<HardwareBucketRow>(_buckets.Count);
            foreach (var kv in _buckets)
            {
                var acc = kv.Value;
                if (acc.Minute < sinceMinute || acc.Count == 0) continue;
                list.Add(new HardwareBucketRow(
                    acc.Minute,
                    acc.Component,
                    acc.SumWatts / acc.Count,
                    acc.MaxWatts,
                    acc.EnergyWh,
                    acc.MergedSource(),
                    acc.TempCount > 0 ? acc.TempSum / acc.TempCount : (double?)null));
            }
            list.Sort((a, b) =>
            {
                int c = a.Minute.CompareTo(b.Minute);
                if (c != 0) return c;
                return ComponentOrder(a.Component).CompareTo(ComponentOrder(b.Component));
            });
            return list;
        }
    }

    private string BuildBackend()
    {
        if (_lhmActive) return "LibreHardwareMonitorLib 0.9.4";
        bool smiOk;
        lock (_smiLock) { smiOk = _smiResult?.Ok == true; }
        return smiOk ? "estimate-only + nvidia-smi" : "estimate-only";
    }

    private static int ComponentOrder(string component)
    {
        return component switch
        {
            "cpu" => 0,
            "gpu" => 1,
            "memory" => 2,
            "storage" => 3,
            "other" => 4,
            _ => 5,
        };
    }

    private static List<ComponentSample> EmptyComponents() => new()
    {
        new ComponentSample("cpu", "CPU", 0, "unavailable", null, "尚未采样"),
        new ComponentSample("gpu", "GPU", 0, "unavailable", null, "尚未采样"),
        new ComponentSample("memory", "内存", 0, "unavailable", null, "尚未采样"),
        new ComponentSample("storage", "存储", 0, "unavailable", null, "尚未采样"),
        new ComponentSample("other", "其他", 0, "unavailable", null, "尚未采样"),
    };

    private static object ProjectComponent(ComponentSample c) => new
    {
        id = c.Id,
        label = c.Label,
        watts = Round2(c.Watts),
        source = c.Source,
        tempC = c.TempC.HasValue ? Math.Round(c.TempC.Value, 1, MidpointRounding.AwayFromZero) : (double?)null,
        detail = c.Detail,
    };

    private static object ProjectBattery(BatteryReading b) => new
    {
        hasBattery = b.HasBattery,
        acOnline = b.AcOnline,
        percent = b.Percent.HasValue ? Math.Round(b.Percent.Value, 1, MidpointRounding.AwayFromZero) : (double?)null,
        rateW = b.RateW.HasValue ? Math.Round(b.RateW.Value, 2, MidpointRounding.AwayFromZero) : (double?)null,
        source = b.Source,
        detail = b.Detail,
    };

    private static double Round2(double v) => Math.Round(v, 2, MidpointRounding.AwayFromZero);

    private static double? Round1OrNull(double? v) =>
        v.HasValue && double.IsFinite(v.Value) ? Math.Round(v.Value, 1, MidpointRounding.AwayFromZero) : null;

    private static double? TempOrNull(double? v) =>
        v.HasValue && double.IsFinite(v.Value) && v.Value > 0.5 ? Math.Round(v.Value, 1, MidpointRounding.AwayFromZero) : null;

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _stopRequested = true;
        try { _stop.Set(); } catch { }
        try { _samplerThread?.Join(4000); } catch { }
        try { _batteryThread?.Join(2500); } catch { }
        try { _computer?.Close(); } catch { }
        _computer = null;
        _lhmActive = false;
    }

    // ------------------------------------------------------------------
    // Internal types
    // ------------------------------------------------------------------

    private sealed class ComponentSample
    {
        public string Id { get; }
        public string Label { get; }
        public double Watts { get; }
        public string Source { get; }
        public double? TempC { get; }
        public string Detail { get; }

        public ComponentSample(string id, string label, double watts, string source, double? tempC, string detail)
        {
            Id = id;
            Label = label;
            Watts = watts;
            Source = source;
            TempC = tempC;
            Detail = detail;
        }
    }

    private sealed class BucketAcc
    {
        public long Minute { get; }
        public string Component { get; }
        public int Count { get; private set; }
        public double SumWatts { get; private set; }
        public double MaxWatts { get; private set; }
        public double EnergyWh { get; private set; }
        public double TempSum { get; private set; }
        public int TempCount { get; private set; }
        private int _measured;
        private int _estimated;
        private int _unavailable;

        public BucketAcc(long minute, string component)
        {
            Minute = minute;
            Component = component;
        }

        public void Add(double watts, string source, double? tempC, double dt)
        {
            Count++;
            SumWatts += watts;
            if (watts > MaxWatts) MaxWatts = watts;
            EnergyWh += watts * dt / 3600.0;
            if (tempC.HasValue)
            {
                TempSum += tempC.Value;
                TempCount++;
            }
            if (source == "measured") _measured++;
            else if (source == "estimated") _estimated++;
            else _unavailable++;
        }

        public string MergedSource()
        {
            if (_measured == Count) return "measured";
            if (_estimated == Count) return "estimated";
            if (_unavailable == Count) return "unavailable";
            return "mixed";
        }
    }

    private sealed class GpuReading
    {
        public string Name = "";
        public bool IsDiscrete;
        public double? PowerW;
        public string? PowerSensor;
        public double? TempC;
        public double? HotSpotC;
        public double? FanRpm;
    }

    private sealed class LhmReading
    {
        public string CpuName = "";
        public double? CpuPackagePowerW;
        public string? CpuPowerSensor;
        public double? CpuTempC;
        public string? GpuName;
        public double? GpuPowerW;
        public string? GpuPowerSensor;
        public double? GpuTempC;
        public double? GpuHotSpotC;
        public double? GpuFanRpm;
        public double? MemoryPowerW;
        public string? MemoryPowerSensor;
        public double? MemoryUsedGb;
        public double? MemoryTotalGb;
        public double? MemoryUsagePercent;
        public int StorageCount;
        public List<double> StorageTemps { get; } = new();
        public double? MotherboardTempC;
        public int SensorCount;
        public int HardwareCount;
    }

    private sealed class NvidiaSmiResult
    {
        public bool Ok;
        public double? PowerW;
        public double? TempC;
        public double? FanPercent;
        public double? UtilPercent;
        public double? MemoryUsedMb;
        public string? Error;

        public static NvidiaSmiResult Fail(string error) => new() { Ok = false, Error = error };
    }
}
