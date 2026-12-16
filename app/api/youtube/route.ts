import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { HOME, TOOLS } from "@/lib/home";
import { saveUpload } from "@/lib/local";
import { uploadFile } from "@/lib/replicate";

export const runtime = "nodejs";
export const maxDuration = 300;

const ALLOWED = /^((www\.|m\.|music\.)?(youtube\.com|youtu\.be)|(www\.|m\.|on\.)?soundcloud\.com|snd\.sc)$/i;

// ffmpeg from the Python env (imageio-ffmpeg), for SoundCloud streams that need remuxing.
function findFfmpeg(): string | null {
  const dir = path.join(HOME, ".venv", "Lib", "site-packages", "imageio_ffmpeg", "binaries");
  try {
    const f = readdirSync(dir).find((n) => /^ffmpeg/i.test(n));
    return f ? path.join(dir, f) : null;
  } catch { return null; }
}

function run(cmd: string[], args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const [bin, ...pre] = cmd;
    const p = spawn(bin, [...pre, ...args], { windowsHide: true });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => resolve({ code: -1, out, err: String(e) }));
    p.on("close", (code) => resolve({ code: code ?? -1, out, err }));
  });
}

const BLOCKED = /HTTP Error 403|challenge solving failed|Sign in to confirm|Requested format is not available|nsig extraction failed|Unable to extract/i;
const g = globalThis as any;

/** Update yt-dlp in place: the official exe updates itself; a pip install gets upgraded. At most once an hour. */
async function updateYtdlp(cmd: string[]): Promise<boolean> {
  if (Date.now() - (g.__ytdlpUpdatedAt || 0) < 3600e3) return false;
  g.__ytdlpUpdatedAt = Date.now();
  const isExe = cmd.length === 1 && /yt-dlp(\.exe)?$/i.test(cmd[0]);
  const python = cmd.length > 1 && cmd[1] === "-m" ? cmd[0] : "python";
  const r = isExe
    ? await run(cmd, ["-U"])
    : await run([python], ["-m", "pip", "install", "--quiet", "--upgrade", "yt-dlp[default]"]);
  return r.code === 0;
}

function cleanTitle(t: string) {
  return t
    .replace(/\s*[\(\[](official|lyric|lyrics|audio|music|video|hd|4k|visualizer|explicit|clean)[^\)\]]*[\)\]]/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

export async function POST(req: Request) {
  let dir = "";
  try {
    const { url } = await req.json();
    let u: URL;
    try { u = new URL(url); } catch { return Response.json({ error: "Invalid URL" }, { status: 400 }); }
    if (!ALLOWED.test(u.hostname)) return Response.json({ error: "Only YouTube, YouTube Music and SoundCloud links are supported" }, { status: 400 });

    dir = await mkdtemp(path.join(tmpdir(), "karaoke-"));
    const bundled = path.join(TOOLS, process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp");
    // Bundled tools/yt-dlp.exe (from setup) as one argv entry so paths with spaces work.
    const cmd = process.env.YTDLP_CMD
      ? process.env.YTDLP_CMD.split(" ")
      : existsSync(bundled) ? [bundled] : ["python", "-m", "yt_dlp"];
    const ff = findFfmpeg();
    const download = () => run(cmd, [
      ...(ff ? ["--ffmpeg-location", ff] : []),
      "--no-playlist",
      // YouTube extraction needs a JS runtime. The desktop app has no separate Node, so it points at itself (YOKI_NODE).
      "--js-runtimes", process.env.YOKI_NODE ? `node:${process.env.YOKI_NODE}` : "node",
      // ...plus the challenge-solver script. Official yt-dlp.exe and `yt-dlp[default]` bundle it; this fetches it otherwise.
      "--remote-components", "ejs:github",
      "-f", "bestaudio[ext=m4a]/bestaudio",
      "-o", path.join(dir, "audio.%(ext)s"),
      "--print-json",
      "--no-progress",
      u.toString(),
    ]);
    let r = await download();
    // YouTube changes its site every few weeks and older yt-dlp versions start getting refused.
    // If that looks like what happened, update yt-dlp once and try again.
    if (r.code !== 0 && BLOCKED.test(r.err) && (await updateYtdlp(cmd))) {
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
      r = await download();
    }
    if (r.code !== 0) throw new Error(`yt-dlp failed: ${r.err.split("\n").filter(Boolean).slice(-2).join(" ")}`);

    const info = JSON.parse(r.out.trim().split("\n").pop() || "{}");
    const file = (await readdir(dir)).find((f) => f.startsWith("audio."));
    if (!file) throw new Error("Download produced no audio file");
    const buf = await readFile(path.join(dir, file));
    const audioUrl =
      process.env.SEPARATOR === "replicate" ? await uploadFile(new Blob([buf]), file) : await saveUpload(buf, file);

    // Prefer YouTube Music's structured metadata; fall back to "Artist - Title" parsing.
    let title = info.track || "";
    let artist = (info.artist || info.creator || "").split(",")[0].trim();
    if (!title) {
      const raw = cleanTitle(info.title || "");
      const m = raw.match(/^(.+?)\s+[-–—]\s+(.+)$/);
      if (m) { artist = artist || m[1]; title = m[2]; }
      else { title = raw; artist = artist || (info.uploader || "").replace(/\s*-\s*Topic$/, ""); }
    }
    // YouTube Music lists every performer (main + features) in info.artists
    const artists: string[] = Array.isArray(info.artists) ? info.artists.slice(0, 3) : [];
    return Response.json({ url: audioUrl, title: cleanTitle(title), artist, artists, duration: info.duration || 0 });
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 500 });
  } finally {
    if (dir) rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
