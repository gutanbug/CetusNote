import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { PropConflict } from "./sync-prop-conflict";

/** 속성 충돌 행 — 이름 + 이 기기 / 원격 라디오 (SY-PropConflict) */
const meta = {
  title: "L4 에디터/SY-PropConflict",
  component: PropConflict,
  args: {
    label: "상태",
    ours: "진행 중",
    theirs: "검토",
    deviceNames: { ours: "MacBook Air", theirs: "iMac" },
    picked: null,
    onPick: fn(),
  },
  decorators: [(Story) => <div className="w-160 bg-app p-6">{Story()}</div>],
} satisfies Meta<typeof PropConflict>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Unpicked: Story = {};
export const PickedOurs: Story = { args: { picked: "ours" } };
export const PickedTheirs: Story = { args: { picked: "theirs" } };
export const Focused: Story = { args: { picked: "ours", focused: true } };
