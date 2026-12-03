// Pure helpers shared by the page and the alignment test.
export const TAIL = 20; // letters of the latest speech matched against the script
export const BACK = 40; // how far behind the cursor a match may land
export const AHEAD = 260; // how far ahead
export const MIN_SCORE = 10;

export const keep = (c) => /[가-힣a-z]/.test(c);
export const norm = (s) => [...s.toLowerCase()].filter(keep).join("");
export const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

export function buildModel(sections) {
  const sentences = [];
  sections.forEach((sec, si) => {
    sec.text.split(/(?<=[.?!])\s+/).filter(Boolean).forEach((t) => sentences.push({ si, text: t }));
  });
  let chars = "";
  const charSent = [];
  sentences.forEach((s, i) => {
    s.start = chars.length;
    const n = norm(s.text.replace(/\*\*/g, ""));
    chars += n;
    s.len = n.length;
    for (let k = 0; k < n.length; k++) charSent.push(i);
  });
  return { sections, sentences, chars, charSent };
}

// Local alignment of the speech tail against a window of the script; returns the script index just
// after the best match that ends on the latest letter, or -1.
export function locate(model, tail, pos) {
  const lo = Math.max(0, pos - BACK);
  const hi = Math.min(model.chars.length, pos + AHEAD);
  const w = model.chars.slice(lo, hi);
  const m = tail.length, n = w.length;
  let prev = new Int16Array(n + 1), cur = new Int16Array(n + 1);
  for (let i = 1; i <= m; i++) {
    cur[0] = 0;
    const a = tail[i - 1];
    for (let j = 1; j <= n; j++) {
      const d = prev[j - 1] + (a === w[j - 1] ? 2 : -1);
      const v = Math.max(0, d, prev[j] - 1, cur[j - 1] - 1);
      cur[j] = v;
    }
    [prev, cur] = [cur, prev];
  }
  // A far jump needs a longer exact run: room noise or a stray word must not throw the cursor ahead.
  const need = (dist) => MIN_SCORE + (dist > 50 ? 8 : 0) + (dist > 150 ? 8 : 0);
  let bestJ = -1, bestRank = -Infinity;
  for (let j = 1; j <= n; j++) {
    const s = prev[j];
    const dist = Math.abs(lo + j - pos);
    if (s < need(dist)) continue;
    const rank = s - 0.04 * dist;
    if (rank > bestRank) { bestRank = rank; bestJ = j; }
  }
  return bestJ >= 0 ? lo + bestJ : -1;
}

