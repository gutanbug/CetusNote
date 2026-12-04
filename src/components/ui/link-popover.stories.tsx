import type { Meta, StoryObj } from "@storybook/react-vite";
import { Link } from "lucide-react";
import { Button } from "./button";
import { IconButton } from "./icon-button";
import { LinkEditor } from "./link-popover";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

const meta = {
  title: "L2 오버레이/OV-LinkPopover",
  component: LinkEditor,
  args: { onSubmit: () => {} },
} satisfies Meta<typeof LinkEditor>;
export default meta;
type Story = StoryObj<typeof meta>;

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="h-24">
      <Popover open modal={false}>
        <PopoverTrigger asChild>
          <IconButton label="링크" noTooltip>
            <Link strokeWidth={1.5} />
          </IconButton>
        </PopoverTrigger>
        <PopoverContent aria-label="링크 편집" onOpenAutoFocus={(e) => e.preventDefault()}>
          {children}
        </PopoverContent>
      </Popover>
    </div>
  );
}

/** 새 링크 입력 (주소가 없으면 적용 비활성) */
export const New: Story = {
  render: () => (
    <Shell>
      <LinkEditor onSubmit={() => {}} />
    </Shell>
  ),
};

/** 기존 링크 — 열기 · 제거 */
export const Edit: Story = {
  render: () => (
    <Shell>
      <LinkEditor
        href="https://tiptap.dev/docs"
        onSubmit={() => {}}
        onOpen={() => {}}
        onRemove={() => {}}
      />
    </Shell>
  ),
};

/** 추가 동작 슬롯 — 「칩으로 보기」「카드로 보기」 (external-links.md §2.3) */
export const WithExtraActions: Story = {
  render: () => (
    <Shell>
      <LinkEditor
        href="https://github.com/cetusnote/cetusnote/issues/12"
        onSubmit={() => {}}
        onOpen={() => {}}
        onRemove={() => {}}
        extra={
          <>
            <Button type="button" variant="ghost" size="sm">
              칩으로 보기
            </Button>
            <Button type="button" variant="ghost" size="sm">
              카드로 보기
            </Button>
          </>
        }
      />
    </Shell>
  ),
};
