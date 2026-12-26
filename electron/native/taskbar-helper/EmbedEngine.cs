// EmbedEngine: owns the per-overlay embedding state and the taskbar watching loop.
//
// All Win32 calls that touch window styles/parents happen under one gate. The gate is
// shared by the stdin command loop and the watcher timer: previously they ran on
// different threads without a lock, so a snapshot could observe half-applied state.
//
// State machine per handle:
//   idle -> embedding -> embedded -> (lost) -> embedding -> embedded
//                       \-> failed  -> retry when the taskbar returns
//   embedded/detached ... detach -> detached
//
// "embedded" is only reported after a read-back check: GetParent(hwnd)==tray,
// GetWindowRect equals the slot we asked for (within 1px), and the window is visible.
// We never report success from SetWindowPos's return value alone.
//
// Dynamic monitoring (every 350ms): Explorer restart (new Shell_TrayWnd HWND), external
// re-parenting, taskbar geometry/DPI changes, AND obstacle-layout changes (a task list
// growing can take away the old free gap) all trigger a re-layout. A Failed record is
// retried with backoff instead of staying dead forever.

using System;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Runtime.InteropServices;

namespace NetScope.TaskbarHelper;

internal enum EmbedStatus { Idle, Embedding, Embedded, Failed, Detached }

internal sealed class EmbedRecord
{
    public IntPtr Hwnd;
    public string HandleKey = "";
    public int WantW;                 // caller's width in physical pixels (main pre-scales DIP by display scaleFactor)
    public int WantH;
    public EmbedStatus Status = EmbedStatus.Idle;
    public string? Reason;
    public IntPtr TrayHwnd;            // the Shell_TrayWnd we are a child of (or last embedded in)
    public IntPtr OriginalParent;
    public long OriginalStyle;
    public long OriginalExStyle;
    public Box OriginalRect;
    public bool StyleSaved;
    public Box Rect;
    public Box LastTrayRect;
    public uint LastDpi;
    public int FailCount;
    public long LastAttemptTick;
    public long NextRetryTick;
    public bool Detaching;
    public bool Desired;               // true between attach and detach (also true after a failed attach, for retry)
    public string LastEmitKey = "";
    // Native hit-test transparency (WS_EX_TRANSPARENT), applied only to this
    // taskbar-child window. Electron's own setIgnoreMouseEvents() must never
    // be used for these re-parented child windows: its mouse-forwarding hook
    // can crash the main process in a user32 callback (0xc000041d).
    public bool ClickThrough;

    // v1.2 placement: caller requirements in physical px (0 => legacy defaults), chosen mode,
    // and the last computed result for status reporting.
    public int MinWidth;
    public int MinHeight;
    public TaskbarPlacement Placement = TaskbarPlacement.Default;
    public string ReasonCode = "";
    public string Slot = "";
    public TaskbarPlacement AppliedPlacement = TaskbarPlacement.Default;

    // Drag session: begin remembers the grab offset from the window's left edge and the
    // placement to restore on cancel; move writes a reproducible custom placement.
    public bool Dragging;
    public int DragGrabOffset;
    public TaskbarPlacement DragStartPlacement = TaskbarPlacement.Default;
    public int? DragTargetLeft;        // transient: absolute pointer-derived left for this move only
    public int? DragGapAnchor;         // fixed gap selected when the drag began; prevents side jumps

    public void ClearDragState()
    {
        Dragging = false;
        DragGrabOffset = 0;
        DragStartPlacement = TaskbarPlacement.Default;
        DragTargetLeft = null;
        DragGapAnchor = null;
    }
}

internal sealed class EmbedEngine : IDisposable
{
    private readonly Action<string> _emit;
    private readonly object _emitGate = new();
    private readonly object _gate = new();   // serializes command loop + watcher (Win32 state is not thread-safe)
    private readonly Dictionary<string, EmbedRecord> _records = new();
    private volatile bool _quit;
    private readonly Thread _timerThread;
    private readonly ManualResetEventSlim _stopTimer = new(false);
    private readonly Stopwatch _clock = Stopwatch.StartNew();
    private long _nextEventSeq = 1;

    public EmbedEngine(Action<string> emit)
    {
        _emit = emit;
        _timerThread = new Thread(TimerLoop) { IsBackground = true, Name = "taskbar-watch" };
        _timerThread.Start();
    }

    // -----------------------------------------------------------------------------------------
    // Event emission
    // -----------------------------------------------------------------------------------------
    private void EmitState(EmbedRecord r, string why)
    {
        var state = StateJson(r);
        // Collapse identical repeats: the watcher retries a failed record with backoff.
        string key = state.ToJsonString();
        if (r.LastEmitKey == key) return;
        r.LastEmitKey = key;
        var ev = new JsonObject
        {
            ["event"] = "state",
            ["seq"] = _nextEventSeq++,
            ["handle"] = r.HandleKey,
            ["state"] = state.DeepClone(),
            ["why"] = why,
        };
        try { Emit(ev.ToJsonString()); } catch { }
    }

    private void Log(string msg) => Console.Error.WriteLine($"[taskbar-helper {DateTime.Now:HH:mm:ss.fff}] {msg}");

    private void Emit(string s)
    {
        lock (_emitGate)
        {
            try { _emit(s); } catch { }
        }
    }

    // -----------------------------------------------------------------------------------------
    // Stdio command loop (stdin reader thread => dispatch on this thread)
    // -----------------------------------------------------------------------------------------
    private readonly BlockingCollection<string> _queue = new();

    public int RunStdioLoop()
    {
        var reader = new Thread(() =>
        {
            try
            {
                using var stdin = new StreamReader(Console.OpenStandardInput(), new System.Text.UTF8Encoding(false), false, 0x10000);
                string? line;
                while ((line = stdin.ReadLine()) != null)
                {
                    if (line.Length == 0) continue;
                    _queue.Add(line);
                }
            }
            catch { }
            _queue.CompleteAdding();
        }) { IsBackground = true, Name = "stdin-reader" };
        reader.Start();

        Emit(new JsonObject { ["event"] = "ready", ["pid"] = Environment.ProcessId }.ToJsonString());

        foreach (var line in _queue.GetConsumingEnumerable())
        {
            JsonNode? node;
            try { node = JsonNode.Parse(line); }
            catch { Log("bad json: " + line); continue; }
            if (node is not JsonObject o) continue;
            try { lock (_gate) HandleCommand(o); }
            catch (Exception e) { Log("cmd failed: " + e); }
            if (_quit) break;
        }

        // stdin closed => the caller (Electron main) is gone: detach everything cleanly.
        lock (_gate) DetachAllOnExit();
        return 0;
    }

    private void Reply(long id, bool ok, string? reason = null, Action<JsonObject>? fill = null)
    {
        var o = new JsonObject { ["id"] = id, ["ok"] = ok };
        if (reason != null) o["reason"] = reason;
        fill?.Invoke(o);
        Emit(o.ToJsonString());
    }

    private void HandleCommand(JsonObject o)
    {
        long id = o["id"]?.GetValue<long>() ?? 0;
        string cmd = o["cmd"]?.GetValue<string>() ?? "";
        switch (cmd)
        {
            case "hello":
                Reply(id, true, null, x =>
                {
                    x["pid"] = Environment.ProcessId;
                    x["version"] = "1.2.0";
                    x["dpiAwareness"] = "PerMonitorV2";
                });
                break;
            case "attach": CmdAttach(id, o); break;
            case "detach": CmdDetach(id, o); break;
            case "size": CmdSize(id, o); break;
            case "layout": CmdLayout(id, o); break;
            case "drag": CmdDrag(id, o); break;
            case "get": CmdGet(id, o); break;
            case "clickthrough": CmdClickThrough(id, o); break;
            case "ping": Reply(id, true, null, x => x["pong"] = true); break;
            case "quit": Reply(id, true); _quit = true; break;
            default: Reply(id, false, "unknown cmd: " + cmd); break;
        }
    }

    private static string HandleKey(JsonObject o)
    {
        JsonNode? h = o["handle"];
        if (h == null) return "";
        if (h is JsonValue v)
        {
            if (v.TryGetValue<long>(out var l)) return l.ToString();
            if (v.TryGetValue<string>(out var s)) return s?.Trim() ?? "";
        }
        return h.ToString();
    }

    private static bool TryParseHwnd(string key, out IntPtr hwnd)
    {
        hwnd = IntPtr.Zero;
        if (string.IsNullOrEmpty(key)) return false;
        if (long.TryParse(key, NumberStyles.Integer, CultureInfo.InvariantCulture, out var v) && v != 0)
        {
            hwnd = new IntPtr(v);
            return true;
        }
        return false;
    }

    private static int ReadInt(JsonObject o, string name, int fallback)
    {
        try
        {
            if (o[name] is JsonValue v)
            {
                if (v.TryGetValue<int>(out var i)) return i;
                if (v.TryGetValue<double>(out var d) && double.IsFinite(d)) return (int)Math.Round(d);
            }
        }
        catch { }
        return fallback;
    }

    private static double ReadDouble(JsonObject o, string name, double fallback)
    {
        try
        {
            if (o[name] is JsonValue v)
            {
                if (v.TryGetValue<double>(out var d)) return d;
                if (v.TryGetValue<int>(out var i)) return i;
            }
        }
        catch { }
        return fallback;
    }

    private static bool TryReadPlacement(JsonObject o, TaskbarPlacement fallback, out TaskbarPlacement p, out string error)
    {
        p = string.IsNullOrEmpty(fallback.Mode) ? TaskbarPlacement.Default : fallback;
        error = "";
        if (o["placement"] is not JsonObject po) return true;

        string mode = p.Mode;
        try { if (po["mode"] is JsonValue mv && mv.TryGetValue<string>(out var ms)) mode = ms; } catch { }
        string norm = (mode ?? "auto").Trim().ToLowerInvariant();
        if (norm.Length == 0) norm = "auto";
        if (norm != "auto" && norm != "left" && norm != "right" && norm != "custom")
        {
            error = "invalid placement mode: " + mode;
            return false;
        }
        double ratio = ReadDouble(po, "ratio", p.Ratio);
        if (!double.IsFinite(ratio)) ratio = 0.5;
        ratio = Math.Clamp(ratio, 0.0, 1.0);
        int offset = ReadInt(po, "offset", p.Offset);
        p = new TaskbarPlacement(norm, ratio, offset);
        return true;
    }

    private static JsonObject PlacementJson(TaskbarPlacement p) => new()
    {
        ["mode"] = string.IsNullOrEmpty(p.Mode) ? "auto" : p.Mode,
        ["ratio"] = p.Ratio,
        ["offset"] = p.Offset,
    };

    // -----------------------------------------------------------------------------------------
    // Commands
    // -----------------------------------------------------------------------------------------
    private void CmdAttach(long id, JsonObject o)
    {
        string key = HandleKey(o);
        int w = o["width"]?.GetValue<int>() ?? 0;
        int h = o["height"]?.GetValue<int>() ?? 0;
        if (!TryParseHwnd(key, out var hwnd) || !Win.IsWindow(hwnd))
        {
            Reply(id, false, "invalid or destroyed hwnd: " + key);
            return;
        }
        if (w <= 0 || h <= 0) { Reply(id, false, "width/height must be positive"); return; }

        EmbedRecord rec;
        if (!_records.TryGetValue(key, out rec!))
        {
            rec = new EmbedRecord { Hwnd = hwnd, HandleKey = key };
            _records[key] = rec;
        }
        rec.Hwnd = hwnd;
        rec.WantW = w; rec.WantH = h; rec.Desired = true; rec.Detaching = false;
        rec.MinWidth = Math.Max(0, ReadInt(o, "minWidth", rec.MinWidth));
        rec.MinHeight = Math.Max(0, ReadInt(o, "minHeight", rec.MinHeight));
        if (!TryReadPlacement(o, rec.Placement, out var attachPlacement, out var attachPlacementError))
        {
            Reply(id, false, attachPlacementError, x =>
            {
                x["status"] = "failed";
                x["reasonCode"] = "invalid-placement";
            });
            return;
        }
        rec.Placement = attachPlacement;
        rec.ClearDragState();
        if (o["clickThrough"] is JsonValue ctVal && ctVal.TryGetValue<bool>(out var ct)) rec.ClickThrough = ct;

        bool isReattach = rec.Status == EmbedStatus.Embedded || rec.Status == EmbedStatus.Embedding;
        var res = TryEmbed(rec, isReattach);
        // Win32 can transiently report the old (pre-reparent) position for a tick after
        // setting WS_CHILD. Retry in-request so attach() gives a deterministic result.
        for (int attempt = 0; !res.ok && attempt < 6; attempt++)
        {
            Thread.Sleep(100);
            res = TryEmbed(rec, true);
        }
        if (res.ok)
        {
            Reply(id, true, null, x =>
            {
                x["status"] = "embedded";
                x["parentHwnd"] = rec.TrayHwnd.ToInt64().ToString();
                x["rect"] = RectJson(rec.Rect);
                x["slot"] = rec.Slot;
                x["placement"] = PlacementJson(rec.AppliedPlacement);
            });
        }
        else
        {
            Reply(id, false, res.reason, x =>
            {
                x["status"] = rec.Status.ToString().ToLowerInvariant();
                x["reason"] = res.reason;
                x["reasonCode"] = rec.ReasonCode;
            });
        }
    }

    private void CmdDetach(long id, JsonObject o)
    {
        string key = HandleKey(o);
        if (!TryParseHwnd(key, out _)) { Reply(id, false, "invalid hwnd: " + key); return; }
        if (!_records.TryGetValue(key, out var rec)) { Reply(id, true, null, x => x["status"] = "idle"); return; }

        bool ok = DetachImpl(rec, out var reason);
        Reply(id, ok, ok ? null : reason, x => x["status"] = rec.Status.ToString().ToLowerInvariant());
    }

    private void CmdSize(long id, JsonObject o)
    {
        string key = HandleKey(o);
        int w = o["width"]?.GetValue<int>() ?? 0;
        int h = o["height"]?.GetValue<int>() ?? 0;
        if (!TryParseHwnd(key, out _)) { Reply(id, false, "invalid hwnd: " + key); return; }
        if (!_records.TryGetValue(key, out var rec)) { Reply(id, false, "not attached: " + key); return; }
        if (w <= 0 || h <= 0) { Reply(id, false, "width/height must be positive"); return; }
        rec.WantW = w; rec.WantH = h;
        if (rec.Status == EmbedStatus.Embedded)
        {
            var res = TryEmbed(rec, true);
            for (int attempt = 0; !res.ok && attempt < 4; attempt++)
            {
                Thread.Sleep(100);
                res = TryEmbed(rec, true);
            }
            Reply(id, res.ok, res.ok ? null : res.reason, x =>
            {
                x["status"] = rec.Status.ToString().ToLowerInvariant();
                if (res.ok)
                {
                    x["rect"] = RectJson(rec.Rect);
                    x["parentHwnd"] = rec.TrayHwnd.ToInt64().ToString();
                    x["slot"] = rec.Slot;
                    x["placement"] = PlacementJson(rec.AppliedPlacement);
                }
                if (!res.ok) x["reasonCode"] = rec.ReasonCode;
            });
        }
        else Reply(id, true, null, x => x["status"] = rec.Status.ToString().ToLowerInvariant());
    }

    private void CmdLayout(long id, JsonObject o)
    {
        string key = HandleKey(o);
        if (!TryParseHwnd(key, out _)) { Reply(id, false, "invalid hwnd: " + key); return; }
        if (!_records.TryGetValue(key, out var rec)) { Reply(id, false, "not attached: " + key); return; }

        int nw = ReadInt(o, "width", rec.WantW);
        int nh = ReadInt(o, "height", rec.WantH);
        int nmw = Math.Max(0, ReadInt(o, "minWidth", rec.MinWidth));
        int nmh = Math.Max(0, ReadInt(o, "minHeight", rec.MinHeight));
        if (nw <= 0 || nh <= 0) { Reply(id, false, "width/height must be positive"); return; }
        if (!TryReadPlacement(o, rec.Placement, out var pl, out var perr))
        {
            Reply(id, false, perr, x => { x["status"] = "failed"; x["reasonCode"] = "invalid-placement"; });
            return;
        }
        rec.WantW = nw; rec.WantH = nh; rec.MinWidth = nmw; rec.MinHeight = nmh; rec.Placement = pl;

        if (rec.Status == EmbedStatus.Embedded)
        {
            var res = TryEmbed(rec, true);
            for (int attempt = 0; !res.ok && attempt < 4; attempt++) { Thread.Sleep(100); res = TryEmbed(rec, true); }
            Reply(id, res.ok, res.ok ? null : res.reason, x =>
            {
                FillState(x, rec);
                if (!res.ok) x["reasonCode"] = rec.ReasonCode;
            });
        }
        else Reply(id, true, null, x => x["status"] = rec.Status.ToString().ToLowerInvariant());
    }

    private void CmdDrag(long id, JsonObject o)
    {
        string key = HandleKey(o);
        if (!TryParseHwnd(key, out _)) { Reply(id, false, "invalid hwnd: " + key); return; }
        if (!_records.TryGetValue(key, out var rec)) { Reply(id, false, "not attached: " + key); return; }
        string action = "";
        try { action = o["action"]?.GetValue<string>() ?? ""; } catch { }

        if (action == "begin")
        {
            if (rec.Status != EmbedStatus.Embedded || rec.Rect.IsEmpty)
            {
                Reply(id, false, "not embedded", x => { FillState(x, rec); x["reasonCode"] = "invalid-placement"; });
                return;
            }
            int x = ReadInt(o, "x", int.MinValue);
            if (x == int.MinValue) { Reply(id, false, "x is required"); return; }
            rec.DragTargetLeft = null;
            rec.Dragging = true;
            rec.DragGrabOffset = x - rec.Rect.Left;
            rec.DragStartPlacement = string.IsNullOrEmpty(rec.Placement.Mode) ? TaskbarPlacement.Default : rec.Placement;
            rec.DragGapAnchor = rec.Rect.Left;
            Reply(id, true, null, obj => FillState(obj, rec));
            return;
        }
        if (action == "move")
        {
            if (!rec.Dragging)
            {
                Reply(id, false, "no active drag", x => { FillState(x, rec); x["reasonCode"] = "invalid-placement"; });
                return;
            }
            int x = ReadInt(o, "x", int.MinValue);
            if (x == int.MinValue) { Reply(id, false, "x is required"); return; }
            rec.DragTargetLeft = x - rec.DragGrabOffset;
            OpResult res;
            try { res = TryEmbed(rec, true); }
            finally { rec.DragTargetLeft = null; }
            if (res.ok) rec.Placement = rec.AppliedPlacement;
            Reply(id, res.ok, res.ok ? null : res.reason, obj =>
            {
                FillState(obj, rec);
                if (!res.ok) obj["reasonCode"] = rec.ReasonCode;
            });
            return;
        }
        if (action == "end")
        {
            bool commit = true;
            try { commit = o["commit"]?.GetValue<bool>() ?? true; } catch { }
            bool wasDragging = rec.Dragging;
            var startPlacement = rec.DragStartPlacement;
            rec.ClearDragState();
            if (!wasDragging) { Reply(id, true, null, obj => FillState(obj, rec)); return; }
            if (!commit)
            {
                rec.Placement = startPlacement;
                var res = TryEmbed(rec, true);
                Reply(id, res.ok, res.ok ? null : res.reason, obj => { FillState(obj, rec); if (!res.ok) obj["reasonCode"] = rec.ReasonCode; });
                return;
            }
            Reply(id, true, null, obj => FillState(obj, rec));
            return;
        }
        Reply(id, false, "unknown drag action: " + action);
    }

    private void CmdGet(long id, JsonObject o)
    {
        string key = HandleKey(o);
        if (!_records.TryGetValue(key, out var rec))
        {
            Reply(id, true, null, x => x["state"] = new JsonObject { ["status"] = "idle" });
            return;
        }
        Reply(id, true, null, x => x["state"] = StateJson(rec));
    }

    private void CmdClickThrough(long id, JsonObject o)
    {
        string key = HandleKey(o);
        if (!TryParseHwnd(key, out _)) { Reply(id, false, "invalid hwnd: " + key); return; }
        if (!_records.TryGetValue(key, out var rec)) { Reply(id, false, "not attached: " + key); return; }
        bool enabled = false;
        if (o["enabled"] is JsonValue ev && ev.TryGetValue<bool>(out var b)) enabled = b;
        rec.ClickThrough = enabled;
        bool ok = ApplyClickThroughStyle(rec);
        Reply(id, ok, ok ? null : "overlay window gone", x => FillState(x, rec));
    }

    /// <summary>Toggle WS_EX_TRANSPARENT on the embedded child without touching its other style bits.</summary>
    private static bool ApplyClickThroughStyle(EmbedRecord rec)
    {
        if (!Win.IsWindow(rec.Hwnd)) return false;
        long ex = Win.GetWindowLongPtr(rec.Hwnd, Win.GWL_EXSTYLE).ToInt64();
        long target = rec.ClickThrough ? (ex | (long)Win.WS_EX_TRANSPARENT) : (ex & ~(long)Win.WS_EX_TRANSPARENT);
        if (target != ex) Win.SetWindowLongPtr(rec.Hwnd, Win.GWL_EXSTYLE, new IntPtr(target));
        return true;
    }

    private JsonObject StateJson(EmbedRecord r)
    {
        var s = new JsonObject { ["status"] = r.Status.ToString().ToLowerInvariant() };
        s["clickThrough"] = r.ClickThrough;
        if (!string.IsNullOrEmpty(r.Reason)) s["reason"] = r.Reason;
        if (!string.IsNullOrEmpty(r.ReasonCode)) s["reasonCode"] = r.ReasonCode;
        if (r.Status == EmbedStatus.Embedded && !r.Rect.IsEmpty)
        {
            s["rect"] = RectJson(r.Rect);
            s["parentHwnd"] = r.TrayHwnd.ToInt64().ToString();
            s["slot"] = r.Slot;
            s["placement"] = PlacementJson(r.AppliedPlacement);
        }
        return s;
    }

    private static JsonObject RectJson(Box b) => new()
    { ["x"] = b.Left, ["y"] = b.Top, ["width"] = b.Width, ["height"] = b.Height };

    private static void FillState(JsonObject x, EmbedRecord rec)
    {
        x["status"] = rec.Status.ToString().ToLowerInvariant();
        x["clickThrough"] = rec.ClickThrough;
        if (!string.IsNullOrEmpty(rec.Reason)) x["reason"] = rec.Reason;
        if (!string.IsNullOrEmpty(rec.ReasonCode)) x["reasonCode"] = rec.ReasonCode;
        if (rec.Status == EmbedStatus.Embedded && !rec.Rect.IsEmpty)
        {
            x["rect"] = RectJson(rec.Rect);
            x["parentHwnd"] = rec.TrayHwnd.ToInt64().ToString();
            x["slot"] = rec.Slot;
            x["placement"] = PlacementJson(rec.AppliedPlacement);
        }
    }

    // -----------------------------------------------------------------------------------------
    // Core embedding logic
    // -----------------------------------------------------------------------------------------
    private readonly record struct OpResult(bool ok, string reason);

    private static IntPtr FindTaskbar()
    {
        var tray = Win.FindWindow("Shell_TrayWnd", null);
        if (tray == IntPtr.Zero || !Win.IsWindow(tray) || !Win.IsWindowVisible(tray)) return IntPtr.Zero;
        Win.GetWindowRect(tray, out var r);
        if (r.Width <= 0 || r.Height <= 0) return IntPtr.Zero;
        return tray;
    }

    /// <summary>
    /// Visible obstacle rects inside the taskbar band. IMPORTANT: we walk ALL descendants
    /// (EnumChildWindows) and use TaskbarGeometry.IsObstacleCandidate to skip container
    /// rows. On a real Windows 11 taskbar the visible ReBarWindow32 is 0..3336 (the whole
    /// band) and its visible child MSTaskSwWClass is the actual 462px icon list. If the
    /// ReBar rect were added as an obstacle it would block every gap (the old bug).
    /// </summary>
    private static List<Box> Obstacles(IntPtr tray, Box trayBox, IntPtr exclude, out Box anchor)
    {
        var list = new List<Box>();
        Box anchorBox = default;
        bool anchorIsMSTaskSw = false;
        Win.EnumChildWindows(tray, (h, _) =>
        {
            // Our overlay becomes a child of the taskbar after embedding. If we counted
            // its own rect as an obstacle, every tick would choose a different gap and
            // the window would oscillate between two slots.
            if (h == tray || h == exclude || Win.IsChild(exclude, h)) return true;
            if (!Win.IsWindowVisible(h)) return true;
            if (!Win.GetWindowRect(h, out var r)) return true;
            var b = new Box(r.Left, r.Top, r.Right, r.Bottom);
            if (b.IsEmpty) return true;
            var cls = Win.ClassName(h);
            if (!TaskbarGeometry.IsObstacleCandidate(cls, b, trayBox, isTaskbarDescendant: Win.IsChild(tray, h))) return true;
            if (cls == "MSTaskSwWClass" || cls == "MSTaskListWClass")
            {
                // Prefer the visible task-switcher window over the hidden list alias.
                if (cls == "MSTaskSwWClass" || !anchorIsMSTaskSw) { anchorBox = b; anchorIsMSTaskSw = cls == "MSTaskSwWClass"; }
            }
            list.Add(b);
            return true;
        }, IntPtr.Zero);

        // Top-level applications do not participate in taskbar layout. Moving one
        // over this band must not change the available gaps or move the overlay.
        anchor = anchorBox;
        return list;
    }

    private static bool TryGetMonitorBox(IntPtr hwnd, out Box box)
    {
        box = default;
        var mon = Win.MonitorFromWindow(hwnd, Win.MONITOR_DEFAULTTONEAREST);
        if (mon == IntPtr.Zero) return false;
        var mi = new Win.MONITORINFO { cbSize = Marshal.SizeOf<Win.MONITORINFO>() };
        if (!Win.GetMonitorInfo(mon, ref mi)) return false;
        box = new Box(mi.rcMonitor.Left, mi.rcMonitor.Top, mi.rcMonitor.Right, mi.rcMonitor.Bottom);
        return true;
    }

    /// <summary>Compute a slot for the overlay inside the given tray. Sizes are physical pixels; scale is only for geometry thresholds.</summary>
    private static bool ComputeSlot(IntPtr tray, int wantW, int wantH, IntPtr exclude,
        int minWidth, int minHeight, TaskbarPlacement? placement, int? absoluteTargetLeft, int? preferredGapAnchor,
        out Box slot, out uint dpi, out string reason, out string reasonCode, out TaskbarPlacement applied, out string slotName)
    {
        slot = default; dpi = 96; reason = ""; reasonCode = ""; applied = TaskbarPlacement.Default; slotName = "";
        if (!Win.GetWindowRect(tray, out var tr)) { reason = "cannot read taskbar rect"; return false; }
        var trayBox = new Box(tr.Left, tr.Top, tr.Right, tr.Bottom);
        if (!TryGetMonitorBox(tray, out var monBox)) { reason = "cannot read monitor info"; return false; }
        dpi = Win.GetDpiForWindow(tray);
        if (dpi == 0) dpi = 96;
        double scale = dpi / 96.0;
        var edge = TaskbarGeometry.EdgeOf(monBox, trayBox);
        var obstacles = Obstacles(tray, trayBox, exclude, out var anchor);
        int pw = Math.Max(1, wantW);
        int ph = Math.Max(1, wantH);
        var res = TaskbarGeometry.Compute(trayBox, obstacles, pw, ph, scale, edge, anchor,
            minWidth, minHeight, placement, absoluteTargetLeft, preferredGapAnchor);
        if (!res.Ok) { reason = res.Reason; reasonCode = res.ReasonCode; return false; }
        slot = res.Rect;
        reasonCode = res.ReasonCode;
        applied = res.Placement;
        slotName = res.Slot;
        return true;
    }

    private void Fail(EmbedRecord rec, string reason, string why)
    {
        rec.Status = EmbedStatus.Failed;
        rec.Reason = reason;
        rec.FailCount++;
        rec.NextRetryTick = _clock.ElapsedMilliseconds + Math.Min(5000, 500 * Math.Min(10, Math.Max(1, rec.FailCount)));
        EmitState(rec, why);
    }

    // A live embedded window must stay visible while Explorer/DPI/obstacle
    // measurements are temporarily inconsistent. Keep its current parent and
    // slot, then let the watcher retry. Restoring the original top-level
    // styles here made the Electron side see a failure and destroy/recreate
    // the overlay on every small taskbar change.
    private OpResult KeepEmbeddedForRetry(EmbedRecord rec, string reason, string reasonCode)
    {
        // A failed SetParent/SetWindowPos may already have changed the live window.
        // Retain "embedded" only when the previous parent and slot still read back.
        if (rec.TrayHwnd == IntPtr.Zero || !Win.IsWindow(rec.TrayHwnd) ||
            rec.Rect.IsEmpty || !VerifyPlacement(rec, rec.TrayHwnd, rec.Rect))
        {
            if (rec.StyleSaved && Win.IsWindow(rec.Hwnd)) RestoreOriginal(rec);
            rec.Rect = default;
            rec.ReasonCode = reasonCode;
            Fail(rec, reason, "layout-lost");
            return new OpResult(false, reason);
        }
        rec.Status = EmbedStatus.Embedded;
        rec.Reason = null;
        rec.ReasonCode = reasonCode;
        rec.FailCount++;
        rec.NextRetryTick = _clock.ElapsedMilliseconds + Math.Min(5000, 500 * Math.Min(10, Math.Max(1, rec.FailCount)));
        EmitState(rec, "layout-retry");
        return new OpResult(false, reason);
    }

    /// <summary>The actual embedding attempt. All-or-nothing: on failure the window is restored.</summary>
    private OpResult TryEmbed(EmbedRecord rec, bool isReattach)
    {
        bool wasEmbedded = rec.Status == EmbedStatus.Embedded;
        bool wasFailed = rec.Status == EmbedStatus.Failed;
        rec.Status = EmbedStatus.Embedding;
        rec.Reason = null;
        rec.ReasonCode = "";
        rec.LastAttemptTick = _clock.ElapsedMilliseconds;
        if (!wasFailed) EmitState(rec, isReattach ? "re-embed" : "attach");

        var hwnd = rec.Hwnd;
        if (!Win.IsWindow(hwnd))
        {
            Fail(rec, "overlay window is destroyed", "window-gone");
            return new OpResult(false, rec.Reason!);
        }

        var tray = FindTaskbar();
        if (tray == IntPtr.Zero)
        {
            if (wasEmbedded) return KeepEmbeddedForRetry(rec, "taskbar not found (Explorer restarting?)", "taskbar-gone");
            rec.Rect = default;
            Fail(rec, "taskbar not found (Explorer restarting?)", "taskbar-gone");
            return new OpResult(false, rec.Reason!);
        }

        if (!ComputeSlot(tray, rec.WantW, rec.WantH, rec.Hwnd, rec.MinWidth, rec.MinHeight, rec.Placement, rec.DragTargetLeft, rec.DragGapAnchor,
                out var slot, out var dpi, out var why, out var whyCode, out var applied, out var slotName))
        {
            if (wasEmbedded) return KeepEmbeddedForRetry(rec, why, whyCode);
            rec.Rect = default;
            rec.ReasonCode = whyCode;
            Fail(rec, why, "no-space");
            return new OpResult(false, rec.Reason!);
        }

        // ---- save original state once (before our first style change) ----
        if (!rec.StyleSaved)
        {
            rec.OriginalParent = Win.GetParent(hwnd);
            rec.OriginalStyle = Win.GetWindowLongPtr(hwnd, Win.GWL_STYLE).ToInt64();
            rec.OriginalExStyle = Win.GetWindowLongPtr(hwnd, Win.GWL_EXSTYLE).ToInt64();
            Win.GetWindowRect(hwnd, out var originalRect);
            rec.OriginalRect = new Box(originalRect.Left, originalRect.Top, originalRect.Right, originalRect.Bottom);
            rec.StyleSaved = true;
        }

        if (!ApplyEmbedding(rec, tray, slot, dpi, out var fail))
        {
            if (wasEmbedded) return KeepEmbeddedForRetry(rec, fail, "attach-failed");
            RestoreOriginal(rec);
            rec.Rect = default;
            Fail(rec, fail, "attach-failed");
            return new OpResult(false, rec.Reason!);
        }

        rec.TrayHwnd = tray;
        rec.Rect = slot;
        rec.LastTrayRect = ReadTrayRect(tray);
        rec.LastDpi = dpi;
        rec.ReasonCode = "";
        rec.Slot = slotName;
        rec.AppliedPlacement = applied;
        rec.FailCount = 0;
        rec.NextRetryTick = 0;
        rec.Status = EmbedStatus.Embedded;
        rec.Reason = null;
        EmitState(rec, isReattach ? "re-embedded" : "embedded");
        return new OpResult(true, "");
    }

    private static Box ReadTrayRect(IntPtr tray)
    {
        Win.GetWindowRect(tray, out var r);
        return new Box(r.Left, r.Top, r.Right, r.Bottom);
    }

    /// <summary>
    /// The actual Win32 calls. Order matters:
    ///  1. set WS_CHILD + remove WS_POPUP; drop WS_EX_APPWINDOW so it does not appear in Alt-Tab;
    ///  2. SetParent;
    ///  3. SetWindowPos into the computed slot, as HWND_TOP so we are above sibling bands;
    ///  4. verify by reading back parent, rect AND IsWindowVisible; retry once if needed.
    /// </summary>
    private bool ApplyEmbedding(EmbedRecord rec, IntPtr tray, Box slot, uint dpi, out string fail)
    {
        fail = "";
        var hwnd = rec.Hwnd;

        // Re-applying the owner style and SetParent to an already embedded child
        // makes Chromium re-apply a stale screen position (+taskbar offset).
        // Only change ownership when the window is not already a tray child.
        bool alreadyChild = Win.GetParent(hwnd) == tray;
        if (!alreadyChild)
        {
            long st = Win.GetWindowLongPtr(hwnd, Win.GWL_STYLE).ToInt64();
            long ex = Win.GetWindowLongPtr(hwnd, Win.GWL_EXSTYLE).ToInt64();
            long newSt = (st | Win.WS_CHILD) & ~((long)Win.WS_POPUP);
            long newEx = ex & ~((long)Win.WS_EX_APPWINDOW);
            if (rec.ClickThrough) newEx |= (long)Win.WS_EX_TRANSPARENT; else newEx &= ~(long)Win.WS_EX_TRANSPARENT;

            Win.SetWindowLongPtr(hwnd, Win.GWL_STYLE, new IntPtr(newSt));
            Win.SetWindowLongPtr(hwnd, Win.GWL_EXSTYLE, new IntPtr(newEx));

            Win.SetLastError(0);
            Win.SetParent(hwnd, tray);
            if (Win.GetParent(hwnd) != tray)
            {
                int err = Marshal.GetLastWin32Error();
                fail = $"SetParent failed (err={err})";
                return false;
            }
        }

        if (!ApplyClickThroughStyle(rec)) { fail = "overlay window gone"; return false; }

        // Convert screen coords of the slot to client coords of the taskbar.
        if (!SetAtSlot(rec, tray, slot, out fail)) return false;

        // Chromium may briefly re-apply its cached screen position after the reparent;
        // give its layout a moment to settle before trusting the read-back.
        for (int i = 0; i < 30; i++)
        {
            Thread.Sleep(20);
            Win.GetWindowRect(hwnd, out var cr);
            if (Math.Abs(cr.Left - slot.Left) <= 1 && Math.Abs(cr.Top - slot.Top) <= 1) break;
        }

        // Verify by read-back; second pass with the actual offset if Chromium fought layout.
        if (!VerifyPlacement(rec, tray, slot))
        {
            Win.GetWindowRect(hwnd, out var ar);
            int dx = slot.Left - ar.Left;
            int dy = slot.Top - ar.Top;
            if (dx != 0 || dy != 0)
            {
                if (!SetAtSlot(rec, tray, new Box(slot.Left, slot.Top, slot.Right, slot.Bottom), out fail)) return false;
            }
            if (!VerifyPlacement(rec, tray, slot))
            {
                Win.GetWindowRect(hwnd, out var br);
                fail = $"placement verification failed: got {br.Left},{br.Top},{br.Right},{br.Bottom} want {slot} visible={Win.IsWindowVisible(hwnd)}";
                return false;
            }
        }

        try { Win.RedrawWindow(hwnd, IntPtr.Zero, IntPtr.Zero, Win.RDW_INVALIDATE | Win.RDW_ALLCHILDREN | Win.RDW_UPDATENOW | Win.RDW_ERASE | Win.RDW_FRAME); } catch { }
        return true;
    }

    private bool SetAtSlot(EmbedRecord rec, IntPtr tray, Box slot, out string fail)
    {
        fail = "";
        Win.POINT pt = new() { X = slot.Left, Y = slot.Top };
        if (!Win.ScreenToClient(tray, ref pt)) { fail = "ScreenToClient failed"; return false; }
        Win.GetWindowRect(rec.Hwnd, out var beforeSet);
        Log($"SetAtSlot slot={slot} client=({pt.X},{pt.Y}) before={beforeSet.Left},{beforeSet.Top},{beforeSet.Right},{beforeSet.Bottom}");
        // NB: no SWP_NOZORDER => hWndInsertAfter=HWND_TOP puts the child at the top of
        // the taskbar's sibling z-order (the ReBar covers the whole band otherwise).
        uint flags = Win.SWP_NOACTIVATE | Win.SWP_SHOWWINDOW | Win.SWP_NOSENDCHANGING;
        if (!Win.SetWindowPos(rec.Hwnd, IntPtr.Zero, pt.X, pt.Y, slot.Width, slot.Height, flags))
        {
            fail = $"SetWindowPos failed (err={Marshal.GetLastWin32Error()})";
            return false;
        }
        Win.ShowWindow(rec.Hwnd, 4); // SW_SHOWNOACTIVATE
        Win.GetWindowRect(rec.Hwnd, out var afterSet);
        Log($"SetAtSlot after={afterSet.Left},{afterSet.Top},{afterSet.Right},{afterSet.Bottom}");
        return true;
    }

    /// <summary>Read back actual state: parent, rect, visibility.</summary>
    private static bool VerifyPlacement(EmbedRecord rec, IntPtr tray, Box slot)
    {
        var hwnd = rec.Hwnd;
        if (!Win.IsWindow(hwnd)) return false;
        if (Win.GetParent(hwnd) != tray) return false;
        if (!Win.IsWindowVisible(hwnd)) return false;
        if (!Win.GetWindowRect(hwnd, out var r)) return false;
        return Math.Abs(r.Left - slot.Left) <= 1 && Math.Abs(r.Top - slot.Top) <= 1
            && Math.Abs(r.Right - slot.Right) <= 1 && Math.Abs(r.Bottom - slot.Bottom) <= 1;
    }

    private bool DetachImpl(EmbedRecord rec, out string reason)
    {
        reason = "";
        rec.Detaching = true;
        rec.Desired = false;
        rec.ClearDragState();
        rec.ClickThrough = false;
        try
        {
            if (rec.StyleSaved && Win.IsWindow(rec.Hwnd) && !RestoreOriginal(rec))
            {
                reason = "restore original window state failed";
                return false;
            }
            rec.Status = EmbedStatus.Detached;
            rec.Reason = null;
            rec.TrayHwnd = IntPtr.Zero;
            rec.Rect = default;
            rec.FailCount = 0;
            rec.NextRetryTick = 0;
            EmitState(rec, "detach");
            return true;
        }
        catch (Exception e) { reason = e.Message; return false; }
        finally { rec.Detaching = false; }
    }

    /// <summary>Put the window back exactly as the caller gave it (top-level popup).</summary>
    private bool RestoreOriginal(EmbedRecord rec)
    {
        var hwnd = rec.Hwnd;
        if (!Win.IsWindow(hwnd)) return false;
        try
        {
            // Required order (Win32 SetParent docs): call SetParent first, THEN change the
            // WS_CHILD/WS_POPUP style bits. Doing it the other way around leaves the window
            // with GetParent()==0 but still inside the old taskbar root (GetAncestor(GA_ROOT)
            // still Shell_TrayWnd, so it is not a real desktop top-level window).
            if (Win.GetParent(hwnd) != rec.OriginalParent)
            {
                Win.SetParent(hwnd, rec.OriginalParent);
            }
            Win.SetWindowLongPtr(hwnd, Win.GWL_STYLE, new IntPtr(rec.OriginalStyle));
            Win.SetWindowLongPtr(hwnd, Win.GWL_EXSTYLE, new IntPtr(rec.OriginalExStyle));
            // Also put the float window back where the caller had it. Reparenting changed the
            // coordinate space; without this the window ends at the top-left of the screen
            // and a re-attach starts from a corrupted Electron-side bounds cache.
            Win.SetWindowPos(hwnd, IntPtr.Zero, rec.OriginalRect.Left, rec.OriginalRect.Top,
                rec.OriginalRect.Width, rec.OriginalRect.Height,
                Win.SWP_NOZORDER | Win.SWP_NOACTIVATE | Win.SWP_FRAMECHANGED);
            if (Win.GetParent(hwnd) != rec.OriginalParent) return false;
            if (Win.GetAncestor(hwnd, Win.GA_ROOT) != hwnd) return false;
            if (Win.GetWindowLongPtr(hwnd, Win.GWL_STYLE).ToInt64() != rec.OriginalStyle) return false;
            if (Win.GetWindowLongPtr(hwnd, Win.GWL_EXSTYLE).ToInt64() != rec.OriginalExStyle) return false;
            return true;
        }
        catch { return false; }
    }

    private void DetachAllOnExit()
    {
        foreach (var rec in new List<EmbedRecord>(_records.Values))
        {
            rec.ClearDragState();
            try
            {
                if (rec.StyleSaved && Win.IsWindow(rec.Hwnd)) RestoreOriginal(rec);
                rec.Status = EmbedStatus.Detached;
                rec.Desired = false;
                rec.TrayHwnd = IntPtr.Zero;
                rec.Rect = default;
            }
            catch { }
        }
    }

    // -----------------------------------------------------------------------------------------
    // Watch loop: detect taskbar loss / geometry change / DPI change and re-embed.
    // -----------------------------------------------------------------------------------------
    private void TimerLoop()
    {
        while (!_stopTimer.Wait(350))
        {
            if (_quit) break;
            try { lock (_gate) Tick(); } catch (Exception e) { Log("tick: " + e.Message); }
        }
    }

    private void Tick()
    {
        List<EmbedRecord> snapshot;
        lock (_gate) snapshot = new List<EmbedRecord>(_records.Values);
        if (snapshot.Count == 0) return;

        var tray = FindTaskbar();
        foreach (var rec in snapshot)
        {
            try { TickOne(rec, tray); } catch (Exception e) { Log("tick1: " + e.Message); }
        }
    }

    private void TickOne(EmbedRecord rec, IntPtr trayNow)
    {
        if (rec.Detaching) return;
        if (!rec.Desired) return;
        if (rec.Status == EmbedStatus.Idle || rec.Status == EmbedStatus.Detached || rec.Status == EmbedStatus.Embedding) return;

        var hwnd = rec.Hwnd;
        if (rec.Status == EmbedStatus.Embedded && rec.NextRetryTick > _clock.ElapsedMilliseconds) return;
        if (!Win.IsWindow(hwnd))
        {
            if (rec.Status != EmbedStatus.Failed) Fail(rec, "overlay window destroyed", "window-gone");
            return;
        }

        // --- Failed: retry with backoff (e.g. Explorer was restarting / space was missing) ---
        if (rec.Status == EmbedStatus.Failed)
        {
            if (_clock.ElapsedMilliseconds < rec.NextRetryTick) return;
            TryEmbed(rec, isReattach: true);
            return;
        }

        // --- Case 1: Explorer restarted / taskbar changed -> tray hwnd differs ---
        if (trayNow == IntPtr.Zero)
        {
            // Keep a still-valid taskbar child during a transient lookup miss.
            // TryEmbed verifies the old parent/slot before retaining embedded.
            TryEmbed(rec, isReattach: true);
            return;
        }
        if (trayNow != rec.TrayHwnd)
        {
            Log($"tray changed {rec.TrayHwnd} -> {trayNow}; re-embedding");
            TryEmbed(rec, isReattach: true);
            return;
        }

        // --- Case 2: did someone else re-parent us? ---
        if (Win.GetParent(hwnd) != rec.TrayHwnd)
        {
            Log($"parent mismatch (parent={Win.GetParent(hwnd)} tray={rec.TrayHwnd}); re-embedding");
            TryEmbed(rec, isReattach: true);
            return;
        }

        // --- Case 3: geometry/DPI changed OR the obstacle layout changed. Recompute every tick;
        // if the slot we would choose now differs from where we are, re-layout. This catches a
        // growing task list (MSTaskSwWClass width changes without the tray rect changing).
        // Only actual taskbar descendants are obstacles, so top-level application
        // movement cannot change this result, while taskbar button changes still can.
        if (!ComputeSlot(rec.TrayHwnd, rec.WantW, rec.WantH, rec.Hwnd, rec.MinWidth, rec.MinHeight, rec.Placement, rec.DragTargetLeft, rec.DragGapAnchor,
                out var slot, out var dpi, out var why, out var whyCode, out var applied, out var slotName))
        {
            // A transiently full taskbar is recoverable. Keep the last valid
            // parent/rect and let TryEmbed retry after its bounded backoff.
            rec.ReasonCode = whyCode;
            TryEmbed(rec, isReattach: true);
            return;
        }
        var trayRectNow = ReadTrayRect(rec.TrayHwnd);
        bool trayMetricsChanged = dpi != rec.LastDpi || !trayRectNow.Equals(rec.LastTrayRect);
        if (slot != rec.Rect || trayMetricsChanged)
        {
            Log($"tick reembed: slot {slot} rec {rec.Rect} dpi {dpi}/{rec.LastDpi} tray {trayRectNow} last {rec.LastTrayRect}");
            TryEmbed(rec, isReattach: true);
            return;
        }

        // --- Case 4: our actual rect drifted from what we set ---
        if (Win.GetWindowRect(hwnd, out var ar))
        {
            var b = new Box(ar.Left, ar.Top, ar.Right, ar.Bottom);
            if (b != rec.Rect)
            {
                Log($"rect drift: actual {b} expected {rec.Rect}");
                TryEmbed(rec, isReattach: true);
            }
        }
    }

    public void Dispose()
    {
        _quit = true;
        _stopTimer.Set();
        try { _timerThread.Join(500); } catch { }
    }
}
