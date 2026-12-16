"use client";
import { useEffect, useRef, useState } from "react";
import { addFromFile, addFromYoutube, ENGINE_KEY, getCaps, type Caps } from "@/lib/pipeline";

const ACCEPT = "audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg,.opus,.webm,.wma,.aiff,.aif";

export default function AddSong({ onChange, onAdded }: { onChange: () => void; onAdded: (id: string) => void }) {
  const [link, setLink] = useState("");
  const [drag, setDrag] = useState(false);
  const [caps, setCaps] = useState<Caps | null>(null);
  const [engine, setEngine] = useState<"server" | "browser">("server");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    getCaps().then(setCaps);
    setEngine(localStorage.getItem(ENGINE_KEY) === "browser" ? "browser" : "server");
  }, []);

  const files = async (list: FileList | null) => {
    if (!list) return;
    for (const f of Array.from(list)) addFromFile(f, onChange).then(onAdded);
  };

  const yt = (e: React.FormEvent) => {
    e.preventDefault();
    const url = link.trim();
    if (!url) return;
    setLink("");
    addFromYoutube(url, onChange).then(onAdded);
  };

  const pickEngine = (v: "server" | "browser") => {
    setEngine(v);
    localStorage.setItem(ENGINE_KEY, v);
  };

  return (
    <div className="add">
      <div
        className={`drop ${drag ? "over" : ""}`}
        onClick={() => input.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); files(e.dataTransfer.files); }}
      >
        <strong>Drop audio files</strong>
        <span>mp3 · wav · m4a · flac · ogg · more</span>
        <input ref={input} type="file" accept={ACCEPT} multiple hidden onChange={(e) => { files(e.target.files); e.target.value = ""; }} />
      </div>
      {caps?.youtube && (
        <form className="yt" onSubmit={yt}>
          <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="Paste a YouTube or SoundCloud link" />
          <button type="submit" disabled={!link.trim()}>Add</button>
        </form>
      )}
      {caps && !caps.serverSeparation && (
        <p className="engine-note">Vocals are removed right here on your device. Nothing is uploaded. The first song downloads the AI (~180MB, once).</p>
      )}
      {caps?.serverSeparation && (
        <div className="engine">
          <span>AI engine</span>
          <button className={engine === "server" ? "on" : ""} onClick={() => pickEngine("server")}>This PC’s GPU</button>
          <button className={engine === "browser" ? "on" : ""} onClick={() => pickEngine("browser")}>In browser</button>
        </div>
      )}
    </div>
  );
}
