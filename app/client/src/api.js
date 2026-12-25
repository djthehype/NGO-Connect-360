/** Thin fetch wrapper: same-origin cookies, JSON in/out, errors carry the server's message. */
export class ApiError extends Error {
  constructor(status, message, details = []) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

async function request(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data.details?.map((d) => `${d.field}: ${d.message}`).join('; ');
    throw new ApiError(res.status, detail || data.error || 'Something went wrong', data.details);
  }
  return data;
}

export const api = {
  get: (p) => request('GET', p),
  post: (p, b) => request('POST', p, b ?? {}),
  patch: (p, b) => request('PATCH', p, b),
  del: (p) => request('DELETE', p),
};

export const toQuery = (params) => {
  const q = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== '' && v != null) q.set(k, v);
  });
  return q.toString();
};

export const splitList = (text) =>
  text.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

export const formatDate = (iso) =>
  new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// GeolocationPositionError codes -> messages that say what actually went wrong and what to do.
const GEO_ERRORS = {
  1: 'Location access is blocked for this site. Click the lock icon in the address bar, set Location to Allow, and try again. On a Mac, also check System Settings → Privacy & Security → Location Services for your browser. Or choose a city instead.',
  2: "Your device couldn't work out where you are. Check that Location Services and Wi-Fi are on, or choose a city instead.",
  3: 'Finding your location took too long. Some computers need a moment on the first try, so press the button once more, or choose a city instead.',
};

/** Promise wrapper around the browser Geolocation API. */
export const getLocation = () =>
  new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      return reject(new Error('This browser does not support location. Please choose a city instead.'));
    }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: +p.coords.latitude.toFixed(5), lng: +p.coords.longitude.toFixed(5) }),
      (err) => reject(new Error(GEO_ERRORS[err.code] ?? 'Could not get your location. Please choose a city instead.')),
      // City-level accuracy is enough for "events near me", so skip high-accuracy GPS (slow on laptops),
      // wait up to 20s, and accept a position the browser already has from the last 10 minutes.
      { enableHighAccuracy: false, timeout: 20000, maximumAge: 10 * 60 * 1000 },
    );
  });

/** Fallback when GPS is unavailable or the user prefers not to share precise location. */
export const CITIES = [
  { name: 'Delhi', lat: 28.6139, lng: 77.209 },
  { name: 'Noida', lat: 28.5355, lng: 77.391 },
  { name: 'Greater Noida', lat: 28.4744, lng: 77.504 },
  { name: 'Gurugram', lat: 28.4595, lng: 77.0266 },
  { name: 'Ghaziabad', lat: 28.6692, lng: 77.4538 },
  { name: 'Mumbai', lat: 19.076, lng: 72.8777 },
  { name: 'Pune', lat: 18.5204, lng: 73.8567 },
  { name: 'Bengaluru', lat: 12.9716, lng: 77.5946 },
  { name: 'Hyderabad', lat: 17.385, lng: 78.4867 },
  { name: 'Chennai', lat: 13.0827, lng: 80.2707 },
  { name: 'Kolkata', lat: 22.5726, lng: 88.3639 },
];
