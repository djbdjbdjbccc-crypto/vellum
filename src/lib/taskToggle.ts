import { nextFence } from "./markdownFences.ts";

export type TaskToggleResult =
  | { ok: true; nextBody: string; nextCompleted: boolean; line: number }
  | { ok: false; reason: string };

const TASK_LINE_RE = /^(\s*[-*+]\s+\[)([ xX])(\]\s+)(.+)$/;

/**
 * Safely toggle a single Markdown checklist task (`- [ ]` <-> `- [x]`) in note body.
 * Ignores fenced code blocks (` ``` ` / `~~~`), preserves original CRLF/LF line endings,
 * prefers exact 1-based line match, and falls back only when a single unambiguous match exists.
 */
export function toggleTaskInBody(
  body: string,
  targetLine1Based: number,
  expectedText: string,
  expectedCompleted: boolean,
): TaskToggleResult {
  const newline = body.includes("\r\n") ? "\r\n" : "\n";
  const lines = body.split(/\r?\n/);
  const normalizedExpected = expectedText.trim();

  const candidates: number[] = [];
  let fenceMarker = "";

  for (let idx = 0; idx < lines.length; idx++) {
    fenceMarker = nextFence(lines[idx], fenceMarker);
    if (fenceMarker) continue;

    const m = TASK_LINE_RE.exec(lines[idx]);
    if (!m) continue;
    const isCompleted = m[2] !== " ";
    const text = m[4].trim();
    if (isCompleted === expectedCompleted && text === normalizedExpected) {
      candidates.push(idx);
    }
  }

  const exactIdx = targetLine1Based - 1;
  let chosenIdx = -1;
  if (candidates.includes(exactIdx)) {
    chosenIdx = exactIdx;
  } else if (candidates.length === 1) {
    chosenIdx = candidates[0];
  } else if (candidates.length > 1) {
    return {
      ok: false,
      reason: "原文中存在多条相同待办且行号已变化，请打开笔记核对后再勾选。",
    };
  } else {
    return {
      ok: false,
      reason: "该待办所在原文已变化，已为你打开笔记以便核对。",
    };
  }

  const match = TASK_LINE_RE.exec(lines[chosenIdx])!;
  const nextCompleted = !expectedCompleted;
  lines[chosenIdx] = `${match[1]}${nextCompleted ? "x" : " "}${match[3]}${match[4]}`;

  return {
    ok: true,
    nextBody: lines.join(newline),
    nextCompleted,
    line: chosenIdx + 1,
  };
}
