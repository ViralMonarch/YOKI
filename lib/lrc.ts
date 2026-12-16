// LRC lyrics with optional duet parts.
//
// A line may start with a singer tag right after its timestamp:
//   [00:12.34]{2}Line sung by artist 2
//   [00:15.00]{1,2}Line sung by artists 1 and 2
//   [00:18.00]{all}Everyone sings
// Section headers like "[Verse 2: Rihanna]" or "(Chorus: Drake & Rihanna)" tag the lines that follow.

export const ALL = 0; // parts = [0] → everyone
export type LyricLine = { time: number | null; text: string; parts: number[] };

const TS = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;
const TAG = /^\{(all|[1-3](?:\s*,\s*[1-3])*)\}\s*/i;
const HEADER =
  /^[\[(]\s*(?:verse|chorus|hook|bridge|intro|outro|pre-?chorus|post-?chorus|refrain|interlude|part|breakdown)\b[^:\])]*(?::\s*([^\])]+))?[\])]\s*$/i;

/** Map "Drake & Rihanna" to artist numbers using the song's artist list. */
function namesToParts(names: string, artists: string[]): number[] {
  const want = names.split(/\s*(?:,|&|\/|\+|\band\b|\bx\b)\s*/i).map((n) => n.trim().toLowerCase()).filter(Boolean);
  if (want.some((n) => /^(all|both|everyone|together)$/.test(n))) return [ALL];
  const parts = new Set<number>();
  for (const n of want) {
    const i = artists.findIndex((a) => {
      const al = a.toLowerCase();
      return al && (al === n || al.includes(n) || n.includes(al));
    });
    if (i >= 0) parts.add(i + 1);
  }
  return [...parts].sort();
}

/** Parse LRC (or plain text). Lines without timestamps get time=null. */
export function parseLrc(src: string, artists: string[] = []): LyricLine[] {
  const out: LyricLine[] = [];
  let current: number[] = []; // parts implied by the last section header
  for (const raw of (src || "").split(/\r?\n/)) {
    if (/^\[(ar|ti|al|by|offset|length|re|ve):/i.test(raw.trim())) continue;
    const times: number[] = [];
    let m: RegExpExecArray | null;
    TS.lastIndex = 0;
    while ((m = TS.exec(raw))) times.push(Number(m[1]) * 60 + Number(m[2].replace(":", ".")));
    let text = raw.replace(TS, "").trim();

    const h = text.match(HEADER);
    if (h) { current = h[1] ? namesToParts(h[1], artists) : []; continue; }

    let parts = current;
    const t = text.match(TAG);
    if (t) {
      parts = t[1].toLowerCase() === "all" ? [ALL] : [...new Set(t[1].split(",").map((x) => Number(x.trim())))].sort();
      text = text.slice(t[0].length);
    }
    if (!times.length) {
      if (text) out.push({ time: null, text, parts });
      continue;
    }
    for (const tm of times) out.push({ time: tm, text, parts });
  }
  const synced = out.filter((l) => l.time !== null);
  if (synced.length && synced.length === out.length) out.sort((a, b) => a.time! - b.time!);
  return out;
}

export const isSynced = (lines: LyricLine[]) => lines.length > 0 && lines.some((l) => l.time !== null);
export const hasParts = (lines: LyricLine[]) => lines.some((l) => l.parts.length > 0);

export function partsTag(parts: number[]) {
  if (!parts.length) return "";
  return parts.includes(ALL) ? "{all}" : `{${parts.join(",")}}`;
}

export function fmtTs(t: number) {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}`;
}

export function toLrc(lines: LyricLine[]) {
  return lines
    .map((l) => (l.time === null ? "" : `[${fmtTs(l.time)}]`) + partsTag(l.parts) + l.text)
    .join("\n");
}

/** Index of the active line at time t (already offset-adjusted), or -1. */
export function activeIndex(lines: LyricLine[], t: number) {
  let idx = -1;
  for (let i = 0; i < lines.length; i++) {
    const lt = lines[i].time;
    if (lt === null) continue;
    if (lt <= t) idx = i;
    else break;
  }
  return idx;
}

export function fmtTime(s: number) {
  if (!isFinite(s) || s < 0) s = 0;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

/**
 * Work out the performing artists from song info, e.g.
 * artist "Drake", title "Work (feat. Rihanna)" → ["Drake", "Rihanna"]
 * artist "Calvin Harris, Dua Lipa & Young Thug" → all three. Max 3.
 */
export function parseArtists(artist: string, title = ""): string[] {
  const FEAT = /[\(\[]?\s*\b(?:feat\.?|ft\.?|featuring|with)\s+([^\)\]]+)[\)\]]?/i;
  // "and" is deliberately not a separator: band names ("Simon and Garfunkel") use it.
  const split = (s: string) => s.split(/\s*(?:,|&|\s+x\s+|\s+×\s+|\s*\+\s*)\s*/).map((x) => x.trim()).filter(Boolean);
  const names: string[] = [];
  const a = artist || "";
  const af = a.match(FEAT);
  names.push(...split(af ? a.slice(0, af.index).trim() : a));
  if (af) names.push(...split(af[1]));
  const tf = (title || "").match(FEAT);
  if (tf) names.push(...split(tf[1]));
  const seen = new Set<string>();
  return names.filter((n) => { const k = n.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 3);
}

/** Singer names mentioned in section headers ("[Verse 2: Rihanna]") of pasted lyrics. */
export function headerNames(src: string): string[] {
  const names: string[] = [];
  for (const raw of (src || "").split(/\r?\n/)) {
    const h = raw.replace(TS, "").trim().match(HEADER);
    if (!h?.[1]) continue;
    for (const n of h[1].split(/\s*(?:,|&|\/|\+|\band\b)\s*/i)) {
      const t = n.trim();
      if (t && !/^(all|both|everyone|together)$/i.test(t) && !names.some((x) => x.toLowerCase() === t.toLowerCase())) names.push(t);
    }
  }
  return names;
}
