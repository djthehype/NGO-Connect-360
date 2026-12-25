import { fetchText } from './fetcher.js';

const PRODUCT_TOKEN = 'ngoconnect360-importer';

/** Parses robots.txt into { agent -> [{ allow, pattern }] } groups. */
export function parseRobots(text) {
  const groups = new Map();
  let agents = [];
  let lastWasAgent = false;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();

    if (field === 'user-agent') {
      if (!lastWasAgent) agents = [];
      agents.push(value.toLowerCase());
      for (const a of agents) if (!groups.has(a)) groups.set(a, []);
      lastWasAgent = true;
    } else if (field === 'allow' || field === 'disallow') {
      lastWasAgent = false;
      if (value === '') continue; // empty Disallow = allow everything
      for (const a of agents) groups.get(a).push({ allow: field === 'allow', pattern: value });
    } else {
      lastWasAgent = false;
    }
  }
  return groups;
}

const toRegex = (pattern) =>
  new RegExp('^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));

/** Longest matching rule wins; Allow wins a tie (the Google/RFC 9309 behaviour). */
export function isPathAllowed(groups, path) {
  const rules = groups.get(PRODUCT_TOKEN) ?? groups.get('*') ?? [];
  let best = null;
  for (const rule of rules) {
    if (!toRegex(rule.pattern).test(path)) continue;
    if (!best || rule.pattern.length > best.pattern.length ||
        (rule.pattern.length === best.pattern.length && rule.allow)) best = rule;
  }
  return best ? best.allow : true;
}

/** Per-run cache so one sync fetches each host's robots.txt only once. */
export function createRobotsChecker(fetcher = fetchText) {
  const cache = new Map();
  return async function isAllowed(rawUrl) {
    const url = new URL(rawUrl);
    if (!cache.has(url.origin)) {
      cache.set(url.origin, (async () => {
        try {
          const res = await fetcher(`${url.origin}/robots.txt`);
          if (res.status >= 500) return 'deny-all'; // server trouble: be conservative
          if (res.status >= 400) return null;       // no robots.txt: everything allowed
          return parseRobots(res.text);
        } catch {
          return null; // unreachable robots.txt: the page fetch will surface real network errors
        }
      })());
    }
    const groups = await cache.get(url.origin);
    if (groups === 'deny-all') return false;
    if (!groups) return true;
    return isPathAllowed(groups, url.pathname + url.search);
  };
}
