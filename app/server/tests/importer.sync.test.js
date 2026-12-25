import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import request from 'supertest';
import { boot, signUp } from './helpers.js';

const iso = (days) => new Date(Date.now() + days * 86_400_000).toISOString();
const icsDate = (days) => iso(days).replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const ldPage = (events) =>
  `<html><body><script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': events })}</script></body></html>`;

// ---- a tiny fake NGO website, mutable between syncs ----
const site = { pages: {} };
let server;
let origin;
const hits = [];

before(async () => {
  server = http.createServer((req, res) => {
    hits.push(req.url);
    const page = site.pages[req.url.split('?')[0]];
    if (page === undefined) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'Content-Type': page.type ?? 'text/html' }).end(page.body ?? page);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));

let ctx;
let syncSource;
before(async () => {
  ctx = await boot();
  ({ syncSource } = await import('../src/services/importer/sync.js'));
});
after(() => ctx.close());

const deps = (extra = {}) => ({ sleep: async () => {}, geocode: async () => null, ...extra });
const addSource = async (path, extra = {}) => {
  const { rows } = await ctx.db.query(
    `INSERT INTO event_sources (name, url, default_city, default_lat, default_lng) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [extra.name ?? 'Clean Coast Trust', `${origin}${path}`, extra.city ?? null, extra.lat ?? null, extra.lng ?? null],
  );
  return rows[0];
};
const listApi = async (query = {}) => (await request(ctx.app).get('/api/events').query({ pageSize: 50, ...query })).body.events;

describe('importing from a JSON-LD page', () => {
  let source;
  before(async () => {
    site.pages['/robots.txt'] = 'User-agent: *\nDisallow: /private/\n';
    site.pages['/events'] = ldPage([
      { '@type': 'Event', '@id': `${origin}/e/1`, name: 'Juhu Beach Clean-up', description: '<p>Join us &amp; clean the <b>beach</b>.</p>', startDate: iso(5), url: '/e/1',
        location: { '@type': 'Place', name: 'Juhu Beach', address: { addressLocality: 'Mumbai' }, geo: { latitude: 19.0988, longitude: 72.8264 } },
        organizer: { name: 'Clean Coast Trust' }, keywords: 'beach, cleanup' },
      { '@type': 'SocialEvent', name: 'Winter Blanket Drive', description: 'Distribute blankets to families in need across the city.', startDate: iso(8), url: '/e/2',
        location: { '@type': 'Place', name: 'Community Hall', address: '12 MG Road, Pune' } },
      { '@type': 'Event', name: 'Cancelled Thing', startDate: iso(3), eventStatus: 'https://schema.org/EventCancelled' },
      { '@type': 'Event', name: 'Already Over', startDate: iso(-30) },
      { '@type': 'Event', name: 'Evil Link Event', startDate: iso(4), url: 'javascript:alert(document.cookie)', location: { name: 'Hall' } },
      { '@type': 'Event', name: 'Online Webinar', startDate: iso(6), location: { '@type': 'VirtualLocation', url: 'https://zoom.us/x' } },
    ]);
    source = await addSource('/events', { name: 'Coastal Cleanup Collective' });
  });

  test('first sync imports upcoming events and skips cancelled/past ones', async () => {
    const geocodeCalls = [];
    const stats = await syncSource(source, deps({ geocode: async (q) => { geocodeCalls.push(q); return { lat: 18.5204, lng: 73.8567 }; } }));
    assert.equal(stats.error, undefined);
    assert.equal(stats.via, 'json-ld');
    assert.equal(stats.inserted, 4);
    assert.equal(stats.skipped, 1, 'Already Over is skipped; the cancelled event is dropped earlier, by the parser');
    assert.equal(stats.geocoded, 2, 'address-only events are geocoded (Evil Link + Winter Blanket)');
    assert.ok(geocodeCalls.some((q) => q.includes('12 MG Road, Pune')));
    assert.ok(!geocodeCalls.some((q) => /zoom|beach/i.test(q)), 'online events and events with coordinates are not geocoded');
  });

  test('imported events appear in the public API, clearly marked, with no seat limit', async () => {
    const events = await listApi();
    const beach = events.find((e) => e.title === 'Juhu Beach Clean-up');
    assert.equal(beach.external, true);
    assert.equal(beach.source.name, 'Coastal Cleanup Collective', 'where we imported it from');
    assert.equal(beach.source.url, `${origin}/e/1`);
    assert.equal(beach.capacity, null);
    assert.equal(beach.seatsLeft, null);
    assert.equal(beach.description, 'Join us & clean the beach.');
    assert.equal(beach.category, 'environment');
    assert.equal(beach.city, 'Mumbai');
    assert.deepEqual(beach.tags, ['beach', 'cleanup']);
    assert.equal(beach.ngo.id, null);
    assert.equal(beach.ngo.name, 'Clean Coast Trust', 'the event\'s own organizer wins over the source name');
  });

  test('a javascript: link is never stored; online events have no coordinates', async () => {
    const events = await listApi();
    const evil = events.find((e) => e.title === 'Evil Link Event');
    assert.equal(evil.source.url, `${origin}/events`, 'falls back to the page URL');
    const online = events.find((e) => e.title === 'Online Webinar');
    assert.equal(online.city, 'Online');
    assert.equal(online.lat, null);
    assert.ok(!events.some((e) => ['Cancelled Thing', 'Already Over'].includes(e.title)));
  });

  test('imported events take part in search, radius search and organiser search', async () => {
    assert.deepEqual((await listApi({ q: 'Clean Coast' })).map((e) => e.title), ['Juhu Beach Clean-up']);
    const near = await listApi({ lat: 19.1, lng: 72.83, radiusKm: 20, sort: 'distance' });
    assert.deepEqual(near.map((e) => e.title), ['Juhu Beach Clean-up']);
    assert.ok(near[0].distanceKm < 5);
  });

  test('syncing again is idempotent: no duplicates', async () => {
    const stats = await syncSource(source, deps());
    assert.equal(stats.inserted, 0);
    assert.equal(stats.updated, 4);
    assert.equal(stats.removed, 0);
    const { rows } = await ctx.db.query('SELECT COUNT(*)::int AS n FROM events WHERE source_id = $1', [source.id]);
    assert.equal(rows[0].n, 4);
  });

  test('edits on the NGO site update the same row; events the NGO removes disappear', async () => {
    const graph = JSON.parse(site.pages['/events'].match(/>(\{.*\})</s)[1])['@graph'];
    graph[0].name = 'Juhu Beach Mega Clean-up'; // same @id => same event, new title
    site.pages['/events'] = ldPage(graph.filter((e) => e.name !== 'Winter Blanket Drive'));

    const stats = await syncSource(source, deps());
    assert.equal(stats.removed, 1);
    assert.equal(stats.inserted, 0);
    const titles = (await listApi()).map((e) => e.title);
    assert.ok(titles.includes('Juhu Beach Mega Clean-up'));
    assert.ok(!titles.includes('Juhu Beach Clean-up'));
    assert.ok(!titles.includes('Winter Blanket Drive'));
  });

  test('a page that suddenly yields nothing (site redesign) does NOT wipe existing events', async () => {
    const before = (await listApi()).length;
    site.pages['/events'] = '<html><body>We redesigned! No structured data yet.</body></html>';
    const stats = await syncSource(source, deps());
    assert.equal(stats.found, 0);
    assert.equal(stats.removed, 0);
    assert.equal((await listApi()).length, before);
    const { rows } = await ctx.db.query('SELECT last_status FROM event_sources WHERE id = $1', [source.id]);
    assert.equal(rows[0].last_status, 'no events found');
  });
});

describe('source problems are recorded, not thrown', () => {
  test('robots.txt disallowed paths are not fetched', async () => {
    site.pages['/private/events'] = ldPage([{ '@type': 'Event', name: 'Secret Event', startDate: iso(5) }]);
    const source = await addSource('/private/events', { name: 'Blocked Org' });
    hits.length = 0;
    const stats = await syncSource(source, deps());
    assert.match(stats.error, /robots\.txt/);
    assert.ok(!hits.includes('/private/events'), 'the page itself was never requested');
    assert.ok(!(await listApi()).some((e) => e.title === 'Secret Event'));
    const { rows } = await ctx.db.query('SELECT last_status, last_error FROM event_sources WHERE id = $1', [source.id]);
    assert.equal(rows[0].last_status, 'error');
    assert.match(rows[0].last_error, /robots/);
  });

  test('HTTP errors are reported on the source', async () => {
    const source = await addSource('/does-not-exist', { name: 'Missing Org' });
    const stats = await syncSource(source, deps());
    assert.match(stats.error, /HTTP 404/);
  });
});

describe('other input formats', () => {
  test('an .ics calendar feed (uses GEO coordinates, no geocoding needed)', async () => {
    site.pages['/cal.ics'] = {
      type: 'text/calendar',
      body: [
        'BEGIN:VCALENDAR', 'VERSION:2.0',
        'BEGIN:VEVENT', 'UID:blood-1@ngo.test', 'SUMMARY:Blood Donation Camp', 'DESCRIPTION:Give blood\\, save lives.',
        `DTSTART:${icsDate(9)}`, 'LOCATION:Community Hall\\, Sector 18\\, Noida', 'GEO:28.5706;77.3272', 'URL:https://ngo.test/blood', 'CATEGORIES:health', 'END:VEVENT',
        'BEGIN:VEVENT', 'UID:yoga-2@ngo.test', 'SUMMARY:Community Yoga Morning', `DTSTART:${icsDate(11)}`, 'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n'),
    };
    const source = await addSource('/cal.ics', { name: 'Calendar Org', city: 'Noida' });
    const geocode = async () => { throw new Error('should not be called for events with GEO or no location'); };
    const stats = await syncSource(source, deps({ geocode: async (q) => (q ? geocode() : null) }));
    // the Yoga event has no location at all, so it never reaches the geocoder
    assert.equal(stats.via, 'ics');
    assert.equal(stats.inserted, 2);
    const blood = (await listApi({ q: 'Blood Donation' }))[0];
    assert.equal(blood.lat, 28.5706);
    assert.equal(blood.category, 'health');
    assert.equal(blood.source.url, 'https://ngo.test/blood');
    assert.equal(blood.description, 'Give blood, save lives.');
  });

  test('a listing page with no structured data is crawled one level deep for event pages', async () => {
    site.pages['/listing'] = '<html><body><a href="/event/tree-walk">Tree walk</a><a href="/event/food-drive/">Food drive</a><a href="/about">About</a></body></html>';
    site.pages['/event/tree-walk'] = ldPage([{ '@type': 'Event', name: 'Heritage Tree Walk', startDate: iso(12), location: { name: 'Lodhi Garden', address: { addressLocality: 'Delhi' }, geo: { latitude: 28.5931, longitude: 77.2197 } } }]);
    site.pages['/event/food-drive/'] = ldPage([{ '@type': 'Event', name: 'Community Food Drive', startDate: iso(13), location: { name: 'Hall', address: { addressLocality: 'Delhi' }, geo: { latitude: 28.6, longitude: 77.2 } } }]);
    const source = await addSource('/listing', { name: 'Listing Org' });
    const stats = await syncSource(source, deps());
    assert.equal(stats.via, 'event-pages');
    assert.equal(stats.inserted, 2);
    const walk = (await listApi({ q: 'Heritage Tree Walk' }))[0];
    assert.equal(walk.source.url, `${origin}/event/tree-walk`, 'links to the individual event page');
  });
});

describe('locations', () => {
  test('events with no location info use the source default; unresolvable addresses stay unlocated', async () => {
    site.pages['/nowhere'] = ldPage([
      { '@type': 'Event', name: 'Event Without Any Location', startDate: iso(5) },
      { '@type': 'Event', name: 'Event At Unknown Address', startDate: iso(6), location: { name: 'Mystery Hall', address: 'Nowhere Lane 99' } },
    ]);
    const source = await addSource('/nowhere', { name: 'Home Base Org', city: 'Delhi', lat: 28.6139, lng: 77.209 });
    const stats = await syncSource(source, deps());
    assert.equal(stats.unlocated, 1);
    const events = await listApi({ q: 'Event ' });
    assert.equal(events.find((e) => e.title === 'Event Without Any Location').lat, 28.6139);
    assert.equal(events.find((e) => e.title === 'Event At Unknown Address').lat, null);
  });

  test('geocoding results are cached in the database (including "not found")', async () => {
    const { geocodeAddress } = await import('../src/services/importer/geocode.js');
    await ctx.db.query(`INSERT INTO geocode_cache (query, lat, lng) VALUES ('cached place, delhi', 28.6, 77.2), ('nowhere land', NULL, NULL)`);
    assert.deepEqual(await geocodeAddress('Cached Place, Delhi'), { lat: 28.6, lng: 77.2 }); // no network call: served from cache
    assert.equal(await geocodeAddress('Nowhere Land'), null);
    assert.equal(await geocodeAddress('   '), null);
  });
});

describe('volunteers and imported events', () => {
  let importedId;
  before(async () => {
    site.pages['/rec'] = ldPage([{ '@type': 'Event', name: 'Mangrove Tree Planting', description: 'Plant mangrove trees with local fishers.', startDate: iso(7), keywords: 'trees',
      location: { name: 'Vikhroli Creek', address: { addressLocality: 'Mumbai' }, geo: { latitude: 19.1, longitude: 72.93 } } }]);
    const source = await addSource('/rec', { name: 'Mangrove Trust' });
    await syncSource(source, deps());
    importedId = (await listApi({ q: 'Mangrove' }))[0].id;
  });

  test('registering for an imported event is refused with a pointer to the organiser', async () => {
    const v = await signUp(ctx.app);
    const res = await v.agent.post(`/api/events/${importedId}/register`);
    assert.equal(res.status, 400);
    assert.match(res.body.error, /another organisation/i);
    assert.equal((await v.agent.get('/api/me/registrations')).body.registrations.length, 0);
  });

  test('imported events are recommended like any other (interest + distance), with a source link', async () => {
    const v = await signUp(ctx.app, { interests: ['trees'], lat: 19.07, lng: 72.88 });
    const rec = (await v.agent.get('/api/me/recommendations')).body.recommendations.find((r) => r.id === importedId);
    assert.ok(rec, 'imported event is recommended');
    assert.equal(rec.external, true);
    assert.equal(rec.source.name, 'Mangrove Trust');
    assert.ok(rec.reasons.some((r) => /trees/.test(r)));
  });

  test('NGO accounts cannot edit or delete imported events', async () => {
    const ngo = await signUp(ctx.app, { role: 'ngo' });
    assert.ok([403, 404].includes((await ngo.agent.patch(`/api/events/${importedId}`).send({ title: 'Hijacked title' })).status));
    assert.ok([403, 404].includes((await ngo.agent.delete(`/api/events/${importedId}`)).status));
    assert.ok((await listApi({ q: 'Mangrove' })).length === 1);
  });

  test('removing a source removes its events', async () => {
    const { rows } = await ctx.db.query(`SELECT id FROM event_sources WHERE name = 'Mangrove Trust'`);
    await ctx.db.query('DELETE FROM event_sources WHERE id = $1', [rows[0].id]);
    assert.equal((await listApi({ q: 'Mangrove' })).length, 0);
  });
});
