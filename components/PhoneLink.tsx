"use client";
import { useEffect, useState } from "react";
import QRCode from "qrcode";

/** "📱 Open on your phone": a QR code for this computer's Wi-Fi address. Only shown on the computer running Yoki. */
export default function PhoneLink() {
  const [urls, setUrls] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState(0);
  const [svg, setSvg] = useState("");

  useEffect(() => {
    if (!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return; // already on a phone
    fetch("/api/lan").then((r) => r.json()).then((d) => setUrls(d.urls || [])).catch(() => {});
  }, []);

  const url = urls[pick];
  useEffect(() => {
    if (!open || !url) return;
    QRCode.toString(url, { type: "svg", margin: 1, color: { dark: "#0b0b10", light: "#ffffff" } }).then(setSvg);
  }, [open, url]);

  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);

  if (!urls.length) return null;
  return (
    <>
      <button className="ghost small phone-btn" onClick={() => setOpen(true)}>📱 Open on your phone</button>
      {open && (
        <div className="modal" onClick={() => setOpen(false)}>
          <div className="phone-card" onClick={(e) => e.stopPropagation()}>
            <button className="x close" aria-label="Close" onClick={() => setOpen(false)}>×</button>
            <h2>Sing from your phone</h2>
            <p className="dim">Scan with your phone&apos;s camera. Your phone has to be on the <b>same Wi-Fi</b> as this computer.</p>
            <div className="qr" dangerouslySetInnerHTML={{ __html: svg }} />
            <code className="addr">{url}</code>
            <ul className="dim small-list">
              <li>This computer does the heavy lifting, so keep Yoki open here.</li>
              <li>Each phone keeps its own song library.</li>
              <li>Phone won&apos;t connect? When Windows asks about the firewall, click <b>Allow</b>.</li>
            </ul>
            {urls.length > 1 && (
              <button className="link" onClick={() => setPick((pick + 1) % urls.length)}>
                Still not working? Try another address ({pick + 1}/{urls.length})
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
