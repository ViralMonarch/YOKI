// "Detect by voice": fingerprint each sung line in the vocal track, group lines by voice,
// then the user says which artist each voice is (one click per voice).
import type { LyricLine } from "./lrc";
import { decode16k } from "./transcribe";

const SR = 16000;
export type VoiceGroup = { lines: number[]; sample: { start: number; end: number } };
export type VoiceResult = { labels: (number | null)[]; confidence: number[]; groups: VoiceGroup[] };

let worker: Worker | null = null;

function embed(clips: (Float32Array | null)[], onProgress: (stage: string, p?: number) => void) {
  return new Promise<(Float32Array | null)[]>((resolve, reject) => {
    worker ||= new Worker(new URL("./voices.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (ev) => {
      const m = ev.data;
      if (m.type === "progress") onProgress(m.stage, m.progress);
      else if (m.type === "done") resolve(m.embeddings);
      else if (m.type === "error") reject(new Error(m.message));
    };
    worker.onerror = (e) => { reject(new Error(e.message || "Voice analyser crashed")); worker?.terminate(); worker = null; };
    worker.postMessage({ clips }, clips.filter((c): c is Float32Array => !!c).map((c) => c.buffer));
  });
}

const dot = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

/** Spherical k-means with k-means++ seeding and restarts (deterministic). */
export function clusterVoices(vecs: Float32Array[], k: number) {
  let seed = 12345;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const dim = vecs[0].length;
  let best: { labels: number[]; cents: Float32Array[]; score: number } | null = null;
  for (let restart = 0; restart < 20; restart++) {
    const cents: Float32Array[] = [Float32Array.from(vecs[Math.floor(rand() * vecs.length)])];
    while (cents.length < k) {
      const d = vecs.map((v) => 1 - Math.max(...cents.map((c) => dot(v, c))));
      const tot = d.reduce((a, b) => a + b, 0) || 1;
      let r = rand() * tot, i = 0;
      while (i < d.length - 1 && (r -= d[i]) > 0) i++;
      cents.push(Float32Array.from(vecs[i]));
    }
    let labels = vecs.map(() => 0);
    for (let it = 0; it < 50; it++) {
      const next = vecs.map((v) => { let bi = 0, bs = -2; cents.forEach((c, ci) => { const s = dot(v, c); if (s > bs) { bs = s; bi = ci; } }); return bi; });
      const same = next.every((x, i) => x === labels[i]);
      labels = next;
      for (let c = 0; c < k; c++) {
        const m = new Float32Array(dim);
        vecs.forEach((v, i) => { if (labels[i] === c) for (let d = 0; d < dim; d++) m[d] += v[d]; });
        const nrm = Math.sqrt(dot(m, m));
        if (nrm > 0) { for (let d = 0; d < dim; d++) m[d] /= nrm; cents[c] = m; }
      }
      if (same && it > 0) break;
    }
    const score = vecs.reduce((a, v, i) => a + dot(v, cents[labels[i]]), 0);
    if (!best || score > best.score) best = { labels, cents, score };
  }
  return best!;
}

/** Keep only the sung part of a clip (drop leading/trailing breaths and silence). */
function trimToVoice(c: Float32Array): Float32Array | null {
  const hop = Math.round(SR * 0.02);
  const n = Math.floor(c.length / hop);
  if (!n) return null;
  const rms = new Float32Array(n);
  let max = 0;
  for (let f = 0; f < n; f++) {
    let e = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) e += c[i] * c[i];
    rms[f] = Math.sqrt(e / hop);
    if (rms[f] > max) max = rms[f];
  }
  if (max < 0.01) return null; // near-silent line
  const thr = max * 0.15;
  let a = 0, b = n - 1;
  while (a < n && rms[a] < thr) a++;
  while (b > a && rms[b] < thr) b--;
  return c.slice(a * hop, (b + 1) * hop);
}

/** Analyse the vocal track: which voice sings each timed line. k = number of singers (2–3). */
export async function detectVoices(
  vocals: Blob, lines: LyricLine[], k: number, onProgress: (stage: string, p?: number) => void
): Promise<VoiceResult> {
  onProgress("decoding");
  const audio = await decode16k(vocals);
  const dur = audio.length / SR;
  const spans = lines.map((l, i) => {
    if (l.time == null || !l.text.trim()) return null;
    const next = lines.slice(i + 1).find((x) => x.time != null)?.time ?? l.time + 6;
    const start = l.time, end = Math.min(next, start + 8, dur);
    return end - start >= 0.8 ? { start, end } : null;
  });
  // Each line → its sung part only (trim breaths/silence), cut into ~3 s windows whose
  // fingerprints are averaged: steadier than one fingerprint of a long, mixed clip.
  const windows: Float32Array[] = [];
  const owner: number[] = [];
  spans.forEach((s, li) => {
    if (!s) return;
    const c = trimToVoice(audio.subarray(Math.floor(s.start * SR), Math.floor(s.end * SR)));
    if (!c || c.length < 0.7 * SR) return;
    const W = 3 * SR;
    const n = Math.max(1, Math.round(c.length / W));
    const step = c.length / n;
    for (let w = 0; w < n; w++) {
      windows.push(c.slice(Math.floor(w * step), Math.floor((w + 1) * step)));
      owner.push(li);
    }
  });
  const wEmb = await embed(windows, onProgress);
  const lineVec = new Map<number, Float32Array>();
  wEmb.forEach((e, w) => {
    if (!e) return;
    const li = owner[w];
    const acc = lineVec.get(li) ?? new Float32Array(e.length);
    for (let d = 0; d < e.length; d++) acc[d] += e[d];
    lineVec.set(li, acc);
  });
  for (const v of lineVec.values()) { const n = Math.sqrt(dot(v, v)) || 1; for (let d = 0; d < v.length; d++) v[d] /= n; }
  const idx = [...lineVec.keys()].sort((a, b) => a - b);
  if (idx.length < k * 2) throw new Error("Not enough clearly sung lines to tell the voices apart.");
  const vecs = idx.map((i) => lineVec.get(i)!);
  const { cents } = clusterVoices(vecs, k);

  // Viterbi over the sung lines: similarity to each voice, minus a small cost for switching
  // singer. Singers usually take several lines in a row, so borderline lines follow their run.
  const SWITCH = 0.04;
  const sim = vecs.map((v) => cents.map((c) => dot(v, c)));
  const best: number[][] = [sim[0].slice()];
  const back: number[][] = [sim[0].map(() => -1)];
  for (let t = 1; t < vecs.length; t++) {
    best.push([]); back.push([]);
    for (let j = 0; j < k; j++) {
      let bi = 0, bv = -Infinity;
      for (let i = 0; i < k; i++) { const v = best[t - 1][i] - (i === j ? 0 : SWITCH); if (v > bv) { bv = v; bi = i; } }
      best[t][j] = bv + sim[t][j];
      back[t][j] = bi;
    }
  }
  const path = new Array<number>(vecs.length);
  path[vecs.length - 1] = best[vecs.length - 1].indexOf(Math.max(...best[vecs.length - 1]));
  for (let t = vecs.length - 1; t > 0; t--) path[t - 1] = back[t][path[t]];

  const out: (number | null)[] = lines.map(() => null);
  const conf: number[] = lines.map(() => 0);
  idx.forEach((li, n) => {
    out[li] = path[n];
    const sorted = [...sim[n]].sort((a, b) => b - a);
    conf[li] = sorted[0] - (sorted[1] ?? 0); // margin between best and runner-up voice
  });
  const groups: VoiceGroup[] = cents.map((_, g) => {
    const members = out.map((x, i) => (x === g ? i : -1)).filter((i) => i >= 0);
    // sample to play: most confident line that is at least ~2 s long
    const pick = [...members].sort((x, y) => conf[y] - conf[x]).find((i) => spans[i] && spans[i]!.end - spans[i]!.start >= 2) ?? members[0];
    return { lines: members, sample: spans[pick] ?? { start: 0, end: 3 } };
  });
  // biggest voice first
  const order = groups.map((g, i) => i).sort((x, y) => groups[y].lines.length - groups[x].lines.length);
  const remap = new Map(order.map((g, i) => [g, i]));
  return {
    labels: out.map((x) => (x == null ? null : remap.get(x)!)),
    confidence: conf,
    groups: order.map((g) => groups[g]),
  };
}
