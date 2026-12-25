// Edge-runtime-safe access guard helpers shared between middleware.ts and unit tests.
// Do NOT import Node-only built-ins (e.g. node:crypto) here so Next.js Edge Middleware stays compatible.

export const WEB_ACCESS_TOKEN_HEADER = "x-kotoba-access-token";
export const WEB_ACCESS_TOKEN_COOKIE = "kotoba_access_token";

/** Read-only static UI asset routes that remain public even when KOTOBA_WEB_ACCESS_TOKEN is set. */
const PUBLIC_API_PATH_PREFIXES = ["/api/settings-icon/"];

export function isProtectedApiPathname(pathname: string): boolean {
  if (!pathname.startsWith("/api/")) {
    return false;
  }
  return !PUBLIC_API_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export function readConfiguredWebAccessToken(
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {}
): string | null {
  const raw = env.KOTOBA_WEB_ACCESS_TOKEN;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Constant-time UTF-8 string comparison safe for Edge Runtime and Node.js.
 * Always iterates across max(len(a), len(b)) bytes without early exit.
 */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);

  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i += 1) {
    const aByte = i < aBytes.length ? aBytes[i] : 0;
    const bByte = i < bBytes.length ? bBytes[i] : 0;
    diff |= aByte ^ bByte;
  }
  return diff === 0;
}

export function parseCookieValue(
  cookieHeader: string | null | undefined,
  cookieName: string
): string | null {
  if (!cookieHeader || !cookieName) return null;
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const eqIdx = pair.indexOf("=");
    if (eqIdx === -1) continue;
    const name = pair.slice(0, eqIdx).trim();
    if (name !== cookieName) continue;
    const rawVal = pair.slice(eqIdx + 1).trim();
    if (!rawVal) return null;
    try {
      const decoded = decodeURIComponent(rawVal).trim();
      return decoded.length > 0 ? decoded : null;
    } catch {
      return rawVal;
    }
  }
  return null;
}

export interface HeaderLookup {
  get(name: string): string | null;
}

export function extractRequestAccessToken(
  headers: HeaderLookup | null | undefined,
  cookieValue?: string | null
): string | null {
  const explicitHeader = headers?.get(WEB_ACCESS_TOKEN_HEADER)?.trim();
  if (explicitHeader) {
    return explicitHeader;
  }

  const authHeader = headers?.get("authorization")?.trim();
  if (authHeader) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader);
    const bearerToken = match?.[1]?.trim();
    if (bearerToken) {
      return bearerToken;
    }
  }

  if (typeof cookieValue === "string") {
    const trimmedCookie = cookieValue.trim();
    if (trimmedCookie) {
      return trimmedCookie;
    }
  }

  const fromCookieHeader = parseCookieValue(
    headers?.get("cookie"),
    WEB_ACCESS_TOKEN_COOKIE
  );
  if (fromCookieHeader) {
    return fromCookieHeader;
  }

  return null;
}

export type WebAccessVerificationResult =
  | { allowed: true; guardEnabled: false }
  | { allowed: true; guardEnabled: true }
  | {
      allowed: false;
      guardEnabled: true;
      status: 401;
      code: "UNAUTHORIZED";
      message: string;
    };

export function verifyWebAccessRequest(options: {
  headers?: HeaderLookup | null;
  cookieValue?: string | null;
  configuredToken?: string | null;
}): WebAccessVerificationResult {
  const expectedToken =
    options.configuredToken !== undefined
      ? options.configuredToken
      : readConfiguredWebAccessToken();

  if (!expectedToken) {
    return { allowed: true, guardEnabled: false };
  }

  const providedToken = extractRequestAccessToken(options.headers, options.cookieValue);
  if (providedToken && timingSafeEqualStrings(providedToken, expectedToken)) {
    return { allowed: true, guardEnabled: true };
  }

  return {
    allowed: false,
    guardEnabled: true,
    status: 401,
    code: "UNAUTHORIZED",
    message: "จำเป็นต้องยืนยันสิทธิ์การเข้าถึง API (กรุณาระบุ Access Token ที่ถูกต้อง)",
  };
}
