import { useState } from 'react';
import { api } from '../api';
import { messageOf } from '../components/Loading';

export function Login({ onDone }: { onDone: () => Promise<string | null> }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <div className="login">
      <h1>Home Library</h1>
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await api('/login', { method: 'POST', json: { password } });
            setError(await onDone());
          } catch (err) {
            setError(messageOf(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <input type="password" autoComplete="current-password" placeholder="Household password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
        <button className="primary" disabled={!password || busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        {error && <p className="error">{error}</p>}
      </form>
    </div>
  );
}
