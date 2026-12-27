import type { Part } from "./model";

export type Exercise = { chapter: string; type: string; q: string; a: string; end: number };
type Sheet = { items: Map<number, Exercise>; skip: Set<number>; notes: number[] };
const section =
  /^(?:第?[一二三四五六七八九十\d]+[、.．部分\s]+)?(简答题|问答题|应用题|综合题|计算题|单项选择题|多项选择题|单选题|多选题|选择题|填空题|判断题)(?:\s*[（(].*)?$/;
const marker = /^(?:参考答案|答案|解答|答|解|解析)\s*[:：]\s*/;
const numbered = /^(\d{1,3})\s*([.．、])(?!\d)/;
const subAnswer = /^[（(]1[)）]\s*$/;
function heading(p: Part) {
  return p.text.replace(/^#+\s*/, "").trim();
}

// Only activate inside an explicit question section. Never manufacture missing answers.
// The map is indexed by the original paragraph offsets so that no source range is lost.
export function exercises(parts: Part[]): Sheet {
  const items = new Map<number, Exercise>(),
    skip = new Set<number>(),
    notes: number[] = [];
  const headers = parts.flatMap((p, i) => (p.heading ? [i] : []));
  const first = headers.find((i) => section.test(heading(parts[i])));
  if (first === undefined) return { items, skip, notes };
  let type = "",
    extra = false;
  for (let h = 0; h < headers.length; h++) {
    const index = headers[h],
      name = heading(parts[index]);
    const match = name.match(section);
    if (match) {
      type = match[1];
      extra = false;
    } else if (/^(?:[一二三四五六七八九十\d]+[、.．]\s*)?(?:备注|说明|附注|勘误)$/.test(name)) {
      type = "";
      extra = true;
    } else {
      extra = false;
      if (type && !/^(?:习题|第.+[章节]|专题|单元|练习|Unit\b)/i.test(name)) type = "";
    }
    const start = index + 1,
      stop = headers[h + 1] ?? parts.length;
    if (extra) {
      skip.add(index);
      for (let i = start; i < stop; i++) {
        notes.push(i);
        skip.add(i);
      }
      continue;
    }
    if (!type) continue;
    skip.add(index);
    const chapter = match ? type : type + " / " + name;
    const text = (i: number) => parts[i].text.trim();
    const add = (begin: number, split: number, end: number) => {
      if (begin >= split || end < begin) return;
      const q = parts
        .slice(begin, split)
        .map((p) => p.text)
        .join("\n");
      const a = parts
        .slice(split, end + 1)
        .map((p) => p.text)
        .join("\n")
        .replace(marker, "")
        .trim();
      items.set(begin, { chapter, type, q, a, end });
    };
    if (/选|填空|判断/.test(type)) {
      let begin = start;
      for (let i = start; i < stop; i++) {
        if (i > begin && numbered.test(text(i))) {
          add(begin, i, i - 1);
          begin = i;
        }
        if (i > begin && marker.test(text(i))) {
          let end = i;
          while (end + 1 < stop && /^(?:解析|说明|理由)\s*[:：]/.test(text(end + 1))) end++;
          add(begin, i, end);
          begin = end + 1;
          i = end;
        }
      }
      if (begin < stop) add(begin, stop, stop - 1);
    } else if (/简答|问答/.test(type)) {
      let begin = start;
      for (let i = start + 1; i <= stop; i++) {
        if (
          i === stop ||
          numbered.test(text(i)) ||
          (!marker.test(text(i)) &&
            !/^[（(]\d+[)）]/.test(text(i)) &&
            (/[?？]$/.test(text(i)) || /^(?:试述|简述|请说明|试分析|问[:：])/.test(text(i))))
        ) {
          add(begin, begin + 1, i - 1);
          begin = i;
        }
      }
    } else {
      let begin = start,
        split = -1;
      for (let i = start + 1; i < stop; i++) {
        const t = text(i),
          num = t.match(numbered);
        const current = Number(text(begin).match(numbered)?.[1] || 0);
        // Inner numbered steps can occur on both sides of the answer marker.
        const next =
          num &&
          Number(num[1]) > current &&
          (num[2] !== "、" ||
            (split >= 0 && parts[i].emphasis.includes("加粗") && !/^\d+、\s*[{｛]/.test(t)));
        if (next) {
          add(begin, split < 0 ? i : split, i - 1);
          begin = i;
          split = -1;
        } else if (split < 0 && (marker.test(t) || subAnswer.test(t))) split = i;
      }
      add(begin, split < 0 ? stop : split, stop - 1);
    }
  }
  // Keep preambles separately when the first section follows a title and an introductory note.
  for (let i = 0; i < first; i++) {
    if ((i === 0 && parts[i].heading) || /^(?:说明|前言|编者按|注)\s*[：:]/.test(parts[i].text)) {
      notes.push(i);
      skip.add(i);
    }
  }
  return { items, skip, notes };
}
