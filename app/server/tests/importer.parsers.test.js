import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  discoverEventLinks, discoverIcsLinks, extractJsonLdEvents, looksLikeIcs, parseIcs,
} from '../src/services/importer/parsers.js';
import { classify, cleanText, normalizeEvent, safeHttpUrl } from '../src/services/importer/normalize.js';
import { isPathAllowed, parseRobots } from '../src/services/importer/robots.js';
import { isPrivateIp } from '../src/services/importer/fetcher.js';

const ld = (obj) => `<html><head><script type="application/ld+json">${JSON.stringify(obj)}</script></head></html>`;

describe('JSON-LD parser', () => {
  test('reads events from @graph, ItemList and array @type, with geo and organiser', () => {
    const html = ld({
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'WebSite', name: 'ignored' },
        {
          '@type': ['Event', 'SocialEvent'], '@id': 'https://x.org/e/1', name: 'Beach Clean-up', startDate: '2030-01-10T09:00:00+05:30',
          location: { '@type': 'Place', name: 'Juhu Beach', address: { streetAddress: 'Juhu', addressLocality: 'Mumbai', addressRegion: 'MH' }, geo: { latitude: '19.0988', longitude: '72.8264' } },
          organizer: { '@type': 'Organization', name: 'Clean Coast' }, keywords: 'beach, cleanup',
        },
        { '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', item: { '@type': 'EducationEvent', name: 'Maths Camp', startDate: '2030-02-01' } }] },
      ],
    });
    const events = extractJsonLdEvents(html);
    assert.deepEqual(events.map((e) => e.title), ['Beach Clean-up', 'Maths Camp']);
    const [beach] = events;
    assert.equal(beach.city, 'Mumbai');
    assert.equal(beach.lat, 19.0988);
    assert.equal(beach.lng, 72.8264);
    assert.equal(beach.organiser, 'Clean Coast');
    assert.deepEqual(beach.keywords, ['beach', 'cleanup']);
    assert.equal(beach.startsAt.toISOString(), '2030-01-10T03:30:00.000Z');
  });

  test('skips cancelled events, events without a valid date, and malformed JSON blocks', () => {
    const good = { '@type': 'Event', name: 'Good', startDate: '2030-01-01' };
    const html = ld([good, { '@type': 'Event', name: 'Nope', startDate: '2030-01-01', eventStatus: 'https://schema.org/EventCancelled' }, { '@type': 'Event', name: 'No date' }])
      + '<script type="application/ld+json">{ this is not json</script>';
    assert.deepEqual(extractJsonLdEvents(html).map((e) => e.title), ['Good']);
  });

  test('flags online events', () => {
    const [e] = extractJsonLdEvents(ld({ '@type': 'Event', name: 'Webinar', startDate: '2030-01-01', location: { '@type': 'VirtualLocation', url: 'https://zoom.us/x' } }));
    assert.equal(e.online, true);
  });
});

describe('iCalendar parser', () => {
  const ics = [
    'BEGIN:VCALENDAR', 'X-WR-TIMEZONE:Asia/Kolkata',
    'BEGIN:VEVENT', 'UID:evt-1@ngo.test', 'SUMMARY:Blood Donation Camp', 'DESCRIPTION:Give blood\\, save lives.\\nBring ID.',
    'DTSTART;TZID=Asia/Kolkata:20301230T100000', 'LOCATION:Community Hall\\, Sector 18\\, Noida', 'GEO:28.5706;77.3272',
    'URL:https://ngo.test/blood', 'CATEGORIES:health,blood', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:evt-2', 'SUMMARY:Folded summary that is long', '  and continues here', 'DTSTART:20301231T040000Z', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:evt-3', 'SUMMARY:Cancelled one', 'STATUS:CANCELLED', 'DTSTART:20301231T040000Z', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:evt-4', 'SUMMARY:All day', 'DTSTART;VALUE=DATE:20300105', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:evt-5', 'SUMMARY:Floating time uses calendar zone', 'DTSTART:20301230T100000', 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const events = parseIcs(ics);
  const byUid = Object.fromEntries(events.map((e) => [e.id, e]));

  test('converts TZID and floating times to the right UTC instant (10:00 IST = 04:30Z)', () => {
    assert.equal(byUid['evt-1@ngo.test'].startsAt.toISOString(), '2030-12-30T04:30:00.000Z');
    assert.equal(byUid['evt-5'].startsAt.toISOString(), '2030-12-30T04:30:00.000Z');
    assert.equal(byUid['evt-2'].startsAt.toISOString(), '2030-12-31T04:00:00.000Z');
  });

  test('unescapes text, unfolds long lines, reads GEO and CATEGORIES', () => {
    const e = byUid['evt-1@ngo.test'];
    assert.equal(e.description, 'Give blood, save lives.\nBring ID.');
    assert.equal(e.address, 'Community Hall, Sector 18, Noida');
    assert.equal(e.lat, 28.5706);
    assert.deepEqual(e.keywords, ['health', 'blood']);
    assert.equal(byUid['evt-2'].title, 'Folded summary that is long and continues here');
  });

  test('skips cancelled events and accepts all-day events', () => {
    assert.equal(byUid['evt-3'], undefined);
    assert.ok(byUid['evt-4']);
  });

  test('detects calendar content', () => {
    assert.ok(looksLikeIcs('BEGIN:VCALENDAR\n', 'text/plain', 'https://x/a'));
    assert.ok(looksLikeIcs('x', 'text/calendar', 'https://x/a'));
    assert.ok(looksLikeIcs('x', '', 'https://x/feed.ics?x=1'));
    assert.ok(!looksLikeIcs('<html>', 'text/html', 'https://x/a'));
  });
});

describe('link discovery', () => {
  test('finds advertised calendar feeds', () => {
    const html = '<link rel="alternate" type="text/calendar" href="/feed.ics"><a href="/events/?ical=1&amp;x=2">Export</a><a href="/about">x</a>';
    assert.deepEqual(discoverIcsLinks(html, 'https://ngo.org/events/'), ['https://ngo.org/feed.ics', 'https://ngo.org/events/?ical=1&x=2']);
  });

  test('finds same-site event detail links only', () => {
    const html = `<a href="/event/clean-up">a</a><a href="https://ngo.org/events/food-drive/">b</a>
      <a href="https://other.org/event/x">off-site</a><a href="/events/category/health/">cat</a><a href="/about">no</a><a href="#top">anchor</a>`;
    assert.deepEqual(discoverEventLinks(html, 'https://ngo.org/events/'), ['https://ngo.org/event/clean-up', 'https://ngo.org/events/food-drive/']);
  });
});

describe('normalizeEvent', () => {
  const source = { name: 'Helping Hands', url: 'https://hh.org/events', default_city: 'Delhi' };
  const base = { title: 'Tree Plantation Drive', description: '<p>Plant <b>trees</b> &amp; learn.</p>', startsAt: new Date('2030-01-01T10:00:00Z'), url: '/e/1', venue: '', address: '', city: 'Pune', lat: null, lng: null, keywords: ['Trees', 'Green Living'], organiser: '', online: false };
  const now = new Date('2029-12-01T00:00:00Z');

  test('cleans HTML, classifies, tags, resolves link and organiser', () => {
    const row = normalizeEvent({ ...base, _base: 'https://hh.org/events' }, source, { now });
    assert.equal(row.description, 'Plant trees & learn.');
    assert.equal(row.category, 'environment');
    assert.deepEqual(row.tags, ['trees', 'green-living']);
    assert.equal(row.externalUrl, 'https://hh.org/e/1');
    assert.equal(row.organiser, 'Helping Hands');
    assert.equal(row.city, 'Pune');
  });

  test('drops past events and rejects non-http links (XSS)', () => {
    assert.equal(normalizeEvent({ ...base, startsAt: new Date('2029-01-01') }, source, { now }), null);
    assert.equal(safeHttpUrl('javascript:alert(1)'), null);
    assert.equal(safeHttpUrl('data:text/html,<script>'), null);
    const row = normalizeEvent({ ...base, url: 'javascript:alert(1)' }, source, { now });
    assert.equal(row.externalUrl, 'https://hh.org/events');
  });

  test('online events get city "Online" and no coordinates or geocoding', () => {
    const row = normalizeEvent({ ...base, city: '', online: true, lat: 1, lng: 2 }, source, { now });
    assert.equal(row.city, 'Online');
    assert.equal(row.lat, null);
    assert.equal(row.geocodeQuery, '');
  });

  test('recurring occurrences of one page get distinct ids', () => {
    const a = normalizeEvent({ ...base, startsAt: new Date('2030-01-01T10:00:00Z') }, source, { now });
    const b = normalizeEvent({ ...base, startsAt: new Date('2030-01-08T10:00:00Z') }, source, { now });
    assert.notEqual(a.externalId, b.externalId);
  });

  test('classify and cleanText basics', () => {
    assert.equal(classify('Free eye check-up and blood donation camp'), 'health');
    assert.equal(classify('Weekend tutoring for school children'), 'education');
    assert.equal(classify('zzz'), 'community');
    assert.ok(cleanText('x'.repeat(1000)).length <= 600);
    assert.equal(cleanText('<script>alert(1)</script>Hello&nbsp;<i>there</i>'), 'Hello there');
    assert.equal(cleanText('<p>Clean the <b>beach</b>.</p><p>Bring <a href="/x">gloves</a>, please!</p>'), 'Clean the beach. Bring gloves, please!');
  });
});

describe('robots.txt', () => {
  const groups = parseRobots(`
    User-agent: *
    Disallow: /private/
    Disallow: /*.pdf$
    Allow: /private/public-page
    User-agent: NGOConnect360-importer
    Disallow: /blocked-for-us
  `);

  test('our own group takes precedence over *', () => {
    assert.equal(isPathAllowed(groups, '/blocked-for-us/x'), false);
    assert.equal(isPathAllowed(groups, '/private/x'), true); // '*' rules do not apply once our group exists
  });

  test('wildcard rules, longest match and Allow overrides', () => {
    const star = parseRobots('User-agent: *\nDisallow: /private/\nDisallow: /*.pdf$\nAllow: /private/public-page');
    assert.equal(isPathAllowed(star, '/private/secret'), false);
    assert.equal(isPathAllowed(star, '/private/public-page'), true);
    assert.equal(isPathAllowed(star, '/files/a.pdf'), false);
    assert.equal(isPathAllowed(star, '/files/a.pdf.html'), true);
    assert.equal(isPathAllowed(star, '/events'), true);
  });

  test('empty Disallow allows everything', () => {
    assert.equal(isPathAllowed(parseRobots('User-agent: *\nDisallow:'), '/anything'), true);
  });
});

describe('SSRF protection', () => {
  test('classifies private and reserved addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd12::10', 'fe80::1', '::ffff:127.0.0.1', '224.0.0.1']) {
      assert.equal(isPrivateIp(ip), true, ip);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '151.101.1.1', '2606:4700:4700::1111']) {
      assert.equal(isPrivateIp(ip), false, ip);
    }
  });

  test('the fetcher refuses localhost, metadata and non-http URLs when private access is not enabled', async () => {
    const run = promisify(execFile);
    const script = `
      const { assertPublicUrl } = await import('./src/services/importer/fetcher.js');
      const out = [];
      for (const u of ['http://127.0.0.1:9/', 'http://localhost/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'file:///etc/passwd', 'ftp://x.org/']) {
        try { await assertPublicUrl(u); out.push('ALLOWED ' + u); } catch { out.push('blocked'); }
      }
      console.log(out.join(','));`;
    const { stdout } = await run(process.execPath, ['--input-type=module', '-e', script], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env, IMPORT_ALLOW_PRIVATE: '' },
    });
    assert.equal(stdout.trim(), 'blocked,blocked,blocked,blocked,blocked,blocked');
  });
});
