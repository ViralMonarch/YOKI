// Copies ONNX Runtime's WebAssembly files into /public so the in-browser AI
// can load them from our own origin (required for cross-origin isolation).
//  - public/ort      → used by the vocal remover (demucs-web)
//  - public/ort-tjs  → used by the lyrics transcriber (transformers.js ships its own ORT build)
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

function copy(src, dest) {
  if (!existsSync(src)) return 0;
  mkdirSync(dest, { recursive: true });
  let n = 0;
  for (const f of readdirSync(src)) {
    if (/^ort-wasm-simd-threaded.*\.(wasm|mjs)$/.test(f)) { copyFileSync(path.join(src, f), path.join(dest, f)); n++; }
  }
  console.log(`copy-ort: ${n} files -> ${dest}`);
  return n;
}

copy(path.join("node_modules", "onnxruntime-web", "dist"), path.join("public", "ort"));
const nested = path.join("node_modules", "@huggingface", "transformers", "node_modules", "onnxruntime-web", "dist");
// If npm deduped transformers.js onto the top-level ORT, the same files serve both.
copy(existsSync(nested) ? nested : path.join("node_modules", "onnxruntime-web", "dist"), path.join("public", "ort-tjs"));
