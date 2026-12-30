import * as childProcess from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import {
  createLengthPrefixedFrameDecoder,
  encodeLengthPrefixedFrame,
} from "./win-ocr-protocol";
import {
  RegionFrameSignature,
  WATCH_GRID_CELLS,
} from "./ocr-watch-engine";

/**
 * Zero-dependency persistent Windows Native ROI Screen Capture Worker.
 *
 * Captures ONLY the exact physical pixel rectangle of a pinned OCR region via
 * `System.Drawing.Graphics.CopyFromScreen`, computes the 64-bit dHash, 32x8 luma grid,
 * and blank-frame edge check directly in compiled C# (~1-3ms per tick, zero PNG I/O!),
 * and encodes a 2x-upscaled lossless PNG ONLY on demand when the watch engine commits OCR.
 */

export interface RoiRectPx {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RoiProbeResult {
  regionId: string;
  signature: RegionFrameSignature;
}

export interface RoiCaptureWorker {
  isSupported: () => boolean;
  probeRegions: (
    regions: ReadonlyArray<{ id: string; rect: RoiRectPx }>,
    signal?: AbortSignal
  ) => Promise<RoiProbeResult[]>;
  exportLastPng: (
    regionId: string,
    maxEdgePx?: number,
    signal?: AbortSignal,
    options?: { enhanceContrast?: boolean }
  ) => Promise<{ buffer: Buffer; width: number; height: number }>;
  dispose: () => void;
}

const ROI_BOOT_TIMEOUT_MS = 10_000;
const ROI_REQUEST_TIMEOUT_MS = 4_000;
const ROI_IDLE_SHUTDOWN_MS = 3 * 60 * 1000;

function buildRoiCapturePsScript(): string {
  return `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -ReferencedAssemblies 'System.Drawing' -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;

public static class KotobaRoiCapture {
    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    private static readonly Dictionary<string, Bitmap> _lastBitmaps = new Dictionary<string, Bitmap>();

    public static void InitDpi() {
        try { SetProcessDPIAware(); } catch { }
    }

    public sealed class ProbeOutput {
        public string id;
        public string dHash;
        public string gridBase64;
        public bool isBlank;
        public int width;
        public int height;
    }

    public static ProbeOutput Probe(string id, int x, int y, int w, int h) {
        int safeW = Math.Max(4, Math.Min(4096, w));
        int safeH = Math.Max(4, Math.Min(2160, h));
        Bitmap bmp = new Bitmap(safeW, safeH, PixelFormat.Format32bppArgb);
        using (Graphics g = Graphics.FromImage(bmp)) {
            g.CopyFromScreen(x, y, 0, 0, new Size(safeW, safeH), CopyPixelOperation.SourceCopy);
        }

        Bitmap oldBmp;
        if (_lastBitmaps.TryGetValue(id, out oldBmp) && oldBmp != null) {
            try { oldBmp.Dispose(); } catch { }
        }
        _lastBitmaps[id] = bmp;

        Rectangle lockRect = new Rectangle(0, 0, safeW, safeH);
        BitmapData bd = bmp.LockBits(lockRect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        byte[] grid = new byte[256];
        string dHashHex = "0000000000000000";
        bool isBlank = false;

        try {
            int stride = bd.Stride;
            int totalBytes = Math.Abs(stride) * safeH;
            byte[] buf = new byte[totalBytes];
            Marshal.Copy(bd.Scan0, buf, 0, totalBytes);

            Func<int, int, byte> lumaAt = (px, py) => {
                int cx = px < 0 ? 0 : (px >= safeW ? safeW - 1 : px);
                int cy = py < 0 ? 0 : (py >= safeH ? safeH - 1 : py);
                int off = cy * stride + cx * 4;
                int b = buf[off];
                int gr = buf[off + 1];
                int r = buf[off + 2];
                int v = (77 * r + 150 * gr + 29 * b) >> 8;
                return (byte)(v > 255 ? 255 : v);
            };

            // 1. 32x8 luma grid
            for (int gy = 0; gy < 8; gy++) {
                int y0 = (gy * safeH) / 8;
                int y1 = Math.Max(y0 + 1, ((gy + 1) * safeH) / 8);
                int ym = (y0 + y1) / 2;
                for (int gx = 0; gx < 32; gx++) {
                    int x0 = (gx * safeW) / 32;
                    int x1 = Math.Max(x0 + 1, ((gx + 1) * safeW) / 32);
                    int xm = (x0 + x1) / 2;
                    int avg = (lumaAt(x0, y0) + lumaAt(xm, y0) + lumaAt(x0, ym) + lumaAt(xm, ym)) >> 2;
                    grid[gy * 32 + gx] = (byte)avg;
                }
            }

            // 2. 9x8 64-bit dHash
            byte[] small = new byte[72];
            for (int sy = 0; sy < 8; sy++) {
                int py = ((sy * 2 + 1) * safeH) / 16;
                for (int sx = 0; sx < 9; sx++) {
                    int px = ((sx * 2 + 1) * safeW) / 18;
                    small[sy * 9 + sx] = lumaAt(px, py);
                }
            }
            ulong hash = 0;
            for (int sy = 0; sy < 8; sy++) {
                for (int sx = 0; sx < 8; sx++) {
                    hash <<= 1;
                    if (small[sy * 9 + sx] > small[sy * 9 + sx + 1]) hash |= 1UL;
                }
            }
            dHashHex = hash.ToString("x16");

            // 3. Fast interior edge blank check (strided for speed on large boxes)
            int stepX = safeW > 400 ? 2 : 1;
            int stepY = safeH > 200 ? 2 : 1;
            int margin = (safeW > 8 && safeH > 8) ? 2 : 0;
            int edgeCount = 0;
            int maxGrad = 0;
            for (int py = margin; py < safeH - margin; py += stepY) {
                for (int px = margin; px < safeW - margin; px += stepX) {
                    int c = lumaAt(px, py);
                    int gMax = 0;
                    if (px + stepX < safeW - margin) {
                        int dx = Math.Abs(c - lumaAt(px + stepX, py));
                        if (dx > gMax) gMax = dx;
                    }
                    if (py + stepY < safeH - margin) {
                        int dy = Math.Abs(c - lumaAt(px, py + stepY));
                        if (dy > gMax) gMax = dy;
                    }
                    if (gMax > maxGrad) maxGrad = gMax;
                    if (gMax >= 12) edgeCount++;
                }
            }
            isBlank = (edgeCount < 8 || maxGrad < 12);
        } finally {
            bmp.UnlockBits(bd);
        }

        return new ProbeOutput {
            id = id,
            dHash = dHashHex,
            gridBase64 = Convert.ToBase64String(grid),
            isBlank = isBlank,
            width = safeW,
            height = safeH
        };
    }

    public static int[] ExportPng(string id, string outPath, int maxEdge, bool enhanceContrast) {
        Bitmap src;
        if (!_lastBitmaps.TryGetValue(id, out src) || src == null) {
            throw new Exception("NO_CACHED_BITMAP");
        }
        int w = src.Width;
        int h = src.Height;
        int targetW = w;
        int targetH = h;
        // Upscale small game text 2x for crisp WinRT Japanese OCR (matches computeWindowsOcrDimensions)
        if ((w < 500 || h < 120) && Math.Max(w, h) * 2 <= maxEdge) {
            targetW = w * 2;
            targetH = h * 2;
        } else if (Math.Max(w, h) > maxEdge) {
            double scale = (double)maxEdge / Math.Max(w, h);
            targetW = Math.Max(1, (int)Math.Round(w * scale));
            targetH = Math.Max(1, (int)Math.Round(h * scale));
        }

        if (targetW == w && targetH == h && !enhanceContrast) {
            src.Save(outPath, ImageFormat.Png);
            return new int[] { w, h };
        }
        using (Bitmap resized = new Bitmap(targetW, targetH, PixelFormat.Format32bppArgb)) {
            using (Graphics g = Graphics.FromImage(resized)) {
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                if (enhanceContrast) {
                    float c = 1.45f;
                    float t = 0.5f * (1.0f - c);
                    ColorMatrix cm = new ColorMatrix(new float[][] {
                        new float[] { c, 0, 0, 0, 0 },
                        new float[] { 0, c, 0, 0, 0 },
                        new float[] { 0, 0, c, 0, 0 },
                        new float[] { 0, 0, 0, 1, 0 },
                        new float[] { t, t, t, 0, 1 }
                    });
                    using (ImageAttributes ia = new ImageAttributes()) {
                        ia.SetColorMatrix(cm);
                        g.DrawImage(src, new Rectangle(0, 0, targetW, targetH), 0, 0, w, h, GraphicsUnit.Pixel, ia);
                    }
                } else {
                    g.DrawImage(src, 0, 0, targetW, targetH);
                }
            }
            resized.Save(outPath, ImageFormat.Png);
            return new int[] { targetW, targetH };
        }
    }

    public static void ClearAll() {
        foreach (var kv in _lastBitmaps) {
            try { if (kv.Value != null) kv.Value.Dispose(); } catch { }
        }
        _lastBitmaps.Clear();
    }
}
'@

[KotobaRoiCapture]::InitDpi()
$stdin = [Console]::OpenStandardInput()
$stdout = [Console]::OpenStandardOutput()
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Write-Frame($obj) {
  $json = ($obj | ConvertTo-Json -Compress -Depth 6)
  $bytes = $utf8.GetBytes($json)
  $len = [System.BitConverter]::GetBytes([int]$bytes.Length)
  $stdout.Write($len, 0, 4)
  $stdout.Write($bytes, 0, $bytes.Length)
  $stdout.Flush()
}

function Read-Exact($stream, $count) {
  $buf = New-Object byte[] $count
  $offset = 0
  while ($offset -lt $count) {
    $read = $stream.Read($buf, $offset, $count - $offset)
    if ($read -le 0) { return $null }
    $offset += $read
  }
  return $buf
}

Write-Frame @{ type = "ready" }

while ($true) {
  $lenBuf = Read-Exact $stdin 4
  if ($null -eq $lenBuf) { break }
  $len = [System.BitConverter]::ToInt32($lenBuf, 0)
  if ($len -le 0 -or $len -gt 16777216) { break }
  $payloadBuf = Read-Exact $stdin $len
  if ($null -eq $payloadBuf) { break }

  try {
    $req = ($utf8.GetString($payloadBuf) | ConvertFrom-Json)
  } catch {
    Write-Frame @{ id = 0; ok = $false; error = "INVALID_JSON" }
    continue
  }

  if ($req.cmd -eq "quit") {
    [KotobaRoiCapture]::ClearAll()
    break
  }

  try {
    if ($req.cmd -eq "probe") {
      $results = @()
      foreach ($reg in $req.regions) {
        $p = [KotobaRoiCapture]::Probe([string]$reg.id, [int]$reg.x, [int]$reg.y, [int]$reg.width, [int]$reg.height)
        $results += @{
          id = $p.id
          dHash = $p.dHash
          gridBase64 = $p.gridBase64
          isBlank = $p.isBlank
          width = $p.width
          height = $p.height
        }
      }
      Write-Frame @{ id = $req.id; ok = $true; results = $results }
    } elseif ($req.cmd -eq "exportPng") {
      $enh = [bool]$req.enhanceContrast
      $dims = [KotobaRoiCapture]::ExportPng([string]$req.regionId, [string]$req.outPath, [int]$req.maxEdge, $enh)
      Write-Frame @{ id = $req.id; ok = $true; width = $dims[0]; height = $dims[1] }
    } else {
      Write-Frame @{ id = $req.id; ok = $false; error = "UNKNOWN_CMD" }
    }
  } catch {
    $msg = if ($_.Exception.InnerException) { $_.Exception.InnerException.Message } else { $_.Exception.Message }
    Write-Frame @{ id = $req.id; ok = $false; error = $msg }
  }
}
`;
}

interface PendingReq {
  id: number;
  resolve: (msg: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanupAbort?: () => void;
}

export function createRoiCaptureWorker(options: { tempDir: string }): RoiCaptureWorker {
  const isWin32 = process.platform === "win32";
  const workDir = path.join(options.tempDir, "kotoba-roi-capture");
  let proc: childProcess.ChildProcessWithoutNullStreams | null = null;
  let bootPromise: Promise<void> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let activeReq: PendingReq | null = null;
  let seq = 0;
  let disposed = false;

  function clearIdleTimer(): void {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function scheduleIdleShutdown(): void {
    clearIdleTimer();
    if (disposed || !proc) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (activeReq) return;
      shutdown();
    }, ROI_IDLE_SHUTDOWN_MS);
  }

  function failActive(err: Error): void {
    const p = activeReq;
    if (!p) return;
    activeReq = null;
    clearTimeout(p.timer);
    p.cleanupAbort?.();
    p.reject(err);
  }

  function shutdown(err?: Error): void {
    clearIdleTimer();
    const target = proc;
    proc = null;
    bootPromise = null;
    if (err) failActive(err);
    if (target) {
      try {
        if (!target.killed && target.stdin.writable) {
          target.stdin.write(encodeLengthPrefixedFrame({ cmd: "quit" }));
        }
      } catch {
        /* ignore */
      }
      try {
        target.kill();
      } catch {
        /* ignore */
      }
    }
  }

  function ensureStarted(): Promise<void> {
    if (!isWin32 || disposed) {
      return Promise.reject(new Error("ROI capture worker is Windows-only"));
    }
    if (proc && !proc.killed && !bootPromise) {
      return Promise.resolve();
    }
    if (bootPromise) return bootPromise;

    const psEncoded = Buffer.from(buildRoiCapturePsScript(), "utf16le").toString("base64");
    bootPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const bootTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const err = new Error("ROI capture worker boot timed out");
        shutdown(err);
        reject(err);
      }, ROI_BOOT_TIMEOUT_MS);

      let child: childProcess.ChildProcessWithoutNullStreams;
      try {
        child = childProcess.spawn(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-ExecutionPolicy",
            "Bypass",
            "-EncodedCommand",
            psEncoded,
          ],
          {
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
            shell: false,
          }
        );
      } catch (err) {
        clearTimeout(bootTimer);
        settled = true;
        bootPromise = null;
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      proc = child;
      const decoder = createLengthPrefixedFrameDecoder(
        (raw) => {
          const msg = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
          if (msg.type === "ready") {
            if (!settled) {
              settled = true;
              clearTimeout(bootTimer);
              bootPromise = null;
              scheduleIdleShutdown();
              resolve();
            }
            return;
          }
          if (activeReq && typeof msg.id === "number" && msg.id === activeReq.id) {
            const p = activeReq;
            activeReq = null;
            clearTimeout(p.timer);
            p.cleanupAbort?.();
            scheduleIdleShutdown();
            if (msg.ok === true) {
              p.resolve(msg);
            } else {
              p.reject(new Error(typeof msg.error === "string" ? msg.error : "ROI_CAPTURE_ERROR"));
            }
          }
        },
        (protoErr) => {
          shutdown(protoErr);
          if (!settled) {
            settled = true;
            clearTimeout(bootTimer);
            reject(protoErr);
          }
        }
      );

      child.stdout.on("data", (chunk: Buffer) => decoder.push(chunk));
      child.stderr.on("data", () => {
        /* drain */
      });
      child.on("error", (err) => {
        if (proc === child) {
          proc = null;
          bootPromise = null;
        }
        failActive(err);
        if (!settled) {
          settled = true;
          clearTimeout(bootTimer);
          reject(err);
        }
      });
      child.on("exit", (code) => {
        const exitErr = new Error(`ROI capture worker exited (code ${code ?? "null"})`);
        if (proc === child) {
          proc = null;
          bootPromise = null;
        }
        clearIdleTimer();
        failActive(exitErr);
        if (!settled) {
          settled = true;
          clearTimeout(bootTimer);
          reject(exitErr);
        }
      });
    });

    return bootPromise;
  }

  async function sendRequest(
    payload: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>> {
    if (signal?.aborted) {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    }
    clearIdleTimer();
    await ensureStarted();
    if (signal?.aborted) {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    }
    if (!proc || proc.killed || !proc.stdin.writable) {
      throw new Error("ROI capture worker pipe unavailable");
    }

    if (activeReq) {
      const superseded = new Error("Aborted");
      superseded.name = "AbortError";
      failActive(superseded);
    }

    const id = ++seq;
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        shutdown(new Error("ROI_CAPTURE_TIMEOUT"));
      }, ROI_REQUEST_TIMEOUT_MS);

      let cleanupAbort: (() => void) | undefined;
      if (signal) {
        const onAbort = () => {
          const abortErr = new Error("Aborted");
          abortErr.name = "AbortError";
          if (activeReq && activeReq.id === id) {
            failActive(abortErr);
          }
        };
        signal.addEventListener("abort", onAbort, { once: true });
        cleanupAbort = () => signal.removeEventListener("abort", onAbort);
      }

      activeReq = { id, resolve, reject, timer, cleanupAbort };
      try {
        proc!.stdin.write(encodeLengthPrefixedFrame({ ...payload, id }));
      } catch (err) {
        shutdown(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async function probeRegions(
    regions: ReadonlyArray<{ id: string; rect: RoiRectPx }>,
    signal?: AbortSignal
  ): Promise<RoiProbeResult[]> {
    if (regions.length === 0) return [];
    const msg = await sendRequest(
      {
        cmd: "probe",
        regions: regions.map((r) => ({
          id: r.id,
          x: Math.round(r.rect.x),
          y: Math.round(r.rect.y),
          width: Math.max(4, Math.round(r.rect.width)),
          height: Math.max(4, Math.round(r.rect.height)),
        })),
      },
      signal
    );

    const rawList = Array.isArray(msg.results) ? msg.results : [];
    const out: RoiProbeResult[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const regionId = typeof obj.id === "string" ? obj.id : "";
      const dHash = typeof obj.dHash === "string" ? obj.dHash : "0000000000000000";
      const gridB64 = typeof obj.gridBase64 === "string" ? obj.gridBase64 : "";
      const rawBuf = Buffer.from(gridB64, "base64");
      const grid = new Uint8Array(WATCH_GRID_CELLS);
      grid.set(rawBuf.subarray(0, WATCH_GRID_CELLS));
      out.push({
        regionId,
        signature: {
          dHash,
          grid,
          isBlank: Boolean(obj.isBlank),
          width: typeof obj.width === "number" ? obj.width : 0,
          height: typeof obj.height === "number" ? obj.height : 0,
        },
      });
    }
    return out;
  }

  async function exportLastPng(
    regionId: string,
    maxEdgePx = 2400,
    signal?: AbortSignal,
    options?: { enhanceContrast?: boolean }
  ): Promise<{ buffer: Buffer; width: number; height: number }> {
    fs.mkdirSync(workDir, { recursive: true });
    const outPath = path.join(workDir, `roi-${crypto.randomUUID()}.png`);
    try {
      const msg = await sendRequest(
        {
          cmd: "exportPng",
          regionId,
          outPath,
          maxEdge: maxEdgePx,
          enhanceContrast: Boolean(options?.enhanceContrast),
        },
        signal
      );
      const buffer = fs.readFileSync(outPath);
      return {
        buffer,
        width: typeof msg.width === "number" ? msg.width : 0,
        height: typeof msg.height === "number" ? msg.height : 0,
      };
    } finally {
      try {
        fs.rmSync(outPath, { force: true });
      } catch {
        /* ignore */
      }
    }
  }

  return {
    isSupported: () => isWin32 && !disposed,
    probeRegions,
    exportLastPng,
    dispose: () => {
      disposed = true;
      shutdown(new Error("ROI capture worker disposed"));
      try {
        if (fs.existsSync(workDir)) {
          for (const entry of fs.readdirSync(workDir)) {
            if (entry.startsWith("roi-")) {
              fs.rmSync(path.join(workDir, entry), { force: true });
            }
          }
        }
      } catch {
        /* ignore */
      }
    },
  };
}
