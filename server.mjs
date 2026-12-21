import http from 'node:http';
import path from 'node:path';
import { opendir, readFile, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { existsSync, statSync, createWriteStream, unlinkSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { randomUUID, randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { loadEnv } from './lib/env.mjs';
import { initSettings, saveSetting, settingsView, getSetting, PROVIDER_FIELDS, IMAGE_QUALITIES, getVideoResolution } from './lib/settings.mjs';
import { STYLES, STYLE_IDS } from './lib/styles.mjs';
import { initSkills, listSkills, normalizeSkillId, buildImagePrompt, createSkill, deleteSkill } from './lib/skills.mjs';
import { getImageProvider, getVideoProvider, findProvider, providerStatus } from './providers/index.mjs';
import { dimsFromDataUrl } from './lib/media.mjs';
import { resizeItemToExact } from './lib/resize.mjs';
import { createVideoEditor } from './lib/video.mjs';
import {
  initBatch,
  getBatchStatus,
  getBatchImage,
  setBatchDir,
  setBatchOptions,
  startBatch,
  pauseBatch,
  resumeBatch,
  retryFailed,
  resetBatch,
} from './lib/batch.mjs';

// 开发/直接运行 Node 时以源码目录为根；打包成 exe（SEA）后以可执行文件所在目录为根。
// 打包构建会通过 esbuild define 注入 __TATUM_PACKAGED__ = true。
const PACKAGED = typeof __TATUM_PACKAGED__ !== 'undefined' && __TATUM_PACKAGED__;
const ROOT = process.env.TATUM_ROOT || (PACKAGED ? path.dirname(process.execPath) : path.dirname(fileURLToPath(import.meta.url)));
loadEnv(ROOT);
initSettings(ROOT);
initSkills(ROOT);
initBatch(ROOT, { getProvider: getImageProvider });
const videoEditor = createVideoEditor(ROOT);

const PORT = Number(process.env.PORT || 5173);
// 前端构建产物目录（vite build 输出）：服务端只托管 dist，不再直接托管 public 源码
const DIST_DIR = path.join(ROOT, 'dist');
const MAX_REF_IMAGES = 10; // 参考图数量硬上限，具体以服务商能力为准
// 原始参考图每张上限 25MB，按 base64 开销与 JSON 余量限定请求大小。
const MAX_BODY = Math.ceil(MAX_REF_IMAGES * 25 * 1024 * 1024 * 4 / 3) + 2 * 1024 * 1024;
const MAX_IMAGE_COUNT = 10; // 单次生成数量上限
const SAVE_MAX_BYTES = 512 * 1024 * 1024; // 服务端代写保存文件夹时单个文件上限
const LOCAL_HEADER = 'x-tatum-local';
// 'source' = 跟随参考图原始尺寸，'custom' = 自定义宽高，其余为固定比例
const RATIO_IDS = ['1:1', '4:3', '3:4', '16:9', '9:16', '21:9', '3:2', '2:3', 'source', 'custom'];
const SIZE_MIN = 64;
const SIZE_MAX = 8192;
const SEED_MAX = 2147483647; // 与方舟 seed 取值上限一致（0 ~ 2^31-1）
const SEED_SPAN = SEED_MAX + 1;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** @type {Map<string, {status:string, stage:string, progress:number, items:any[], error:string|null, createdAt:number, params:any}>} */
const tasks = new Map();

function json(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体过大，请压缩参考图后重试'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function normalize(params = {}) {
  const refImages = Array.isArray(params.refImages)
    ? params.refImages
        .filter((item) => typeof item === 'string' && item.startsWith('data:'))
        .slice(0, MAX_REF_IMAGES)
    : [];
  const ratio = String(params.ratio || '1:1');
  // 前端上传前会压缩参考图，这里保留用户原始像素尺寸（与 refImages 同序）
  const refSizes = refImages.map((ref, i) => {
    const raw = Array.isArray(params.refSizes) ? params.refSizes[i] : null;
    const width = Math.round(Number(raw?.width) || 0);
    const height = Math.round(Number(raw?.height) || 0);
    if (width > 0 && height > 0 && width <= 12000 && height <= 12000) return { width, height };
    return dimsFromDataUrl(ref);
  });
  const width = Math.round(Number(params.size?.width) || 0);
  const height = Math.round(Number(params.size?.height) || 0);
  const size =
    width >= SIZE_MIN && width <= SIZE_MAX && height >= SIZE_MIN && height <= SIZE_MAX
      ? { width, height }
      : null;
  return {
    prompt: String(params.prompt || '').slice(0, 4000),
    negativePrompt: String(params.negativePrompt || '').slice(0, 2000),
    ratio: RATIO_IDS.includes(ratio) ? ratio : '1:1',
    size,
    count: Math.max(1, Math.min(MAX_IMAGE_COUNT, Number(params.count) || 1)),
    seed: (() => {
      const digits = String(params.seed ?? '').replace(/[^\d]/g, '').slice(0, 12);
      return digits ? String(Math.min(Number(digits), SEED_MAX)) : '';
    })(),
    style: STYLE_IDS.includes(params.style) ? params.style : 'none',
    // 提示词 Skill：只接受 skills/ 目录里已加载的 id；skillStyle 为系列统一用的风格锁定文本
    skill: normalizeSkillId(params.skill),
    skillStyle: String(params.skillStyle || '')
      .trim()
      .slice(0, 500),
    refImages,
    refSizes,
    // 逐张处理：每张参考图单独调用一次模型，各自出图（可各自保持原尺寸）
    perRef: Boolean(params.perRef) && refImages.length > 1,
    strength: Math.max(0.1, Math.min(1, Number(params.strength) || 0.65)),
    resolution: String(params.resolution || getVideoResolution()).toLowerCase(),
    // 视频时长：这里只做整数与宽松范围校验，具体范围由服务商按当前模型决定（见 runTask）
    duration: Math.max(1, Math.min(60, Math.round(Number(params.duration) || 5))),
    firstFrame: typeof params.firstFrame === 'string' && params.firstFrame.startsWith('data:') ? params.firstFrame : '',
  };
}

/* ============================================================
   作品保存文件夹：由本地服务弹出系统选择框并直接写盘，
   绕开浏览器 File System Access 的授权确认弹窗。
   仅接受本机回环请求 + 自定义请求头，防止跨站页面或局域网设备调用。
   ============================================================ */

function isLocalAppRequest(req) {
  const addr = String(req.socket?.remoteAddress || '');
  const loopback = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
  return loopback && req.headers[LOCAL_HEADER] === '1';
}

function saveFolderInfo() {
  const dir = getSetting('SAVE_DIR');
  if (!dir) return { supported: true, dir: '', name: '', exists: false };
  let exists = false;
  try {
    exists = path.isAbsolute(dir) && statSync(dir).isDirectory();
  } catch {}
  return { supported: true, dir, name: path.basename(dir) || dir, exists };
}

function resolveSaveDir() {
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
async function cancelActivePicker() {
  const picker = activePicker;
  if (!picker) return;
  picker.cancel();
  await Promise.race([picker.closed, new Promise((r) => setTimeout(r, 1000))]);
}

/** 直接调起 Windows 系统选择框；使用系统自带运行时，不隐藏对话框主窗口。 */
async function pickFolderNative(desc = '选择文件夹', initial = '') {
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

function sanitizeFilename(raw) {
  let name = String(raw || '');
  try {
    name = decodeURIComponent(name);
  } catch {}
  name = path
    .basename(name)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .trim();
  if (!name || name === '.' || name === '..') name = `tatum-${Date.now()}.png`;
  return name.slice(0, 180);
}

/** 同名文件不覆盖：依次尝试 name、name-2、name-3… */
function uniqueSaveName(dir, filename) {
  const dot = filename.lastIndexOf('.');
  const ext = dot > 0 ? filename.slice(dot) : '';
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  for (let i = 1; i < 10000; i++) {
    const candidate = i === 1 ? filename : `${stem}-${i}${ext}`;
    if (!existsSync(path.join(dir, candidate))) return candidate;
  }
  throw new Error('同名文件过多，无法生成新文件名');
}

async function handleSaveFile(req, res) {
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

/** 设置接口返回的完整配置快照：含当前图片/视频模型选用的服务商 */
function settingsPayload() {
  const image = getImageProvider();
  const video = getVideoProvider();
  return {
    ...settingsView(),
    imageProvider: image.id,
    videoProvider: video.id,
    providers: providerStatus(),
  };
}

/**
 * 设置接口的写入校验：只动白名单字段，地址必须是 http(s)。
 * payload: { image:{provider,model,quality}, video:{provider,model,resolution}, providers:{ark:{apiKey,baseUrl}}, clearKeys:[id] }
 * 同一服务商的密钥与接口地址在图片、视频之间共用，只保存一份。
 */
function persistSettings(payload = {}) {
  const patch = {};

  const takeMode = (block, mode) => {
    if (!block || typeof block !== 'object') return;
    const pid = String(block.provider || '').trim().toLowerCase();
    const provider = findProvider(pid);
    if (!provider) throw new Error(`未知服务商：${pid || '空'}`);
    if (!provider.supports?.[mode]) {
      throw new Error(`${provider.label} 不支持${mode === 'image' ? '图片' : '视频'}生成`);
    }
    patch[mode === 'image' ? 'IMAGE_PROVIDER' : 'VIDEO_PROVIDER'] = pid;
    const fields = PROVIDER_FIELDS[pid];
    const modelField = fields?.[mode === 'image' ? 'imageModel' : 'videoModel'];
    if (!modelField) throw new Error(`${provider.label} 暂不支持配置${mode === 'image' ? '图片' : '视频'}模型 ID`);
    const model = typeof block.model === 'string' ? block.model.trim() : '';
    if (model) patch[modelField] = model;
    if (mode === 'image' && block.quality !== undefined) {
      const quality = String(block.quality).trim().toLowerCase();
      if (!IMAGE_QUALITIES.includes(quality)) throw new Error('图片质量需选择自动、低、中或高');
      if (!fields.imageQuality) throw new Error('当前服务商不支持配置图片质量');
      patch[fields.imageQuality] = quality;
    }
    if (mode === 'video' && block.resolution !== undefined) {
      const resolution = String(block.resolution).trim().toLowerCase();
      const supported = videoResolutionsList(provider, model || getSetting(fields.videoModel));
      if (!supported.includes(resolution)) throw new Error('当前视频模型不支持所选分辨率');
      if (!fields.videoResolution) throw new Error('当前服务商不支持配置视频分辨率');
      patch[fields.videoResolution] = resolution;
    }
  };

  takeMode(payload.image, 'image');
  takeMode(payload.video, 'video');

  const providers = payload.providers && typeof payload.providers === 'object' ? payload.providers : {};
  for (const [pid, block] of Object.entries(providers)) {
    const fields = PROVIDER_FIELDS[pid];
    if (!fields || !block || typeof block !== 'object') continue;
    if (typeof block.apiKey === 'string' && block.apiKey.trim()) patch[fields.key] = block.apiKey.trim();
    if (typeof block.baseUrl === 'string') {
      const baseUrl = block.baseUrl.trim();
      if (baseUrl && !/^https?:\/\//i.test(baseUrl)) throw new Error('接口地址需以 http:// 或 https:// 开头');
      patch[fields.baseUrl] = baseUrl;
    }
  }

  for (const pid of Array.isArray(payload.clearKeys) ? payload.clearKeys : []) {
    const fields = PROVIDER_FIELDS[pid];
    if (fields) patch[fields.key] = '';
  }

  if (!Object.keys(patch).length) throw new Error('没有可保存的配置');
  saveSetting(patch);
  return settingsPayload();
}

/**
 * 解析本次请求的基准种子：用户填了就用填的，留空则现场随机生成一个具体数字。
 * 生成数量 > 1 时按基准种子顺延（seed + 偏移），每张作品各自记录实际使用的种子。
 */
function seedBase(explicit) {
  const digits = String(explicit ?? '').replace(/[^\d]/g, '');
  if (digits) return Math.min(Number(digits), SEED_MAX);
  return randomInt(1, SEED_SPAN);
}

/** 服务商声明的视频时长范围（可导出 videoDuration 函数或对象）；未声明时不限制，交由服务商自行校验 */
function videoDurationRange(provider) {
  let raw = null;
  try {
    raw = typeof provider?.videoDuration === 'function' ? provider.videoDuration() : provider?.videoDuration;
  } catch {}
  const min = Math.max(1, Math.round(Number(raw?.min) || 1));
  const max = Math.max(min, Math.round(Number(raw?.max) || 60));
  return { min, max };
}

/** 服务商声明的视频分辨率档位（可导出 videoResolutions 函数或数组）；未声明时按 480p/720p/1080p */
function videoResolutionsList(provider, model) {
  let raw = null;
  try {
    raw = typeof provider?.videoResolutions === 'function' ? provider.videoResolutions(model) : provider?.videoResolutions;
  } catch {}
  const list = Array.isArray(raw) ? raw.map((r) => String(r).toLowerCase()).filter(Boolean) : [];
  const uniq = [...new Set(list)];
  return uniq.length ? uniq : ['480p', '720p', '1080p'];
}

/** 把一次请求拆成若干「一次模型调用」：合并参考 or 逐张处理 */
function planImageJobs(params) {
  const refs = params.refImages || [];
  if (params.perRef && refs.length > 1) {
    return refs.map((ref, index) => ({ refImages: [ref], refIndex: index, ratio: params.ratio, count: 1 }));
  }
  return [{ refImages: refs, refIndex: 0, ratio: params.ratio, count: params.count }];
}

async function runImages(params, provider, report) {
  const jobs = planImageJobs(params);
  const total = jobs.length;
  const collected = [];
  const baseSeed = seedBase(params.seed);
  const seedAt = (offset) => (baseSeed + offset) % SEED_SPAN;

  for (let i = 0; i < total; i++) {
    const job = jobs[i];
    let ratio = job.ratio;
    let sourceSize = null;
    // 用户请求的成品像素尺寸：服务商按自身规则出图后，统一收敛到这个尺寸
    let targetSize = null;

    if (ratio === 'source') {
      // 原图尺寸：优先用前端上传时的真实像素尺寸，其余情况解析参考图头部
      sourceSize = params.refSizes?.[job.refIndex] || dimsFromDataUrl(job.refImages[0]);
      if (sourceSize) targetSize = sourceSize;
      else ratio = '1:1';
    } else if (ratio === 'custom' && params.size) {
      // 自定义宽高：交给服务商做范围/档位适配（mock 精确保留、ark 对齐 512–4096、openai 取最近档）
      sourceSize = params.size;
      targetSize = params.size;
    }

    const prefix = total > 1 ? `第 ${i + 1}/${total} 张 · ` : '';
    const progress = (stage, pct) => {
      const inner = Math.max(0, Math.min(100, Number(pct) || 0));
      report(`${prefix}${stage}`, ((i + inner / 100) / total) * 100);
    };

    // 本次调用从当前已收集数量对应的种子开始，服务商内部多张按 +1 顺延
    const offset = collected.length;
    const rawItems = await provider.images(
      {
        prompt: buildImagePrompt({
          prompt: params.prompt,
          style: params.style,
          skill: params.skill,
          skillStyle: params.skillStyle,
          negativePrompt: params.negativePrompt,
          ratio: ratio === 'source' ? 'source' : ratio,
          size: sourceSize,
          // 逐张处理：本次调用只带 1 张参考图，提示词要限定为单张单主体出图
          singleRef: total > 1,
        }),
        negativePrompt: params.negativePrompt,
        ratio: ratio === 'source' ? '1:1' : ratio,
        sourceSize,
        preserveSource: ratio === 'source' && job.refImages.length === 1,
        count: job.count,
        seed: String(seedAt(offset)),
        refImages: job.refImages,
        strength: params.strength,
      },
      progress
    );

    // 服务商可能受固定档位 / 最小边长限制（如 OpenAI 三档、方舟单边 512 起），
    // 生成后统一缩放裁切到用户请求的像素尺寸，保证成品与参数一致。
    const items = targetSize
      ? await Promise.all(rawItems.map((item) => resizeItemToExact(item, targetSize)))
      : rawItems;

    // 不支持种子的服务商（如 OpenAI）不会返回 seed，这里补上本次生成的记录值
    items.forEach((item, k) => {
      const hasSeed = item.seed !== undefined && item.seed !== null && item.seed !== '';
      const withSeed = { ...item, seed: hasSeed ? item.seed : seedAt(offset + k) };
      collected.push(total > 1 ? { ...withSeed, refIndex: i } : withSeed);
    });
  }

  return collected;
}

async function runTask(task, provider) {
  const params = task.params;
  const report = (stage, progress) => {
    task.stage = stage;
    task.progress = Math.max(0, Math.min(100, Math.round(progress)));
  };

  try {
    task.status = 'running';
    if (task.kind === 'image2video' || task.kind === 'text2video') {
      const videoSeed = seedBase(params.seed);
      // 时长按当前视频模型支持的范围归整（如 Seedance 2.0 为 4–15 秒）
      const durRange = videoDurationRange(provider);
      const duration = Math.max(durRange.min, Math.min(durRange.max, params.duration));
      const resList = videoResolutionsList(provider);
      const wantedRes = String(params.resolution || '').toLowerCase();
      const resolution = resList.includes(wantedRes) ? wantedRes : resList.includes('720p') ? '720p' : resList[0];
      const item = await provider.video(
        {
          prompt: params.prompt,
          ratio: params.ratio === 'source' || params.ratio === 'custom' ? '16:9' : params.ratio,
          resolution,
          duration,
          // 文生视频不接收首帧图，只有图生视频才透传
          firstFrame: task.kind === 'image2video' ? params.firstFrame || params.refImages[0] || '' : '',
          seed: String(videoSeed),
        },
        report
      );
      const hasSeed = item.seed !== undefined && item.seed !== null && item.seed !== '';
      task.items = [{ ...item, seed: hasSeed ? item.seed : videoSeed }];
    } else {
      task.items = await runImages(params, provider, report);
    }
    task.progress = 100;
    task.status = 'succeeded';
  } catch (err) {
    task.status = 'failed';
    task.error = err?.message || String(err);
    console.error('[task failed]', task.error);
  } finally {
    task.finishedAt = Date.now();
  }
}

const NOT_BUILT_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>Tatum · 前端尚未构建</title>
<style>body{font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;background:#f5f6fa;color:#232733;margin:0;padding:48px 20px;line-height:1.7}
main{max-width:640px;margin:0 auto;background:#fff;border:1px solid #e3e6ef;border-radius:14px;padding:28px 32px}
code{background:#eef0f6;border-radius:6px;padding:2px 7px;font-size:13px}li{margin:6px 0}</style></head>
<body><main><h2>Tatum 前端尚未构建</h2>
<p>当前服务端托管的是 <code>dist/</code> 下的构建产物，但还没有找到 <code>dist/index.html</code>。</p>
<ul>
  <li>生产运行：先在项目目录执行 <code>npm install</code>（首次）和 <code>npm run build</code>，再重启 <code>npm start</code>。</li>
  <li>开发调试：直接执行 <code>npm run dev</code>，打开 <code>http://localhost:5173</code>（Vite 提供页面并把 /api 代理到本服务）。</li>
</ul></main></body></html>`;

// 页面干净地址：/batch → batch.html；旧的 .html 地址重定向到干净地址
const CLEAN_PAGES = { '/batch': 'batch.html', '/video': 'video.html', '/image': 'image.html' };
const CLEAN_REDIRECTS = { '/batch.html': '/batch', '/index.html': '/', '/video.html': '/video', '/video/': '/video', '/image.html': '/image', '/image/': '/image' };

async function serveStatic(req, res, pathname, search) {
  if (!existsSync(path.join(DIST_DIR, 'index.html'))) {
    res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(NOT_BUILT_HTML);
    return;
  }
  const redirect = CLEAN_REDIRECTS[pathname];
  if (redirect) {
    res.writeHead(301, { Location: redirect + (search || '') });
    res.end();
    return;
  }
  let route = pathname;
  if (route === '/batch/') {
    // 带尾斜杠会改变相对资源解析路径，统一跳到 /batch
    res.writeHead(301, { Location: '/batch' + (search || '') });
    res.end();
    return;
  }
  let relative = 'index.html';
  if (route !== '/') {
    try {
      relative = CLEAN_PAGES[route] || decodeURIComponent(route.replace(/^\/+/, ''));
    } catch {
      json(res, 400, { error: '路径格式错误' });
      return;
    }
  }
  const target = path.join(DIST_DIR, relative);
  const rel = path.relative(DIST_DIR, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    json(res, 403, { error: '禁止访问' });
    return;
  }
  try {
    const info = await stat(target);
    if (!info.isFile()) throw new Error('not a file');
    const data = await readFile(target);
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': data.length,
      // 带哈希的构建资源可长缓存；HTML 始终取最新
      'Cache-Control': relative.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    res.end(data);
  } catch {
    json(res, 404, { error: '页面不存在' });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  try {
    if (pathname.startsWith('/api/video/')) {
      const mediaMatch = /^\/api\/video\/assets\/([a-f0-9-]{36})\/(media|download)$/.exec(pathname);
      // Media elements cannot set custom headers. Only expose registered opaque IDs on loopback.
      const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
      if (!loopback || (!mediaMatch && !isLocalAppRequest(req)) || req.headers['sec-fetch-site'] === 'cross-site') {
        json(res, 403, { error: '请从本机 Tatum 页面访问视频编辑器' }); return;
      }
      try {
        if (mediaMatch && ['GET', 'HEAD'].includes(req.method)) {
          await videoEditor.media(req, res, mediaMatch[1], mediaMatch[2] === 'download'); return;
        }
        if (pathname === '/api/video/capabilities' && req.method === 'GET') { json(res, 200, videoEditor.capabilities()); return; }
        if (pathname === '/api/video/assets' && req.method === 'GET') { json(res, 200, { assets: await videoEditor.list() }); return; }
        if (pathname === '/api/video/assets' && req.method === 'POST') {
          const name = decodeURIComponent(String(req.headers['x-tatum-filename'] || '素材'));
          json(res, 201, await videoEditor.upload(req, name)); return;
        }
        if (pathname === '/api/video/exports' && req.method === 'POST') {
          json(res, 202, await videoEditor.start(JSON.parse(await readBody(req, 256 * 1024)))); return;
        }
        const jobMatch = /^\/api\/video\/exports\/([a-f0-9-]{36})$/.exec(pathname);
        if (jobMatch && req.method === 'GET') { json(res, 200, videoEditor.view(jobMatch[1])); return; }
        if (jobMatch && req.method === 'DELETE') { json(res, 200, videoEditor.cancel(jobMatch[1])); return; }
        json(res, 404, { error: '视频接口不存在' });
      } catch (err) {
        if (!res.headersSent && !res.destroyed) json(res, 400, { error: err.code === 'ENOENT' ? '素材不存在或视频引擎未安装，请检查安装包' : err.message });
      }
      return;
    }
    if (pathname === '/api/config' && req.method === 'GET') {
      const image = getImageProvider();
      const video = getVideoProvider();
      const imageModel = PROVIDER_FIELDS[image.id]?.imageModel ? getSetting(PROVIDER_FIELDS[image.id].imageModel) : '';
      const videoModel = PROVIDER_FIELDS[video.id]?.videoModel ? getSetting(PROVIDER_FIELDS[video.id].videoModel) : '';
      const imageConfigured = image.id === 'mock' ? true : Boolean(image.imageLive?.() ?? image.live());
      const videoConfigured = video.id === 'mock' ? true : Boolean(video.videoLive?.() ?? video.live());
      const imageShort = image.short || image.label;
      const videoShort = video.short || video.label;
      const imageLabel = `${imageShort} · ${imageModel || '未配置模型'}`;
      const videoLabel = `${videoShort} · ${videoModel || '未配置模型'}`;
      json(res, 200, {
        // 图片模型（文生图 / 图生图）
        image: {
          provider: image.id,
          label: imageLabel,
          short: imageShort,
          configured: imageConfigured,
          supports: image.supports,
          maxRefImages: image.maxRefImages || MAX_REF_IMAGES,
        },
        // 视频模型（文生视频 / 图生视频）
        video: {
          provider: video.id,
          model: videoModel,
          defaultResolution: getVideoResolution(),
          label: videoLabel,
          short: videoShort,
          configured: videoConfigured,
          supports: { video: Boolean(video.supports?.video), seed: Boolean(video.supports?.seed) },
          // 时长范围（整数秒）随当前模型变化，前端据此限制自定义时长输入
          duration: (() => {
            const range = videoDurationRange(video);
            return { ...range, default: Math.max(range.min, Math.min(range.max, 5)) };
          })(),
          // 当前模型支持的分辨率档位（如标准版 Seedance 2.0 / 2.5 含 4k，fast/mini 仅 480p/720p）
          resolutions: videoResolutionsList(video),
        },
        // 兼容字段：以图片服务商为主
        activeProvider: image.id,
        activeLabel: imageLabel,
        configured: imageConfigured,
        supports: { ...image.supports, video: Boolean(video.supports?.video) },
        maxRefImages: Math.min(image.maxRefImages || MAX_REF_IMAGES, MAX_REF_IMAGES),
        styles: STYLES,
        skills: listSkills(),
        providers: providerStatus(),
      });
      return;
    }

    if (pathname === '/api/settings' && req.method === 'GET') {
      json(res, 200, settingsPayload());
      return;
    }

    if (pathname === '/api/settings' && req.method === 'POST') {
      const raw = await readBody(req, 256 * 1024);
      let payload;
      try {
        payload = JSON.parse(raw || '{}');
      } catch {
        json(res, 400, { error: '请求格式错误' });
        return;
      }
      try {
        const saved = persistSettings(payload);
        json(res, 200, { ok: true, ...saved });
      } catch (err) {
        json(res, 400, { error: err.message || '保存失败' });
      }
      return;
    }

    if (pathname === '/api/save-folder' && req.method === 'GET') {
      if (!isLocalAppRequest(req)) {
        json(res, 403, { error: '仅允许本机页面访问保存设置' });
        return;
      }
      json(res, 200, saveFolderInfo());
      return;
    }

    if (pathname === '/api/save-folder/pick' && req.method === 'POST') {
      if (!isLocalAppRequest(req)) {
        json(res, 403, { error: '仅允许本机页面选择保存文件夹' });
        return;
      }
      await cancelActivePicker();
      try {
        const picked = await pickFolderNative('选择 Tatum 作品保存文件夹');
        if (!picked) {
          json(res, 200, { canceled: true });
          return;
        }
        let info = null;
        try {
          info = statSync(picked);
        } catch {}
        if (!info?.isDirectory()) {
          json(res, 400, { error: '所选路径不是有效文件夹' });
          return;
        }
        saveSetting({ SAVE_DIR: picked });
        json(res, 200, { dir: picked, name: path.basename(picked) || picked });
      } catch (err) {
        json(res, 500, { error: err?.message || '打开文件夹选择框失败' });
      }
      return;
    }

    if (pathname === '/api/save-folder/reset' && req.method === 'POST') {
      if (!isLocalAppRequest(req)) {
        json(res, 403, { error: '仅允许本机页面修改保存设置' });
        return;
      }
      saveSetting({ SAVE_DIR: '' });
      json(res, 200, { ok: true, dir: '', name: '' });
      return;
    }

    if (pathname === '/api/save-file' && req.method === 'POST') {
      if (!isLocalAppRequest(req)) {
        json(res, 403, { error: '仅允许本机页面写入保存文件夹' });
        return;
      }
      await handleSaveFile(req, res);
      return;
    }

    /* ---------- 批量处理队列（仅本机页面） ---------- */
    if (pathname.startsWith('/api/batch')) {
      if (!isLocalAppRequest(req)) {
        json(res, 403, { error: '仅允许本机页面使用批量处理' });
        return;
      }
      try {
        if (pathname === '/api/batch' && req.method === 'GET') {
          json(res, 200, getBatchStatus());
          return;
        }
        if (pathname === '/api/batch/image' && req.method === 'GET') {
          const { buffer, mime } = await getBatchImage(url.searchParams.get('rel'), {
            kind: url.searchParams.get('kind') || 'output',
            thumbnail: url.searchParams.get('full') !== '1',
            version: url.searchParams.get('v') || '',
          });
          res.writeHead(200, {
            'Content-Type': mime,
            'Content-Length': buffer.length,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(buffer);
          return;
        }
        if (pathname === '/api/batch/input-dir' && req.method === 'POST') {
          const raw = await readBody(req, 64 * 1024);
          let body;
          try {
            body = JSON.parse(raw || '{}');
          } catch {
            json(res, 400, { error: '请求格式错误' });
            return;
          }
          const dir = typeof body?.dir === 'string' ? body.dir.trim().replace(/^"(.*)"$/, '$1') : '';
          const windowsRelative = process.platform === 'win32' && !/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(dir);
          if (!path.isAbsolute(dir) || dir.includes('\0') || windowsRelative) {
            json(res, 400, { error: '请输入完整的文件夹路径' });
            return;
          }
          const inputDir = path.resolve(dir);
          try {
            const folder = await opendir(inputDir);
            await folder.close();
          } catch (err) {
            const error = err.code === 'ENOTDIR' ? '所填路径不是文件夹' : '找不到该文件夹或没有读取权限';
            json(res, 400, { error });
            return;
          }
          const next = setBatchDir('in', inputDir);
          batchInputVersion++;
          json(res, 200, next);
          return;
        }
        if (pathname === '/api/batch/pick' && req.method === 'POST') {
          const raw = await readBody(req, 64 * 1024);
          let body = {};
          try {
            body = JSON.parse(raw || '{}');
          } catch {}
          const target = body.target === 'out' ? 'out' : 'in';
          const inputVersion = batchInputVersion;
          await cancelActivePicker();
          try {
            const current = getBatchStatus();
            const picked = await pickFolderNative(target === 'out' ? '选择输出文件夹' : '选择输入文件夹', target === 'out' ? current.outDir : current.dirIn);
            if (!picked || (target === 'in' && inputVersion !== batchInputVersion)) {
              json(res, 200, { canceled: true, ...getBatchStatus() });
              return;
            }
            let info = null;
            try {
              info = statSync(picked);
            } catch {}
            if (!info?.isDirectory()) {
              json(res, 400, { error: '所选路径不是有效文件夹' });
              return;
            }
            const next = setBatchDir(target, picked);
            json(res, 200, { canceled: false, ...next });
          } catch (err) {
            json(res, 500, { error: err?.message || '打开文件夹选择框失败' });
          }
          return;
        }
        if (req.method === 'POST' && ['/api/batch/start', '/api/batch/options'].includes(pathname)) {
          const raw = await readBody(req, 64 * 1024);
          let body = {};
          try {
            body = JSON.parse(raw || '{}');
          } catch {
            json(res, 400, { error: '请求格式错误' });
            return;
          }
          const next = pathname === '/api/batch/start' ? startBatch(body) : setBatchOptions(body);
          json(res, 200, next);
          return;
        }
        if (pathname === '/api/batch/pause' && req.method === 'POST') {
          json(res, 200, pauseBatch());
          return;
        }
        if (pathname === '/api/batch/resume' && req.method === 'POST') {
          json(res, 200, resumeBatch());
          return;
        }
        if (pathname === '/api/batch/retry' && req.method === 'POST') {
          json(res, 200, retryFailed());
          return;
        }
        if (pathname === '/api/batch/reset' && req.method === 'POST') {
          json(res, 200, resetBatch());
          return;
        }
        json(res, 404, { error: '接口不存在' });
      } catch (err) {
        json(res, err.statusCode || 400, { error: err?.message || '批量处理操作失败' });
      }
      return;
    }

    /* ---------- 提示词 Skill：从当前描述/参数生成自定义 Skill ---------- */
    if (pathname === '/api/skills' && req.method === 'POST') {
      if (!isLocalAppRequest(req)) {
        json(res, 403, { error: '仅允许本机页面保存 Skill' });
        return;
      }
      let payload;
      try {
        const raw = await readBody(req, 64 * 1024);
        payload = JSON.parse(raw || '{}');
      } catch {
        json(res, 400, { error: '请求格式错误' });
        return;
      }
      try {
        const skill = createSkill(ROOT, payload || {});
        json(res, 200, { ok: true, skill, skills: listSkills() });
      } catch (err) {
        json(res, 400, { error: err?.message || '保存 Skill 失败' });
      }
      return;
    }

    /* ---------- 提示词 Skill：删除指定自定义 Skill 目录（仅本机页面） ---------- */
    if (pathname.startsWith('/api/skills/') && req.method === 'DELETE') {
      if (!isLocalAppRequest(req)) {
        json(res, 403, { error: '仅允许本机页面删除 Skill' });
        return;
      }
      let id = '';
      try {
        id = decodeURIComponent(pathname.slice('/api/skills/'.length));
      } catch {
        json(res, 400, { error: '请求地址格式错误' });
        return;
      }
      try {
        const result = deleteSkill(ROOT, id);
        json(res, 200, { ok: true, id: result.id, skills: result.skills });
      } catch (err) {
        json(res, 400, { error: err?.message || '删除 Skill 失败' });
      }
      return;
    }

    if (pathname === '/api/generate' && req.method === 'POST') {
      const raw = await readBody(req);
      let payload;
      try {
        payload = JSON.parse(raw || '{}');
      } catch {
        json(res, 400, { error: '请求格式错误' });
        return;
      }

      const kind = ['text2image', 'image2image', 'image2video', 'text2video'].includes(payload.kind)
        ? payload.kind
        : 'text2image';
      const isVideoKind = kind === 'image2video' || kind === 'text2video';
      const params = normalize(payload.params || {});

      if (kind === 'text2video') {
        if (!params.prompt) {
          json(res, 400, { error: '请填写视频描述' });
          return;
        }
      } else if (kind === 'image2video') {
        if (!params.prompt && !params.firstFrame) {
          json(res, 400, { error: '请填写运镜描述或上传首帧图' });
          return;
        }
      } else if (kind === 'image2image') {
        if (!params.refImages.length) {
          json(res, 400, { error: '请先上传参考图' });
          return;
        }
        if (!params.prompt) {
          json(res, 400, { error: '请填写修改描述' });
          return;
        }
      } else if (!params.prompt) {
        json(res, 400, { error: '请填写提示词' });
        return;
      }

      // 按任务类型取对应模型配置：图片任务用图片服务商，视频任务用视频服务商
      let provider;
      try {
        provider = isVideoKind ? getVideoProvider() : getImageProvider();
      } catch (err) {
        json(res, 400, { error: err.message });
        return;
      }

      if (isVideoKind && !provider.supports.video) {
        json(res, 400, { error: `${provider.label} 不支持视频生成，请在设置里切换视频模型` });
        return;
      }

      const task = {
        id: randomUUID(),
        kind,
        params,
        status: 'queued',
        stage: '任务已创建',
        progress: 0,
        items: [],
        error: null,
        provider: provider.id,
        createdAt: Date.now(),
      };
      tasks.set(task.id, task);
      runTask(task, provider);
      json(res, 202, { taskId: task.id, provider: provider.id });
      return;
    }

    if (pathname.startsWith('/api/task/') && req.method === 'GET') {
      const id = pathname.slice('/api/task/'.length);
      const task = tasks.get(id);
      if (!task) {
        json(res, 404, { error: '任务不存在或服务已重启' });
        return;
      }
      json(res, 200, {
        id: task.id,
        status: task.status,
        stage: task.stage,
        progress: task.progress,
        items: task.items,
        error: task.error,
        provider: task.provider,
        kind: task.kind,
      });
      return;
    }

    if (pathname.startsWith('/api/')) {
      json(res, 404, { error: '接口不存在' });
      return;
    }

    await serveStatic(req, res, pathname, url.search);
  } catch (err) {
    console.error('[server error]', err);
    if (!res.headersSent) json(res, 500, { error: err?.message || '服务器内部错误' });
    else res.end();
  }
});

// 定期清理 1 小时前的任务，避免内存无限增长
setInterval(() => {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [id, task] of tasks) {
    if ((task.finishedAt || task.createdAt) < cutoff) tasks.delete(id);
  }
}, 10 * 60 * 1000).unref();

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n  端口 ${PORT} 已被占用。`);
    console.error(`  · 若已有一个实例在运行，直接访问 http://localhost:${PORT} 即可；`);
    console.error(`  · 或换端口启动：PORT=${PORT + 1} node server.mjs\n`);
    process.exit(1);
  }
  throw err;
});

function openBrowser(url) {
  if (process.env.TATUM_NO_OPEN === '1') return;
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {}
}

server.listen(PORT, () => {
  const describe = (fn) => {
    try {
      const p = fn();
      return `${p.short || p.label}${p.id === 'mock' ? '（模拟模式，未调用真实接口）' : ''}`;
    } catch (err) {
      return err.message;
    }
  };
  console.log(`\n  Tatum 已启动`);
  console.log(`  本地地址:  http://localhost:${PORT}`);
  console.log(`  图片模型:  ${describe(getImageProvider)}`);
  console.log(`  视频模型:  ${describe(getVideoProvider)}`);
  console.log(`  模型配置:  界面右上角齿轮（写入 data/settings.json，.env 作为回退）`);
  if (!existsSync(path.join(DIST_DIR, 'index.html'))) {
    console.log(`  前端产物:  未找到 dist/，先执行 npm run build；开发调试请用 npm run dev 打开 5173`);
  }
  console.log('');
  // 打包后的 exe 双击运行没有终端入口，自动打开默认浏览器
  if (PACKAGED) openBrowser(`http://localhost:${PORT}`);
});
process.on('exit', () => {
  videoEditor.shutdown();
  try {
    stopPublicWatch?.();
  } catch {}
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  videoEditor.shutdown();
  server.close();
  setTimeout(() => process.exit(0), 1000).unref();
});
