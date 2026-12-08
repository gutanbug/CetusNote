import { popoverSurface } from "@/components/ui/styles";
import { useMessages } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { FileDown, Frame, Link2, PanelTop, RectangleHorizontal } from "lucide-react";
import * as React from "react";

/** 붙여 넣은 링크의 표시 형태 (§2.1). embed는 알려진 서비스 주소일 때만 보인다 (embeds.md §3.3). content(내용 가져오기)는 Confluence 주소이고 블록을 넣을 자리일 때만 보인다 (EDIT-48) */
export type PasteChoice = "link" | "chip" | "card" | "embed" | "content";

export const PASTE_CHOICES: readonly PasteChoice[] = ["link", "chip", "card", "embed", "content"];

export const pasteOptionId = (listId: string, choice: PasteChoice) => `${listId}-${choice}`;

export type LinkPasteMenuProps = {
  /** 보일 항목 — 표 셀 · 목록 항목 안에서는 "card"와 "embed"를 뺀다 */
  items: PasteChoice[];
  /** 키보드로 고른 항목의 번호 (items 기준) */
  active: number;
  onActiveChange: (index: number) => void;
  onPick: (choice: PasteChoice) => void;
  /** listbox id. 에디터의 aria-controls / aria-activedescendant가 가리킨다 */
  id?: string;
  className?: string;
};

const ICONS: Record<PasteChoice, React.ReactNode> = {
  link: <Link2 strokeWidth={1.5} aria-hidden />,
  chip: <RectangleHorizontal strokeWidth={1.5} aria-hidden />,
  card: <PanelTop strokeWidth={1.5} aria-hidden />,
  embed: <Frame strokeWidth={1.5} aria-hidden />,
  content: <FileDown strokeWidth={1.5} aria-hidden />,
};

/**
 * ED-LinkPasteMenu — 붙여 넣은 링크 바로 아래의 「링크 · 칩 · 카드」 목록 (EDIT-39 · EDIT-40, §2.1).
 * 포커스를 뺏지 않는다. 에디터가 키 입력을 받아 `stepPasteMenuKey`로 넘기고, aria-activedescendant로 가리킨다.
 * 슬래시 메뉴(ED-SlashMenu)와 같은 방식이다.
 */
export function LinkPasteMenu({
  items,
  active,
  onActiveChange,
  onPick,
  id = "link-paste-menu",
  className,
}: LinkPasteMenuProps) {
  const t = useMessages().editor.linkPreview.pasteMenu;
  return (
    <div
      id={id}
      role="listbox"
      aria-label={t.label}
      data-slot="link-paste-menu"
      className={cn(popoverSurface, "w-40 p-1", className)}
    >
      {items.map((choice, index) => {
        const selected = index === active;
        return (
          <div
            key={choice}
            id={pasteOptionId(id, choice)}
            role="option"
            aria-selected={selected}
            data-active={selected || undefined}
            // 마우스로 눌러도 에디터의 포커스(캐럿)를 유지한다
            onMouseDown={(e) => e.preventDefault()}
            onPointerEnter={() => onActiveChange(index)}
            onClick={() => onPick(choice)}
            className={cn(
              "flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-ui text-primary",
              "[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-secondary",
              selected ? "bg-active" : "hover:bg-hover force-hover:bg-hover",
            )}
          >
            {ICONS[choice]}
            <span>{t[choice]}</span>
          </div>
        );
      })}
    </div>
  );
}

export type PasteMenuKeyResult =
  { type: "move"; index: number } | { type: "pick"; index: number } | { type: "close" };

/**
 * 에디터 keydown에서 부르는 순수 함수. ↑↓는 옮기고, Enter는 고르고, Esc는 닫는다.
 * 처리하지 않는 키면 null을 돌려준다(에디터가 그대로 둔다).
 */
export function stepPasteMenuKey(
  key: string,
  active: number,
  count: number,
): PasteMenuKeyResult | null {
  if (count <= 0) return null;
  switch (key) {
    case "ArrowDown":
      return { type: "move", index: (active + 1) % count };
    case "ArrowUp":
      return { type: "move", index: (active - 1 + count) % count };
    case "Enter":
      return { type: "pick", index: Math.min(Math.max(active, 0), count - 1) };
    case "Escape":
      return { type: "close" };
    default:
      return null;
  }
}
