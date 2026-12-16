// Fallback lyrics: transcribe the isolated vocal track with Whisper and turn it into timed LRC.
//
// 1. Find sung phrases from the vocal track's loudness (the instrumental is already removed,
//    so the singer starting/stopping is easy to see). Each phrase → one lyric line, timed
//    to the exact moment the singing starts.
// 2. Whisper reads each short phrase: on the laptop GPU when available, otherwise in the browser.
import { fmtTs } from "./lrc";

export type Chunk = { start: number; end: number; text: string };
export type Phrase = { start: number; end: number };
export type Progress = (stage: string, progress?: number) => void;

const SR = 16000;
let worker: Worker | null = null;

export async function decode16k(blob: Blob) {
  const ctx = new OfflineAudioContext(1, 1, SR);
  const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
  const a = buf.getChannelData(0);
  if (buf.numberOfChannels === 1) return a.slice();
  const b = buf.getChannelData(1);
  const m = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) m[i] = (a[i] + b[i]) / 2;
  return m;
}

/** Find sung phrases in an isolated vocal track (16 kHz mono). */
export function vocalPhrases(a: Float32Array, sr = SR): Phrase[] {
  const hop = Math.round(sr * 0.02); // 20 ms frames
  const n = Math.floor(a.length / hop);
  if (!n) return [];
  const rms = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let s = 0;
    for (let i = f * hop, e = i + hop; i < e; i++) s += a[i] * a[i];
    rms[f] = Math.sqrt(s / hop);
  }
  const sorted = Float32Array.from(rms).sort();
  const loud = sorted[Math.floor(n * 0.95)];
  const thr = Math.max(loud * 0.08, 0.004); // ~-22 dB under the loud parts: ignores bleed & breaths

  const MERGE_GAP = 18; // frames (0.36 s): shorter pauses stay inside a line
  const MIN_LEN = 15; // 0.3 s
  const raw: [number, number][] = [];
  let s = -1, lastOn = -1;
  for (let f = 0; f < n; f++) {
    if (rms[f] > thr) {
      if (s < 0) s = f;
      else if (f - lastOn > MERGE_GAP) { raw.push([s, lastOn]); s = f; }
      lastOn = f;
    }
  }
  if (s >= 0) raw.push([s, lastOn]);

  const out: Phrase[] = [];
  const MAX = 11 / 0.02, MIN_CUT = 4 / 0.02; // split continuous singing longer than 11 s at its quietest point
  for (let [b, e] of raw) {
    if (e - b < MIN_LEN) continue;
    while (e - b > MAX) {
      let cut = b + MIN_CUT, low = Infinity;
      for (let f = b + MIN_CUT; f < b + MAX; f++) if (rms[f] < low) { low = rms[f]; cut = f; }
      out.push({ start: b * 0.02, end: cut * 0.02 });
      b = cut;
    }
    out.push({ start: b * 0.02, end: e * 0.02 });
  }
  // small padding so first/last syllables aren't clipped
  const dur = a.length / sr;
  return out.map((p) => ({ start: Math.max(0, +(p.start - 0.12).toFixed(2)), end: Math.min(dur, +(p.end + 0.25).toFixed(2)) }));
}

function inBrowser(audio: Float32Array, phrases: Phrase[], onProgress: Progress): Promise<Chunk[]> {
  const clips = phrases.map((p) => audio.slice(Math.floor(p.start * SR), Math.floor(p.end * SR)));
  return new Promise((resolve, reject) => {
    worker ||= new Worker(new URL("./transcribe.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (ev) => {
      const m = ev.data;
      if (m.type === "progress") onProgress(m.stage, m.progress);
      else if (m.type === "done") resolve(phrases.map((p, i) => ({ ...p, text: m.texts[i] || "" })));
      else if (m.type === "error") reject(new Error(m.message));
    };
    worker.onerror = (e) => { reject(new Error(e.message || "Transcriber crashed")); worker?.terminate(); worker = null; };
    worker.postMessage({ clips }, clips.map((c) => c.buffer));
  });
}

async function onServer(blob: Blob, phrases: Phrase[], onProgress: Progress): Promise<Chunk[]> {
  onProgress("transcribing");
  const fd = new FormData();
  fd.append("file", blob, "vocals.mp3");
  fd.append("phrases", JSON.stringify(phrases));
  const res = await fetch("/api/transcribe", { method: "POST", body: fd });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) throw new Error(body.error || `HTTP ${res.status}`);
  return body.chunks;
}

export async function transcribeVocals(blob: Blob, useServer: boolean, onProgress: Progress) {
  onProgress("listening");
  const audio = await decode16k(blob);
  const phrases = vocalPhrases(audio);
  if (!phrases.length) throw new Error("Couldn't hear any singing in the vocal track.");
  const chunks = useServer ? await onServer(blob, phrases, onProgress) : await inBrowser(audio, phrases, onProgress);
  return chunksToLrc(chunks);
}

// Whisper "hears" these in breaths and noise; drop them.
const HALLUCINATIONS = [
  /^(thank you|thanks)( so much)?( for watching| for listening)?[.!]*$/i,
  /subtitles? (by|from)/i, /amara\.org/i, /^you\.?$/i, /^bye\.?$/i, /^so\.?$/i,
  /^[\s.♪♫*\-–—()[\]]*$/, /^\[?\(?(music|instrumental|applause|silence|laughs?)\)?\]?$/i, /please subscribe/i,
];

/**
 * Collapse runaway loops ("ooh ooh ooh …", "do-do-do-…", a whole line repeated 60×) to at most
 * 3 repeats. Works on any script (not just Latin) and on repeated groups of up to 8 words.
 */
export function squashRepeats(text: string) {
  const words = text.replace(/(\S+?)(?:-\1){3,}/gu, "$1-$1-$1").split(/\s+/).filter(Boolean);
  const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
  const out: string[] = [];
  for (let i = 0; i < words.length; ) {
    let skipped = false;
    for (let n = 1; n <= 8 && !skipped; n++) {
      // count how many times the n-word group starting at i repeats back-to-back
      let reps = 1;
      while (
        i + (reps + 1) * n <= words.length &&
        words.slice(i + reps * n, i + (reps + 1) * n).every((w, k) => norm(w) === norm(words[i + k]))
      ) reps++;
      if (reps > 3) {
        for (let r = 0; r < 3; r++) out.push(...words.slice(i, i + n));
        i += reps * n;
        skipped = true;
      }
    }
    if (!skipped) out.push(words[i++]);
  }
  return out.join(" ");
}

const SCRIPTS: [string, RegExp][] = [
  ["latin", /\p{Script=Latin}/u], ["hangul", /\p{Script=Hangul}/u], ["han", /\p{Script=Han}/u],
  ["kana", /[\p{Script=Hiragana}\p{Script=Katakana}]/u], ["cyrillic", /\p{Script=Cyrillic}/u],
  ["arabic", /\p{Script=Arabic}/u], ["hebrew", /\p{Script=Hebrew}/u], ["greek", /\p{Script=Greek}/u],
  ["devanagari", /\p{Script=Devanagari}/u], ["thai", /\p{Script=Thai}/u],
];
const scriptOf = (ch: string) => SCRIPTS.find(([, r]) => r.test(ch))?.[0];

/** Drop lines written in a different alphabet than the rest of the song (Whisper flipping language on ad-libs). */
function keepDominantScript(chunks: Chunk[]) {
  const count = new Map<string, number>();
  for (const c of chunks) for (const ch of c.text) { const s = scriptOf(ch); if (s) count.set(s, (count.get(s) || 0) + 1); }
  const main = [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!main) return chunks;
  const mixed = main === "han" || main === "kana"; // Japanese mixes kanji + kana
  return chunks.filter((c) => {
    const letters = [...c.text].map(scriptOf).filter(Boolean);
    if (!letters.length) return true;
    const ok = letters.filter((s) => s === main || (mixed && (s === "han" || s === "kana"))).length;
    return ok / letters.length >= 0.5;
  });
}

/** Turn phrase transcriptions into LRC, splitting long phrases into karaoke-sized lines. */
export function chunksToLrc(chunks: Chunk[]) {
  const lines: { t: number; text: string }[] = [];
  for (const c of keepDominantScript(chunks)) {
    const text = squashRepeats(c.text.replace(/[♪♫]/g, "").replace(/\s+/g, " ").trim());
    if (!text || HALLUCINATIONS.some((r) => r.test(text))) continue;
    const words = text.split(" ");
    if (words.length <= 10) { lines.push({ t: c.start, text }); continue; }
    // split at punctuation / capitalised line starts (or every ~9 words), timing pieces by character share
    const pieces: string[] = [];
    let cur: string[] = [];
    for (const w of words) {
      if (cur.length >= 4 && /^[A-Z]/.test(w) && w !== "I" && !/^I'/.test(w)) { pieces.push(cur.join(" ")); cur = []; }
      cur.push(w);
      if ((/[,.!?;:]$/.test(w) && cur.length >= 4) || cur.length >= 9) { pieces.push(cur.join(" ")); cur = []; }
    }
    if (cur.length) pieces.push(cur.join(" "));
    const total = pieces.reduce((a, p) => a + p.length, 0);
    let acc = 0;
    for (const p of pieces) {
      lines.push({ t: c.start + ((c.end - c.start) * acc) / total, text: p });
      acc += p.length;
    }
  }
  // the same line more than 4× in a row is a loop, not a chorus
  const out: typeof lines = [];
  for (const l of lines) {
    let run = 0;
    for (let i = out.length - 1; i >= 0 && out[i].text.toLowerCase() === l.text.toLowerCase(); i--) run++;
    if (run < 4) out.push(l);
  }
  return out.map((l) => `[${fmtTs(l.t)}]${l.text.replace(/[,;]$/, "")}`).join("\n");
}
