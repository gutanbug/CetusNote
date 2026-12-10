import { createPage, type Page } from "@/lib/storage";
import { describe, expect, it } from "vitest";
import { findBacklinks, linksOf } from "./backlinks";

const p = (...content: unknown[]) => ({ type: "paragraph", content });
const t = (text: string, href?: string) => ({
  type: "text",
  text,
  ...(href ? { marks: [{ type: "link", attrs: { href } }] } : {}),
});
const m = (id: string, label: string) => ({ type: "pageMention", attrs: { id, label } });

function page(
  title: string,
  blocks: unknown[],
  updatedAt: string,
  extra: Partial<Page> = {},
): Page {
  return {
    ...createPage({ title }),
    content: { type: "doc", content: blocks } as Page["content"],
    updatedAt,
    ...extra,
  };
}

describe("백링크 (PAGE-09)", () => {
  it("멘션·페이지 링크를 찾고, 문맥에 지금 제목을 쓰고 언급 자리를 표시한다", () => {
    const target = page("주간 회의", [], "2026-11-01");
    const a = page(
      "회고",
      [
        p(t("지난 "), m(target.id, "옛 제목"), t(" 결론을 따른다")),
        p(t("다시 "), m(target.id, "x")),
      ],
      "2026-11-10",
    );
    const b = page(
      "메모",
      [
        {
          type: "bulletList",
          content: [{ type: "listItem", content: [p(t("링크", `cetusnote://page/${target.id}`))] }],
        },
      ],
      "2026-11-12",
    );
    const other = page("다른", [p(t("상관없음"))], "2026-11-13");
    const all = Object.fromEntries([target, a, b, other].map((x) => [x.id, x]));
    const links = findBacklinks(all, target.id);
    expect(links.map((l) => l.page.title)).toEqual(["메모", "회고"]);
    expect(links[1]!.count).toBe(2);
    const s = links[1]!.snippets[0]!;
    expect(s.text).toBe("지난 @주간 회의 결론을 따른다");
    expect(s.text.slice(...s.highlight)).toBe("@주간 회의");
    expect(links[0]!.snippets[0]!.text.slice(...links[0]!.snippets[0]!.highlight)).toBe("링크");
  });

  it("휴지통 페이지·자기 자신은 빼고, 긴 블록은 언급 앞뒤만 남긴다", () => {
    const target = page("대상", [p(m("self", "자기"))], "2026-11-01");
    const long = "가".repeat(200);
    const a = page("긴 글", [p(t(long), m(target.id, "대상"), t(long))], "2026-11-02");
    const trashed = page("버림", [p(m(target.id, "대상"))], "2026-11-03", {
      trashedAt: "2026-11-04",
    });
    const all = Object.fromEntries([target, a, trashed].map((x) => [x.id, x]));
    const [only, ...rest] = findBacklinks(all, target.id);
    expect(rest).toHaveLength(0);
    const s = only!.snippets[0]!;
    expect(s.text.startsWith("…") && s.text.endsWith("…")).toBe(true);
    expect(s.text.length).toBeLessThanOrEqual(122);
    expect(s.text.slice(...s.highlight)).toBe("@대상");
  });
});

describe("하위 페이지 블록 (EDIT-29)", () => {
  it("하위 페이지 블록도 언급으로 세어, 상위 페이지가 백링크에 든다", () => {
    const child = page("하위 백링크", [], "2026-11-01");
    const parent = page(
      "상위 백링크",
      [{ type: "subpage", attrs: { pageId: child.id } }],
      "2026-11-10",
    );
    const links = findBacklinks({ [child.id]: child, [parent.id]: parent }, child.id);
    expect(links.map((b) => b.page.id)).toEqual([parent.id]);
    expect(links[0]!.count).toBe(1);
  });
});

describe("같은 링크가 마크로 쪼개져도 한 번으로 센다", () => {
  it("굵게 등으로 쪼개진 연속 링크 조각은 한 언급, 떨어진 링크는 따로 센다", () => {
    const href = "cetusnote://page/target-1";
    const a = page(
      "회고",
      [
        p(
          { type: "text", text: "지난 ", marks: [] },
          { type: "text", text: "주간", marks: [{ type: "link", attrs: { href } }] },
          {
            type: "text",
            text: " 회의",
            marks: [{ type: "bold" }, { type: "link", attrs: { href } }],
          },
          t(" 결론, "),
          t("다음 회의", href),
        ),
      ],
      "2026-11-10",
    );
    const links = linksOf(a, () => undefined);
    expect(links.get("target-1")?.count).toBe(2);
  });

  it("빈 텍스트 조각은 언급으로 세지 않는다", () => {
    const href = "cetusnote://page/target-2";
    const a = page(
      "회고",
      [p({ type: "text", text: "", marks: [{ type: "link", attrs: { href } }] })],
      "2026-11-10",
    );
    expect(linksOf(a).get("target-2")).toBeUndefined();
  });
});
