import { describe, expect, it } from "vitest";
import { Editor, type JSONContent } from "@tiptap/core";
import { createExtensions } from "./extensions";
import { insertChartFromTable, readTableCells } from "./table-chart";

const cell = (text: string, attrs: Record<string, unknown> = {}, header = false): JSONContent => ({
  type: header ? "tableHeader" : "tableCell",
  attrs: { colspan: 1, rowspan: 1, colwidth: null, ...attrs },
  content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }],
});
const row = (...cells: JSONContent[]): JSONContent => ({ type: "tableRow", content: cells });
const table = (...rows: JSONContent[]): JSONContent => ({ type: "table", content: rows });

function editorWith(content: JSONContent[], caretIn: string) {
  const editor = new Editor({ extensions: createExtensions(), content: { type: "doc", content } });
  let at = -1;
  editor.state.doc.descendants((n, pos) => {
    if (at < 0 && n.isText && n.text!.includes(caretIn)) at = pos + 1;
    return at < 0;
  });
  editor.commands.setTextSelection(at);
  return editor;
}

describe("readTableCells", () => {
  it("reads header first and pads merged and short rows", () => {
    const editor = editorWith(
      [
        table(
          row(cell("분기", {}, true), cell("매출", {}, true), cell("", {}, true)),
          row(cell("1분기"), cell("120")),
          row(cell("합계", { colspan: 2 }), cell("")),
        ),
      ],
      "분기",
    );
    const t = editor.state.doc.firstChild!;
    expect(readTableCells(t)).toEqual([
      ["분기", "매출", ""],
      ["1분기", "120", ""],
      ["합계", "", ""],
    ]);
  });
});

describe("insertChartFromTable", () => {
  it("inserts a split chart block after the table, puts the caret in it, and undoes in one step", () => {
    const editor = editorWith(
      [
        table(
          row(cell("분기, 국내", {}, true), cell("해외", {}, true)),
          row(cell("1분기"), cell("120")),
        ),
        { type: "paragraph", content: [{ type: "text", text: "본문" }] },
      ],
      "1분기",
    );
    expect(insertChartFromTable(editor)).toBe(true);
    const second = editor.state.doc.child(1);
    expect(second.type.name).toBe("codeBlock");
    expect(second.attrs.language).toBe("chart");
    expect(second.attrs.view).toBe("split");
    expect(second.textContent).toBe('header: first-row\n"분기, 국내", 해외\n1분기, 120');
    expect(editor.state.selection.$from.parent.type.name).toBe("codeBlock");
    expect(editor.state.doc.child(2).textContent).toBe("본문");
  });

  it("changes the document in one transaction, so one undo step reverts it", () => {
    const editor = editorWith([table(row(cell("분기", {}, true)), row(cell("1분기")))], "1분기");
    let dispatched = 0;
    editor.on("transaction", ({ transaction }) => {
      if (transaction.docChanged) dispatched++;
    });
    expect(insertChartFromTable(editor)).toBe(true);
    expect(dispatched).toBe(1);
  });

  it("returns false outside a table", () => {
    const editor = editorWith(
      [{ type: "paragraph", content: [{ type: "text", text: "글" }] }],
      "글",
    );
    expect(insertChartFromTable(editor)).toBe(false);
    expect(editor.state.doc.childCount).toBe(1);
  });
});
