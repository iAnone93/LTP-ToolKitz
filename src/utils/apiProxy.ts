/**
 * Builds URLs for the proxy routes in server.ts (`/api/proxy-image`, `/api/proxy-paddle-model`).
 *
 * - `npm run dev` runs server.ts, so the routes are on the same origin.
 * - A static build (GitHub Pages) has no server: returns null so callers skip the proxy
 *   instead of requesting a URL that is always a 404.
 * - To use a proxy in a production build, set VITE_API_BASE when building:
 *   an empty value for the same origin (build served by server.ts), or the proxy's origin
 *   (e.g. https://proxy.example.com).
 */
export function getApiProxyUrl(route: string, targetUrl: string): string | null {
  const env = (import.meta as any).env || {};
  let base: string;
  if (typeof env.VITE_API_BASE === 'string') {
    base = env.VITE_API_BASE.trim().replace(/\/+$/, '');
  } else if (env.DEV) {
    base = '';
  } else {
    return null;
  }
  return `${base}/api/${route}?url=${encodeURIComponent(targetUrl)}`;
}
