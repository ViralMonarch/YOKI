"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { patchSong, type Song } from "@/lib/db";
import type { Engine } from "@/lib/engine";
import { ALL, fmtTime, fmtTs, headerNames, isSynced, parseArtists, parseLrc, toLrc, type LyricLine } from "@/lib/lrc";
import { alignParts } from "@/lib/align";
import { detectVoices, type VoiceResult } from "@/lib/voices";
import { searchLyrics, transcribeSong, type LyricHit } from "@/lib/pipeline";

type Tab = "search" | "edit" | "sync" | "parts";

export default function LyricsEditor({
  song, engine, onClose, onSaved, initialTab,
}: { song: Song; engine: Engine; onClose: () => void; onSaved: () => void; initialTab?: Tab }) {
  const [tab, setTab] = useState<Tab>(initialTab ?? (song.lrc ? "edit" : "search"));
  const [draft, setDraft] = useState(song.lrc);
  const [source, setSource] = useState(song.lyricsSource || "");
  const [title, setTitle] = useState(song.title);
  const [artist, setArtist] = useState(song.artist);
  const [artists, setArtists] = useState<string[]>(() => {
    const a = song.artists?.length ? song.artists : parseArtists(song.artist, song.title);
    return [a[0] || "", a[1] || "", a[2] || ""];
  });
  const artistList = artists.map((a) => a.trim());

  // --- search
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<LyricHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchErr, setSearchErr] = useState("");
  const [preview, setPreview] = useState<LyricHit | null>(null);

  const runSearch = async () => {
    setSearching(true); setSearchErr(""); setPreview(null);
    try {
      setHits(await searchLyrics(q.trim() ? { q: q.trim(), duration: Math.round(engine.duration) } : { title, artist, duration: Math.round(engine.duration) }));
    } catch (e: any) { setSearchErr(e.message); setHits([]); }
    setSearching(false);
  };
  useEffect(() => { if (tab === "search" && hits === null) runSearch(); /* eslint-disable-next-line */ }, [tab]);

  const useHit = (h: LyricHit) => {
    setDraft(h.syncedLyrics || h.plainLyrics || "");
    setSource(`LRCLIB #${h.id}`);
    setTab("edit");
  };

  // --- tap sync
  const syncSrc = useMemo(() => parseLrc(draft, artistList), [draft, tab]); // eslint-disable-line
  const syncLines = useMemo(() => syncSrc.map((l) => l.text), [syncSrc]);
  const [stamps, setStamps] = useState<(number | null)[]>([]);
  const [cursor, setCursor] = useState(0);
  const [, force] = useState(0);
  const listRef = useRef<HTMLOListElement>(null);

  const startSync = async () => {
    setStamps(syncLines.map(() => null));
    setCursor(0);
    engine.seek(0);
    await engine.play();
  };

  useEffect(() => {
    if (tab !== "sync") return;
    const id = setInterval(() => force((n) => n + 1), 100);
    const onKey = (ev: KeyboardEvent) => {
      if ((ev.target as HTMLElement)?.closest("input, textarea")) return;
      if (ev.code === "Space" || ev.key === "ArrowDown" || ev.key === "Enter") {
        ev.preventDefault();
        if (!engine.playing) return;
        setStamps((s) => { const n = [...s]; n[cursor] = Math.max(0, engine.currentTime - 0.15); return n; }); // small reaction-time correction
        setCursor((c) => Math.min(c + 1, syncLines.length));
      } else if (ev.key === "Backspace" || ev.key === "ArrowUp") {
        ev.preventDefault();
        const prev = Math.max(0, cursor - 1);
        setStamps((s) => { const n = [...s]; n[prev] = null; return n; });
        setCursor(prev);
        const before = stamps.slice(0, prev).filter((x): x is number => x !== null).pop();
        engine.seek(Math.max(0, (before ?? 0) - 1));
      } else if (ev.key === "p" || ev.key === "P") {
        engine.playing ? engine.pause() : engine.play();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => { clearInterval(id); window.removeEventListener("keydown", onKey); };
  }, [tab, cursor, engine, syncLines.length, stamps]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${cursor}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [cursor]);

  const applySync = () => {
    const lines: LyricLine[] = syncSrc.map((l, i) => ({ time: stamps[i] ?? null, text: l.text, parts: l.parts }));
    setDraft(toLrc(lines));
    setSource("tap-synced");
    engine.pause();
    setTab("edit");
  };

  const save = async () => {
    await patchSong(song.id, {
      lrc: draft.trim(),
      lyricsSource: source === (song.lyricsSource || "") && draft !== song.lrc ? "edited" : source || "edited",
      title: title.trim() || song.title,
      artist: artist.trim(),
      artists: artistList.filter(Boolean),
    });
    onSaved();
  };

  const draftLines = parseLrc(draft, artistList);

  // --- parts (duet tagging)
  const [sel, setSel] = useState<{ a: number; b: number } | null>(null);
  const partsRef = useRef<HTMLOListElement>(null);
  const lo = sel ? Math.min(sel.a, sel.b) : -1, hi = sel ? Math.max(sel.a, sel.b) : -1;
  const assign = (parts: number[]) => {
    if (!sel) return;
    const next = draftLines.map((l, i) => (i >= lo && i <= hi ? { ...l, parts } : l));
    setDraft(toLrc(next));
    const n = Math.min(hi + 1, draftLines.length - 1);
    setSel({ a: n, b: n });
  };
  // auto-tagging helpers
  const [tool, setTool] = useState<null | "paste" | "voice">(null);
  const [pasteText, setPasteText] = useState("");
  const [toolMsg, setToolMsg] = useState("");
  const [voiceState, setVoiceState] = useState<{ stage: string; p?: number } | null>(null);
  const [voices, setVoices] = useState<VoiceResult | null>(null);
  const [voiceArtist, setVoiceArtist] = useState<number[]>([]);
  const vocalsBlob = song.stems.find((x) => x.kind === "vocals")?.blob;

  const applyPaste = () => {
    // names in the pasted headers that aren't in the artist list yet fill the empty slots
    const list = [...artistList];
    for (const n of headerNames(pasteText)) {
      const known = list.some((a) => a && (a.toLowerCase().includes(n.toLowerCase()) || n.toLowerCase().includes(a.toLowerCase())));
      const free = list.findIndex((a) => !a);
      if (!known && free >= 0) list[free] = n;
    }
    setArtists(list);
    const pasted = parseLrc(pasteText, list);
    if (!pasted.some((l) => l.parts.length)) {
      setToolMsg("Couldn't find singer labels like [Verse 2: Rihanna] in the pasted lyrics.");
      return;
    }
    const r = alignParts(parseLrc(draft, list), pasted);
    setDraft(toLrc(r.lines));
    setToolMsg(`Tagged ${r.matched} of ${r.total} lines from the pasted lyrics. Check any untagged ones below.`);
    setTool(null);
  };

  const runVoices = async () => {
    if (!vocalsBlob) return;
    const k = Math.max(2, artistList.filter(Boolean).length);
    setVoices(null); setToolMsg(""); setVoiceState({ stage: "starting" });
    try {
      const r = await detectVoices(vocalsBlob, draftLines, k, (stage, p) => setVoiceState({ stage, p }));
      setVoices(r);
      setVoiceArtist(r.groups.map((_, i) => Math.min(i + 1, k)));
    } catch (e: any) { setToolMsg(e.message); }
    setVoiceState(null);
  };

  const sampleAudio = useRef<HTMLAudioElement | null>(null);
  const playSample = (g: number) => {
    if (!vocalsBlob || !voices) return;
    engine.pause();
    const { start, end } = voices.groups[g].sample;
    sampleAudio.current?.pause();
    const a = new Audio(URL.createObjectURL(vocalsBlob));
    sampleAudio.current = a;
    a.currentTime = start;
    a.play();
    setTimeout(() => { if (sampleAudio.current === a) a.pause(); }, (end - start) * 1000);
  };

  const applyVoices = () => {
    if (!voices) return;
    const next = draftLines.map((l, i) => {
      const g = voices.labels[i];
      if (g == null) return l;
      const a = voiceArtist[g];
      return a ? { ...l, parts: [a] } : l;
    });
    setDraft(toLrc(next));
    const n = voices.labels.filter((g) => g != null && voiceArtist[g]).length;
    setToolMsg(`Tagged ${n} lines by voice. Play through and fix any that sound wrong; lines sung together need tagging as "Everyone" by hand.`);
    setVoices(null); setTool(null);
  };

  const playLine = (i: number) => {
    const t = draftLines[i]?.time;
    if (t == null) return;
    engine.seek(Math.max(0, t - 0.3));
    engine.play();
  };
  useEffect(() => {
    if (tab !== "parts") return;
    const onKey = (ev: KeyboardEvent) => {
      if ((ev.target as HTMLElement)?.closest("input, textarea")) return;
      const k = ev.key.toLowerCase();
      if (["1", "2", "3"].includes(k) && artistList[Number(k) - 1]) { ev.preventDefault(); assign([Number(k)]); }
      else if (k === "a") { ev.preventDefault(); assign([ALL]); }
      else if (k === "0" || k === "backspace" || k === "delete") { ev.preventDefault(); assign([]); }
      else if (k === "arrowdown" || k === "arrowup") {
        ev.preventDefault();
        const d = k === "arrowdown" ? 1 : -1;
        setSel((s) => {
          const cur = s ? s.b : -1;
          const n = Math.max(0, Math.min(draftLines.length - 1, cur + d));
          return ev.shiftKey && s ? { a: s.a, b: n } : { a: n, b: n };
        });
      } else if (k === "enter" && sel) { ev.preventDefault(); playLine(sel.b); }
      else if (k === "p") { ev.preventDefault(); engine.playing ? engine.pause() : engine.play(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  useEffect(() => {
    if (sel) partsRef.current?.querySelector(`[data-i="${sel.b}"]`)?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  return (
    <div className="modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet">
        <header>
          <h2>Lyrics</h2>
          <nav>
            {(["search", "edit", "sync", "parts"] as Tab[]).map((t) => (
              <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
                {t === "search" ? "Find online" : t === "edit" ? "Edit" : t === "sync" ? "Tap sync" : "Duet parts"}
              </button>
            ))}
          </nav>
          <button className="x" onClick={onClose} aria-label="Close">×</button>
        </header>

        {tab === "search" && (
          <div className="body search">
            <div className="fields">
              <label>Title<input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
              <label>Artist<input value={artist} onChange={(e) => setArtist(e.target.value)} /></label>
              <label className="wide">…or free search<input value={q} placeholder="e.g. adele hello" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && runSearch()} /></label>
              <button onClick={runSearch} disabled={searching}>{searching ? "Searching…" : "Search"}</button>
              {song.stems.some((s) => s.kind === "vocals") && (
                <button
                  className="ghost"
                  title="Let the AI listen to the vocals and write timed lyrics"
                  onClick={() => { transcribeSong(song.id, onSaved); onSaved(); }}
                >
                  ✦ Transcribe from vocals
                </button>
              )}
            </div>
            {searchErr && <p className="err">{searchErr}</p>}
            <div className="split">
              <ul className="hits">
                {hits?.length === 0 && !searching && <li className="none">No matches. Try different spelling, or paste lyrics in Edit.</li>}
                {hits?.map((h) => (
                  <li key={h.id} className={preview?.id === h.id ? "on" : ""} onClick={() => setPreview(h)}>
                    <div>
                      <b>{h.trackName}</b>
                      <span>{h.artistName}{h.albumName ? ` · ${h.albumName}` : ""}</span>
                    </div>
                    <div className="tags">
                      {h.syncedLyrics ? <em className="ok">Synced</em> : h.plainLyrics ? <em>Text only</em> : <em>Instrumental</em>}
                      <small>{fmtTime(h.duration)}{engine.duration ? ` (${h.duration - engine.duration >= 0 ? "+" : ""}${Math.round(h.duration - engine.duration)}s)` : ""}</small>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="preview">
                {preview ? (
                  <>
                    <pre>{parseLrc(preview.syncedLyrics || preview.plainLyrics || "").map((l) => l.text).join("\n") || "(no lyrics)"}</pre>
                    <button onClick={() => useHit(preview)} disabled={!preview.syncedLyrics && !preview.plainLyrics}>Use these lyrics</button>
                  </>
                ) : <p className="hint">Pick a result to preview it. A duration close to 0s difference is usually the right version.</p>}
              </div>
            </div>
          </div>
        )}

        {tab === "edit" && (
          <div className="body edit">
            <div className="fields">
              <label>Title<input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
              <label>Artist<input value={artist} onChange={(e) => setArtist(e.target.value)} /></label>
            </div>
            <p className="hint">
              Fix any words directly. Timestamps look like <code>[01:23.45]</code>. {isSynced(draftLines) ? `${draftLines.filter((l) => l.time !== null).length} timed lines.` : "Not timed yet — use Tap sync."}
              {" "}<button className="link" onClick={() => {
                const t = engine.currentTime;
                const ta = document.querySelector<HTMLTextAreaElement>(".edit textarea");
                if (!ta) return;
                const pos = ta.value.lastIndexOf("\n", ta.selectionStart - 1) + 1;
                const next = ta.value.slice(0, pos) + `[${fmtTs(t)}]` + ta.value.slice(pos).replace(/^\[\d+:\d+(?:\.\d+)?\]/, "");
                setDraft(next);
              }}>Stamp current line at {fmtTime(engine.currentTime)}</button>
            </p>
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} placeholder="Paste or type lyrics here, one line per lyric line." />
          </div>
        )}

        {tab === "sync" && (
          <div className="body sync">
            {!syncLines.length ? (
              <p className="hint">Add lyrics first (Find online or Edit), then come back to time them.</p>
            ) : (
              <>
                <p className="hint">
                  Press <kbd>Start</kbd>, then hit <kbd>Space</kbd> the moment each line begins. <kbd>Backspace</kbd> undoes the last line and rewinds. <kbd>P</kbd> pauses.
                  {" "}Turn the vocal slider up first so you can hear the singer.
                </p>
                <div className="syncbar">
                  <button onClick={startSync}>{stamps.some((s) => s !== null) ? "Restart" : "Start"}</button>
                  <span>{fmtTime(engine.currentTime)} · line {Math.min(cursor + 1, syncLines.length)}/{syncLines.length}</span>
                  <button onClick={applySync} disabled={!stamps.some((s) => s !== null)}>Done</button>
                </div>
                <ol ref={listRef} className="synclist">
                  {syncLines.map((t, i) => (
                    <li key={i} data-i={i} className={i === cursor ? "cur" : stamps[i] != null ? "done" : ""}>
                      <code>{stamps[i] != null ? fmtTs(stamps[i]!) : "--:--.--"}</code>
                      <span>{t || "♪"}</span>
                    </li>
                  ))}
                </ol>
              </>
            )}
          </div>
        )}

        {tab === "parts" && (
          <div className="body parts">
            <div className="fields">
              {[0, 1, 2].map((i) => (
                <label key={i} className={`artist-field p${i + 1}`}>
                  Artist {i + 1}{i === 2 ? " (optional)" : ""}
                  <input
                    value={artists[i]}
                    placeholder={i === 0 ? "Main artist" : "Featured artist"}
                    onChange={(e) => setArtists((a) => a.map((x, j) => (j === i ? e.target.value : x)))}
                  />
                </label>
              ))}
            </div>
            {draftLines.length > 0 && (
              <div className="autotag">
                <button className={`ghost ${tool === "paste" ? "on" : ""}`} onClick={() => { setTool(tool === "paste" ? null : "paste"); setToolMsg(""); }}>
                  📋 Paste labelled lyrics
                </button>
                <button
                  className={`ghost ${tool === "voice" ? "on" : ""}`}
                  disabled={!vocalsBlob || !isSynced(draftLines)}
                  title={!isSynced(draftLines) ? "Lyrics need to be timed first" : "Group lines by the voice singing them"}
                  onClick={() => { setTool(tool === "voice" ? null : "voice"); setToolMsg(""); }}
                >
                  🎧 Detect by voice
                </button>
                {toolMsg && <span className="toolmsg">{toolMsg}</span>}
              </div>
            )}
            {tool === "paste" && (
              <div className="toolpanel">
                <p className="hint">
                  Open the song on <b>Genius</b> (or any lyrics site that labels parts like <code>[Verse 2: Rihanna]</code>),
                  copy all the lyrics, and paste them here. The app matches them to your timed lines and tags each one.
                </p>
                <textarea value={pasteText} onChange={(e) => setPasteText(e.target.value)} placeholder={"[Verse 1: Drake]\n...\n[Chorus: Rihanna]\n..."} spellCheck={false} />
                <div className="row-end"><button onClick={applyPaste} disabled={!pasteText.trim()}>Tag lines from these lyrics</button></div>
              </div>
            )}
            {tool === "voice" && (
              <div className="toolpanel">
                {!voices && !voiceState && (
                  <>
                    <p className="hint">
                      The AI listens to each line of the vocal track and groups the lines by voice ({Math.max(2, artistList.filter(Boolean).length)} singers).
                      Then you play a sample of each voice and say who it is. Works best when the singers sound different. First use downloads a ~100MB voice model.
                    </p>
                    <div className="row-end"><button onClick={runVoices}>Analyse voices</button></div>
                  </>
                )}
                {voiceState && (
                  <p className="hint"><i className="spin" />{" "}
                    {voiceState.stage === "model" ? `Downloading voice model (one-time)${voiceState.p != null ? ` ${Math.round(voiceState.p * 100)}%` : ""}`
                      : voiceState.stage === "listening" ? `Listening to each line${voiceState.p != null ? ` ${Math.round(voiceState.p * 100)}%` : ""}`
                      : "Preparing the vocal track…"}
                  </p>
                )}
                {voices && (
                  <>
                    <p className="hint">Play each voice and pick who it is:</p>
                    {voices.groups.map((g, i) => (
                      <div key={i} className="voice-row">
                        <button className="ghost" onClick={() => playSample(i)}>▶ Voice {String.fromCharCode(65 + i)}</button>
                        <span>{g.lines.length} lines</span>
                        <select value={voiceArtist[i] ?? 0} onChange={(e) => setVoiceArtist((v) => v.map((x, j) => (j === i ? Number(e.target.value) : x)))}>
                          {artistList.map((a, j) => a && <option key={j} value={j + 1}>{a}</option>)}
                          <option value={0}>Leave untagged</option>
                        </select>
                      </div>
                    ))}
                    <div className="row-end">
                      <button className="ghost" onClick={runVoices}>Analyse again</button>
                      <button onClick={applyVoices}>Tag lines by voice</button>
                    </div>
                  </>
                )}
              </div>
            )}
            {!draftLines.length ? (
              <p className="hint">Add lyrics first, then tag who sings each line.</p>
            ) : (
              <>
                <p className="hint">
                  Click a line (Shift-click or Shift+↓ for a range), then press <kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> for that artist,{" "}
                  <kbd>A</kbd> for everyone, <kbd>0</kbd> to clear. <kbd>Enter</kbd> plays the selected line and <kbd>P</kbd> pauses.
                  Turn guide vocals up to hear who's singing.
                </p>
                <div className="assign">
                  {artistList.map((a, i) => a && (
                    <button key={i} className={`chip p${i + 1}`} disabled={!sel} onClick={() => assign([i + 1])}>{i + 1} · {a}</button>
                  ))}
                  <button className="chip pall" disabled={!sel} onClick={() => assign([ALL])}>A · Everyone</button>
                  <button className="chip" disabled={!sel} onClick={() => assign([])}>0 · Clear</button>
                  <span className="count">
                    {draftLines.filter((l) => l.parts.length).length}/{draftLines.length} tagged
                  </span>
                </div>
                <ol ref={partsRef} className="partlist">
                  {draftLines.map((l, i) => (
                    <li
                      key={i}
                      data-i={i}
                      className={i >= lo && i <= hi ? "sel" : ""}
                      onClick={(e) => setSel((s) => (e.shiftKey && s ? { a: s.a, b: i } : { a: i, b: i }))}
                      onDoubleClick={() => playLine(i)}
                    >
                      <code title="Double-click to play">{l.time != null ? fmtTime(l.time) : "–"}</code>
                      <span className="tags">
                        {l.parts.includes(ALL)
                          ? <em className="chip pall">All</em>
                          : l.parts.map((p) => <em key={p} className={`chip p${p}`}>{artistList[p - 1] || `Artist ${p}`}</em>)}
                      </span>
                      <span className="txt">{l.text || "♪"}</span>
                    </li>
                  ))}
                </ol>
              </>
            )}
          </div>
        )}

        <footer>
          <small>{source ? `Source: ${source}` : ""}</small>
          <div>
            <button className="ghost" onClick={onClose}>Cancel</button>
            <button onClick={save}>Save</button>
          </div>
        </footer>
      </div>
    </div>
  );
}
