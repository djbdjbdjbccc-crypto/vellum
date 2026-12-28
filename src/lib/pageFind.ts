export interface PageHit {
  from: number;
  to: number;
}

// Both editors use UTF-16 offsets. Keep the original string intact: lowercasing
// a whole document can change its length and shift all subsequent ranges.
export function literalPattern(query: string, exactCase: boolean) {
  if (!query || /[\r\n]/.test(query)) return null;
  return new RegExp(query.replace(/[.*+?^$()|[\]\\]/g, "\\$&"), exactCase ? "gu" : "giu");
}

export function collectHits(pattern: RegExp, text: string, offset: number, hits: PageHit[]) {
  pattern.lastIndex = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    hits.push({ from: offset + match.index, to: offset + pattern.lastIndex });
  }
}

export function indexFrom(hits: PageHit[], position: number) {
  if (!hits.length) return -1;
  const i = hits.findIndex(hit => hit.from >= position);
  return i < 0 ? 0 : i;
}
