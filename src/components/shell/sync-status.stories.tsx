import type { Meta, StoryObj } from "@storybook/react-vite";
import { SyncStatus } from "./sync-status";

/** 동기화 상태 — 동기화됨 · 맞추는 중 · 폴더 연결 끊김 · 충돌 n · 보류 n · 오류 (SY-SyncStatus) */
const meta = {
  title: "L3 셸/SY-SyncStatus",
  component: SyncStatus,
  args: { state: "synced", lastSyncAt: "방금 전" },
  decorators: [(Story) => <div className="w-60 bg-sidebar p-2">{Story()}</div>],
} satisfies Meta<typeof SyncStatus>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Synced: Story = {};
export const SyncedWithoutTime: Story = { args: { lastSyncAt: undefined } };
export const Syncing: Story = { args: { state: "syncing", lastSyncAt: undefined } };
export const Offline: Story = { args: { state: "offline", lastSyncAt: undefined } };
export const Conflict: Story = { args: { state: "conflict", count: 2, lastSyncAt: undefined } };
export const Held: Story = { args: { state: "held", count: 1, lastSyncAt: undefined } };
export const Error: Story = { args: { state: "error", lastSyncAt: undefined } };
export const Clickable: Story = { args: { onClick: () => {} } };
