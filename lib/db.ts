// IndexedDB library: songs + their stems live in the browser so they survive
// Replicate's 1-hour output expiry. (Later: move to Vercel Blob + a DB for multi-device.)

export type Stem = { name: string; kind: "vocals" | "instrumental"; blob: Blob };

export type Song = {
  id: string;
  title: string;
  artist: string;
  duration: number;
  source: "file" | "youtube";
  sourceRef: string;
  status: "uploading" | "separating" | "downloading" | "ready" | "error";
  error?: string;
  predictionId?: string;
  progress?: number; // 0..100 while separating
  stage?: string; // e.g. "loading", "separating", "queued"
  stems: Stem[];
  lrc: string;
  lyricsSource?: string; // e.g. "LRCLIB #123", "edited", "AI transcribed"
  lyricsState?: "transcribing" | "failed"; // fallback transcription status
  lyricsStage?: string; // "model" | "transcribing"
  lyricsProgress?: number; // 0..100
  lyricsError?: string;
  offset: number; // seconds added to lyric timestamps
  pitch?: number; // key change in semitones (−6…+6)
  artists?: string[]; // performing artists for duet mode (max 3), e.g. ["Drake", "Rihanna"]
  partsSource?: "voice" | "paste" | "manual"; // how duet singer tags were made
  partsState?: "detecting" | "failed";
  partsError?: string;
  duet?: { on: boolean; players: { name: string; artist: number; color?: string }[] }; // artist: 1-3, 0 = sits out
  createdAt: number;
};

const DB = "karaoke";
const STORE = "songs";
const PL = "playlists";

export type Playlist = { id: string; name: string; songIds: string[]; createdAt: number };

// v1 had only "songs"; v2 adds "playlists". Upgrading keeps every existing song.
function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 2);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
      if (!db.objectStoreNames.contains(PL)) db.createObjectStore(PL, { keyPath: "id" });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>, store = STORE): Promise<T> {
  const db = await open();
  return new Promise((res, rej) => {
    const req = fn(db.transaction(store, mode).objectStore(store));
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

/** Ask the browser to never auto-clear the library when the disk gets full. */
export async function persistStorage(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    return (await navigator.storage.persisted()) || (await navigator.storage.persist());
  } catch { return false; }
}

export const listPlaylists = async () =>
  ((await tx<Playlist[]>("readonly", (s) => s.getAll(), PL)) || []).sort((a, b) => a.createdAt - b.createdAt);
export const putPlaylist = (p: Playlist) => tx("readwrite", (s) => s.put(p), PL);
export const deletePlaylist = (id: string) => tx("readwrite", (s) => s.delete(id), PL);

export const listSongs = async () =>
  ((await tx<Song[]>("readonly", (s) => s.getAll())) || []).sort((a, b) => b.createdAt - a.createdAt);
export const getSong = (id: string) => tx<Song | undefined>("readonly", (s) => s.get(id));
export const putSong = (song: Song) => tx("readwrite", (s) => s.put(song));
export const deleteSong = (id: string) => tx("readwrite", (s) => s.delete(id));

export async function patchSong(id: string, patch: Partial<Song>) {
  const cur = await getSong(id);
  if (!cur) return;
  const next = { ...cur, ...patch };
  await putSong(next);
  return next;
}
