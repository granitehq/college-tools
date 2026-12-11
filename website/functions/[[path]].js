// Cloudflare Pages serves clean HTML URLs. Handle legacy aliases here.
const cleanPaths = new Set(['/getting-started', '/features', '/privacy', '/terms']);

export async function onRequest(context) {
  const { request, next } = context;
  const url = new URL(request.url);
  const pathname = url.pathname;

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
