import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { ConflictCard } from "./sync-conflict-card";

/** 블록 충돌 선택 카드 — 이 기기 / 원격 / 둘 다 / 직접 고치기 (SY-ConflictCard) */
const meta = {
  title: "L4 에디터/SY-ConflictCard",
  component: ConflictCard,
  args: {
    index: 1,
    total: 3,
    kind: "block",
    ours: "회의는 목요일 3시로 옮겼다.",
    theirs: "회의는 금요일 오전으로 옮겼다.",
    deviceNames: { ours: "MacBook Air", theirs: "iMac" },
    picked: null,
    onPick: fn(),
    onEdit: fn(),
  },
  decorators: [(Story) => <div className="w-160 bg-app p-6">{Story()}</div>],
} satisfies Meta<typeof ConflictCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Unpicked: Story = {};
export const PickedOurs: Story = { args: { picked: "ours" } };
export const PickedTheirs: Story = { args: { picked: "theirs" } };
export const PickedBoth: Story = { args: { picked: "both" } };
export const PickedCustom: Story = {
  args: {
    picked: "custom",
    ours: "회의는 목요일 3시로 옮겼다.",
    theirs: "회의는 금요일 오전으로 옮겼다.",
  },
};
export const Focused: Story = { args: { focused: true } };
export const DeleteEditKeepOurs: Story = {
  args: {
    kind: "deleteEdit",
    theirs: null,
    ours: "회의 준비 메모를 자세히 적었다.",
    picked: "ours",
  },
};
export const DeleteEditKeepTheirs: Story = {
  args: {
    kind: "deleteEdit",
    ours: null,
    theirs: "회의 준비 메모를 자세히 적었다.",
    picked: "theirs",
  },
};
export const PageUnpicked: Story = {
  args: {
    kind: "page",
    index: 1,
    total: 1,
    ours: "이 기기에서 고친 페이지 전체",
    theirs: "원격에서 고친 페이지 전체",
    onEdit: undefined,
  },
};
export const PageBoth: Story = {
  args: {
    kind: "page",
    index: 1,
    total: 1,
    ours: "이 기기에서 고친 페이지 전체",
    theirs: "원격에서 고친 페이지 전체",
    picked: "both",
    onEdit: undefined,
  },
};
