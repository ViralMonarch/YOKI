/// <reference lib="webworker" />
// Speaker "fingerprints" (x-vectors) for sung lines, with WavLM via transformers.js.
import { AutoProcessor, WavLMForXVector, env } from "@huggingface/transformers";

const MODEL = "Xenova/wavlm-base-plus-sv";
const post = (m: unknown) => (self as unknown as Worker).postMessage(m);

env.allowLocalModels = false;
const ortEnv = (env.backends as any).onnx;
if (ortEnv?.wasm) {
  ortEnv.wasm.wasmPaths = {
    mjs: `${self.location.origin}/ort-tjs/ort-wasm-simd-threaded.asyncify.mjs`,
    wasm: `${self.location.origin}/ort-tjs/ort-wasm-simd-threaded.asyncify.wasm`,
  };
}

let processor: any = null;
let model: any = null;

async function load() {
  if (model) return;
  const files = new Map<string, { loaded: number; total: number }>();
  const progress_callback = (p: any) => {
    if (p.status !== "progress" || !p.file) return;
    files.set(p.file, { loaded: p.loaded || 0, total: p.total || 0 });
    let l = 0, t = 0;
    for (const f of files.values()) { l += f.loaded; t += f.total; }
    if (t) post({ type: "progress", stage: "model", progress: Math.min(0.99, l / t) });
  };
  processor = await (AutoProcessor as any).from_pretrained(MODEL, { progress_callback });
  model = await (WavLMForXVector as any).from_pretrained(MODEL, { dtype: "q8", device: "wasm", progress_callback });
}

self.onmessage = async (ev: MessageEvent) => {
  const { clips } = ev.data as { clips: (Float32Array | null)[] };
  try {
    await load();
    const out: (Float32Array | null)[] = [];
    for (let i = 0; i < clips.length; i++) {
      post({ type: "progress", stage: "listening", progress: i / clips.length });
      const c = clips[i];
      if (!c) { out.push(null); continue; }
      const inputs = await processor(c);
      const { embeddings } = await model(inputs);
      const v = Float32Array.from(embeddings.data as Float32Array);
      let n = 0;
      for (const x of v) n += x * x;
      n = Math.sqrt(n) || 1;
      for (let k = 0; k < v.length; k++) v[k] /= n;
      out.push(v);
    }
    post({ type: "done", embeddings: out });
  } catch (e: any) {
    post({ type: "error", message: e?.message || String(e) });
  }
};
