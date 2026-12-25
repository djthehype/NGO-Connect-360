import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CITIES, api, getLocation, toQuery } from '../api.js';
import CityPicker from '../components/CityPicker.jsx';
import EventCard from '../components/EventCard.jsx';
import PlaceCard from '../components/PlaceCard.jsx';

const PAGE_SIZE = 9;

export default function Home() {
  const [params] = useSearchParams();
  const [tab, setTab] = useState(params.get('tab') === 'places' ? 'places' : 'events');
  const [filters, setFilters] = useState({ q: '', category: '', radiusKm: '25' });
  const [applied, setApplied] = useState({ q: '', category: '' });
  const [where, setWhere] = useState(null); // { lat, lng, label, city? } once the user shares a location or picks a city
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ items: [], total: 0 });
  const [categories, setCategories] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState('');

  useEffect(() => {
    api.get('/events/categories').then((d) => setCategories(d.categories)).catch(() => {});
  }, []);

  useEffect(() => {
    let ignore = false;
    setStatus('loading');
    const geo = where && { lat: where.lat, lng: where.lng, radiusKm: filters.radiusKm, sort: 'distance' };
    const query = toQuery(
      tab === 'events'
        ? { ...applied, page, pageSize: PAGE_SIZE, ...geo }
        : { q: applied.q, page, pageSize: PAGE_SIZE, ...(where && { lat: where.lat, lng: where.lng, radiusKm: filters.radiusKm }) },
    );
    api.get(`/${tab === 'events' ? 'events' : 'places'}?${query}`)
      .then((d) => { if (!ignore) { setData({ items: d.events ?? d.places, total: d.total }); setStatus('ready'); } })
      .catch((e) => { if (!ignore) { setError(e.message); setStatus('error'); } });
    return () => { ignore = true; };
  }, [tab, applied, page, where, filters.radiusKm]);

  const search = (e) => {
    e.preventDefault();
    setPage(1);
    setApplied({ q: filters.q, category: filters.category });
  };

  const switchTab = (next) => { setTab(next); setPage(1); setError(''); };

  const toggleNearMe = async () => {
    if (where) { setWhere(null); setPage(1); return; }
    try {
      setError('');
      const c = await getLocation();
      setWhere({ ...c, label: 'your location' });
      setPage(1);
    } catch (e) {
      setError(e.message);
    }
  };

  const pickCity = (name) => {
    const c = CITIES.find((x) => x.name === name);
    if (!c) return;
    setError('');
    setWhere({ lat: c.lat, lng: c.lng, label: c.name, city: c.name });
    setPage(1);
  };

  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));

  return (
    <>
      <section className="hero">
        <h1>Find a cause. Show up. Make a difference.</h1>
        <p>Browse volunteering events from NGOs near you, sign up in one click, and get recommendations based on what you care about.</p>
      </section>

      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'events'} className={tab === 'events' ? 'on' : ''} onClick={() => switchTab('events')}>
          Events
        </button>
        <button role="tab" aria-selected={tab === 'places'} className={tab === 'places' ? 'on' : ''} onClick={() => switchTab('places')}>
          Donation centres
        </button>
      </div>

      <form className="filters card" onSubmit={search}>
        <input
          type="search" placeholder={tab === 'events' ? 'Search events, NGOs…' : 'Search centres, areas, cities…'}
          value={filters.q} aria-label="Search"
          onChange={(e) => setFilters({ ...filters, q: e.target.value })}
        />
        {tab === 'events' && (
          <select
            value={filters.category} aria-label="Category"
            onChange={(e) => { setFilters({ ...filters, category: e.target.value }); setApplied({ q: filters.q, category: e.target.value }); setPage(1); }}
          >
            <option value="">All categories</option>
            {categories.map((c) => <option key={c.category} value={c.category}>{c.category} ({c.count})</option>)}
          </select>
        )}
        <button className="btn btn-primary" type="submit">Search</button>
        <button type="button" className={`btn ${where ? 'btn-primary' : 'btn-outline'}`} onClick={toggleNearMe}>
          📍 {where ? `Near ${where.label} ✕` : 'Near me'}
        </button>
        <CityPicker onPick={pickCity} current={where?.city} />
        {where && (
          <select value={filters.radiusKm} aria-label="Radius" onChange={(e) => setFilters({ ...filters, radiusKm: e.target.value })}>
            {[10, 25, 50, 100, 500].map((r) => <option key={r} value={r}>within {r} km</option>)}
          </select>
        )}
      </form>

      {tab === 'places' && (
        <p className="muted small">
          Permanent places where you can drop off donations or get involved, listed from Goonj's public page, with a link back to each.
        </p>
      )}

      {error && <p className="alert" role="alert">{error}</p>}
      {status === 'loading' && <p className="muted">Loading…</p>}
      {status === 'ready' && data.items.length === 0 && (
        <p className="empty card">
          {tab === 'events'
            ? 'No events match your search. Try widening the radius, choosing another city or clearing filters.'
            : 'No centres match. Try widening the radius or choosing another city.'}
        </p>
      )}

      <div className="grid">
        {tab === 'events'
          ? data.items.map((ev) => <EventCard key={ev.id} event={ev} />)
          : data.items.map((p) => <PlaceCard key={p.id} place={p} />)}
      </div>

      {pages > 1 && (
        <div className="pager">
          <button className="btn btn-outline btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>← Prev</button>
          <span>Page {page} of {pages}</span>
          <button className="btn btn-outline btn-sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next →</button>
        </div>
      )}
    </>
  );
}
