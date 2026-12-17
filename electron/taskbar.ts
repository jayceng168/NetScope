import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/**
 * Windows 任务栏嵌入：把悬浮窗作为 Shell_TrayWnd 的子窗口，放到任务栏
 * 应用图标区的右侧（与任务栏图标同一层级），而不是永远置顶地浮在任务栏上方。
 * 通过 PowerShell + user32 的 SetParent/SetWindowPos 实现，不需要原生模块。
 */

const PS_BODY = String.raw`
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class NetScopeTaskbarEmbed {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr FindWindow(string cls, string title);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h, EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);
  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr SetParent(IntPtr h, IntPtr p);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] public static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] public static extern IntPtr SetWindowLongPtr(IntPtr h, int i, IntPtr v);
  [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr h);
  public struct RECT { public int L; public int T; public int R; public int B; }
  public static string Embed(long handle, int width, int height) {
    IntPtr hwnd = new IntPtr(handle);
    IntPtr tray = FindWindow("Shell_TrayWnd", null);
    if (tray == IntPtr.Zero) return "ERR no taskbar";
    RECT tr; GetWindowRect(tray, out tr);
    int ir = 0; int tl = 0;
    EnumChildWindows(tray, (child, l) => {
      StringBuilder sb = new StringBuilder(128); GetClassName(child, sb, 128);
      RECT r; GetWindowRect(child, out r); string c = sb.ToString();
      if ((c == "MSTaskSwWClass" || c == "MSTaskListWClass") && r.R > ir) ir = r.R;
      if (c == "TrayNotifyWnd") tl = r.L;
      return true;
    }, IntPtr.Zero);
    if (ir == 0) ir = tr.L + (tr.R - tr.L) * 60 / 100;
    if (tl == 0) tl = tr.R - 60;
    int x = ir + 8;
    int maxW = tl - x - 8;
    if (maxW < 160) return "ERR no space " + x + "," + maxW;
    int w = width > maxW ? maxW : width;
    int h = height > (tr.B - tr.T - 4) ? (tr.B - tr.T - 4) : height;
    int y = (tr.B - tr.T - h) / 2;
    long st = GetWindowLongPtr(hwnd, -16).ToInt64();
    SetWindowLongPtr(hwnd, -16, new IntPtr((st & ~0x80000000L) | 0x40000000L));
    SetParent(hwnd, tray);
    bool ok = SetWindowPos(hwnd, IntPtr.Zero, x, y, w, h, 0x0004 | 0x0010 | 0x0040);
    if (!ok) return "ERR setpos " + Marshal.GetLastWin32Error();
    // On some Windows builds the first SetWindowPos after SetParent is offset once more
    // by the taskbar window coordinate space. Correct it with the actual rect in a loop.
    RECT ar; GetWindowRect(hwnd, out ar);
    int wantTop = tr.T + y;
    int guard = 0;
    while (ar.T != wantTop && guard < 4) {
      y += wantTop - ar.T;
      ok = SetWindowPos(hwnd, IntPtr.Zero, x, y, w, h, 0x0004 | 0x0010 | 0x0040);
      GetWindowRect(hwnd, out ar);
      guard++;
    }
    return "OK " + x + "," + y + "," + w + "," + h + " parent=" + GetParent(hwnd).ToInt64();
  }
  public static string Detach(long handle) {
    IntPtr hwnd = new IntPtr(handle);
    SetParent(hwnd, IntPtr.Zero);
    long st = GetWindowLongPtr(hwnd, -16).ToInt64();
    SetWindowLongPtr(hwnd, -16, new IntPtr((st & ~0x40000000L) | 0x80000000L));
    return "OK";
  }
}
"@
`;

const TASKBAR_LOG = join(tmpdir(), 'netscope-taskbar-embed.log');
function bgLog(s: string): void {
  try {
    appendFileSync(TASKBAR_LOG, `[${new Date().toISOString()}] ${s}\n`);
  } catch {
    /* ignore */
  }
}

let scriptFile: string | null = null;

function ensureScript(): string {
  if (!scriptFile) {
    scriptFile = join(tmpdir(), 'netscope-taskbar-embed.ps1');
    writeFileSync(
      scriptFile,
      `param([long]$Handle, [int]$Width, [int]$Height, [string]$Action = 'embed')\n${PS_BODY}\nif ($Action -eq 'detach') { [NetScopeTaskbarEmbed]::Detach($Handle) } else { [NetScopeTaskbarEmbed]::Embed($Handle, $Width, $Height) }\n`,
      'utf8',
    );
  }
  return scriptFile;
}

function runPs(args: string[]): string {
  try {
    return execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ensureScript(), ...args],
      { encoding: 'utf8', timeout: 15000, windowsHide: true },
    ).trim();
  } catch (e) {
    const err = e as { message?: string; code?: string; signal?: string; status?: number; stdout?: string; stderr?: string };
    return `ERR ${err.message} code=${err.code} signal=${err.signal} status=${err.status} stdout=${String(err.stdout ?? '').slice(0, 120)} stderr=${String(err.stderr ?? '').slice(0, 200)}`;
  }
}

export function embedOverlayInTaskbar(handle: Buffer, width: number, height: number): { ok: boolean; message: string } {
  try {
    const hwnd = handle.readBigInt64LE(0).toString();
    const out = runPs(['-Handle', hwnd, '-Width', String(Math.round(width)), '-Height', String(Math.round(height))]);
    return { ok: out.startsWith('OK '), message: out };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

export function detachOverlayFromTaskbar(handle: Buffer): void {
  try {
    const hwnd = handle.readBigInt64LE(0).toString();
    runPs(['-Handle', hwnd, '-Action', 'detach']);
  } catch {
    /* ignore */
  }
}

/** 异步启动（不等待、不占用主进程事件循环）：用于主进程窗口创建时调用。 */
export function embedOverlayInTaskbarBackground(handle: Buffer, width: number, height: number): void {
  try {
    const hwnd = handle.readBigInt64LE(0).toString();
    bgLog(`spawn embed hwnd=${hwnd} w=${width} h=${height}`);
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ensureScript(), '-Handle', hwnd, '-Width', String(Math.round(width)), '-Height', String(Math.round(height))],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    child.on('error', (e) => bgLog(`spawn error: ${e.message}`));
    child.on('exit', (code, signal) => bgLog(`spawn exit code=${code} signal=${signal}`));
    child.stdout?.on('data', (d) => bgLog(`spawn stdout: ${String(d).trim()}`));
    child.stderr?.on('data', (d) => bgLog(`spawn stderr: ${String(d).trim()}`));
    child.unref();
  } catch {
    bgLog('spawn threw');
  }
}

export function detachOverlayFromTaskbarBackground(handle: Buffer): void {
  try {
    const hwnd = handle.readBigInt64LE(0).toString();
    bgLog(`spawn detach hwnd=${hwnd}`);
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ensureScript(), '-Handle', hwnd, '-Action', 'detach'],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    child.on('error', (e) => bgLog(`detach error: ${e.message}`));
    child.on('exit', (code, signal) => bgLog(`detach exit code=${code} signal=${signal}`));
    child.stdout?.on('data', (d) => bgLog(`detach stdout: ${String(d).trim()}`));
    child.stderr?.on('data', (d) => bgLog(`detach stderr: ${String(d).trim()}`));
    child.unref();
  } catch {
    bgLog('detach threw');
  }
}
