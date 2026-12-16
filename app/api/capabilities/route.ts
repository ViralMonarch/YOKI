import { existsSync } from "node:fs";
import { hasTranscriber, PY } from "@/lib/local";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Tells the browser what this server can do.
//  - Laptop: GPU separation + GPU lyrics transcription (Python) and YouTube/SoundCloud (yt-dlp).
//  - Public deploy (Vercel): none of these; the browser runs the AI itself.
export async function GET() {
  const hosted = !!process.env.VERCEL || process.env.PUBLIC_MODE === "1";
  const mode = process.env.SEPARATOR;
  const serverSeparation = !hosted && mode !== "browser" && (mode === "replicate" || existsSync(PY));
  const serverTranscribe = !hosted && mode !== "browser" && hasTranscriber();
  const youtube = !hosted && process.env.YOUTUBE !== "off";
  return Response.json({ serverSeparation, serverTranscribe, youtube });
}
