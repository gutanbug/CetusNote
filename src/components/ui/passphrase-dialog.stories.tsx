import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { PassphraseDialog } from "./passphrase-dialog";

/** 암호 정하기 · 입력 · 바꾸기 대화상자 (SY-PassphraseDialog). 검사는 validatePassphrase, 경고 체크는 set에서만 */
const meta = {
  title: "L2 오버레이/SY-PassphraseDialog",
  component: PassphraseDialog,
  args: {
    variant: "set",
    open: true,
    onSubmit: fn(),
    onCancel: fn(),
  },
  parameters: { debug: { isolate: true } },
} satisfies Meta<typeof PassphraseDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Set: Story = {};
export const Unlock: Story = { args: { variant: "unlock" } };
export const UnlockWrong: Story = {
  args: { variant: "unlock", error: "암호가 맞지 않아요" },
};
export const Change: Story = { args: { variant: "change" } };
export const Busy: Story = { args: { variant: "set", busy: true } };

/** 정하기: 짧은 암호 → 불일치 → 통과 후 체크 · Enter로 제출 (체크 전에는 Enter가 제출하지 않는다) */
export const SetKeyboard: Story = {
  play: async ({ args }) => {
    const dialog = within(document.body);
    const pass = dialog.getByLabelText("암호", { exact: true });
    await waitFor(() => expect(document.activeElement).toBe(pass));
    await userEvent.type(pass, "short");
    expect(dialog.getByText("암호는 10자 이상이어야 해요")).toBeTruthy();
    await userEvent.clear(pass);
    await userEvent.type(pass, "passphrase1");
    const confirm = dialog.getByLabelText("암호 확인");
    await userEvent.type(confirm, "passphrase2");
    expect(dialog.getByText("암호가 서로 달라요")).toBeTruthy();
    await userEvent.clear(confirm);
    await userEvent.type(confirm, "passphrase1");
    await userEvent.keyboard("{Enter}");
    expect(args.onSubmit).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("checkbox", { name: "이해했어요" }));
    await userEvent.click(confirm);
    await userEvent.keyboard("{Enter}");
    expect(args.onSubmit).toHaveBeenCalledWith("passphrase1");
  },
};

/** Esc로 닫으면 onCancel이 불리고 제출은 없다 */
export const EscCancels: Story = {
  play: async ({ args }) => {
    await userEvent.keyboard("{Escape}");
    expect(args.onCancel).toHaveBeenCalled();
    expect(args.onSubmit).not.toHaveBeenCalled();
  },
};
