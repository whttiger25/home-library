import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useCatalog } from '../catalog';
import { Loading, messageOf, useLoad } from '../components/Loading';

export interface LibraryData {
  rooms: {
    id: number;
    name: string;
    notes: string | null;
    bookcases: { id: number; name: string; shelf_count: number; books: number; review: number; last_photo_id: number | null }[];
  }[];
}

export function useLibrary() {
  const [data, setData] = useState<LibraryData | null>(null);
  const { error, reload } = useLoad(() => api<LibraryData>('/library').then(setData));
  return { data, error, reload };
}

export function Library() {
  const { data, error: loadError, reload } = useLibrary();
  const { twoPlaces } = useCatalog();
  const [newRoom, setNewRoom] = useState('');
  const [adding, setAdding] = useState<number | null>(null);
  const [newCase, setNewCase] = useState({ name: '', shelves: '' });
  const [error, setError] = useState<string | null>(null);

  if (!data) return <Loading error={loadError} retry={reload} />;
  const total = data.rooms.reduce((n, r) => n + r.bookcases.reduce((m, b) => m + b.books, 0), 0);

  return (
    <div className="stack">
      <header className="page-head">
        <h1>Library</h1>
        <span className="muted">{total} books</span>
      </header>

      {twoPlaces.length > 0 && (
        <Link to="/two-places" className="card notice-card row between">
          <span>
            <strong>
              {twoPlaces.length} {twoPlaces.length === 1 ? 'book is' : 'books are'} recorded in two places
            </strong>
            <span className="small muted block">Moved to another bookcase, or really two copies?</span>
          </span>
          <span className="button small">Check</span>
        </Link>
      )}

      {data.rooms.length === 0 && (
        <div className="card">
          <p>
            Start by adding a room, or just go to <Link to="/scan">Scan</Link>, take a photo, and describe it, for example “Entire bookcase #1 in
            Hannah’s room”. Rooms and bookcases are created for you.
          </p>
        </div>
      )}

      {data.rooms.map((room) => (
        <section key={room.id} className="card">
          <h2 className="section-label">{room.name}</h2>
          <ul className="list nav">
            {room.bookcases.map((b) => (
              <li key={b.id}>
                <Link to={`/bookcases/${b.id}`} className="row between">
                  <span>
                    <strong>{b.name}</strong>
                    <span className="muted small sub">
                      {b.shelf_count} {b.shelf_count === 1 ? 'shelf' : 'shelves'} · {b.books} {b.books === 1 ? 'book' : 'books'}
                    </span>
                  </span>
                  {b.review > 0 && <b className="badge">{b.review} to review</b>}
                </Link>
              </li>
            ))}
          </ul>
          {adding === room.id ? (
            <form
              className="row wrap"
              onSubmit={async (e) => {
                e.preventDefault();
                setError(null);
                try {
                  await api('/bookcases', {
                    method: 'POST',
                    json: { room_id: room.id, name: newCase.name.trim(), shelf_count: Number(newCase.shelves) || undefined },
                  });
                  setNewCase({ name: '', shelves: '' });
                  setAdding(null);
                  reload();
                } catch (err) {
                  setError(messageOf(err));
                }
              }}
            >
              <input placeholder="Bookcase name, e.g. Bookcase #1" value={newCase.name} onChange={(e) => setNewCase({ ...newCase, name: e.target.value })} autoFocus />
              <input className="narrow" inputMode="numeric" placeholder="Shelves" value={newCase.shelves} onChange={(e) => setNewCase({ ...newCase, shelves: e.target.value })} />
              <button className="primary" disabled={!newCase.name.trim()}>
                Add
              </button>
              <button type="button" onClick={() => setAdding(null)}>
                Cancel
              </button>
            </form>
          ) : (
            <button className="link" onClick={() => setAdding(room.id)}>
              + Add bookcase
            </button>
          )}
        </section>
      ))}

      {(
      <form
        className="row"
        onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          try {
            await api('/rooms', { method: 'POST', json: { name: newRoom.trim() } });
            setNewRoom('');
            reload();
          } catch (err) {
            setError(messageOf(err));
          }
        }}
      >
        <input placeholder="New room, e.g. Hannah’s room" value={newRoom} onChange={(e) => setNewRoom(e.target.value)} />
        <button disabled={!newRoom.trim()}>Add room</button>
      </form>
      )}
      {(error ?? loadError) && <p className="error">{error ?? loadError}</p>}
    </div>
  );
}
