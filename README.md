# 🎤 Yoki

<a href="https://buymeacoffee.com/yhfwd78gcwu"><img src="https://img.shields.io/badge/Buy%20me%20a%20coffee-☕-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=black" alt="Buy me a coffee"></a>

Turn any song into karaoke. Drop in an audio file or paste a YouTube / SoundCloud link. The app removes the vocals with AI, finds time-synced lyrics, and scrolls them in time with the music.

- **AI vocal removal** (Demucs, the same kind of tech behind Apple Music Sing) runs **on your own computer**. Nothing is uploaded and there are no accounts or fees.
- **Guide-vocals slider:** keep a little of the original singer in the mix, or remove them completely.
- **Key change:** move any song up or down by up to 6 semitones to fit your voice, without changing its speed. Each song remembers its key.
- **Synced lyrics** come from [LRCLIB](https://lrclib.net) automatically, with a karaoke-style highlight on the current line.
- **No lyrics online? The AI writes them.** Whisper listens to the isolated vocals and writes timed lyrics. They're marked so you know to proofread them.
- **Duet mode (up to 3 singers):** artists are detected from "feat." in the song info. Tag who sings each line in the editor, give each player an artist, and lines are color-coded with a "you're up" cue before your part.
- **Lyrics editor:** fix wrong words, pick a different version, or **tap-sync** untimed lyrics by pressing Space as each line starts.
- **Works with** mp3, wav, m4a, flac, ogg, opus and more, plus YouTube and SoundCloud links.

## Install (Windows)

### Easiest: the desktop app

1. Go to **[Releases](https://github.com/ViralMonarch/YOKI/releases/latest)** and download **`Yoki-Setup-….exe`**.
2. Double-click it. Yoki installs and opens in its own window, with a **Yoki** icon on your desktop and in the Start menu. Nothing else to install.
3. If Windows says *"Windows protected your PC"*: Yoki is a new app without a paid signing certificate. Click **More info** → **Run anyway**.

The desktop app removes vocals with its built-in AI (it downloads about 180MB once, the first time). YouTube and SoundCloud links, lyrics, key change, duet mode and **📱 Open on your phone** all work.

### Fastest on NVIDIA graphics cards: the full setup

This route adds the GPU vocal remover and the larger lyrics AI.

1. Click the green **Code** button → **Download ZIP**, and unzip it somewhere (for example, your Documents folder).
2. Double-click **`setup.bat`**. It will:
   - ask you to install [Node.js](https://nodejs.org) if you don't have it,
   - install the app,
   - download the link downloader ([yt-dlp](https://github.com/yt-dlp/yt-dlp)),
   - if you have an **NVIDIA graphics card**, offer the fast GPU vocal remover (about a 3GB download),
   - add a **Yoki** shortcut to your desktop.
3. Double-click **Yoki** on your desktop. Your browser opens the app. Keep the black window open while you sing, and close it to stop.

### How fast is it?

| Your computer | Vocal removal per song |
|---|---|
| NVIDIA graphics card, GPU AI installed | ~30–60 seconds |
| Other computers (AI runs in the browser) | ~1–3 minutes. The first song also downloads the AI once (~180MB). |

There's a switch in the sidebar to choose between the GPU engine and the in-browser engine.

## Keyboard shortcuts

| Key | Action |
|---|---|
| Space | Play / pause |
| ← / → | Back / forward 5 seconds |
| V | Toggle guide vocals |
| [ / ] | Key down / up a semitone |

## Mac / Linux

There's no one-click setup yet, but the app works. With [Node.js](https://nodejs.org) installed:

```bash
npm install
npm run build
npx next start -p 3210     # then open http://localhost:3210
```

Vocals are removed in the browser. For links, install [yt-dlp](https://github.com/yt-dlp/yt-dlp#installation) and make sure `python -m yt_dlp` works (or set `YTDLP_CMD=yt-dlp`).

## Good to know

- Your library is saved **in your browser** (IndexedDB). Clearing site data removes it.
- Lyrics are community-sourced from LRCLIB. They're usually right, and when they're not, use **Edit lyrics**.
- Only use links and files you have the right to use. Downloading from YouTube may go against YouTube's Terms of Service. This tool is meant for personal practice.

## Credits

[Demucs](https://github.com/facebookresearch/demucs) by Meta AI · [demucs-web](https://github.com/timcsy/demucs-web) · [ONNX Runtime Web](https://onnxruntime.ai) · [LRCLIB](https://lrclib.net) · [yt-dlp](https://github.com/yt-dlp/yt-dlp) · [lamejs](https://github.com/zhuker/lamejs) · built with [Next.js](https://nextjs.org).

## ☕ Support Yoki

Yoki is free and always will be. If it made your night, you can [buy me a coffee](https://buymeacoffee.com/yhfwd78gcwu). Thank you!
