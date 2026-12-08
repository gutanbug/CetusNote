import type { Editor } from "@tiptap/core";
import * as React from "react";
import { CaretPopup } from "./caret-popup";
import {
  closeLinkPaste,
  pickLinkPaste,
  setLinkPasteActive,
  type LinkPasteState,
} from "./link-paste-plugin";
import { LinkPasteMenu, pasteOptionId } from "./link-paste-menu";

/** ED-LinkPasteMenu를 붙여 넣은 링크 아래에 띄운다 (포커스는 에디터에 둔다) */
export function LinkPasteLayer({
  editor,
  state,
  onImport,
}: {
  editor: Editor;
  state: LinkPasteState | null;
  /** 「내용 가져오기」를 고르면 붙여 넣은 링크 범위를 넘긴다 (EDIT-48) */
  onImport?: (state: LinkPasteState) => void;
}) {
  const listId = React.useId().replace(/:/g, "") + "-paste";
  const open = state !== null;
  // 메뉴 밖을 누르면 링크로 남기고 닫는다. 메뉴 안 클릭은 onPick으로 간다
  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (target?.closest?.('[data-slot="link-paste-menu"]')) return;
      closeLinkPaste(editor.view);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [open, editor]);
  if (!state) return null;
  const active = state.items[state.active];
  return (
    <CaretPopup
      editor={editor}
      clientRect={() => {
        const c = editor.view.coordsAtPos(state.from);
        return new DOMRect(c.left, c.top, 0, c.bottom - c.top);
      }}
      listId={listId}
      activeOptionId={active ? pasteOptionId(listId, active) : undefined}
    >
      <LinkPasteMenu
        id={listId}
        items={state.items}
        active={state.active}
        onActiveChange={(index) => setLinkPasteActive(editor.view, index)}
        onPick={(choice) => {
          if (choice !== "content") {
            pickLinkPaste(editor.view, choice);
            return;
          }
          closeLinkPaste(editor.view);
          onImport?.(state);
        }}
      />
    </CaretPopup>
  );
}
