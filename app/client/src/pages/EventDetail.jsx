import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, formatDate } from '../api.js';
import { useAuth } from '../auth.jsx';
import { ExternalLink, hostOf } from '../components/EventCard.jsx';

export default function EventDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [event, setEvent] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () => api.get(`/events/${id}`).then((d) => setEvent(d.event)).catch((e) => setError(e.message)),
    [id],
  );
  useEffect(() => { load(); }, [load, user?.id]);

  const act = async (fn) => {
    setBusy(true); setError('');
    try { await fn(); await load(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  if (error && !event) return <p className="alert">{error} <Link to="/">Back to events</Link></p>;
  if (!event) return <p className="muted">Loading…</p>;

  const external = event.external;
  const full = event.seatsLeft === 0;
  const pct = external ? 0 : Math.round((event.registeredCount / event.capacity) * 100);

  let action;
  if (external) {
    action = (
      <>
        <ExternalLink event={event} className="btn btn-primary" />
        <p className="muted small">
          This event is run by {event.ngo.name}. NGO Connect 360 lists it for discovery; sign-up happens on their site.
        </p>
      </>
    );
  } else if (!user) {
    action = <button className="btn btn-primary" onClick={() => navigate('/login')}>Log in to register</button>;
  } else if (user.role === 'ngo') {
    action = <p className="muted small">NGO accounts can't register for events.</p>;
  } else if (event.isRegistered) {
    action = (
      <button className="btn btn-outline" disabled={busy} onClick={() => act(() => api.del(`/events/${id}/register`))}>
        Cancel my registration
      </button>
    );
  } else {
    action = (
      <button className="btn btn-primary" disabled={busy || full} onClick={() => act(() => api.post(`/events/${id}/register`))}>
        {full ? 'Event is full' : 'Register to volunteer'}
      </button>
    );
  }

  return (
    <article className="detail card">
      <Link to="/" className="small">← All events</Link>
      <div className="row between wrap">
        <span className="row gap">
          <span className="chip">{event.category}</span>
          {external && <span className="chip chip-amber">Imported</span>}
        </span>
        {event.isRegistered && <span className="chip chip-green">You're registered ✓</span>}
      </div>
      <h1>{event.title}</h1>
      <p className="muted">
        Organised by <strong>{event.ngo.name}</strong>
        {external && <> · listed from <a href={event.source.url} target="_blank" rel="noopener noreferrer">{hostOf(event.source.url)} ↗</a></>}
      </p>
      <div className="facts">
        <div><span>When</span>{formatDate(event.startsAt)}</div>
        <div><span>Where</span>{event.city}</div>
        {!external && <div><span>Seats</span>{event.registeredCount} / {event.capacity}</div>}
      </div>
      {!external && <div className="bar" aria-label={`${pct}% full`}><div style={{ width: `${pct}%` }} /></div>}
      <p className="description">{event.description}</p>
      <div className="tags">{event.tags.map((t) => <span key={t} className="tag">#{t}</span>)}</div>
      {event.lat != null && (
        <a className="small" target="_blank" rel="noreferrer"
           href={`https://www.openstreetmap.org/?mlat=${event.lat}&mlon=${event.lng}#map=14/${event.lat}/${event.lng}`}>
          View on map ↗
        </a>
      )}
      {error && <p className="alert" role="alert">{error}</p>}
      <div className="actions">{action}</div>
    </article>
  );
}
