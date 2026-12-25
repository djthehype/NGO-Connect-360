import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { boot, signUp, sampleEvent, futureDate } from './helpers.js';

let ctx;
before(async () => { ctx = await boot(); });
after(() => ctx.close());

async function createEvent(ngoAgent, overrides) {
  const res = await ngoAgent.post('/api/events').send(sampleEvent(overrides));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.id;
}

describe('events: access control', () => {
  test('anonymous and volunteer users cannot create events', async () => {
    assert.equal((await request(ctx.app).post('/api/events').send(sampleEvent())).status, 401);
    const { agent } = await signUp(ctx.app);
    assert.equal((await agent.post('/api/events').send(sampleEvent())).status, 403);
  });

  test('an NGO cannot edit or delete another NGO\'s event', async () => {
    const a = await signUp(ctx.app, { role: 'ngo' });
    const b = await signUp(ctx.app, { role: 'ngo' });
    const id = await createEvent(a.agent);
    assert.equal((await b.agent.patch(`/api/events/${id}`).send({ title: 'Hijacked!' })).status, 403);
    assert.equal((await b.agent.delete(`/api/events/${id}`)).status, 403);
    assert.equal((await b.agent.get(`/api/events/${id}/attendees`)).status, 403);
  });

  test('validation rejects bad input', async () => {
    const { agent } = await signUp(ctx.app, { role: 'ngo' });
    const res = await agent.post('/api/events').send(sampleEvent({ capacity: 0, lat: 123 }));
    assert.equal(res.status, 400);
  });

  test('PATCH keeps fields that were not sent (tags are not wiped)', async () => {
    const { agent } = await signUp(ctx.app, { role: 'ngo' });
    const id = await createEvent(agent, { tags: ['a', 'b'] });
    assert.equal((await agent.patch(`/api/events/${id}`).send({ title: 'Renamed event' })).status, 204);
    const { body } = await request(ctx.app).get(`/api/events/${id}`);
    assert.equal(body.event.title, 'Renamed event');
    assert.deepEqual(body.event.tags, ['a', 'b']);
  });
});

describe('events: search and nearby', () => {
  let ngo;
  before(async () => {
    // Search assertions count results, so start from an empty events table.
    await ctx.db.query('TRUNCATE registrations, events, ngos, users RESTART IDENTITY CASCADE');
    ngo = await signUp(ctx.app, { role: 'ngo', orgName: 'Search Org' });
    await createEvent(ngo.agent, { title: 'Delhi River Clean', category: 'environment', city: 'Delhi', lat: 28.6139, lng: 77.209 });
    await createEvent(ngo.agent, { title: 'Mumbai Beach Clean', category: 'environment', city: 'Mumbai', lat: 19.076, lng: 72.8777 });
    await createEvent(ngo.agent, { title: 'Kids Reading Hour', category: 'education', city: 'Delhi', lat: 28.62, lng: 77.2 });
    await createEvent(ngo.agent, { title: 'No Location Event', category: 'health', city: 'Online', lat: null, lng: null });
  });

  test('filters by category and free-text', async () => {
    const cat = await request(ctx.app).get('/api/events').query({ category: 'education' });
    assert.deepEqual(cat.body.events.map((e) => e.title), ['Kids Reading Hour']);
    const q = await request(ctx.app).get('/api/events').query({ q: 'mumbai' });
    assert.deepEqual(q.body.events.map((e) => e.title), ['Mumbai Beach Clean']);
  });

  test('radius search returns only events within range, sorted by distance', async () => {
    const res = await request(ctx.app).get('/api/events')
      .query({ lat: 28.61, lng: 77.2, radiusKm: 50, sort: 'distance' });
    const titles = res.body.events.map((e) => e.title);
    assert.deepEqual(titles.sort(), ['Delhi River Clean', 'Kids Reading Hour'].sort());
    assert.ok(res.body.events.every((e) => e.distanceKm < 50));
    assert.ok(res.body.events[0].distanceKm <= res.body.events[1].distanceKm);
  });

  test('a large radius includes far events but never events without coordinates', async () => {
    const res = await request(ctx.app).get('/api/events').query({ lat: 28.61, lng: 77.2, radiusKm: 5000 });
    const titles = res.body.events.map((e) => e.title);
    assert.ok(titles.includes('Mumbai Beach Clean'));
    assert.ok(!titles.includes('No Location Event'));
  });

  test('search input is parameterised (SQL injection attempt is just a string)', async () => {
    const res = await request(ctx.app).get('/api/events').query({ q: "'; DROP TABLE events; --" });
    assert.equal(res.status, 200);
    assert.equal(res.body.events.length, 0);
    assert.equal((await request(ctx.app).get('/api/events')).status, 200);
  });

  test('pagination reports total and respects pageSize', async () => {
    const res = await request(ctx.app).get('/api/events').query({ pageSize: 2, page: 1 });
    assert.equal(res.body.events.length, 2);
    assert.ok(res.body.total >= 4);
  });
});

describe('registration', () => {
  test('capacity is enforced and cancelling frees a seat', async () => {
    const ngo = await signUp(ctx.app, { role: 'ngo' });
    const id = await createEvent(ngo.agent, { capacity: 2 });
    const v = await Promise.all([signUp(ctx.app), signUp(ctx.app), signUp(ctx.app)]);

    assert.equal((await v[0].agent.post(`/api/events/${id}/register`)).status, 201);
    assert.equal((await v[1].agent.post(`/api/events/${id}/register`)).status, 201);
    const full = await v[2].agent.post(`/api/events/${id}/register`);
    assert.equal(full.status, 409);
    assert.match(full.body.error, /full/i);

    assert.equal((await v[0].agent.delete(`/api/events/${id}/register`)).status, 204);
    assert.equal((await v[2].agent.post(`/api/events/${id}/register`)).status, 201);
  });

  test('concurrent sign-ups never oversell the last seat', async () => {
    const ngo = await signUp(ctx.app, { role: 'ngo' });
    const id = await createEvent(ngo.agent, { capacity: 3 });
    const volunteers = await Promise.all(Array.from({ length: 10 }, () => signUp(ctx.app)));

    const results = await Promise.all(volunteers.map((v) => v.agent.post(`/api/events/${id}/register`)));
    assert.equal(results.filter((r) => r.status === 201).length, 3);
    assert.equal(results.filter((r) => r.status === 409).length, 7);

    const { rows } = await ctx.db.query('SELECT COUNT(*)::int AS n FROM registrations WHERE event_id = $1', [id]);
    assert.equal(rows[0].n, 3);
  });

  test('double registration is rejected; NGOs cannot register; past events are closed', async () => {
    const ngo = await signUp(ctx.app, { role: 'ngo' });
    const id = await createEvent(ngo.agent);
    const v = await signUp(ctx.app);
    assert.equal((await v.agent.post(`/api/events/${id}/register`)).status, 201);
    assert.equal((await v.agent.post(`/api/events/${id}/register`)).status, 409);
    assert.equal((await ngo.agent.post(`/api/events/${id}/register`)).status, 403);

    const past = await createEvent(ngo.agent);
    await ctx.db.query(`UPDATE events SET starts_at = now() - interval '1 day' WHERE id = $1`, [past]);
    assert.equal((await v.agent.post(`/api/events/${past}/register`)).status, 400);
  });

  test('NGO sees attendees and cannot cut capacity below sign-ups', async () => {
    const ngo = await signUp(ctx.app, { role: 'ngo' });
    const id = await createEvent(ngo.agent, { capacity: 5 });
    const [v1, v2] = await Promise.all([signUp(ctx.app), signUp(ctx.app)]);
    await v1.agent.post(`/api/events/${id}/register`);
    await v2.agent.post(`/api/events/${id}/register`);

    const att = await ngo.agent.get(`/api/events/${id}/attendees`);
    assert.equal(att.body.attendees.length, 2);
    assert.equal((await ngo.agent.patch(`/api/events/${id}`).send({ capacity: 1 })).status, 409);
    assert.equal((await ngo.agent.patch(`/api/events/${id}`).send({ capacity: 2, startsAt: futureDate(3) })).status, 204);
  });
});

describe('dashboards and recommendations', () => {
  test('recommendations rank by interests and proximity, with reasons', async () => {
    const ngo = await signUp(ctx.app, { role: 'ngo' });
    await createEvent(ngo.agent, { title: 'Tree Plantation', category: 'environment', tags: ['trees'], lat: 28.53, lng: 77.39 });
    await createEvent(ngo.agent, { title: 'Chess Club', category: 'recreation', tags: ['games'], lat: 28.53, lng: 77.39 });
    await createEvent(ngo.agent, { title: 'Far Tree Event', category: 'environment', tags: ['trees'], lat: 19.07, lng: 72.87 });
    const v = await signUp(ctx.app, { interests: ['trees', 'environment'], lat: 28.5355, lng: 77.391 });

    const res = await v.agent.get('/api/me/recommendations');
    assert.equal(res.status, 200);
    const titles = res.body.recommendations.map((r) => r.title);
    assert.equal(titles[0], 'Tree Plantation');
    assert.ok(titles.includes('Far Tree Event'));
    assert.ok(titles.indexOf('Tree Plantation') < titles.indexOf('Far Tree Event'));
    assert.ok(!titles.includes('Chess Club'));
    assert.ok(res.body.recommendations[0].reasons.length >= 1);
  });

  test('NGO dashboard aggregates registrations and fill rate', async () => {
    const ngo = await signUp(ctx.app, { role: 'ngo' });
    const id = await createEvent(ngo.agent, { capacity: 4 });
    const v = await signUp(ctx.app);
    await v.agent.post(`/api/events/${id}/register`);

    const res = await ngo.agent.get('/api/me/ngo/dashboard');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.stats, { totalEvents: 1, upcomingEvents: 1, totalRegistrations: 1, fillRate: 25 });
    assert.equal((await v.agent.get('/api/me/ngo/dashboard')).status, 403);
  });

  test('volunteer sees their registrations', async () => {
    const ngo = await signUp(ctx.app, { role: 'ngo' });
    const id = await createEvent(ngo.agent, { title: 'My Event Title' });
    const v = await signUp(ctx.app);
    await v.agent.post(`/api/events/${id}/register`);
    const res = await v.agent.get('/api/me/registrations');
    assert.deepEqual(res.body.registrations.map((r) => r.title), ['My Event Title']);
  });
});
