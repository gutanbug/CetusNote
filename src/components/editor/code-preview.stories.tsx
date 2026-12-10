import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { getEditor } from "@/debug/editor-test";
import { EditorSpecimen } from "@/debug/editor-specimen";

type View = "code" | "split" | "preview";
const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const block = (language: string, view: View, text: string) =>
  `<pre data-view="${view}"><code class="language-${language}">${escapeHtml(text)}</code></pre>`;

// i18n-ignore — 그림 블록 예시 글자 (사용자가 쓰는 말투의 샘플)
const FLOW = `flowchart LR
  A[메모 작성] --> B{저장할까요?}
  B -- 예 --> C[워크스페이스에 저장]
  B -- 아니오 --> A`;
// i18n-ignore — 그림 블록 예시 글자
const SEQUENCE = `sequenceDiagram
  participant 앱
  participant 저장소
  앱->>저장소: 페이지 쓰기
  저장소-->>앱: 완료 응답`;
// i18n-ignore — 그림 블록 예시 글자
const GANTT = `gantt
  title 출시 계획
  dateFormat YYYY-MM-DD
  section 설계
  화면 설계 :done, d1, 2026-11-01, 7d
  section 구현
  에디터 구현 :active, d2, after d1, 10d`;
// i18n-ignore — 그림 블록 예시 글자
const ER_SHOP = `CREATE TABLE \`customers\` (
  \`id\` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  \`email\` VARCHAR(255) NOT NULL,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`uq_customers_email\` (\`email\`)
) ENGINE=InnoDB;

CREATE TABLE \`orders\` (
  \`id\` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  \`customer_id\` BIGINT UNSIGNED NOT NULL,
  \`total\` DECIMAL(10,2) NOT NULL,
  PRIMARY KEY (\`id\`),
  CONSTRAINT \`fk_orders_customer\` FOREIGN KEY (\`customer_id\`) REFERENCES \`customers\` (\`id\`)
) ENGINE=InnoDB;`;
const ER_PARTIAL = `CREATE TABLE tags (
  id SERIAL PRIMARY KEY,
  name VARCHAR(40) NOT NULL UNIQUE
);

CREATE TABLE note_tags (
  note_id INTEGER NOT NULL REFERENCES notes (id),
  tag_id INTEGER NOT NULL REFERENCES tags (id),
  PRIMARY KEY (note_id, tag_id)
);

CREATE TABLE broken (
  id INT PRIMARY KEY,
CREATE INDEX idx_broken ON broken (id);`;
// i18n-ignore — 그림 블록 예시 글자
const MINDMAP = `프로젝트 계획
  목표
    출시 일정
  범위
    기능 목록
    제외 항목
  일정
    1주차 설계`;
const BROKEN_FLOW = `flowchart LR
  A --> B -->`;
// userEvent는 [ ]를 키 이름으로 읽으므로 대괄호 없는 문장으로 입력한다
const FIRST = "flowchart LR; Note --> Draft";
const VALID = "flowchart LR; Note --> Save";

/** ED-CodePreview — 그림으로 보는 코드 블록. 보기 전환(코드 · 나란히 · 미리보기), 오류 한 줄, 빈 코드, 일부만 읽음 */
const CHART_SALES = `type: bar
title: 분기별 매출
분기, 국내, 해외
1분기, 120, 80
2분기, 150, 95
3분기, 130, 110`;
const CHART_PIE = `type: pie
title: 메모 종류
종류, 개수
할 일, 12
회의록, 7
아이디어, 5`;

const meta = {
  title: "L4 에디터/ED-CodePreview",
  component: EditorSpecimen,
} satisfies Meta<typeof EditorSpecimen>;
export default meta;
type Story = StoryObj<typeof meta>;

export const MermaidSplit: Story = {
  args: {
    content: [
      block("mermaid", "split", FLOW),
      block("mermaid", "split", SEQUENCE),
      block("mermaid", "split", GANTT),
    ].join(""),
  },
};

export const PreviewOnly: Story = {
  args: { content: block("mermaid", "preview", FLOW) },
};

export const ErrorState: Story = {
  args: { content: block("mermaid", "split", BROKEN_FLOW) },
};

export const Empty: Story = {
  args: { content: block("mermaid", "split", "") },
};

export const ErdFromMysql: Story = {
  args: { content: block("sql", "split", ER_SHOP) },
};

export const ErdPartial: Story = {
  args: { content: block("sql", "split", ER_PARTIAL) },
};

export const Mindmap: Story = {
  args: { content: block("mindmap", "split", MINDMAP) },
};

export const ChartSplit: Story = {
  args: {
    content: [block("chart", "split", CHART_SALES), block("chart", "split", CHART_PIE)].join(""),
  },
};

/** 숫자가 없으면 차트가 「그릴 숫자가 없어요」를 직접 그린다. 미리보기 쪽에 오류 줄은 없다 */
export const ChartNoNumbers: Story = {
  args: { content: block("chart", "split", "분기, 국내\n1분기, 없음") },
};

/** 데이터 행을 입력하면 그림이 다시 그려진다. 그림의 요약 레이블과 숨은 표로 확인한다 */
export const ChartInteractive: Story = {
  args: { content: block("chart", "split", CHART_SALES) },
  play: async ({ canvasElement }) => {
    const editor = getEditor(canvasElement);
    const code = canvasElement.querySelector<HTMLElement>(".sn-codeblock pre code")!;
    const figure = () => canvasElement.querySelector<HTMLElement>('.sn-codeblock [role="img"]');
    const hiddenRows = () => canvasElement.querySelector(".sn-codeblock table")?.textContent ?? "";

    await userEvent.click(code);
    await waitFor(() => expect(figure()).not.toBeNull(), { timeout: 20000 });
    await expect(hiddenRows()).not.toContain("5분기");
    const before = figure()!.getAttribute("aria-label");

    // 캐럿을 블록 끝으로 옮겨 새 행을 적는다
    const len = editor.state.doc.firstChild?.textContent.length ?? 0;
    editor.commands.setTextSelection({ from: 1 + len, to: 1 + len });
    await userEvent.type(code, "{Enter}5분기, 300, 260", { skipClick: true });
    await waitFor(() => expect(hiddenRows()).toContain("5분기"), { timeout: 5000 });
    await waitFor(() => expect(figure()!.getAttribute("aria-label")).not.toBe(before), {
      timeout: 5000,
    });
  },
};

/** 입력하면 그려지고, 틀리면 한 줄 오류와 함께 마지막 그림이 남고, 보기 버튼으로 바꾼다 */
export const Interactive: Story = {
  // 뒤에 문단을 둔다 — 블록 하나뿐인 문서에서 글자를 모두 지우면 Tiptap이 문서를 비운다(clearDocument)
  args: { content: `${block("mermaid", "split", FIRST)}<p></p>` },
  play: async ({ canvasElement }) => {
    const editor = getEditor(canvasElement);
    const code = canvasElement.querySelector<HTMLElement>(".sn-codeblock pre code")!;
    const preview = () => canvasElement.querySelector<HTMLElement>('.sn-codeblock [role="group"]')!;
    const svgIn = () => preview().querySelector("svg");
    // 전체 선택(Ctrl+A)은 블록 자체를 지운다. 블록 안 글자만 선택해서 지운다
    const clear = async () => {
      const len = editor.state.doc.firstChild?.textContent.length ?? 0;
      editor.commands.setTextSelection({ from: 1, to: 1 + len });
      await userEvent.keyboard("{Backspace}");
    };

    await userEvent.click(code);
    await waitFor(() => expect(svgIn()).not.toBeNull(), { timeout: 20000 });

    // 올바른 글자로 바꾸면 그림이 다시 그려진다
    await clear();
    await userEvent.type(code, VALID, { skipClick: true });
    await waitFor(() => expect(svgIn()).not.toBeNull(), { timeout: 5000 });
    await expect(editor.state.doc.textContent).toContain("Save");

    // 틀린 글자: 오류 한 줄이 뜨고 마지막 그림은 흐리게 남는다
    const before = svgIn();
    await clear();
    await userEvent.type(code, "flowchart LR; A -->", { skipClick: true });
    await waitFor(
      () =>
        expect(canvasElement.querySelector('.sn-codeblock [role="status"]')?.textContent).toContain(
          "그릴 수 없어요",
        ),
      { timeout: 8000 },
    );
    await expect(svgIn()).toBe(before);
    await expect(preview().querySelector(".opacity-40")).not.toBeNull();

    // 보기 버튼: 미리보기 → 코드 → 나란히
    const radio = (name: string) =>
      canvasElement.querySelector<HTMLElement>(`[role="radio"][aria-label="${name}"]`)!;
    await userEvent.click(radio("미리보기"));
    await expect(canvasElement.querySelector(".sn-codeblock")?.getAttribute("data-view")).toBe(
      "preview",
    );
    await userEvent.click(radio("코드"));
    await expect(canvasElement.querySelector(".sn-codeblock")?.getAttribute("data-view")).toBe(
      "code",
    );
    await userEvent.click(radio("나란히"));
    await expect(radio("나란히").getAttribute("aria-checked")).toBe("true");
    await expect(within(canvasElement).getByRole("radiogroup")).toBeTruthy();
  },
};

/** 보기 전환은 노드의 view 속성에 적힌다 (EDIT-42, embeds §4) */
export const ViewSwitchWritesView: Story = {
  args: { content: block("mermaid", "split", FLOW) },
  play: async ({ canvasElement }) => {
    const editor = getEditor(canvasElement);
    const c = within(canvasElement);
    const radios = await c.findAllByRole("radio");
    await userEvent.click(radios[2]!);
    await waitFor(() => expect(editor.state.doc.firstChild?.attrs.view).toBe("preview"));
  },
};

/** 보기 전환은 키보드로도 된다: 포커스한 항목을 Space·Enter로 고른다 */
export const ViewSwitchKeyboard: Story = {
  args: { content: block("mermaid", "split", FLOW) },
  play: async ({ canvasElement }) => {
    const editor = getEditor(canvasElement);
    const radio = (name: string) =>
      canvasElement.querySelector<HTMLElement>(`[role="radio"][aria-label="${name}"]`)!;
    radio("미리보기").focus();
    await userEvent.keyboard(" ");
    await waitFor(() => expect(editor.state.doc.firstChild?.attrs.view).toBe("preview"));
    radio("코드").focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(editor.state.doc.firstChild?.attrs.view).toBe("code"));
    radio("나란히").focus();
    await userEvent.keyboard(" ");
    await waitFor(() => expect(editor.state.doc.firstChild?.attrs.view).toBe("split"));
    // ↓·↑는 →·←와 같이 다음·이전 보기로 옮기고, 끝에서는 되돌아간다
    radio("코드").focus();
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(editor.state.doc.firstChild?.attrs.view).toBe("split"));
    await userEvent.keyboard("{ArrowUp}");
    await waitFor(() => expect(editor.state.doc.firstChild?.attrs.view).toBe("code"));
    await userEvent.keyboard("{ArrowUp}");
    await waitFor(() => expect(editor.state.doc.firstChild?.attrs.view).toBe("preview"));
    await userEvent.keyboard("{ArrowRight}");
    await waitFor(() => expect(editor.state.doc.firstChild?.attrs.view).toBe("code"));
  },
};

/** sql은 CREATE TABLE이 적힐 때만 보기 전환이 생긴다 (lib/diagram/preview.ts HAS_CREATE_TABLE) */
export const SqlNeedsCreateTable: Story = {
  args: { content: block("sql", "split", "SELECT * FROM users;") },
  play: async ({ canvasElement }) => {
    const editor = getEditor(canvasElement);
    // 보기 전환 묶음은 그림이 없으면 hidden으로 남는다
    const group = () =>
      canvasElement.querySelector<HTMLElement>('.sn-codeblock [role="radiogroup"]');
    await waitFor(() => expect(group()).not.toBeNull());
    await expect(group()?.hidden).toBe(true);
    const end = 1 + (editor.state.doc.firstChild?.textContent.length ?? 0);
    editor.view.dispatch(editor.state.tr.insertText("\nCREATE TABLE t (id INT);", end));
    await waitFor(() => expect(group()?.hidden).toBe(false));
  },
};

/** 읽기 전용: 보기 전환은 모두 꺼진다 (그림 렌더는 아직 확인 안 됨 — 보고 참고) */
export const ReadOnlyPreview: Story = {
  args: { content: block("mermaid", "preview", FLOW), editable: false },
  play: async ({ canvasElement }) => {
    await waitFor(() =>
      expect(canvasElement.querySelectorAll('.sn-codeblock [role="radio"]').length).toBe(3),
    );
    const radios = canvasElement.querySelectorAll<HTMLButtonElement>(
      '.sn-codeblock [role="radio"]',
    );
    radios.forEach((r) => expect(r.disabled).toBe(true));
    // 읽기 전용에서도 미리보기 그림이 그려져야 한다 (버전 기록 · 인쇄)
    const host = canvasElement.querySelector<HTMLElement>('.sn-codeblock [role="group"]');
    await waitFor(() => expect(host?.querySelector("svg")).not.toBeNull(), { timeout: 20000 });
    // 인쇄 · PDF 화면은 이 표시가 없어질 때까지 기다린다(print-ready.ts)
    await waitFor(() => expect(canvasElement.querySelector('[data-status="loading"]')).toBeNull());
  },
};
