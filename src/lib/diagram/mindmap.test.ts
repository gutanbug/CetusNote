import { describe, expect, it } from "vitest";
import { listToMindmap } from "./mindmap";

describe("listToMindmap", () => {
  it("turns indented lines into a single-root mind map", () => {
    expect(listToMindmap("프로젝트 계획\n  목표\n    출시 일정\n  범위")).toBe(
      [
        "mindmap",
        '  n0(("프로젝트 계획"))',
        '    n1["목표"]',
        '      n2["출시 일정"]',
        '    n3["범위"]',
      ].join("\n"),
    );
  });

  it("strips list markers and reads # headings and tabs as depth", () => {
    const text = listToMindmap(
      "# 주제\n## 가지\n    - 잎\n    * 다른 잎\n    1. 번호\n\t\t\t- 깊은 잎",
    );
    expect(text).toBe(
      [
        "mindmap",
        '  n0(("주제"))',
        '    n1["가지"]',
        '      n2["잎"]',
        '      n3["다른 잎"]',
        '      n4["번호"]',
        '        n5["깊은 잎"]',
      ].join("\n"),
    );
  });

  it("adds a virtual root when there are several top-level items", () => {
    const text = listToMindmap("가\n나", "마인드맵");
    expect(text).toBe(["mindmap", '  n0(("마인드맵"))', '    n1["가"]', '    n2["나"]'].join("\n"));
  });

  it("quotes reserved characters and escapes quotes and hashes", () => {
    const text = listToMindmap('API (v2): "beta" #1');
    expect(text).toBe('mindmap\n  n0(("API (v2): #quot;beta#quot; #35;1"))');
  });

  it("returns null when there is nothing to draw", () => {
    expect(listToMindmap("\n   \n- \n")).toBeNull();
  });

  it("gives repeated labels separate nodes", () => {
    const text = listToMindmap("할 일\n  개요\n  개요");
    expect(text!.match(/n\d+\[/g)).toEqual(["n1[", "n2["]);
  });
});
