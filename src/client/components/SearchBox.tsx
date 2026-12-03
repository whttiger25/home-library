// A search box with a ✕ that clears it (iPhone Safari shows no clear button of its own).
import { useRef } from 'react';

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="search-box">
      <input ref={ref} type="search" placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" />
      {value && (
        <button
          type="button"
          className="search-clear"
          aria-label="Clear search"
          // Keep the keyboard up: clearing shouldn't take focus away from the box.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            onChange('');
            ref.current?.focus();
          }}
        >
          ✕
        </button>
      )}
    </div>
  );
}
