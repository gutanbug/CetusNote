import { Schema } from "@tiptap/pm/model";
import { describe, expect, it } from "vitest";
import { firstSearchMatch } from "./search-jump";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*" },
    text: { group: "inline" },
    mention: { group: "inline", inline: true, atom: true },
  },
  marks: { bold: {} },
});

const p = (...parts: (string | "@")[]) =>
  schema.node(
    "paragraph",
    null,
    parts.map((t) => (t === "@" ? schema.node("mention") : schema.text(t))),
  );
const docOf = (...paras: ReturnType<typeof p>[]) => schema.node("doc", null, paras);
const textAt = (d: ReturnType<typeof docOf>, m: { from: number; to: number } | null) =>
  m ? d.textBetween(m.from, m.to) : null;

describe("firstSearchMatch", () => {
  it("본문에서 처음 맞은 곳의 문서 위치를 준다", () => {
    const d = docOf(p("첫 문단"), p("출시 일정을 검토했어요"), p("일정 다시"));
    expect(textAt(d, firstSearchMatch(d, "일정"))).toBe("일정");
    expect(firstSearchMatch(d, "일정")!.from).toBeLessThan(
      d.child(0).nodeSize + d.child(1).nodeSize,
    );
  });

  it("대소문자를 가리지 않고, 서식이 바뀌는 곳을 넘어서도 맞는다", () => {
    const d = docOf(
      schema.node("paragraph", null, [
        schema.text("Hello "),
        schema.text("Wor", [schema.marks.bold!.create()]),
        schema.text("ld"),
      ]),
    );
    expect(textAt(d, firstSearchMatch(d, "world"))).toBe("World");
  });

  it("초성과 입력 중 음절도 검색 인덱스와 같은 규칙으로 맞춘다", () => {
    const d = docOf(p("오늘 회의록 정리"));
    expect(textAt(d, firstSearchMatch(d, "ㅎㅇㄹ"))).toBe("회의록");
    expect(textAt(d, firstSearchMatch(d, "회의로"))).toBe("회의록");
  });

  it("멘션 같은 인라인 노드 너머로 이어 맞지 않는다", () => {
    const d = docOf(p("ab", "@", "cd"));
    expect(firstSearchMatch(d, "abcd")).toBeNull();
    expect(textAt(d, firstSearchMatch(d, "cd"))).toBe("cd");
  });

  it("없거나 빈 검색어면 null", () => {
    const d = docOf(p("내용"));
    expect(firstSearchMatch(d, "없음")).toBeNull();
    expect(firstSearchMatch(d, "  ")).toBeNull();
  });
});
