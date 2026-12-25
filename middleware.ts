import { NextRequest, NextResponse } from "next/server";
import {
  WEB_ACCESS_TOKEN_COOKIE,
  isProtectedApiPathname,
  verifyWebAccessRequest,
} from "@/lib/web-access-guard";

/**
 * Optional public-web API access guard.
 *
 * - Inactive by default (when `KOTOBA_WEB_ACCESS_TOKEN` is unset) so the Electron
 *   Desktop App (bound to 127.0.0.1:3399) and local dev have zero friction.
 * - When `KOTOBA_WEB_ACCESS_TOKEN` is set in the server environment, every protected
 *   `/api/*` request must supply a matching token via:
 *     1. `x-kotoba-access-token: <token>` header, or
 *     2. `Authorization: Bearer <token>` header, or
 *     3. `kotoba_access_token=<token>` cookie.
 */
export function middleware(req: NextRequest) {
  if (req.method === "OPTIONS") {
    return NextResponse.next();
  }

  if (!isProtectedApiPathname(req.nextUrl.pathname)) {
    return NextResponse.next();
  }

  const verification = verifyWebAccessRequest({
    headers: req.headers,
    cookieValue: req.cookies.get(WEB_ACCESS_TOKEN_COOKIE)?.value ?? null,
  });

  if (verification.allowed) {
    return NextResponse.next();
  }

  return NextResponse.json(
    {
      success: false,
      error: {
        code: verification.code,
        message: verification.message,
      },
    },
    {
      status: verification.status,
      headers: {
        "WWW-Authenticate": 'Bearer realm="kotoba-api"',
        "Cache-Control": "no-store",
      },
    }
  );
}

export const config = {
  matcher: ["/api/:path*"],
};
