import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runPythonQueued } from "@/lib/local";

export const runtime = "nodejs";
export const maxDuration = 300;

// Laptop-only: Whisper on the GPU transcribes the isolated vocal track.
export async function POST(req: Request) {
  let dir = "";
  try {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return Response.json({ error: "No file" }, { status: 400 });
    const phrases = JSON.parse(String(form.get("phrases") || "[]"));
    if (!Array.isArray(phrases) || !phrases.every((x) => Number.isFinite(x?.start) && Number.isFinite(x?.end)))
      return Response.json({ error: "Bad phrases" }, { status: 400 });
    dir = await mkdtemp(path.join(tmpdir(), "karaoke-asr-"));
    const p = path.join(dir, "vocals.mp3");
    const pj = path.join(dir, "phrases.json");
    await writeFile(p, Buffer.from(await file.arrayBuffer()));
    await writeFile(pj, JSON.stringify(phrases.map((x: any) => ({ start: x.start, end: x.end }))));
    const r = await runPythonQueued("transcribe.py", [p, pj]);
    const last = r.out.trim().split(/\r?\n/).reverse().find((l) => l.includes('"chunks"'));
    if (r.code !== 0 || !last) {
      const msg = r.err.split(/\r?\n/).filter((l) => l.trim() && !/warn|%\|/i.test(l)).slice(-2).join(" ");
      throw new Error(`Transcriber failed: ${msg || `exit ${r.code}`}`);
    }
    return Response.json(JSON.parse(last));
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 500 });
  } finally {
    if (dir) rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
