import type { JSONContent } from "@tiptap/core";
import { htmlToDoc, markdownToDoc, type ImageResolver } from "@/components/editor/markdown-import";
import { docxToHtml } from "@/features/import/docx";
import { parseMarkdownFile } from "@/features/import/markdown";
import { dataUrlBytes, plainTextToHtml } from "@/features/import/text";
import {
  classifyDroppedFile,
  codeBlockNode,
  decodeText,
  delimitedTableNode,
  MAX_OPEN_TEXT_BYTES,
  notebookCells,
  parseDelimited,
  shebangLanguage,
} from "@/features/import/drop-open";
import { pagesStore } from "@/features/pages";
import type { Storage } from "@/lib/storage";
import { getStorage } from "@/lib/storage/default";

/**
 * 끌어 놓기·붙여 넣기 파일을 블록 목록으로 바꾼다 (EDIT-49). null이면 첨부 카드로 둔다.
 * 판정 규칙은 features/import/drop-open.ts 표를 따른다. 그림은 data URL만 옮기고,
 * 상대 경로 그림은 원본 폴더를 모르므로 글자 자리로 남는다.
 */
export async function openDroppedFile(
  pageId: string,
  file: File,
  storage: Storage = getStorage(),
): Promise<JSONContent[] | null> {
  const kind = classifyDroppedFile({ name: file.name, type: file.type });
  if (kind.kind === "native" || kind.kind === "attachment") return null;
  if (file.size > MAX_OPEN_TEXT_BYTES) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const resolve: ImageResolver = (src) => {
    if (src.startsWith("data:")) return storage.writeAsset(pageId, dataUrlBytes(src));
    return Promise.reject(new Error("relative image has no source folder"));
  };
  const pageLabel = (id: string) => pagesStore.getState().structure[id]?.title;

  const nodes = await blocksOf(kind, file, bytes, resolve, pageLabel);
  return nodes && nodes.length > 0 ? nodes : null;
}

async function blocksOf(
  kind: ReturnType<typeof classifyDroppedFile>,
  file: File,
  bytes: Uint8Array,
  resolve: ImageResolver,
  pageLabel: (id: string) => string | undefined,
): Promise<JSONContent[] | null> {
  if (kind.kind === "document" && kind.format === "docx") {
    const { doc } = await htmlToDoc(await docxToHtml(bytes), resolve);
    return doc.content ?? null;
  }
  const text = decodeText(bytes);
  if (text === null) return null;
  switch (kind.kind) {
    case "document": {
      if (kind.format === "markdown") {
        const head = parseMarkdownFile(file.name, text);
        return (await markdownToDoc(head.body, resolve, pageLabel)).content ?? null;
      }
      if (kind.format === "text") {
        return (await htmlToDoc(plainTextToHtml(text), resolve)).doc.content ?? null;
      }
      return (await htmlToDoc(text, resolve)).doc.content ?? null;
    }
    case "code":
      return [codeBlockNode(kind.language, text)];
    case "table": {
      const table = delimitedTableNode(parseDelimited(text, kind.delimiter));
      return table ? [table] : null;
    }
    case "notebook": {
      const cells = notebookCells(text);
      if (!cells) return null;
      const out: JSONContent[] = [];
      for (const cell of cells) {
        if (cell.kind === "code") out.push(codeBlockNode(cell.language, cell.source));
        else out.push(...((await markdownToDoc(cell.source, resolve, pageLabel)).content ?? []));
      }
      return out;
    }
    case "sniff":
      return [codeBlockNode(shebangLanguage(text) ?? "plaintext", text)];
    default:
      return null;
  }
}
