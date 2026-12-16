/// <reference lib="webworker" />
// In-browser lyrics transcription with Whisper (transformers.js). WebGPU when available, else WASM.
// Receives short sung phrases (already cut from the vocal track) and returns their text.
import { env, pipeline } from "@huggingface/transformers";

const MODEL = "onnx-community/whisper-small";
const post = (m: unknown) => (self as unknown as Worker).postMessage(m);

env.allowLocalModels = false;
const ortEnv = (env.backends as any).onnx;
if (ortEnv?.wasm) {
  ortEnv.wasm.wasmPaths = {
    mjs: `${self.location.origin}/ort-tjs/ort-wasm-simd-threaded.asyncify.mjs`,
    wasm: `${self.location.origin}/ort-tjs/ort-wasm-simd-threaded.asyncify.wasm`,
  };
}

let asr: any = null;

async function load() {
  if (asr) return asr;
  const files = new Map<string, { loaded: number; total: number }>();
  const progress_callback = (p: any) => {
    if (p.status !== "progress" || !p.file) return;
    files.set(p.file, { loaded: p.loaded || 0, total: p.total || 0 });
    let l = 0, t = 0;
    for (const f of files.values()) { l += f.loaded; t += f.total; }
    if (t) post({ type: "progress", stage: "model", progress: Math.min(0.99, l / t) });
  };
  const gpu = (navigator as any).gpu;
  const adapter = gpu ? await gpu.requestAdapter().catch(() => null) : null;
  const opts = adapter
    ? { device: "webgpu", dtype: { encoder_model: "fp32", decoder_model_merged: "q4" }, progress_callback }
    : { device: "wasm", dtype: "q4", progress_callback };
  asr = await (pipeline as any)("automatic-speech-recognition", MODEL, opts);
  return asr;
}

self.onmessage = async (ev: MessageEvent) => {
  const { clips } = ev.data as { clips: Float32Array[] };
  try {
    const t = await load();
    const texts: string[] = [];
    for (let i = 0; i < clips.length; i++) {
      post({ type: "progress", stage: "transcribing", progress: i / clips.length });
      // max_new_tokens: an ~11 s phrase never needs more, and it stops runaway repetition loops
      const out = await t(clips[i], { task: "transcribe", max_new_tokens: 96 });
      texts.push(String(out.text || "").trim());
    }
    post({ type: "done", texts });
  } catch (e: any) {
    post({ type: "error", message: e?.message || String(e) });
  }
};
