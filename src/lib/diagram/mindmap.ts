/**
 * 들여쓴 목록 → Mermaid `mindmap` 글자 (EDIT-44). 순수 함수.
 * 깊이: 들여쓰기(공백 2칸 또는 탭 1개) 또는 `#` 개수. 줄 앞의 `-` `*` `+` `1.` `1)`은 뗀다.
 */

type Node = { label: string; children: Node[] };

/** 모든 노드 글자는 따옴표로 감싼다(괄호·콜론 등 예약 문자 안전). 따옴표·샵은 엔티티로 바꾼다 */
function quoted(text: string): string {
  return `"${text.replace(/#/g, "#35;").replace(/"/g, "#quot;")}"`;
}

function label(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * 목록을 Mermaid 마인드맵 글자로 바꾼다. 항목이 없으면 null.
 * 뿌리가 하나면 그 항목이 뿌리이고, 여럿이면 `rootLabel`의 가상 뿌리 아래에 둔다.
 */
export function listToMindmap(text: string, rootLabel = "Mind map"): string | null {
  const root: Node = { label: "", children: [] };
  const stack: { depth: number; node: Node }[] = [{ depth: -1, node: root }];

  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const line = raw.replace(/\t/g, "  ");
    const heading = /^\s*(#{1,6})\s+(.*)$/.exec(line);
    let depth: number;
    let body: string;
    if (heading) {
      depth = heading[1]!.length - 1;
      body = heading[2]!;
    } else {
      depth = Math.floor((/^ */.exec(line)?.[0].length ?? 0) / 2);
      body = line.trim();
    }
    body = label(body.replace(/^(?:[-*+]|\d+[.)])(?:\s+|$)/, ""));
    if (!body) continue;

    while (stack.length > 1 && stack[stack.length - 1]!.depth >= depth) stack.pop();
    const node: Node = { label: body, children: [] };
    stack[stack.length - 1]!.node.children.push(node);
    stack.push({ depth, node });
  }

  if (root.children.length === 0) return null;
  const top =
    root.children.length === 1
      ? root.children[0]!
      : { label: label(rootLabel), children: root.children };

  const lines = ["mindmap"];
  let counter = 0;
  const walk = (node: Node, level: number, isRoot: boolean) => {
    // 노드 id는 항상 고유하게 둔다(같은 글자가 두 번 나와도 한 노드로 합쳐지지 않게)
    const id = `n${counter++}`;
    const text = quoted(node.label);
    const shape = isRoot ? `${id}((${text}))` : `${id}[${text}]`;
    lines.push(`${"  ".repeat(level + 1)}${shape}`);
    for (const child of node.children) walk(child, level + 1, false);
  };
  walk(top, 0, true);
  return lines.join("\n");
}
