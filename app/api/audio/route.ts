import { readFile } from "node:fs/promises";
import { uploadPath } from "@/lib/local";

export const runtime = "nodejs";

// Lets the in-browser engine fetch audio that the server downloaded (YouTube on the laptop).
export async function GET(req: Request) {
  const p = uploadPath(new URL(req.url).searchParams.get("ref") || "");
  if (!p) return new Response("bad ref", { status: 400 });
  try {
    return new Response(new Uint8Array(await readFile(p)), { headers: { "Content-Type": "application/octet-stream" } });
  } catch {
    return new Response("not found", { status: 404 });
  }
}
