/**
 * Helper Pratinjau Tautan Sisi Klien & Pengamanan Tautan Eksternal (B-CHAT-01 §17, B-CHAT-05A Konflik 1).
 *
 * Invarian Keamanan:
 * - Zero server link proxy: server tidak pernah melihat URL di dalam pesan terenkripsi.
 * - Tolak mutlak skema non-HTTP/HTTPS (javascript:, data:, file:, vbscript:) serta IP privat/loopback.
 * - Fetch pratinjau bersifat best-effort di sisi klien dengan timeout singkat; kegagalan CORS/jaringan
 *   tidak pernah menggagalkan pengiriman pesan.
 */

import type { BchatEmbeddedLinkPreview } from './bchat-message-payload';

export interface TextSegment {
  type: 'text' | 'link';
  value: string;
}

const URL_REGEX = /\bhttps?:\/\/[^\s<>"'`)\]]+/gi;

export function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }

  return false;
}

export function sanitizeExternalUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (isPrivateOrLocalHostname(parsed.hostname)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function extractFirstSafeUrl(text: string): string | null {
  const matches = text.match(URL_REGEX);
  if (!matches || matches.length === 0) return null;
  for (const raw of matches) {
    const clean = sanitizeExternalUrl(raw);
    if (clean) return clean;
  }
  return null;
}

export function splitTextIntoSegments(text: string): TextSegment[] {
  if (!text) return [];
  const segments: TextSegment[] = [];
  let lastIndex = 0;
  URL_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = URL_REGEX.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: 'text', value: text.slice(lastIndex, match.index) });
    }
    const sanitized = sanitizeExternalUrl(match[0]);
    if (sanitized) {
      segments.push({ type: 'link', value: sanitized });
    } else {
      segments.push({ type: 'text', value: match[0] });
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    segments.push({ type: 'text', value: text.slice(lastIndex) });
  }

  return segments;
}

/**
 * Mencoba mengambil metadata pratinjau tautan secara lokal di browser (best-effort, fail-silent).
 */
export async function fetchClientLinkPreviewBestEffort(
  rawUrl: string,
  timeoutMs = 2500
): Promise<BchatEmbeddedLinkPreview | undefined> {
  const safeUrl = sanitizeExternalUrl(rawUrl);
  if (!safeUrl || typeof fetch !== 'function') return undefined;

  const parsed = new URL(safeUrl);
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const response = await fetch(safeUrl, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      signal: controller?.signal,
    });
    if (!response.ok) {
      return { url: safeUrl, domain: parsed.hostname };
    }
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('text/html')) {
      return { url: safeUrl, domain: parsed.hostname };
    }

    const html = (await response.text()).slice(0, 64_000);
    const titleMatch =
      html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']{1,160})["']/i) ||
      html.match(/<title[^>]*>([^<]{1,160})<\/title>/i);
    const descMatch =
      html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']{1,240})["']/i) ||
      html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']{1,240})["']/i);

    return {
      url: safeUrl,
      domain: parsed.hostname,
      title: titleMatch?.[1]?.trim(),
      description: descMatch?.[1]?.trim(),
    };
  } catch {
    // CORS atau timeout tidak pernah menghalangi pengiriman pesan; tetap sertakan ringkasan domain aman
    return { url: safeUrl, domain: parsed.hostname };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

