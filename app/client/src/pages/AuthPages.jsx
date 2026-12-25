import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { getLocation, splitList } from '../api.js';
import { useAuth } from '../auth.jsx';

function Field({ label, children }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

export function Login() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({ email: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { await login(form.email, form.password); navigate('/dashboard'); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };

  return (
    <form className="card auth" onSubmit={submit}>
      <h1>Welcome back</h1>
      <Field label="Email">
        <input type="email" required autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
      </Field>
      <Field label="Password">
        <input type="password" required autoComplete="current-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
      </Field>
      {error && <p className="alert" role="alert">{error}</p>}
      <button className="btn btn-primary" disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</button>
      <p className="muted small">New here? <Link to="/register">Create an account</Link></p>
      <p className="muted small demo">Demo: <code>volunteer@demo.org</code> or <code>greenroots@demo.org</code> / <code>Password123</code></p>
    </form>
  );
}

export function Register() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [role, setRole] = useState('volunteer');
  const [form, setForm] = useState({ name: '', email: '', password: '', orgName: '', city: '', interests: '' });
  const [coords, setCoords] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const useMyLocation = async () => {
    try { setCoords(await getLocation()); setError(''); } catch (e) { setError(e.message); }
  };

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await register({
        role,
        name: form.name,
        email: form.email,
        password: form.password,
        city: form.city || undefined,
        ...(role === 'ngo' ? { orgName: form.orgName } : { interests: splitList(form.interests), ...coords }),
      });
      navigate('/dashboard');
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };

  return (
    <form className="card auth" onSubmit={submit}>
      <h1>Create your account</h1>
      <div className="segmented" role="tablist">
        <button type="button" className={role === 'volunteer' ? 'on' : ''} onClick={() => setRole('volunteer')}>I'm a volunteer</button>
        <button type="button" className={role === 'ngo' ? 'on' : ''} onClick={() => setRole('ngo')}>I represent an NGO</button>
      </div>
      <Field label="Your name"><input required minLength={2} value={form.name} onChange={set('name')} /></Field>
      {role === 'ngo' && <Field label="Organisation name"><input required minLength={2} value={form.orgName} onChange={set('orgName')} /></Field>}
      <Field label="Email"><input type="email" required autoComplete="email" value={form.email} onChange={set('email')} /></Field>
      <Field label="Password (min 8 characters)">
        <input type="password" required minLength={8} autoComplete="new-password" value={form.password} onChange={set('password')} />
      </Field>
      <Field label="City"><input value={form.city} onChange={set('city')} /></Field>
      {role === 'volunteer' && (
        <>
          <Field label="Interests (comma separated)">
            <input placeholder="environment, teaching, health" value={form.interests} onChange={set('interests')} />
          </Field>
          <button type="button" className="btn btn-outline btn-sm" onClick={useMyLocation}>
            📍 {coords ? `Location saved (${coords.lat}, ${coords.lng})` : 'Use my location for nearby events'}
          </button>
        </>
      )}
      {error && <p className="alert" role="alert">{error}</p>}
      <button className="btn btn-primary" disabled={busy}>{busy ? 'Creating…' : 'Sign up'}</button>
      <p className="muted small">Already have an account? <Link to="/login">Log in</Link></p>
    </form>
  );
}
