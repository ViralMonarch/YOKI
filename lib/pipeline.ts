// Client-side processing pipeline: upload → separate (Replicate) → save stems → find lyrics.
import { getSong, patchSong, putSong, type Song, type Stem } from "./db";
import { separateInBrowser } from "./browserEngine";
import { hasParts, isSynced, parseArtists, parseLrc, toLrc } from "./lrc";

type Notify = () => void;

// ---- which engine? -------------------------------------------------------
export type Caps = { serverSeparation: boolean; serverTranscribe?: boolean; youtube: boolean };
let capsP: Promise<Caps> | null = null;
export const getCaps = () =>
  (capsP ||= fetch("/api/capabilities").then((r) => r.json()).catch(() => ({ serverSeparation: false, youtube: false })));
export const ENGINE_KEY = "karaoke-engine";
async function useServer() {
  const c = await getCaps();
  return c.serverSeparation && localStorage.getItem(ENGINE_KEY) !== "browser";
}

/** Separate on this device's browser (public site, or laptop with "browser" engine chosen). */
async function runBrowser(id: string, audio: Blob, notify: Notify) {
  startLyricsSearch(id, notify);
  let last = "";
  let writes: Promise<unknown> = Promise.resolve(); // serialise DB writes so a late progress update can't undo "ready"
  const r = await separateInBrowser(audio, (stage, p) => {
    const pct = Math.round(p * 100);
    const key = `${stage}:${pct}`;
    if (key === last) return;
    last = key;
    writes = writes.then(() => patchSong(id, { status: "separating", stage, progress: pct })).then(notify);
  }).finally(() => writes);
  await writes;
  await patchSong(id, {
    status: "ready", error: undefined, stage: r.provider, progress: undefined,
    stems: [
      { name: "no_vocals", kind: "instrumental", blob: r.instrumental },
      { name: "vocals", kind: "vocals", blob: r.vocals },
    ],
  });
  notify();
  afterReady(id, notify);
}

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

async function api<T = any>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

function parseFilename(name: string) {
  const base = name.replace(/\.[^.]+$/, "").replace(/_/g, " ").replace(/^\d+[\s.\-]+/, "").trim();
  const m = base.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { artist: "", title: base };
}

function audioDuration(file: Blob): Promise<number> {
  return new Promise((res) => {
    const a = new Audio();
    const url = URL.createObjectURL(file);
    a.preload = "metadata";
    a.onloadedmetadata = () => { res(isFinite(a.duration) ? a.duration : 0); URL.revokeObjectURL(url); };
    a.onerror = () => { res(0); URL.revokeObjectURL(url); };
    a.src = url;
  });
}

const running = new Set<string>();

async function fail(id: string, e: any, notify: Notify) {
  await patchSong(id, { status: "error", error: e?.message || String(e) });
  notify();
}

export async function addFromFile(file: File, notify: Notify) {
  const meta = parseFilename(file.name);
  const song: Song = {
    id: uid(), ...meta, artists: parseArtists(meta.artist, meta.title), duration: await audioDuration(file), source: "file", sourceRef: file.name,
    status: "uploading", stems: [], lrc: "", offset: 0, createdAt: Date.now(),
  };
  await putSong(song);
  notify();
  try {
    if (!(await useServer())) {
      await runBrowser(song.id, file, notify);
      return song.id;
    }
    const fd = new FormData();
    fd.append("file", file);
    const { url } = await api<{ url: string }>("/api/upload", { method: "POST", body: fd });
    await startSeparation(song.id, url, notify);
  } catch (e) { await fail(song.id, e, notify); }
  return song.id;
}

export async function addFromYoutube(link: string, notify: Notify) {
  const song: Song = {
    id: uid(), title: /soundcloud|snd\.sc/i.test(link) ? "Fetching from SoundCloud…" : "Fetching from YouTube…", artist: "", duration: 0, source: "youtube", sourceRef: link,
    status: "uploading", stems: [], lrc: "", offset: 0, createdAt: Date.now(),
  };
  await putSong(song);
  notify();
  await fetchLink(song.id, link, notify);
  return song.id;
}

async function fetchLink(id: string, link: string, notify: Notify) {
  const song = { id }; // keeps the original add-from-link code unchanged
  try {
    const r = await api<{ url: string; title: string; artist: string; artists?: string[]; duration: number }>("/api/youtube", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: link }),
    });
    const fromTitle = parseArtists(r.artist, r.title);
    const artists = [...new Set([...(r.artists || []), ...fromTitle].map((a) => a.trim()).filter(Boolean))].slice(0, 3);
    await patchSong(song.id, { title: r.title, artist: r.artist, duration: r.duration, artists });
    notify();
    if (await useServer()) await startSeparation(song.id, r.url, notify);
    else {
      const res = await fetch(`/api/audio?ref=${encodeURIComponent(r.url)}`);
      if (!res.ok) throw new Error(`Couldn't load downloaded audio (${res.status})`);
      await runBrowser(song.id, await res.blob(), notify);
    }
  } catch (e) { await fail(song.id, e, notify); }
}

/** Old songs from the first version, which used the paid Replicate service. */
const STALE = /REPLICATE_API_TOKEN/;

/** "Try again" on a failed song: links are re-fetched; files must be dropped in again. */
export async function retrySong(song: Song, notify: Notify) {
  if (song.source !== "youtube") return;
  await patchSong(song.id, { status: "uploading", error: undefined, progress: undefined, stage: undefined, predictionId: undefined });
  notify();
  await fetchLink(song.id, song.sourceRef, notify);
}

async function startSeparation(id: string, audioUrl: string, notify: Notify) {
  // Kick off lyrics search in parallel — it only needs title/artist/duration.
  startLyricsSearch(id, notify);
  const p = await api<{ id: string }>("/api/separate", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ audioUrl }),
  });
  await patchSong(id, { status: "separating", predictionId: p.id });
  notify();
  await pollSeparation(id, notify);
}

/** Resume any job left mid-flight (e.g. after a page refresh). */
export async function resume(song: Song, notify: Notify) {
  if (song.status === "error" && STALE.test(song.error || "")) {
    await patchSong(song.id, {
      error: song.source === "youtube" ? "Added before Yoki removed vocals for free. Press ↻ Try again." : "Added before Yoki removed vocals for free. Delete it (×) and drop the file in again.",
    });
    notify();
  }
  if (song.partsState === "detecting") {
    await patchSong(song.id, { partsState: undefined });
    notify();
  }
  if (song.lyricsState === "transcribing") {
    await patchSong(song.id, { lyricsState: undefined, lyricsStage: undefined, lyricsProgress: undefined });
    notify();
  }
  if ((song.status === "separating" || song.status === "downloading") && song.predictionId) {
    pollSeparation(song.id, notify).catch((e) => fail(song.id, e, notify));
  } else if (song.status === "separating" && !song.predictionId) {
    await fail(song.id, new Error("The page was closed while removing vocals — remove and add again."), notify);
  } else if (song.status === "uploading") {
    await fail(song.id, new Error("Upload was interrupted — remove and add again."), notify);
  }
}

async function pollSeparation(id: string, notify: Notify) {
  if (running.has(id)) return;
  running.add(id);
  try {
    const song = await getSong(id);
    if (!song?.predictionId) throw new Error("No prediction to poll");
    let delay = 1500;
    let lastPct = -1;
    for (;;) {
      const p = await api<{ status: string; output: any; error: string | null; progress?: number; stage?: string }>(
        `/api/separate?id=${song.predictionId}`
      );
      const pct = typeof p.progress === "number" ? Math.round(p.progress * 100) : -1;
      if (pct !== lastPct && p.status !== "succeeded") {
        lastPct = pct;
        await patchSong(id, { progress: pct >= 0 ? pct : undefined, stage: p.status === "queued" ? "queued" : p.stage });
        notify();
      }
      if (p.status === "succeeded") {
        await patchSong(id, { status: "downloading" });
        notify();
        const stems = await downloadStems(p.output);
        if (!stems.some((s) => s.kind === "instrumental")) throw new Error("Model returned no instrumental stem");
        await patchSong(id, { status: "ready", stems, error: undefined });
        notify();
        afterReady(id, notify);
        return;
      }
      if (p.status === "failed" || p.status === "canceled") throw new Error(p.error || `Separation ${p.status}`);
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 1.15, 3000);
    }
  } catch (e) {
    await fail(id, e, notify);
  } finally {
    running.delete(id);
  }
}

/** Normalise whatever shape the model returns into named stem URLs. */
function collectOutputs(output: any): { name: string; url: string }[] {
  const out: { name: string; url: string }[] = [];
  const nameFromUrl = (u: string) => decodeURIComponent(u.split("/").pop() || "stem").replace(/\.[^.]+$/, "");
  const walk = (v: any, key?: string) => {
    if (typeof v === "string" && /^(https?:\/\/|\/)/.test(v)) out.push({ name: key || nameFromUrl(v), url: v });
    else if (Array.isArray(v)) v.forEach((x) => walk(x));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  walk(output);
  return out;
}

async function fetchBlob(url: string): Promise<Blob> {
  try {
    const r = await fetch(url);
    if (r.ok) return await r.blob();
  } catch {} // probably CORS — fall through to proxy
  const r = await fetch(`/api/stem?url=${encodeURIComponent(url)}`);
  if (!r.ok) throw new Error(`Stem download failed (${r.status})`);
  return r.blob();
}

async function downloadStems(output: any): Promise<Stem[]> {
  const all = collectOutputs(output);
  const isNoVocals = (n: string) => /no[_\s-]?vocals|instrumental|accompaniment|karaoke/i.test(n);
  const isVocals = (n: string) => !isNoVocals(n) && /vocal/i.test(n);
  const noVocals = all.filter((o) => isNoVocals(o.name));
  const vocals = all.filter((o) => isVocals(o.name)).slice(0, 1);
  // Prefer a single pre-mixed instrumental; otherwise layer drums/bass/other/etc.
  const inst = noVocals.length ? noVocals.slice(0, 1) : all.filter((o) => !isVocals(o.name));
  const pick = [
    ...inst.map((o) => ({ ...o, kind: "instrumental" as const })),
    ...vocals.map((o) => ({ ...o, kind: "vocals" as const })),
  ];
  if (!pick.length) throw new Error("Separation returned no audio");
  return Promise.all(pick.map(async (o) => ({ name: o.name, kind: o.kind, blob: await fetchBlob(o.url) })));
}

export type LyricHit = {
  id: number; trackName: string; artistName: string; albumName: string;
  duration: number; syncedLyrics: string | null; plainLyrics: string | null; instrumental: boolean;
};

export async function searchLyrics(params: { title?: string; artist?: string; q?: string; duration?: number }) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) sp.set(k, String(v));
  const r = await api<{ results: LyricHit[] }>(`/api/lyrics?${sp}`);
  return r.results;
}

export async function findLyrics(id: string, notify: Notify) {
  const song = await getSong(id);
  if (!song || song.lrc) return;
  const hits = await searchLyrics({ title: song.title, artist: song.artist, duration: Math.round(song.duration) });
  const best = hits.find((h) => h.syncedLyrics) || hits.find((h) => h.plainLyrics);
  if (!best) return;
  const fresh = await getSong(id);
  if (!fresh || fresh.lrc) return; // user may have edited meanwhile
  // LRCLIB often lists features ("Drake feat. Rihanna") that the file name didn't have
  const known = fresh.artists || [];
  const merged = [...known, ...parseArtists(best.artistName, best.trackName)]
    .filter((a, i, arr) => arr.findIndex((b) => b.toLowerCase() === a.toLowerCase()) === i).slice(0, 3);
  await patchSong(id, { lrc: best.syncedLyrics || best.plainLyrics || "", lyricsSource: `LRCLIB #${best.id}`, artists: merged });
  notify();
}

// ---- lyrics fallback: transcribe the vocals --------------------------------
const lyricSearches = new Map<string, Promise<void>>();

function startLyricsSearch(id: string, notify: Notify) {
  lyricSearches.set(id, findLyrics(id, notify).catch(() => {}));
}

/** Once vocals are separated: if the online search found nothing, write the lyrics from the vocals. */
/** Add a song back from stems this computer already made (see Recover songs). Finds lyrics by its name. */
export async function recoverSong(jobId: string, title: string, artist: string, notify: Notify) {
  const song: Song = {
    id: uid(), title: title.trim() || "Recovered song", artist: artist.trim(), artists: parseArtists(artist, title),
    duration: 0, source: "file", sourceRef: "recovered", status: "downloading", predictionId: jobId,
    stems: [], lrc: "", offset: 0, createdAt: Date.now(),
  };
  await putSong(song);
  notify();
  try {
    const stems = await downloadStems({ no_vocals: `/api/stem?job=${jobId}&name=no_vocals`, vocals: `/api/stem?job=${jobId}&name=vocals` });
    const inst = stems.find((x) => x.kind === "instrumental");
    const duration = inst ? await audioDuration(new File([inst.blob], "x.mp3", { type: "audio/mpeg" })) : 0;
    await patchSong(song.id, { status: "ready", stems, duration });
    notify();
    startLyricsSearch(song.id, notify);
    afterReady(song.id, notify);
  } catch (e) { await fail(song.id, e, notify); }
  return song.id;
}

async function afterReady(id: string, notify: Notify) {
  await lyricSearches.get(id);
  lyricSearches.delete(id);
  let s = await getSong(id);
  if (s && !s.lrc.trim()) { await transcribeSong(id, notify).catch(() => {}); s = await getSong(id); }
  // songs with a featured artist get their duet parts detected right away, in the background
  const artists = s ? (s.artists?.length ? s.artists : parseArtists(s.artist, s.title)) : [];
  if (s && artists.length >= 2) autoTagParts(id, notify).catch(() => {});
}

/**
 * Duet parts without the work: group the timed lines by the voice singing them and tag them.
 * The voice with the most lines is guessed as artist 1 (the main artist), the next as artist 2…
 * The Duet panel lets you hear each part and swap names in one tap if the guess is backwards.
 * Never overwrites existing tags unless `force` (Re-detect).
 */
export async function autoTagParts(id: string, notify: Notify, opts: { force?: boolean } = {}) {
  const song = await getSong(id);
  if (!song || song.partsState === "detecting") return;
  const vocals = song.stems.find((x) => x.kind === "vocals");
  let artists = song.artists?.length ? song.artists : parseArtists(song.artist, song.title);
  const lines = parseLrc(song.lrc, artists);
  if (!vocals || !isSynced(lines)) return;
  if (!opts.force && hasParts(lines)) return;
  const k = Math.min(3, Math.max(2, artists.length));
  if (artists.length < 2) artists = [artists[0] || "Singer 1", "Singer 2"];
  await patchSong(id, { partsState: "detecting", partsError: undefined });
  notify();
  try {
    const { detectVoices } = await import("./voices");
    const r = await detectVoices(vocals.blob, lines, k, () => {});
    let tagged = lines.map((l, i) => {
      const g = r.labels[i];
      return g == null ? (opts.force ? { ...l, parts: [] as number[] } : l) : { ...l, parts: [g + 1] };
    });
    // short/quiet lines the analyser skipped join their neighbours when both sides agree
    tagged = tagged.map((l, i) => {
      if (l.parts.length || !l.text.trim()) return l;
      const prev = tagged.slice(0, i).reverse().find((x) => x.parts.length);
      const next = tagged.slice(i + 1).find((x) => x.parts.length);
      return prev && next && prev.parts.join() === next.parts.join() ? { ...l, parts: prev.parts } : l;
    });
    const fresh = await getSong(id);
    if (!opts.force && fresh && hasParts(parseLrc(fresh.lrc, artists))) {
      await patchSong(id, { partsState: undefined }); // user tagged by hand meanwhile: keep theirs
    } else {
      await patchSong(id, { lrc: toLrc(tagged), artists, partsSource: "voice", partsState: undefined });
    }
  } catch (e: any) {
    await patchSong(id, { partsState: "failed", partsError: e?.message || String(e) });
  }
  notify();
}

export async function transcribeSong(id: string, notify: Notify) {
  const song = await getSong(id);
  const vocals = song?.stems.find((s) => s.kind === "vocals");
  if (!song || !vocals) throw new Error("This song has no separated vocal track to listen to.");
  const caps = await getCaps();
  const server = !!caps.serverTranscribe && localStorage.getItem(ENGINE_KEY) !== "browser";
  let writes: Promise<unknown> = Promise.resolve();
  const set = (patch: Partial<Song>) => { writes = writes.then(() => patchSong(id, patch)).then(notify); };
  set({ lyricsState: "transcribing", lyricsStage: "starting", lyricsProgress: undefined, lyricsError: undefined });
  try {
    const { transcribeVocals } = await import("./transcribe");
    let last = "";
    const lrc = await transcribeVocals(vocals.blob, server, (stage, p) => {
      const pct = typeof p === "number" ? Math.round(p * 100) : undefined;
      const key = `${stage}:${pct}`;
      if (key !== last) { last = key; set({ lyricsStage: stage, lyricsProgress: pct }); }
    });
    await writes;
    if (!lrc.trim()) throw new Error("Couldn't make out any words in the vocals.");
    const fresh = await getSong(id);
    if (fresh?.lrc.trim()) { await patchSong(id, { lyricsState: undefined }); notify(); return; } // user added lyrics meanwhile
    await patchSong(id, {
      lrc, lyricsSource: "AI transcribed", lyricsState: undefined, lyricsStage: undefined, lyricsProgress: undefined,
    });
  } catch (e: any) {
    await writes;
    await patchSong(id, { lyricsState: "failed", lyricsError: e?.message || String(e) });
  }
  notify();
}
