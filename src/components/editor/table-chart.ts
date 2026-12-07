import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { tableToChartText } from "@/lib/chart/parse";

/**
 * 표 셀 글자를 `string[][]`로 읽는다. 첫 행 = 열 이름. 병합 칸은 가로로 늘려 빈 칸을 채우고,
 * 행마다 길이가 다르면 빈 칸으로 맞춘다.
 */
export function readTableCells(table: PMNode): string[][] {
  const rows: string[][] = [];
  table.forEach((row) => {
    const cells: string[] = [];
    row.forEach((cell) => {
      cells.push(cell.textContent.replace(/\s+/g, " ").trim());
      const span = Math.max(1, Number(cell.attrs.colspan) || 1);
      for (let i = 1; i < span; i++) cells.push("");
    });
    rows.push(cells);
  });
  const width = Math.max(0, ...rows.map((r) => r.length));
  return rows.map((r) => [...r, ...Array.from({ length: width - r.length }, () => "")]);
}

/**
 * 커서(또는 셀 선택)가 든 표 바로 뒤에 「차트」 코드 블록(`view: split`)을 넣고 그 안에 커서를 둔다.
 * 한 트랜잭션이라 실행 취소 한 번으로 되돌아간다. 표가 없으면 false.
 */
export function insertChartFromTable(editor: Editor): boolean {
  const { $from } = editor.state.selection;
  let depth = $from.depth;
  while (depth > 0 && $from.node(depth).type.name !== "table") depth--;
  if (depth === 0) return false;
  const table = $from.node(depth);
  const insertAt = $from.after(depth);
  const text = tableToChartText(readTableCells(table));
  editor
    .chain()
    .focus()
    .insertContentAt(insertAt, {
      type: "codeBlock",
      attrs: { language: "chart", view: "split" },
      content: text ? [{ type: "text", text }] : [],
    })
    // 코드 블록 안 첫 자리
    .setTextSelection(insertAt + 1)
    .run();
  return true;
}
