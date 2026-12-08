import type { JSONContent } from "@tiptap/core";
import { DOMParser as PMDOMParser } from "@tiptap/pm/model";
import { normalizeDocCodeLanguages } from "@/lib/code-language";
import { editorSchema, MAX_IMPORT_IMAGES, sanitizeBody } from "./markdown-import";
import { imagesToFigures } from "./remote-images";

/**
 * Atlassian이 그린 HTML(Jira `renderedFields` · Confluence `export_view`) → 문서 (EDIT-47 · 48, external-links.md §3.4).
 * - 문서 스키마로 바꾸며 스크립트 · 스타일 · 이벤트 속성 · 위험한 주소를 버린다(`sanitizeBody`). HTML을 그대로 그리지 않는다.
 * - 상대 주소(`/wiki/…`, `/secure/…`)는 사이트 주소(base) 기준 절대 주소로 바꾼다.
 * - 이미지: "view"(읽기 창)는 `src`에 원래 주소를 둔다 — 창의 ImageSource.load가 `link_image`로 읽는다.
 *   "import"(노트로 가져오기)는 `remote` 자리로 남긴다 — 페이지의 이미지 내려받기가 assets로 옮긴다(EDIT-24와 같은 길).
 * - 이모티콘 · 사용자 아바타 같은 작은 그림은 버린다.
 */
export function atlassianHtmlToDoc(
  html: string,
  { base, mode }: { base: string; mode: "view" | "import" },
): JSONContent {
  const parsed = new window.DOMParser().parseFromString(html, "text/html");
  const body = parsed.body;
  for (const img of body.querySelectorAll(
    "img.emoticon, img[data-emoticon-name], img.user-avatar, img.userLogo, img.icon",
  ))
    img.remove();
  for (const el of body.querySelectorAll<HTMLElement>("[href], [src]")) {
    for (const name of ["href", "src"] as const) {
      const v = el.getAttribute(name);
      if (v === null) continue;
      const abs = absolute(v, base);
      if (abs) el.setAttribute(name, abs);
      else el.removeAttribute(name);
    }
  }
  sanitizeBody(body);
  imagesToFigures(body, { max: MAX_IMPORT_IMAGES });
  if (mode === "view") {
    for (const figure of body.querySelectorAll<HTMLElement>("figure[data-remote]")) {
      figure.setAttribute("data-src", figure.getAttribute("data-remote")!);
      figure.removeAttribute("data-remote");
    }
  }
  for (const p of body.querySelectorAll("p"))
    if (!p.textContent?.trim() && !p.querySelector("img, br")) p.remove();
  const doc = PMDOMParser.fromSchema(editorSchema()).parse(body).toJSON() as JSONContent;
  return normalizeDocCodeLanguages(doc);
}

/** base 기준 절대 주소. 앵커(`#…`)와 해석할 수 없는 주소는 null */
function absolute(v: string, base: string): string | null {
  const t = v.trim();
  if (!t || t.startsWith("#")) return null;
  try {
    return new URL(t, base).href;
  } catch {
    return null;
  }
}

/** 문서가 비었는가 (글자 · 그림 · 표가 하나도 없다) */
export function isEmptyDoc(doc: JSONContent): boolean {
  const walk = (n: JSONContent): boolean =>
    (n.type === "text" && !!n.text?.trim()) ||
    (n.type !== "paragraph" && n.type !== "doc" && n.type !== "text" && !n.content) ||
    (n.content ?? []).some(walk);
  return !walk(doc);
}

/** 그 URL의 사이트 주소(`https://host`) — 상대 주소를 풀 때 base로 쓴다 */
export function siteBaseOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "https://invalid.invalid";
  }
}
