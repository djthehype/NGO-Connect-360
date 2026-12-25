import { cleanText, safeHttpUrl } from '../importer/normalize.js';

export const GOONJ_CENTRES_URL = 'https://goonj.org/dropping-centres/';

const titleCase = (s) =>
  s.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase());

const field = (block, label) => {
  const m = new RegExp(`<b>\\s*${label}:\\s*</b>([\\s\\S]*?)</p>`, 'i').exec(block);
  return m ? cleanText(m[1], 300) : '';
};

/** Long Google Maps links embed the pin position as "@lat,lng" (or !3dLAT!4dLNG). Short links don't. */
export function coordsFromMapUrl(url) {
  if (!url) return null;
  const m = /@(-?\d{1,3}\.\d+),(-?\d{1,3}\.\d+)/.exec(url) ?? /!3d(-?\d{1,3}\.\d+)!4d(-?\d{1,3}\.\d+)/.exec(url);
  if (!m) return null;
  const [lat, lng] = [Number(m[1]), Number(m[2])];
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * Parses Goonj's public "Dropping Centers" page into plain place records.
 * Page structure: <h3>City</h3> then one <div><h4>Centre name</h4> … Address / Landmark / Map / Timing …</div> per centre.
 *
 * Privacy: each block also lists a named person's phone number and email. Those are deliberately NOT
 * read or stored; the page link is kept so people can find contact details at the source.
 */
export function parseGoonjCentres(html) {
  const headings = [...html.matchAll(/<(h3|h4)\b([^>]*)>([\s\S]*?)<\/\1>/gi)]
    .filter((m) => (m[1].toLowerCase() === 'h3' ? /font-weight:\s*bold/i.test(m[2]) : /margin:\s*0;\s*padding:\s*0/i.test(m[2])));

  const places = [];
  const seen = new Map();
  let city = '';

  headings.forEach((m, i) => {
    const text = cleanText(m[3], 120);
    if (m[1].toLowerCase() === 'h3') { city = text; return; }

    const end = headings[i + 1]?.index ?? html.length;
    const block = html.slice(m.index, end);
    const address = field(block, 'Address');
    const mapMatch = /<b>\s*Map:\s*<\/b>\s*<a[^>]*href="([^"]+)"/i.exec(block);
    const mapUrl = safeHttpUrl(mapMatch?.[1]?.replace(/&amp;/g, '&'));
    const name = text || 'Dropping centre';

    // A few entries sit under an empty city heading: fall back to the centre's own name.
    const cityName = titleCase(city || name);
    const base = slug(`${cityName}-${name}`);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);

    places.push({
      externalId: n === 1 ? base : `${base}-${slug(address) || n}`,
      name: name.length > 100 ? name.slice(0, 100) : name,
      city: cityName,
      address,
      landmark: field(block, 'Landmark'),
      hours: field(block, 'Timing'),
      mapUrl,
      ...(coordsFromMapUrl(mapUrl) ?? {}),
    });
  });

  return places;
}
