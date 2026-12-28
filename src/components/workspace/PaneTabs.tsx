import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Ellipsis, Pin, X } from "lucide-react";
import { restorable } from "../../lib/workspaceSession";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";
import type { WorkspacePane, WorkspaceTab } from "../../types/vellum";
import "../../styles/tabs.css";

export function PaneTabs({ pane, renderIcon }: {
  pane: WorkspacePane; renderIcon: (tab: WorkspaceTab) => React.ReactNode;
}) {
  const { setActivePane, setActiveTab, closeTab, pinTab, moveTab, navigate, closed, reopen } = useWorkspaceStore();
  const [menu, show] = useState<{ id: string | null; x: number; y: number }>();
  const popup = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dragged = useRef<string>();
  const { id, activeTabId, tabs } = pane;
  const target = tabs.find(t => t.id === menu?.id);
  const index = target ? tabs.indexOf(target) : -1;
  useEffect(() => {
    if (!menu) return;
    popup.current?.querySelector<HTMLButtonElement>("button:enabled")?.focus();
    const dismiss = (e: Event) => {
      if (!popup.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node)) show(undefined);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        show(undefined);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("keydown", escape, true);
    };
  }, [menu]);
  const action = (label: string, fn: () => void, disabled = false) =>
    <button role="menuitem" disabled={disabled} onClick={() => { show(undefined); fn(); }}>{label}</button>;

  return <>
    <div className="tab-travel">
      <button className="vellum-icon-btn" title="后退 (Alt+←)" aria-label="后退"
        disabled={!pane.back?.length} onClick={() => navigate("back", id)}><ChevronLeft size={16}/></button>
      <button className="vellum-icon-btn" title="前进 (Alt+→)" aria-label="前进"
        disabled={!pane.forward?.length} onClick={() => navigate("forward", id)}><ChevronRight size={16}/></button>
    </div>
    <div className="tab-scroll">
      {tabs.map(tab => {
        const active = tab.id === activeTabId;
        return <div key={tab.id} className={"vellum-tab" + (active ? " active" : "")}
          draggable onDragStart={e => {
            dragged.current = tab.id;
            e.dataTransfer.setData("application/x-vellum-tab", tab.id);
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragOver={e => { if (dragged.current) e.preventDefault(); }}
          onDrop={e => {
            if (!dragged.current) return;
            e.preventDefault();
            moveTab(id, dragged.current, tab.id);
            dragged.current = undefined;
          }}
          onDragEnd={() => { dragged.current = undefined; }}
          onContextMenu={e => { e.preventDefault(); show({ id: tab.id, x: e.clientX, y: e.clientY }); }}
          onClick={() => setActiveTab(id, tab.id)}>
          <button type="button" className="tab-label" aria-current={active ? "page" : undefined}
            title={tab.title} onFocus={() => setActivePane(id)}>
            {tab.pinned ? <Pin size={13}/> : renderIcon(tab)}<span>{tab.title}</span>
          </button>
          {!tab.pinned && <button className="vellum-tab-close" aria-label={"关闭标签页 " + tab.title}
            onClick={e => { e.stopPropagation(); void closeTab(id, tab.id); }}><X size={11}/></button>}
        </div>;
      })}
    </div>
    <button className="vellum-icon-btn tab-options" ref={trigger} title="标签页操作" aria-label="标签页操作"
      aria-haspopup="menu" aria-expanded={!!menu}
      onClick={e => {
        const rect = e.currentTarget.getBoundingClientRect();
        show(menu ? undefined : { id: activeTabId, x: rect.right - 202, y: rect.bottom + 4 });
      }}><Ellipsis size={16}/></button>
    {menu && createPortal(<div className="vellum-pop tree-menu tab-menu" role="menu" ref={popup}
      aria-label="标签页操作" style={{ left: Math.max(6, Math.min(menu.x, innerWidth - 210)),
        top: Math.max(6, Math.min(menu.y, innerHeight - 252)) }}>
      {target && <>
        {restorable(target) && action(target.pinned ? "取消固定" : "固定标签页", () => pinTab(id, target.id))}
        {action("向左移动", () => moveTab(id, target.id, tabs[index - 1].id), index < 1)}
        {action("向右移动", () => moveTab(id, target.id, tabs[index + 1].id), index === tabs.length - 1)}
        {action("关闭其他标签页", () => closeTab(id, target.id, "others"), !tabs.some(t => t !== target && !t.pinned))}
        {action("关闭右侧标签页", () => closeTab(id, target.id, "right"), !tabs.slice(index + 1).some(t => !t.pinned))}
      </>}
      {action("重新打开关闭的标签页", reopen, !closed.length)}
    </div>, document.body)}
  </>;
}
