"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { patchSong, type Song } from "@/lib/db";
import { Engine } from "@/lib/engine";
import { ALL, activeIndex, fmtTime, hasParts, isSynced, parseArtists, parseLrc, toLrc } from "@/lib/lrc";
import LyricsEditor from "./LyricsEditor";
import { autoTagParts, transcribeSong } from "@/lib/pipeline";

// Player colors in duet mode (click a player's dot to cycle through these)
const PLAYER_COLORS = ["#ff5c8a", "#3ecbff", "#ffc24b", "#7dff9a", "#c08bff", "#ff8f4d"];

export default function Player({
  song, onChange, onEnded, autoplay,
}: { song: Song; onChange: () => void; onEnded?: () => void; autoplay?: boolean }) {
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;
  const engineRef = useRef<Engine | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState("");
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [vocal, setVocal] = useState(0);
  const [volume, setVolume] = useState(1);
  const [editing, setEditing] = useState<false | "default" | "parts">(false);
  const [duetPanel, setDuetPanel] = useState(false);
  const [duetLocal, setDuetLocal] = useState(song.duet);
  const duetSaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => setDuetLocal(song.duet), [song.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [offset, setOffset] = useState(song.offset || 0);
  const [pitch, setPitchState] = useState(song.pitch || 0);
  const lyricsBox = useRef<HTMLDivElement>(null);
  const userScrollUntil = useRef(0);

  const artists = useMemo(
    () => (song.artists?.length ? song.artists : parseArtists(song.artist, song.title)),
    [song.artists, song.artist, song.title]
  );
  const lines = useMemo(() => parseLrc(song.lrc, artists), [song.lrc, artists]);
  const synced = isSynced(lines);
  const lyricTime = time - offset;
  const active = synced ? activeIndex(lines, lyricTime) : -1;

  // Load stems into a fresh engine whenever the song changes.
  useEffect(() => {
    let cancelled = false;
    const eng = new Engine();
    engineRef.current = eng;
    eng.onEnded = () => { setPlaying(false); onEndedRef.current?.(); };
    setLoading(true); setLoadErr(""); setPlaying(false); setTime(0); setOffset(song.offset || 0);
    eng.load(song.stems)
      .then(() => {
        if (cancelled) return;
        setDuration(eng.duration); eng.setVocalLevel(vocal); eng.setVolume(volume);
        setPitchState(song.pitch || 0);
        if (song.pitch) eng.setPitch(song.pitch).catch(() => {});
        setLoading(false);
        if (autoplay) eng.play().then(() => setPlaying(eng.playing)).catch(() => {});
      })
      .catch((e) => !cancelled && setLoadErr(String(e?.message || e)));
    return () => { cancelled = true; eng.dispose(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song.id]);

  // Clock: drive UI from the engine's audio clock.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const e = engineRef.current;
      if (e) { setTime(e.currentTime); setPlaying(e.playing); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const toggle = useCallback(async () => {
    const e = engineRef.current;
    if (!e || loading) return;
    if (e.playing) e.pause(); else await e.play();
    setPlaying(e.playing);
  }, [loading]);

  const seek = useCallback((t: number) => { engineRef.current?.seek(t); setTime(t); userScrollUntil.current = 0; }, []);

  const changeKey = useCallback(async (next: number) => {
    next = Math.max(-6, Math.min(6, next));
    setPitchState(next);
    engineRef.current?.setPitch(next).catch(() => {});
    await patchSong(song.id, { pitch: next });
    onChange();
  }, [song.id, onChange]);

  // Keyboard shortcuts (disabled while the editor is open — it has its own).
  useEffect(() => {
    if (editing) return;
    const onKey = (ev: KeyboardEvent) => {
      if ((ev.target as HTMLElement)?.closest("input, textarea")) return;
      const e = engineRef.current;
      if (!e) return;
      if (ev.code === "Space") { ev.preventDefault(); toggle(); }
      else if (ev.key === "ArrowRight") seek(e.currentTime + 5);
      else if (ev.key === "ArrowLeft") seek(e.currentTime - 5);
      else if (ev.key.toLowerCase() === "v") { const v = vocal > 0 ? 0 : 0.6; setVocal(v); e.setVocalLevel(v); }
      else if (ev.key === "[") changeKey(pitch - 1);
      else if (ev.key === "]") changeKey(pitch + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing, toggle, seek, vocal, pitch, changeKey]);

  // Keep the active line centred (unless the user is scrolling around).
  useEffect(() => {
    if (active < 0 || Date.now() < userScrollUntil.current) return;
    const el = lyricsBox.current?.querySelector<HTMLElement>(`[data-i="${active}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [active]);

  const nudge = async (d: number) => {
    const o = Math.round((offset + d) * 100) / 100;
    setOffset(o);
    await patchSong(song.id, { offset: o });
    onChange();
  };

  // Progress through the current line, for the karaoke wipe.
  const lineProgress = (i: number) => {
    if (i !== active) return i < active ? 1 : 0;
    const start = lines[i].time!;
    const next = lines.slice(i + 1).find((l) => l.time !== null)?.time ?? Math.min(start + 6, duration - offset);
    const span = Math.max(0.3, Math.min(next - start, 8));
    return Math.max(0, Math.min(1, (lyricTime - start) / (span * 0.9)));
  };

  const hasVocalStem = song.stems.some((s) => s.kind === "vocals");

  // ---- duet mode ----
  // Any timed song can be a duet: without a featured artist the voices are "Singer 1/2".
  const duetArtists = artists.length >= 2 ? artists : [artists[0] || "Singer 1", "Singer 2"];
  const canDuet = synced && hasVocalStem;
  const duet: NonNullable<Song["duet"]> = duetLocal ?? { on: false, players: duetArtists.slice(0, 3).map((_, i) => ({ name: `Player ${i + 1}`, artist: i + 1 })) };
  const duetOn = canDuet && duet.on;
  const tagged = hasParts(lines);
  const detecting = song.partsState === "detecting";
  const usedArtists = [...new Set(lines.flatMap((l) => l.parts.filter((p) => p !== ALL)))].sort();

  // hear a few seconds of one singer's part, straight from the vocal track
  const sampleRef = useRef<HTMLAudioElement | null>(null);
  const hearPart = (artist: number) => {
    const vocals = song.stems.find((x) => x.kind === "vocals")?.blob;
    if (!vocals) return;
    const idx = lines.map((l, i) => (l.parts.length === 1 && l.parts[0] === artist && l.time != null ? i : -1)).filter((i) => i >= 0);
    const span = (i: number) => (lines.slice(i + 1).find((x) => x.time != null)?.time ?? lines[i].time! + 4) - lines[i].time!;
    const pick = idx.find((i) => span(i) >= 2.5) ?? idx[0];
    if (pick == null) return;
    engineRef.current?.pause();
    sampleRef.current?.pause();
    const a = new Audio(URL.createObjectURL(vocals));
    sampleRef.current = a;
    a.currentTime = lines[pick].time!;
    a.play();
    setTimeout(() => { if (sampleRef.current === a) a.pause(); }, Math.min(span(pick), 5) * 1000);
  };
  const swapParts = async (a: number, b: number) => {
    const next = lines.map((l) => ({ ...l, parts: l.parts.map((p) => (p === a ? b : p === b ? a : p)).sort() }));
    await patchSong(song.id, { lrc: toLrc(next) });
    onChange();
  };
  // update the UI instantly, persist in the background (typing a name must not lag)
  const saveDuet = (next: NonNullable<Song["duet"]>) => {
    if (next.on && !duet.on && !tagged && !detecting) autoTagParts(song.id, onChange);
    setDuetLocal(next);
    clearTimeout(duetSaveTimer.current);
    duetSaveTimer.current = setTimeout(() => { patchSong(song.id, { duet: next }).then(onChange); }, 300);
  };
  const singersOf = (parts: number[]) => {
    if (!parts.length) return "";
    if (parts.includes(ALL)) return "Everyone";
    return parts
      .map((a) => {
        const who = duet.players.filter((p) => p.artist === a).map((p) => p.name).join(" & ");
        const art = duetArtists[a - 1] || `Singer ${a}`;
        return who ? `${who} · ${art}` : art;
      })
      .join("  +  ");
  };
  // Colors follow the PLAYER singing the line (not the artist), so everyone can spot their own lines.
  const playerColor = (i: number) => duet.players[i]?.color || PLAYER_COLORS[i % PLAYER_COLORS.length];
  const lineColors = (parts: number[]): string[] | null => {
    if (!duetOn || !parts.length) return null;
    if (parts.includes(ALL)) return ["#ffffff"];
    const cs = duet.players.flatMap((pl, i) => (parts.includes(pl.artist) ? [playerColor(i)] : []));
    return cs.length ? cs : ["#8d8b9e"]; // an artist nobody picked
  };
  const partClass = (parts: number[]) => {
    const cs = lineColors(parts);
    return !cs ? "" : cs.length > 1 ? "duo multi" : "duo";
  };
  const colorVars = (parts: number[]) => {
    const cs = lineColors(parts);
    return cs ? { ["--c" as any]: cs[0], ["--c2" as any]: cs[1] ?? cs[0] } : {};
  };
  const nextFreeColor = (i: number) => {
    const used = duet.players.map((_, j) => (j === i ? "" : playerColor(j)));
    const cur = PLAYER_COLORS.indexOf(playerColor(i));
    for (let k = 1; k <= PLAYER_COLORS.length; k++) {
      const c = PLAYER_COLORS[(cur + k) % PLAYER_COLORS.length];
      if (!used.includes(c)) return c;
    }
    return playerColor(i);
  };
  const sameParts = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

  // "You're up" cue: next line belongs to someone else and starts within 3 s
  let cue: { who: string; secs: number; parts: number[] } | null = null;
  if (duetOn && tagged && synced) {
    const nextIdx = lines.findIndex((l, i) => i > active && l.time !== null && l.text);
    const next = nextIdx >= 0 ? lines[nextIdx] : null;
    const cur = active >= 0 ? lines[active] : null;
    if (next && next.parts.length && (!cur || !sameParts(cur.parts, next.parts))) {
      const dt = next.time! - lyricTime;
      if (dt > 0 && dt <= 3) cue = { who: singersOf(next.parts), secs: Math.ceil(dt), parts: next.parts };
    }
  }

  return (
    <section className="player">
      <header className="now">
        <div>
          <h1>{song.title}</h1>
          <p>{song.artist}</p>
          {duetOn && (
            <div className="legend">
              {duet.players.map((pl, i) => (
                <span key={i} style={{ ["--c" as any]: playerColor(i) }}>
                  <i /> {pl.name} <small>{pl.artist ? duetArtists[pl.artist - 1] : "sits out"}</small>
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="now-actions">
          {canDuet && (
            <button className={`ghost duet-btn ${duetOn ? "on" : ""}`} onClick={() => setDuetPanel((v) => !v)}>
              🎤 Duet{duetOn ? " on" : ""}
            </button>
          )}
          <button className="ghost" onClick={() => setEditing("default")}>Edit lyrics</button>
        </div>
      </header>

      {duetPanel && canDuet && (
        <div className="duet-panel">
          <div className="duet-head">
            <b>Duet mode</b>
            <label className="switch">
              <input type="checkbox" checked={duet.on} onChange={(e) => saveDuet({ ...duet, on: e.target.checked })} />
              <span>{duet.on ? "On" : "Off"}</span>
            </label>
          </div>
          {duet.players.map((pl, i) => (
            <div key={i} className="duet-row" style={{ ["--c" as any]: playerColor(i) }}>
              <button
                className="color-dot"
                title="Change this player's color"
                aria-label={`Change ${pl.name}'s color`}
                onClick={() => saveDuet({ ...duet, players: duet.players.map((x, j) => (j === i ? { ...x, color: nextFreeColor(i) } : x)) })}
              />
              <input
                value={pl.name}
                onChange={(e) => saveDuet({ ...duet, players: duet.players.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })}
                aria-label={`Player ${i + 1} name`}
              />
              <span>sings</span>
              <select
                value={pl.artist}
                onChange={(e) => saveDuet({ ...duet, players: duet.players.map((x, j) => (j === i ? { ...x, artist: Number(e.target.value) } : x)) })}
              >
                {duetArtists.map((a, j) => <option key={j} value={j + 1}>{a}</option>)}
                <option value={0}>— sits out —</option>
              </select>
            </div>
          ))}
          <div className="duet-foot">
            {duet.players.length < 3 && (
              <button className="link" onClick={() => saveDuet({ ...duet, players: [...duet.players, { name: `Player ${duet.players.length + 1}`, artist: Math.min(duet.players.length + 1, duetArtists.length) }] })}>
                + Add player
              </button>
            )}
            {duet.players.length > 2 && (
              <button className="link" onClick={() => saveDuet({ ...duet, players: duet.players.slice(0, -1) })}>Remove player {duet.players.length}</button>
            )}
          </div>
          <div className="whoswho">
            {detecting ? (
              <p className="hint"><i className="spin" /> Listening to the vocals to work out who sings each line… (about 10–20 s)</p>
            ) : song.partsState === "failed" ? (
              <p className="hint">Couldn’t detect the singers: {song.partsError}{" "}
                <button className="link" onClick={() => autoTagParts(song.id, onChange, { force: true })}>Try again</button></p>
            ) : !tagged ? (
              <button onClick={() => autoTagParts(song.id, onChange)}>🎧 Detect who sings each line</button>
            ) : (
              <>
                <p className="hint">
                  {song.partsSource === "voice" ? "Detected by voice. " : ""}Check who’s who: play each part, and swap if the names are backwards.
                </p>
                {usedArtists.map((a, i) => (
                  <div key={a} className="who-row">
                    <button className="ghost small" onClick={() => hearPart(a)}>▶ Hear {duetArtists[a - 1] || `Singer ${a}`}</button>
                    <span>{lines.filter((l) => l.parts.includes(a)).length} lines</span>
                    {i < usedArtists.length - 1 && (
                      <button className="ghost small swap" title={`Swap ${duetArtists[a - 1]} and ${duetArtists[usedArtists[i + 1] - 1]}`}
                        onClick={() => swapParts(a, usedArtists[i + 1])}>⇄ Swap with {duetArtists[usedArtists[i + 1] - 1] || `Singer ${usedArtists[i + 1]}`}</button>
                    )}
                  </div>
                ))}
                <p className="hint">
                  <button className="link" onClick={() => autoTagParts(song.id, onChange, { force: true })}>Re-detect</button>
                  {" · "}
                  <button className="link" onClick={() => { setDuetPanel(false); setEditing("parts"); }}>Fix single lines</button>
                </p>
              </>
            )}
          </div>
        </div>
      )}

      <div
        className="lyrics"
        ref={lyricsBox}
        onWheel={() => (userScrollUntil.current = Date.now() + 3000)}
        onTouchMove={() => (userScrollUntil.current = Date.now() + 3000)}
      >
        {loadErr && <p className="notice">Couldn’t load audio: {loadErr}</p>}
        {!song.lrc && song.lyricsState === "transcribing" && (
          <div className="notice">
            <p><i className="spin" /> No lyrics online, so the AI is listening to the vocals and writing them out…</p>
            <p className="sub">
              {song.lyricsStage === "model"
                ? `Downloading the speech AI (one-time)${song.lyricsProgress != null ? ` ${song.lyricsProgress}%` : ""}`
                : "Transcribing. This usually takes under a minute."}
            </p>
          </div>
        )}
        {!song.lrc && song.lyricsState !== "transcribing" && (
          <div className="notice">
            {song.lyricsState === "failed"
              ? <p>Couldn’t transcribe the vocals: {song.lyricsError}</p>
              : <p>No lyrics found yet.</p>}
            <div className="notice-actions">
              <button onClick={() => setEditing("default")}>Search or add lyrics</button>
              {hasVocalStem && (
                <button className="ghost" onClick={() => transcribeSong(song.id, onChange)}>Transcribe from vocals</button>
              )}
            </div>
          </div>
        )}
        {song.lrc && song.lyricsSource === "AI transcribed" && (
          <div className="notice small ai">
            ✦ These lyrics were written by AI from the vocals and may have mistakes.{" "}
            <button className="link" onClick={() => setEditing("default")}>Edit lyrics</button> to fix them.
          </div>
        )}
        {duetOn && song.lrc && !tagged && (
          <div className="notice small">
            {detecting
              ? <><i className="spin" /> Working out who sings each line…</>
              : <>No lines say who sings them yet. <button className="link" onClick={() => autoTagParts(song.id, onChange)}>Detect automatically</button></>}
          </div>
        )}
        {song.lrc && !synced && (
          <div className="notice small">
            These lyrics aren’t timed. <button className="link" onClick={() => setEditing("default")}>Tap-sync them</button> to make them follow the song.
          </div>
        )}
        {cue && (
          <div className="cue" style={colorVars(cue.parts)}>
            🎤 <b>{cue.who}</b>, you're up in {cue.secs}…
          </div>
        )}
        <div className="pad" />
        {lines.map((l, i) => {
          const state = !synced ? "plain" : i === active ? "active" : i < active ? "past" : "future";
          const p = synced ? lineProgress(i) : 0;
          const showWho = duetOn && l.parts.length > 0 && (i === 0 || !sameParts(lines[i - 1].parts, l.parts));
          return (
            <div key={i} className="line-wrap" style={colorVars(l.parts)}>
              {showWho && <span className={`who ${partClass(l.parts)}`}>{singersOf(l.parts)}</span>}
              <p
                data-i={i}
                className={`line ${state} ${l.text ? "" : "gap"} ${partClass(l.parts)}`}
                style={{ ["--p" as any]: `${(p * 100).toFixed(1)}%` }}
                onClick={() => l.time !== null && seek(l.time + offset)}
              >
                <span className="fill">{l.text || "♪"}</span>
              </p>
            </div>
          );
        })}
        <div className="pad" />
      </div>

      <footer className="controls">
        <div className="scrub">
          <span>{fmtTime(time)}</span>
          <input
            type="range" min={0} max={duration || 1} step={0.01} value={Math.min(time, duration || 1)}
            onChange={(e) => seek(Number(e.target.value))}
            style={{ ["--fill" as any]: `${duration ? (time / duration) * 100 : 0}%` }}
          />
          <span>{fmtTime(duration)}</span>
        </div>
        <div className="row">
          <button className="ctl" onClick={() => seek(time - 10)} aria-label="Back 10 seconds">−10</button>
          <button className="play" onClick={toggle} disabled={loading} aria-label={playing ? "Pause" : "Play"}>
            {loading ? <i className="spin" /> : playing ? "❚❚" : "▶"}
          </button>
          <button className="ctl" onClick={() => seek(time + 10)} aria-label="Forward 10 seconds">+10</button>

          <label className={`slider vocal ${hasVocalStem ? "" : "off"}`} title="Guide vocals (V)">
            <span>Vocals</span>
            <input
              type="range" min={0} max={1} step={0.01} value={vocal} disabled={!hasVocalStem}
              onChange={(e) => { const v = Number(e.target.value); setVocal(v); engineRef.current?.setVocalLevel(v); }}
            />
            <b>{Math.round(vocal * 100)}%</b>
          </label>
          <label className="slider" title="Volume">
            <span>Volume</span>
            <input
              type="range" min={0} max={1} step={0.01} value={volume}
              onChange={(e) => { const v = Number(e.target.value); setVolume(v); engineRef.current?.setVolume(v); }}
            />
          </label>
          <div className={`key ${pitch ? "shifted" : ""}`} title="Change key without changing speed ( [ and ] )">
            <span>Key</span>
            <button onClick={() => changeKey(pitch - 1)} disabled={pitch <= -6} aria-label="Lower key">♭</button>
            <b onClick={() => changeKey(0)} title="Click to reset to original key">
              {pitch === 0 ? "Original" : `${pitch > 0 ? "+" : "−"}${Math.abs(pitch)}`}
            </b>
            <button onClick={() => changeKey(pitch + 1)} disabled={pitch >= 6} aria-label="Raise key">♯</button>
          </div>
          {synced && (
            <div className="offset" title="Shift lyric timing if they run early or late">
              <span>Lyrics</span>
              <button onClick={() => nudge(-0.25)}>−</button>
              <b>{offset > 0 ? "+" : ""}{offset.toFixed(2)}s</b>
              <button onClick={() => nudge(0.25)}>+</button>
            </div>
          )}
        </div>
      </footer>

      {editing && engineRef.current && (
        <LyricsEditor
          initialTab={editing === "parts" ? "parts" : undefined}
          song={song}
          engine={engineRef.current}
          onClose={() => setEditing(false)}
          onSaved={() => { setEditing(false); onChange(); }}
        />
      )}
    </section>
  );
}
