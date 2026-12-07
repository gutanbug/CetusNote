/**
 * Mermaid 실행 래퍼 (EDIT-42). `mermaid`는 이 모듈 안의 동적 import로만 불러온다 → 시작 번들 밖.
 * - 테마: 디자인 토큰을 렌더할 때마다 읽어 `base` 테마 변수로 넘긴다(라이트/다크가 바뀌면 다시 초기화).
 * - `securityLevel: "strict"`, `startOnLoad: false`. Mermaid는 재진입하지 않으므로 렌더는 한 줄로 세운다.
 * - 실패한 렌더가 남기는 임시 요소(body에 붙는 `d<id>`)는 항상 지운다.
 */

export type MermaidResult = { ok: true; svg: string } | { ok: false; message: string };

type MermaidApi = typeof import("mermaid").default;

let apiPromise: Promise<MermaidApi> | undefined;
let lastThemeKey = "";
let fontsReady: Promise<unknown> | undefined;
let queue: Promise<unknown> = Promise.resolve();

function loadApi(): Promise<MermaidApi> {
  apiPromise ??= import("mermaid").then((m) => m.default);
  // 실패(청크 로드 실패 등)는 다음 번에 다시 시도한다
  apiPromise.catch(() => {
    apiPromise = undefined;
  });
  return apiPromise;
}

/** 소프트 태그 색 순서(계열 9색을 돌려 쓴다). 배경은 bg, 글자는 fg 토큰 */
const TAG_HUES = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"];

/** `#rrggbb` 값이면 밝기로 어두운 바탕인지 본다. 토큰이 다른 형식이면 밝은 바탕으로 친다 */
function isDarkHex(hex: string): boolean {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b < 128;
}

/**
 * 토큰 값을 읽는다. CSS 변수가 비어 있으면 Mermaid 기본값을 쓰도록 빈 문자열을 뺀다.
 * 글꼴은 측정(Mermaid가 글자 폭을 잰다)과 표시(SVG 안 글자)에 같은 값을 넘긴다. 글자 크기도 토큰에서 읽는다.
 */
function readTheme() {
  const cs = getComputedStyle(document.documentElement);
  const v = (name: string) => cs.getPropertyValue(`--${name}`).trim();
  const font = v("font-ui") || undefined;
  const fontSize = v("fs-ui") || undefined;
  // 그림 틀(ED-CodePreview 미리보기 · 차트 · 임베드)은 bg-elevated 바탕이라 글자색도 같은 쪽 토큰을 쓴다
  const vars: Record<string, string | undefined> = {
    background: v("bg-elevated"),
    fontFamily: font,
    fontSize,
    mainBkg: v("bg-elevated"),
    primaryColor: v("bg-elevated"),
    primaryTextColor: v("text-primary"),
    primaryBorderColor: v("border-strong"),
    secondaryColor: v("bg-subtle"),
    secondaryTextColor: v("text-primary"),
    tertiaryColor: v("bg-hover"),
    tertiaryTextColor: v("text-secondary"),
    lineColor: v("text-secondary"),
    actorLineColor: v("text-tertiary"),
    textColor: v("text-primary"),
    titleColor: v("text-primary"),
    nodeBorder: v("border-strong"),
    clusterBkg: v("bg-subtle"),
    clusterBorder: v("border-subtle"),
    edgeLabelBackground: v("bg-elevated"),
    noteBkgColor: v("bg-subtle"),
    noteTextColor: v("text-primary"),
    noteBorderColor: v("border-subtle"),
    actorBkg: v("bg-elevated"),
    actorBorder: v("border-strong"),
    actorTextColor: v("text-primary"),
    signalColor: v("text-secondary"),
    signalTextColor: v("text-primary"),
    attributeBackgroundColorOdd: v("bg-subtle"),
    attributeBackgroundColorEven: v("bg-elevated"),
    // ERD 줄 바탕(Mermaid 11+). 비우면 mainBkg를 75% 밝혀 다크에서 흰 줄이 된다
    rowOdd: v("bg-subtle"),
    rowEven: v("bg-elevated"),
    labelBoxBkgColor: v("bg-subtle"),
    labelBoxBorderColor: v("border-subtle"),
    labelTextColor: v("text-primary"),
    errorBkgColor: v("danger-soft"),
    errorTextColor: v("danger"),
  };
  // 마인드맵 가지: 루트는 강조 연한 색, 나머지는 소프트 태그 색을 차례로 쓴다
  vars.cScale0 = v("accent-soft");
  vars.cScaleLabel0 = v("accent");
  vars.cScalePeer0 = v("text-tertiary");
  TAG_HUES.forEach((hue, i) => {
    const bg = v(`c-${hue}-bg`);
    const fg = v(`c-${hue}-fg`);
    vars[`cScale${i + 1}`] = bg;
    vars[`cScaleLabel${i + 1}`] = fg;
    vars[`cScalePeer${i + 1}`] = v("text-tertiary");
  });
  const compact = Object.fromEntries(
    Object.entries(vars).filter((e): e is [string, string] => !!e[1]),
  );
  return {
    themeVariables: compact,
    // darkMode는 Mermaid가 파생 색(글자·선)을 고르는 기준이다. 바탕 밝기에 맞춘다
    darkMode: isDarkHex(v("bg-elevated")),
    fontFamily: font,
    // 가는 선: 연결선·마인드맵 가지 선을 얇게 한다
    // 마인드맵 뿌리: Mermaid는 git0에서 파생한 색을 써서 다크에서 검정이 된다 → 강조 연한 색으로 덮는다
    // 마인드맵 가지: 칸 배경(소프트 tint)은 선으로 보이지 않으니 글자 쪽 색을 선 색으로 쓴다
    themeCSS: `
      .edge-thickness-normal, .edge-thickness-thick, .edge-thickness-thin,
      .mindmap-edge, .section-edge-0, .section-edge-1, .section-edge-2, .section-edge-3,
      .section-edge-4, .section-edge-5, .section-edge-6, .section-edge-7, .section-edge-8,
      .section-edge-9, .section-edge-10, .section-edge-11 { stroke-width: 1px; }
      ${Array.from({ length: 12 }, (_, i) => `.section-edge-${i} { stroke: ${v(`c-${TAG_HUES[i % TAG_HUES.length]}-fg`) || v("text-tertiary")}; }`).join("\n")}
      .mindmap-edge { stroke: ${v("text-tertiary")}; }
      .section-root rect, .section-root path, .section-root circle, .section-root polygon { fill: ${v("accent-soft")} !important; }
      .section-root text { fill: ${v("accent")} !important; }
      .section-root span { color: ${v("accent")} !important; }
    `,
  };
}

function firstLine(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return (
    text
      .split("\n")
      .map((s) => s.trim())
      .find(Boolean) ?? ""
  );
}

/** Mermaid가 body에 남기는 임시 요소를 지운다 */
function cleanup(id: string) {
  for (const key of [`d${id}`, `i${id}`, id]) document.getElementById(key)?.remove();
}

async function run(code: string, id: string): Promise<MermaidResult> {
  let mermaid: MermaidApi;
  try {
    mermaid = await loadApi();
  } catch {
    return { ok: false, message: "" };
  }
  // 측정 글꼴이 로드되기 전에 그리면 폴백 글꼴 폭으로 상자를 잡아 글자가 잘린다 → 글꼴 로드를 기다린다
  await (fontsReady ??= document.fonts?.ready ?? Promise.resolve());
  const theme = readTheme();
  const key = JSON.stringify(theme);
  if (key !== lastThemeKey) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "base",
      ...theme,
    });
    lastThemeKey = key;
  }
  try {
    const { svg } = await mermaid.render(id, code);
    return { ok: true, svg };
  } catch (err) {
    return { ok: false, message: firstLine(err) };
  } finally {
    cleanup(id);
  }
}

/** 한 번에 하나씩 그린다. `id`는 DOM id로 쓸 수 있어야 한다(영문으로 시작). */
export function renderMermaid(code: string, id: string): Promise<MermaidResult> {
  const job = queue.then(() => run(code, id));
  queue = job.catch(() => undefined);
  return job;
}
