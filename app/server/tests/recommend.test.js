import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { haversineKm, scoreEvent, recommend } from '../src/services/recommend.js';

describe('haversineKm', () => {
  test('Delhi -> Mumbai is about 1150 km', () => {
    const km = haversineKm(28.6139, 77.209, 19.076, 72.8777);
    assert.ok(km > 1100 && km < 1200, `got ${km}`);
  });
  test('same point is 0', () => assert.equal(haversineKm(10, 10, 10, 10), 0));
});

describe('scoreEvent', () => {
  const user = { interests: ['trees', 'Education'], lat: 28.5, lng: 77.4 };
  const base = { tags: [], category: 'x', lat: null, lng: null, capacity: 10, registered_count: 0 };

  test('interest matching is case-insensitive and counts category too', () => {
    const r = scoreEvent(user, { ...base, tags: ['Trees'], category: 'education' });
    assert.ok(r.score >= 6);
    assert.match(r.reasons[0], /trees, education|education, trees/);
  });

  test('nearby events score higher than far ones', () => {
    const near = scoreEvent(user, { ...base, tags: ['trees'], lat: 28.5, lng: 77.41 });
    const far = scoreEvent(user, { ...base, tags: ['trees'], lat: 19, lng: 72 });
    assert.ok(near.score > far.score);
  });

  test('events with no signal have no reasons', () => {
    assert.deepEqual(scoreEvent(user, base).reasons, []);
  });
});

describe('recommend', () => {
  test('drops irrelevant events and respects the limit', () => {
    const user = { interests: ['a'] };
    const events = Array.from({ length: 10 }, (_, i) => ({
      id: i, tags: i < 8 ? ['a'] : ['z'], category: 'c', capacity: 5, registered_count: 0, starts_at: new Date(2030, 0, i + 1),
    }));
    const out = recommend(user, events, 5);
    assert.equal(out.length, 5);
    assert.ok(out.every((e) => e.tags.includes('a')));
  });

  test('a nearby but unrelated event is not recommended to a user with interests', () => {
    const user = { interests: ['trees'], lat: 28.5, lng: 77.4 };
    const unrelated = { id: 1, tags: ['chess'], category: 'recreation', lat: 28.5, lng: 77.4, capacity: 5, registered_count: 0, starts_at: new Date(2030, 0, 1) };
    assert.deepEqual(recommend(user, [unrelated]), []);
  });

  test('cold start: a user with no interests gets nearby events', () => {
    const user = { interests: [], lat: 28.5, lng: 77.4 };
    const near = { id: 1, tags: [], category: 'x', lat: 28.51, lng: 77.4, capacity: 5, registered_count: 0, starts_at: new Date(2030, 0, 1) };
    const far = { ...near, id: 2, lat: 19, lng: 72 };
    assert.deepEqual(recommend(user, [near, far]).map((e) => e.id), [1]);
  });
});
