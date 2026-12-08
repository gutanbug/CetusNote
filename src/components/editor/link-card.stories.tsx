import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { Row, Sheet } from "@/debug/specimen";
import { LinkCard, type LinkCardProps } from "./link-card";
import { minutesAgo, NOW, snapshots, urls } from "./link-fixtures";
import { LinkDemo } from "./link-demo";

/** 카드 폭 — 본문 블록처럼 넓은 칸 */
const Frame = ({ children }: { children: React.ReactNode }) => (
  <div className="w-lg max-w-full">{children}</div>
);

const actions = () => ({
  onOpen: fn(),
  onRefresh: fn(),
  onConnect: fn(),
  onCopyLink: fn(),
  onShowAsChip: fn(),
  onShowAsLink: fn(),
  onRemove: fn(),
});

/**
 * 외부 링크 미리보기 카드 — Jira · Confluence · GitHub · 웹.
 * Tab으로 카드 본문에 들어가 Enter를 누르면 원본을 열고, 새로 고침·⋯ 메뉴(또는 Shift+F10)로 나머지 동작을 쓴다.
 */
const meta = {
  title: "L4 에디터/ED-LinkCard",
  component: LinkCard,
  args: {
    url: urls.jira,
    snapshot: snapshots.jira,
    fetchedAt: minutesAgo(3),
    state: "resolved",
    now: NOW,
    ...actions(),
  },
  decorators: [
    (Story) => (
      <Frame>
        <Story />
      </Frame>
    ),
  ],
} satisfies Meta<typeof LinkCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

const card = (over: Partial<LinkCardProps>) => (
  <Frame>
    <LinkCard
      url={urls.jira}
      snapshot={snapshots.jira}
      fetchedAt={minutesAgo(3)}
      state="resolved"
      now={NOW}
      {...actions()}
      {...over}
    />
  </Frame>
);

/** 서비스별 — Jira는 키·상태·담당자·우선순위, Confluence는 스페이스·작성자·요약, GitHub는 번호·상태·저장소, 웹은 사이트·설명 */
export const Providers: Story = {
  render: () => (
    <Sheet title="ED-LinkCard · 서비스">
      <Row name="jira story">{card({})}</Row>
      <Row name="jira bug">{card({ url: urls.jiraBug, snapshot: snapshots.jiraBug })}</Row>
      <Row name="confluence">{card({ url: urls.confluence, snapshot: snapshots.confluence })}</Row>
      <Row name="github pr">{card({ url: urls.githubPr, snapshot: snapshots.githubPr })}</Row>
      <Row name="github issue">
        {card({ url: urls.githubIssue, snapshot: snapshots.githubIssue })}
      </Row>
      <Row name="web">{card({ url: urls.web, snapshot: snapshots.web })}</Row>
    </Sheet>
  ),
};

/** 상태 × 시트 */
export const States: Story = {
  render: () => (
    <Sheet title="ED-LinkCard · 상태">
      <Row name="loading">{card({ snapshot: null, fetchedAt: null, state: "loading" })}</Row>
      <Row name="resolved">{card({})}</Row>
      <Row name="hover" force="hover">
        {card({})}
      </Row>
      <Row name="selected">{card({ selected: true })}</Row>
      <Row name="refreshing">{card({ refreshing: true })}</Row>
      <Row name="stale">{card({ state: "stale", fetchedAt: minutesAgo(60 * 20) })}</Row>
      <Row name="unauthorized">{card({ snapshot: null, state: "unauthorized" })}</Row>
      <Row name="forbidden">
        {card({ url: urls.confluence, snapshot: null, state: "forbidden" })}
      </Row>
      <Row name="not-found">
        {card({ url: urls.githubIssue, snapshot: null, state: "notFound" })}
      </Row>
      <Row name="error">{card({ url: urls.web, snapshot: null, state: "error" })}</Row>
      <Row name="read-only">{card({ editable: false })}</Row>
    </Sheet>
  ),
};

/** Enter로 원본 열기 */
export const KeyboardOpen: Story = {
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    const open = await c.findByRole("button", { name: /NOTE-142/ });
    open.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(args.onOpen).toHaveBeenCalledTimes(1));
  },
};

/** Jira 카드: 본문 클릭은 읽기 창(onRead), ⌘클릭은 원본(onOpen) */
export const ReadOrOpen: Story = {
  args: { onRead: fn() },
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    const card = await c.findByRole("button", { name: /NOTE-142/ });
    await userEvent.click(card);
    await expect(args.onRead).toHaveBeenCalledTimes(1);
    await expect(args.onOpen).not.toHaveBeenCalled();
    // user-event는 클릭에 ⌘ 상태를 싣지 않으므로 metaKey를 단 클릭을 직접 보낸다
    card.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }));
    await expect(args.onOpen).toHaveBeenCalledTimes(1);
    await expect(args.onRead).toHaveBeenCalledTimes(1);
  },
};

/** 연결 필요: 「연결하기」로 설정을 연다 */
export const ConnectAction: Story = {
  args: { snapshot: null, state: "unauthorized" },
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    await userEvent.click(await c.findByRole("button", { name: "연결하기" }));
    await expect(args.onConnect).toHaveBeenCalledTimes(1);
  },
};

/** ⋯ 메뉴: Enter로 열고 「칩으로 보기」를 고른다 */
export const MenuKeyboard: Story = {
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    const trigger = await c.findByRole("button", { name: "링크 메뉴" });
    trigger.focus();
    await userEvent.keyboard("{Enter}");
    const menu = await within(document.body).findByRole("menu");
    await userEvent.click(within(menu).getByRole("menuitem", { name: "칩으로 보기" }));
    await expect(args.onShowAsChip).toHaveBeenCalledTimes(1);
  },
};

/** 흐름 시뮬레이션: 새로 고침(1초 뒤 「방금 가져옴」), 연결하기, 다시 시도, 칩·카드·링크 바꾸기. 원본 열기는 URL을 보여 준다 */
export const Interactive: Story = {
  render: () => <LinkDemo initialForm="card" />,
};
