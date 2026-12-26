// NetScope Taskbar Helper — a small resident native process that embeds a NetScope overlay
// window into the Windows 11 taskbar (Shell_TrayWnd) as a child window.
//
// Why a helper process:
//  - Electron main process cannot call user32 (SetParent/SetWindowPos/...) without a native module;
//  - PowerShell + Add-Type is slow (seconds), and a synchronous execFileSync blocks the Electron
//    main thread (UI freezes, event loop stalls);
//  - a long-lived helper can observe taskbar changes (Explorer restart, DPI change, work-area change)
//    and re-embed automatically.
//
// Protocol (line-delimited JSON over stdin/stdout, UTF-8, no BOM):
//   request  : {"id":N,"cmd":"hello"|"attach"|"detach"|"size"|"get"|"ping"|"quit", ...}
//   response : {"id":N,"ok":true|false,"reason":"...", ...}
//   event    : {"event":"state","handle":"...","state":{status,reason?,parentHwnd?,rect?}}
//   one line = one JSON object; stdout is reserved for protocol only. Diagnostics -> stderr.
//
// A handle is the HWND of the overlay window (decimal string). The helper never owns that window:
// it must survive caller bugs and never destroy/modify anything that is not a child it embedded.
//
// Design rules (hard requirements):
//  - never leave Explorer in a broken state: before changing styles/SETParent remember the
//    original parent/style and restore exactly on detach (and undo via a watchdog);
//  - never touch another process' windows other than the target overlay + Shell_TrayWnd;
//  - failure is reported honestly (ok:false + reason); success is *verified* by reading back
//    GetParent + GetWindowRect after the call (SetWindowPos success value alone is not proof);
//  - avoid races: a serial command queue + generation counter; every state change is re-checked
//    against actual window state (IsWindow/GetParent/rect) before reporting;
//  - avoid leaks: remove hooks/listeners, close process handles, never create GDI objects that are
//    not released; never keep an overlay handle in the map after the caller detaches;
//  - no synchronous blocking on the caller side: commands are async (id-based replies).
//
// This file is compiled for net10.0 win-x64, self-contained single file, asInvoker (ordinary
// permission), PerMonitorV2 DPI aware.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;

namespace NetScope.TaskbarHelper;

internal static class Program
{
    private static readonly Encoding Utf8NoBom = new UTF8Encoding(false);

    private static int Main(string[] args)
    {
        // `--self-test` runs the pure geometry routines without touching any window (used by the
        // repo's isolated tests); `--diagnose` prints a one-shot JSON report of the taskbar tree.
        if (args.Length > 0 && args[0] == "--self-test") return SelfTest.Run();
        if (args.Length > 0 && args[0] == "--diagnose") return Diagnose();

        using var engine = new EmbedEngine(WriteLine);
        return engine.RunStdioLoop();
    }

    private static StreamWriter? _stdout;

    internal static string JsonLine(Action<Utf8JsonWriter> write)
    {
        using var ms = new MemoryStream();
        using (var w = new Utf8JsonWriter(ms, new JsonWriterOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }))
        {
            write(w);
        }
        return Utf8NoBom.GetString(ms.ToArray());
    }

    private static void WriteLine(string line)
    {
        try
        {
            _stdout ??= new StreamWriter(Console.OpenStandardOutput(), Utf8NoBom, 0x10000) { AutoFlush = true, NewLine = "\n" };
            _stdout.WriteLine(line);
        }
        catch
        {
            /* stdout closed: the caller is gone; the loop will notice via stdin EOF */
        }
    }

    private static void Diag(string msg)
    {
        try { Console.Error.WriteLine(msg); } catch { }
    }

    private static int Diagnose()
    {
        var sb = new StringBuilder();
        IntPtr tray = Win.FindWindow("Shell_TrayWnd", null);
        sb.AppendLine("{\"tray\":\"" + tray.ToInt64() + "\",\"children\":[");
        bool first = true;
        Win.EnumChildWindows(tray, (h, _) =>
        {
            var cls = Win.ClassName(h);
            Win.GetWindowRect(h, out var r);
            if (!first) sb.Append(',');
            first = false;
            sb.Append("{\"hwnd\":\"").Append(h.ToInt64()).Append("\",\"cls\":\"").Append(cls.Replace("\"", "")).Append("\",\"rect\":[")
              .Append(r.Left).Append(',').Append(r.Top).Append(',').Append(r.Right).Append(',').Append(r.Bottom)
              .Append("],\"visible\":").Append(Win.IsWindowVisible(h) ? "true" : "false").Append('}');
            return true;
        }, IntPtr.Zero);
        sb.AppendLine("]}");
        Console.Out.Write(sb.ToString());
        return 0;
    }
}

// ---------------------------------------------------------------------------------------------
// Raw Win32
// ---------------------------------------------------------------------------------------------
internal static class Win
{
    public const int GWL_STYLE = -16;
    public const int GWL_EXSTYLE = -20;

    public const uint WS_CHILD = 0x40000000;
    public const uint WS_POPUP = 0x80000000;
    public const uint WS_VISIBLE = 0x10000000;
    public const uint WS_CLIPSIBLINGS = 0x04000000;
    public const uint WS_CLIPCHILDREN = 0x02000000;
    public const uint WS_EX_APPWINDOW = 0x00040000;
    public const uint WS_EX_TOOLWINDOW = 0x00000080;
    public const uint WS_EX_TRANSPARENT = 0x00000020;

    public const uint SWP_NOSIZE = 0x0001;
    public const uint SWP_NOMOVE = 0x0002;
    public const uint SWP_NOZORDER = 0x0004;
    public const uint SWP_NOACTIVATE = 0x0010;
    public const uint SWP_FRAMECHANGED = 0x0020;
    public const uint SWP_SHOWWINDOW = 0x0040;
    public const uint SWP_NOSENDCHANGING = 0x0400;
    public const uint SWP_ASYNCWINDOWPOS = 0x4000;

    public const int WM_WINDOWPOSCHANGING = 0x0046;
    public const int WM_DISPLAYCHANGE = 0x007E;
    public const int WM_SETTINGCHANGE = 0x001A;

    public const uint MONITOR_DEFAULTTONEAREST = 2;

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT
    {
        public int Left, Top, Right, Bottom;
        public int Width => Right - Left;
        public int Height => Bottom - Top;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X, Y; }

    [StructLayout(LayoutKind.Sequential)]
    public struct MONITORINFO
    {
        public int cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public int dwFlags;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(string? lpClassName, string? lpWindowName);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindowEx(IntPtr hwndParent, IntPtr hwndChildAfter, string? lpClassName, string? lpWindowName);

    [DllImport("user32.dll")]
    public static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    public static string ClassName(IntPtr h)
    {
        var sb = new StringBuilder(256);
        try { GetClassNameW(h, sb, sb.Capacity); } catch { }
        return sb.ToString();
    }

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsChild(IntPtr hWndParent, IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsWindowEnabled(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetParent(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);

    public const uint GA_ROOT = 2;
    public const uint GA_ROOTOWNER = 3;

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
    public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)]
    public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr SetParent(IntPtr hWndChild, IntPtr hWndNewParent);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool UpdateWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    public static extern uint GetDpiForWindow(IntPtr hwnd);

    [DllImport("user32.dll")]
    public static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);

    [DllImport("user32.dll")]
    public static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);

    [DllImport("user32.dll")]
    public static extern IntPtr WindowFromPoint(POINT pt);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool ScreenToClient(IntPtr hWnd, ref POINT lpPoint);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);

    [DllImport("kernel32.dll")]
    public static extern void SetLastError(uint dwErrCode);

    [DllImport("user32.dll")]
    public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    public static extern bool RedrawWindow(IntPtr hWnd, IntPtr lprcUpdate, IntPtr hrgnUpdate, uint flags);

    public const uint RDW_INVALIDATE = 0x0001;
    public const uint RDW_ALLCHILDREN = 0x0080;
    public const uint RDW_UPDATENOW = 0x0100;
    public const uint RDW_ERASE = 0x0004;
    public const uint RDW_FRAME = 0x0400;

    public static (uint pid, uint tid) ThreadOf(IntPtr h)
    {
        uint pid = 0;
        uint tid = 0;
        try { tid = GetWindowThreadProcessId(h, out pid); } catch { }
        return (pid, tid);
    }
}
