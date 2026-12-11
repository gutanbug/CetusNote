import type { Meta, StoryObj } from "@storybook/react-vite";
import { DiffView, type DiffRow } from "./sync-diff-view";

const rows: DiffRow[] = [
  {
    id: "h1",
    status: "same",
    ours: { blockType: "heading", segments: [{ text: "주간 회의" }] },
    theirs: { blockType: "heading", segments: [{ text: "주간 회의" }] },
  },
  {
    id: "p1",
    status: "changed",
    conflict: true,
    ours: {
      blockType: "paragraph",
      segments: [
        { text: "회의는 " },
        { text: "목요일 3시", mark: "removed" },
        { text: "로 옮겼다." },
      ],
    },
    theirs: {
      blockType: "paragraph",
      segments: [
        { text: "회의는 " },
        { text: "금요일 오전", mark: "added" },
        { text: "으로 옮겼다." },
      ],
    },
  },
  {
    id: "l1",
    status: "oursOnly",
    ours: { blockType: "listItem", segments: [{ text: "예산표를 미리 보내기", mark: "added" }] },
    theirs: null,
  },
  {
    id: "l2",
    status: "theirsOnly",
    ours: null,
    theirs: { blockType: "listItem", segments: [{ text: "지난 주 메모 정리", mark: "added" }] },
  },
  {
    id: "c1",
    status: "same",
    ours: { blockType: "codeBlock", segments: [{ text: "const n = 3;" }] },
    theirs: { blockType: "codeBlock", segments: [{ text: "const n = 3;" }] },
  },
  {
    id: "p2",
    status: "same",
    ours: { blockType: "paragraph", segments: [{ text: "참석: 민수, 지아." }] },
    theirs: { blockType: "paragraph", segments: [{ text: "참석: 민수, 지아." }] },
  },
];

/** 나란히 비교 표 — 이 기기 왼쪽, 원격 오른쪽 (SY-DiffView) */
const meta = {
  title: "L4 에디터/SY-DiffView",
  component: DiffView,
  args: {
    rows,
    oursLabel: "이 기기 · MacBook Air",
    theirsLabel: "원격 · iMac",
  },
  decorators: [(Story) => <div className="w-200 bg-app p-6">{Story()}</div>],
} satisfies Meta<typeof DiffView>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const SameOnly: Story = {
  args: { rows: rows.filter((r) => r.status === "same") },
};
export const OneSidedOnly: Story = {
  args: { rows: rows.filter((r) => r.status === "oursOnly" || r.status === "theirsOnly") },
};
export const Empty: Story = { args: { rows: [] } };
