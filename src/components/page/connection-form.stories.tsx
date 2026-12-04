import type { Meta, StoryObj } from "@storybook/react-vite";
import * as React from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { Row, Sheet } from "@/debug/specimen";
import type { ConnectionInput } from "@/lib/links/connections";
import { ConnectionForm, type ConnectionFormProps, type VerifyState } from "./connection-form";

const fns = () => ({
  onVerify: fn(),
  onSave: fn(),
  onCancel: fn(),
  onOpenHelp: fn(),
});

/**
 * PG-ConnectionForm — 연결 추가 · 수정 폼 (SET-08, external-links §5.2).
 * 「연결 확인」을 성공해야 「저장」이 켜진다. 토큰 칸은 password이고, 수정할 때 비우면 저장된 토큰을 그대로 쓴다.
 */
const meta = {
  title: "L5 페이지/PG-ConnectionForm",
  component: ConnectionForm,
  args: { kind: "atlassian", verify: { status: "idle" }, ...fns() },
} satisfies Meta<typeof ConnectionForm>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const GitHub: Story = {
  args: { kind: "github", verify: { status: "idle" } },
};

export const Edit: Story = {
  args: {
    mode: "edit",
    initial: { id: "c-atlassian", site: "https://acme.atlassian.net", email: "doyun@acme.dev" },
    verify: { status: "idle" },
  },
};

const form = (over: Partial<ConnectionFormProps>) => (
  <ConnectionForm kind="atlassian" verify={{ status: "idle" }} {...fns()} {...over} />
);

/** 확인 상태 × 시트 — 실패 이유는 칸 아래에 적는다 */
export const States: Story = {
  render: () => {
    const failed = (reason: Extract<VerifyState, { status: "failed" }>["reason"]): VerifyState => ({
      status: "failed",
      reason,
    });
    return (
      <Sheet title="PG-ConnectionForm · 상태">
        <Row name="idle">{form({})}</Row>
        <Row name="verifying">{form({ verify: { status: "verifying" } })}</Row>
        <Row name="verified">
          {form({ verify: { status: "verified", account: "doyun@acme.dev" } })}
        </Row>
        <Row name="failed: unauthorized">{form({ verify: failed("unauthorized") })}</Row>
        <Row name="failed: notFound">{form({ verify: failed("notFound") })}</Row>
        <Row name="failed: network">{form({ verify: failed("network") })}</Row>
        <Row name="github verified">
          {form({
            kind: "github",
            verify: { status: "verified", account: "doyun" },
          })}
        </Row>
      </Sheet>
    );
  },
};

/**
 * 확인 → 저장 흐름: 처음엔 저장이 꺼져 있다. 연결 확인이 성공하면 켜지고, 저장하면 입력이 넘어간다.
 * 확인 뒤 주소를 고치면 다시 꺼진다.
 */
function VerifyHarness(props: {
  onSave: (i: ConnectionInput) => void;
  onVerify: (i: ConnectionInput) => void;
}) {
  const [verify, setVerify] = React.useState<VerifyState>({ status: "idle" });
  return (
    <ConnectionForm
      kind="atlassian"
      verify={verify}
      onVerify={(input) => {
        props.onVerify(input);
        setVerify({ status: "verified", account: "doyun@acme.dev" });
      }}
      onSave={props.onSave}
      onCancel={fn()}
      onOpenHelp={fn()}
    />
  );
}

export const VerifyThenSave: Story = {
  args: { onVerify: fn(), onSave: fn() },
  render: (args) => (
    <VerifyHarness onSave={args.onSave ?? (() => {})} onVerify={args.onVerify ?? (() => {})} />
  ),
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    const save = c.getByRole("button", { name: "저장" });
    expect(save).toBeDisabled();

    await userEvent.type(c.getByLabelText("사이트 주소"), "https://acme.atlassian.net");
    await userEvent.type(c.getByLabelText("API 토큰"), "tok-123");
    expect(save).toBeDisabled();

    await userEvent.click(c.getByRole("button", { name: "연결 확인" }));
    await waitFor(() => expect(c.getByText("doyun@acme.dev 계정으로 확인했어요")).toBeTruthy());
    await waitFor(() => expect(save).toBeEnabled());
    expect(args.onVerify).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "atlassian",
        site: "https://acme.atlassian.net",
        token: "tok-123",
      }),
    );

    // 주소를 고치면 확인이 풀린다
    await userEvent.type(c.getByLabelText("사이트 주소"), "x");
    await waitFor(() => expect(save).toBeDisabled());

    await userEvent.click(c.getByRole("button", { name: "토큰 만드는 곳" }));
  },
};

/** 토큰 칸은 password다 */
export const TokenIsPassword: Story = {
  render: () => form({ kind: "github" }),
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    expect(c.getByLabelText("개인 액세스 토큰")).toHaveAttribute("type", "password");
  },
};
