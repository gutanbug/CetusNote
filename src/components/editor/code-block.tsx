import type { Attribute } from "@tiptap/core";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import type { NodeViewRendererProps } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { Check, ChevronDown, Code, Columns2, Copy, Eye, type LucideIcon } from "lucide-react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { focusRing, press } from "@/components/ui/styles";
import {
  AUTO_LANGUAGE,
  CODE_LANGUAGES,
  detectLanguage,
  languageLabel,
  lowlight,
  normalizeLanguage,
  storedLanguage,
} from "@/lib/code-language";
import { cn } from "@/lib/utils";
import { incrementalLowlight } from "./code-highlight";
import { msg } from "@/lib/i18n";
import {
  previewKind,
  registerChartRenderer,
  renderPreview,
  type PreviewKind,
} from "@/lib/diagram/preview";
import { renderChartPreview } from "./chart-preview";

// 차트 미리보기는 지연 로드되는 차트 컴포넌트를 쓰므로 등록만 여기서 한다
registerChartRenderer(renderChartPreview);

export { CODE_LANGUAGES, lowlight, normalizeLanguage };

export type CodeView = "code" | "split" | "preview";
export const CODE_VIEWS: readonly CodeView[] = ["code", "split", "preview"];

/** 저장된 보기 값을 세 가지 중 하나로 맞춘다. 없거나 모르는 값은 코드 보기다 */
export function normalizeView(value: unknown): CodeView {
  return value === "split" || value === "preview" ? value : "code";
}

const VIEW_ICONS: Record<CodeView, LucideIcon> = { code: Code, split: Columns2, preview: Eye };

/**
 * 아이콘(꺾쇠·복사·확인)은 lucide-react로 그리되, React 루트는 블록에 마우스·포커스·선택이 갈 때 한 번만 만든다.
 * 문서가 열릴 때 블록마다 루트를 만들면 10k 블록에서 열기가 몇 분 걸린다 (SYS-11).
 */
function BlockChrome({
  copied,
  chevronSlot,
  iconSlot,
  viewSlots,
}: {
  copied: boolean;
  chevronSlot: HTMLElement;
  iconSlot: HTMLElement;
  viewSlots: Record<CodeView, HTMLElement>;
}) {
  return (
    <>
      {createPortal(
        <ChevronDown
          strokeWidth={1.5}
          aria-hidden="true"
          className="pointer-events-none size-3.5 text-tertiary"
        />,
        chevronSlot,
      )}
      {createPortal(
        copied ? (
          <Check strokeWidth={1.5} aria-hidden="true" />
        ) : (
          <Copy strokeWidth={1.5} aria-hidden="true" />
        ),
        iconSlot,
      )}
      {CODE_VIEWS.map((v) => {
        const Icon = VIEW_ICONS[v];
        return createPortal(<Icon key={v} strokeWidth={1.5} aria-hidden="true" />, viewSlots[v], v);
      })}
    </>
  );
}

const SELECT_CLASS = cn(
  "col-start-1 row-start-1 h-6 w-full appearance-none rounded-pill bg-transparent pr-6 pl-2 text-label text-secondary hover:bg-hover disabled:opacity-100 force-hover:bg-hover",
  focusRing,
);
const VIEW_STEP_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]);
const COPY_CLASS = cn(
  "inline-grid size-6 shrink-0 place-items-center rounded-pill text-secondary",
  "hover:bg-active hover:text-primary force-hover:bg-active force-hover:text-primary",
  "disabled:pointer-events-none disabled:opacity-35 aria-pressed:text-accent data-[on=true]:text-accent",
  "[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  focusRing,
  press,
);
const VIEW_BUTTON_CLASS = cn(
  "inline-grid size-6 shrink-0 place-items-center rounded-pill text-secondary",
  "hover:bg-hover hover:text-primary force-hover:bg-hover force-hover:text-primary",
  "disabled:pointer-events-none disabled:opacity-35 aria-checked:bg-accent-soft aria-checked:text-accent",
  "[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  focusRing,
  press,
);
const PREVIEW_CLASS = cn(
  "min-w-0 overflow-auto rounded-md border border-subtle bg-elevated p-3 text-secondary outline-none",
  focusRing,
);

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

/**
 * ED-CodeBlock 노드 뷰 — React를 쓰지 않는 DOM 노드 뷰.
 * 언어 선택(목록은 처음 열 때 채운다), 복사, 자동 감지 표시를 DOM으로 직접 그린다.
 * 본문은 `code`가 맡고 하이라이트 장식(incrementalLowlight)은 그 안에 붙는다.
 */
type LanguageFix = { pos: () => number | undefined; language: string | null };
const pendingFixes = new WeakMap<NodeViewRendererProps["editor"], LanguageFix[]>();

/** 저장된 언어 이름 고치기를 모아 다음 마이크로태스크에 한 트랜잭션으로 보낸다 */
function queueLanguageFix(
  editor: NodeViewRendererProps["editor"],
  pos: () => number | undefined,
  language: string | null,
) {
  const list = pendingFixes.get(editor);
  if (list) {
    list.push({ pos, language });
    return;
  }
  pendingFixes.set(editor, [{ pos, language }]);
  queueMicrotask(() => {
    const fixes = pendingFixes.get(editor) ?? [];
    pendingFixes.delete(editor);
    if (editor.isDestroyed) return;
    editor.commands.command(({ tr }) => {
      let changed = false;
      for (const fix of fixes) {
        const at = fix.pos();
        if (typeof at !== "number") continue;
        // 속성만 바꾸므로 위치가 밀리지 않는다
        const current = tr.doc.nodeAt(at);
        if (!current || current.type.name !== "codeBlock") continue;
        if (current.attrs.language === fix.language) continue;
        tr.setNodeMarkup(at, undefined, { ...current.attrs, language: fix.language });
        changed = true;
      }
      // 여는 중에 생기는 정리라 실행 취소 기록에 남기지 않는다
      if (changed) tr.setMeta("addToHistory", false);
      return changed;
    });
  });
}

/** 캡션 크기 토큰(px 숫자)을 읽는다. 그림 글자가 이보다 작아지면 안 된다 */
function captionPx(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--fs-caption");
  return parseFloat(raw) || 13;
}

/**
 * Mermaid가 잰 글자 폭이 실제보다 좁을 때(WKWebView에서 10% 안팎) 레이블 끝 글자가 잘린다 —
 * `foreignObject`는 넘친 부분을 가린다. 그린 뒤에 실제 폭을 재서 모자란 틀만 가운데 기준으로 넓힌다.
 */
function widenLabels(host: HTMLElement) {
  for (const fo of host.querySelectorAll<SVGForeignObjectElement>("svg foreignObject")) {
    const inner = fo.firstElementChild;
    const attr = fo.width.baseVal.value;
    const shown = fo.getBoundingClientRect().width;
    if (!inner || !attr || !shown) continue;
    const range = document.createRange();
    range.selectNodeContents(inner);
    // 화면 폭 → SVG 좌표 폭
    const need = (range.getBoundingClientRect().width * attr) / shown;
    if (need <= attr + 0.5) continue;
    const grow = Math.ceil(need - attr) + 1;
    fo.setAttribute("width", String(attr + grow));
    fo.setAttribute("x", String(fo.x.baseVal.value - grow / 2));
  }
}

/**
 * Mermaid SVG의 표시 폭을 정한다(ED-CodePreview).
 * - 자연 폭 이하면 자연 크기로 가운데 둔다(줄여서 키우지 않는다).
 * - 자연 폭이 넓으면 칸 너비에 맞추되, 글자가 캡션 크기 아래로 줄 때만 맞춘다.
 * - 그 밖에는 자연 크기로 두고 칸을 가로 스크롤한다.
 * 폭은 viewBox(Mermaid가 잰 자연 크기)에서 읽는다.
 */
function fitDiagram(host: HTMLElement) {
  const svg = host.querySelector("svg");
  if (!svg) return;
  const natural = svg.viewBox.baseVal.width;
  const avail = host.clientWidth;
  if (!natural || !avail) return;
  const labelPx = parseFloat(getComputedStyle(svg).fontSize) || captionPx();
  const scale = Math.min(1, avail / natural);
  svg.style.maxWidth = "none";
  svg.style.width = scale < 1 && scale * labelPx >= captionPx() ? "100%" : `${natural}px`;
}

function codeBlockView({ node: initial, editor, getPos }: NodeViewRendererProps) {
  let node = initial;
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let detectTimer: ReturnType<typeof setTimeout> | undefined;
  let optionsReady = false;
  let lastText: string | null = null;
  let detected: string | undefined;
  let destroyed = false;

  const selectId = `sn-code-lang-${Math.random().toString(36).slice(2, 10)}`;
  const dom = el("div", "sn-codeblock @container");
  const bar = el("div", "sn-codeblock-bar");
  bar.contentEditable = "false";
  const label = el("label", "sr-only");
  label.htmlFor = selectId;
  label.textContent = msg().editor.codeBlock.languageLabel;
  const wrap = el("span", "relative inline-grid");
  const sizer = el(
    "span",
    "invisible col-start-1 row-start-1 h-6 px-2 pr-6 text-label leading-6 whitespace-pre",
  );
  sizer.setAttribute("aria-hidden", "true");
  const select = el("select", SELECT_CLASS);
  select.id = selectId;
  select.spellcheck = false;
  const chevron = el("span", "pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2");
  const spacer = el("span", "flex-1");
  const status = el("span", "text-label text-secondary");
  status.setAttribute("aria-live", "polite");
  const copyBtn = el("button", COPY_CLASS);
  copyBtn.type = "button";
  copyBtn.setAttribute("data-press", "");
  copyBtn.setAttribute("aria-label", msg().editor.codeBlock.copy);
  // 아이콘만 있는 버튼도 보기 버튼처럼 title(툴팁)을 단다
  copyBtn.title = msg().editor.codeBlock.copy;
  const copyIcon = el("span", "inline-grid place-items-center");
  copyBtn.append(copyIcon);
  const pre = el("pre");
  pre.spellcheck = false;
  const code = el("code");

  // ── 그림 미리보기 (ED-CodePreview): 보기 전환 · 그림 틀 ──
  const body = el("div", "grid gap-2");
  const preview = el("div", PREVIEW_CLASS);
  preview.contentEditable = "false";
  preview.tabIndex = 0;
  preview.setAttribute("role", "group");
  preview.setAttribute("aria-label", msg().editor.codePreview.previewLabel);
  preview.hidden = true;
  // 칸은 PREVIEW_CLASS(overflow-auto)가 맡아 키보드로 스크롤된다. 자식은 auto 여백으로 가운데 둔다
  const svgHost = el("div", "flex [&_svg]:m-auto [&_svg]:h-auto [&_svg]:shrink-0");
  const fitObserver =
    typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver(() => {
          if (svgHost.dataset.fit === "mermaid") fitDiagram(svgHost);
        });
  fitObserver?.observe(svgHost);
  const note = el("p", "text-label text-tertiary");
  note.setAttribute("role", "status");
  // 오류 줄은 그림 틀과 연결한다. aria-describedby는 오류가 보일 때만 단다
  note.id = `sn-code-note-${Math.random().toString(36).slice(2, 10)}`;
  preview.append(svgHost, note);
  const viewGroup = el("div", "inline-flex items-center gap-0.5");
  viewGroup.setAttribute("role", "radiogroup");
  viewGroup.setAttribute("aria-label", msg().editor.codePreview.viewGroup);
  viewGroup.hidden = true;
  const viewSlots = {} as Record<CodeView, HTMLElement>;
  const viewButtons = CODE_VIEWS.map((v) => {
    const button = el("button", VIEW_BUTTON_CLASS);
    button.type = "button";
    button.setAttribute("role", "radio");
    button.setAttribute("data-press", "");
    const name = msg().editor.codePreview.views[v];
    button.setAttribute("aria-label", name);
    button.title = name;
    button.dataset.view = v;
    const icon = el("span", "inline-grid place-items-center");
    button.append(icon);
    viewSlots[v] = icon;
    button.addEventListener("click", () => setView(v));
    button.addEventListener("keydown", (e) => {
      // ↑↓도 ←→와 같이 다음·이전 보기로 옮긴다 (라디오 그룹의 세로 조작 대응)
      if (!VIEW_STEP_KEYS.has(e.key)) return;
      e.preventDefault();
      const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1;
      const next =
        CODE_VIEWS[(CODE_VIEWS.indexOf(v) + step + CODE_VIEWS.length) % CODE_VIEWS.length]!;
      setView(next);
      viewGroup.querySelector<HTMLElement>(`[data-view="${next}"]`)?.focus();
    });
    viewGroup.append(button);
    return button;
  });
  let view: CodeView = "code";
  let kind: PreviewKind | null = null;
  let visible = false;
  let hasDrawing = false;
  let renderTimer: ReturnType<typeof setTimeout> | undefined;
  let renderSeq = 0;
  let diagramSeq = 0;
  let lastKey: string | null = null;
  let unmount: (() => void) | undefined;
  let io: IntersectionObserver | undefined;
  let themeObserver: MutationObserver | undefined;
  const diagramId = `sn-dg-${Math.random().toString(36).slice(2, 10)}`;

  wrap.append(sizer, select, chevron);
  bar.append(label, wrap, viewGroup, spacer, status, copyBtn);
  pre.append(code);
  body.append(pre, preview);
  dom.append(bar, body);

  const autoLabel = () =>
    detected
      ? msg().editor.codeBlock.autoDetectWith(languageLabel(detected))
      : msg().editor.codeBlock.autoDetect;
  const attrLanguage = () => node.attrs.language as string | null;

  /** 목록을 채우기 전에는 현재 언어 한 칸만 둔다. 펼칠 때 전체 목록을 채운다. */
  function paintOptions() {
    const language = normalizeLanguage(attrLanguage());
    const auto = language === AUTO_LANGUAGE;
    if (!optionsReady) {
      select.replaceChildren();
      const only = new Option(auto ? autoLabel() : languageLabel(language), language);
      select.append(only);
    } else {
      const first = select.options[0];
      if (first && first.value === AUTO_LANGUAGE) first.textContent = autoLabel();
    }
    select.value = language;
    select.disabled = !editor.isEditable;
    sizer.textContent = auto ? autoLabel() : languageLabel(language);
    code.className = `language-${auto ? (detected ?? "plaintext") : language}`;
  }

  function fillOptions() {
    if (optionsReady) return;
    optionsReady = true;
    const language = normalizeLanguage(attrLanguage());
    select.replaceChildren(
      new Option(autoLabel(), AUTO_LANGUAGE),
      ...CODE_LANGUAGES.map((l) => new Option(l.label, l.value)),
    );
    select.value = language;
  }

  function setLanguage(value: string | null) {
    const pos = getPos();
    if (typeof pos !== "number") return;
    editor.commands.command(({ tr }) => {
      const current = tr.doc.nodeAt(pos);
      if (!current) return false;
      tr.setNodeMarkup(pos, undefined, { ...current.attrs, language: value });
      return true;
    });
  }

  /** 보기 전환은 문서 속성 변경이다. 언어 변경과 같은 일반 트랜잭션(실행 취소 기록에 남는다) */
  function setView(next: CodeView) {
    if (!editor.isEditable) return;
    const pos = getPos();
    if (typeof pos !== "number") return;
    editor.commands.command(({ tr }) => {
      const current = tr.doc.nodeAt(pos);
      if (!current || normalizeView(current.attrs.view) === next) return false;
      tr.setNodeMarkup(pos, undefined, { ...current.attrs, view: next });
      return true;
    });
  }

  /** 그림을 두 번 누르거나 Enter: 나란히 보기로 바꾸고 코드에 커서를 둔다 */
  function editCode() {
    if (!editor.isEditable) return;
    const pos = getPos();
    setView("split");
    if (typeof pos === "number")
      editor
        .chain()
        .setTextSelection(pos + 1)
        .focus()
        .run();
  }
  preview.addEventListener("dblclick", editCode);
  preview.addEventListener("keydown", (e) => {
    // 넘치는 그림은 화살표 키로 훑는다 (미리보기 칸이 포커스를 받는 스크롤 영역이다)
    const step = 48;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = moves[e.key];
    if (move) {
      e.preventDefault();
      preview.scrollBy(move[0], move[1]);
      return;
    }
    if (e.key !== "Enter") return;
    e.preventDefault();
    editCode();
  });

  function normalizeStoredLanguage() {
    if (!editor.isEditable) return;
    const raw = attrLanguage();
    const language = normalizeLanguage(raw);
    const auto = language === AUTO_LANGUAGE;
    if (auto ? raw !== null : raw !== language) {
      // 줄임말·모르는 언어는 저장 값도 목록 이름으로 바꾼다 (자동 감지는 null로 둔다)
      // 열 때 여러 블록이 한꺼번에 고치므로 한 트랜잭션으로 모은다 (SYS-11).
      // 블록마다 따로 보내면 블록 수만큼 하이라이트 전체 재계산·저장 비교가 돌아 큰 문서가 수십 초 멈춘다
      queueLanguageFix(editor, () => (destroyed ? undefined : getPos()), auto ? null : language);
    }
  }

  /** 자동 감지는 입력이 잦아도 화면이 밀리지 않게 늦춰서 추측한다 */
  function scheduleDetect(delay: number) {
    clearTimeout(detectTimer);
    detectTimer = setTimeout(() => {
      if (destroyed) return;
      const text = node.textContent;
      const next = attrLanguage() === null ? detectLanguage(text) : undefined;
      if (next === detected) return;
      detected = next;
      lastText = text;
      paintOptions();
    }, delay);
  }

  function setCopied(value: boolean) {
    copiedNow = value;
    dom.toggleAttribute("data-copied", value);
    if (value) copyBtn.setAttribute("data-on", "true");
    else copyBtn.removeAttribute("data-on");
    status.textContent = value ? msg().editor.codeBlock.copied : "";
    if (chromeRoot)
      chromeRoot.render(
        <BlockChrome
          copied={copiedNow}
          chevronSlot={chevron}
          iconSlot={copyIcon}
          viewSlots={viewSlots}
        />,
      );
  }

  /** 꺾쇠·복사 아이콘의 React 루트 — 처음 마우스·포커스·선택이 갈 때 한 번 만든다 */
  let chromeRoot: Root | undefined;
  let copiedNow = false;
  function ensureChrome() {
    if (chromeRoot || destroyed) return;
    // 루트 컨테이너는 떼어 둔다. 실제 출력은 아래 슬롯으로 포털이 보낸다
    chromeRoot = createRoot(document.createElement("div"));
    chromeRoot.render(
      <BlockChrome
        copied={copiedNow}
        chevronSlot={chevron}
        iconSlot={copyIcon}
        viewSlots={viewSlots}
      />,
    );
  }
  const onHover = () => ensureChrome();
  dom.addEventListener("pointerenter", onHover);
  dom.addEventListener("focusin", onHover);

  // ── 미리보기: 종류 · 보기 · 감시 ──
  const currentKind = () => previewKind(normalizeLanguage(attrLanguage()), node.textContent);

  function attachWatchers() {
    // 읽기 전용(버전 기록 · 인쇄)은 화면 감시 없이 바로 그린다. 인쇄 경로는 스크롤 감시가 발화하지 않을 수 있다
    // 라이트/다크·강조색이 바뀌면 열린 그림을 새 토큰으로 다시 그린다
    themeObserver = new MutationObserver(() => {
      lastKey = null;
      scheduleRender(0);
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-accent"],
    });
    if (!editor.isEditable) {
      visible = true;
      // 인쇄 · PDF 화면(print-ready.ts)은 data-status="loading"이 없어질 때까지 기다린다
      if (kind && view !== "code") svgHost.dataset.status = "loading";
      scheduleRender(0);
      return;
    }
    io = new IntersectionObserver(
      (entries) => {
        visible = entries.some((e) => e.isIntersecting);
        if (visible) scheduleRender(0);
      },
      { rootMargin: "240px 0px" },
    );
    io.observe(dom);
  }

  function detachWatchers() {
    io?.disconnect();
    io = undefined;
    themeObserver?.disconnect();
    themeObserver = undefined;
    visible = false;
  }

  function setNote(text: string, danger: boolean) {
    note.textContent = text;
    note.classList.toggle("text-danger", danger);
    note.classList.toggle("text-tertiary", !danger);
    if (danger) preview.setAttribute("aria-describedby", note.id);
    else preview.removeAttribute("aria-describedby");
  }

  /** 보기 · 종류 · 버튼 상태를 노드 속성과 맞춘다. 종류가 바뀌면 그림 상태를 비운다 */
  function paintView() {
    const nextKind = currentKind();
    const kindChanged = nextKind !== kind;
    if (kindChanged) {
      kind = nextKind;
      lastKey = null;
      hasDrawing = false;
      unmount?.();
      unmount = undefined;
      svgHost.replaceChildren();
      setNote("", false);
      detachWatchers();
      if (kind) attachWatchers();
    }
    view = normalizeView(node.attrs.view);
    const effective: CodeView = kind ? view : "code";
    dom.dataset.view = effective;
    pre.hidden = effective === "preview";
    preview.hidden = effective === "code" || !kind;
    body.classList.toggle("@md:grid-cols-2", effective === "split");
    viewGroup.hidden = !kind;
    if (kind) {
      ensureChrome();
      for (const button of viewButtons) {
        const on = button.dataset.view === effective;
        button.setAttribute("aria-checked", String(on));
        button.tabIndex = on ? 0 : -1;
        button.disabled = !editor.isEditable;
      }
    }
    if (kindChanged && kind) scheduleRender(0);
  }

  function scheduleRender(delay: number) {
    clearTimeout(renderTimer);
    if (destroyed || !kind || view === "code") return;
    renderTimer = setTimeout(() => void runRender(), delay);
  }

  /** 화면 근처에 올 때만 그린다. 같은 글자면 다시 그리지 않는다 */
  async function runRender() {
    const k = kind;
    if (destroyed || !k || !visible || view === "code") {
      delete svgHost.dataset.status;
      return;
    }
    const text = node.textContent;
    if (text === lastKey) {
      delete svgHost.dataset.status;
      return;
    }
    if (!text.trim()) {
      delete svgHost.dataset.status;
      unmount?.();
      unmount = undefined;
      svgHost.replaceChildren();
      hasDrawing = false;
      lastKey = text;
      setNote(msg().editor.codePreview.empty, false);
      return;
    }
    const seq = ++renderSeq;
    if (!hasDrawing) setNote(msg().editor.codePreview.rendering, false);
    const result = await renderPreview(k, text, `${diagramId}-${++diagramSeq}`);
    if (destroyed || seq !== renderSeq) return;
    lastKey = text;
    delete svgHost.dataset.status;
    if (!result.ok) {
      // 마지막으로 성공한 그림은 흐리게 남긴다
      svgHost.classList.toggle("opacity-40", hasDrawing);
      setNote(msg().editor.codePreview.error(result.message), true);
      return;
    }
    svgHost.classList.remove("opacity-40");
    unmount?.();
    unmount = undefined;
    if (result.output.kind === "svg") {
      // Mermaid(strict)가 만든 SVG만 이 자리에 넣는다. 사용자 글자는 여기서 HTML로 넣지 않는다
      svgHost.innerHTML = result.output.svg;
      svgHost.dataset.fit = "mermaid";
      widenLabels(svgHost);
      fitDiagram(svgHost);
    } else {
      delete svgHost.dataset.fit;
      svgHost.replaceChildren();
      unmount = result.output.mount(svgHost);
    }
    hasDrawing = true;
    setNote(result.notice ?? "", false);
  }

  select.addEventListener("pointerdown", fillOptions);
  select.addEventListener("focus", fillOptions);
  select.addEventListener("keydown", fillOptions, { once: true });
  select.addEventListener("change", () => {
    if (!editor.isEditable) return;
    const v = select.value;
    setLanguage(v === AUTO_LANGUAGE ? null : v);
  });
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(node.textContent);
      setCopied(true);
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
      status.textContent = msg().editor.codeBlock.copyFailed;
    }
  });

  paintOptions();
  normalizeStoredLanguage();
  if (attrLanguage() === null) scheduleDetect(0);
  paintView();

  return {
    dom,
    contentDOM: code,
    update(next: typeof node) {
      if (next.type !== node.type) return false;
      const textChanged = next.textContent !== lastText;
      const viewBefore = view;
      node = next;
      if (textChanged && attrLanguage() === null) scheduleDetect(150);
      paintOptions();
      normalizeStoredLanguage();
      paintView();
      if (textChanged) scheduleRender(300);
      else if (view !== viewBefore) scheduleRender(0);
      return true;
    },
    ignoreMutation(m: { type: string; target: Node }) {
      if (m.type === "selection") return !code.contains(m.target);
      if (m.target === code) return m.type === "attributes";
      return !code.contains(m.target);
    },
    stopEvent(event: Event) {
      const t = event.target;
      return t instanceof Node && (bar.contains(t) || preview.contains(t));
    },
    selectNode() {
      dom.classList.add("ProseMirror-selectednode");
      ensureChrome();
    },
    deselectNode() {
      dom.classList.remove("ProseMirror-selectednode");
    },
    destroy() {
      destroyed = true;
      fitObserver?.disconnect();
      clearTimeout(copyTimer);
      clearTimeout(detectTimer);
      clearTimeout(renderTimer);
      detachWatchers();
      unmount?.();
      unmount = undefined;
      const root = chromeRoot;
      chromeRoot = undefined;
      // 편집 중 PM이 노드를 지우는 순서와 React 렌더가 겹치지 않게 한 틱 뒤에 내린다
      if (root) queueMicrotask(() => root.unmount());
    },
  };
}

/** 에디터의 편집 가능 상태가 바뀌면 열린 모든 언어 선택의 disabled를 맞춘다 (생성 시점은 노드 뷰가 맞춘다) */
const codeBlockEditable = new Plugin({
  view() {
    let last: boolean | undefined;
    return {
      update(view) {
        if (view.editable === last) return;
        last = view.editable;
        view.dom
          .querySelectorAll<HTMLSelectElement>(".sn-codeblock select")
          .forEach((s) => (s.disabled = !view.editable));
      },
    };
  },
});

/** ED-CodeBlock — 언어 선택(기본은 자동 감지), lowlight 하이라이트, 복사. ``` 로 만든다. */
export const CodeBlock = CodeBlockLowlight.extend({
  addAttributes() {
    // HTML에서 읽을 때(붙여넣기 등)도 줄임말을 목록 이름으로 바꿔서, 열 때 고치는 트랜잭션이 생기지 않게 한다 (SYS-11)
    const parent: Record<string, Attribute> = this.parent?.() ?? {};
    const language: Attribute = parent.language ?? { default: null };
    return {
      ...parent,
      language: {
        ...language,
        parseHTML: (element: HTMLElement) => {
          const raw = language.parseHTML ? language.parseHTML.call(this, element) : null;
          return storedLanguage(raw);
        },
      },
      // 그림 보기(EDIT-42~44). 없으면 code. 문서 JSON과 HTML 모두 data-view로 남는다
      view: {
        default: "code",
        parseHTML: (element: HTMLElement) => normalizeView(element.getAttribute("data-view")),
        renderHTML: (attrs) =>
          attrs.view === "split" || attrs.view === "preview" ? { "data-view": attrs.view } : {},
      },
    };
  },
  addNodeView() {
    return (props) => codeBlockView(props);
  },
  addProseMirrorPlugins() {
    // Tiptap 기본 lowlight 플러그인(키 `lowlight$`)은 입력마다 문서 전체를 훑는다. 바뀐 블록만 칠하는 것으로 바꾼다 (SYS-11)
    // 플러그인의 키는 타입에 없어서 내부 값(`key`)을 문자열로 읽는다
    const rest = (this.parent?.() ?? []).filter(
      (p) => !String((p as { key?: unknown }).key).startsWith("lowlight$"),
    );
    return [
      ...rest,
      incrementalLowlight({ name: this.name, lowlight, defaultLanguage: null }),
      codeBlockEditable,
    ];
  },
}).configure({
  lowlight,
  // null = 자동 감지. 플러그인은 언어가 없으면 highlightAuto로 칠한다
  defaultLanguage: null,
  enableTabIndentation: true,
  tabSize: 2,
});
