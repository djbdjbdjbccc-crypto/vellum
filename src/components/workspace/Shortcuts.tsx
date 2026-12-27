import { useEffect, useRef } from "react";
import { shortcuts } from "../../lib/shortcuts";
export function Shortcuts({ close }: { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label="快捷键速查表"
      className="workspace-create shortcut-sheet"
      onCancel={close}
    >
      <header>
        <strong>快捷键速查表</strong>
        <button onClick={close}>关闭</button>
      </header>
      {["工作区", "导航", "编辑排版"].map((group) => (
        <section key={group}>
          <h3>{group}</h3>
          {Object.values(shortcuts)
            .filter(([g]) => g === group)
            .map(([, label, ...keys]) => (
              <div key={label}>
                {label}
                <kbd>{keys.join(" / ").replace("ArrowUp", "↑").replace("ArrowDown", "↓")}</kbd>
              </div>
            ))}
        </section>
      ))}
    </dialog>
  );
}
