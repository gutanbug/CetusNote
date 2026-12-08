import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { Row, Sheet } from "@/debug/specimen";
import { popoverSurface } from "@/components/ui/styles";
import type { LinkSearchItem, LinkSearchResult, LinkSearchSource } from "@/lib/links/search";
import { cn } from "@/lib/utils";
import { LinkInsertForm, type LinkInsertFormProps } from "./link-insert-popover";
import { searchItems, snapshots, urls } from "./link-fixtures";

const form = (over: Partial<LinkInsertFormProps>) => (
  <div className={cn(popoverSurface, "w-fit p-3")}>
    <LinkInsertForm onInsert={fn()} onCancel={fn()} {...over} />
  </div>
);

const ok = (items: LinkSearchItem[]): LinkSearchResult => ({ ok: true, items });
/** 검색 요청이 돌려줄 결과를 고정한다 */
const stub = (result: LinkSearchResult) => fn(async () => result);

/** 견본 검색: 검색어가 제목 · 키에 들어 있는 항목만 남긴다. 빈 검색어는 「내 항목」(전체) */
const fakeSearch = async (source: LinkSearchSource, query: string): Promise<LinkSearchResult> => {
  await new Promise((r) => setTimeout(r, 400));
  const q = query.trim().toLowerCase();
  const items = searchItems[source].filter((item) => {
    const s = item.snapshot;
    const text =
      s.provider === "jira"
        ? `${s.key} ${s.summary}`
        : s.provider === "github"
          ? `${s.repo}#${s.number} ${s.title}`
          : s.provider === "confluence"
            ? `${s.title} ${s.space ?? ""}`
            : "";
    return !q || text.toLowerCase().includes(q);
  });
  return ok(items);
};

/**
 * ED-LinkInsert — 슬래시 「외부 링크」의 팝오버 내용 (EDIT-40 · EDIT-41, external-links §2.2 · §2.4).
 * 「주소」 탭은 주소를 붙여 넣는 길, 「Jira」「GitHub」 탭은 주소를 몰라도 찾아서 넣는 길이다.
 * 빈 칸이면 카드가 기본, 아니면 칩이 기본이다. 주소가 아니면 「주소를 확인해 주세요」를 보이고 닫지 않는다.
 */
const meta = {
  title: "L4 에디터/ED-LinkInsert",
  component: LinkInsertForm,
  args: { onInsert: fn(), onCancel: fn() },
} satisfies Meta<typeof LinkInsertForm>;
export default meta;
type Story = StoryObj<typeof meta>;

const bothConnected = [
  { source: "jira" as const, connected: true },
  { source: "github" as const, connected: true },
];

export const Default: Story = {
  render: (args) => form(args),
};

export const States: Story = {
  render: () => (
    <Sheet title="ED-LinkInsert · 상태">
      <Row name="empty (카드 기본)">{form({ defaultForm: "card" })}</Row>
      <Row name="url 입력됨 (칩 기본)">
        {form({ initialUrl: "https://acme.atlassian.net/browse/NOTE-142", defaultForm: "chip" })}
      </Row>
      <Row name="invalid 입력">{form({ initialUrl: "그냥 글자" })}</Row>
    </Sheet>
  ),
};

/** 잘못된 주소는 넣지 않고 안내만 보인다. 고쳐서 Enter하면 선택한 형태로 넣는다 */
export const ValidateThenInsert: Story = {
  args: { onInsert: fn(), onCancel: fn() },
  render: (args) => form(args),
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    const input = await c.findByRole("textbox");
    await userEvent.type(input, "그냥 글자{Enter}");
    await waitFor(() => expect(c.getByRole("alert")).toHaveTextContent("주소를 확인해 주세요"));
    expect(args.onInsert).not.toHaveBeenCalled();

    await userEvent.clear(input);
    await userEvent.type(input, "https://github.com/cetus/cetus-note/pull/318{Enter}");
    await waitFor(() =>
      expect(args.onInsert).toHaveBeenCalledWith(
        "https://github.com/cetus/cetus-note/pull/318",
        "card",
      ),
    );
  },
};

/** 검색 탭 — 처음 탭이 Jira이고, 연결이 되어 있으면 빈 검색어가 「내 항목」을 보인다 */
export const JiraResults: Story = {
  args: {
    sources: bothConnected,
    defaultTab: "jira",
    onSearch: stub(ok(searchItems.jira)),
  },
  render: (args) => form(args),
};

export const JiraMyItems: Story = {
  args: {
    sources: bothConnected,
    defaultTab: "jira",
    onSearch: stub(ok(searchItems.jira.slice(0, 2))),
  },
  render: (args) => form(args),
};

export const Loading: Story = {
  args: {
    sources: bothConnected,
    defaultTab: "jira",
    onSearch: fn(() => new Promise<LinkSearchResult>(() => {})),
  },
  render: (args) => form(args),
};

export const NoResults: Story = {
  args: {
    sources: bothConnected,
    defaultTab: "jira",
    onSearch: stub(ok([])),
  },
  render: (args) => form(args),
};

export const InvalidQuery: Story = {
  args: {
    sources: bothConnected,
    defaultTab: "jira",
    onSearch: stub({ ok: false, reason: "invalid" }),
  },
  render: (args) => form(args),
};

/** 연결이 없으면 검색하지 않고 「연결하기」를 보인다 */
export const NotConnected: Story = {
  args: {
    sources: [{ source: "jira", connected: false }],
    defaultTab: "jira",
    onSearch: fn(async () => ok([])),
    onConnect: fn(),
  },
  render: (args) => form(args),
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    await userEvent.click(await c.findByRole("button", { name: "연결하기" }));
    expect(args.onConnect).toHaveBeenCalledWith("jira");
    expect(args.onSearch).not.toHaveBeenCalled();
  },
};

export const GithubResults: Story = {
  args: {
    sources: bothConnected,
    defaultTab: "github",
    onSearch: stub(ok(searchItems.github)),
  },
  render: (args) => form(args),
};

/** 탭을 고르고 입력 → 결과 → ↓ → Enter로 넣는다. 넣은 항목의 주소·형태·스냅숏이 넘어가야 한다 */
export const Interactive: Story = {
  args: {
    sources: bothConnected,
    defaultTab: "url",
    onSearch: fn(fakeSearch),
  },
  render: (args) => form(args),
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    await userEvent.click(await c.findByRole("tab", { name: "Jira" }));
    const input = await c.findByRole("combobox");
    await userEvent.type(input, "NOTE");
    await waitFor(() => expect(c.getByRole("listbox")).not.toHaveAttribute("aria-busy"));
    await c.findByRole("option", { name: /NOTE-151/ });
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(args.onInsert).toHaveBeenCalledWith(urls.jiraBug, "card", snapshots.jiraBug),
    );
  },
};

/** 새 검색이 아직 끝나지 않은 동안 Enter·「넣기」는 오래된 결과를 넣지 않는다. 두 번째 검색은 직접 풀어 준다 */
const lateGate = (() => {
  let open: () => void = () => {};
  let calls = 0;
  const search = fn(async (source: LinkSearchSource, query: string): Promise<LinkSearchResult> => {
    calls += 1;
    if (calls === 1) return ok(searchItems[source]);
    await new Promise<void>((resolve) => {
      open = resolve;
    });
    return fakeSearch(source, query);
  });
  return { search, release: () => open() };
})();

export const StaleResultEnter: Story = {
  args: {
    sources: bothConnected,
    defaultTab: "jira",
    onSearch: lateGate.search,
  },
  render: (args) => form(args),
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    const input = await c.findByRole("combobox");
    await userEvent.type(input, "NOTE");
    await waitFor(() => expect(args.onSearch).toHaveBeenCalledTimes(2));
    // 「NOTE」 결과가 오기 전에 Enter: 이전 목록의 항목은 들어가면 안 된다
    await userEvent.keyboard("{Enter}");
    expect(args.onInsert).not.toHaveBeenCalled();
    expect(c.getByRole("button", { name: "넣기" })).toBeDisabled();
    lateGate.release();
    await waitFor(() => expect(c.getByRole("listbox")).not.toHaveAttribute("aria-busy"));
    await c.findByRole("option", { name: /NOTE-151/ });
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(args.onInsert).toHaveBeenCalledWith(urls.jiraBug, "card", snapshots.jiraBug),
    );
  },
};

const confluenceConnected = [
  { source: "jira" as const, connected: true },
  { source: "confluence" as const, connected: true },
  { source: "github" as const, connected: true },
];

/** Confluence 탭은 내용을 기본 형태로 고른다. 첫 결과에서 Enter로 넣으면 주소·내용·스냅숏이 넘어간다 */
export const ConfluenceResults: Story = {
  args: {
    sources: confluenceConnected,
    defaultTab: "confluence",
    onSearch: stub(ok(searchItems.confluence)),
  },
  render: (args) => form(args),
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    await c.findByRole("option", { name: /릴리스 체크리스트/ });
    await waitFor(() => expect(c.getByRole("listbox")).not.toHaveAttribute("aria-busy"));
    await userEvent.keyboard("{Enter}");
    expect(args.onInsert).toHaveBeenCalledWith(urls.confluence, "content", snapshots.confluence);
  },
};

/** 주소 탭에 Confluence 주소를 붙여 넣으면 내용을 고를 수 있다 */
export const ConfluenceUrl: Story = {
  args: {
    sources: confluenceConnected,
    defaultTab: "url",
    defaultForm: "content",
    onSearch: fn(fakeSearch),
  },
  render: (args) => form(args),
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    await userEvent.type(c.getByRole("textbox"), `${urls.confluence}{Enter}`);
    expect(args.onInsert).toHaveBeenCalledWith(urls.confluence, "content");
  },
};

/** 블록을 넣을 수 없는 자리(표 셀 등)에서는 내용 형태가 보이지 않는다 */
export const ConfluenceNoBlocks: Story = {
  args: {
    sources: confluenceConnected,
    defaultTab: "confluence",
    allowBlocks: false,
    onSearch: stub(ok(searchItems.confluence)),
  },
  render: (args) => form(args),
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await c.findByRole("option", { name: /릴리스 체크리스트/ });
    expect(c.queryByText("내용")).toBeNull();
  },
};

export const ConfluenceNotConnected: Story = {
  args: {
    sources: [{ source: "confluence", connected: false }],
    defaultTab: "confluence",
    onSearch: fn(async () => ok([])),
    onConnect: fn(),
  },
  render: (args) => form(args),
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    await userEvent.click(await c.findByRole("button", { name: "연결하기" }));
    expect(args.onConnect).toHaveBeenCalledWith("confluence");
    expect(args.onSearch).not.toHaveBeenCalled();
  },
};
