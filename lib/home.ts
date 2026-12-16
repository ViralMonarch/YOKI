import path from "node:path";

/**
 * Where Yoki keeps things it writes (library audio, AI models, the GPU Python env, yt-dlp).
 * The desktop app sets YOKI_HOME to the user's app-data folder; running from source it's the project folder.
 */
export const HOME = process.env.YOKI_HOME || process.cwd();
/** Where Yoki's own files live (the Python scripts in separator/). */
export const APP_DIR = process.cwd();
export const TOOLS = path.join(HOME, "tools");
