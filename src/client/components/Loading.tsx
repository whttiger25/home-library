// What a page shows before its data arrives, when it can't be loaded, or when something breaks.
import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';

export const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** "Loading…", or why it couldn't load with a way to try again (instead of "Loading…" for ever). */
export function Loading({ error, retry, what = 'Loading…' }: { error?: string | null; retry?: () => void; what?: string }) {
  if (!error) return <p className="muted">{what}</p>;
  return (
    <div className="card stack" role="alert">
      <p className="error">{error}</p>
      {retry && (
        <div className="row">
          <button onClick={retry}>Try again</button>
        </div>
      )}
    </div>
  );
}

/**
 * Loads a page's data when it opens (and when `key` changes). `reload` fetches it again, for example
 * after a change; a failure is kept in `error` rather than thrown.
 */
export function useLoad(fetchIt: () => Promise<unknown>, key?: unknown): { error: string | null; reload: () => Promise<void> } {
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(fetchIt);
  latest.current = fetchIt;
  const reload = useCallback(async () => {
    setError(null);
    try {
      await latest.current();
    } catch (e) {
      setError(messageOf(e));
    }
  }, []);
  useEffect(() => {
    reload();
  }, [key, reload]);
  return { error, reload };
}

/** Go back; if this page was opened directly there is nothing behind it, so go to `fallback`. */
export function useBack(fallback: string): () => void {
  const nav = useNavigate();
  return () => {
    const at = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (at > 0) nav(-1);
    else nav(fallback, { replace: true });
  };
}

/** Keeps a fault in one page from blanking the whole app: says so and offers a reload. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="card stack" role="alert">
        <h2>Something went wrong on this page</h2>
        <p className="small muted">Your catalog is safe. Reload to carry on; the other tabs still work too.</p>
        <p className="small error">{this.state.error.message}</p>
        <div className="row">
          <button className="primary" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </div>
    );
  }
}
