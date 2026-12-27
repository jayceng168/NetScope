using System.Net.NetworkInformation;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using Microsoft.Win32;

namespace NetScope.Capture;

public sealed record PowerInfo(bool acOnline, bool hasBattery, int batteryPercent);

public sealed record ProxyInfo(bool enabled, string server, string pac);

public sealed record TunInfo(bool present, string name, string description);

public sealed record AdapterInfo(string Name, string Description, string Type, string Status, string[] Ipv4, string[] Ipv6, string[] Gateways);

public sealed record NetworkInfo(string Primary, string PrimaryIpv4, string Gateway, bool HasGateway, AdapterInfo[] Adapters);

public static class SystemInfo
{
    [StructLayout(LayoutKind.Sequential)]
    private struct SYSTEM_POWER_STATUS
    {
        public byte ACLineStatus;
        public byte BatteryFlag;
        public byte BatteryLifePercent;
        public byte SystemStatusFlag;
        public uint BatteryLifeTime;
        public uint BatteryFullLifeTime;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetSystemPowerStatus(out SYSTEM_POWER_STATUS status);

    public static PowerInfo GetPower()
    {
        try
        {
            if (GetSystemPowerStatus(out var s))
            {
                bool hasBattery = (s.BatteryFlag & 128) == 0 && s.BatteryLifePercent != 255;
                return new PowerInfo(s.ACLineStatus == 1, hasBattery, hasBattery ? s.BatteryLifePercent : -1);
            }
        }
        catch { }
        return new PowerInfo(true, false, -1);
    }

    public static ProxyInfo GetSystemProxy()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Internet Settings");
            if (key == null) return new ProxyInfo(false, "", "");
            var enable = key.GetValue("ProxyEnable");
            var server = key.GetValue("ProxyServer") as string ?? "";
            var pac = key.GetValue("AutoConfigURL") as string ?? "";
            bool enabled = enable is int i && i != 0 && server.Length > 0;
            return new ProxyInfo(enabled, server, pac);
        }
        catch
        {
            return new ProxyInfo(false, "", "");
        }
    }

    private static readonly string[] TunKeywords =
    {
        "wintun", "mihomo", "clash", "sing-box", "singbox", "wireguard", "tap-windows", "openvpn", "meta", "tun",
    };

    public static TunInfo GetTun()
    {
        try
        {
            foreach (var a in GetNetwork().Adapters)
            {
                if (a.Status != "Up") continue;
                var text = (a.Name + " " + a.Description).ToLowerInvariant();
                if (TunKeywords.Any(k => text.Contains(k)))
                    return new TunInfo(true, a.Name, a.Description);
            }
        }
        catch { }
        return new TunInfo(false, "", "");
    }

    private const int NetworkCacheTtlMs = 300000;
    private static readonly object NetworkCacheGate = new();
    private static NetworkInfo? NetworkCache;
    private static long NetworkCacheAtMs;

    public static NetworkInfo GetNetwork()
    {
        var now = Environment.TickCount64;
        lock (NetworkCacheGate)
        {
            if (NetworkCache != null && now - NetworkCacheAtMs < NetworkCacheTtlMs) return NetworkCache;
        }
        var list = new List<AdapterInfo>();
        try
        {
            foreach (var ni in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                var props = ni.GetIPProperties();
                var ipv4 = new List<string>();
                var ipv6 = new List<string>();
                var gw = new List<string>();
                foreach (var ua in props.UnicastAddresses)
                {
                    if (ua.Address.AddressFamily == AddressFamily.InterNetwork) ipv4.Add(ua.Address.ToString());
                    else if (ua.Address.AddressFamily == AddressFamily.InterNetworkV6 && !ua.Address.IsIPv6LinkLocal) ipv6.Add(ua.Address.ToString());
                }
                foreach (var g in props.GatewayAddresses)
                {
                    if (g.Address.AddressFamily == AddressFamily.InterNetwork && !g.Address.Equals(IPAddress.Any)) gw.Add(g.Address.ToString());
                }
                var up = ni.OperationalStatus == OperationalStatus.Up;
                if (!up && ipv4.Count == 0) continue;
                list.Add(new AdapterInfo(ni.Name, ni.Description, ni.NetworkInterfaceType.ToString(), ni.OperationalStatus.ToString(), ipv4.ToArray(), ipv6.ToArray(), gw.ToArray()));
            }
        }
        catch { }
        bool Physical(AdapterInfo a) => a.Type == "Ethernet" || a.Type == "Wireless80211";
        var primary = list.FirstOrDefault(a => a.Status == "Up" && Physical(a) && a.Gateways.Length > 0 && a.Ipv4.Length > 0)
            ?? list.FirstOrDefault(a => a.Status == "Up" && a.Gateways.Length > 0 && a.Ipv4.Length > 0)
            ?? list.FirstOrDefault(a => a.Status == "Up" && Physical(a) && a.Ipv4.Length > 0)
            ?? list.FirstOrDefault(a => a.Status == "Up" && a.Ipv4.Length > 0)
            ?? list.FirstOrDefault();
        var result = new NetworkInfo(
            primary?.Name ?? "",
            primary?.Ipv4.FirstOrDefault() ?? "",
            primary?.Gateways.FirstOrDefault() ?? "",
            primary != null && primary.Gateways.Length > 0,
            list.ToArray());
        lock (NetworkCacheGate)
        {
            NetworkCache = result;
            NetworkCacheAtMs = Environment.TickCount64;
        }
        return result;
    }
}
