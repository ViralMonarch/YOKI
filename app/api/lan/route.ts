import os from "node:os";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

/** The address phones on the same Wi-Fi can use to open this Yoki. */
export async function GET(req: Request) {
  if (process.env.VERCEL || process.env.PUBLIC_MODE === "1") return Response.json({ urls: [] });
  const port = new URL(req.url).port || "3210";
  const ips: { ip: string; wifi: boolean }[] = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== "IPv4" || a.internal || !PRIVATE.test(a.address)) continue;
      if (/vethernet|virtual|vmware|vbox|hyper-v|wsl|docker|tailscale|zerotier/i.test(name)) continue;
      ips.push({ ip: a.address, wifi: /wi-?fi|wlan|wireless/i.test(name) });
    }
  }
  ips.sort((a, b) => Number(b.wifi) - Number(a.wifi) || Number(b.ip.startsWith("192.168.")) - Number(a.ip.startsWith("192.168.")));
  return Response.json({ urls: ips.map((x) => `http://${x.ip}:${port}`) });
}
