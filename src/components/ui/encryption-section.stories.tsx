import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { EncryptionSection } from "./encryption-section";

/** 설정 › 동기화 안의 암호화 영역 — 꺼짐 · 켜짐 · 잠김 · 암호화하는 중 · 끄는 중 (SY-EncryptionSection) */
const meta = {
  title: "L2 오버레이/SY-EncryptionSection",
  component: EncryptionSection,
  args: {
    state: "off",
    unlocked: false,
    busy: false,
    onEnable: fn(),
    onDisable: fn(),
    onChangePassphrase: fn(),
    onUnlock: fn(),
  },
  parameters: { debug: { isolate: true } },
  decorators: [
    (Story) => (
      <div className="w-160 bg-app px-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof EncryptionSection>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Off: Story = {};
export const OffBusy: Story = { args: { busy: true } };
export const OnUnlocked: Story = { args: { state: "on", unlocked: true } };
export const OnLocked: Story = { args: { state: "on", unlocked: false } };
export const Converting: Story = {
  args: { state: "on", unlocked: true, convertLeft: 120, convertTotal: 300 },
};
export const Disabling: Story = {
  args: { state: "disabling", unlocked: true, convertLeft: 40, convertTotal: 300 },
};
export const DisablingNoCount: Story = {
  args: { state: "disabling", unlocked: true },
};
