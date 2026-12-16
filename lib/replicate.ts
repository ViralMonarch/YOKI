// Minimal Replicate REST client (no SDK) — runs on the server only.
const API = "https://api.replicate.com/v1";

function token() {
  const t = process.env.REPLICATE_API_TOKEN;
  if (!t) throw new Error("REPLICATE_API_TOKEN is not set. Copy .env.local.example to .env.local and add your token.");
  return t;
}

async function rep(path: string, init: RequestInit = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token()}`, ...(init.headers || {}) },
    cache: "no-store",
  });
  const text = await res.text();
  let body: any;
  try { body = JSON.parse(text); } catch { body = text; }
  if (!res.ok) {
    const msg = typeof body === "object" ? body.detail || body.title || JSON.stringify(body) : body;
    throw new Error(`Replicate ${res.status}: ${msg}`);
  }
  return body;
}

/** Upload raw audio to Replicate's file store; returns a URL usable as model input. */
export async function uploadFile(data: Blob, filename: string): Promise<string> {
  const form = new FormData();
  form.append("content", data, filename);
  const body = await rep("/files", { method: "POST", body: form });
  return body.urls.get as string;
}

type ModelInfo = { version: string; inputProps: Record<string, any> };
let cached: ModelInfo | null = null;

/** Resolve the latest Demucs version + its input schema at runtime, so we never hard-code field names. */
async function model(): Promise<ModelInfo> {
  if (cached) return cached;
  const slug = process.env.DEMUCS_MODEL || "ryan5453/demucs";
  const m = await rep(`/models/${slug}`);
  const v = m.latest_version;
  const inputProps = v?.openapi_schema?.components?.schemas?.Input?.properties || {};
  cached = { version: v.id, inputProps };
  return cached;
}

/** Start a vocal-separation prediction. */
export async function startSeparation(audioUrl: string) {
  const { version, inputProps } = await model();
  const has = (k: string) => k in inputProps;
  const input: Record<string, any> = {};
  // audio input field name — usually "audio"
  const audioKey = ["audio", "audio_file", "input_audio", "file"].find(has) || "audio";
  input[audioKey] = audioUrl;
  if (has("stem")) input.stem = "vocals"; // ask for vocals + no_vocals two-stem split when supported
  if (has("two_stems")) input.two_stems = "vocals";
  if (has("model")) input.model = "htdemucs";
  if (has("model_name")) input.model_name = "htdemucs";
  if (has("output_format")) input.output_format = "mp3";
  if (has("mp3_bitrate")) input.mp3_bitrate = 320;
  const p = await rep("/predictions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version, input }),
  });
  return { id: p.id as string, status: p.status as string };
}

export async function getPrediction(id: string) {
  const p = await rep(`/predictions/${encodeURIComponent(id)}`);
  return { id: p.id, status: p.status as string, output: p.output, error: p.error as string | null };
}
