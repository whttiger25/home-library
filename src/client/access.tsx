// Who is signed in: the household (full access) or a view-only demo visitor.
import { createContext, useContext, useEffect, useState } from 'react';

export const ReadOnlyContext = createContext(false);

/** True for a view-only (demo) session. Screens stay visible; changes are blocked. */
export const useReadOnly = () => useContext(ReadOnlyContext);

/** Same flag for code outside React (the request helper, background colour sampling). */
let readOnly = false;
export const setReadOnlyFlag = (v: boolean) => {
  readOnly = v;
};
export const isReadOnly = () => readOnly;

// ---------------------------------------------------------------- "not saved" notice

const listeners = new Set<() => void>();

/** Show the "changes aren't saved" notice (called when a demo visitor tries to change something). */
export function notifyReadOnly() {
  listeners.forEach((l) => l());
}

export function ReadOnlyToast() {
  const [shown, setShown] = useState(0); // bumps on every attempt, so the notice re-appears
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const show = () => {
      setShown((n) => n + 1);
      setVisible(true);
      clearTimeout(timer);
      timer = setTimeout(() => setVisible(false), 3500);
    };
    listeners.add(show);
    return () => {
      listeners.delete(show);
      clearTimeout(timer);
    };
  }, []);
  if (!visible) return null;
  return (
    <div key={shown} className="toast" role="status">
      View-only demo: that would change something, so it wasn’t saved.
    </div>
  );
}
