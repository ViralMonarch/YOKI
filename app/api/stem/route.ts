import { readFile } from "node:fs/promises";
import { stemPath } from "@/lib/local";

export const runtime = "nodejs";
export const maxDuration = 120;

// Serves a separated stem to the browser, which then keeps it in IndexedDB.
//  - ?job=<id>&name=vocals|no_vocals  → local Demucs output
//  - ?url=https://replicate.delivery/... → proxied Replicate output (opt-in backend)
export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;

  const job = sp.get("job");
  if (job) {
    const p = stemPath(job, sp.get("name") || "");
    if (!p) return new Response("bad stem", { status: 400 });
    try {
      const buf = await readFile(p);
      return new Response(new Uint8Array(buf), { headers: { "Content-Type": "audio/mpeg" } });
    } catch {
      return new Response("stem not found", { status: 404 });
    }
  }

  let u: URL;
  try { u = new URL(sp.get("url") || ""); } catch { return new Response("bad url", { status: 400 }); }
  const okHost = u.protocol === "https:" && (u.hostname === "replicate.delivery" || u.hostname.endsWith(".replicate.delivery"));
  if (!okHost) return new Response("forbidden host", { status: 403 });
  const res = await fetch(u, { cache: "no-store" });
  if (!res.ok || !res.body) return new Response(`upstream ${res.status}`, { status: 502 });
  return new Response(res.body, { headers: { "Content-Type": res.headers.get("content-type") || "audio/mpeg" } });
}
