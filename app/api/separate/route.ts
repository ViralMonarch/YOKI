import { getLocalJob, startLocalJob } from "@/lib/local";
import { getPrediction, startSeparation } from "@/lib/replicate";

export const runtime = "nodejs";

const useReplicate = () => process.env.SEPARATOR === "replicate";

export async function POST(req: Request) {
  try {
    const { audioUrl } = await req.json();
    if (!audioUrl) return Response.json({ error: "audioUrl required" }, { status: 400 });
    if (useReplicate()) return Response.json(await startSeparation(audioUrl));
    const job = await startLocalJob(audioUrl);
    return Response.json({ id: job.id, status: job.status });
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 500 });
  }
}

export async function GET(req: Request) {
  try {
    const id = new URL(req.url).searchParams.get("id");
    if (!id) return Response.json({ error: "id required" }, { status: 400 });
    return Response.json(useReplicate() ? await getPrediction(id) : await getLocalJob(id));
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 500 });
  }
}
