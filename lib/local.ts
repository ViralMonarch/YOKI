// Local separation backend: files live in ./.data, Demucs runs on this machine's GPU.
// Jobs run one at a time (one GPU) and their status is mirrored to disk so a
// server restart doesn't lose a finished separation.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { APP_DIR, HOME } from "./home";

export const DATA = path.join(HOME, ".data");
export const UPLOADS = path.join(DATA, "uploads");
export const JOBS = path.join(DATA, "jobs");

export const PY =
  process.env.SEPARATOR_PYTHON ||
  path.join(HOME, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const SCRIPT = path.join(APP_DIR, "separator", "separate.py");

const SAFE_FILE = /^[a-z0-9]+\.[a-z0-9]{1,5}$/i;
const SAFE_ID = /^[a-z0-9]+$/i;

export type Job = {
  id: string;
  status: "queued" | "processing" | "succeeded" | "failed";
  stage?: string;
  progress?: number;
  error?: string;
};

const g = globalThis as any;
const jobs: Map<string, Job> = (g.__karaokeJobs ||= new Map());
g.__karaokeQueue ||= Promise.resolve();

const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/** Save an uploaded/downloaded audio file; returns a "local:<file>" ref. */
export async function saveUpload(data: Buffer | Uint8Array, originalName: string) {
  await mkdir(UPLOADS, { recursive: true });
  const ext = (originalName.match(/\.([a-z0-9]{1,5})$/i)?.[1] || "audio").toLowerCase();
  const file = `${newId()}.${ext}`;
  await writeFile(path.join(UPLOADS, file), data);
  return `local:${file}`;
}

async function persist(job: Job) {
  jobs.set(job.id, job);
  await writeFile(path.join(JOBS, job.id, "status.json"), JSON.stringify(job)).catch(() => {});
}

async function cleanupOld() {
  const cutoff = Date.now() - 3 * 24 * 3600 * 1000;
  for (const dir of [JOBS, UPLOADS]) {
    for (const f of await readdir(dir).catch(() => [] as string[])) {
      const p = path.join(dir, f);
      const s = await stat(p).catch(() => null);
      if (s && s.mtimeMs < cutoff) await rm(p, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export async function startLocalJob(ref: string): Promise<Job> {
  const file = ref.replace(/^local:/, "");
  if (!SAFE_FILE.test(file)) throw new Error("Bad audio reference");
  const input = path.join(UPLOADS, file);
  if (!existsSync(input)) throw new Error("Uploaded audio not found (it may have been cleaned up) — add the song again.");
  if (!existsSync(PY)) throw new Error(`Python environment not found at ${PY}. Run the setup steps in README.md.`);

  const job: Job = { id: newId(), status: "queued", stage: "queued", progress: 0 };
  await mkdir(path.join(JOBS, job.id), { recursive: true });
  await persist(job);
  cleanupOld();

  g.__karaokeQueue = g.__karaokeQueue.then(() => runJob(job, input)).catch(() => {});
  return job;
}

function runJob(job: Job, input: string): Promise<void> {
  return new Promise((resolve) => {
    const out = path.join(JOBS, job.id);
    persist({ ...job, status: "processing", stage: "starting", progress: 0.01 });
    const p = spawn(PY, ["-u", SCRIPT, input, out], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
    let errTail = "";

    p.stdout.on("data", (d: Buffer) => {
      for (const line of d.toString().split(/\r?\n/)) {
        try {
          const m = JSON.parse(line);
          const cur = jobs.get(job.id)!;
          persist({ ...cur, stage: m.stage, progress: m.progress ?? cur.progress });
        } catch {}
      }
    });
    p.stderr.on("data", (d: Buffer) => {
      const s = d.toString();
      errTail = (errTail + s).slice(-1500);
      // tqdm progress from Demucs: " 42%|████..." → map into 10%..90% of the bar
      const pct = [...s.matchAll(/(\d{1,3})%\|/g)].pop();
      if (pct) {
        const cur = jobs.get(job.id)!;
        persist({ ...cur, stage: "separating", progress: 0.1 + (Number(pct[1]) / 100) * 0.8 });
      }
    });
    p.on("error", (e) => {
      persist({ ...job, status: "failed", error: `Could not start Python: ${e.message}` }).then(() => resolve());
    });
    p.on("close", async (code) => {
      if (code === 0 && existsSync(path.join(out, "no_vocals.mp3"))) {
        await persist({ ...job, status: "succeeded", stage: "done", progress: 1 });
        rm(input, { force: true }).catch(() => {});
      } else {
        const lines = errTail.split(/\r?\n/).filter((l) => l.trim() && !/\d+%\|/.test(l));
        await persist({ ...job, status: "failed", error: lines.slice(-3).join(" ").slice(-400) || `Separator exited with code ${code}` });
      }
      resolve();
    });
  });
}

export async function getLocalJob(id: string) {
  if (!SAFE_ID.test(id)) throw new Error("Bad job id");
  let job = jobs.get(id);
  if (!job) {
    try { job = JSON.parse(await readFile(path.join(JOBS, id, "status.json"), "utf8")) as Job; }
    catch { throw new Error("Job not found — add the song again."); }
    // A job that was mid-flight when the server stopped will never finish.
    if (job.status === "queued" || job.status === "processing") job = { ...job, status: "failed", error: "Server restarted during separation — add the song again." };
  }
  const output =
    job.status === "succeeded"
      ? { no_vocals: `/api/stem?job=${id}&name=no_vocals`, vocals: `/api/stem?job=${id}&name=vocals` }
      : null;
  return { id, status: job.status, stage: job.stage, progress: job.progress, output, error: job.error || null };
}

/** Run a Python helper from ./separator on the GPU queue (one GPU job at a time). */
export function runPythonQueued(script: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
  const task = () =>
    new Promise<{ code: number; out: string; err: string }>((resolve) => {
      const p = spawn(PY, ["-u", path.join(APP_DIR, "separator", script), ...args], {
        windowsHide: true, env: { ...process.env, PYTHONIOENCODING: "utf-8" },
      });
      let out = "", err = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (err = (err + d).slice(-3000)));
      p.on("error", (e) => resolve({ code: -1, out, err: String(e) }));
      p.on("close", (code) => resolve({ code: code ?? -1, out, err }));
    });
  const run = g.__karaokeQueue.then(task, task);
  g.__karaokeQueue = run.catch(() => {});
  return run;
}

export const hasTranscriber = () =>
  existsSync(PY) && existsSync(path.join(HOME, ".venv", "Lib", "site-packages", "transformers"));

export function uploadPath(ref: string) {
  const file = ref.replace(/^local:/, "");
  return SAFE_FILE.test(file) ? path.join(UPLOADS, file) : null;
}

export function stemPath(id: string, name: string) {
  if (!SAFE_ID.test(id) || !/^(vocals|no_vocals)$/.test(name)) return null;
  return path.join(JOBS, id, `${name}.mp3`);
}
