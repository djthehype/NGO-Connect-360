import { hostOf } from './EventCard.jsx';

const KIND_LABEL = { 'dropping-centre': 'Dropping centre' };

/** A permanent location (e.g. an NGO's donation centre), as opposed to a dated event. */
export default function PlaceCard({ place }) {
  const directions =
    place.mapUrl ??
    (place.lat != null
      ? `https://www.openstreetmap.org/?mlat=${place.lat}&mlon=${place.lng}#map=16/${place.lat}/${place.lng}`
      : null);

  return (
    <article className="card event-card">
      <div className="row between">
        <span className="chip chip-teal">{KIND_LABEL[place.kind] ?? place.kind}</span>
        {place.distanceKm != null && (
          <span className="chip chip-blue">{place.approximate ? '≈ ' : ''}{place.distanceKm} km away</span>
        )}
      </div>
      <h3>{place.name}</h3>
      <p className="muted small">by {place.organiser} · {place.city}</p>
      {place.address && <p className="small">📍 {place.address}</p>}
      {place.landmark && <p className="small muted">Landmark: {place.landmark}</p>}
      {place.hours && <p className="small">🕒 {place.hours}</p>}
      {place.approximate && <p className="small muted">Approximate position: only the city is known. Check the address.</p>}
      <div className="row gap wrap card-foot">
        {directions && (
          <a className="btn btn-outline btn-sm" href={directions} target="_blank" rel="noopener noreferrer">Directions ↗</a>
        )}
        <a className="btn btn-outline btn-sm" href={place.sourceUrl} target="_blank" rel="noopener noreferrer">
          Details on {hostOf(place.sourceUrl)} ↗
        </a>
      </div>
    </article>
  );
}
