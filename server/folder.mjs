// 作品保存文件夹与系统文件夹选择框：本地服务代选目录并直接写盘。
// 含 Windows 原生选择框脚本、选择进程互斥管理与保存文件流式写入。
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { existsSync, statSync, createWriteStream, unlinkSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { getSetting } from '../lib/settings.mjs';
import { json, SAVE_MAX_BYTES, sanitizeFilename } from './http.mjs';

export function saveFolderInfo() {
  const dir = getSetting('SAVE_DIR');
  if (!dir) return { supported: true, dir: '', name: '', exists: false };
  let exists = false;
  try {
    exists = path.isAbsolute(dir) && statSync(dir).isDirectory();
  } catch {}
  return { supported: true, dir, name: path.basename(dir) || dir, exists };
}

export function resolveSaveDir() {
  const dir = getSetting('SAVE_DIR');
  if (!dir) return { dir: '', error: '尚未指定保存文件夹' };
  try {
    if (!path.isAbsolute(dir)) return { dir: '', error: '保存文件夹路径配置无效' };
    if (!statSync(dir).isDirectory()) return { dir: '', error: '保存文件夹不存在' };
    return { dir, error: null };
  } catch {
    return { dir: '', error: '保存文件夹不存在或无法访问' };
  }
}

const PICKER_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public static class TatumFolderPicker {
  // 普通资源管理器视图显示文件；确认事件只返回当前目录，不把媒体文件当作输入。
  [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")] private class FileOpenDialog { }
  [ComImport, Guid("D57C7288-D4AD-4768-BE02-9D969532D960"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IFileOpenDialog {
    [PreserveSig] int Show(IntPtr owner);
    void SetFileTypes(uint count, IntPtr filters);
    void SetFileTypeIndex(uint index);
    void GetFileTypeIndex(out uint index);
    void Advise(IFileDialogEvents events, out uint cookie);
    void Unadvise(uint cookie);
    void SetOptions(uint options);
    void GetOptions(out uint options);
    void SetDefaultFolder(IShellItem folder);
    void SetFolder(IShellItem folder);
    void GetFolder(out IShellItem folder);
    void GetCurrentSelection(out IShellItem item);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
    void GetResult(out IShellItem item);
    void AddPlace(IShellItem item, uint location);
    void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string extension);
    void Close(int hr);
    void SetClientGuid(ref Guid guid);
    void ClearClientData();
    void SetFilter(IntPtr filter);
    void GetResults(out IntPtr items);
    void GetSelectedItems(out IntPtr items);
  }
  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IShellItem {
    void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
    void GetParent(out IShellItem parent);
    void GetDisplayName(uint kind, out IntPtr name);
    void GetAttributes(uint mask, out uint attributes);
    void Compare(IShellItem other, uint hint, out int order);
  }
  [ComImport, Guid("973510DB-7D7F-452B-8975-74A85828D354"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IFileDialogEvents {
    [PreserveSig] int OnFileOk(IFileOpenDialog dialog);
    [PreserveSig] int OnFolderChanging(IFileOpenDialog dialog, IShellItem folder);
    [PreserveSig] int OnFolderChange(IFileOpenDialog dialog);
    [PreserveSig] int OnSelectionChange(IFileOpenDialog dialog);
    [PreserveSig] int OnShareViolation(IFileOpenDialog dialog, IShellItem item, out uint response);
    [PreserveSig] int OnTypeChange(IFileOpenDialog dialog);
    [PreserveSig] int OnOverwrite(IFileOpenDialog dialog, IShellItem item, out uint response);
  }
  [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
  private class FolderEvents : IFileDialogEvents {
    public string SelectedPath = "";
    public int OnFileOk(IFileOpenDialog dialog) {
      IShellItem folder = null;
      IntPtr text = IntPtr.Zero;
      try {
        dialog.GetFolder(out folder);
        folder.GetDisplayName(0x80058000, out text);
        SelectedPath = Marshal.PtrToStringUni(text);
        dialog.Close(0);
      } finally {
        if (text != IntPtr.Zero) Marshal.FreeCoTaskMem(text);
        if (folder != null) Marshal.ReleaseComObject(folder);
      }
      return 1;
    }
    public int OnFolderChanging(IFileOpenDialog dialog, IShellItem folder) { return 0; }
    public int OnFolderChange(IFileOpenDialog dialog) { return 0; }
    public int OnSelectionChange(IFileOpenDialog dialog) { return 0; }
    public int OnShareViolation(IFileOpenDialog dialog, IShellItem item, out uint response) { response = 0; return 0; }
    public int OnTypeChange(IFileOpenDialog dialog) { return 0; }
    public int OnOverwrite(IFileOpenDialog dialog, IShellItem item, out uint response) { response = 0; return 0; }
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  private static extern void SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IShellItem item);
  private delegate bool EnumProc(IntPtr hwnd, IntPtr data);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr data);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder text, int max);
  [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hwnd, int cmd);
  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
  private static IntPtr BrowserOwner() {
    IntPtr foreground = GetForegroundWindow();
    var name = new StringBuilder(128);
    GetClassName(foreground, name, name.Capacity);
    var foregroundTitle = new StringBuilder(256);
    GetWindowText(foreground, foregroundTitle, foregroundTitle.Capacity);
    if ((name.ToString().Contains("Chrome_WidgetWin") || name.ToString() == "MozillaWindowClass") && foregroundTitle.ToString().IndexOf("Tatum", StringComparison.OrdinalIgnoreCase) >= 0) return foreground;
    IntPtr found = IntPtr.Zero;
    EnumWindows((hwnd, data) => {
      if (!IsWindowVisible(hwnd)) return true;
      var title = new StringBuilder(256);
      GetWindowText(hwnd, title, title.Capacity);
      if (title.ToString().IndexOf("Tatum", StringComparison.OrdinalIgnoreCase) >= 0) { found = hwnd; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static string Pick(string title, string initial) {
    Application.EnableVisualStyles();
    uint ownPid = (uint)System.Diagnostics.Process.GetCurrentProcess().Id;
    IntPtr shown = IntPtr.Zero;
    IntPtr owner = BrowserOwner();
    bool reportedReady = false;
    // 在 C# 的原生消息循环中管理窗口，不依赖 PowerShell 事件脚本块/离屏 owner。
    var dialog = (IFileOpenDialog)new FileOpenDialog();
    IShellItem initialItem = null;
    uint eventCookie = 0;
    var events = new FolderEvents();
    try {
      uint options;
      dialog.GetOptions(out options);
      dialog.SetOptions((options & ~0x20u & ~0x1000u) | 0x40 | 0x100 | 0x800); // 显示全部文件，允许确认当前目录
      dialog.SetTitle(title + "（可查看图片与视频，确认当前目录）");
      dialog.SetOkButtonLabel("选择此文件夹");
      dialog.SetFileNameLabel("当前目录");
      dialog.SetFileName("选择当前文件夹");
      dialog.Advise(events, out eventCookie);
      if (!String.IsNullOrEmpty(initial) && System.IO.Directory.Exists(initial)) {
        Guid iid = typeof(IShellItem).GUID;
        SHCreateItemFromParsingName(initial, IntPtr.Zero, ref iid, out initialItem);
        dialog.SetFolder(initialItem);
      }
      using (var timer = new Timer()) {
      timer.Interval = 150;
      timer.Tick += (sender, args) => {
        EnumWindows((hwnd, data) => {
          uint pid; GetWindowThreadProcessId(hwnd, out pid);
          if (pid != ownPid) return true;
          var name = new StringBuilder(64); GetClassName(hwnd, name, name.Capacity);
          if (name.ToString() != "#32770") return true;
          if (shown != hwnd) {
            shown = hwnd;
            ShowWindow(hwnd, 9);
            SetForegroundWindow(hwnd);
          }
          SetWindowPos(hwnd, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
          if (!reportedReady && IsWindowVisible(hwnd)) {
            reportedReady = true;
            Console.Error.WriteLine("TATUM_PICKER_READY");
            Console.Error.Flush();
          }
          return false;
        }, IntPtr.Zero);
      };
      timer.Start();
      // 归属浏览器窗口，使用系统的 owned dialog 行为而非强改 TOOLWINDOW 隐藏入口。
      int result = dialog.Show(owner);
      timer.Stop();
      if (result == unchecked((int)0x800704C7)) return "";
      if (result < 0) Marshal.ThrowExceptionForHR(result);
      return events.SelectedPath;
      }
    } finally {
      if (eventCookie != 0) dialog.Unadvise(eventCookie);
      if (initialItem != null) Marshal.ReleaseComObject(initialItem);
      Marshal.ReleaseComObject(dialog);
    }
  }
}
"@
$picked = [TatumFolderPicker]::Pick($env:TATUM_PICK_DESC, $env:TATUM_PICK_INITIAL)
if ($picked) { [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($picked))) }
[Console]::Out.Flush()
[Environment]::Exit(0)
`;
/** 当前正在显示的文件夹选择进程；新请求到来时先取消旧进程再打开新的，避免锁死 */
let activePicker = null;
// 手动应用路径后，忽略之前打开的输入目录选择框的结果。
let batchInputVersion = 0;

function spawnPicker(cmd, args, desc, initial) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let canceled = false;
    let child;
    // 极端情况下（例如快速双击）可能已有另一个选择进程刚启动，先取消它再启动新的
    if (activePicker) {
      try {
        activePicker.cancel();
      } catch {}
    }
    try {
      child = spawn(cmd, args, {
        windowsHide: true,
        env: { ...process.env, TATUM_PICK_DESC: desc || '选择文件夹', TATUM_PICK_INITIAL: initial || '' },
      });
    } catch (err) {
      reject(err);
      return;
    }
    let markClosed;
    const closed = new Promise((r) => {
      markClosed = r;
    });
    activePicker = {
      child,
      cancel() {
        canceled = true;
        try {
          child.kill();
        } catch {}
      },
      closed,
    };
    const startupTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (activePicker?.child === child) activePicker = null;
      try { child.kill(); } catch {}
      reject(new Error('系统选择窗口未能在 12 秒内显示，请再次点击选择文件夹'));
    }, 12000);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      clearTimeout(startupTimer);
      if (activePicker?.child === child) activePicker = null;
      try {
        child.kill();
      } catch {}
      reject(new Error('选择文件夹超时，请重试'));
    }, 5 * 60 * 1000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.includes('TATUM_PICKER_READY')) clearTimeout(startupTimer);
    });
    child.on('error', (err) => {
      if (activePicker?.child === child) activePicker = null;
      markClosed();
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(startupTimer);
      reject(err);
    });
    child.on('close', (code) => {
      if (activePicker?.child === child) activePicker = null;
      markClosed();
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(startupTimer);
      if (canceled) {
        resolve(''); // 被新的选择请求顶掉，按取消处理
        return;
      }
      if (code !== 0) {
        reject(new Error((stderr.trim() || `文件夹选择框异常退出（${code}）`).slice(0, 300)));
        return;
      }
      const b64 = stdout.trim();
      if (!b64) {
        resolve(''); // 用户取消
        return;
      }
      try {
        resolve(Buffer.from(b64, 'base64').toString('utf8'));
      } catch {
        resolve('');
      }
    });
  });
}

/** 取消可能还挂着的旧选择框进程，并等待其退出（最多 1 秒） */
export async function cancelActivePicker() {
  const picker = activePicker;
  if (!picker) return;
  picker.cancel();
  await Promise.race([picker.closed, new Promise((r) => setTimeout(r, 1000))]);
}

/** 手动应用路径后递增版本号，用于忽略之前打开的输入目录选择框结果 */
export function getBatchInputVersion() {
  return batchInputVersion;
}
export function bumpBatchInputVersion() {
  batchInputVersion++;
}

/** 直接调起 Windows 系统选择框；使用系统自带运行时，不隐藏对话框主窗口。 */
export async function pickFolderNative(desc = '选择文件夹', initial = '') {
  if (process.platform !== 'win32') {
    throw new Error('当前系统暂不支持由本地服务弹出文件夹选择框，请改用浏览器下载目录');
  }
  const encoded = Buffer.from(PICKER_SCRIPT, 'utf16le').toString('base64');
  const args = ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded];
  let lastErr = null;
  for (const cmd of [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), 'powershell.exe']) {
    try {
      return await spawnPicker(cmd, args, desc, initial);
    } catch (err) {
      lastErr = err;
      if (err?.code !== 'ENOENT') break;
    }
  }
  throw lastErr || new Error('无法调起系统文件夹选择框');
}

/** 同名文件不覆盖：依次尝试 name、name-2、name-3… */
export function uniqueSaveName(dir, filename) {
  const dot = filename.lastIndexOf('.');
  const ext = dot > 0 ? filename.slice(dot) : '';
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  for (let i = 1; i < 10000; i++) {
    const candidate = i === 1 ? filename : `${stem}-${i}${ext}`;
    if (!existsSync(path.join(dir, candidate))) return candidate;
  }
  throw new Error('同名文件过多，无法生成新文件名');
}

export async function handleSaveFile(req, res) {
  const { dir, error } = resolveSaveDir();
  if (!dir) {
    json(res, 409, { error: error || '尚未指定保存文件夹', code: 'DIR_MISSING' });
    return;
  }
  let finalName;
  let target;
  try {
    finalName = uniqueSaveName(dir, sanitizeFilename(req.headers['x-tatum-file-name'] || ''));
    target = path.join(dir, finalName);
  } catch (err) {
    json(res, 500, { error: err?.message || '生成文件名失败', code: 'WRITE_FAILED' });
    return;
  }

  let stream;
  try {
    stream = createWriteStream(target, { flags: 'wx' });
  } catch (err) {
    json(res, 403, { error: `无法写入保存文件夹：${err?.message || '未知错误'}`, code: 'DIR_NOT_WRITABLE' });
    return;
  }

  try {
    // 边收边写，避免把大图/视频整个缓存在内存里
    await pipeline(
      req,
      async function* limitSize(source) {
        let size = 0;
        for await (const chunk of source) {
          size += chunk.length;
          if (size > SAVE_MAX_BYTES) {
            const err = new Error(`文件超过 ${Math.round(SAVE_MAX_BYTES / 1024 / 1024)}MB 上限`);
            err.code = 'TOO_LARGE';
            throw err;
          }
          yield chunk;
        }
      },
      stream
    );
  } catch (err) {
    try {
      unlinkSync(target);
    } catch {}
    if (res.writableEnded || res.destroyed) return;
    try {
      if (err?.code === 'TOO_LARGE') json(res, 413, { error: err.message });
      else if (err?.code === 'EEXIST') json(res, 409, { error: '同名文件已存在，请重试' });
      else if (err?.code === 'EACCES' || err?.code === 'EPERM' || err?.code === 'EROFS')
        json(res, 403, { error: '保存文件夹没有写入权限', code: 'DIR_NOT_WRITABLE' });
      else if (err?.code === 'ENOENT') json(res, 409, { error: '保存文件夹不存在', code: 'DIR_MISSING' });
      else json(res, 500, { error: `写入文件失败：${err?.message || '未知错误'}`, code: 'WRITE_FAILED' });
    } catch {}
    return;
  }

  json(res, 200, { ok: true, name: finalName, dir });
}
