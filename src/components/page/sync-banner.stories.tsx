import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { SyncBanner } from "./sync-banner";

/** 페이지 상단 동기화 안내 — 최근 편집 · 보류 · 충돌 (SY-ConflictBanner) */
const meta = {
  title: "L5 페이지/SY-ConflictBanner",
  component: SyncBanner,
  args: { kind: "recent-edit", deviceName: "MacBook Air", onDismiss: fn() },
  decorators: [(Story) => <div className="w-160 bg-app">{Story()}</div>],
} satisfies Meta<typeof SyncBanner>;
export default meta;
type Story = StoryObj<typeof meta>;

export const RecentEdit: Story = {};
export const RecentEditWithoutDismiss: Story = { args: { onDismiss: undefined } };
export const Held: Story = {
  args: { kind: "held", deviceName: undefined, onDismiss: undefined, onAction: fn() },
};
export const Conflict: Story = {
  args: {
    kind: "conflict",
    deviceName: undefined,
    count: 3,
    onDismiss: undefined,
    onAction: fn(),
  },
};
export const ConflictSingle: Story = {
  args: { ...Conflict.args, count: 1 },
};
/** 충돌 곳 수를 모를 때(해결 화면을 열기 전) — 수 없는 문구 */
export const ConflictCountUnknown: Story = {
  args: { ...Conflict.args, count: undefined },
};
export const ConflictWithoutAction: Story = {
  args: { ...Conflict.args, onAction: undefined },
};
