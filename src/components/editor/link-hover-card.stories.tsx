import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { Row, Sheet } from "@/debug/specimen";
import { popoverSurface } from "@/components/ui/styles";
import { cn } from "@/lib/utils";
import { LinkDemo } from "./link-demo";
import { LinkChipWithPreview, LinkHoverCard } from "./link-hover-card";
import { minutesAgo, NOW, snapshots, urls } from "./link-fixtures";

const fns = () => ({
  onOpen: fn(),
  onRefresh: fn(),
  onConnect: fn(),
  onCopyLink: fn(),
  onShowAsCard: fn(),
  onShowAsLink: fn(),
  onRemove: fn(),
});

/** 팝오버 표면 안의 본문 (실제 OV-Popover 폭과 같다) */
const popoverBody = (over: Partial<Parameters<typeof LinkHoverCard>[0]>) => (
  <div className={cn(popoverSurface, "w-80 p-3")}>
    <LinkHoverCard
      url={urls.jira}
      snapshot={snapshots.jira}
      fetchedAt={minutesAgo(3)}
      state="resolved"
      now={NOW}
      {...fns()}
      {...over}
    />
  </div>
);

/**
 * ED-LinkHoverCard — 칩 미리보기 팝오버 (EDIT-39, external-links §3.1).
 * 칩을 누르거나 Enter로 열고, 마우스를 400ms 올리면 열린다. ⌘클릭·⌘Enter는 원본을 바로 연다.
 * 팝오버 본문은 카드와 같은 정보에 아래 줄 동작을 더한다.
 */
const meta = {
  title: "L4 에디터/ED-LinkHoverCard",
  component: LinkChipWithPreview,
  args: {
    url: urls.jira,
    snapshot: snapshots.jira,
    fetchedAt: minutesAgo(3),
    state: "resolved",
    now: NOW,
    ...fns(),
  },
} satisfies Meta<typeof LinkChipWithPreview>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: (args) => (
    <p className="text-ui">
      <LinkChipWithPreview {...args} />
    </p>
  ),
};

/** 본문 상태별 — 연결 필요는 「연결하기」, 오류는 「다시 시도」, 권한 없음·없음은 「원본 열기」만 */
export const Bodies: Story = {
  render: () => (
    <Sheet title="ED-LinkHoverCard · 본문">
      <Row name="resolved">{popoverBody({})}</Row>
      <Row name="stale">{popoverBody({ state: "stale", fetchedAt: minutesAgo(60 * 20) })}</Row>
      <Row name="loading">{popoverBody({ snapshot: null, fetchedAt: null, state: "loading" })}</Row>
      <Row name="refreshing">{popoverBody({ refreshing: true })}</Row>
      <Row name="unauthorized">{popoverBody({ snapshot: null, state: "unauthorized" })}</Row>
      <Row name="error">{popoverBody({ url: urls.web, snapshot: null, state: "error" })}</Row>
      <Row name="forbidden">
        {popoverBody({ url: urls.confluence, snapshot: null, state: "forbidden" })}
      </Row>
      <Row name="not-found">
        {popoverBody({ url: urls.githubIssue, snapshot: null, state: "notFound" })}
      </Row>
      <Row name="read-only">{popoverBody({ readOnly: true })}</Row>
      <Row name="github pr">
        {popoverBody({ url: urls.githubPr, snapshot: snapshots.githubPr })}
      </Row>
    </Sheet>
  ),
};

/** 칩 상태 × 시트 — 칩 자체는 같은 상태 규칙을 따른다 */
export const ChipStates: Story = {
  render: () => (
    <Sheet title="ED-LinkHoverCard · 칩 상태">
      <Row name="resolved">
        <p className="text-ui">
          <LinkChipWithPreview {...meta.args} />
        </p>
      </Row>
      <Row name="selected">
        <p className="text-ui">
          <LinkChipWithPreview {...meta.args} selected />
        </p>
      </Row>
      <Row name="unauthorized">
        <p className="text-ui">
          <LinkChipWithPreview {...meta.args} snapshot={null} state="unauthorized" />
        </p>
      </Row>
      <Row name="stale">
        <p className="text-ui">
          <LinkChipWithPreview {...meta.args} state="stale" fetchedAt={minutesAgo(60 * 20)} />
        </p>
      </Row>
      <Row name="error">
        <p className="text-ui">
          <LinkChipWithPreview {...meta.args} url={urls.web} snapshot={null} state="error" />
        </p>
      </Row>
    </Sheet>
  ),
};

/** Enter로 팝오버를 열고 Esc로 닫으면 포커스가 칩으로 돌아간다 */
export const KeyboardOpenClose: Story = {
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const chip = await c.findByRole("button", { name: /NOTE-142/ });
    chip.focus();
    await userEvent.keyboard("{Enter}");
    const pop = await within(document.body).findByRole("dialog", { name: "링크 미리보기" });
    within(pop).getByRole("button", { name: "원본 열기" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(within(document.body).queryByRole("dialog", { name: "링크 미리보기" })).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).toBe(chip));
  },
};

/** ⌘Enter는 팝오버 없이 원본 열기를 바로 부른다 */
export const ModifierOpensDirectly: Story = {
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    const chip = await c.findByRole("button", { name: /NOTE-142/ });
    chip.focus();
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(args.onOpen).toHaveBeenCalledWith({ modifier: true }));
    expect(within(document.body).queryByRole("dialog", { name: "링크 미리보기" })).toBeNull();
  },
};

/** 포커스만 주면 열리지 않는다 */
export const FocusDoesNotOpen: Story = {
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const chip = await c.findByRole("button", { name: /NOTE-142/ });
    chip.focus();
    await new Promise((r) => setTimeout(r, 50));
    expect(within(document.body).queryByRole("dialog", { name: "링크 미리보기" })).toBeNull();
  },
};

/** 흐름 시뮬레이션: 칩을 누르면 팝오버, 새로 고침(1초), 연결하기, 다시 시도, 표시 형태 바꾸기. 원본 열기는 URL만 보인다 */
export const Interactive: Story = {
  render: () => <LinkDemo initialForm="chip" />,
};

/** 본문 단독 — 키보드 포커스 확인용 (Tab으로 버튼을 옮긴다) */
export const BodyOnly: Story = {
  render: () => (
    <LinkHoverCard
      {...fns()}
      url={urls.jira}
      snapshot={snapshots.jira}
      state="resolved"
      now={NOW}
      fetchedAt={minutesAgo(3)}
    />
  ),
};
