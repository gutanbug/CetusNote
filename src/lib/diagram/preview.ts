/**
 * 그림 미리보기 레지스트리 (ED-CodePreview). 언어와 글자로 종류를 고르고, 종류별 렌더러가 그림을 돌려준다.
 * 렌더러는 SVG 문자열 또는 마운트 함수 `(container) => cleanup` 중 하나를 돌려준다.
 * 차트(`chart`)는 컴포넌트 계층(`components/editor/chart-preview.ts`)이 `registerChartRenderer`로 등록한다.
 * lib가 components를 import하지 않으려고 등록 방식을 쓴다. 등록 전에는 「아직 그릴 수 없어요」.
 */
import { msg } from "@/lib/i18n";
import { ddlToMermaid, parseDdl } from "./ddl";
import { listToMindmap } from "./mindmap";
import { renderMermaid } from "./mermaid";

export type PreviewKind = "mermaid" | "erd" | "mindmap" | "chart";

export type PreviewOutput =
  { kind: "svg"; svg: string } | { kind: "mount"; mount: (container: HTMLElement) => () => void };

export type PreviewResult =
  { ok: true; output: PreviewOutput; notice?: string } | { ok: false; message: string };

const HAS_CREATE_TABLE = /\bCREATE\s+(?:(?:GLOBAL|LOCAL|TEMPORARY|TEMP|UNLOGGED)\s+)*TABLE\b/i;

/** `sql`은 CREATE TABLE이 있을 때만 ERD가 된다. 그 밖의 언어·빈 언어는 미리보기가 없다. */
export function previewKind(language: string | null | undefined, code: string): PreviewKind | null {
  switch ((language ?? "").toLowerCase()) {
    case "mermaid":
      return "mermaid";
    case "mindmap":
      return "mindmap";
    case "chart":
      return "chart";
    case "sql":
      return HAS_CREATE_TABLE.test(code) ? "erd" : null;
    default:
      return null;
  }
}

type Renderer = (code: string, id: string) => Promise<PreviewResult>;

const fromMermaid = async (code: string, id: string): Promise<PreviewResult> => {
  const r = await renderMermaid(code, id);
  if (!r.ok) return { ok: false, message: r.message };
  return { ok: true, output: { kind: "svg", svg: r.svg } };
};

type ChartRenderer = (code: string) => Promise<PreviewResult>;
let chartRenderer: ChartRenderer | undefined;

/** 차트 렌더러를 등록한다(코드 블록 모듈이 한 번 부른다). */
export function registerChartRenderer(render: ChartRenderer): void {
  chartRenderer = render;
}

const RENDERERS: Record<PreviewKind, Renderer> = {
  mermaid: (code, id) => fromMermaid(code, id),
  erd: async (code, id) => {
    const model = parseDdl(code);
    if (model.tables.length === 0) return { ok: false, message: msg().editor.codePreview.noTable };
    const r = await fromMermaid(ddlToMermaid(model), id);
    if (!r.ok || model.skipped === 0) return r;
    return { ...r, notice: msg().editor.codePreview.partial };
  },
  mindmap: async (code, id) => {
    const text = listToMindmap(code, msg().editor.codePreview.mindmapRoot);
    if (text === null) return { ok: false, message: msg().editor.codePreview.noItems };
    return fromMermaid(text, id);
  },
  chart: async (code) =>
    chartRenderer
      ? chartRenderer(code)
      : { ok: false, message: msg().editor.codePreview.unavailable },
};

/** `id`는 DOM id로 쓸 수 있어야 한다. 렌더마다 새 id를 주는 것을 권한다(Mermaid 임시 요소 충돌 방지). */
export function renderPreview(kind: PreviewKind, code: string, id: string): Promise<PreviewResult> {
  return RENDERERS[kind](code, id);
}
