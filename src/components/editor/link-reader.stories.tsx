import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { NOW, snapshots, urls } from "./link-fixtures";
import { LinkReader, type LinkReaderProps } from "./link-reader";

/** 대화상자 칸 — 실제 화면과 같은 scrollable 대화상자 안에 올린다 */
const Frame = (args: LinkReaderProps) => (
  <Dialog open>
    <DialogContent size="xl" scrollable>
      <LinkReader {...args} />
    </DialogContent>
  </Dialog>
);

const actions = () => ({
  onOpen: fn(),
  onRetry: fn(),
  onConnect: fn(),
  onCopyLink: fn(),
  onImport: fn(),
});

/** 본문 견본 (실제 화면은 읽기 전용 NoteEditor를 넘긴다) */
const sampleBody = (
  <div className="grid gap-3 text-ui text-primary">
    <p>
      칩과 카드를 같은 주소에서 만들고, 표시 형태는 나중에 바꿀 수 있어요. 본문 안의 링크는 읽기
      창에서 바로 확인할 수 있어요.
    </p>
    <ul className="grid list-disc gap-1 pl-5">
      <li>칩: 문장 안에 한 줄로 들어가요</li>
      <li>카드: 블록으로 들어가고 상태와 담당자가 보여요</li>
    </ul>
  </div>
);

const sampleComments = [
  {
    id: "c1",
    author: "김도윤",
    created: new Date(NOW.getTime() - 40 * 60_000).toISOString(),
    body: <p className="text-ui text-primary">팝오버에서 바로 여는 흐름이 좋아 보여요.</p>,
  },
  {
    id: "c2",
    author: "박서연",
    created: new Date(NOW.getTime() - 3 * 24 * 60 * 60_000).toISOString(),
    body: <p className="text-ui text-primary">⌘클릭으로는 원본을 그대로 열 수 있게 해 주세요.</p>,
  },
];

const meta = {
  title: "L4 에디터/ED-LinkReader",
  component: LinkReader,
  render: Frame,
  // 대화상자 견본은 Debug 화면에서 따로 띄운다 (registry.test: 모달 견본 격리)
  parameters: { debug: { isolate: true } },
  args: {
    url: urls.jira,
    snapshot: snapshots.jira,
    status: "ready",
    body: sampleBody,
    comments: sampleComments,
    now: NOW,
    ...actions(),
  },
} satisfies Meta<typeof LinkReader>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Jira 항목을 대화상자에서 읽는다. 본문과 댓글을 그대로 보고, 「노트로 가져오기」로 본문을 노트에 넣는다.
 * 화면(link-reader-dialog)에서는 열릴 때 아래 동작 줄의 첫 버튼이 포커스를 받는다. Esc는 대화상자를 닫는다.
 */
export const JiraReady: Story = {
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole("button", { name: "원본 열기" }));
    await expect(args.onOpen).toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "노트로 가져오기" }));
    await expect(args.onImport).toHaveBeenCalled();
  },
};

export const ConfluenceNoImport: Story = {
  args: {
    url: urls.confluence,
    snapshot: snapshots.confluence,
    comments: undefined,
    onImport: undefined,
  },
};

export const Loading: Story = {
  args: { snapshot: null, status: "loading", body: undefined, comments: undefined },
};

export const Unauthorized: Story = {
  args: {
    snapshot: null,
    status: "failed",
    reason: "unauthorized",
    body: undefined,
    comments: undefined,
    onImport: undefined,
  },
};

export const NetworkError: Story = {
  args: {
    snapshot: snapshots.jira,
    status: "failed",
    reason: "network",
    body: undefined,
    comments: undefined,
    onImport: undefined,
  },
};

export const Forbidden: Story = {
  args: {
    url: urls.confluence,
    snapshot: null,
    status: "failed",
    reason: "forbidden",
    body: undefined,
    comments: undefined,
    onImport: undefined,
  },
};

export const EmptyBody: Story = {
  args: { status: "ready", empty: true, body: undefined, comments: undefined },
};

export const NotFound: Story = {
  args: {
    snapshot: null,
    status: "failed",
    reason: "notFound",
    body: undefined,
    comments: undefined,
    onImport: undefined,
  },
};

/** 긴 제목은 자르지 않는다 · 댓글이 많아도 동작 줄은 아래에 붙어 있다 */
export const LongContent: Story = {
  args: {
    snapshot: {
      ...snapshots.jira,
      title:
        "외부 링크 읽기 창에서 아주 긴 제목이 두 줄을 넘어도 잘리지 않고 끝까지 보여야 하며 동작 줄은 스크롤과 상관없이 아래에 붙어 있어야 한다",
    } as LinkReaderProps["snapshot"],
    comments: Array.from({ length: 12 }, (_, i) => ({
      id: `long-${i}`,
      author: i % 2 ? "김도윤" : "박서연",
      created: new Date(NOW.getTime() - (i + 1) * 60 * 60_000).toISOString(),
      body: <p className="text-ui text-primary">긴 스레드의 {i + 1}번째 댓글이에요.</p>,
    })),
  },
  play: async ({ canvasElement }) => {
    const body = canvasElement.ownerDocument.body;
    const actions = body.querySelector<HTMLElement>('[data-slot="link-reader-actions"]')!;
    const dialog = body.querySelector<HTMLElement>('[data-slot="dialog-content"]')!;
    // 동작 줄이 대화상자 안쪽 아래에 보인다 (스크롤 전에도)
    await expect(actions.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      dialog.getBoundingClientRect().bottom + 1,
    );
  },
};
