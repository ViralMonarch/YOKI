export const runtime = "nodejs";

// Lyrics come from LRCLIB (https://lrclib.net) — free, no key, time-synced LRC lyrics.
const UA = "Yoki/0.1 (personal project)";

type Hit = {
  id: number; trackName: string; artistName: string; albumName: string;
  duration: number; instrumental: boolean; plainLyrics: string | null; syncedLyrics: string | null;
};

async function lrclib(path: string): Promise<any> {
  const res = await fetch(`https://lrclib.net${path}`, { headers: { "User-Agent": UA }, cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`LRCLIB ${res.status}`);
  return res.json();
}

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const title = (sp.get("title") || "").trim();
  const artist = (sp.get("artist") || "").trim();
  const q = (sp.get("q") || "").trim();
  const duration = Number(sp.get("duration") || 0);

  try {
    const results: Hit[] = [];
    if (q) {
      results.push(...((await lrclib(`/api/search?q=${encodeURIComponent(q)}`)) || []));
    } else {
      if (!title) return Response.json({ error: "title or q required" }, { status: 400 });
      const params = new URLSearchParams({ track_name: title });
      if (artist) params.set("artist_name", artist);
      results.push(...((await lrclib(`/api/search?${params}`)) || []));
      if (!results.length) results.push(...((await lrclib(`/api/search?q=${encodeURIComponent(`${artist} ${title}`)}`)) || []));
    }
    // Rank: synced lyrics first, then closest duration to the actual audio.
    results.sort((a, b) => {
      const s = Number(!!b.syncedLyrics) - Number(!!a.syncedLyrics);
      if (s) return s;
      if (!duration) return 0;
      return Math.abs(a.duration - duration) - Math.abs(b.duration - duration);
    });
    return Response.json({ results: results.slice(0, 15) });
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 502 });
  }
}
