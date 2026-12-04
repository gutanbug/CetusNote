import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { Row, Sheet } from "@/debug/specimen";
import { popoverSurface } from "@/components/ui/styles";
import { cn } from "@/lib/utils";
import { LinkInsertForm, type LinkInsertFormProps } from "./link-insert-popover";

const form = (over: Partial<LinkInsertFormProps>) => (
  <div className={cn(popoverSurface, "w-fit p-3")}>
    <LinkInsertForm onInsert={fn()} onCancel={fn()} {...over} />
  </div>
);

/**
 * ED-LinkInsert — 슬래시 「외부 링크」의 URL 입력 팝오버 내용 (EDIT-40, external-links §2.2).
 * 빈 줄이면 카드가 기본, 아니면 칩이 기본이다. URL이 아니면 「주소를 확인해 주세요」를 보이고 닫지 않는다.
 */
const meta = {
  title: "L4 에디터/ED-LinkInsert",
  component: LinkInsertForm,
  args: { onInsert: fn(), onCancel: fn() },
} satisfies Meta<typeof LinkInsertForm>;
export default meta;
type Story = StoryObj<typeof meta>;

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
