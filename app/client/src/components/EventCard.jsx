import { Link } from 'react-router-dom';
import { formatDate } from '../api.js';

export const hostOf = (url) => {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return 'their website'; }
};

/** Opens the organiser's own page: sign-up for imported events happens there, not here. */
export function ExternalLink({ event, className = 'btn btn-outline btn-sm', children }) {
  return (
    <a className={className} href={event.source.url} target="_blank" rel="noopener noreferrer">
      {children ?? <>Register on {hostOf(event.source.url)} ↗</>}
    </a>
  );
}

export default function EventCard({ event, children }) {
  const external = Boolean(event.external);
  const seatsLeft = external ? null : event.seatsLeft ?? Math.max(0, event.capacity - event.registeredCount);
  const full = seatsLeft === 0;
  return (
    <article className="card event-card">
      <div className="row between">
        <span className="row gap">
          <span className="chip">{event.category}</span>
          {external && <span className="chip chip-amber" title="Listed from the organiser's own website">Imported</span>}
        </span>
        {event.distanceKm != null && <span className="chip chip-blue">{event.distanceKm} km away</span>}
      </div>
      <h3><Link to={`/events/${event.id}`}>{event.title}</Link></h3>
      <p className="muted small">by {event.ngo?.name}</p>
      <p className="small">📅 {formatDate(event.startsAt)}</p>
      <p className="small">📍 {event.city}</p>
      <div className="tags">
        {event.tags?.map((t) => <span key={t} className="tag">#{t}</span>)}
      </div>
      <div className="row between card-foot">
        {external ? (
          <span className="muted small">via {event.source.name}</span>
        ) : (
          <span className={full ? 'seats full' : 'seats'}>
            {full ? 'Full' : `${seatsLeft} of ${event.capacity} seats left`}
          </span>
        )}
        {event.isRegistered && <span className="chip chip-green">Registered ✓</span>}
      </div>
      {children}
    </article>
  );
}
