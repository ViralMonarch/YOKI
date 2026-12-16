/** @type {import('next').NextConfig} */
const desktop = process.env.YOKI_DESKTOP === "1";

const nextConfig = {
  // The desktop app ships a self-contained server, built into its own folder so it never clashes with `next dev`.
  ...(desktop ? {
    output: "standalone", distDir: ".next-desktop",
    // Keep the user's library, Python env and tools out of the packaged app.
    outputFileTracingExcludes: { "*": [".data/**", ".venv/**", "tools/**", "dist-desktop/**", "dist-installer/**", ".next/**"] },
  } : {}),
  // Phones on the same Wi-Fi open Yoki by the computer's local address (📱 Open on your phone).
  allowedDevOrigins: ["192.168.*.*", "10.*.*.*", "172.*.*.*", "*.local"],
  // Cross-origin isolation lets the in-browser AI use multithreaded WebAssembly.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
        ],
      },
    ];
  },
};
export default nextConfig;
