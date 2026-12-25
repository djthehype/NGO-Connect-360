import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CITIES, api, formatDate, getLocation, splitList, toQuery } from '../api.js';
import CityPicker from '../components/CityPicker.jsx';
import PlaceCard from '../components/PlaceCard.jsx';
import { useAuth } from '../auth.jsx';
import EventCard, { ExternalLink } from '../components/EventCard.jsx';

export default function Dashboard() {
  const { user } = useAuth();
  return user.role === 'ngo' ? <NgoDashboard /> : <VolunteerDashboard />;
}

/* ---------------- Volunteer ---------------- */

function VolunteerDashboard() {
  const { user, setUser } = useAuth();
  const [regs, setRegs] = useState([]);
  const [recs, setRecs] = useState([]);
  const [interests, setInterests] = useState(user.interests.join(', '));
  const [msg, setMsg] = useState(null); // { text, error? }
  const [radius, setRadius] = useState(25); // shared by 'events near you' and 'centres near you'
  const fail = (e) => setMsg({ text: e.message, error: true });

  const load = useCallback(async () => {
    const [r, c] = await Promise.all([api.get('/me/registrations'), api.get('/me/recommendations')]);
    setRegs(r.registrations);
    setRecs(c.recommendations);
  }, []);
  useEffect(() => { load().catch((e) => setMsg({ text: e.message, error: true })); }, [load]);

  const save = async (patch, okMsg) => {
    try {
      const d = await api.patch('/auth/me', patch);
      setUser(d.user);
      setMsg({ text: okMsg });
      await load();
    } catch (e) { fail(e); }
  };

  const saveLocation = async () => {
    setMsg(null);
    try { await save(await getLocation(), 'Location saved. Events near you are updated below.'); }
    catch (e) { fail(e); }
  };

  const chooseCity = (name) => {
    const c = CITIES.find((x) => x.name === name);
    if (c) save({ city: c.name, lat: c.lat, lng: c.lng }, `Location set to ${c.name}. Events near you are updated below.`);
  };

  return (
    <>
      <h1>Hi {user.name.split(' ')[0]} 👋</h1>

      <section className="card">
        <h2>Your interests</h2>
        <p className="muted small">We use these (and your location) to recommend events. No black box — every suggestion shows why.</p>
        <div className="row gap wrap">
          <input value={interests} onChange={(e) => setInterests(e.target.value)} placeholder="environment, teaching, health" aria-label="Interests" />
          <button className="btn btn-primary btn-sm" onClick={() => save({ interests: splitList(interests) }, 'Interests updated.')}>Save</button>
          <button className="btn btn-outline btn-sm" onClick={saveLocation}>
            📍 {user.lat != null ? 'Update my location' : 'Use my location'}
          </button>
          <CityPicker onPick={chooseCity} current={user.city} />
        </div>
        {msg && <p className={msg.error ? 'alert' : 'small success'} role={msg.error ? 'alert' : 'status'}>{msg.text}</p>}
      </section>

      <NearbyEvents onUseLocation={saveLocation} onPickCity={chooseCity} onChanged={load} radius={radius} onRadius={setRadius} />
      <NearbyPlaces radius={radius} />

      <h2>Recommended for you</h2>
      {recs.length === 0 ? (
        <p className="empty card">Add a few interests above to get personalised recommendations. <Link to="/">Browse all events</Link></p>
      ) : (
        <div className="grid">
          {recs.map((e) => (
            <EventCard key={e.id} event={e}>
              <ul className="reasons">{e.reasons.map((r) => <li key={r}>✨ {r}</li>)}</ul>
            </EventCard>
          ))}
        </div>
      )}

      <h2>My registrations</h2>
      {regs.length === 0 ? (
        <p className="empty card">You haven't registered for anything yet. <Link to="/">Find an event</Link></p>
      ) : (
        <div className="grid">{regs.map((e) => <EventCard key={e.id} event={{ ...e, isRegistered: true }} />)}</div>
      )}
    </>
  );
}

/**
 * Every upcoming event (from any NGO) within `radius` km of the volunteer's saved location,
 * nearest first, with inline register / cancel. It re-queries by itself whenever the saved
 * coordinates or the radius change, so updating your location refreshes the list with no reload.
 */
const RADII = [10, 25, 50, 100, 500];

function NearbyEvents({ onUseLocation, onPickCity, onChanged, radius, onRadius }) {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [version, setVersion] = useState(0); // bump to force a refetch after register / cancel
  const hasLocation = user.lat != null && user.lng != null;

  useEffect(() => {
    if (!hasLocation) { setData(null); return undefined; }
    let ignore = false; // drop stale responses if location/radius changed mid-request
    const query = toQuery({ lat: user.lat, lng: user.lng, radiusKm: radius, sort: 'distance', pageSize: 12 });
    api.get(`/events?${query}`)
      .then((d) => { if (!ignore) { setData(d); setError(''); } })
      .catch((e) => { if (!ignore) setError(e.message); });
    return () => { ignore = true; };
  }, [hasLocation, user.lat, user.lng, radius, version]);

  const toggle = async (ev) => {
    setBusyId(ev.id); setError('');
    try {
      if (ev.isRegistered) await api.del(`/events/${ev.id}/register`);
      else await api.post(`/events/${ev.id}/register`);
      setVersion((v) => v + 1);
      await onChanged();
    } catch (e) { setError(e.message); }
    finally { setBusyId(null); }
  };

  return (
    <>
      <div className="row between wrap">
        <h2>Events near you</h2>
        {hasLocation && (
          <label className="small row gap">
            Within
            <select value={radius} onChange={(e) => onRadius(Number(e.target.value))} aria-label="Search radius" style={{ width: 'auto' }}>
              {RADII.map((r) => <option key={r} value={r}>{r} km</option>)}
            </select>
          </label>
        )}
      </div>

      {!hasLocation ? (
        <div className="empty card">
          <p>Share your location to see every volunteering event around you.</p>
          <div className="row gap wrap" style={{ justifyContent: 'center' }}>
            <button className="btn btn-primary btn-sm" onClick={onUseLocation}>📍 Use my location</button>
            <CityPicker onPick={onPickCity} />
          </div>
        </div>
      ) : (
        <>
          {error && <p className="alert" role="alert">{error}</p>}
          {data && (
            <p className="muted small">
              {data.total === 0
                ? `No upcoming events within ${radius} km of your saved location.`
                : `${data.total} upcoming event${data.total === 1 ? '' : 's'} within ${radius} km${data.total > data.events.length ? ` (showing the nearest ${data.events.length})` : ''}, nearest first.`}
              {data.total === 0 && radius < 500 && ' Try a wider radius.'}
            </p>
          )}
          <div className="grid">
            {data?.events.map((ev) => {
              const full = ev.seatsLeft === 0 && !ev.isRegistered;
              return (
                <EventCard key={ev.id} event={ev}>
                  {ev.external ? (
                    <ExternalLink event={ev} className="btn btn-sm btn-outline nearby-action" />
                  ) : (
                    <button
                      className={`btn btn-sm ${ev.isRegistered ? 'btn-outline' : 'btn-primary'} nearby-action`}
                      disabled={busyId === ev.id || full}
                      onClick={() => toggle(ev)}
                    >
                      {ev.isRegistered ? 'Cancel registration' : full ? 'Event is full' : 'Volunteer for this'}
                    </button>
                  )}
                </EventCard>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}

/** Permanent donation / dropping centres within the same radius, nearest first. */
function NearbyPlaces({ radius }) {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const hasLocation = user.lat != null && user.lng != null;

  useEffect(() => {
    if (!hasLocation) { setData(null); return undefined; }
    let ignore = false;
    api.get(`/places?${toQuery({ lat: user.lat, lng: user.lng, radiusKm: radius, pageSize: 6 })}`)
      .then((d) => { if (!ignore) setData(d); })
      .catch(() => { if (!ignore) setData({ places: [], total: 0 }); });
    return () => { ignore = true; };
  }, [hasLocation, user.lat, user.lng, radius]);

  if (!hasLocation) return null;
  return (
    <>
      <h2>Donation centres near you</h2>
      {data && (
        <p className="muted small">
          {data.total === 0
            ? `No donation centres within ${radius} km. `
            : `${data.total} centre${data.total === 1 ? '' : 's'} within ${radius} km${data.total > data.places.length ? ` (showing the nearest ${data.places.length})` : ''}. `}
          <Link to="/?tab=places">Browse all donation centres</Link>
        </p>
      )}
      <div className="grid">{data?.places.map((p) => <PlaceCard key={p.id} place={p} />)}</div>
    </>
  );
}

/* ---------------- NGO ---------------- */

const EMPTY_EVENT = { title: '', description: '', category: '', tags: '', city: '', startsAt: '', capacity: 20, lat: '', lng: '' };

function NgoDashboard() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState(EMPTY_EVENT);
  const [error, setError] = useState('');
  const [attendees, setAttendees] = useState(null);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const load = useCallback(() => api.get('/me/ngo/dashboard').then(setData), []);
  useEffect(() => { load().catch((e) => setError(e.message)); }, [load]);

  const create = async (e) => {
    e.preventDefault();
    setError('');
    try {
      await api.post('/events', {
        title: form.title,
        description: form.description,
        category: form.category,
        tags: splitList(form.tags),
        city: form.city,
        startsAt: new Date(form.startsAt).toISOString(),
        capacity: Number(form.capacity),
        ...(form.lat !== '' && form.lng !== '' && { lat: Number(form.lat), lng: Number(form.lng) }),
      });
      setForm(EMPTY_EVENT);
      await load();
    } catch (err) { setError(err.message); }
  };

  const remove = async (ev) => {
    if (!confirm(`Delete "${ev.title}" and its ${ev.registeredCount} registrations?`)) return;
    await api.del(`/events/${ev.id}`);
    await load();
  };

  const showAttendees = async (ev) => {
    const d = await api.get(`/events/${ev.id}/attendees`);
    setAttendees({ event: ev, list: d.attendees });
  };

  const fillLocation = async () => {
    try { const c = await getLocation(); setForm({ ...form, lat: c.lat, lng: c.lng }); } catch (e) { setError(e.message); }
  };

  if (!data) return <p className="muted">{error || 'Loading…'}</p>;
  const { stats } = data;

  return (
    <>
      <h1>{data.organisation}</h1>
      <div className="stats">
        <div className="card stat"><b>{stats.totalEvents}</b><span>Events</span></div>
        <div className="card stat"><b>{stats.upcomingEvents}</b><span>Upcoming</span></div>
        <div className="card stat"><b>{stats.totalRegistrations}</b><span>Registrations</span></div>
        <div className="card stat"><b>{stats.fillRate}%</b><span>Seats filled</span></div>
      </div>

      <section className="card">
        <h2>Create an event</h2>
        <form className="form-grid" onSubmit={create}>
          <label className="field span2"><span>Title</span><input required minLength={3} value={form.title} onChange={set('title')} /></label>
          <label className="field span2"><span>Description</span><textarea required minLength={10} rows={3} value={form.description} onChange={set('description')} /></label>
          <label className="field"><span>Category</span><input required placeholder="environment" value={form.category} onChange={set('category')} /></label>
          <label className="field"><span>Tags (comma separated)</span><input placeholder="outdoors, cleanup" value={form.tags} onChange={set('tags')} /></label>
          <label className="field"><span>City</span><input required value={form.city} onChange={set('city')} /></label>
          <label className="field"><span>Date &amp; time</span><input type="datetime-local" required value={form.startsAt} onChange={set('startsAt')} /></label>
          <label className="field"><span>Volunteer capacity</span><input type="number" min="1" required value={form.capacity} onChange={set('capacity')} /></label>
          <div className="field">
            <span>Coordinates (for "near me" search)</span>
            <div className="row gap">
              <input placeholder="lat" value={form.lat} onChange={set('lat')} />
              <input placeholder="lng" value={form.lng} onChange={set('lng')} />
              <button type="button" className="btn btn-outline btn-sm" onClick={fillLocation}>📍</button>
            </div>
          </div>
          {error && <p className="alert span2" role="alert">{error}</p>}
          <button className="btn btn-primary span2">Publish event</button>
        </form>
      </section>

      <h2>Your events</h2>
      {data.events.length === 0 ? <p className="empty card">No events yet — create your first one above.</p> : (
        <div className="table-wrap card">
          <table>
            <thead><tr><th>Event</th><th>When</th><th>Registered</th><th /></tr></thead>
            <tbody>
              {data.events.map((ev) => (
                <tr key={ev.id}>
                  <td><Link to={`/events/${ev.id}`}>{ev.title}</Link><div className="muted small">{ev.city}</div></td>
                  <td>{formatDate(ev.startsAt)}</td>
                  <td>{ev.registeredCount} / {ev.capacity}</td>
                  <td className="row gap end">
                    <button className="btn btn-outline btn-sm" onClick={() => showAttendees(ev)}>Attendees</button>
                    <button className="btn btn-danger btn-sm" onClick={() => remove(ev)}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {attendees && (
        <div className="modal" role="dialog" aria-modal="true" onClick={() => setAttendees(null)}>
          <div className="card modal-body" onClick={(e) => e.stopPropagation()}>
            <h2>{attendees.event.title}</h2>
            {attendees.list.length === 0 ? <p className="muted">No one has registered yet.</p> : (
              <ul className="plain">
                {attendees.list.map((a) => <li key={a.id}><b>{a.name}</b> <span className="muted">{a.email}</span></li>)}
              </ul>
            )}
            <button className="btn btn-outline" onClick={() => setAttendees(null)}>Close</button>
          </div>
        </div>
      )}
    </>
  );
}
