import { Library, Workflow } from "lucide-react";
import { createSet, type SourceSet, type View } from "./model";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";

export function openSpace(source: SourceSet, view: View) {
  useWorkspaceStore
    .getState()
    .openItem("knowledge", "__knowledge__" + source.id, source.name, "🗂️", false, { source, view });
}
export function KnowledgeButtons({
  name,
  paths,
  course,
  before,
  disabled,
}: {
  name: string;
  paths: string[];
  course?: string;
  before?: () => Promise<boolean>;
  disabled?: boolean;
}) {
  async function launch(view: View) {
    if (before && !(await before())) {
      useWorkspaceStore.getState().notify("请先保存页面并处理编辑冲突", "error");
      return;
    }
    openSpace(createSet(name, paths, course), view);
  }
  return (
    <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
      <button className="vellum-pill-btn" disabled={disabled} onClick={() => void launch("map")}>
        <Workflow size={13} />
        思维导图
      </button>
      <button className="vellum-pill-btn" disabled={disabled} onClick={() => void launch("library")}>
        <Library size={13} />
        构建知识库
      </button>
    </div>
  );
}
