import type { Meta, StoryObj } from "@storybook/react-vite";
import * as React from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { Row, Sheet } from "@/debug/specimen";
import {
  LinkPasteMenu,
  type LinkPasteMenuProps,
  PASTE_CHOICES,
  type PasteChoice,
  stepPasteMenuKey,
} from "./link-paste-menu";

/** 에디터 견본: 키 입력을 받아 stepPasteMenuKey로 넘기는 최소 구현 (에디터는 포커스를 유지한 채 메뉴를 그린다) */
function PasteMenuKeys({ onPick }: { onPick: (choice: PasteChoice) => void }) {
  const [active, setActive] = React.useState(0);
  return (
    <div
      role="textbox"
      aria-multiline
      aria-label="에디터 견본"
      tabIndex={0}
      className="grid gap-2"
      onKeyDown={(e) => {
        const r = stepPasteMenuKey(e.key, active, PASTE_CHOICES.length);
        if (!r) return;
        e.preventDefault();
        if (r.type === "move") setActive(r.index);
        else if (r.type === "pick") onPick(PASTE_CHOICES[r.index]!);
      }}
    >
      <p className="text-ui text-primary">
        https://tiptap.dev/docs/editor/extensions/nodes/mention
      </p>
      <LinkPasteMenu
        items={[...PASTE_CHOICES]}
        active={active}
        onActiveChange={setActive}
        onPick={onPick}
      />
    </div>
  );
}

/**
 * ED-LinkPasteMenu — 붙여 넣은 링크 아래의 「링크 · 칩 · 카드」 목록 (EDIT-39 · EDIT-40, external-links §2.1).
 * 포커스는 에디터에 남는다. ↑↓로 옮기고 Enter로 고르고, Esc로 닫으면 링크로 남는다.
 */
const meta = {
  title: "L4 에디터/ED-LinkPasteMenu",
  component: LinkPasteMenu,
  args: {
    items: [...PASTE_CHOICES],
    active: 0,
    onActiveChange: fn(),
    onPick: fn(),
  },
} satisfies Meta<typeof LinkPasteMenu>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

const menu = (over: Partial<LinkPasteMenuProps>) => (
  <LinkPasteMenu
    items={[...PASTE_CHOICES]}
    active={0}
    onActiveChange={fn()}
    onPick={fn()}
    {...over}
  />
);

/** 고른 항목 × 항목 집합 — 표 셀 · 목록 항목 안에서는 「카드」를 뺀다 */
export const States: Story = {
  render: () => (
    <Sheet title="ED-LinkPasteMenu · 상태">
      <Row name="active: 링크 (기본)">{menu({ active: 0 })}</Row>
      <Row name="active: 칩">{menu({ active: 1 })}</Row>
      <Row name="active: 카드">{menu({ active: 2 })}</Row>
      <Row name="hover: 칩" force="hover">
        {menu({ active: 1 })}
      </Row>
      <Row name="in table cell (카드 없음)">{menu({ items: ["link", "chip"], active: 1 })}</Row>
      <Row name="Confluence 주소 (내용 가져오기)">
        {menu({ items: ["link", "chip", "card", "content"], active: 3 })}
      </Row>
      <Row name="hover: 내용 가져오기" force="hover">
        {menu({ items: ["link", "chip", "card", "content"], active: 0 })}
      </Row>
    </Sheet>
  ),
};

/** 방향키 · Enter 견본: ↓ ↓ Enter → 카드, ↑로 되돌려 칩 고르기 */
export const KeyboardPick: Story = {
  render: (args) => <PasteMenuKeys onPick={args.onPick ?? (() => {})} />,
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    const editor = await c.findByRole("textbox", { name: "에디터 견본" });
    editor.focus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await waitFor(() =>
      expect(c.getByRole("option", { name: "카드" })).toHaveAttribute("aria-selected", "true"),
    );
    await userEvent.keyboard("{ArrowUp}");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(args.onPick).toHaveBeenCalledWith("chip"));
    // 포커스는 에디터에 남는다
    expect(document.activeElement).toBe(editor);
  },
};

/** Confluence 주소 (EDIT-48): 「내용 가져오기」가 끝에 붙는다. ↑ 한 번으로 끝에서 감싸 고르기 */
export const ConfluenceContent: Story = {
  args: { items: ["link", "chip", "card", "content"] },
  render: (args) => {
    const items = args.items;
    function Keys() {
      const [active, setActive] = React.useState(0);
      return (
        <div
          role="textbox"
          aria-multiline
          aria-label="에디터 견본"
          tabIndex={0}
          className="grid gap-2"
          onKeyDown={(e) => {
            const r = stepPasteMenuKey(e.key, active, items.length);
            if (!r) return;
            e.preventDefault();
            if (r.type === "move") setActive(r.index);
            else if (r.type === "pick") args.onPick(items[r.index]!);
          }}
        >
          <p className="text-ui text-primary">
            https://cetus.atlassian.net/wiki/spaces/ENG/pages/98304/Release
          </p>
          <LinkPasteMenu
            items={items}
            active={active}
            onActiveChange={setActive}
            onPick={args.onPick}
          />
        </div>
      );
    }
    return <Keys />;
  },
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    const editor = await c.findByRole("textbox", { name: "에디터 견본" });
    editor.focus();
    expect(c.queryByRole("option", { name: "임베드" })).toBeNull();
    await userEvent.keyboard("{ArrowUp}");
    await waitFor(() =>
      expect(c.getByRole("option", { name: "내용 가져오기" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(args.onPick).toHaveBeenCalledWith("content"));
    expect(document.activeElement).toBe(editor);
  },
};

/** stepPasteMenuKey 단독: 끝에서 감싸기 · 빈 목록 · 처리하지 않는 키 */
export const KeyHelper: Story = {
  render: () => <p className="text-ui">stepPasteMenuKey 검사 (play 참고)</p>,
  play: async () => {
    expect(stepPasteMenuKey("ArrowDown", 2, 3)).toEqual({ type: "move", index: 0 });
    expect(stepPasteMenuKey("ArrowUp", 0, 3)).toEqual({ type: "move", index: 2 });
    expect(stepPasteMenuKey("Enter", 1, 3)).toEqual({ type: "pick", index: 1 });
    expect(stepPasteMenuKey("Escape", 1, 3)).toEqual({ type: "close" });
    expect(stepPasteMenuKey("a", 1, 3)).toBeNull();
    expect(stepPasteMenuKey("Enter", 0, 0)).toBeNull();
  },
};
