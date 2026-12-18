// Taskbar geometry: compute a free slot for the overlay inside Shell_TrayWnd.
//
// Windows 11 taskbar layout (Shell_TrayWnd, child windows, physical pixels):
//   - ReBarWindow32 is a CONTAINER that spans the whole band. It is NOT an obstacle;
//     inside it lives MSTaskSwWClass (the app icon list, one window per monitor) and
//     MSTaskListWClass. Treating the container as an obstacle would (wrongly) leave
//     no free space at all.
//   - TrayNotifyWnd hosts the notification area / tray icons; it is anchored at the
//     screen-edge end of the taskbar (right on an LTR taskbar).
//   - Start (the Start button), Search, widgets etc. are siblings.
//
// The overlay must not cover any of those. We enumerate every visible descendant of
// Shell_TrayWnd, drop container/composition rows, take the icon-list rect and the tray
// rect, and pick the free gap immediately after the icon list; if that cannot hold a
// usable overlay we fall back to the widest other gap. If nothing fits we report
// "no space" — never overlap.
//
// The geometry module is pure (inputs: tray rect, obstacle rects, desired size, dpi
// scale, taskbar orientation) so it can be unit-tested without a real taskbar.

using System;
using System.Collections.Generic;

namespace NetScope.TaskbarHelper;

internal enum TaskbarEdge { Bottom, Top, Left, Right }

internal readonly record struct Box(int Left, int Top, int Right, int Bottom)
{
    public int Width => Right - Left;
    public int Height => Bottom - Top;
    public bool IsEmpty => Width <= 0 || Height <= 0;
    public override string ToString() => $"{Left},{Top},{Right},{Bottom}";
}

internal sealed record LayoutResult(
    bool Ok,
    Box Rect,
    string Reason,
    string Slot,      // which gap was used: after-tasklist|largest-gap|left-most-gap|right-most-gap|custom-gap
    string ReasonCode = "",   // no-space|too-thin|invalid-placement (empty on success)
    TaskbarPlacement Placement = default);

/// <summary>How to choose among the usable gaps. ratio/offset only apply to custom.</summary>
internal readonly record struct TaskbarPlacement(string Mode, double Ratio, int Offset)
{
    public static TaskbarPlacement Default => new("auto", 0.5, 0);
}

internal static class TaskbarGeometry
{
    // Smallest overlay we will try to place. The real overlay is ~300-900 DIP wide;
    // a 40 DIP sliver is the lower bound below which we call the gap "no space".
    public const int MinWidthDip = 40;
    public const int MinHeightDip = 20;

    // Gap kept between the overlay and its neighbours, measured in DIP (physical px
    // = GapDip * dpiScale). Never round the scale to an integer: at 150% that would
    // turn a 9px gap into 12px and silently reject valid slots.
    public const int GapDip = 6;

    /// <summary>
    /// Classify the taskbar edge from its monitor rect and its own rect.
    /// </summary>
    public static TaskbarEdge EdgeOf(Box monitor, Box tray)
    {
        // Taskbar is the strip touching one edge of the monitor.
        bool atBottom = tray.Bottom >= monitor.Bottom - 1;
        bool atTop = tray.Top <= monitor.Top + 1;
        bool atLeft = tray.Left <= monitor.Left + 1;
        bool atRight = tray.Right >= monitor.Right - 1;

        // Horizontal (bottom/top) taskbars are wide strips.
        bool horizontal = tray.Width >= tray.Height;
        if (horizontal) return atTop ? TaskbarEdge.Top : TaskbarEdge.Bottom;
        return atLeft ? TaskbarEdge.Left : TaskbarEdge.Right;
    }

    /// <summary>Coordinate along the taskbar's long axis (x for horizontal, y for vertical).</summary>
    private static int AxisStart(Box b, bool horizontal) => horizontal ? b.Left : b.Top;
    private static int AxisEnd(Box b, bool horizontal) => horizontal ? b.Right : b.Bottom;

    /// <summary>
    /// Find the best free slot in the taskbar band.
    /// obstacles: every visible obstacle rect inside the band that we must not cover
    ///            (task list, tray, start, search, ...). Container rows must NOT be passed.
    /// desiredWidth/desiredHeight: overlay size in physical px.
    /// dpiScale: 96-dpi-equivalent factor (GetDpiForWindow/96), kept as a double.
    /// </summary>
    /// <param name="anchor">optional rect of the application-icon list (MSTaskSwWClass);
    /// used to prefer the gap immediately to its trailing edge.</param>
    public static LayoutResult Compute(Box tray, IReadOnlyList<Box> obstacles, int desiredWidth, int desiredHeight, double dpiScale, TaskbarEdge edge, Box anchor = default,
        int minWidth = 0, int minHeight = 0, TaskbarPlacement? placement = null, int? absoluteTargetLeft = null, int? preferredGapAnchor = null)
    {
        if (tray.IsEmpty) return new LayoutResult(false, default, "taskbar rect is empty", "none", "invalid-placement");
        if (desiredWidth <= 0 || desiredHeight <= 0)
            return new LayoutResult(false, default, "desired size must be positive", "none", "invalid-placement");

        string mode = absoluteTargetLeft.HasValue ? "custom" : (placement?.Mode ?? "auto").Trim().ToLowerInvariant();
        if (mode.Length == 0) mode = "auto";
        if (mode != "auto" && mode != "left" && mode != "right" && mode != "custom")
            return new LayoutResult(false, default, "invalid placement mode: " + mode, "none", "invalid-placement");
        double ratio = placement?.Ratio ?? 0.5;
        if (!double.IsFinite(ratio)) ratio = 0.5;
        ratio = Math.Clamp(ratio, 0.0, 1.0);
        int offset = placement?.Offset ?? 0;

        bool horizontal = edge == TaskbarEdge.Bottom || edge == TaskbarEdge.Top;
        double s = double.IsFinite(dpiScale) && dpiScale > 0 ? dpiScale : 1.0;
        int gap = Math.Max(1, (int)Math.Round(GapDip * s));
        // v1.2: minWidth/minHeight are caller requirements (physical px) for ALL metrics.
        // When omitted, keep the old defaults (40 DIP lower bound / 1px so legacy callers
        // including the 200%-DPI height-clamp self-test behave exactly as before).
        int minW = minWidth > 0 ? minWidth : Math.Max(1, (int)Math.Round(MinWidthDip * s));
        int minH = minHeight > 0 ? minHeight : 1;

        int bandStart = AxisStart(tray, horizontal);
        int bandEnd = AxisEnd(tray, horizontal);
        int bandThickness = horizontal ? tray.Height : tray.Width;

        // A small Windows taskbar (40 DIP high) leaves only 28px after a 6-DIP margin on
        // both sides. Shrink the cross-axis margin first (down to 0) so the content's
        // minimum height always wins; only when the band is thinner than minHeight do we fail.
        if (bandThickness < minH)
            return new LayoutResult(false, default, $"taskbar too thin: {bandThickness}px < min height {minH}px", "none", "too-thin");
        int crossMargin = Math.Min(gap, (bandThickness - minH) / 2);
        int wantW = Math.Max(desiredWidth, minW);
        int wantH = Math.Max(desiredHeight, minH);
        int thickness = Math.Min(wantH, bandThickness - 2 * crossMargin);

        // Build occupied intervals along the long axis from the obstacles.
        var occupied = new List<(int a, int b)>();
        foreach (var o in obstacles)
        {
            if (o.IsEmpty) continue;
            int a = AxisStart(o, horizontal);
            int b = AxisEnd(o, horizontal);
            if (b <= bandStart || a >= bandEnd) continue;
            occupied.Add((Math.Max(a, bandStart), Math.Min(b, bandEnd)));
        }
        occupied.Sort((x, y) => x.a.CompareTo(y.a));

        // Merge overlapping/touching intervals.
        var merged = new List<(int a, int b)>();
        foreach (var (a, b) in occupied)
        {
            if (merged.Count > 0 && a <= merged[^1].b) merged[^1] = (merged[^1].a, Math.Max(merged[^1].b, b));
            else merged.Add((a, b));
        }

        // Free gaps between merged occupied intervals (clipped to the band).
        var gaps = new List<(int a, int b)>();
        int cursor = bandStart;
        foreach (var (a, b) in merged)
        {
            if (a > cursor) gaps.Add((cursor, a));
            if (b > cursor) cursor = b;
        }
        if (bandEnd > cursor) gaps.Add((cursor, bandEnd));

        int taskListEnd = -1;
        if (!anchor.IsEmpty) taskListEnd = AxisEnd(anchor, horizontal);

        var candidates = new List<(int a, int b, int lo, int hi)>();
        int widestRaw = 0;
        foreach (var g in gaps)
        {
            int raw = g.b - g.a;
            widestRaw = Math.Max(widestRaw, raw);
            // A narrow gap gives up its own margins first (down to 0) before we call it unusable.
            if (raw < minW) continue;
            int m = Math.Min(gap, (raw - minW) / 2);
            candidates.Add((g.a, g.b, g.a + m, g.b - m));
        }

        if (candidates.Count == 0)
        {
            return new LayoutResult(false, default,
                "no space: " + (gaps.Count == 0 ? "no free gap" : $"largest free gap {widestRaw}px < min {minW}px"),
                "none", "no-space");
        }

        int chosen = 0;
        string slot = "largest-gap";
        if (mode == "auto")
        {
            // Original heuristic kept: "after-tasklist" is preferred only when the whole
            // desired width fits; a narrow sliver beside a legacy window must not be used.
            int widest = 0;
            for (int i = 1; i < candidates.Count; i++)
                if (candidates[i].hi - candidates[i].lo > candidates[widest].hi - candidates[widest].lo) widest = i;
            chosen = widest;
            for (int i = 0; i < candidates.Count; i++)
            {
                if (candidates[i].a == taskListEnd && candidates[i].hi - candidates[i].lo >= wantW)
                { chosen = i; slot = "after-tasklist"; break; }
            }
        }
        else if (mode == "left") { chosen = 0; slot = "left-most-gap"; }
        else if (mode == "right") { chosen = candidates.Count - 1; slot = "right-most-gap"; }
        else // custom: keep the current drag gap when one was supplied; otherwise use the saved target.
        {
            if (preferredGapAnchor.HasValue)
            {
                int preferred = -1;
                for (int i = 0; i < candidates.Count; i++)
                {
                    var c = candidates[i];
                    if (preferredGapAnchor.Value >= c.lo && preferredGapAnchor.Value <= c.hi)
                    {
                        preferred = i;
                        break;
                    }
                }
                if (preferred < 0)
                    return new LayoutResult(false, default, "fixed taskbar anchor has no usable gap", "none", "no-space");
                chosen = preferred;
            }
            else
            {
                long span = Math.Max(0, bandEnd - bandStart - wantW);
                long target = absoluteTargetLeft.HasValue ? absoluteTargetLeft.Value : bandStart + (long)Math.Round(ratio * span) + offset;
                long bestDist = long.MaxValue;
                for (int i = 0; i < candidates.Count; i++)
                {
                    var c = candidates[i];
                    int used = Math.Min(wantW, c.hi - c.lo);
                    long maxLeft = c.hi - used;
                    long d = target < c.lo ? c.lo - target : (target > maxLeft ? target - maxLeft : 0);
                    if (d < bestDist) { bestDist = d; chosen = i; }
                }
            }
            slot = "custom-gap";
        }

        var cc = candidates[chosen];
        int usedW = Math.Min(wantW, cc.hi - cc.lo);
        int pos;
        if (mode == "right") pos = cc.hi - usedW;
        else if (mode == "custom")
        {
            long span = Math.Max(0, bandEnd - bandStart - wantW);
            long target = absoluteTargetLeft.HasValue ? absoluteTargetLeft.Value : bandStart + (long)Math.Round(ratio * span) + offset;
            long maxLeft = cc.hi - usedW;
            pos = (int)Math.Clamp(target, (long)cc.lo, maxLeft);
        }
        else pos = cc.lo;

        int finalW = usedW;
        int finalH = thickness;

        int crossStart, crossEnd;
        if (horizontal) { crossStart = tray.Top; crossEnd = tray.Bottom; }
        else { crossStart = tray.Left; crossEnd = tray.Right; }
        int crossLen = crossEnd - crossStart;
        int crossPos = crossStart + (crossLen - finalH) / 2;

        Box rect;
        if (horizontal) rect = new Box(pos, crossPos, pos + finalW, crossPos + finalH);
        else rect = new Box(crossPos, pos, crossPos + finalH, pos + finalW);

        TaskbarPlacement applied = new(mode, ratio, offset);
        if (absoluteTargetLeft.HasValue)
        {
            // For dragging: derive a reproducible custom placement from the ACTUAL left edge.
            long dragSpan = Math.Max(0, bandEnd - bandStart - wantW);
            double dragRatio = dragSpan > 0 ? Math.Clamp((double)(pos - bandStart) / dragSpan, 0.0, 1.0) : 0.0;
            int dragOffset = (pos - bandStart) - (int)Math.Round(dragRatio * dragSpan);
            applied = new TaskbarPlacement("custom", dragRatio, dragOffset);
        }
        return new LayoutResult(true, rect, "", slot, "", applied);
    }

    /// <summary>
    /// True when a visible window discovered while walking Shell_TrayWnd's descendants
    /// is a real obstacle. ReBarWindow32 is a full-band container around the task list:
    /// it must NOT be treated as an obstacle, but its children (MSTaskSwWClass etc.)
    /// are enumerated independently and DO become obstacles. Windows.UI.* composition
    /// bridges also span the whole band and are not layout obstacles. Top-level
    /// application windows never constrain taskbar layout, even when they overlap it.
    /// </summary>
    public static bool IsObstacleCandidate(string className, Box rect, Box tray, bool isTaskbarDescendant = true)
    {
        if (!isTaskbarDescendant) return false;
        if (rect.IsEmpty) return false;
        if (className.StartsWith("Windows.UI.", StringComparison.Ordinal)) return false;
        if (className == "ReBarWindow32") return false;
        // Any other window that covers essentially the whole band is a container/bridge.
        if (tray.Width > 0 && tray.Height > 0 &&
            rect.Width >= tray.Width * 98 / 100 && rect.Height >= tray.Height * 98 / 100) return false;
        return true;
    }
}
