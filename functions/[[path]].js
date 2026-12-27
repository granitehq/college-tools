// Cloudflare Pages serves clean HTML URLs. Handle legacy aliases here.
const cleanPaths = new Set(['/getting-started', '/features', '/privacy', '/terms']);

// /alumni-network/* is a separate Cloudflare Pages project (alumni-network/ in
// this repo) with its own builds and deploys. This site reverse-proxies it so
// it appears under the same domain. Set ALUMNI_NETWORK_ORIGIN on this Pages
// project if the alumni project's pages.dev hostname differs from the default.
// The app is off (404) unless ALUMNI_NETWORK_ENABLED is exactly 'true'.
export const ALUMNI_PREFIX = '/alumni-network';
export const DEFAULT_ALUMNI_ORIGIN = 'https://alumni-network-4mt.pages.dev';
const PROXY_REQUEST_HEADERS = ['accept', 'accept-encoding', 'accept-language', 'if-none-match', 'if-modified-since', 'user-agent'];

export async function proxyAlumniNetwork(request, env, fetchImpl = fetch) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  const url = new URL(request.url);
  const origin = new URL((env && env.ALUMNI_NETWORK_ORIGIN) || DEFAULT_ALUMNI_ORIGIN);
  // Set the path on a copy of the origin rather than resolving it against the
  // origin: a path such as //evil.example/x would otherwise be read as a
  // protocol-relative URL and replace the host.
  const upstream = new URL(origin);
  upstream.pathname = url.pathname.slice(ALUMNI_PREFIX.length);
  upstream.search = url.search;

  // Forward only harmless headers: no cookies or auth reach the other project.
  const headers = new Headers();
  for (const name of PROXY_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  const response = await fetchImpl(upstream.toString(), { method: request.method, headers, redirect: 'manual' });
  const out = new Response(response.body, response);

  // Keep upstream redirects (e.g. /index.html -> /) inside the prefix.
  const location = out.headers.get('location');
  if (location) {
    const target = new URL(location, upstream);
    if (target.origin === origin.origin) {
      out.headers.set('location', ALUMNI_PREFIX + target.pathname + target.search + target.hash);
    }
  }
  return out;
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  const pathname = url.pathname;

  if ((pathname === ALUMNI_PREFIX || pathname.startsWith(ALUMNI_PREFIX + '/')) && env.ALUMNI_NETWORK_ENABLED !== 'true') {
    return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }

  // Separate Pages project mounted at /alumni-network/. The app uses relative
  // asset URLs, so the bare prefix must gain its trailing slash first.
  if (pathname === ALUMNI_PREFIX) {
    return Response.redirect(new URL(ALUMNI_PREFIX + '/' + url.search, request.url).toString(), 301);
  }
  if (pathname.startsWith(ALUMNI_PREFIX + '/')) {
    return proxyAlumniNetwork(request, env);
  }

  // Handle trailing slashes - redirect to clean URLs
  if (pathname.endsWith('/') && pathname !== '/') {
    const cleanPath = pathname.slice(0, -1);
    if (cleanPaths.has(cleanPath)) {
      const redirectUrl = new URL(cleanPath, request.url);
      return Response.redirect(redirectUrl, 301);
    }
  }

  // Handle legacy screenshots redirect
  if (pathname === '/screenshots') {
    const redirectUrl = new URL('/features', request.url);
    return Response.redirect(redirectUrl, 301);
  }

  // Handle index.html redirect
  if (pathname === '/index.html') {
    const redirectUrl = new URL('/', request.url);
    return Response.redirect(redirectUrl, 301);
  }

  // For all other requests, continue with normal processing
  return await next();
}
