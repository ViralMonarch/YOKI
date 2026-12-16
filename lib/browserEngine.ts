// Main-thread side of the in-browser AI: decode audio, hand it to the worker, one song at a time.

export type Progress = (stage: string, progress: number) => void;

let worker: Worker | null = null;
let queue: Promise<unknown> = Promise.resolve();

function getWorker() {
  worker ||= new Worker(new URL("./separate.worker.ts", import.meta.url), { type: "module" });
  return worker;
}

async function decode(file: Blob) {
  // OfflineAudioContext resamples to 44.1kHz (what the model needs) without touching the speakers.
  const ctx = new OfflineAudioContext(2, 1, 44100);
  const buf = await ctx.decodeAudioData(await file.arrayBuffer());
  const left = buf.getChannelData(0).slice();
  const right = (buf.numberOfChannels > 1 ? buf.getChannelData(1) : buf.getChannelData(0)).slice();
  return { left, right };
}

export function separateInBrowser(file: Blob, onProgress: Progress): Promise<{ vocals: Blob; instrumental: Blob; provider: string }> {
  onProgress("queued", 0);
  const run = async () => {
    onProgress("decoding", 0);
    const { left, right } = await decode(file);
    const w = getWorker();
    return new Promise<{ vocals: Blob; instrumental: Blob; provider: string }>((resolve, reject) => {
      w.onmessage = (ev) => {
        const m = ev.data;
        if (m.type === "progress") onProgress(m.stage, m.progress);
        else if (m.type === "done") resolve(m);
        else if (m.type === "error") reject(new Error(m.message));
      };
      w.onerror = (e) => { reject(new Error(e.message || "AI worker crashed (possibly out of memory)")); worker?.terminate(); worker = null; };
      w.postMessage({ left, right }, [left.buffer, right.buffer]);
    });
  };
  const job = queue.then(run, run);
  queue = job.catch(() => {});
  return job;
}

export const browserSupportsAI = () => typeof Worker !== "undefined" && typeof OfflineAudioContext !== "undefined";
