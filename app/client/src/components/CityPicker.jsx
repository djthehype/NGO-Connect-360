import { CITIES } from '../api.js';

/** "Or choose a city": works without GPS, and for people who'd rather not share precise location. */
export default function CityPicker({ onPick, current, placeholder = 'Or choose a city…' }) {
  const known = CITIES.some((c) => c.name === current);
  return (
    <select
      aria-label="Choose a city instead"
      value={known ? current : ''}
      onChange={(e) => onPick(e.target.value)}
      style={{ width: 'auto' }}
    >
      <option value="" disabled>{placeholder}</option>
      {CITIES.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
    </select>
  );
}
