"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AddSong from "@/components/AddSong";
import Library from "@/components/Library";
import Player from "@/components/Player";
import PhoneLink from "@/components/PhoneLink";
import Recover from "@/components/Recover";
import {
  deletePlaylist, deleteSong, listPlaylists, listSongs, persistStorage, putPlaylist, type Playlist, type Song,
} from "@/lib/db";
import { resume, retrySong } from "@/lib/pipeline";

const VIEW_KEY = "karaoke-view";
const UP_NEXT_SECS = 5;

export default function Home() {
  const [songs, setSongs] = useState<Song[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [view, setView] = useState<string | null>(null); // playlist id, null = All songs
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [autoPlayId, setAutoPlayId] = useState<string | null>(null);
  const [pendingOpen, setPendingOpen] = useState<string | null>(null);
  const [upNext, setUpNext] = useState<{ id: string; secs: number } | null>(null);
  const [saved, setSaved] = useState<boolean | null>(null);
  const [dbError, setDbError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [playNonce, setPlayNonce] = useState(0); // bump to (re)start playback even if the song is already open

  const onDbError = (e: unknown) => setDbError(String((e as Error)?.message || e));
  const refresh = useCallback(async () => { try { setSongs(await listSongs()); } catch (e) { onDbError(e); } }, []);
  const refreshPlaylists = useCallback(async () => { try { setPlaylists(await listPlaylists()); } catch (e) { onDbError(e); } }, []);

  useEffect(() => {
    persistStorage().then(setSaved).catch(() => {});
    Promise.all([listSongs(), listPlaylists()]).then(([all, pls]) => {
      setSongs(all);
      setPlaylists(pls);
      const v = localStorage.getItem(VIEW_KEY);
      if (v && pls.some((p) => p.id === v)) setView(v);
      all.forEach((s) => resume(s, refresh));
      const firstReady = all.find((s) => s.status === "ready");
      if (firstReady) setCurrentId(firstReady.id);
      setLoaded(true);
    }).catch((e) => { setDbError(String(e?.message || e)); setLoaded(true); });
  }, [refresh]);

  // remember the open playlist (only after the saved one was read back, or startup would wipe it)
  useEffect(() => {
    if (!loaded) return;
    view ? localStorage.setItem(VIEW_KEY, view) : localStorage.removeItem(VIEW_KEY);
  }, [view, loaded]);

  // Auto-open a newly added song once it's ready, if nothing is playing yet.
  useEffect(() => {
    if (!pendingOpen) return;
    const s = songs.find((x) => x.id === pendingOpen);
    if (s?.status === "ready") {
      if (!currentId) setCurrentId(s.id);
      setPendingOpen(null);
    } else if (s?.status === "error") setPendingOpen(null);
  }, [songs, pendingOpen, currentId]);

  const playlist = playlists.find((p) => p.id === view) || null;
  const viewSongs = useMemo(() => {
    if (!playlist) return songs;
    const byId = new Map(songs.map((s) => [s.id, s]));
    return playlist.songIds.map((id) => byId.get(id)).filter((s): s is Song => !!s);
  }, [songs, playlist]);

  const current = songs.find((s) => s.id === currentId && s.status === "ready") || null;

  // ---- playlists ----
  const newPlaylist = async () => {
    const name = prompt("Name your playlist", `Playlist ${playlists.length + 1}`)?.trim();
    if (!name) return;
    const p: Playlist = { id: Math.random().toString(36).slice(2, 10), name, songIds: [], createdAt: Date.now() };
    await putPlaylist(p);
    await refreshPlaylists();
    setView(p.id);
  };
  const renamePlaylist = async () => {
    if (!playlist) return;
    const name = prompt("Rename playlist", playlist.name)?.trim();
    if (!name) return;
    await putPlaylist({ ...playlist, name });
    refreshPlaylists();
  };
  const removePlaylist = async () => {
    if (!playlist || !confirm(`Delete the playlist “${playlist.name}”? The songs stay in All songs.`)) return;
    await deletePlaylist(playlist.id);
    setView(null);
    refreshPlaylists();
  };
  const toggleInPlaylist = async (pid: string, sid: string) => {
    const p = playlists.find((x) => x.id === pid);
    if (!p) return;
    const songIds = p.songIds.includes(sid) ? p.songIds.filter((x) => x !== sid) : [...p.songIds, sid];
    await putPlaylist({ ...p, songIds });
    refreshPlaylists();
  };
  const move = async (sid: string, dir: -1 | 1) => {
    if (!playlist) return;
    const ids = [...playlist.songIds];
    const i = ids.indexOf(sid), j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    await putPlaylist({ ...playlist, songIds: ids });
    refreshPlaylists();
  };
  const deleteFromLibrary = async (id: string) => {
    await deleteSong(id);
    for (const p of playlists) if (p.songIds.includes(id)) await putPlaylist({ ...p, songIds: p.songIds.filter((x) => x !== id) });
    if (id === currentId) setCurrentId(null);
    refresh();
    refreshPlaylists();
  };

  // ---- play-through: when a song ends, the next ready song in this view starts after a countdown ----
  const playable = viewSongs.filter((s) => s.status === "ready");
  const playAll = () => {
    if (!playable.length) return;
    setUpNext(null);
    setCurrentId(playable[0].id);
    setAutoPlayId(playable[0].id);
    setPlayNonce((n) => n + 1);
  };
  const onSongEnded = () => {
    const i = playable.findIndex((s) => s.id === currentId);
    const next = i >= 0 ? playable[i + 1] : undefined;
    if (next) setUpNext({ id: next.id, secs: UP_NEXT_SECS });
  };
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    if (!upNext) return;
    if (upNext.secs <= 0) {
      setCurrentId(upNext.id);
      setAutoPlayId(upNext.id);
      setPlayNonce((n) => n + 1);
      setUpNext(null);
      return;
    }
    timer.current = setTimeout(() => setUpNext((u) => (u ? { ...u, secs: u.secs - 1 } : u)), 1000);
    return () => clearTimeout(timer.current);
  }, [upNext]);
  const nextSong = upNext ? songs.find((s) => s.id === upNext.id) : null;

  return (
    <main className="app">
      <aside className="sidebar">
        <div className="brand">
          <img className="mark" src="/yoki-face.svg" alt="" width={30} height={30} /> <span aria-label="Yoki">Yok<span className="idot" aria-hidden="true">ı<b /></span></span>
        </div>
        {dbError && (
          <div className="dberror" role="alert">
            <b>Your browser can&apos;t open Yoki&apos;s library</b>, so new songs can&apos;t be saved.
            <ol>
              <li>Close <b>every</b> window of this browser, then open it again.</li>
              <li>Still broken? Click the icon at the left of the address bar → <b>Site settings</b> → <b>Delete data</b>, then reload.
                Songs this computer already processed can be added back with <b>↺ Recover songs</b>.</li>
            </ol>
            <small>{dbError}</small>
          </div>
        )}
        <AddSong onChange={refresh} onAdded={(id) => { setPendingOpen(id); if (playlist) toggleInPlaylist(playlist.id, id); }} />

        <div className="views">
          <button className={!view ? "on" : ""} onClick={() => setView(null)}>All songs <small>{songs.length}</small></button>
          {playlists.map((p) => (
            <button key={p.id} className={view === p.id ? "on" : ""} onClick={() => setView(p.id)}>
              {p.name} <small>{p.songIds.length}</small>
            </button>
          ))}
          <button className="new" onClick={newPlaylist}>＋ New</button>
        </div>
        <div className="viewbar">
          <button className="ghost small" onClick={playAll} disabled={!playable.length}>▶ Play all</button>
          {playlist && (
            <>
              <button className="link" onClick={renamePlaylist}>Rename</button>
              <button className="link" onClick={removePlaylist}>Delete playlist</button>
            </>
          )}
        </div>

        <Library
          songs={viewSongs}
          currentId={currentId}
          playlist={playlist}
          playlists={playlists}
          onSelect={(id) => {
            setUpNext(null); setCurrentId(id);
            // On a phone the player sits below the list: jump down to it.
            if (window.innerWidth <= 820) setTimeout(() => document.querySelector(".stage")?.scrollIntoView({ behavior: "smooth" }), 50);
          }}
          onDelete={deleteFromLibrary}
          onToggleInPlaylist={toggleInPlaylist}
          onMove={move}
          onRetry={(id) => { const s = songs.find((x) => x.id === id); if (s) retrySong(s, refresh); }}
        />
        <Recover songs={songs} onChange={refresh} />
        <PhoneLink />
        <p className="saved" title="Songs are stored in this browser on this computer">
          {saved ? "✓ Library saved on this computer" : saved === false ? "Library saved in this browser" : ""}
        </p>
      </aside>
      {current ? (
        <div className="stage">
          <Player key={`${current.id}:${playNonce}`} song={current} onChange={refresh} onEnded={onSongEnded} autoplay={autoPlayId === current.id} />
          {upNext && nextSong && (
            <div className="upnext">
              <span>Up next</span>
              <b>{nextSong.title}</b>
              <small>{nextSong.artist}</small>
              <div className="count">{upNext.secs}</div>
              <div className="row-end">
                <button className="ghost" onClick={() => setUpNext(null)}>Stop here</button>
                <button onClick={() => setUpNext({ ...upNext, secs: 0 })}>Play now</button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <section className="player idle">
          <div>
            <h1>Sing anything.</h1>
            <p>Drop in a song or paste a YouTube link. The vocals get removed, the lyrics get fetched and synced, and you take the mic.</p>
            <ol>
              <li>Add a track on the left. It stays in your library for next time.</li>
              <li>Wait ~30–60s while the AI removes the vocals</li>
              <li>Press play. <kbd>Space</kbd> plays or pauses, <kbd>←</kbd>/<kbd>→</kbd> seek, and <kbd>V</kbd> toggles guide vocals</li>
            </ol>
          </div>
        </section>
      )}
    </main>
  );
}
