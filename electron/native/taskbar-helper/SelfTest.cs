// Self-test of the pure geometry: runs without any window (`taskbar-helper.exe --self-test`).
//
// Cases cover Windows 11 150% (the real machine), no-space, vertical taskbar,
// a small gap that is used with clamped width, 100%/200% DPI gap math, and the
// container-vs-obstacle classification that real ReBarWindow32 requires.

using System;
using System.Collections.Generic;

namespace NetScope.TaskbarHelper;

internal static class SelfTest
{
    private static int _fail;
    private static int _pass;

    private static void Check(string name, bool cond, string detail = "")
    {
        if (cond) { _pass++; Console.WriteLine($"PASS {name}"); }
        else { _fail++; Console.WriteLine($"FAIL {name} {detail}"); }
    }

    public static int Run()
    {
        // --- Case 1: Windows 11 default at 150% (this machine's 2560x1440 taskbar) ---
        var tray = new Box(0, 1392, 2560, 1440);
        var obs = new List<Box>
        {
            new(1081, 1392, 1126, 1440),   // Start
            new(1214, 1392, 1478, 1440),   // MSTaskSwWClass (icon list)
            new(2224, 1392, 2560, 1440),   // TrayNotifyWnd
            new(2248, 1392, 2344, 1440),   // syspager inside tray
            new(2344, 1392, 2380, 1440),   // input indicator
        };
        var r1 = TaskbarGeometry.Compute(tray, obs, 500, 34, 1.5, TaskbarEdge.Bottom, new Box(1214, 1392, 1478, 1440));
        Check("case1 ok", r1.Ok, r1.Reason);
        if (r1.Ok)
        {
            Check("case1 not overlapping task list", r1.Rect.Left >= 1478, r1.Rect.ToString());
            Check("case1 not overlapping tray", r1.Rect.Right <= 2224, r1.Rect.ToString());
            Check("case1 inside tray", r1.Rect.Top >= 1392 && r1.Rect.Bottom <= 1440, r1.Rect.ToString());
            Check("case1 width kept", r1.Rect.Width == 500, r1.Rect.Width.ToString());
            Check("case1 centered vertically", Math.Abs((r1.Rect.Top + r1.Rect.Bottom) / 2 - (1392 + 1440) / 2) <= 1);
            Check("case1 after tasklist slot", r1.Slot == "after-tasklist" && r1.Rect.Left == 1487, r1.Slot + " " + r1.Rect);
        }

        // --- Case 2: obstacles cover the whole band -> no space (honest) ---
        var obs2 = new List<Box>
        {
            new(0, 1392, 2224, 1440),   // task list spans everything up to tray
            new(2224, 1392, 2560, 1440),
        };
        var r2 = TaskbarGeometry.Compute(tray, obs2, 500, 34, 1.5, TaskbarEdge.Bottom, new Box(0, 1392, 2224, 1440));
        Check("case2 no space honest", !r2.Ok && r2.Reason.StartsWith("no space"), r2.Reason);

        // --- Case 3: left-edge vertical taskbar at 100%: 0..60 wide, 0..1440 tall ---
        var vtray = new Box(0, 0, 60, 1440);
        var vobs = new List<Box>
        {
            new(0, 0, 60, 60),     // start
            new(0, 60, 60, 300),   // icons
            new(0, 1360, 60, 1440), // tray
        };
        var r3 = TaskbarGeometry.Compute(vtray, vobs, 70, 34, 1.0, TaskbarEdge.Left, new Box(0, 60, 60, 300));
        Check("case3 vertical ok", r3.Ok, r3.Reason);
        if (r3.Ok)
        {
            Check("case3 within vertical band", r3.Rect.Left >= 0 && r3.Rect.Right <= 60 && r3.Rect.Top >= 300 && r3.Rect.Bottom <= 1360, r3.Rect.ToString());
            Check("case3 vertical orientation", r3.Rect.Height == 70 && r3.Rect.Width == 34, r3.Rect.ToString());
            Check("case3 gap after icons", r3.Rect.Top == 306, r3.Rect.ToString());
        }

        // --- Case 4: only a small gap (88px at 150%) fits -> clamp width, never overlap ---
        var obs4 = new List<Box>
        {
            new(0, 1392, 1000, 1440),     // left widget area reaches near start
            new(1081, 1392, 1126, 1440),  // start
            new(1214, 1392, 2560, 1440),  // giant list + tray up to edge
        };
        var r4 = TaskbarGeometry.Compute(tray, obs4, 500, 34, 1.5, TaskbarEdge.Bottom, new Box(1214, 1392, 2560, 1440));
        Check("case4 small gap used, clamped width", r4.Ok && r4.Rect.Width == 70, r4.ToString());
        Check("case4 not overlapping", r4.Ok && r4.Rect.Left == 1135 && r4.Rect.Right == 1205, r4.Ok ? r4.Rect.ToString() : r4.Reason);

        // --- Case 5: 100% dpi ---
        var tray100 = new Box(0, 1040, 1920, 1080);
        var obs5 = new List<Box>
        {
            new(700, 1040, 800, 1080),
            new(1700, 1040, 1920, 1080),
        };
        var r5 = TaskbarGeometry.Compute(tray100, obs5, 400, 30, 1.0, TaskbarEdge.Bottom);
        Check("case5 100% ok", r5.Ok, r5.Reason);
        if (r5.Ok)
        {
            Check("case5 gap = 6", r5.Rect.Left == 806, r5.Rect.Left.ToString());
            Check("case5 height fits", r5.Rect.Bottom <= 1080);
        }

        // --- Case 6: 200% dpi (gap 12) ---
        var r6 = TaskbarGeometry.Compute(tray100, obs5, 400, 30, 2.0, TaskbarEdge.Bottom);
        Check("case6 200% gap = 12", r6.Ok && r6.Rect.Left == 812, r6.Ok ? r6.Rect.Left.ToString() : r6.Reason);
        Check("case6 thickness clamped", r6.Ok && r6.Rect.Height == 16, r6.Ok ? r6.Rect.Height.ToString() : "");

        // --- Case 7: edge classification ---
        Check("edge bottom", TaskbarGeometry.EdgeOf(new Box(0, 0, 1000, 1000), new Box(0, 960, 1000, 1000)) == TaskbarEdge.Bottom);
        Check("edge top", TaskbarGeometry.EdgeOf(new Box(0, 0, 1000, 1000), new Box(0, 0, 1000, 40)) == TaskbarEdge.Top);
        Check("edge left", TaskbarGeometry.EdgeOf(new Box(0, 0, 1000, 1000), new Box(0, 0, 40, 1000)) == TaskbarEdge.Left);
        Check("edge right", TaskbarGeometry.EdgeOf(new Box(0, 0, 1000, 1000), new Box(960, 0, 1000, 1000)) == TaskbarEdge.Right);

        // --- Case 8: the anchor gap is preferred when it is usable even if another gap is wider ---
        var tray8 = new Box(0, 0, 2000, 48);
        var obs8 = new List<Box>
        {
            new(100, 0, 200, 48),      // anchor (icon list)
            new(500, 0, 1000, 48),
            new(1500, 0, 2000, 48),
        };
        var r8 = TaskbarGeometry.Compute(tray8, obs8, 100, 30, 1.0, TaskbarEdge.Bottom, new Box(100, 0, 200, 48));
        Check("case8 anchor gap preferred", r8.Ok && r8.Slot == "after-tasklist" && r8.Rect.Left == 206, r8.ToString());

        // --- Case 9: real Win11 container windows must not be obstacles ---
        var realTray = new Box(0, 2088, 3840, 2160);
        Check("case9 rebar is container not obstacle", !TaskbarGeometry.IsObstacleCandidate("ReBarWindow32", new Box(0, 2088, 3336, 2160), realTray));
        Check("case9 mstasksww is obstacle", TaskbarGeometry.IsObstacleCandidate("MSTaskSwWClass", new Box(1788, 2088, 2250, 2160), realTray));
        Check("case9 traynotify is obstacle", TaskbarGeometry.IsObstacleCandidate("TrayNotifyWnd", new Box(3336, 2088, 3840, 2160), realTray));
        Check("case9 composition bridge not obstacle", !TaskbarGeometry.IsObstacleCandidate("Windows.UI.Composition.DesktopWindowContentBridge", new Box(0, 2088, 3840, 2160), realTray));
        Check("case9 regular window is obstacle", TaskbarGeometry.IsObstacleCandidate("Button", new Box(3336, 2088, 3372, 2160), realTray));

        // --- Case 10: with the real Win11 obstacle rects a 630x51 slot exists after the task list ---
        var realObs = new List<Box>
        {
            new(1788, 2088, 2250, 2160),  // MSTaskSwWClass (visible task list)
            new(3336, 2088, 3840, 2160),  // TrayNotifyWnd
        };
        var r10 = TaskbarGeometry.Compute(realTray, realObs, 630, 51, 1.5, TaskbarEdge.Bottom, new Box(1788, 2088, 2250, 2160));
        Check("case10 real 150% slot ok", r10.Ok && r10.Rect.Left == 2259 && r10.Rect.Width == 630, r10.ToString());
        Check("case10 no overlap", r10.Ok && r10.Rect.Left >= 2250 && r10.Rect.Right <= 3336, r10.ToString());

        // --- Case 11: a real taskbar child occupies the after-tasklist gap. It must be an
        // obstacle, and the picker must use the complete free gap on the OTHER side (not shrink
        // the overlay into a 258px sliver beside the child). ---
        var obs11 = new List<Box>
        {
            new(1788, 2088, 2250, 2160),  // MSTaskSwWClass
            new(3258, 2088, 3840, 2160),  // TrayNotifyWnd
            new(2526, 2095, 3246, 2155),  // taskbar child panel, physical px
        };
        var r11 = TaskbarGeometry.Compute(realTray, obs11, 705, 48, 1.5, TaskbarEdge.Bottom, new Box(1788, 2088, 2250, 2160));
        Check("case11 taskbar child obstacle -> other-side complete gap",
            r11.Ok && r11.Rect.Width == 705 && r11.Rect.Right <= 1788 && r11.Slot != "after-tasklist", r11.ToString());
        Check("case11 no overlap with taskbar child or icons",
            r11.Ok && (r11.Rect.Right <= 2526 || r11.Rect.Left >= 3246) && r11.Rect.Left >= 0, r11.ToString());

        // --- Case 12: v1.2 placement modes: left / right pick the first / last usable gap ---
        var r12 = TaskbarGeometry.Compute(tray8, obs8, 100, 30, 1.0, TaskbarEdge.Bottom, new Box(100, 0, 200, 48),
            0, 0, new TaskbarPlacement("left", 0.5, 0));
        Check("case12 left mode uses left-most gap", r12.Ok && r12.Slot == "left-most-gap" && r12.Rect.Left == 6 && r12.Rect.Width == 88, r12.ToString());
        var r13 = TaskbarGeometry.Compute(tray8, obs8, 100, 30, 1.0, TaskbarEdge.Bottom, new Box(100, 0, 200, 48),
            0, 0, new TaskbarPlacement("right", 0.5, 0));
        Check("case13 right mode uses right-most gap", r13.Ok && r13.Slot == "right-most-gap" && r13.Rect.Left == 1394, r13.ToString());

        // --- Case 14: custom ratio is a ratio of the whole movable span; nearest legal gap clamps ---
        var r14a = TaskbarGeometry.Compute(tray8, obs8, 100, 30, 1.0, TaskbarEdge.Bottom, new Box(100, 0, 200, 48),
            0, 0, new TaskbarPlacement("custom", 0.0, 0));
        var r14b = TaskbarGeometry.Compute(tray8, obs8, 100, 30, 1.0, TaskbarEdge.Bottom, new Box(100, 0, 200, 48),
            0, 0, new TaskbarPlacement("custom", 1.0, 0));
        Check("case14 custom ratio 0 -> left span edge", r14a.Ok && r14a.Slot == "custom-gap" && r14a.Rect.Left == 6, r14a.ToString());
        Check("case14 custom ratio 1 -> right span edge", r14b.Ok && r14b.Rect.Left == 1394, r14b.ToString());
        var r14c = TaskbarGeometry.Compute(tray8, obs8, 100, 30, 1.0, TaskbarEdge.Bottom, new Box(100, 0, 200, 48),
            0, 0, new TaskbarPlacement("custom", 0.3, 0));
        Check("case14 custom target in obstacle clamps to nearest gap", r14c.Ok && r14c.Rect.Left == 394, r14c.ToString());
        var r14d = TaskbarGeometry.Compute(tray8, obs8, 100, 30, 1.0, TaskbarEdge.Bottom, new Box(100, 0, 200, 48),
            0, 0, new TaskbarPlacement("custom", 0.5, 200));
        Check("case14 custom offset shifts target", r14d.Ok && r14d.Rect.Left == 1150, r14d.ToString());
        var r14e = TaskbarGeometry.Compute(tray8, obs8, 100, 30, 1.0, TaskbarEdge.Bottom, new Box(100, 0, 200, 48),
            0, 0, new TaskbarPlacement("bogus", 0.5, 0));
        Check("case14 invalid placement mode is honest", !r14e.Ok && r14e.ReasonCode == "invalid-placement", r14e.Reason);

        // --- Case 15: minWidth is a requirement: widen first, else fail honestly (never hide) ---
        var r15 = TaskbarGeometry.Compute(tray, obs, 500, 34, 1.5, TaskbarEdge.Bottom, new Box(1214, 1392, 1478, 1440), 800, 0);
        Check("case15 minWidth widens chosen rect", r15.Ok && r15.Rect.Width == 800 && r15.Rect.Right <= 1081, r15.ToString());
        var r15b = TaskbarGeometry.Compute(tray, obs4, 500, 34, 1.5, TaskbarEdge.Bottom, new Box(1214, 1392, 2560, 1440), 100, 0);
        Check("case15 minWidth no space -> explicit no-space", !r15b.Ok && r15b.ReasonCode == "no-space", r15b.Reason);

        // --- Case 16: small 40-dip taskbar: cross margin adapts to 0.. so minHeight fits ---
        var r16 = TaskbarGeometry.Compute(tray100, obs5, 400, 30, 1.0, TaskbarEdge.Bottom, default, 0, 32);
        Check("case16 minHeight shrinks cross margin", r16.Ok && r16.Rect.Height == 32 && r16.Rect.Top == 1044, r16.ToString());
        var r16b = TaskbarGeometry.Compute(tray100, obs5, 400, 30, 1.0, TaskbarEdge.Bottom, default, 0, 41);
        Check("case16 too-thin -> explicit too-thin", !r16b.Ok && r16b.ReasonCode == "too-thin", r16b.Reason);
        var r16c = TaskbarGeometry.Compute(tray8, obs8, 100, 30, 1.0, TaskbarEdge.Bottom, new Box(100, 0, 200, 48), 100, 0,
            new TaskbarPlacement("left", 0.5, 0));
        Check("case16 narrow gap gives up its margin first", r16c.Ok && r16c.Rect.Left == 0 && r16c.Rect.Width == 100, r16c.ToString());

        // --- Case 17: drag absolute target + reproducible custom placement round-trip ---
        var r17 = TaskbarGeometry.Compute(tray8, obs8, 100, 30, 1.0, TaskbarEdge.Bottom, new Box(100, 0, 200, 48),
            0, 0, new TaskbarPlacement("custom", 0.5, 0), 300);
        Check("case17 drag absolute target preserved", r17.Ok && r17.Rect.Left == 300 && r17.Placement.Mode == "custom", r17.ToString());
        var r17b = TaskbarGeometry.Compute(tray8, obs8, 100, 30, 1.0, TaskbarEdge.Bottom, new Box(100, 0, 200, 48), 0, 0, r17.Placement);
        Check("case17 drag placement round-trips", r17b.Ok && r17b.Rect.Left == 300, r17b.ToString());

        // --- Case 18: a drag near the notification area stays in its original gap.
        // Without the preferred anchor the nearest-gap heuristic can teleport the
        // overlay to the other side of an obstacle as soon as the pointer crosses it.
        var r18 = TaskbarGeometry.Compute(tray8, obs8, 100, 30, 1.0, TaskbarEdge.Bottom, new Box(100, 0, 200, 48),
            0, 0, new TaskbarPlacement("custom", 0.5, 0), 1500, 394);
        Check("case18 custom drag keeps original gap", r18.Ok && r18.Rect.Left == 394, r18.ToString());

        // --- Case 19: source isolation. The same visible rect constrains layout only
        // when it belongs to a taskbar descendant, regardless of its window class.
        var crossingWindowRects = new[]
        {
            new Box(2526, 1900, 3246, 2088), // just above the taskbar
            new Box(2526, 2087, 3246, 2155), // overlaps the band by one pixel
            new Box(2526, 2095, 3246, 2155), // overlaps the preferred gap
            new Box(2100, 2095, 2820, 2155), // crosses the icon-list boundary
        };
        foreach (var externalRect in crossingWindowRects)
        {
            bool externalAccepted = TaskbarGeometry.IsObstacleCandidate("Chrome_WidgetWin_1", externalRect, realTray, isTaskbarDescendant: false);
            Check("case19 top-level application is not an obstacle " + externalRect, !externalAccepted);
            var filtered = new List<Box>(realObs);
            if (externalAccepted) filtered.Add(externalRect);
            var auto = TaskbarGeometry.Compute(realTray, filtered, 630, 51, 1.5, TaskbarEdge.Bottom, new Box(1788, 2088, 2250, 2160));
            Check("case19 external movement keeps auto slot " + externalRect, auto.Ok && auto.Rect == r10.Rect, auto.ToString());
            var customPlacement = new TaskbarPlacement("custom", 0.75, 0);
            var customBefore = TaskbarGeometry.Compute(realTray, realObs, 630, 51, 1.5, TaskbarEdge.Bottom, default, 0, 0, customPlacement);
            var customAfter = TaskbarGeometry.Compute(realTray, filtered, 630, 51, 1.5, TaskbarEdge.Bottom, default, 0, 0, customPlacement);
            Check("case19 external movement keeps custom slot " + externalRect,
                customBefore.Ok && customAfter.Ok && customAfter.Rect == customBefore.Rect, customAfter.ToString());
        }
        var taskbarPanel = crossingWindowRects[2];
        Check("case19 same rect is a real taskbar-child obstacle",
            TaskbarGeometry.IsObstacleCandidate("Chrome_WidgetWin_1", taskbarPanel, realTray, isTaskbarDescendant: true));
        Check("case19 task-list class cannot turn top-level app into obstacle",
            !TaskbarGeometry.IsObstacleCandidate("MSTaskSwWClass", taskbarPanel, realTray, isTaskbarDescendant: false));

        // --- Case 20: real taskbar button growth still changes a saved custom slot
        // and keeps the overlay outside the new button interval.
        var custom20 = new TaskbarPlacement("custom", 300.0 / 1900, 0);
        var before20 = TaskbarGeometry.Compute(tray8, obs8, 100, 30, 1.0, TaskbarEdge.Bottom, default, 0, 0, custom20);
        var grownButtons = new Box(100, 0, 350, 48);
        var changedChildren = new List<Box>(obs8);
        if (TaskbarGeometry.IsObstacleCandidate("MSTaskSwWClass", grownButtons, tray8, isTaskbarDescendant: true)) changedChildren[0] = grownButtons;
        var after20 = TaskbarGeometry.Compute(tray8, changedChildren, 100, 30, 1.0, TaskbarEdge.Bottom, default, 0, 0, custom20);
        Check("case20 custom slot reacts to real taskbar-button growth", before20.Ok && after20.Ok && after20.Rect != before20.Rect, after20.ToString());
        Check("case20 custom slot avoids grown taskbar buttons", after20.Ok && after20.Rect.Left >= grownButtons.Right && after20.Rect.Right <= 500, after20.ToString());

        // --- Case 21: when the selected drag gap disappears, do not teleport to
        // another candidate. The engine can retain the last verified embedded slot.
        var blockedDragGap = new List<Box>(obs8) { new(200, 0, 500, 48) };
        var blocked21 = TaskbarGeometry.Compute(tray8, blockedDragGap, 100, 30, 1.0, TaskbarEdge.Bottom, default,
            0, 0, new TaskbarPlacement("custom", 0.5, 0), 1500, 394);
        Check("case21 unavailable drag gap reports no-space without teleport", !blocked21.Ok && blocked21.ReasonCode == "no-space", blocked21.ToString());

        // --- Case 22: the shared drag reset clears stale pointer/anchor state so
        // it cannot constrain a later attachment.
        var dragRecord = new EmbedRecord
        {
            Dragging = true,
            DragGrabOffset = 25,
            DragStartPlacement = new TaskbarPlacement("right", 0.5, 0),
            DragTargetLeft = 1500,
            DragGapAnchor = 394,
        };
        dragRecord.ClearDragState();
        Check("case22 drag reset clears activity and transient coordinates",
            !dragRecord.Dragging && dragRecord.DragGrabOffset == 0 && !dragRecord.DragTargetLeft.HasValue && !dragRecord.DragGapAnchor.HasValue);
        Check("case22 drag reset clears cancel placement", dragRecord.DragStartPlacement == TaskbarPlacement.Default);

        Console.WriteLine($"\n{_pass} passed, {_fail} failed");
        return _fail == 0 ? 0 : 1;
    }
}
