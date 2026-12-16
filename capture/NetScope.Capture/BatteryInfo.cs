using System.Globalization;
using System.Management;

namespace NetScope.Capture;

/// <summary>
/// Battery reading exposed to API / UI. Battery power is never included in the component total.
/// </summary>
public sealed record BatteryReading(bool HasBattery, bool AcOnline, double? Percent, double? RateW, string Source, string Detail);

/// <summary>
/// Defensive battery reader: WMI root\WMI BatteryStatus + BatteryFullChargedCapacity + Win32_Battery.
/// On desktops / VMs without a battery it returns HasBattery=false and never throws.
/// </summary>
public static class BatteryInfo
{
    public static BatteryReading GetSnapshot()
    {
        bool acOnline = true;
        bool sysHasBattery = false;
        int sysPercent = -1;
        try
        {
            var p = SystemInfo.GetPower();
            acOnline = p.acOnline;
            sysHasBattery = p.hasBattery;
            sysPercent = p.batteryPercent;
        }
        catch { }

        List<Dictionary<string, object?>> statusRows;
        List<Dictionary<string, object?>> fullRows;
        List<Dictionary<string, object?>> win32Rows;
        try { statusRows = Query(@"\\.\root\WMI", "SELECT * FROM BatteryStatus"); }
        catch { statusRows = new(); }
        try { fullRows = Query(@"\\.\root\WMI", "SELECT * FROM BatteryFullChargedCapacity"); }
        catch { fullRows = new(); }
        try { win32Rows = Query(@"\\.\root\cimv2", "SELECT * FROM Win32_Battery"); }
        catch { win32Rows = new(); }

        bool hasBattery = statusRows.Count > 0 || win32Rows.Count > 0 || sysHasBattery;
        if (!hasBattery)
        {
            return new BatteryReading(false, acOnline, null, null, "unavailable", "未检测到电池（台式机/虚拟机或无电池设备）");
        }

        // AC online: root\WMI PowerOnline > Win32_Battery BatteryStatus (2 = AC) > GetSystemPowerStatus.
        bool? wmiAc = null;
        foreach (var r in statusRows)
        {
            var v = GetBool(r, "PowerOnline");
            if (v.HasValue) wmiAc = wmiAc.HasValue ? (wmiAc.Value || v.Value) : v;
        }
        if (wmiAc.HasValue)
        {
            acOnline = wmiAc.Value;
        }
        else if (win32Rows.Count > 0)
        {
            var bs = GetDouble(win32Rows[0], "BatteryStatus");
            if (bs.HasValue) acOnline = (int)bs.Value == 2;
        }

        double dischargeMw = 0;
        double chargeMw = 0;
        double remainingMWh = 0;
        double fullMWh = 0;
        bool anyDischarging = false;
        bool anyCharging = false;
        bool anyRateField = false;

        foreach (var r in statusRows)
        {
            var d = GetDouble(r, "DischargeRate");
            if (d.HasValue)
            {
                dischargeMw += Math.Max(0, d.Value);
                anyRateField = true;
            }
            var c = GetDouble(r, "ChargeRate");
            if (c.HasValue)
            {
                chargeMw += Math.Max(0, c.Value);
                anyRateField = true;
            }
            var rem = GetDouble(r, "RemainingCapacity");
            if (rem.HasValue) remainingMWh += Math.Max(0, rem.Value);
            if (GetBool(r, "Discharging") == true) anyDischarging = true;
            if (GetBool(r, "Charging") == true) anyCharging = true;
        }
        foreach (var r in fullRows)
        {
            var f = GetDouble(r, "FullChargedCapacity");
            if (f.HasValue && f.Value > 0) fullMWh += f.Value;
        }

        double? percent = null;
        if (remainingMWh > 0 && fullMWh > 0)
            percent = Math.Clamp(remainingMWh / fullMWh * 100.0, 0, 100);
        if (percent == null && win32Rows.Count > 0)
        {
            var p = GetDouble(win32Rows[0], "EstimatedChargeRemaining");
            if (p.HasValue) percent = Math.Clamp(p.Value, 0, 100);
        }
        if (percent == null && sysHasBattery && sysPercent >= 0 && sysPercent <= 100)
            percent = sysPercent;

        double? rateW = null;
        string source;
        string detail;
        string batteryCountNote = statusRows.Count > 1 ? $"（{statusRows.Count} 块电池合计）" : "";

        if (anyRateField)
        {
            double mw;
            string mode;
            if (anyDischarging || (!acOnline && dischargeMw > 0))
            {
                mw = dischargeMw;
                mode = "放电";
            }
            else if (anyCharging || (acOnline && chargeMw > 0))
            {
                mw = chargeMw;
                mode = "充电";
            }
            else if (dischargeMw > 0)
            {
                mw = dischargeMw;
                mode = "放电";
            }
            else if (chargeMw > 0)
            {
                mw = chargeMw;
                mode = "充电";
            }
            else
            {
                mw = 0;
                mode = acOnline ? "交流供电，电池未充放电" : "电池未充放电";
            }
            rateW = Math.Round(mw / 1000.0, 2);
            source = "wmi";
            detail = mode + (rateW > 0 ? $" {rateW.Value.ToString("0.00", CultureInfo.InvariantCulture)}W" : "");
            if (percent.HasValue)
                detail += $" · 剩余 {percent.Value.ToString("0.0", CultureInfo.InvariantCulture)}%";
            if (remainingMWh > 0 && fullMWh > 0)
                detail += $"（{remainingMWh / 1000.0:0.0}/{fullMWh / 1000.0:0.0}Wh）";
            detail += batteryCountNote;
        }
        else
        {
            if (percent.HasValue)
            {
                source = "estimated";
                detail = $"剩余 {percent.Value.ToString("0.0", CultureInfo.InvariantCulture)}% · 无法读取充放电功率" + batteryCountNote;
            }
            else
            {
                source = "unavailable";
                detail = "检测到电池但无法读取电量与功率" + batteryCountNote;
            }
        }

        return new BatteryReading(true, acOnline, percent, rateW, source, detail);
    }

    private static List<Dictionary<string, object?>> Query(string scopePath, string wql)
    {
        var rows = new List<Dictionary<string, object?>>();
        ManagementObjectSearcher? searcher = null;
        try
        {
            var scope = new ManagementScope(scopePath);
            scope.Options.Timeout = TimeSpan.FromSeconds(2);
            searcher = new ManagementObjectSearcher(scope, new ObjectQuery(wql));
            searcher.Options.Timeout = TimeSpan.FromSeconds(2);
            searcher.Options.ReturnImmediately = true;
            using var results = searcher.Get();
            var objs = new List<ManagementBaseObject>();
            foreach (ManagementBaseObject o in results) objs.Add(o);
            foreach (var obj in objs)
            {
                var row = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
                try
                {
                    foreach (PropertyData prop in obj.Properties)
                    {
                        try { row[prop.Name] = prop.Value; } catch { }
                    }
                }
                catch { }
                rows.Add(row);
                try { obj.Dispose(); } catch { }
            }
        }
        catch { }
        finally
        {
            try { searcher?.Dispose(); } catch { }
        }
        return rows;
    }

    private static double? GetDouble(Dictionary<string, object?> row, string key)
    {
        if (!row.TryGetValue(key, out var v) || v == null) return null;
        try
        {
            if (v is bool) return null;
            var d = Convert.ToDouble(v, CultureInfo.InvariantCulture);
            return double.IsFinite(d) ? d : null;
        }
        catch
        {
            return null;
        }
    }

    private static bool? GetBool(Dictionary<string, object?> row, string key)
    {
        if (!row.TryGetValue(key, out var v) || v == null) return null;
        try
        {
            if (v is bool b) return b;
            var d = Convert.ToDouble(v, CultureInfo.InvariantCulture);
            return d != 0;
        }
        catch
        {
            try { return Convert.ToBoolean(v, CultureInfo.InvariantCulture); } catch { return null; }
        }
    }
}
