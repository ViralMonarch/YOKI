// Builds "Yoki Setup.exe": a self-contained Next.js server + Electron window + yt-dlp.
//   npm run desktop
import { execSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const out = path.join(root, "dist-desktop");
const sh = (cmd, env = {}) => execSync(cmd, { cwd: root, stdio: "inherit", env: { ...process.env, ...env } });

console.log("1/4  Building Yoki's server…");
sh("node scripts/copy-ort.mjs");
sh("npx next build", { YOKI_DESKTOP: "1" });

console.log("2/4  Collecting files…");
rmSync(out, { recursive: true, force: true });
const server = path.join(out, "server");
cpSync(path.join(root, ".next-desktop", "standalone"), server, { recursive: true });
cpSync(path.join(root, ".next-desktop", "static"), path.join(server, ".next-desktop", "static"), { recursive: true });
// Keep ONLY what the server needs to run. Next's file tracing copies whatever the server code *might*
// read (it pulled in the whole project, and once the song library in .data), so use an allowlist.
const KEEP = new Set(["server.js", "package.json", "node_modules", ".next-desktop"]);
for (const f of readdirSync(server)) if (!KEEP.has(f)) rmSync(path.join(server, f), { recursive: true, force: true });
cpSync(path.join(root, "public"), path.join(server, "public"), { recursive: true,
  // The lyrics AI only ever loads the "asyncify" build of its engine; skip the other three (~60 MB).
  filter: (src) => path.basename(path.dirname(src)) !== "ort-tjs" || path.basename(src).includes("asyncify") });
cpSync(path.join(root, "separator"), path.join(server, "separator"), { recursive: true,
  filter: (src) => !/__pycache__/.test(src) });

// Safety check: fail loudly if anything personal slipped in.
for (const bad of [".data", ".venv", ".env.local"]) {
  if (existsSync(path.join(server, bad))) throw new Error(`Refusing to package: ${bad} is inside the app`);
}

console.log("3/4  Getting the YouTube downloader…");
mkdirSync(path.join(out, "tools"), { recursive: true });
const ytdlp = path.join(out, "tools", "yt-dlp.exe");
const res = await fetch("https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe");
if (!res.ok) throw new Error(`yt-dlp download failed: ${res.status}`);
writeFileSync(ytdlp, Buffer.from(await res.arrayBuffer()));

// The window wrapper gets its own clean folder, so the packager can't pull in the project's libraries.
const appDir = path.join(out, "app");
mkdirSync(appDir, { recursive: true });
for (const f of ["main.cjs", "package.json", "icon.png"]) cpSync(path.join(root, "electron", f), path.join(appDir, f));

console.log("4/4  Packaging the installer…");
sh("npx electron-builder --win --publish never");
console.log("\nDone: dist-installer/");
