import dns from 'node:dns/promises';
import net from 'node:net';
import { config } from '../../config.js';

export const USER_AGENT = 'NGOConnect360-importer/1.0 (volunteer event aggregator; honours robots.txt)';

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 4;

/** True for loopback, private, link-local (cloud metadata!), CGNAT, multicast and reserved addresses. */
export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l === '::1' || l === '::') return true;
    if (l.startsWith('::ffff:')) return isPrivateIp(l.slice(7)); // IPv4-mapped
    return /^f[cd]/.test(l) || l.startsWith('fe8') || l.startsWith('fe9') || l.startsWith('fea') || l.startsWith('feb');
  }
  return true; // not an IP at all: refuse
}

/**
 * SSRF guard: the importer fetches URLs supplied by an operator, so it must never be
 * steerable at localhost, the private network or the cloud metadata endpoint.
 */
export async function assertPublicUrl(rawUrl) {
  let url;
  try { url = new URL(rawUrl); } catch { throw new Error(`Invalid URL: ${rawUrl}`); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`Only http(s) URLs are allowed, got ${url.protocol}`);
  if (config.importAllowPrivate) return url;

  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = net.isIP(host)
    ? [host]
    : (await dns.lookup(host, { all: true })).map((a) => a.address);
  if (!addresses.length || addresses.some(isPrivateIp)) {
    throw new Error(`Refusing to fetch ${url.hostname}: it resolves to a private or reserved address`);
  }
  return url;
}

async function readCapped(res, maxBytes) {
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`Response larger than ${maxBytes / 1024 / 1024} MB`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * GET a page as text. Redirects are followed manually so every hop is re-checked,
 * with a hard cap on time, size and redirect count.
 * Returns { url (final), status, contentType, text }.
 */
export async function fetchText(startUrl, { maxBytes = MAX_BYTES, timeoutMs = TIMEOUT_MS } = {}) {
  let current = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicUrl(current);
    const res = await fetch(current, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,text/calendar;q=0.9,*/*;q=0.5',
      },
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get('location');
      if (!location) throw new Error(`Redirect without Location from ${current}`);
      current = new URL(location, current).href;
      continue;
    }
    const text = res.status === 204 ? '' : await readCapped(res, maxBytes);
    return { url: current, status: res.status, contentType: res.headers.get('content-type') ?? '', text };
  }
  throw new Error(`Too many redirects starting at ${startUrl}`);
}
