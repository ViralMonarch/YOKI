import { saveUpload } from "@/lib/local";
import { uploadFile } from "@/lib/replicate";

export const runtime = "nodejs";
export const maxDuration = 120;

const useReplicate = () => process.env.SEPARATOR === "replicate";

export async function POST(req: Request) {
  try {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return Response.json({ error: "No file" }, { status: 400 });
    const url = useReplicate()
      ? await uploadFile(file, file.name || "audio")
      : await saveUpload(Buffer.from(await file.arrayBuffer()), file.name || "audio");
    return Response.json({ url });
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 500 });
  }
}
