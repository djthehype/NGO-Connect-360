import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { boot } from './helpers.js';
import { coordsFromMapUrl, parseGoonjCentres } from '../src/services/places/goonj.js';

/* A page shaped like goonj.org/dropping-centres, including the personal contact noise we must NOT store. */
const centre = ({ name, address, landmark, map, timing = '10:00 AM - 5:00 PM' }) => `
<div><h4 style="margin: 0;padding: 0;">${name}</h4> <br><p style="margin: 0;padding: 0;"> <b>Address: </b>${address}</p> <br>
${landmark ? `<p style="margin: 0;padding: 0;"> <b>Landmark: </b>${landmark}</p> <br/>` : ''}
${map ? `<p style="margin: 0;padding: 0;"><b>Map: </b><a target="_blank" href="${map}">Click here</a></p> <br/>` : ''}
<div><b>Contact: </b><div style="display: inline-block;"><div>Sunita Saini - <a href="tel:9818029866">9818029866</a></div></div></div> <br/>
<div><b>Email: </b><div><div><a href="/cdn-cgi/l/email-protection#4f222e"><span class="__cf_email__" data-cfemail="224f43">[email&#160;protected]</span></a></div></div></div> <br/>
<p><b>Timing: </b>${timing}</p></div><hr style="margin: 20px 0;" />`;
const city = (name) => `<h3 style="font-weight: bold;">${name}</h3>`;

const FILLER = Array.from({ length: 8 }, (_, i) => centre({ name: `Filler ${i + 1}`, address: `${i + 1} Filler Road, Delhi 1100${i}0` })).join('');
const page = (body) => `<html><body><h1 class="entry-title">Dropping Centers</h1>
  <h3>Not a centre heading</h3><h4>Unstyled h4 is ignored</h4>${body}</body></html>`;

const FIXTURE = page(
  city('Delhi') +
  centre({ name: 'Bali Nagar', address: 'C-14 Bali Nagar, Near Raja Garden, West Delhi', landmark: 'Near Mother Dairy', timing: '10:00 AM - 5:00 PM (Sundays only)' }) +
  FILLER +
  city('') + centre({ name: 'Bahadurgarh', address: 'Rohtak Road, Bahadurgarh' }) +
  city('MYSORE') + centre({ name: 'MYSORE', address: 'Vijayanagar, Mysore' }) +
  city('Gurugram') +
  centre({ name: 'Gurugram', address: 'Sector 14, Gurugram' }) +
  centre({ name: 'Gurugram', address: 'Sohna Road, Gurugram' }) +
  city('Navi Mumbai') +
  centre({ name: 'Sanpada', address: 'Sector 16A, Sanpada', map: 'https://www.google.com/maps/place/EDEN/@19.0575676,73.0051747,17z/data=!3m1!4b1?entry=ttu&amp;g_ep=abc' }) +
  city('Pune') + centre({ name: 'Kothrud', address: 'Somewhere unfindable, Pune' }) +
  city('Nowhereville') + centre({ name: 'Ghost Centre', address: 'No such place' }),
);

describe('Goonj centres parser', () => {
  const places = parseGoonjCentres(FIXTURE);
  const by = (name, cityName) => places.find((p) => p.name === name && (!cityName || p.city === cityName));

  test('reads name, city, address, landmark and hours; ignores unrelated headings', () => {
    assert.equal(places.length, 16); // Bali Nagar + 8 filler + Bahadurgarh + Mysore + 2 Gurugram + Sanpada + Kothrud + Ghost Centre
    const b = by('Bali Nagar');
    assert.deepEqual([b.city, b.address, b.landmark, b.hours], ['Delhi', 'C-14 Bali Nagar, Near Raja Garden, West Delhi', 'Near Mother Dairy', '10:00 AM - 5:00 PM (Sundays only)']);
    assert.ok(!places.some((p) => /not a centre|unstyled/i.test(p.name)));
  });

  test('empty city heading falls back to the centre name; ALL-CAPS cities are tidied', () => {
    assert.equal(by('Bahadurgarh').city, 'Bahadurgarh');
    assert.equal(by('MYSORE').city, 'Mysore');
  });

  test('same-named centres in one city get distinct ids', () => {
    const g = places.filter((p) => p.city === 'Gurugram');
    assert.equal(g.length, 2);
    assert.notEqual(g[0].externalId, g[1].externalId);
  });

  test('never stores personal contact details (phone numbers, emails)', () => {
    const blob = JSON.stringify(places);
    assert.ok(!/Sunita|9818029866|tel:|protected|email/i.test(blob));
  });

  test('takes coordinates from a long Google Maps link and decodes &amp;', () => {
    const s = by('Sanpada');
    assert.equal(s.lat, 19.0575676);
    assert.equal(s.lng, 73.0051747);
    assert.ok(!s.mapUrl.includes('&amp;') && s.mapUrl.includes('&g_ep=abc'));
    assert.equal(coordsFromMapUrl('https://maps.app.goo.gl/abc123'), null, 'short links carry no coordinates');
    assert.deepEqual(coordsFromMapUrl('https://x/maps/place/Y/data=!3d28.5!4d77.2'), { lat: 28.5, lng: 77.2 });
  });
});

describe('places sync and API', () => {
  let ctx;
  let syncGoonjCentres;
  before(async () => {
    ctx = await boot();
    ({ syncGoonjCentres } = await import('../src/services/places/sync.js'));
  });
  after(() => ctx.close());

  test('geocoding queries go from specific to general', async () => {
    const { addressQueries } = await import('../src/services/places/sync.js');
    assert.deepEqual(addressQueries({ name: 'Dilli Haat', city: 'Delhi', address: 'Shop 1, Dilli Haat, Pitampura, New Delhi, Delhi 110034' }), [
      'Shop 1, Dilli Haat, Pitampura, New Delhi, Delhi 110034, India',
      'New Delhi, Delhi 110034, India'.replace('New Delhi, Delhi 110034', 'Pitampura, New Delhi, Delhi 110034'),
      'Dilli Haat, Delhi, India',
    ]);
  });

  const okRobots = async () => true;
  const fetchOf = (html, status = 200) => async () => ({ status, text: html, url: 'https://goonj.test/dropping-centres/', contentType: 'text/html' });
  // Pretend OpenStreetMap only knows Delhi addresses and the city of Pune.
  const geocode = async (q) => {
    if (/delhi/i.test(q)) return { lat: 28.6139, lng: 77.209 };
    if (q === 'Pune, India') return { lat: 18.5204, lng: 73.8567 };
    return null;
  };
  const count = async () => (await ctx.db.query('SELECT COUNT(*)::int n FROM places')).rows[0].n;

  test('first sync: source coordinates, geocoded addresses, city-level fallback, unlocated', async () => {
    const stats = await syncGoonjCentres({ fetch: fetchOf(FIXTURE), geocode, isAllowed: okRobots });
    assert.equal(stats.parsed, 16);
    assert.equal(stats.inserted, 16);
    assert.equal(stats.fromSource, 1);     // Sanpada, from its Google Maps link
    assert.equal(stats.geocoded, 9);       // Bali Nagar + 8 filler: the stub knows Delhi addresses
    assert.equal(stats.approximate, 1);    // Kothrud: only the city (Pune) is known
    assert.equal(stats.unlocated, 5);      // Bahadurgarh, Mysore, Gurugram x2, Ghost Centre
  });

  test('stored precision is honest: address vs city', async () => {
    const { rows } = await ctx.db.query(`SELECT name, lat, geo_precision FROM places WHERE name IN ('Bali Nagar','Kothrud','Ghost Centre','Sanpada')`);
    const get = (n) => rows.find((r) => r.name === n);
    assert.equal(get('Bali Nagar').geo_precision, 'address');
    assert.equal(get('Kothrud').geo_precision, 'city');
    assert.equal(get('Kothrud').lat, 18.5204);
    assert.equal(get('Ghost Centre').lat, null);
    assert.equal(get('Sanpada').lat, 19.0575676);
  });

  test('syncing again is idempotent and keeps coordinates even if geocoding now fails', async () => {
    const stats = await syncGoonjCentres({ fetch: fetchOf(FIXTURE), geocode: async () => null, isAllowed: okRobots });
    assert.equal(stats.inserted, 0);
    assert.equal(stats.updated, 16);
    assert.equal(await count(), 16);
    const { rows } = await ctx.db.query(`SELECT lat, geo_precision FROM places WHERE name = 'Kothrud'`);
    assert.equal(rows[0].lat, 18.5204);
    assert.equal(rows[0].geo_precision, 'city');
  });

  test('a page that parses to almost nothing aborts without touching existing data', async () => {
    const before = await count();
    await assert.rejects(
      syncGoonjCentres({ fetch: fetchOf(page(city('Delhi') + centre({ name: 'Only One', address: 'x' }))), geocode, isAllowed: okRobots }),
      /layout may have changed/,
    );
    assert.equal(await count(), before);
  });

  test('robots.txt and HTTP errors are respected', async () => {
    await assert.rejects(syncGoonjCentres({ fetch: fetchOf(FIXTURE), geocode, isAllowed: async () => false }), /robots\.txt/);
    await assert.rejects(syncGoonjCentres({ fetch: fetchOf('', 503), geocode, isAllowed: okRobots }), /HTTP 503/);
  });

  test('centres that disappear from the page are removed', async () => {
    const fewer = FIXTURE.replace(/<div><h4 style="margin: 0;padding: 0;">Kothrud<\/h4>[\s\S]*?<hr[^>]*\/>/, '');
    const stats = await syncGoonjCentres({ fetch: fetchOf(fewer), geocode, isAllowed: okRobots });
    assert.equal(stats.removed, 1);
    assert.equal(await count(), 15);
  });

  test('GET /api/places: radius search sorts by distance and flags approximate locations', async () => {
    const res = await request(ctx.app).get('/api/places').query({ lat: 28.6, lng: 77.2, radiusKm: 25, pageSize: 50 });
    assert.equal(res.status, 200);
    assert.ok(res.body.total >= 9);
    assert.ok(res.body.places.every((p) => p.distanceKm <= 25 && p.city === 'Delhi'));
    const d = res.body.places.map((p) => p.distanceKm);
    assert.deepEqual(d, [...d].sort((a, b) => a - b));
    assert.equal(res.body.places[0].organiser, 'Goonj');
    assert.match(res.body.places[0].sourceUrl, /dropping-centres/);

    const pune = await request(ctx.app).get('/api/places').query({ city: 'Pune' });
    assert.equal(pune.body.places.length, 0, 'removed in the previous test');
  });

  test('GET /api/places: city and text filters, pagination, and unknown ids', async () => {
    const guru = await request(ctx.app).get('/api/places').query({ city: 'gurugram' });
    assert.equal(guru.body.total, 2);
    const q = await request(ctx.app).get('/api/places').query({ q: 'raja garden' });
    assert.deepEqual(q.body.places.map((p) => p.name), ['Bali Nagar']);
    const paged = await request(ctx.app).get('/api/places').query({ pageSize: 5, page: 2 });
    assert.equal(paged.body.places.length, 5);
    assert.equal(paged.body.total, 15);
    assert.equal((await request(ctx.app).get('/api/places/999999')).status, 404);
    assert.equal((await request(ctx.app).get('/api/places/abc')).status, 400);
    const injected = await request(ctx.app).get('/api/places').query({ q: "'; DROP TABLE places; --" });
    assert.equal(injected.status, 200);
    assert.equal(await count(), 15);
  });

  test('places without coordinates never match a radius search', async () => {
    const res = await request(ctx.app).get('/api/places').query({ lat: 0, lng: 0, radiusKm: 20_000, pageSize: 50 });
    assert.ok(!res.body.places.some((p) => p.name === 'Ghost Centre'));
  });
});
