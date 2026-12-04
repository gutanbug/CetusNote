import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { Row, Sheet } from "@/debug/specimen";
import type { ConnectionListItem } from "./connection-list";
import { ConnectionList } from "./connection-list";

const ATLASSIAN: ConnectionListItem = {
  id: "c-atlassian",
  kind: "atlassian",
  site: "https://acme.atlassian.net",
  email: "doyun@acme.dev",
  account: "doyun@acme.dev",
  verifiedAt: "2026-12-01T09:00:00+09:00",
};
const ATLASSIAN_CHECK: ConnectionListItem = {
  id: "c-atlassian-2",
  kind: "atlassian",
  site: "https://cetus-legacy.atlassian.net",
  email: "doyun@acme.dev",
  account: "doyun@acme.dev",
  status: "check",
};
const GITHUB: ConnectionListItem = {
  id: "c-github",
  kind: "github",
  account: "doyun",
  verifiedAt: "2026-12-02T18:00:00+09:00",
};

const fns = () => ({ onAdd: fn(), onEdit: fn(), onRemove: fn() });

/**
 * PG-ConnectionList — 설정 › 연결 목록 (SET-08, external-links §5.2).
 * 행마다 서비스 · 계정 · 상태(연결됨 · 확인 필요) · ⋯(수정 · 연결 끊기). 비었으면 설명과 추가 버튼.
 */
const meta = {
  title: "L5 페이지/PG-ConnectionList",
  component: ConnectionList,
  args: { connections: [ATLASSIAN, GITHUB], ...fns() },
} satisfies Meta<typeof ConnectionList>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Empty: Story = {
  args: { connections: [] },
};

/** 상태 × 시트 */
export const States: Story = {
  render: () => (
    <Sheet title="PG-ConnectionList · 상태">
      <Row name="연결됨 + GitHub 있음 (GitHub 추가 꺼짐)">
        <ConnectionList connections={[ATLASSIAN, GITHUB]} {...fns()} />
      </Row>
      <Row name="확인 필요">
        <ConnectionList connections={[ATLASSIAN_CHECK]} {...fns()} />
      </Row>
      <Row name="비어 있음">
        <ConnectionList connections={[]} {...fns()} />
      </Row>
    </Sheet>
  ),
};

/** ⋯ 메뉴에서 수정 고르기 */
export const MenuEdit: Story = {
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    const menuButtons = await c.findAllByRole("button", { name: "연결 메뉴" });
    await userEvent.click(menuButtons[0]!);
    await userEvent.click(await within(document.body).findByRole("menuitem", { name: "수정" }));
    await waitFor(() => expect(args.onEdit).toHaveBeenCalledWith("c-atlassian"));
  },
};
