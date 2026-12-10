import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { FileDropHint } from "./file-drop-hint";

/**
 * 고정 위치 오버레이를 견본 칸 안에 가둔다. transform-gpu는 자식 fixed의 기준을 칸으로 바꿔
 * 라이트/다크 나란히 보기에서 두 칸이 서로 덮이지 않게 한다.
 */
const contained: Decorator = (Story) => (
  <div className="relative isolate h-80 transform-gpu overflow-hidden">
    <Story />
  </div>
);

/** 파일 끌어 놓기 안내 (EDIT-50) — 창 위에 파일을 끌고 오면 가운데에 뜬다. 놓기 전까지 보이고, 클릭은 막지 않는다 */
const meta = {
  title: "L3 셸/SH-FileDropHint",
  component: FileDropHint,
  args: {
    visible: true,
    title: "놓으면 새 탭으로 열어요",
    hint: "문서·코드·표·그림·파일을 각각 새 페이지로 열어요",
  },
  decorators: [contained],
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof FileDropHint>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Visible: Story = {};
export const Hidden: Story = { args: { visible: false } };
/** 움직임 줄이기: 전환이 멈추고 불투명도만 즉시 바뀐다 (globals.css [data-reduced-motion]) */
export const ReducedMotion: Story = {
  decorators: [
    (Story) => (
      <div data-reduced-motion>
        <Story />
      </div>
    ),
  ],
};
