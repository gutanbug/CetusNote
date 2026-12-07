import type { Meta, StoryObj } from "@storybook/react-vite";
import * as React from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { Row, Sheet } from "@/debug/specimen";
import type { EmbedProvider } from "@/lib/embeds/providers";
import { EmbedBlock, type EmbedBlockProps } from "./embed-block";
import { FRAME_SRC, LONG_TITLE, SAMPLE_URLS } from "./embed-fixtures";

const PROVIDERS = Object.keys(SAMPLE_URLS) as EmbedProvider[];

/** 블록 폭 — 본문 블록처럼 넓은 칸 */
const Frame = ({ children }: { children: React.ReactNode }) => (
  <div className="w-lg max-w-full">{children}</div>
);

const actions = () => ({
  onLoad: fn(),
  onOpen: fn(),
  onCopy: fn(),
  onReload: fn(),
  onResize: fn(),
  onConvertToCard: fn(),
  onConvertToLink: fn(),
  onRemove: fn(),
});

/**
 * 웹 임베드 블록 — 자리 표시 · 불러옴 · 선택됨 · 읽기 전용.
 * 「불러오기」를 누르기 전에는 외부에 접속하지 않는다. 스토리의 틀은 data: 견본이라 네트워크 요청이 없다.
 */
const meta = {
  title: "L4 에디터/ED-Embed",
  component: EmbedBlock,
  args: {
    url: SAMPLE_URLS.youtube,
    provider: "youtube",
    ...actions(),
  },
  render: (args) => (
    <Frame>
      <EmbedBlock {...args} />
    </Frame>
  ),
} satisfies Meta<typeof EmbedBlock>;

export default meta;
type Story = StoryObj<typeof meta>;

/** 자리 표시 — 서비스마다 종류 아이콘 · 제목(없으면 도메인) · 서비스 이름 · 「불러오기」 */
export const Placeholders: Story = {
  render: () => (
    <Sheet title="자리 표시">
      {PROVIDERS.map((provider) => (
        <Row key={provider} name={provider}>
          <Frame>
            <EmbedBlock url={SAMPLE_URLS[provider]} provider={provider} {...actions()} />
          </Frame>
        </Row>
      ))}
    </Sheet>
  ),
};

/** 불러옴 — 틀 + 아래 한 줄(서비스 · 주소 · 원본 열기). 웹은 빈 화면 안내를 더 보인다 */
export const Loaded: Story = {
  render: () => (
    <Sheet title="불러옴">
      {PROVIDERS.map((provider) => (
        <Row key={provider} name={provider}>
          <Frame>
            <EmbedBlock
              url={SAMPLE_URLS[provider]}
              provider={provider}
              loaded
              embedUrl={FRAME_SRC}
              size={
                provider === "maps"
                  ? { ratio: "4/3" }
                  : provider === "spotify"
                    ? { height: "sm" }
                    : undefined
              }
              {...actions()}
            />
          </Frame>
        </Row>
      ))}
    </Sheet>
  ),
};

/** 사용자가 끈 높이 — 틀의 높이가 서비스 기본값 대신 쓰인다 */
export const CustomHeight: Story = {
  args: {
    provider: "vimeo",
    url: SAMPLE_URLS.vimeo,
    loaded: true,
    embedUrl: FRAME_SRC,
    height: 240,
  },
};

/** 선택됨 — 테두리 강조와 아래 가장자리 높이 손잡이 */
export const Selected: Story = {
  args: { loaded: true, embedUrl: FRAME_SRC, selected: true, height: 384 },
};

/** 읽기 전용 — 「불러오기」 없이 자리 표시만 (인쇄 · 버전 기록) */
export const ReadOnly: Story = {
  args: {
    readOnly: true,
    loaded: true,
    embedUrl: FRAME_SRC,
    provider: "google",
    url: SAMPLE_URLS.google,
  },
};

/** 긴 제목은 한 줄로 줄인다 */
export const LongTitle: Story = {
  args: { provider: "web", url: SAMPLE_URLS.web, title: LONG_TITLE },
};

/** 상호작용 — 「불러오기」 → 틀 확인, ⋯ › 크기 › 크게, 손잡이에서 ↓ 키 */
export const Interactive: Story = {
  args: { provider: "youtube", url: SAMPLE_URLS.youtube, title: "데모 영상" },
  render: (args) => <Stateful {...args} />,
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    await userEvent.click(await c.findByRole("button", { name: "불러오기" }));
    expect(args.onLoad).toHaveBeenCalledTimes(1);

    const frame = await waitFor(() => {
      const found = canvasElement.querySelector("iframe");
      if (!found) throw new Error("iframe not rendered yet");
      return found;
    });
    expect(frame).toHaveAttribute(
      "sandbox",
      "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-presentation",
    );
    expect(frame).toHaveAttribute("loading", "lazy");
    expect(frame).toHaveAttribute("referrerpolicy", "strict-origin-when-cross-origin");

    await userEvent.click(c.getByRole("button", { name: "임베드 메뉴" }));
    const body = within(document.body);
    const sizeTrigger = await body.findByRole("menuitem", { name: "크기" });
    sizeTrigger.focus();
    await userEvent.keyboard("{ArrowRight}");
    await userEvent.click(await body.findByRole("menuitem", { name: "크게" }));
    await waitFor(() => expect(args.onResize).toHaveBeenLastCalledWith(560));

    const handle = await c.findByRole("separator", { name: "임베드 높이" });
    expect(handle).toHaveAttribute("aria-valuenow", "560");
    handle.focus();
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(args.onResize).toHaveBeenLastCalledWith(592));
  },
};

/** 좁은 칸(320px) — 200자 제목은 한 줄로 줄어든다 (자리 표시) */
export const NarrowTitle: Story = {
  args: { provider: "web", url: SAMPLE_URLS.web, title: "가".repeat(200) },
  render: (args) => (
    <div className="w-80">
      <EmbedBlock {...args} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const title = await waitFor(() => {
      const el = canvasElement.querySelector<HTMLElement>("figure .text-ui.truncate");
      if (!el) throw new Error("no title");
      return el;
    });
    expect(title.textContent?.length ?? 0).toBeGreaterThanOrEqual(200);
    expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);
    expect(getComputedStyle(title).textOverflow).toBe("ellipsis");
    expect(getComputedStyle(title).whiteSpace).toBe("nowrap");
  },
};

/** 좁은 칸(320px) 불러옴 — 아래 줄과 안내 문단이 두 줄을 넘지 않는다 */
export const NarrowFooter: Story = {
  args: {
    provider: "web",
    url: SAMPLE_URLS.web,
    title: "가".repeat(200),
    loaded: true,
    embedUrl: FRAME_SRC,
  },
  render: (args) => (
    <div className="w-80">
      <EmbedBlock {...args} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const footer = await waitFor(() => {
      const el = canvasElement.querySelector<HTMLElement>("figure div.py-2.pr-12");
      if (!el) throw new Error("no footer");
      return el;
    });
    const lineHeight = parseFloat(getComputedStyle(footer).lineHeight);
    const footerLines = (footer.getBoundingClientRect().height - 16) / lineHeight;
    expect(footerLines).toBeLessThanOrEqual(2);
    const hint = canvasElement.querySelector<HTMLElement>("figure p.pb-2");
    if (hint) {
      const hintLines =
        (hint.getBoundingClientRect().height - 8) / parseFloat(getComputedStyle(hint).lineHeight);
      expect(hintLines).toBeLessThanOrEqual(2);
    }
  },
};

/** 키보드 — 불러오기 → ⋯ 순서, ⋯은 Enter로 열고 Esc로 닫으며 초점이 돌아온다, 손잡이는 최소·최대에서 멈춘다 */
export const Keyboard: Story = {
  args: { provider: "youtube", url: SAMPLE_URLS.youtube, title: "데모 영상" },
  render: (args) => <Stateful {...args} />,
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    const body = within(document.body);

    // 자리 표시: 불러오기 다음 Tab은 ⋯ (원본 열기는 ⋯ 메뉴 안에 있다)
    (await c.findByRole("button", { name: "불러오기" })).focus();
    await userEvent.tab();
    const menuTrigger = c.getByRole("button", { name: "임베드 메뉴" });
    expect(menuTrigger).toHaveFocus();

    // Enter로 열고 Esc로 닫으면 초점은 ⋯로 돌아온다
    await userEvent.keyboard("{Enter}");
    await body.findByRole("menu");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("menu")).not.toBeInTheDocument());
    expect(menuTrigger).toHaveFocus();

    // 불러옴 상태: 원본 열기 다음 Tab은 ⋯
    await userEvent.click(c.getByRole("button", { name: "불러오기" }));
    const openOriginal = await c.findByRole("button", { name: "원본 열기" });
    openOriginal.focus();
    await userEvent.tab();
    expect(c.getByRole("button", { name: "임베드 메뉴" })).toHaveFocus();

    // 손잡이: 최대(1200)와 최소(160)에서 멈춘다
    const handle = await c.findByRole("separator", { name: "임베드 높이" });
    handle.focus();
    for (let i = 0; i < 60; i += 1) await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(handle).toHaveAttribute("aria-valuenow", "1200"));
    expect(args.onResize).toHaveBeenLastCalledWith(1200);
    for (let i = 0; i < 60; i += 1) await userEvent.keyboard("{ArrowUp}");
    await waitFor(() => expect(handle).toHaveAttribute("aria-valuenow", "160"));
    expect(args.onResize).toHaveBeenLastCalledWith(160);
    expect(handle).toHaveAttribute("aria-valuetext", "160픽셀");

    // End·Home: 최대·최소로 바로 간다
    await userEvent.keyboard("{End}");
    await waitFor(() => expect(handle).toHaveAttribute("aria-valuenow", "1200"));
    expect(handle).toHaveAttribute("aria-valuetext", "1200픽셀");
    await userEvent.keyboard("{Home}");
    await waitFor(() => expect(handle).toHaveAttribute("aria-valuenow", "160"));
    expect(args.onResize).toHaveBeenLastCalledWith(160);
  },
};

/** 손잡이 · 메뉴 상태를 기억하는 견본 래퍼 (블록은 순수 UI라 여기서 상태를 든다) */
function Stateful(args: EmbedBlockProps) {
  const [loaded, setLoaded] = React.useState(false);
  const [height, setHeight] = React.useState<number | null>(null);
  return (
    <Frame>
      <EmbedBlock
        {...args}
        loaded={loaded}
        height={height}
        embedUrl={FRAME_SRC}
        selected
        onLoad={() => {
          setLoaded(true);
          args.onLoad?.();
        }}
        onResize={(next) => {
          setHeight(next);
          args.onResize?.(next);
        }}
      />
    </Frame>
  );
}
