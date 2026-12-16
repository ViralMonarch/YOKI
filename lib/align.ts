// Copy singer tags from pasted, labelled lyrics (e.g. Genius "[Verse 2: Rihanna]") onto the timed lines.
// The two versions rarely match exactly (different line breaks, ad-libs, spelling), so lines are
// paired with a sequence alignment on fuzzy text similarity.
import type { LyricLine } from "./lrc";

const norm = (s: string) =>
  s.toLowerCase().replace(/\([^)]*\)/g, " ").replace(/[^\p{L}\p{N}\s']/gu, " ").replace(/\s+/g, " ").trim();

function bigrams(s: string) {
  const m = new Map<string, number>();
  const t = ` ${s} `;
  for (let i = 0; i < t.length - 1; i++) { const g = t.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); }
  return m;
}

/** Dice similarity on character bigrams: tolerant of small spelling and spacing differences. */
export function similarity(a: string, b: string) {
  const A = bigrams(norm(a)), B = bigrams(norm(b));
  let inter = 0, na = 0, nb = 0;
  for (const [g, c] of A) { na += c; inter += Math.min(c, B.get(g) || 0); }
  for (const c of B.values()) nb += c;
  return na + nb ? (2 * inter) / (na + nb) : 0;
}

const MIN_SIM = 0.45;

export function alignParts(timed: LyricLine[], pasted: LyricLine[]) {
  const src = pasted.filter((l) => norm(l.text));
  const n = timed.length, m = src.length;
  // DP over (timed i, pasted j): best total similarity of an order-preserving matching
  const score = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const sims: number[][] = timed.map((t) => src.map((s) => (norm(t.text) ? similarity(t.text, s.text) : 0)));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const s = sims[i - 1][j - 1];
      score[i][j] = Math.max(score[i - 1][j], score[i][j - 1], s >= MIN_SIM ? score[i - 1][j - 1] + s : -Infinity);
    }
  }
  const match = new Array<number>(n).fill(-1);
  for (let i = n, j = m; i > 0 && j > 0; ) {
    const s = sims[i - 1][j - 1];
    if (s >= MIN_SIM && score[i][j] === score[i - 1][j - 1] + s) { match[i - 1] = j - 1; i--; j--; }
    else if (score[i][j] === score[i - 1][j]) i--;
    else j--;
  }

  // A pasted line split into two timed lines leaves the second unmatched: let it inherit from
  // neighbours when the matched lines on both sides agree on the singer.
  const out = timed.map((l, i) => (match[i] >= 0 && src[match[i]].parts.length ? { ...l, parts: src[match[i]].parts } : l));
  let matched = match.filter((x) => x >= 0 && src[x].parts.length).length;
  for (let i = 0; i < n; i++) {
    if (match[i] >= 0 || !norm(timed[i].text)) continue;
    let p = i - 1; while (p >= 0 && match[p] < 0) p--;
    let q = i + 1; while (q < n && match[q] < 0) q++;
    if (p >= 0 && q < n) {
      const a = out[p].parts, b = out[q].parts;
      if (a.length && a.length === b.length && a.every((x, k) => x === b[k])) { out[i] = { ...out[i], parts: a }; matched++; }
    }
  }
  return { lines: out, matched, total: timed.filter((l) => norm(l.text)).length };
}
