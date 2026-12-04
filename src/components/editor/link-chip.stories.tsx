import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { Row, Sheet } from "@/debug/specimen";
import { LinkChip, type LinkChipProps } from "./link-chip";
import { minutesAgo, NOW, snapshots, urls } from "./link-fixtures";

/** 본문 한 줄처럼 — 칩이 글자 기준선에 맞는지 같이 본다 */
const Line = ({ children }: { children: React.ReactNode }) => (
  <p className="max-w-xl text-body text-primary">{children}</p>
);

/**
 * 외부 링크 멘션 칩 — Jira · Confluence · GitHub · 웹.
 * Tab으로 칩에 가서 Enter를 누르면 원본을 연다. 마우스를 올리면 전체 제목 · 상태 이유 · URL을 보인다.
 */
const meta = {
  title: "L4 에디터/ED-LinkChip",
  component: LinkChip,
  args: {
    url: urls.jira,
    snapshot: snapshots.jira,
    fetchedAt: minutesAgo(3),
    state: "resolved",
    now: NOW,
    onOpen: fn(),
  },
  render: (args) => (
    <Line>
      이번 주에는 <LinkChip {...args} /> 를 마무리하고 다음 작업으로 넘어가요.
    </Line>
  ),
} satisfies Meta<typeof LinkChip>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

const chip = (over: Partial<LinkChipProps>) => (
  <LinkChip
    url={urls.jira}
    snapshot={snapshots.jira}
    fetchedAt={minutesAgo(3)}
    state="resolved"
    now={NOW}
    {...over}
  />
);

/** 서비스별 — 아이콘은 항목 종류(스토리 · 버그 · 문서 · PR · 이슈 · 웹), 상태 색은 범주 */
export const Providers: Story = {
  render: () => (
    <Sheet title="ED-LinkChip · 서비스">
      <Row name="jira story">{chip({})}</Row>
      <Row name="jira bug">{chip({ url: urls.jiraBug, snapshot: snapshots.jiraBug })}</Row>
      <Row name="confluence">{chip({ url: urls.confluence, snapshot: snapshots.confluence })}</Row>
      <Row name="github pr">{chip({ url: urls.githubPr, snapshot: snapshots.githubPr })}</Row>
      <Row name="github issue">
        {chip({ url: urls.githubIssue, snapshot: snapshots.githubIssue })}
      </Row>
      <Row name="web">{chip({ url: urls.web, snapshot: snapshots.web })}</Row>
    </Sheet>
  ),
};

/** 상태 — 불러오는 중 · 최신 · 오프라인 · 연결 필요 · 권한 없음 · 없음 · 오류, 호버 · 선택 */
export const States: Story = {
  render: () => (
    <Sheet title="ED-LinkChip · 상태">
      <Row name="loading">{chip({ snapshot: null, fetchedAt: null, state: "loading" })}</Row>
      <Row name="resolved">{chip({})}</Row>
      <Row name="hover" force="hover">
        {chip({})}
      </Row>
      <Row name="selected">{chip({ selected: true })}</Row>
      <Row name="stale">{chip({ state: "stale", fetchedAt: minutesAgo(60 * 20) })}</Row>
      <Row name="unauthorized">{chip({ snapshot: null, state: "unauthorized" })}</Row>
      <Row name="forbidden">
        {chip({ url: urls.confluence, snapshot: null, state: "forbidden" })}
      </Row>
      <Row name="not-found">
        {chip({ url: urls.githubIssue, snapshot: null, state: "notFound" })}
      </Row>
      <Row name="error">{chip({ url: urls.web, snapshot: null, state: "error" })}</Row>
    </Sheet>
  ),
};

/** 긴 제목 — 줄 폭을 넘으면 말줄임 (전체 제목은 툴팁) */
export const LongTitle: Story = {
  args: {
    snapshot: {
      ...snapshots.jira,
      summary:
        "Confluence 페이지와 Jira 이슈 링크를 붙여 넣으면 칩·카드·일반 링크 중에서 고르는 메뉴를 띄우고 마지막 선택을 기억하기",
    },
  },
};

/** Enter로 열기 */
export const KeyboardOpen: Story = {
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    const button = await c.findByRole("button", { name: /NOTE-142/ });
    button.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(args.onOpen).toHaveBeenCalledTimes(1));
  },
};

/** 내용을 못 보이면 이유 전체를 설명(aria-describedby)으로 읽는다 — 보이는 글은 짧게 */
export const BlockedHasReason: Story = {
  args: { snapshot: null, state: "unauthorized" },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const button = await c.findByRole("button", { name: /NOTE-142/ });
    await expect(button).toHaveAccessibleDescription("Jira에 연결하면 내용을 볼 수 있어요");
  },
};
