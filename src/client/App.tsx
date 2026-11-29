import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, NavLink, Route, Routes } from 'react-router-dom';
import { ReadOnlyContext, setReadOnlyFlag } from './access';
import type { ModelId, TaskId } from '../shared/models';
import { api, setUnauthorizedHandler } from './api';
import { AddBook } from './pages/AddBook';
import { BookDetail } from './pages/BookDetail';
import { Bookcase } from './pages/Bookcase';
import { Books } from './pages/Books';
import { Changes } from './pages/Changes';
import { Compare } from './pages/Compare';
import { Library } from './pages/Library';
import { Login } from './pages/Login';
import { Organize } from './pages/Organize';
import { Review } from './pages/Review';
import { Scan } from './pages/Scan';
import { Settings } from './pages/Settings';

export interface Me {
  role: 'full' | 'viewer';
  ai_configured: boolean;
  models: Record<TaskId, ModelId>;
  budget: { spent: number; alert: number; cap: number };
}

export function App() {
  const [me, setMe] = useState<Me | null | 'loading'>('loading');
  const [reviewCount, setReviewCount] = useState(0);

  const refresh = useCallback(async () => {
    try {
      setMe(await api<Me>('/me'));
      const r = await api<{ counts: { open?: number; deeper?: number } }>('/review');
      setReviewCount((r.counts.open ?? 0) + (r.counts.deeper ?? 0));
    } catch {
      setMe(null);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => setMe(null));
    refresh();
    const t = setInterval(refresh, 30_000);
    return () => clearInterval(t);
  }, [refresh]);

  if (me === 'loading') return <div className="center muted">Loading…</div>;
  if (me === null) return <Login onDone={refresh} />;

  const overAlert = me.budget.spent >= me.budget.alert;
  const readOnly = me.role === 'viewer';
  setReadOnlyFlag(readOnly);
  // View-only sessions can't use these screens (the server refuses their changes anyway).
  const full = (el: React.ReactElement) => (readOnly ? <Navigate to="/" replace /> : el);
  return (
    <ReadOnlyContext.Provider value={readOnly}>
    <BrowserRouter>
      <div className="app">
        {readOnly && <div className="banner info">View-only access</div>}
        {!readOnly && !me.ai_configured && (
          <div className="banner warn">The Claude API key isn’t set yet, so scanning is off. See the README to add it.</div>
        )}
        {!readOnly && me.ai_configured && overAlert && (
          <div className={`banner ${me.budget.spent >= me.budget.cap ? 'error' : 'warn'}`}>
            AI spend this month: ${me.budget.spent.toFixed(2)} of ${me.budget.cap.toFixed(2)} cap.
          </div>
        )}
        <main>
          <Routes>
            <Route path="/" element={<Library />} />
            <Route path="/scan" element={full(<Scan />)} />
            <Route path="/review" element={full(<Review onChange={refresh} />)} />
            <Route path="/books" element={<Books />} />
            <Route path="/books/add" element={full(<AddBook />)} />
            <Route path="/books/:id" element={<BookDetail />} />
            <Route path="/bookcases/:id" element={<Bookcase />} />
            <Route path="/photos/:id/compare" element={full(<Compare />)} />
            <Route path="/photos/:id/changes" element={full(<Changes />)} />
            <Route path="/organize" element={full(<Organize />)} />
            <Route path="/settings" element={<Settings me={me} onChange={refresh} />} />
          </Routes>
        </main>
        <nav className="tabs">
          <NavLink to="/" end>
            <span aria-hidden>🏠</span>Library
          </NavLink>
          {!readOnly && (
            <NavLink to="/scan">
              <span aria-hidden>📷</span>Scan
            </NavLink>
          )}
          {!readOnly && (
            <NavLink to="/review">
              <span aria-hidden>✔️</span>Review{reviewCount > 0 && <b className="badge">{reviewCount}</b>}
            </NavLink>
          )}
          <NavLink to="/books">
            <span aria-hidden>🔎</span>Find
          </NavLink>
          {!readOnly && (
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
