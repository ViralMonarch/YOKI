"use client";
import { useEffect, useState } from "react";
import type { Playlist, Song } from "@/lib/db";
import { fmtTime } from "@/lib/lrc";

const LABEL: Record<Song["status"], string> = {
  uploading: "Uploading…",
  separating: "Removing vocals…",
  downloading: "Saving stems…",
  ready: "",
  error: "Failed",
};

function statusText(s: Song) {
  if (s.status !== "separating") return LABEL[s.status];
  const pct = typeof s.progress === "number" ? ` ${s.progress}%` : "";
  switch (s.stage) {
    case "queued": return "Waiting for previous song…";
    case "decoding": return "Reading audio…";
    case "model": return `Downloading AI (one-time)${pct}`;
    case "init": case "loading": case "starting": return "Starting AI…";
    case "encoding": return `Saving${pct}`;
    default: return `Removing vocals${pct}`;
  }
}

export default function Library({
  songs, currentId, playlist, playlists, onSelect, onDelete, onToggleInPlaylist, onMove, onRetry,
}: {
  songs: Song[]; // already filtered/ordered for the current view
  currentId: string | null;
  playlist: Playlist | null; // null = "All songs"
  playlists: Playlist[];
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onToggleInPlaylist: (playlistId: string, songId: string) => void;
  onMove: (songId: string, dir: -1 | 1) => void;
  onRetry: (songId: string) => void;
}) {
  const [menuFor, setMenuFor] = useState<string | null>(null);
  useEffect(() => {
    if (!menuFor) return;
    const close = () => setMenuFor(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [menuFor]);

  if (!songs.length)
    return (
      <p className="empty">
        {playlist ? "This playlist is empty. In All songs, use ＋ on a song to add it here." : "Your library is empty. Add a song above."}
      </p>
    );

  return (
    <ul className="lib">
      {songs.map((s, i) => (
        <li
          key={s.id}
          className={`${s.id === currentId ? "on" : ""} ${s.status}`}
          onClick={() => s.status === "ready" && onSelect(s.id)}
          title={s.error || ""}
        >
          {playlist && <span className="num">{i + 1}</span>}
          <div className="meta">
            <span className="t">{s.title || "Untitled"}</span>
            <span className="a">{s.artist || "Unknown artist"}</span>
            {s.status !== "ready" && (
              <span className={`pill ${s.status}`}>
                {s.status !== "error" && <i className="spin" />}
                {statusText(s)}
              </span>
            )}
            {s.status === "error" && <span className="err">{s.error}</span>}
            {s.status === "error" && s.source === "youtube" && (
              <button className="retry" onClick={(e) => { e.stopPropagation(); onRetry(s.id); }}>↻ Try again</button>
            )}
          </div>
          <div className="side">
            {s.duration > 0 && <span className="d">{fmtTime(s.duration)}</span>}
            {s.lyricsState === "transcribing" && <span className="nolyr" title="AI is writing the lyrics"><i className="spin" /></span>}
            {!s.lrc && s.status === "ready" && s.lyricsState !== "transcribing" && <span className="nolyr" title="No lyrics yet">♪?</span>}
            {s.lyricsSource === "AI transcribed" && <span className="ailyr" title="Lyrics written by AI">✦</span>}
            {playlist ? (
              <span className="rowtools">
                <button className="x" aria-label="Move up" disabled={i === 0} onClick={(e) => { e.stopPropagation(); onMove(s.id, -1); }}>↑</button>
                <button className="x" aria-label="Move down" disabled={i === songs.length - 1} onClick={(e) => { e.stopPropagation(); onMove(s.id, 1); }}>↓</button>
                <button className="x" title="Remove from this playlist (stays in All songs)" aria-label="Remove from playlist"
                  onClick={(e) => { e.stopPropagation(); onToggleInPlaylist(playlist.id, s.id); }}>−</button>
              </span>
            ) : (
              <span className="rowtools">
                <button className="x" title="Add to playlist" aria-label="Add to playlist"
                  onClick={(e) => { e.stopPropagation(); setMenuFor(menuFor === s.id ? null : s.id); }}>＋</button>
                <button className="x" aria-label="Delete song"
                  onClick={(e) => { e.stopPropagation(); if (confirm(`Delete “${s.title}” from your library? It will be removed from every playlist too.`)) onDelete(s.id); }}>×</button>
              </span>
            )}
          </div>
          {menuFor === s.id && (
            <div className="plmenu" onClick={(e) => e.stopPropagation()}>
              <b>Add to playlist</b>
              {!playlists.length && <span className="hint">Make a playlist first with “＋ New” above.</span>}
              {playlists.map((p) => (
                <label key={p.id}>
                  <input type="checkbox" checked={p.songIds.includes(s.id)} onChange={() => onToggleInPlaylist(p.id, s.id)} />
                  {p.name}
                </label>
              ))}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
