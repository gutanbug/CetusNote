import * as React from "react";
import { createPortal } from "react-dom";
import type { Editor, JSONContent } from "@tiptap/core";
import { useStore } from "zustand";
import {
  CONFLICT_SLOT_ATTR,
  ConflictDecorations,
  setConflictBlocks,
  type ConflictBlock,
} from "@/components/editor/conflict-decorations";
import { DiffView } from "@/components/editor/sync-diff-view";
import { PropConflict, type PropConflictSide } from "@/components/editor/sync-prop-conflict";
import {
  ConflictCard,
  type ConflictCardChoice,
  type ConflictCardKind,
} from "@/components/editor/sync-conflict-card";
import { NoteEditor } from "@/components/editor/note-editor";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { toast } from "@/components/ui/toast";
import { conflictStore, alignBlocks, syncErrorText } from "@/features/sync";
import {
  allPicked,
  applyPicks,
  defaultPicks,
  conflictKeyAction,
  isBlock,
  isField,
  nextConflict,
  prevConflict,
} from "@/features/sync/conflict-picks";
import { embedHost, linkPreviewHost } from "@/features/links";
import { useSession } from "@/features/session";
import { BLOCK_ID_ATTR, newBlockId } from "@/lib/block-ids";
import { normalizeDocCodeLanguages } from "@/lib/code-language";
import { formatAgo } from "@/lib/format-date";
import { useMessages } from "@/lib/i18n";
import type { Page } from "@/lib/storage";
import type {
  ConflictItem,
  ConflictPick,
  ConflictSession,
  ConflictWholePage,
} from "@/lib/storage/types";
import { createSubpageOf } from "./actions";
import {
  openEditorLink,
  usePageAttachments,
  usePageBreadcrumb,
  usePageImages,
  usePageMentions,
  usePageSubpages,
} from "./page-editing";

/**
 * 충돌 해결 화면 (SYNC-07, sync.md §11.2–11.3). 해결 중인 페이지에서 본문 편집기를 대신한다.
 * 합친 결과는 일반 편집기와 같은 설정으로 만들고, 블록 충돌 카드만 충돌 자리에 붙인다.
 * 저장할 때는 편집기 문서(글)와 속성 고른 값으로 최종 페이지를 만든다.
 */

const EXTRA_EXTENSIONS = [ConflictDecorations];
type Slot = { path: string; el: HTMLElement };

const bidOf = (path: string) => path.slice("block:".length);

/** 세션 객체가 바뀌었는지 (고른 값만 바뀌면 같은 합친 결과라 편집기를 다시 만들지 않는다) */
const genIds = new WeakMap<object, number>();
let genSeq = 0;
const genOf = (o: object): number => {
  let g = genIds.get(o);
  if (g === undefined) {
    g = ++genSeq;
    genIds.set(o, g);
  }
  return g;
};

const sameSlots = (a: Slot[], b: Slot[]) =>
  a.length === b.length && a.every((s, i) => s.path === b[i]!.path && s.el === b[i]!.el);

/** 블록 노드의 글자만 모아 짧게 보여 준다 */
function nodeText(node: JSONContent | null | undefined): string {
  if (!node) return "";
  if (typeof node.text === "string") return node.text;
  return (node.content ?? []).map(nodeText).join(" ").replace(/\s+/g, " ").trim();
}

function findBlock(editor: Editor, bid: string): { pos: number; size: number } | null {
  let hit: { pos: number; size: number } | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (hit) return false;
    if (node.attrs?.[BLOCK_ID_ATTR] === bid) {
      hit = { pos, size: node.nodeSize };
      return false;
    }
    return true;
  });
  return hit;
}

/** 충돌 자리의 블록을 nodes로 바꾼다 (없으면 문서 끝에 붙인다, nodes가 비면 지운다) */
function replaceBlock(editor: Editor, bid: string, nodes: JSONContent[]) {
  const hit = findBlock(editor, bid);
  const tr = editor.state.tr;
  const pm = nodes.map((n) => editor.schema.nodeFromJSON(n));
  if (hit) {
    if (pm.length) tr.replaceWith(hit.pos, hit.pos + hit.size, pm);
    else tr.delete(hit.pos, hit.pos + hit.size);
  } else if (pm.length) {
    tr.insert(tr.doc.content.size, pm);
  } else {
    return;
  }
  editor.view.dispatch(tr);
}

function removeBlock(editor: Editor, bid: string) {
  const hit = findBlock(editor, bid);
  if (hit) editor.view.dispatch(editor.state.tr.delete(hit.pos, hit.pos + hit.size));
}

function blockJSON(editor: Editor, bid: string): JSONContent | null {
  const hit = findBlock(editor, bid);
  return hit ? (editor.state.doc.nodeAt(hit.pos)?.toJSON() as JSONContent) : null;
}

/**
 * 블록 충돌 한 건을 고른다. 편집기 문서를 고른 내용으로 바꾸고 고른 값을 돌려준다.
 * 자리(anchor) 블록은 충돌 bid를 그대로 써 카드가 같은 자리에 남게 한다.
 * 둘 다·직접 고치기는 두 번째 블록(새 bid)을 덧붙이고 extras에 기억해 다음에 치운다.
 */
function pickBlock(
  editor: Editor,
  c: ConflictItem,
  choice: ConflictCardChoice,
  extras: Map<string, string>,
): ConflictPick {
  const anchor = bidOf(c.path);
  const prevExtra = extras.get(c.path);
  if (prevExtra) {
    removeBlock(editor, prevExtra);
    extras.delete(c.path);
  }
  const ours = c.ours as JSONContent | null;
  const theirs = c.theirs as JSONContent | null;
  const withBid = (n: JSONContent, bid: string): JSONContent => ({
    ...n,
    attrs: { ...n.attrs, [BLOCK_ID_ATTR]: bid },
  });

  if (choice === "ours" || choice === "theirs") {
    const src = choice === "ours" ? ours : theirs;
    replaceBlock(editor, anchor, src ? [withBid(src, anchor)] : []);
    return { choice };
  }

  // 둘 다 · 직접 고치기: 두 내용을 나란히 둔다
  const nodes: JSONContent[] = [];
  const first = ours ?? theirs;
  if (first) nodes.push(withBid(first, anchor));
  if (ours && theirs) {
    const second = newBlockId();
    extras.set(c.path, second);
    nodes.push(withBid(theirs, second));
  }
  replaceBlock(editor, anchor, nodes);
  if (choice === "both") return { choice: "both" };
  const hit = findBlock(editor, anchor);
  if (hit) editor.commands.focus(hit.pos + 1);
  return { choice: "custom", content: blockJSON(editor, anchor) };
}

/**
 * 글을 치는 중인가. 충돌 카드(편집기 안에 포털로 붙은 버튼)는 편집 영역 안에 있어도 글이 아니다.
 * 편집 영역 자체나 입력칸에 포커스가 있을 때만 true.
 */
function isTextFocus(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.closest("[data-conflict-card]")) return false;
  return el.isContentEditable || el.closest("input, textarea, select") !== null;
}

export function ConflictResolve({ pageId }: { pageId: string }) {
  const m = useMessages();
  const t = m.page.conflictResolve;
  const session = useStore(conflictStore, (s) => s.sessions[pageId]);
  const view = useStore(conflictStore, (s) => s.view);
  const busy = useStore(conflictStore, (s) => s.busy);
  const errorCode = useStore(conflictStore, (s) => s.errorCode);
  const editorPrefs = useSession((s) => s.editor);
  const images = usePageImages(pageId);
  const attachments = usePageAttachments(pageId);
  const mentions = usePageMentions(pageId);
  const subpages = usePageSubpages();
  const breadcrumb = usePageBreadcrumb(pageId);

  const [editor, setEditor] = React.useState<Editor | null>(null);
  const [slots, setSlots] = React.useState<Slot[]>([]);
  const [focusIdx, setFocusIdx] = React.useState(-1);
  const focusRef = React.useRef(-1);
  const extrasRef = React.useRef(new Map<string, string>());
  const editorRef = React.useRef<Editor | null>(null);

  const generation = session ? genOf(session.merged) : 0;
  // 합친 결과 + 고른 값(기본 선택 포함)을 편집기의 처음 문서로 쓴다. 세션이 바뀔 때만 다시 만든다
  const initialContent = React.useMemo(() => {
    const s = conflictStore.getState().sessions[pageId];
    if (!s) return undefined;
    const picks = { ...defaultPicks(s), ...s.picks };
    return normalizeDocCodeLanguages(applyPicks(s, picks).content as JSONContent);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId, generation]);

  // 처음 열 때 기본 선택(삭제-수정은 남기기)을 세션에 넣는다
  React.useEffect(() => {
    const s = conflictStore.getState().sessions[pageId];
    if (!s) return;
    for (const [path, pick] of Object.entries(defaultPicks(s))) {
      if (!s.picks[path]) conflictStore.getState().pick(pageId, path, pick);
    }
  }, [pageId, generation]);

  const blockItems = React.useMemo<ConflictBlock[]>(
    () =>
      (session?.conflicts ?? []).filter(isBlock).map((c) => ({ path: c.path, bid: bidOf(c.path) })),
    [session?.conflicts],
  );

  // 충돌 블록 표시는 편집기가 있을 때 맞춘다
  React.useEffect(() => {
    if (editor && !editor.isDestroyed) setConflictBlocks(editor, blockItems);
  }, [editor, blockItems]);

  // 충돌 자리(위젯)를 찾아 카드를 포털로 붙인다. 편집이 바뀔 때마다 다시 찾는다
  React.useEffect(() => {
    if (!editor) return;
    const sync = () => {
      const next: Slot[] = Array.from(
        editor.view.dom.querySelectorAll<HTMLElement>(`[${CONFLICT_SLOT_ATTR}]`),
      ).map((el) => ({ path: el.getAttribute(CONFLICT_SLOT_ATTR) ?? "", el }));
      setSlots((prev) => (sameSlots(prev, next) ? prev : next));
    };
    sync();
    editor.on("update", sync);
    editor.on("transaction", sync);
    return () => {
      editor.off("update", sync);
      editor.off("transaction", sync);
    };
  }, [editor]);

  const onEditor = React.useCallback((e: Editor | null) => {
    editorRef.current = e;
    setEditor(e);
  }, []);

  const createSubpage = React.useCallback(() => createSubpageOf(pageId).id, [pageId]);

  // 저장·나중에가 실패하면 알린다
  React.useEffect(() => {
    if (!errorCode) return;
    toast.error(syncErrorText(errorCode));
    conflictStore.getState().clearError();
  }, [errorCode]);

  const current = () => conflictStore.getState().sessions[pageId];

  /** 충돌 한 건을 고른다: 편집기 문서(블록)와 세션 고른 값을 함께 바꾼다 */
  const choose = (c: ConflictItem, choice: ConflictCardChoice) => {
    const store = conflictStore.getState();
    try {
      if (c.kind === "page") {
        if (choice === "custom") return;
        store.pick(pageId, c.path, { choice });
        return;
      }
      if (isField(c)) {
        if (choice !== "ours" && choice !== "theirs") return;
        store.pick(pageId, c.path, { choice });
        return;
      }
      if (!editorRef.current) return;
      const pick = pickBlock(editorRef.current, c, choice, extrasRef.current);
      // 직접 고치기를 닫는다: 편집 포커스를 놓아야 1·2·3 키가 다시 고르기로 동작한다
      if (pick.choice !== "custom") editorRef.current.commands.blur();
      store.pick(pageId, c.path, pick);
    } catch {
      toast.error(t.saveFailed);
    }
  };

  const chooseAll = (side: "ours" | "theirs") => {
    const s = current();
    if (!s) return;
    for (const c of s.conflicts) choose(c, side);
  };

  /** 직접 고친 블록의 내용을 고른 값에 반영한다 (나중에 저장할 때) */
  const refreshCustom = (s: ConflictSession) => {
    const ed = editorRef.current;
    if (!ed) return;
    for (const c of s.conflicts) {
      if (!isBlock(c) || s.picks[c.path]?.choice !== "custom") continue;
      const content = blockJSON(ed, bidOf(c.path));
      conflictStore.getState().pick(pageId, c.path, { choice: "custom", content });
    }
  };

  const onSave = async () => {
    const s = current();
    if (!s || busy || !allPicked(s, s.picks)) return;
    const st = conflictStore.getState();
    const pageConflict = s.conflicts.find((c) => c.kind === "page");
    if (pageConflict) {
      const choice = s.picks[pageConflict.path]?.choice;
      if (choice !== "ours" && choice !== "theirs" && choice !== "both") return;
      await st.save(pageId, null, choice as ConflictWholePage);
    } else {
      const ed = editorRef.current;
      if (!ed) return;
      // 편집기 문서 + 속성 고른 값 = 최종 페이지 (블록은 편집기가 기준이다)
      const fields = s.conflicts.filter(isField);
      const fieldPicks = Object.fromEntries(
        Object.entries(s.picks).filter(([path]) => fields.some((f) => f.path === path)),
      );
      const base: Page = { ...s.merged, content: ed.getJSON() as Page["content"] };
      const page = applyPicks(
        { ...s, merged: base, conflicts: fields, picks: fieldPicks },
        fieldPicks,
      );
      await st.save(pageId, page);
    }
    const after = conflictStore.getState();
    if (!after.sessions[pageId] && !after.errorCode) {
      toast(t.saved, { id: "conflict-resolved" });
    } else if (after.sessions[pageId] && !after.errorCode) {
      if (after.localChanged) {
        toast(t.localChanged, { id: "conflict-local" });
      } else {
        const n = after.sessions[pageId]!.conflicts.length;
        toast(t.newConflicts(n), { id: "conflict-new" });
      }
    }
  };

  const onLater = async () => {
    const s = current();
    if (s) refreshCustom(s);
    await conflictStore.getState().later(pageId);
  };

  /** 키보드: ↑/↓ 충돌 이동, 1·2·3·E 고르기 (편집 글자 입력 중에는 가로채지 않는다), ⌘↵ 저장 */
  React.useEffect(() => {
    const focusTo = (idx: number, s: ConflictSession) => {
      focusRef.current = idx;
      setFocusIdx(idx);
      const c = s.conflicts[idx];
      if (!c) return;
      const el = Array.from(document.querySelectorAll<HTMLElement>("[data-conflict-card]")).find(
        (x) => x.getAttribute("data-conflict-card") === c.path,
      );
      el?.scrollIntoView({ block: "center" });
      el?.querySelector<HTMLElement>("button, input")?.focus({ preventScroll: true });
    };
    const onKey = (e: KeyboardEvent) => {
      const s = current();
      if (!s) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        void onSave();
        return;
      }
      const cur = focusRef.current;
      const action = conflictKeyAction({
        key: e.key,
        mod: e.metaKey || e.ctrlKey,
        alt: e.altKey,
        shift: e.shiftKey,
        inText: isTextFocus(document.activeElement),
        current: s.conflicts[cur],
      });
      if (!action) return;
      e.preventDefault();
      if (action.type === "move") {
        const next =
          action.dir === "next"
            ? nextConflict(s, cur)
            : cur < 0
              ? s.conflicts.length - 1
              : prevConflict(s, cur);
        if (next >= 0) focusTo(next, s);
      } else if (action.type === "pick") {
        choose(s.conflicts[cur], action.choice);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const compareRows = React.useMemo(
    () =>
      session
        ? alignBlocks(session.ours, session.theirs, new Set(session.conflicts.map((c) => c.path)))
        : [],
    [session],
  );

  if (!session) return null;

  const devices = { ours: session.oursSide.deviceName, theirs: session.theirsSide.deviceName };
  const sideText = (label: string, side: { deviceName: string; at: string | null }) =>
    t.side(label, side.deviceName, side.at ? formatAgo(side.at) : t.sideUnknown);
  const fields = session.conflicts.filter(isField);
  const pageConflict = session.conflicts.find((c) => c.kind === "page");
  const placed = new Set(slots.map((s) => s.path));
  const unplaced = session.conflicts.filter((c) => isBlock(c) && !placed.has(c.path));
  const allDone = allPicked(session, session.picks);

  const renderCard = (c: ConflictItem) => {
    const idx = session.conflicts.indexOf(c);
    const isPage = c.kind === "page";
    const kind: ConflictCardKind = isPage
      ? "page"
      : c.kind === "deleteEdit"
        ? "deleteEdit"
        : "block";
    const ours: React.ReactNode = isPage
      ? session.ours.title || m.screens.untitled
      : c.ours
        ? nodeText(c.ours as JSONContent) || t.emptyBlock
        : null;
    const theirs: React.ReactNode = isPage
      ? session.theirs.title || m.screens.untitled
      : c.theirs
        ? nodeText(c.theirs as JSONContent) || t.emptyBlock
        : null;
    return (
      <div key={c.path} data-conflict-card={c.path}>
        <ConflictCard
          index={idx + 1}
          total={session.conflicts.length}
          kind={kind}
          ours={ours}
          theirs={theirs}
          deviceNames={devices}
          picked={session.picks[c.path]?.choice ?? null}
          onPick={(choice) => choose(c, choice)}
          onEdit={isPage ? undefined : () => choose(c, "custom")}
          focused={focusIdx === idx}
        />
      </div>
    );
  };

  const valueText = (v: unknown): string => {
    if (v === null || v === undefined || v === "") return t.empty;
    return typeof v === "string" ? v : JSON.stringify(v);
  };
  const sideOf = (p: ConflictPick | undefined): PropConflictSide | null =>
    p?.choice === "ours" || p?.choice === "theirs" ? p.choice : null;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-app">
      <header className="flex flex-col gap-2 border-b border-line px-6 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-ui font-medium text-primary">{t.title(session.conflicts.length)}</h2>
          <div className="ml-auto flex items-center gap-1">
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => chooseAll("ours")}>
              {t.allOurs}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => chooseAll("theirs")}>
              {t.allTheirs}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void onLater()}>
              {t.later}
            </Button>
            <Button
              size="sm"
              disabled={busy || !allDone}
              aria-keyshortcuts="Meta+Enter"
              onClick={() => void onSave()}
            >
              {t.save}
              <Kbd keys={["⌘", "↵"]} className="ml-1" />
            </Button>
          </div>
        </div>
        <p className="text-caption text-secondary">
          {sideText(m.page.conflictCard.ours, session.oursSide)}
          {" / "}
          {sideText(m.page.conflictCard.theirs, session.theirsSide)}
        </p>
        {!pageConflict ? (
          <div className="flex items-center gap-1" role="group" aria-label={t.viewLabel}>
            <Button
              variant={view === "merged" ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={view === "merged"}
              onClick={() => conflictStore.getState().setView("merged")}
            >
              {t.viewMerged}
            </Button>
            <Button
              variant={view === "compare" ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={view === "compare"}
              onClick={() => conflictStore.getState().setView("compare")}
            >
              {t.viewCompare}
            </Button>
          </div>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {fields.length ? (
          <section aria-label={t.fieldsTitle} className="flex flex-col gap-2 px-6 py-4">
            {fields.map((c) => (
              <div key={c.path} data-conflict-card={c.path}>
                <PropConflict
                  label={t.fieldLabels[c.path] ?? c.path}
                  ours={valueText(c.ours)}
                  theirs={valueText(c.theirs)}
                  deviceNames={devices}
                  picked={sideOf(session.picks[c.path])}
                  onPick={(side) => choose(c, side)}
                  focused={focusIdx === session.conflicts.indexOf(c)}
                />
              </div>
            ))}
          </section>
        ) : null}

        {pageConflict ? (
          <section className="flex flex-col gap-3 px-6 py-4">
            <p className="text-caption text-secondary">{t.pageNotice}</p>
            {renderCard(pageConflict)}
          </section>
        ) : null}

        {!pageConflict && view === "compare" ? (
          <div className="px-6 py-4">
            <DiffView rows={compareRows} oursLabel={devices.ours} theirsLabel={devices.theirs} />
          </div>
        ) : null}

        {/* 편집기는 비교 보기에서도 살려 둔다 (글이 사라지지 않게). 숨기기만 한다 */}
        {!pageConflict ? (
          <div className="px-6 py-4" hidden={view === "compare"}>
            {unplaced.map((c) => renderCard(c))}
            <div className="mx-auto w-full max-w-(--content-w)">
              <NoteEditor
                key={generation}
                content={initialContent}
                extraExtensions={EXTRA_EXTENSIONS}
                label={t.title(session.conflicts.length)}
                onEditor={onEditor}
                onOpenLink={openEditorLink}
                linkPreview={linkPreviewHost}
                embedHost={embedHost}
                mentions={mentions}
                images={images}
                attachments={attachments}
                subpages={subpages}
                createSubpage={createSubpage}
                breadcrumb={breadcrumb}
                spellCheck={editorPrefs.spellcheck}
                dimChecked={editorPrefs.dimChecked}
                calc={editorPrefs.calc}
                calcRight={editorPrefs.calcRight}
              />
            </div>
            {editor
              ? slots.map((s) => {
                  const c = session.conflicts.find((x) => isBlock(x) && x.path === s.path);
                  return c ? createPortal(renderCard(c), s.el, s.path) : null;
                })
              : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
