import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { Row, Sheet } from "@/debug/specimen";
import { EmbedInsert } from "./embed-insert";
import { SAMPLE_URLS } from "./embed-fixtures";

/**
 * 임베드 넣기 — 슬래시 「임베드」의 주소 입력. 주소나 iframe 코드를 넣으면 알아본 서비스가 아래에 보인다.
 * 거부한 주소의 오류는 넣기를 누른 뒤에만 보이고, Enter로 넣고 Esc로 취소한다.
 */
const meta = {
  title: "L4 에디터/ED-EmbedInsert",
  component: EmbedInsert,
  args: {
    onInsert: fn(),
    onCancel: fn(),
  },
} satisfies Meta<typeof EmbedInsert>;

export default meta;
type Story = StoryObj<typeof meta>;

/** 빈 칸 — 아래 줄은 비어 있다 */
export const Empty: Story = {};

/** 알아본 서비스 — 이름을 바로 보인다 */
export const Recognised: Story = {
  args: { initialValue: SAMPLE_URLS.youtube },
};

/** 일반 웹 페이지 — 빈 화면이 날 수 있다는 안내 */
export const GenericWeb: Story = {
  args: { initialValue: "https://example.com/notes/page" },
};

/** iframe 코드를 붙여도 src만 알아본다 */
export const IframeCode: Story = {
  args: { initialValue: `<iframe width="560" src="${SAMPLE_URLS.vimeo}"></iframe>` },
};

/** 입력 중 — 유튜브 주소를 치면 알아본 서비스 줄이 바로 바뀐다 */
export const Typing: Story = {
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.type(c.getByRole("textbox"), "https://youtu.be/dQw4w9WgXcQ");
    expect(await c.findByText(/주소로 알아봤어요/)).toBeInTheDocument();
  },
};

/** 거부한 주소 — 넣기를 눌러야 오류가 보인다 */
export const Rejected: Story = {
  args: { initialValue: "http://example.com/insecure" },
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    await userEvent.click(c.getByRole("button", { name: "넣기" }));
    const alert = await c.findByText("이 주소는 넣을 수 없어요");
    expect(alert).toBeInTheDocument();
    expect(alert).toHaveAttribute("role", "alert");
    const input = c.getByRole("textbox");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-describedby", alert.id);
    expect(args.onInsert).not.toHaveBeenCalled();
    await userEvent.type(c.getByRole("textbox"), "s");
    await waitFor(() => expect(c.queryByText("이 주소는 넣을 수 없어요")).not.toBeInTheDocument());
  },
};

/** 상호작용 — 입력 후 Enter로 넣고, Esc로 취소한다 */
export const Interactive: Story = {
  render: (args) => (
    <Sheet title="입력 · 넣기">
      <Row name="Enter로 넣기">
        <EmbedInsert {...args} />
      </Row>
    </Sheet>
  ),
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    const input = c.getByRole("textbox");
    await userEvent.type(input, "https://youtu.be/dQw4w9WgXcQ{Enter}");
    expect(args.onInsert).toHaveBeenCalledWith({
      url: "https://youtu.be/dQw4w9WgXcQ",
      provider: "youtube",
    });
    await userEvent.type(input, "{Escape}");
    expect(args.onCancel).toHaveBeenCalledTimes(1);
  },
};
