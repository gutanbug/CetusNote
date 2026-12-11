import { describe, expect, it } from "vitest";
import type { ConflictItem, ConflictSession, Page } from "@/lib/storage/types";
import {
  allPicked,
  applyPicks,
  canPickBoth,
  conflictKeyAction,
  defaultPicks,
  nextConflict,
  pickAll,
  prevConflict,
} from "./conflict-picks";

const page = (content: unknown[], patch: Record<string, unknown> = {}): Page =>
  ({
    schemaVersion: 11,
    id: "p1",
    kind: "page",
    title: "제목",
    icon: null,
    cover: null,
    parentId: null,
    props: { tags: [], status: null, assignee: null, start: null, due: null, values: {} },
    collection: null,
    layout: { font: "default" },
    content: { type: "doc", content },
    createdAt: "",
    updatedAt: "",
    trashedAt: null,
    template: null,
    ...patch,
  }) as unknown as Page;

const para = (bid: string, text: string) => ({
  type: "paragraph",
  attrs: { bid },
  content: [{ type: "text", text }],
});

const session = (patch: Partial<ConflictSession> = {}): ConflictSession => ({
  pageId: "p1",
  merged: page([]),
  ours: page([]),
  theirs: page([]),
  conflicts: [],
  picks: {},
  oursSide: { deviceName: "이 맥", at: null },
  theirsSide: { deviceName: "윈도 PC", at: null },
  remoteRefreshed: true,
  ...patch,
});

const item = (
  patch: Partial<ConflictItem> & Pick<ConflictItem, "path" | "kind">,
): ConflictItem => ({
  ancestor: null,
  ours: null,
  theirs: null,
  ...patch,
});

const texts = (p: Page) =>
  (p.content.content as Array<{ content?: Array<{ text: string }> }>).map(
    (n) => n.content?.[0]?.text,
  );

describe("defaultPicks (SYNC-07)", () => {
  it("지운 쪽이 있으면 지우지 않은 쪽을 고른다", () => {
    const s = session({
      conflicts: [
        item({ path: "block:a", kind: "deleteEdit", ours: null, theirs: para("a", "남김") }),
        item({ path: "block:b", kind: "deleteEdit", ours: para("b", "남김"), theirs: null }),
      ],
    });
    expect(defaultPicks(s)).toEqual({
      "block:a": { choice: "theirs" },
      "block:b": { choice: "ours" },
    });
  });

  it("그 밖의 충돌은 고르지 않은 상태로 둔다", () => {
    const s = session({
      conflicts: [item({ path: "title", kind: "field", ours: "A", theirs: "B" })],
    });
    expect(defaultPicks(s)).toEqual({});
  });
});

describe("applyPicks (SYNC-07)", () => {
  it("필드는 경로대로 고른 값을 넣고, 고르지 않은 필드는 합친 값을 둔다", () => {
    const s = session({
      merged: page([], {
        title: "이 기기 제목",
        props: { tags: [], status: "doing", assignee: null, start: null, due: null, values: {} },
      }),
      conflicts: [
        item({ path: "title", kind: "field", ours: "이 기기 제목", theirs: "원격 제목" }),
        item({ path: "props.status", kind: "field", ours: "doing", theirs: "done" }),
        item({ path: "icon", kind: "field", ours: "🐳", theirs: "📘" }),
      ],
    });
    const out = applyPicks(s, {
      title: { choice: "theirs" },
      "props.status": { choice: "theirs" },
    });
    expect(out.title).toBe("원격 제목");
    expect(out.props.status).toBe("done");
    expect(out.icon).toBeNull();
    expect(s.merged.title).toBe("이 기기 제목");
  });

  it("블록 ours/theirs는 노드를 바꾸고, null이면 지운다", () => {
    const merged = page([para("a", "이 기기 A"), para("b", "B")]);
    const s = session({
      merged,
      conflicts: [
        item({
          path: "block:a",
          kind: "block",
          ours: para("a", "이 기기 A"),
          theirs: para("a", "원격 A"),
        }),
        item({ path: "block:b", kind: "deleteEdit", ours: para("b", "B"), theirs: null }),
      ],
    });
    const out = applyPicks(s, { "block:a": { choice: "theirs" }, "block:b": { choice: "theirs" } });
    expect(texts(out)).toEqual(["원격 A"]);
    expect(texts(merged)).toEqual(["이 기기 A", "B"]);
  });

  it("자식 블록이 있는 컨테이너는 자기 type·글자만 바꾸고 합친 자식을 지킨다", () => {
    const merged = page([
      { type: "callout", attrs: { bid: "c", tone: "info" }, content: [para("k", "합친 자식")] },
    ]);
    const s = session({
      merged,
      conflicts: [
        item({
          path: "block:c",
          kind: "block",
          ours: { type: "callout", attrs: { bid: "c", tone: "info" }, content: [] },
          theirs: {
            type: "callout",
            attrs: { bid: "c", tone: "warn" },
            content: [{ type: "text", text: "원격 글" }],
          },
        }),
      ],
    });
    const out = applyPicks(s, { "block:c": { choice: "theirs" } }) as unknown as {
      content: { content: Array<{ attrs: { tone: string }; content: unknown[] }> };
    };
    const node = out.content.content[0];
    expect(node.attrs.tone).toBe("warn");
    expect(node.content).toEqual([{ type: "text", text: "원격 글" }, para("k", "합친 자식")]);
  });

  it("both는 이 기기 블록 뒤에 원격 블록을 새 bid로 붙인다", () => {
    const s = session({
      merged: page([para("a", "이 기기")]),
      conflicts: [
        item({
          path: "block:a",
          kind: "block",
          ours: para("a", "이 기기"),
          theirs: para("a", "원격"),
        }),
      ],
    });
    const out = applyPicks(s, { "block:a": { choice: "both" } });
    const nodes = out.content.content as Array<{
      attrs: { bid: string };
      content: Array<{ text: string }>;
    }>;
    expect(nodes.map((n) => n.content[0].text)).toEqual(["이 기기", "원격"]);
    expect(nodes[0].attrs.bid).toBe("a");
    expect(nodes[1].attrs.bid).toMatch(/^[0-9a-z]{10}$/);
    expect(nodes[1].attrs.bid).not.toBe("a");
  });

  it("custom은 준 노드를 그대로 쓴다", () => {
    const s = session({
      merged: page([para("a", "이 기기")]),
      conflicts: [
        item({
          path: "block:a",
          kind: "block",
          ours: para("a", "이 기기"),
          theirs: para("a", "원격"),
        }),
      ],
    });
    const out = applyPicks(s, { "block:a": { choice: "custom", content: para("a", "직접 고침") } });
    expect(texts(out)).toEqual(["직접 고침"]);
  });

  it("합친 문서에 없는 블록은 원격 문서에서 앞 블록 뒤에 넣는다", () => {
    const s = session({
      merged: page([para("b2", "두 번째")]),
      theirs: page([para("b2", "두 번째"), para("b1", "첫 번째")]),
      conflicts: [
        item({ path: "block:b1", kind: "deleteEdit", ours: null, theirs: para("b1", "첫 번째") }),
      ],
    });
    const out = applyPicks(s, { "block:b1": { choice: "theirs" } });
    expect(texts(out)).toEqual(["두 번째", "첫 번째"]);
  });

  it("페이지 전체 충돌은 고른 쪽 페이지를 돌려준다", () => {
    const s = session({
      merged: page([para("a", "합침")]),
      ours: page([para("a", "이 기기")]),
      theirs: page([para("a", "원격")]),
      conflicts: [item({ path: "page", kind: "page" })],
    });
    expect(texts(applyPicks(s, { page: { choice: "theirs" } }))).toEqual(["원격"]);
    expect(texts(applyPicks(s, { page: { choice: "ours" } }))).toEqual(["이 기기"]);
    expect(applyPicks(s, {})).toBe(s.merged);
  });
});

describe("선택 도우미 (SYNC-07)", () => {
  const s = session({
    conflicts: [
      item({ path: "title", kind: "field" }),
      item({ path: "block:a", kind: "block" }),
      item({ path: "block:b", kind: "block" }),
    ],
  });

  it("allPicked는 모든 충돌에 값이 있을 때만 참", () => {
    expect(allPicked(s, {})).toBe(false);
    expect(allPicked(s, { title: { choice: "ours" }, "block:a": { choice: "both" } })).toBe(false);
    expect(
      allPicked(s, {
        title: { choice: "ours" },
        "block:a": { choice: "both" },
        "block:b": { choice: "theirs" },
      }),
    ).toBe(true);
  });

  it("pickAll은 모든 충돌을 같은 쪽으로 고른다", () => {
    expect(pickAll(s, "theirs")).toEqual({
      title: { choice: "theirs" },
      "block:a": { choice: "theirs" },
      "block:b": { choice: "theirs" },
    });
  });

  it("다음·이전 충돌은 끝에서 처음으로 돈다, 충돌이 없으면 -1", () => {
    expect(nextConflict(s, 0)).toBe(1);
    expect(nextConflict(s, 2)).toBe(0);
    expect(prevConflict(s, 0)).toBe(2);
    expect(prevConflict(s, 2)).toBe(1);
    expect(nextConflict(session(), 0)).toBe(-1);
    expect(prevConflict(session(), 0)).toBe(-1);
  });
});

describe("conflictKeyAction (SYNC-07 키보드)", () => {
  const field: ConflictItem = {
    path: "title",
    kind: "field",
    ancestor: "a",
    ours: "x",
    theirs: "y",
  };
  const block: ConflictItem = {
    path: "block:b1",
    kind: "block",
    ancestor: {},
    ours: {},
    theirs: {},
  };
  const del = (ours: unknown, theirs: unknown): ConflictItem => ({
    path: "block:b2",
    kind: "deleteEdit",
    ancestor: {},
    ours,
    theirs,
  });
  const base = { mod: false, alt: false, shift: false, inText: false };

  it("moves with arrows even with no current conflict", () => {
    expect(conflictKeyAction({ ...base, key: "ArrowDown", current: undefined })).toEqual({
      type: "move",
      dir: "next",
    });
    expect(conflictKeyAction({ ...base, key: "ArrowUp", current: field })).toEqual({
      type: "move",
      dir: "prev",
    });
  });

  it("picks a field with 1 and 2, but not 3 or E", () => {
    expect(conflictKeyAction({ ...base, key: "1", current: field })).toEqual({
      type: "pick",
      choice: "ours",
    });
    expect(conflictKeyAction({ ...base, key: "2", current: field })).toEqual({
      type: "pick",
      choice: "theirs",
    });
    expect(conflictKeyAction({ ...base, key: "3", current: field })).toBeNull();
    expect(conflictKeyAction({ ...base, key: "e", current: field })).toBeNull();
  });

  it("E opens direct edit only on block conflicts", () => {
    expect(conflictKeyAction({ ...base, key: "E", current: block })).toEqual({
      type: "pick",
      choice: "custom",
    });
  });

  it("3 is allowed on a deleteEdit only when both sides have content", () => {
    expect(canPickBoth(del({}, {}))).toBe(true);
    expect(canPickBoth(del(null, {}))).toBe(false);
    expect(canPickBoth(del({}, null))).toBe(false);
    expect(conflictKeyAction({ ...base, key: "3", current: del(null, {}) })).toBeNull();
    expect(conflictKeyAction({ ...base, key: "3", current: del({}, {}) })).toEqual({
      type: "pick",
      choice: "both",
    });
  });

  it("ignores keys while typing text, and handles save with mod+Enter", () => {
    expect(conflictKeyAction({ ...base, key: "1", inText: true, current: field })).toBeNull();
    expect(
      conflictKeyAction({ ...base, key: "ArrowDown", inText: true, current: field }),
    ).toBeNull();
    expect(
      conflictKeyAction({ ...base, key: "Enter", mod: true, inText: true, current: field }),
    ).toEqual({ type: "save" });
    expect(conflictKeyAction({ ...base, key: "1", alt: true, current: field })).toBeNull();
  });
});
