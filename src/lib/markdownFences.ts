// Retain the entire opening run. Shorter fences and language labels can be code examples.
export function openingFence(line: string): string {
  const text = line.trimStart();
  const run = /^(`{3,}|~{3,})/.exec(text)?.[0];
  if (!run || (run[0] === "`" && text.includes("`", run.length))) return "";
  return run;
}

export function closesFence(line: string, marker: string): boolean {
  const text = line.trimStart();
  return text.startsWith(marker) && /^(?:`+|~+)[ \t]*$/.test(text);
}

export function nextFence(line: string, marker: string): string {
  if (!marker) return openingFence(line);
  return closesFence(line, marker) ? "" : marker;
}

export function safeCodeFence(content: string): string {
  let width = 3;
  for (const line of content.split("\n")) {
    const run = /^(`{3,})[ \t]*$/.exec(line.trimStart())?.[1];
    if (run) width = Math.max(width, run.length + 1);
  }
  return "`".repeat(width);
}
