import { getSchema } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { INLINE_NODE_TYPES } from "@/lib/block-ids";
import { blockNodeTypes } from "./block-id";
import { createExtensions } from "./extensions";

// 에디터 동작(나누기·복제·붙여 넣기)은 플러그인이 도는 브라우저에서 본다: block-id.browser.spec.tsx
describe("블록 id 확장 (SYNC-10)", () => {
  it("저장 계층의 인라인 목록이 에디터 스키마의 인라인 노드와 같다", () => {
    const schema = getSchema(createExtensions());
    const inline = Object.entries(schema.nodes)
      .filter(([, type]) => type.isInline)
      .map(([name]) => name)
      .sort();
    expect(inline).toEqual([...INLINE_NODE_TYPES].sort());
  });

  it("블록 노드는 doc·인라인을 뺀 전부다 (목록·표·단·토글 안쪽 포함)", () => {
    const types = blockNodeTypes(createExtensions());
    expect(types).not.toContain("doc");
    for (const name of [
      "paragraph",
      "listItem",
      "taskItem",
      "tableRow",
      "tableCell",
      "column",
      "detailsContent",
      "codeBlock",
    ])
      expect(types).toContain(name);
    for (const name of INLINE_NODE_TYPES) expect(types).not.toContain(name);
  });
});
