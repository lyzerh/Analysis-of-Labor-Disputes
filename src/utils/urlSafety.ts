/**
 * Safe URL validation helpers for UI links and server-side document fetches.
 */

/**
 * Returns a normalized http(s) URL safe for rendering in `<a href>` attributes,
 * or `null` for unsafe schemes (`javascript:`, `data:`, `vbscript:`, etc.) or malformed input.
 */
export function sanitizeHttpUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Strict allowlist validator for server-side Shenzhen HRSS document fetches.
 * Enforces HTTPS-only, no embedded credentials, standard port only, and exact domain allowlist.
 */
export function isAllowedHrssFetchUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'hrss.sz.gov.cn' || host.endsWith('.hrss.sz.gov.cn');
  } catch {
    return false;
  }
}
