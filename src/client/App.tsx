import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { ReadOnlyContext, ReadOnlyToast, setReadOnlyFlag } from './access';
import type { ModelId, TaskId } from '../shared/models';
import { api, ApiError, setUnauthorizedHandler } from './api';
import { ErrorBoundary, Loading, messageOf } from './components/Loading';
import { AddBook } from './pages/AddBook';
import { BookDetail } from './pages/BookDetail';
import { Bookcase } from './pages/Bookcase';
import { Books, findHref } from './pages/Books';
import { Changes } from './pages/Changes';
import { Compare } from './pages/Compare';
import { Library } from './pages/Library';
import { Login } from './pages/Login';
import { Organize } from './pages/Organize';
import { Review } from './pages/Review';
import { Scan } from './pages/Scan';
import { Settings } from './pages/Settings';
import { TwoPlaces } from './pages/TwoPlaces';

export interface Me {
  role: 'full' | 'viewer';
  ai_configured: boolean;
  models: Record<TaskId, ModelId>;
  budget: { spent: number; alert: number; cap: number; month_spent?: number; reset_at?: string | null };
  backup?: { last_at: string | null; key: string | null; stale: boolean };
  spine_prompt?: 'standard' | 'tight';
  review_waiting?: number;
}

export function App() {
  const [me, setMe] = useState<Me | null | 'loading'>('loading');
  const [reviewCount, setReviewCount] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);

  /** Runs every 30 seconds too. Only "not signed in" shows the login page: a lost connection must
   *  not sign you out in the middle of typing something. Resolves to what went wrong, if anything. */
  const refresh = useCallback(async (): Promise<string | null> => {
    try {
      const m = await api<Me>('/me');
      setMe(m);
      setReviewCount(m.review_waiting ?? 0);
      setProblem(null);
      return null;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setMe(null);
      setProblem(messageOf(e));
      return messageOf(e);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => setMe(null));
    refresh();
    const t = setInterval(refresh, 30_000);
    return () => clearInterval(t);
  }, [refresh]);

  if (me === 'loading') {
    return problem ? (
      <div className="login">
        <h1>Home Library</h1>
        <Loading error={problem} retry={refresh} />
      </div>
    ) : (
      <div className="center muted">Loading…</div>
    );
  }
  if (me === null) return <Login onDone={refresh} />;

  const overAlert = me.budget.spent >= me.budget.alert;
  const readOnly = me.role === 'viewer';
  setReadOnlyFlag(readOnly);
  return (
    <ReadOnlyContext.Provider value={readOnly}>
    <BrowserRouter>
      <div className="app">
        {readOnly && <div className="banner info">View-only demo: look around freely. Changes aren’t saved and nothing calls AI.</div>}
        <ReadOnlyToast />
        {!readOnly && !me.ai_configured && (
          <div className="banner warn">The Claude API key isn’t set yet, so scanning is off. See the README to add it.</div>
        )}
        {me.ai_configured && overAlert && (
          <div className={`banner ${me.budget.spent >= me.budget.cap ? 'error' : 'warn'}`}>
            AI spend {me.budget.reset_at ? 'since your reset' : 'this month'}: ${me.budget.spent.toFixed(2)} of ${me.budget.cap.toFixed(2)} cap.
            {me.budget.spent >= me.budget.cap && !readOnly ? ' Scanning is paused: Settings › AI spending to reset or raise the cap.' : ''}
          </div>
        )}
        {!readOnly && me.backup?.stale && (
          <div className={`banner ${me.backup.last_at ? 'warn' : 'info'}`}>
            {me.backup.last_at
              ? `No backup since ${new Date(me.backup.last_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}: the weekly backup may have stopped. Settings › Back up now.`
              : 'No backup of the catalog yet. Settings › Back up now (the weekly one runs on Sundays).'}
          </div>
        )}
        <main>
          <PageGuard>
          <Routes>
            <Route path="/" element={<Library />} />
            <Route path="/scan" element={<Scan />} />
            <Route path="/review" element={<Review onChange={refresh} />} />
            <Route path="/books" element={<Books />} />
            <Route path="/books/add" element={<AddBook />} />
            <Route path="/books/:id" element={<BookDetail />} />
            <Route path="/bookcases/:id" element={<Bookcase />} />
            <Route path="/photos/:id/compare" element={<Compare />} />
            <Route path="/photos/:id/changes" element={<Changes />} />
            <Route path="/organize" element={<Organize />} />
            <Route path="/two-places" element={<TwoPlaces />} />
            <Route path="/settings" element={<Settings me={me} onChange={refresh} />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
          </PageGuard>
        </main>
        <nav className="tabs">
          <NavLink to="/" end>
            <span aria-hidden>🏠</span>Library
          </NavLink>
          {(
            <NavLink to="/scan">
              <span aria-hidden>📷</span>Scan
            </NavLink>
          )}
          {(
            <NavLink to="/review">
              <span aria-hidden>✔️</span>Review{reviewCount > 0 && <b className="badge">{reviewCount}</b>}
            </NavLink>
          )}
          <FindTab />
          {(
            <NavLink to="/organize">
              <span aria-hidden>🧩</span>Organize
            </NavLink>
          )}
          <NavLink to="/settings">
            <span aria-hidden>⚙️</span>Settings
          </NavLink>
        </nav>
      </div>
    </BrowserRouter>
    </ReadOnlyContext.Provider>
  );
}

/** A fault on one page stays on that page; moving to another address starts afresh (also when only
 *  the book or photo number in the address changes). */
function PageGuard({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return <ErrorBoundary key={pathname}>{children}</ErrorBoundary>;
}

function NotFound() {
  return (
    <div className="card">
      There’s no page at this address. <Link to="/">Go to the library</Link>
    </div>
  );
}

/** The Find tab returns to Find as you left it: same search, filters and sort. */
function FindTab() {
  useLocation(); // re-read where Find was left each time the page changes
  return (
    <NavLink to={findHref()}>
      <span aria-hidden>🔎</span>Find
    </NavLink>
  );
}
