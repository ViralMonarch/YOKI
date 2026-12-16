/// <reference lib="webworker" />
// In-browser vocal separation: htdemucs (ONNX) via onnxruntime-web, WebGPU when available, else WASM.
// Runs off the main thread so the page stays responsive.
import * as ort from "onnxruntime-web";
import { DemucsProcessor } from "demucs-web";
import { Mp3Encoder } from "@breezystack/lamejs";

const MODEL_URL = "https://huggingface.co/timcsy/demucs-web-onnx/resolve/main/htdemucs_embedded.onnx";
const MODEL_SIZE = 180_534_758;
const CACHE = "karaoke-model-v1";

type Out =
  | { type: "progress"; stage: string; progress: number }
  | { type: "done"; vocals: Blob; instrumental: Blob; provider: string }
  | { type: "error"; message: string };

const post = (m: Out) => (self as unknown as Worker).postMessage(m);

let proc: any = null;
let provider = "";

async function loadModelBytes(): Promise<ArrayBuffer> {
  let cache: Cache | null = null;
  try {
    cache = await caches.open(CACHE);
    const hit = await cache.match(MODEL_URL);
    if (hit) return await hit.arrayBuffer();
  } catch {}

  const res = await fetch(MODEL_URL);
  if (!res.ok || !res.body) throw new Error(`Couldn't download the AI model (HTTP ${res.status})`);
  const total = Number(res.headers.get("content-length")) || MODEL_SIZE;
  const reader = res.body.getReader();
  const bytes = new Uint8Array(total);
  let got = 0;
  let parts: Uint8Array[] | null = null; // fallback if size header lies
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!parts && got + value.length <= bytes.length) bytes.set(value, got);
    else { parts ||= [bytes.subarray(0, got)]; parts.push(value); }
    got += value.length;
    post({ type: "progress", stage: "model", progress: Math.min(0.99, got / total) });
  }
  let out: Uint8Array = bytes.subarray(0, got);
  if (parts) { out = new Uint8Array(got); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } }
  try { await cache?.put(MODEL_URL, new Response(new Blob([out as BlobPart]))); } catch {} // quota errors are fine
  return out.slice().buffer;
}

async function ensureModel() {
  if (proc) return;
  ort.env.wasm.wasmPaths = `${self.location.origin}/ort/`;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(navigator.hardwareConcurrency || 4, 8) : 1;
  const bytes = await loadModelBytes();
  post({ type: "progress", stage: "init", progress: 0 });

  const gpu = (navigator as any).gpu;
  const adapter = gpu ? await gpu.requestAdapter({ powerPreference: "high-performance" }).catch(() => null) : null;
  const attempts: string[][] = adapter ? [["webgpu"], ["wasm"]] : [["wasm"]];
  let lastErr: unknown;
  for (const eps of attempts) {
    try {
      const p = new DemucsProcessor({ ort, sessionOptions: { executionProviders: eps } });
      await p.loadModel(bytes.slice(0));
      proc = p;
      provider = eps[0];
      return;
    } catch (e) { lastErr = e; }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function toInt16(x: Float32Array) {
  const out = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const s = x[i] > 1 ? 1 : x[i] < -1 ? -1 : x[i];
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

function encodeMp3(left: Float32Array, right: Float32Array, onProgress: (p: number) => void): Blob {
  const enc = new Mp3Encoder(2, 44100, 192);
  const L = toInt16(left), R = toInt16(right);
  const chunks: BlobPart[] = [];
  const BLOCK = 1152 * 20;
  for (let i = 0; i < L.length; i += BLOCK) {
    const buf = enc.encodeBuffer(L.subarray(i, i + BLOCK), R.subarray(i, i + BLOCK));
    if (buf.length) chunks.push(new Uint8Array(buf));
    if ((i / BLOCK) % 50 === 0) onProgress(i / L.length);
  }
  const end = enc.flush();
  if (end.length) chunks.push(new Uint8Array(end));
  return new Blob(chunks, { type: "audio/mpeg" });
}

self.onmessage = async (ev: MessageEvent) => {
  const { left, right } = ev.data as { left: Float32Array; right: Float32Array };
  try {
    await ensureModel();

    // Normalise like the Demucs CLI does (the model expects roughly unit-variance input).
    let sum = 0, sq = 0;
    const n = left.length;
    for (let i = 0; i < n; i++) { const m = (left[i] + right[i]) / 2; sum += m; sq += m * m; }
    const mean = sum / n;
    const std = Math.sqrt(Math.max(sq / n - mean * mean, 1e-12)) + 1e-8;
    for (let i = 0; i < n; i++) { left[i] = (left[i] - mean) / std; right[i] = (right[i] - mean) / std; }

    post({ type: "progress", stage: "separating", progress: 0 });
    proc.onProgress = (info: { progress: number }) =>
      post({ type: "progress", stage: "separating", progress: Math.min(1, info.progress) });
    const r = await proc.separate(left, right);

    // instrumental = drums + bass + other; undo normalisation
    const iL = new Float32Array(n), iR = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      iL[i] = (r.drums.left[i] + r.bass.left[i] + r.other.left[i]) * std + mean;
      iR[i] = (r.drums.right[i] + r.bass.right[i] + r.other.right[i]) * std + mean;
      r.vocals.left[i] = r.vocals.left[i] * std + mean;
      r.vocals.right[i] = r.vocals.right[i] * std + mean;
    }

    post({ type: "progress", stage: "encoding", progress: 0 });
    const instrumental = encodeMp3(iL, iR, (p) => post({ type: "progress", stage: "encoding", progress: p * 0.5 }));
    const vocals = encodeMp3(r.vocals.left, r.vocals.right, (p) => post({ type: "progress", stage: "encoding", progress: 0.5 + p * 0.5 }));
    post({ type: "done", vocals, instrumental, provider });
  } catch (e: any) {
    post({ type: "error", message: e?.message || String(e) });
  }
};
