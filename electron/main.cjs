// Yoki desktop app: starts Yoki's built-in server (using Electron itself as Node) and shows it in a window.
const { app, BrowserWindow, Menu, shell, dialog } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");

if (!app.requestSingleInstanceLock()) app.quit();

// Same port every launch: the song library is saved per address, so it must not change.
const PREFERRED_PORT = 3230;
const HOME = app.getPath("userData"); // %APPDATA%\Yoki: library audio, AI models, yt-dlp
const RES = app.isPackaged ? process.resourcesPath : path.join(__dirname, "..", "dist-desktop");
const SERVER_DIR = path.join(RES, "server");

let win = null;
let server = null;

function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer().once("error", () => resolve(false)).once("listening", () => s.close(() => resolve(true)));
    s.listen(port, "0.0.0.0");
  });
}

async function pickPort() {
  for (let p = PREFERRED_PORT; p < PREFERRED_PORT + 20; p++) if (await portFree(p)) return p;
  throw new Error("No free port for Yoki");
}

/** yt-dlp lives in the user's folder so it can update itself. */
function installTools() {
  const src = path.join(RES, "tools", "yt-dlp.exe");
  const dir = path.join(HOME, "tools");
  const dst = path.join(dir, "yt-dlp.exe");
  if (!fs.existsSync(src) || fs.existsSync(dst)) return;
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(src, dst);
}

function waitForServer(port, ms = 60000) {
  const until = Date.now() + ms;
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      http.get({ host: "127.0.0.1", port, path: "/api/capabilities", timeout: 2000 }, (res) => { res.resume(); resolve(); })
        .on("error", () => (Date.now() > until ? reject(new Error("Yoki's server didn't start")) : setTimeout(tryOnce, 300)));
    };
    tryOnce();
  });
}

function startServer(port) {
  const log = fs.createWriteStream(path.join(HOME, "server.log"), { flags: "w" });
  server = spawn(process.execPath, [path.join(SERVER_DIR, "server.js")], {
    cwd: SERVER_DIR,
    windowsHide: true,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1", // run Electron as plain Node (also used by yt-dlp for YouTube)
      NODE_ENV: "production",
      PORT: String(port),
      HOSTNAME: "0.0.0.0", // reachable by phones on the same Wi-Fi
      YOKI_HOME: HOME,
      YOKI_NODE: process.execPath,
    },
  });
  server.stdout.pipe(log);
  server.stderr.pipe(log);
  server.on("exit", (code) => {
    if (code && !app.isQuitting) {
      dialog.showErrorBox("Yoki stopped", `Yoki's engine stopped unexpectedly (code ${code}).\nDetails: ${path.join(HOME, "server.log")}`);
      app.quit();
    }
  });
}

const SPLASH = `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><body style="margin:0;height:100vh;display:grid;place-items:center;
  background:#0b0b10;color:#9a98a8;font:600 15px system-ui"><div style="text-align:center">
  <div style="font:800 30px system-ui;color:#f4f3f7;letter-spacing:-.02em;margin-bottom:8px">Yoki</div>Warming up…</div></body>`)}`;

async function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 380, minHeight: 560,
    backgroundColor: "#0b0b10", title: "Yoki", show: false,
    icon: path.join(__dirname, "icon.png"),
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  win.once("ready-to-show", () => win.show());
  // Links to other sites (Buy Me a Coffee, GitHub…) open in the normal browser.
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => {
    if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+/.test(url)) { e.preventDefault(); shell.openExternal(url); }
  });
  await win.loadURL(SPLASH);

  fs.mkdirSync(HOME, { recursive: true });
  installTools();
  const port = await pickPort();
  startServer(port);
  await waitForServer(port);
  await win.loadURL(`http://localhost:${port}/`);
}

Menu.setApplicationMenu(null);
app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(createWindow).catch((e) => { dialog.showErrorBox("Yoki couldn't start", String(e?.message || e)); app.quit(); });
app.on("before-quit", () => { app.isQuitting = true; server?.kill(); });
app.on("window-all-closed", () => app.quit());
