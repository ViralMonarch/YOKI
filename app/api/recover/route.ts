import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { JOBS } from "@/lib/local";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Songs this computer already removed the vocals from. The library itself lives in the browser,
 * so if the browser loses it (full disk, cleared data), these let the songs be added back.
 */
export async function GET() {
  if (process.env.VERCEL || process.env.PUBLIC_MODE === "1") return Response.json({ jobs: [] });
  const out: { id: string; at: number; mb: number }[] = [];
  let ids: string[] = [];
  try { ids = await readdir(JOBS); } catch { return Response.json({ jobs: [] }); }
  for (const id of ids) {
    const dir = path.join(JOBS, id);
    try {
      const st = JSON.parse(await readFile(path.join(dir, "status.json"), "utf8"));
      if (st.status !== "succeeded") continue;
      const nv = path.join(dir, "no_vocals.mp3");
      if (!existsSync(nv) || !existsSync(path.join(dir, "vocals.mp3"))) continue;
      const s = await stat(nv);
      out.push({ id, at: s.mtimeMs, mb: Math.round((s.size / 1048576) * 10) / 10 });
    } catch {}
  }
  out.sort((a, b) => b.at - a.at);
  return Response.json({ jobs: out });
}
