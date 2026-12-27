import type { Bounds } from "./layout";
export function downloadBlob(title: string, ext: string, blob: Blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = title.replace(/[\\/:*?"<>|]/g, "_") + "." + ext;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 15000);
}
export async function exportMap(
  title: string,
  format: "svg" | "png",
  group: SVGGElement,
  box: Bounds,
  background: string,
) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", [box.x, box.y, box.width, box.height].join(" "));
  const scale = Math.min(
    2,
    8192 / box.width,
    8192 / box.height,
    Math.sqrt(16000000 / (box.width * box.height)),
  );
  const width = Math.ceil(box.width * scale),
    height = Math.ceil(box.height * scale);
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  const clone = group.cloneNode(true) as SVGGElement;
  clone.removeAttribute("transform");
  clone.querySelectorAll("[data-controls]").forEach((n) => n.remove());
  const bg = document.createElementNS(svg.namespaceURI, "rect");
  for (const [key, value] of Object.entries({ ...box, fill: background }))
    bg.setAttribute(key, String(value));
  svg.append(bg, clone);
  const blob = new Blob([new XMLSerializer().serializeToString(svg)], {
    type: "image/svg+xml;charset=utf-8",
  });
  if (format === "svg") {
    downloadBlob(title, format, blob);
    return;
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d")!.drawImage(image, 0, 0, width, height);
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!png) throw Error("图像过大，请收起部分分支后重试");
    downloadBlob(title, "png", png);
  } finally {
    URL.revokeObjectURL(url);
  }
}
