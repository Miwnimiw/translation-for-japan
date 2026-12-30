import * as crypto from "crypto";
import * as http from "http";
import * as net from "net";

/**
 * Zero-dependency Electron Game Text Hook Bridge (Phase 5):
 *  1) Local Loopback RFC 6455 WebSocket + HTTP POST `/hook` Server (`127.0.0.1:<port>`)
 *  2) Outbound Loopback RFC 6455 WebSocket Client (Textractor :6677 / Agent :9001 / LunaHook :2333)
 *  3) Multi-Thread Registry + Thread Lock Filter + Burst Merge Debouncer
 *
 * Strictly bound to 127.0.0.1 / localhost only; never injects DLLs so Antivirus / Anti-Cheat stay silent.
 */

export interface HookThreadInfo {
  id: string;
  name: string;
  lastText: string;
  messageCount: number;
  lastSeenAt: number;
}

export interface HookBridgeConfig {
  serverPort: number;
  clientUrl: string;
  debounceMs: number;
  selectedThreadIds: string[];
}

export interface HookBridgeState extends HookBridgeConfig {
  serverRunning: boolean;
  serverClientsCount: number;
  clientStatus: "disconnected" | "connecting" | "connected" | "error";
  threads: HookThreadInfo[];
  lastError: string | null;
}

export interface HookBridgeTextEvent {
  threadId: string;
  threadName: string;
  text: string;
  processName?: string;
  source: "ws-server" | "http-hook" | "ws-client";
}

export interface HookBridgeManager {
  getState: () => HookBridgeState;
  startServer: (port?: number) => Promise<HookBridgeState>;
  stopServer: () => Promise<HookBridgeState>;
  connectClient: (wsUrl?: string) => HookBridgeState;
  disconnectClient: () => HookBridgeState;
  setSelectedThreads: (threadIds: readonly string[]) => HookBridgeState;
  clearThreads: () => HookBridgeState;
  updateConfig: (patch: Partial<HookBridgeConfig>) => HookBridgeState;
  injectTestText: (text: string, threadId?: string, threadName?: string) => HookBridgeState;
  dispose: () => void;
}

const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_THREADS = 30;
const MAX_HTTP_BODY_BYTES = 64 * 1024;
const MAX_WS_PAYLOAD_BYTES = 256 * 1024;
const HOOK_WS_URL_RE = /^ws:\/\/(127\.0\.0\.1|localhost):(\d{1,5})(\/[A-Za-z0-9._~/-]*)?$/i;

export function validateHookServerPort(rawPort: number): number {
  const n = Math.floor(Number(rawPort));
  if (!Number.isInteger(n) || (n !== 0 && (n < 1024 || n > 65535))) {
    throw new Error("พอร์ต Hook Server ต้องอยู่ระหว่าง 1024 ถึง 65535");
  }
  return n;
}

export function validateHookClientWsUrl(rawUrl: string): {
  canonical: string;
  host: string;
  port: number;
  path: string;
} {
  if (typeof rawUrl !== "string") {
    throw new Error("URL ของ WebSocket Hook ไม่ถูกต้อง");
  }
  const trimmed = rawUrl.trim();
  const match = HOOK_WS_URL_RE.exec(trimmed);
  if (
    !match ||
    trimmed.includes("@") ||
    trimmed.includes("?") ||
    trimmed.includes("#") ||
    trimmed.includes("..")
  ) {
    throw new Error(
      "อนุญาตเฉพาะ WebSocket ภายในเครื่อง ws://127.0.0.1:<port> หรือ ws://localhost:<port> เท่านั้น"
    );
  }
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("หมายเลขพอร์ตของ WebSocket Hook ไม่ถูกต้อง");
  }
  const host = match[1].toLowerCase();
  const pathname = match[3] || "/";
  return {
    canonical: `ws://${host}:${port}${pathname === "/" ? "" : pathname}`,
    host,
    port,
    path: pathname,
  };
}

// ─── Minimal Pure RFC 6455 WebSocket Codec ───────────────────────────────────

export interface DecodedWsFrame {
  opcode: number;
  payload: Buffer;
}

export function encodeWsFrame(opcode: number, payload: Buffer, masked: boolean): Buffer {
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len <= 65535) headerLen += 2;
  else if (len > 65535) headerLen += 8;
  if (masked) headerLen += 4;

  const out = Buffer.allocUnsafe(headerLen + len);
  out[0] = 0x80 | (opcode & 0x0f); // FIN=1
  const maskBit = masked ? 0x80 : 0x00;

  let offset = 2;
  if (len < 126) {
    out[1] = maskBit | len;
  } else if (len <= 65535) {
    out[1] = maskBit | 126;
    out.writeUInt16BE(len, 2);
    offset = 4;
  } else {
    out[1] = maskBit | 127;
    out.writeUInt32BE(0, 2);
    out.writeUInt32BE(len, 6);
    offset = 10;
  }

  if (masked) {
    const mask = crypto.randomBytes(4);
    mask.copy(out, offset);
    offset += 4;
    for (let i = 0; i < len; i += 1) {
      out[offset + i] = payload[i] ^ mask[i & 3];
    }
  } else {
    payload.copy(out, offset);
  }
  return out;
}

export function createWsFrameDecoder(
  onFrame: (frame: DecodedWsFrame) => void,
  onError: (err: Error) => void
): { push: (chunk: Buffer) => void } {
  let buf = Buffer.alloc(0);

  return {
    push(chunk: Buffer) {
      if (!chunk || chunk.length === 0) return;
      buf = buf.length === 0 ? Buffer.from(chunk) : Buffer.concat([buf, chunk]);

      while (buf.length >= 2) {
        const b0 = buf[0];
        const b1 = buf[1];
        const opcode = b0 & 0x0f;
        const isMasked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;
        let offset = 2;

        if (payloadLen === 126) {
          if (buf.length < 4) return;
          payloadLen = buf.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buf.length < 10) return;
          const hi = buf.readUInt32BE(2);
          const lo = buf.readUInt32BE(6);
          if (hi !== 0 || lo > MAX_WS_PAYLOAD_BYTES) {
            buf = Buffer.alloc(0);
            onError(new Error("WebSocket frame too large"));
            return;
          }
          payloadLen = lo;
          offset = 10;
        }

        if (payloadLen > MAX_WS_PAYLOAD_BYTES) {
          buf = Buffer.alloc(0);
          onError(new Error("WebSocket frame exceeds limit"));
          return;
        }

        const totalNeeded = offset + (isMasked ? 4 : 0) + payloadLen;
        if (buf.length < totalNeeded) return;

        let maskKey: Buffer | null = null;
        if (isMasked) {
          maskKey = buf.subarray(offset, offset + 4);
          offset += 4;
        }

        const rawPayload = Buffer.from(buf.subarray(offset, offset + payloadLen));
        buf = buf.subarray(offset + payloadLen);

        if (maskKey) {
          for (let i = 0; i < rawPayload.length; i += 1) {
            rawPayload[i] ^= maskKey[i & 3];
          }
        }

        onFrame({ opcode, payload: rawPayload });
      }
    },
  };
}

// ─── Payload Parser & Burst Merger (Main-process copy matching lib/hook-bridge-core) ──

function parseIncomingPayload(raw: string): {
  threadId: string;
  threadName: string;
  text: string;
  processName?: string;
} | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const rawText =
        typeof obj.text === "string"
          ? obj.text
          : typeof obj.sentence === "string"
            ? obj.sentence
            : typeof obj.content === "string"
              ? obj.content
              : typeof obj.message === "string"
                ? obj.message
                : "";
      const cleanText = rawText.trim();
      if (!cleanText) return null;
      const rawId = obj.threadId ?? obj.handle ?? obj.ctx ?? obj.id ?? obj.hookId ?? "default";
      const threadId = String(rawId).trim() || "default";
      const threadName =
        typeof obj.threadName === "string" && obj.threadName.trim()
          ? obj.threadName.trim()
          : typeof obj.name === "string" && obj.name.trim()
            ? obj.name.trim()
            : typeof obj.hookName === "string" && obj.hookName.trim()
              ? obj.hookName.trim()
              : threadId === "default"
                ? "Default Hook"
                : `Thread ${threadId}`;
      const processName =
        typeof obj.processName === "string" && obj.processName.trim()
          ? obj.processName.trim()
          : typeof obj.process === "string" && obj.process.trim()
            ? obj.process.trim()
            : undefined;
      return { threadId, threadName, text: cleanText, processName };
    } catch {
      /* fallback plain text */
    }
  }

  return { threadId: "default", threadName: "Default Hook", text: trimmed };
}

function mergeBurst(previous: string, incoming: string): string {
  const prev = previous.trim();
  const next = incoming.trim();
  if (!prev) return next;
  if (!next || next === prev) return prev;
  if (next.startsWith(prev)) return next;
  if (prev.startsWith(next)) return prev;
  const maxOverlap = Math.min(prev.length, next.length, 16);
  for (let len = maxOverlap; len >= 2; len -= 1) {
    if (prev.endsWith(next.slice(0, len))) {
      return prev + next.slice(len);
    }
  }
  return `${prev}${next}`;
}

// ─── Main Hook Bridge Manager ────────────────────────────────────────────────

export function createHookBridgeManager(deps: {
  initialConfig?: Partial<HookBridgeConfig>;
  onStateChanged?: (state: HookBridgeState) => void;
  onHookText: (event: HookBridgeTextEvent) => void;
}): HookBridgeManager {
  let config: HookBridgeConfig = {
    serverPort: deps.initialConfig?.serverPort ?? 9009,
    clientUrl: deps.initialConfig?.clientUrl ?? "ws://127.0.0.1:6677",
    debounceMs: deps.initialConfig?.debounceMs ?? 120,
    selectedThreadIds: Array.isArray(deps.initialConfig?.selectedThreadIds)
      ? [...deps.initialConfig.selectedThreadIds]
      : [],
  };

  let httpServer: http.Server | null = null;
  let actualServerPort = config.serverPort;
  const serverWsSockets = new Set<net.Socket>();

  let clientDesired = false;
  let clientSocket: net.Socket | null = null;
  let clientStatus: HookBridgeState["clientStatus"] = "disconnected";
  let clientReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let clientReconnectDelayMs = 1500;

  const threads = new Map<string, HookThreadInfo>();
  const pendingBursts = new Map<
    string,
    {
      threadId: string;
      threadName: string;
      text: string;
      processName?: string;
      source: HookBridgeTextEvent["source"];
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  let lastError: string | null = null;
  let disposed = false;

  function getState(): HookBridgeState {
    const threadList = Array.from(threads.values()).sort(
      (a, b) => b.lastSeenAt - a.lastSeenAt
    );
    return {
      serverPort: httpServer ? actualServerPort : config.serverPort,
      clientUrl: config.clientUrl,
      debounceMs: config.debounceMs,
      selectedThreadIds: [...config.selectedThreadIds],
      serverRunning: httpServer !== null,
      serverClientsCount: serverWsSockets.size,
      clientStatus,
      threads: threadList,
      lastError,
    };
  }

  function emitState(): void {
    if (disposed) return;
    deps.onStateChanged?.(getState());
  }

  function flushBurst(threadId: string): void {
    const b = pendingBursts.get(threadId);
    if (!b) return;
    pendingBursts.delete(threadId);
    if (disposed) return;
    deps.onHookText({
      threadId: b.threadId,
      threadName: b.threadName,
      text: b.text,
      processName: b.processName,
      source: b.source,
    });
  }

  function ingestHookRawText(
    raw: string,
    source: HookBridgeTextEvent["source"]
  ): void {
    if (disposed) return;
    const parsed = parseIncomingPayload(raw);
    if (!parsed) return;

    const now = Date.now();
    const prevThread = threads.get(parsed.threadId);
    threads.set(parsed.threadId, {
      id: parsed.threadId,
      name: parsed.threadName,
      lastText: parsed.text.slice(0, 140),
      messageCount: (prevThread?.messageCount ?? 0) + 1,
      lastSeenAt: now,
    });

    if (threads.size > MAX_THREADS) {
      let oldestKey: string | null = null;
      let oldestTs = Infinity;
      for (const [k, v] of threads.entries()) {
        if (v.lastSeenAt < oldestTs) {
          oldestTs = v.lastSeenAt;
          oldestKey = k;
        }
      }
      if (oldestKey) threads.delete(oldestKey);
    }

    emitState();

    // Thread selection filter: if user locked specific thread(s), ignore others!
    if (
      config.selectedThreadIds.length > 0 &&
      !config.selectedThreadIds.includes(parsed.threadId)
    ) {
      return;
    }

    if (config.debounceMs <= 0) {
      deps.onHookText({
        threadId: parsed.threadId,
        threadName: parsed.threadName,
        text: parsed.text,
        processName: parsed.processName,
        source,
      });
      return;
    }

    const existing = pendingBursts.get(parsed.threadId);
    if (existing) {
      clearTimeout(existing.timer);
      existing.text = mergeBurst(existing.text, parsed.text);
      existing.threadName = parsed.threadName;
      if (parsed.processName) existing.processName = parsed.processName;
      existing.timer = setTimeout(() => flushBurst(parsed.threadId), config.debounceMs);
    } else {
      const timer = setTimeout(() => flushBurst(parsed.threadId), config.debounceMs);
      pendingBursts.set(parsed.threadId, {
        threadId: parsed.threadId,
        threadName: parsed.threadName,
        text: parsed.text,
        processName: parsed.processName,
        source,
        timer,
      });
    }
  }

  // ── Mode A: Local Loopback WebSocket + HTTP Server ────────────────────────
  async function startServer(portOverride?: number): Promise<HookBridgeState> {
    if (disposed) return getState();
    const targetPort =
      portOverride !== undefined
        ? validateHookServerPort(portOverride)
        : validateHookServerPort(config.serverPort);
    if (targetPort > 0) config.serverPort = targetPort;

    if (httpServer) {
      if (actualServerPort === targetPort) return getState();
      await stopServer();
    }

    lastError = null;
    const server = http.createServer((req, res) => {
      res.setHeader("Access-Control-Allow-Origin", "http://127.0.0.1");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");

      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      if (req.method === "GET" && (req.url === "/health" || req.url === "/")) {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(
          JSON.stringify({
            ok: true,
            service: "kotoba-hook-bridge",
            port: actualServerPort,
            clients: serverWsSockets.size,
          })
        );
        return;
      }

      if (req.method === "POST" && (req.url === "/hook" || req.url === "/")) {
        const chunks: Buffer[] = [];
        let total = 0;
        let tooLarge = false;
        req.on("data", (c: Buffer) => {
          total += c.length;
          if (total > MAX_HTTP_BODY_BYTES) {
            tooLarge = true;
            req.destroy();
            return;
          }
          chunks.push(c);
        });
        req.on("end", () => {
          if (tooLarge) {
            if (!res.writableEnded) {
              res.writeHead(413, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: "Payload too large" }));
            }
            return;
          }
          const rawBody = Buffer.concat(chunks).toString("utf-8");
          ingestHookRawText(rawBody, "http-hook");
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Not found" }));
    });

    server.on("upgrade", (req, socket: net.Socket) => {
      const wsKey = req.headers["sec-websocket-key"];
      if (typeof wsKey !== "string" || !wsKey.trim()) {
        socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
        socket.destroy();
        return;
      }

      const accept = crypto
        .createHash("sha1")
        .update(wsKey.trim() + WS_MAGIC_GUID)
        .digest("base64");

      socket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${accept}`,
          "\r\n",
        ].join("\r\n")
      );

      serverWsSockets.add(socket);
      emitState();

      const decoder = createWsFrameDecoder(
        (frame) => {
          if (frame.opcode === 0x01) {
            // UTF-8 Text Frame
            ingestHookRawText(frame.payload.toString("utf-8"), "ws-server");
          } else if (frame.opcode === 0x09) {
            // Ping -> Pong
            try {
              socket.write(encodeWsFrame(0x0a, frame.payload, false));
            } catch {
              /* ignore */
            }
          } else if (frame.opcode === 0x08) {
            // Close
            try {
              socket.write(encodeWsFrame(0x08, Buffer.alloc(0), false));
            } catch {
              /* ignore */
            }
            socket.end();
          }
        },
        () => {
          socket.destroy();
        }
      );

      socket.on("data", (chunk: Buffer) => decoder.push(chunk));
      const cleanup = () => {
        if (serverWsSockets.delete(socket)) {
          emitState();
        }
      };
      socket.on("close", cleanup);
      socket.on("error", cleanup);
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", (err: NodeJS.ErrnoException) => {
        lastError =
          err.code === "EADDRINUSE"
            ? `พอร์ต ${targetPort} ถูกใช้งานโดยโปรแกรมอื่นอยู่ กรุณาเปลี่ยนหมายเลขพอร์ต`
            : `เปิด Hook Server ไม่สำเร็จ: ${err.message}`;
        reject(err);
      });
      server.listen(targetPort, "127.0.0.1", () => {
        const addr = server.address();
        actualServerPort =
          addr && typeof addr === "object" ? addr.port : targetPort;
        httpServer = server;
        resolve();
      });
    }).catch(() => {
      httpServer = null;
    });

    emitState();
    return getState();
  }

  async function stopServer(): Promise<HookBridgeState> {
    const target = httpServer;
    httpServer = null;
    for (const sock of Array.from(serverWsSockets)) {
      try {
        sock.destroy();
      } catch {
        /* ignore */
      }
    }
    serverWsSockets.clear();
    if (target) {
      await new Promise<void>((resolve) => {
        target.close(() => resolve());
        target.closeAllConnections?.();
      });
    }
    emitState();
    return getState();
  }

  // ── Mode B: Outbound Loopback WebSocket Client (Textractor / Agent / LunaHook) ─
  function clearClientReconnect(): void {
    if (clientReconnectTimer) {
      clearTimeout(clientReconnectTimer);
      clientReconnectTimer = null;
    }
  }

  function destroyClientSocket(): void {
    const s = clientSocket;
    clientSocket = null;
    if (s) {
      try {
        s.destroy();
      } catch {
        /* ignore */
      }
    }
  }

  function scheduleClientReconnect(): void {
    clearClientReconnect();
    if (!clientDesired || disposed) return;
    const delay = clientReconnectDelayMs;
    clientReconnectDelayMs = Math.min(8_000, Math.round(clientReconnectDelayMs * 1.5));
    clientReconnectTimer = setTimeout(() => {
      clientReconnectTimer = null;
      if (clientDesired && !disposed) {
        openOutboundWsClient();
      }
    }, delay);
  }

  function openOutboundWsClient(): void {
    destroyClientSocket();
    if (!clientDesired || disposed) return;

    let parsedUrl: ReturnType<typeof validateHookClientWsUrl>;
    try {
      parsedUrl = validateHookClientWsUrl(config.clientUrl);
    } catch (err) {
      clientStatus = "error";
      lastError = err instanceof Error ? err.message : "URL WebSocket ไม่ถูกต้อง";
      clientDesired = false;
      emitState();
      return;
    }

    clientStatus = "connecting";
    lastError = null;
    emitState();

    const wsKey = crypto.randomBytes(16).toString("base64");
    const expectedAccept = crypto
      .createHash("sha1")
      .update(wsKey + WS_MAGIC_GUID)
      .digest("base64");

    const sock = net.createConnection({ host: parsedUrl.host, port: parsedUrl.port });
    clientSocket = sock;

    let handshakeDone = false;
    let headerBuf = Buffer.alloc(0);

    const decoder = createWsFrameDecoder(
      (frame) => {
        if (frame.opcode === 0x01) {
          ingestHookRawText(frame.payload.toString("utf-8"), "ws-client");
        } else if (frame.opcode === 0x09) {
          try {
            sock.write(encodeWsFrame(0x0a, frame.payload, true));
          } catch {
            /* ignore */
          }
        } else if (frame.opcode === 0x08) {
          sock.end();
        }
      },
      () => {
        sock.destroy();
      }
    );

    sock.on("connect", () => {
      if (clientSocket !== sock) return;
      const reqLines = [
        `GET ${parsedUrl.path} HTTP/1.1`,
        `Host: ${parsedUrl.host}:${parsedUrl.port}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${wsKey}`,
        "Sec-WebSocket-Version: 13",
        "\r\n",
      ].join("\r\n");
      sock.write(reqLines);
    });

    sock.on("data", (chunk: Buffer) => {
      if (clientSocket !== sock) return;
      if (handshakeDone) {
        decoder.push(chunk);
        return;
      }

      headerBuf = Buffer.concat([headerBuf, chunk]);
      const sepIdx = headerBuf.indexOf("\r\n\r\n");
      if (sepIdx === -1) {
        if (headerBuf.length > 8192) sock.destroy();
        return;
      }

      const headerStr = headerBuf.subarray(0, sepIdx).toString("utf-8");
      const remainder = headerBuf.subarray(sepIdx + 4);
      headerBuf = Buffer.alloc(0);

      if (
        !headerStr.includes(" 101 ") ||
        !headerStr.toLowerCase().includes(expectedAccept.toLowerCase())
      ) {
        lastError = "ปลายทางไม่ใช่ WebSocket Server ที่รองรับ";
        sock.destroy();
        return;
      }

      handshakeDone = true;
      clientStatus = "connected";
      clientReconnectDelayMs = 1500;
      lastError = null;
      emitState();

      if (remainder.length > 0) {
        decoder.push(remainder);
      }
    });

    sock.on("error", (err: NodeJS.ErrnoException) => {
      if (clientSocket !== sock) return;
      lastError =
        err.code === "ECONNREFUSED"
          ? `ไม่พบ WebSocket Hook ที่ ${parsedUrl.canonical} (กำลังรอเชื่อมต่อใหม่...)`
          : `เชื่อมต่อ Hook ไม่สำเร็จ: ${err.message}`;
    });

    sock.on("close", () => {
      if (clientSocket !== sock) return;
      clientSocket = null;
      if (clientDesired && !disposed) {
        clientStatus = "connecting";
        emitState();
        scheduleClientReconnect();
      } else {
        clientStatus = "disconnected";
        emitState();
      }
    });
  }

  function connectClient(wsUrl?: string): HookBridgeState {
    if (disposed) return getState();
    if (typeof wsUrl === "string" && wsUrl.trim()) {
      const validated = validateHookClientWsUrl(wsUrl);
      config.clientUrl = validated.canonical;
    } else {
      validateHookClientWsUrl(config.clientUrl);
    }
    clientDesired = true;
    clientReconnectDelayMs = 1500;
    clearClientReconnect();
    openOutboundWsClient();
    return getState();
  }

  function disconnectClient(): HookBridgeState {
    clientDesired = false;
    clearClientReconnect();
    destroyClientSocket();
    clientStatus = "disconnected";
    lastError = null;
    emitState();
    return getState();
  }

  function setSelectedThreads(threadIds: readonly string[]): HookBridgeState {
    config.selectedThreadIds = Array.from(
      new Set(threadIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0))
    );
    emitState();
    return getState();
  }

  function clearThreads(): HookBridgeState {
    threads.clear();
    config.selectedThreadIds = [];
    for (const b of pendingBursts.values()) {
      clearTimeout(b.timer);
    }
    pendingBursts.clear();
    emitState();
    return getState();
  }

  function updateConfig(patch: Partial<HookBridgeConfig>): HookBridgeState {
    if (!patch || typeof patch !== "object") return getState();
    if (typeof patch.serverPort === "number") {
      try {
        config.serverPort = validateHookServerPort(patch.serverPort);
      } catch {
        /* ignore invalid draft */
      }
    }
    if (typeof patch.clientUrl === "string" && patch.clientUrl.trim()) {
      config.clientUrl = patch.clientUrl.trim();
    }
    if (typeof patch.debounceMs === "number" && Number.isFinite(patch.debounceMs)) {
      config.debounceMs = Math.max(0, Math.min(500, Math.round(patch.debounceMs)));
    }
    if (Array.isArray(patch.selectedThreadIds)) {
      config.selectedThreadIds = patch.selectedThreadIds.filter(
        (x): x is string => typeof x === "string"
      );
    }
    emitState();
    return getState();
  }

  function injectTestText(
    text: string,
    threadId = "demo_vn",
    threadName = "Visual Novel Demo"
  ): HookBridgeState {
    ingestHookRawText(JSON.stringify({ threadId, threadName, text }), "http-hook");
    return getState();
  }

  function dispose(): void {
    disposed = true;
    clientDesired = false;
    clearClientReconnect();
    destroyClientSocket();
    for (const b of pendingBursts.values()) {
      clearTimeout(b.timer);
    }
    pendingBursts.clear();
    for (const sock of Array.from(serverWsSockets)) {
      try {
        sock.destroy();
      } catch {
        /* ignore */
      }
    }
    serverWsSockets.clear();
    if (httpServer) {
      try {
        httpServer.close();
        httpServer.closeAllConnections?.();
      } catch {
        /* ignore */
      }
      httpServer = null;
    }
  }

  return {
    getState,
    startServer,
    stopServer,
    connectClient,
    disconnectClient,
    setSelectedThreads,
    clearThreads,
    updateConfig,
    injectTestText,
    dispose,
  };
}
