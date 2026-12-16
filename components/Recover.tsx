"use client";
import { useEffect, useRef, useState } from "react";
import type { Song } from "@/lib/db";
import { recoverSong } from "@/lib/pipeline";

type Job = { id: string; at: number; mb: number };

/**
 * "Recover songs": songs this computer already removed the vocals from but that aren't in the
 * browser's library (e.g. the library was lost when the disk filled up). Listen, name, add back.
 */
export default function Recover({ songs, onChange }: { songs: Song[]; onChange: () => void }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [open, setOpen] = useState(false);
  const [names, setNames] = useState<Record<string, { title: string; artist: string }>>({});
  const [hidden, setHidden] = useState<string[]>([]);
  const [playing, setPlaying] = useState<string | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement[]>([]);

  useEffect(() => {
    if (!/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return;
    fetch("/api/recover").then((r) => r.json()).then((d) => setJobs(d.jobs || [])).catch(() => {});
    try { setHidden(JSON.parse(localStorage.getItem("karaoke-recover-hidden") || "[]")); } catch {}
  }, []);

  const inLibrary = new Set(songs.map((s) => s.predictionId).filter(Boolean));
  const left = jobs.filter((j) => !inLibrary.has(j.id) && !hidden.includes(j.id));

  const stop = () => { audio.current.forEach((a) => a.pause()); audio.current = []; setPlaying(null); };
  useEffect(() => { if (!open) stop(); }, [open]);

  const listen = (id: string) => {
    const wasThis = playing === id;
    stop();
    if (wasThis) return;
    // play both halves together so it sounds like the original song
    const a = ["no_vocals", "vocals"].map((n) => new Audio(`/api/stem?job=${id}&name=${n}`));
    a.forEach((x) => { x.currentTime = 30; x.play().catch(() => {}); });
    a[0].onended = stop;
    audio.current = a;
    setPlaying(id);
  };

  const skip = (id: string) => {
    const next = [...hidden, id];
    setHidden(next);
    localStorage.setItem("karaoke-recover-hidden", JSON.stringify(next));
  };

  const add = async (id: string) => {
    stop();
    const n = names[id] || { title: "", artist: "" };
    setBusy(id);
    setErrs({ ...errs, [id]: "" });
    try {
      await recoverSong(id, n.title, n.artist, onChange);
    } catch (e: any) {
      const msg = String(e?.message || e);
      setErrs({ ...errs, [id]: /backing store|indexeddb|quota|storage/i.test(msg)
        ? "Your browser couldn't save it to the library. Close every browser window, reopen, and try again."
        : `Couldn't add it: ${msg}` });
    } finally { setBusy(null); }
  };

  if (!left.length) return null;
  return (
    <>
      <button className="link recover-link" onClick={() => setOpen(true)}>↺ Recover songs ({left.length})</button>
      {open && (
        <div className="modal" onClick={() => setOpen(false)}>
          <div className="recover-card" onClick={(e) => e.stopPropagation()}>
            <button className="x close" aria-label="Close" onClick={() => setOpen(false)}>×</button>
            <h2>Recover songs</h2>
            <p className="dim">
              This computer still has these songs with the vocals already removed, but they&apos;re missing from your library.
              Press ▶ to hear one, type its name, and press Add. Yoki finds the lyrics again from the name (you can also rename it later).
            </p>
            <ul className="recover-list">
              {left.map((j) => {
                const n = names[j.id] || { title: "", artist: "" };
                const set = (k: "title" | "artist", v: string) => setNames({ ...names, [j.id]: { ...n, [k]: v } });
                return (
                  <li key={j.id}>
                    <button className={`ghost small ${playing === j.id ? "on" : ""}`} onClick={() => listen(j.id)} aria-label="Listen">
                      {playing === j.id ? "❚❚" : "▶"}
                    </button>
                    <div className="when">{new Date(j.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</div>
                    <input placeholder="Song title" value={n.title} onChange={(e) => set("title", e.target.value)} />
                    <input placeholder="Artist" value={n.artist} onChange={(e) => set("artist", e.target.value)} />
                    <button className="small" disabled={busy === j.id} onClick={() => add(j.id)}>{busy === j.id ? "Adding…" : "Add"}</button>
                    <button className="link" onClick={() => skip(j.id)} title="Hide this one">Skip</button>
                    {errs[j.id] && <p className="recover-err">{errs[j.id]}</p>}
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </>
  );
}
