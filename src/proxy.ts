import { NextRequest, NextResponse } from 'next/server';
import createMiddleware from 'next-intl/middleware';
import { routing } from '@/i18n/routing';
import { ADMIN_COOKIE_NAME } from '@/modules/booking/booking.config';
import { verifyAdminSessionToken } from '@/lib/admin-session';
import { X_ROBOTS_NOINDEX } from '@/modules/seo/deployment-host';
import { shouldNoindexForRequest } from '@/modules/seo/indexing';
import { findLegacyRedirect } from '@/modules/seo/legacy-redirects';

const handleI18nRouting = createMiddleware(routing);

function withRobotsHeader(
  request: NextRequest,
  response: NextResponse,
): NextResponse {
  const host =
    request.headers.get('x-forwarded-host') ??
    request.headers.get('host') ??
    request.nextUrl.hostname;
  // Edge X-Robots-Tag: pouzdano i kad je HTML statički cacheiran (tau vs www).
  if (shouldNoindexForRequest(host)) {
    response.headers.set('X-Robots-Tag', X_ROBOTS_NOINDEX);
  }
  return response;
}

/** 308 na kanonski path — bez search/hash (stari MyRent query ne smije propagirati). */
function legacySeoRedirect(
  request: NextRequest,
  destinationPath: string,
): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = destinationPath;
  url.search = '';
  url.hash = '';
  return withRobotsHeader(request, NextResponse.redirect(url, 308));
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // ── MyRent SEO redirecti (prije i18n; bez query passthrough) ───
  const legacyDest = findLegacyRedirect(pathname);
  if (legacyDest !== null && legacyDest !== pathname) {
    return legacySeoRedirect(request, legacyDest);
  }

  // ── Admin route guard (potpisana sesija) ────────────────────────
  if (pathname.startsWith('/admin') && pathname !== '/admin/login') {
    const cookie = request.cookies.get(ADMIN_COOKIE_NAME);
    const ok = await verifyAdminSessionToken(cookie?.value);

    if (!ok) {
      const loginUrl = new URL('/admin/login', request.url);
      loginUrl.searchParams.set('redirect', pathname);
      return withRobotsHeader(request, NextResponse.redirect(loginUrl));
    }
  }

  if (pathname === '/admin/login') {
    const cookie = request.cookies.get(ADMIN_COOKIE_NAME);
    const ok = await verifyAdminSessionToken(cookie?.value);
    if (ok) {
      return withRobotsHeader(
        request,
        NextResponse.redirect(new URL('/admin', request.url)),
      );
    }
  }

  if (pathname.startsWith('/admin')) {
    return withRobotsHeader(request, NextResponse.next());
  }

  // Skip Next.js metadata routes from i18n processing
  const isMetadataRoute =
    pathname === '/icon' ||
    pathname.startsWith('/icon/') ||
    pathname === '/apple-icon' ||
    pathname.startsWith('/apple-icon/') ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/manifest';

  if (isMetadataRoute) {
    return withRobotsHeader(request, NextResponse.next());
  }

  const i18nResponse = await handleI18nRouting(request);
  return withRobotsHeader(request, i18nResponse);
}

export const config = {
  matcher: ['/((?!api|trpc|_next|_vercel|.*\\..*).*)'],
};

export default proxy;
