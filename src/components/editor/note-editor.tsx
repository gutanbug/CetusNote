import type { AnyExtension, Editor, JSONContent, Range } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import * as React from "react";
import { cn } from "@/lib/utils";
import { BlockHandle } from "./block-handle";
import { BreadcrumbProvider, type BreadcrumbSource } from "./breadcrumb-block";
import "./editor.css";
import { createExtensions } from "./extensions";
import type { LinkPreviewHost } from "./link-preview-host";
import { FloatingToolbar } from "./floating-toolbar";
import { ImageProvider, type ImageSource } from "./image";
import { AttachmentProvider, type AttachmentPickKind, type AttachmentSource } from "./attachment";
import { EmojiInlinePopover, EmojiShortcodeMenu } from "./emoji-inline";
import type { ShortcodeItem } from "@/lib/emoji/shortcodes";
import type { PickedEmoji } from "@/components/ui/emoji-picker";
import { CaretPopup } from "./caret-popup";
import { MathPopover, type MathEditTarget } from "./math-popover";
import { MentionMenu, mentionOptionId } from "./mention-menu";
import {
  insertMention,
  MentionProvider,
  type MentionSource,
  type MentionTarget,
} from "./page-mention";
import { SlashLayer } from "./slash-layer";
import { LinkPasteLayer } from "./link-paste-layer";
import { cardAllowedAt } from "./link-paste-plugin";
import type { Transaction } from "@tiptap/pm/state";
import { insertLinkContent, mapImportRange } from "./link-content-insert";
import { toast } from "@/components/ui/toast";
import { LinkInsertForm, type LinkInsertForm as LinkForm } from "./link-insert-popover";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import type { LinkPasteState } from "./link-paste-plugin";
import { EmbedInsert, type EmbedInsertPayload } from "./embed-insert";
import type { EmbedHost } from "./embed-node";
import type { LinkSearchSource } from "@/lib/links/search";
import type { LinkSnapshot } from "@/lib/links/types";
import { SubpageProvider, type SubpageSource } from "./subpage-block";
import type { SlashItem } from "./slash-items";
import { TableMenu } from "./table-menu";
import { msg, useLocale } from "@/lib/i18n";

/** 슬래시 「외부 링크」에서 마지막에 쓴 탭 (§2.4). 앱을 켜 둔 동안만 기억한다 */
let lastLinkTab: "url" | LinkSearchSource = "url";

export type NoteEditorProps = {
  /** Tiptap JSON(저장 형식) 또는 HTML(견본·붙여넣기용) */
  content?: JSONContent | string;
  /** 내용이 바뀔 때마다 Tiptap JSON을 넘긴다. 저장은 위 계층이 맡는다. */
  onChange?: (json: JSONContent) => void;
  editable?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  /** 본문 영역의 접근성 이름 */
  label?: string;
  /** 링크 열기(외부 브라우저). 위 계층이 준다 */
  onOpenLink?: (href: string) => void;
  /** 페이지 멘션(ED-PageMention) — 찾기·제목 읽기·열기. 없으면 `@` 제안이 꺼지고 칩은 깨진 링크로 보인다 */
  mentions?: MentionSource;
  /** 이미지(ED-Image) — 읽기·저장·고르기. 없으면 이미지는 오류 상태로 보이고 붙여넣기·`/이미지`는 꺼진다 */
  images?: ImageSource;
  /** 파일 첨부(EDIT-31~33) — 고르기·끌어 놓기 저장·열기. 없으면 첨부는 파일 카드로만 보이고 슬래시 「파일」 등이 아무것도 넣지 않는다 */
  attachments?: AttachmentSource;
  /** 외부 링크 칩·카드(EDIT-39·40) — 가져오기·열기·복사·연결. 없으면 읽기 전용으로 그린다 */
  linkPreview?: LinkPreviewHost;
  /** 웹 임베드 호스트 (EDIT-46). 없으면 열기 · 복사만 무시된다 */
  embedHost?: EmbedHost;
  /** 맞춤법 검사 밑줄 (SET-04, 기본 켬) */
  spellCheck?: boolean;
  /** 완료한 체크 항목을 회색 + 취소선으로 (SET-04, 기본 켬) */
  dimChecked?: boolean;
  /** 계산 줄(EDIT-38): 줄 끝 `=`에 결과를 보여 준다 */
  calc?: boolean;
  /** 계산 결과를 본문 오른쪽 끝에 맞춘다 (끄면 `=` 바로 뒤) */
  calcRight?: boolean;
  /** 여러 블록을 복사할 때 다른 앱용 글자(마크다운)로 바꾸는 함수 (EDIT-26). 없으면 블록 글자만 */
  copyAsText?: (doc: JSONContent) => string;
  /** 하위 페이지 블록(EDIT-29) — 제목·열기. 없으면 블록은 「삭제된 페이지」로 보인다 */
  subpages?: SubpageSource;
  /** 슬래시 「하위 페이지」: 새 하위 페이지를 만들고 id를 돌려준다. 없으면 항목이 아무것도 넣지 않는다 */
  createSubpage?: () => string | null;
  /** 경로 표시 블록(EDIT-30) — 이 노트 페이지의 경로 */
  breadcrumb?: BreadcrumbSource;
  /** 에디터가 만들어지면(또는 사라지면 null) 알린다 — 위 계층의 찾기 막대(ED-FindBar) 등이 쓴다 */
  onEditor?: (editor: Editor | null) => void;
  /** 페이지 밖에서 더 붙일 확장 (충돌 해결 화면의 충돌 표시). 편집기를 만들 때 한 번만 읽는다 */
  extraExtensions?: AnyExtension[];
  className?: string;
};

function proseAttributes(
  label: string,
  spellCheck: boolean,
  dimChecked: boolean,
  calc: boolean,
  calcRight: boolean,
) {
  return {
    class: "sn-prose",
    role: "textbox",
    "aria-multiline": "true",
    "aria-label": label,
    spellcheck: spellCheck ? "true" : "false",
    "data-dim-checked": dimChecked ? "true" : "false",
    "data-calc": calc ? "true" : "false",
    "data-calc-align": calcRight ? "right" : "inline",
  };
}

/**
 * ED-Editor — 노트 본문 에디터. props만 받는 순수 UI다(저장·Tauri 모름).
 * 본문 스타일은 editor.css의 `.sn-prose`. 편집 중에는 슬래시 메뉴 · 서식 바 · 블록 핸들이 붙는다.
 */
export function NoteEditor({
  content,
  onChange,
  editable = true,
  placeholder,
  autoFocus = false,
  label = msg().editor.noteEditor.body,
  onOpenLink,
  mentions,
  images,
  attachments,
  linkPreview,
  embedHost,
  spellCheck = true,
  dimChecked = true,
  calc = true,
  calcRight = false,
  onEditor,
  extraExtensions,
  copyAsText,
  subpages,
  createSubpage,
  breadcrumb,
  className,
}: NoteEditorProps) {
  const [liveSubpages] = React.useState(() => latest(subpages));
  React.useLayoutEffect(() => liveSubpages.set(subpages), [liveSubpages, subpages]);
  const [liveCreateSubpage] = React.useState(() => latest(createSubpage));
  React.useLayoutEffect(
    () => liveCreateSubpage.set(createSubpage),
    [liveCreateSubpage, createSubpage],
  );
  // 플러그인은 처음 받은 함수를 계속 쓰므로 최신 함수는 바깥 상자에서 읽는다
  const [liveCopy] = React.useState(() => latest(copyAsText));
  React.useLayoutEffect(() => liveCopy.set(copyAsText), [liveCopy, copyAsText]);
  const [mathTarget, setMathTarget] = React.useState<MathEditTarget>(null);
  const onChangeRef = React.useRef(onChange);
  React.useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const editorRef = React.useRef<Editor | null>(null);
  const [liveImages] = React.useState(() => latest(images));
  React.useLayoutEffect(() => liveImages.set(images), [liveImages, images]);
  /** 고르기 대화상자 → 지금 자리에 넣기 (취소·실패면 그대로) */
  const pickImage = async () => {
    const src = await liveImages
      .get()
      ?.pick()
      .catch(() => null);
    const e = editorRef.current;
    if (src && e && !e.isDestroyed) e.chain().focus().insertImage(src).run();
  };
  // 파일 첨부 — 저장소 최신값은 바깥 상자에서 읽는다 (플러그인은 처음 받은 값을 쓴다)
  const [liveAttachments] = React.useState(() => latest(attachments));
  React.useLayoutEffect(() => liveAttachments.set(attachments), [liveAttachments, attachments]);
  /** 고르기 대화상자 → 지금 자리에 첨부 블록 (취소·실패면 그대로) */
  const pickAttachmentInto = async (kind: AttachmentPickKind) => {
    const info = await liveAttachments.get()?.pick(kind);
    const e = editorRef.current;
    if (info && e && !e.isDestroyed) e.chain().focus().insertAttachment(info).run();
  };
  /** 이모지 피커를 연 자리 (EDIT-35). null이면 닫힘 */
  const [emojiAt, setEmojiAt] = React.useState<number | null>(null);
  const pickEmoji = () => {
    const e = editorRef.current;
    if (!e) return;
    setEmojiAt(e.state.selection.from);
  };
  /**
   * 캐럿 자리 팝오버(이모지 · 외부 링크)의 기준점. `fixed` 요소를 편집기 안에 두면 변형(transform)이 걸린
   * 조상(가운데 정렬 대화상자 등) 기준으로 놓여 팝오버가 오른쪽 아래로 밀린다. 그래서 DOM 요소 대신
   * 화면 좌표를 돌려주는 가상 기준점을 쓴다. 스크롤해도 줄을 따라간다
   */
  const caretAnchor = React.useCallback(
    (at: number) => ({
      current: {
        getBoundingClientRect: () => {
          const e = editorRef.current;
          if (!e || e.isDestroyed) return new DOMRect();
          const c = e.view.coordsAtPos(Math.min(at, e.state.doc.content.size));
          return new DOMRect(c.left, c.top, 0, c.bottom - c.top);
        },
      },
    }),
    [],
  );
  const emojiAnchor = React.useMemo(() => caretAnchor(emojiAt ?? 0), [emojiAt, caretAnchor]);
  // 슬래시 「외부 링크」: 방금 지운 `/검색어` 자리에 URL 팝오버를 연다 (§2.2). 빈 줄이면 카드, 아니면 칩
  const [linkAt, setLinkAt] = React.useState<{
    at: number;
    form: LinkForm;
    blocks: boolean;
  } | null>(null);
  const linkAnchor = React.useMemo(() => caretAnchor(linkAt?.at ?? 0), [linkAt, caretAnchor]);
  const linkOpen = linkAt !== null;
  // 링크 팝오버를 열 때 검색 출처 연결 목록을 미리 읽는다 (렌더 중에는 읽지 않는다)
  React.useEffect(() => {
    if (linkOpen) linkPreview?.warmSearch?.();
  }, [linkOpen, linkPreview]);
  // 슬래시 「임베드」: 방금 지운 `/검색어` 자리에 주소 입력 팝오버를 연다 (embeds.md §3.3)
  const [embedAt, setEmbedAt] = React.useState<number | null>(null);
  const embedAnchor = React.useMemo(() => caretAnchor(embedAt ?? 0), [embedAt, caretAnchor]);
  const pickEmbed = () => {
    const e = editorRef.current;
    if (!e) return;
    setEmbedAt(e.state.selection.from);
  };
  const insertEmbed = (payload: EmbedInsertPayload) => {
    const e = editorRef.current;
    const at = embedAt;
    setEmbedAt(null);
    if (!e || e.isDestroyed || at === null) return;
    e.chain().focus().setTextSelection(at).insertEmbed(payload).run();
  };
  const pickLink = () => {
    const e = editorRef.current;
    if (!e) return;
    const at = e.state.selection.from;
    const blank = e.state.selection.$from.parent.textContent.trim() === "";
    const blocks = cardAllowedAt(e.state.selection.$from);
    setLinkAt({ at, form: blank && blocks ? "card" : "chip", blocks });
  };
  /** 내용 가져오기 (EDIT-48). 가져오는 동안은 아무것도 넣지 않고 안내만 보인다. 성공하면 range를 가져온 블록으로 바꾸고, 실패하면 링크를 남긴다 */
  const importLinkContent = async (url: string, range: { from: number; to: number }) => {
    const host = linkPreview;
    if (!host?.readContent) return;
    const m = msg().editor.linkPreview;
    const start = editorRef.current;
    if (!start) return;
    toast(m.contentLoading);
    // 기다리는 동안 문서가 바뀌면(계속 입력 등) 범위를 따라 옮긴다
    let live = range;
    const track = ({ transaction }: { transaction: Transaction }) => {
      if (transaction.docChanged) live = mapImportRange(live, transaction.mapping);
    };
    start.on("transaction", track);
    const res = await host
      .readContent(url)
      .catch(() => ({ ok: false as const, reason: "network" as const }))
      .finally(() => start.off("transaction", track));
    const e = editorRef.current;
    if (!e || e.isDestroyed || e !== start) return;
    if (!res.ok) {
      if (res.reason === "unauthorized") {
        toast(m.contentUnauthorized, {
          action: { label: m.connect, onClick: () => host.connect(url) },
        });
      } else {
        toast.error(m.contentFailed);
      }
      return;
    }
    if (!insertLinkContent(e, live, url, res.content.doc)) toast.error(m.contentFailed);
  };
  const importPasteContent = (state: LinkPasteState) => {
    void importLinkContent(state.url, { from: state.from, to: state.to });
  };
  const insertLink = (url: string, form: LinkForm, snapshot?: LinkSnapshot) => {
    const e = editorRef.current;
    const at = linkAt?.at;
    const blocks = linkAt?.blocks ?? false;
    setLinkAt(null);
    if (!e || at === undefined) return;
    if (form === "content") {
      if (blocks) void importLinkContent(url, { from: at, to: at });
      return;
    }
    const chain = e.chain().focus().setTextSelection(at);
    if (form === "card") chain.insertLinkCard(url, snapshot).run();
    else chain.insertLinkChip(url, snapshot).run();
  };
  const insertEmoji = (picked: PickedEmoji) => {
    const e = editorRef.current;
    if (!e || e.isDestroyed || emojiAt === null) return;
    e.chain()
      .focus()
      .insertContentAt(emojiAt, picked.emoji)
      .setTextSelection(emojiAt + picked.emoji.length)
      .run();
  };
  const emojiListId = React.useId().replace(/:/g, "") + "-emoji";
  /** `:` 단축 코드 목록 (EDIT-35) — 고르면 `:이름`을 이모지로 바꾼다 */
  const emojiMenu = useSuggestMenu<ShortcodeItem>((item, range) => {
    const e = editorRef.current;
    if (e) e.chain().focus().insertContentAt(range, item.emoji).run();
  });
  const slash = useSuggestMenu<SlashItem>((item, range) => {
    const e = editorRef.current;
    if (e)
      item.run(e, range, {
        editBlockMath: (pos) => setMathTarget({ kind: "block", pos, latex: "" }),
        editInlineMath: (pos) => setMathTarget({ kind: "inline", pos, latex: "" }),
        pickImage: liveImages.get() ? () => void pickImage() : undefined,
        pickAttachment: liveAttachments.get() ? (kind) => void pickAttachmentInto(kind) : undefined,
        pickEmoji,
        pickLink,
        pickEmbed,
        createSubpage: createSubpage ? () => liveCreateSubpage.get()?.() ?? null : undefined,
        openSubpage: (id) => liveSubpages.get()?.onOpen(id, { newTab: false }),
      });
  });
  const mention = useSuggestMenu<MentionTarget>((item, range) => {
    const e = editorRef.current;
    if (e) insertMention(e, range, item);
  });
  // 플러그인은 처음 받은 함수를 계속 쓰므로 최신 mentions는 바깥 상자에서 읽는다
  const [liveMentions] = React.useState(() => latest(mentions));
  React.useLayoutEffect(() => liveMentions.set(mentions), [liveMentions, mentions]);

  // 확장은 처음 만들 때 한 번만 읽히므로, 호스트는 항상 최신 값을 읽는 프록시를 넘긴다.
  // 호스트가 없거나 나중에 붙어도 노드가 따라가도록, 프록시는 항상 설치하고 호스트가 바뀌면 구독자에게 알린다.
  const [liveLinkPreview] = React.useState(() => latest(linkPreview));
  const [linkListeners] = React.useState(() => new Set<() => void>());
  React.useLayoutEffect(() => {
    liveLinkPreview.set(linkPreview);
    const off = linkPreview?.subscribe(() => linkListeners.forEach((l) => l())) ?? (() => {});
    linkListeners.forEach((l) => l());
    return off;
  }, [liveLinkPreview, linkListeners, linkPreview]);
  // 임베드 호스트도 같은 방식: 확장은 한 번만 읽으므로 항상 최신 호스트로 넘기는 프록시를 쓴다
  const [liveEmbedHost] = React.useState(() => latest(embedHost));
  React.useLayoutEffect(() => {
    liveEmbedHost.set(embedHost);
  }, [liveEmbedHost, embedHost]);
  const liveEmbedHostProxy: EmbedHost = React.useMemo(
    () => ({
      open: (url) => liveEmbedHost.get()?.open(url),
      copy: (url) => liveEmbedHost.get()?.copy(url),
      fetchTitle: (url) => liveEmbedHost.get()?.fetchTitle?.(url) ?? Promise.resolve(null),
      isAvailable: () => liveEmbedHost.get()?.isAvailable?.() ?? false,
      // YouTube 틀 주소(앱의 로컬 주소). 호스트가 없으면 null → 직접 주소로 넣는다
      frameOrigin: () => liveEmbedHost.get()?.frameOrigin?.() ?? Promise.resolve(null),
    }),
    [liveEmbedHost],
  );
  const liveLinkPreviewProxy: LinkPreviewHost = React.useMemo(
    () => ({
      get: (url) => liveLinkPreview.get()?.get(url),
      subscribe: (listener) => {
        linkListeners.add(listener);
        return () => linkListeners.delete(listener);
      },
      isAvailable: () => !!liveLinkPreview.get(),
      request: (url, opts) => liveLinkPreview.get()?.request(url, opts),
      open: (url) => liveLinkPreview.get()?.open(url),
      copy: (url) => liveLinkPreview.get()?.copy(url),
      connect: (url) => liveLinkPreview.get()?.connect(url),
      // 읽기 창 (EDIT-47). 호스트에 없으면 false — 노드가 원본 열기로 돌아간다
      openReader: (url, opts) => liveLinkPreview.get()?.openReader?.(url, opts) ?? false,
    }),
    [liveLinkPreview, linkListeners],
  );
  const [linkPasteMenu, setLinkPasteMenu] = React.useState<LinkPasteState | null>(null);
  const editor = useEditor({
    extensions: [
      ...(extraExtensions ?? []),
      ...createExtensions({
        placeholder,
        onMathClick: (kind, node, pos) =>
          setMathTarget({ kind, pos, latex: node.attrs.latex ?? "" }),
        slash: slash.callbacks,
        mention: {
          callbacks: mention.callbacks,
          search: (q) => liveMentions.get()?.search(q) ?? [],
          resolve: (id) => liveMentions.get()?.resolve(id) ?? null,
          open: (id) => liveMentions.get()?.onOpen(id),
        },
        upload: images
          ? (file) =>
              liveImages.get()?.upload(file) ??
              Promise.reject(new Error(msg().editor.noteEditor.noImageStore))
          : undefined,
        copyAsText: copyAsText ? (doc) => liveCopy.get()?.(doc) ?? "" : undefined,
        attachments: {
          importFile: (file) => liveAttachments.get()?.importFile(file) ?? Promise.resolve(null),
          openDropped: (file) =>
            liveAttachments.get()?.openDropped?.(file) ?? Promise.resolve(null),
        },
        emojiShortcode: emojiMenu.callbacks,
        linkPreview: liveLinkPreviewProxy,
        embedHost: liveEmbedHostProxy,
        linkPasteMenu: setLinkPasteMenu,
        linkPasteCanReadContent: () => !!liveLinkPreview.get()?.readContent,
        fetchImage: images?.fetch
          ? (url) =>
              liveImages.get()?.fetch?.(url) ??
              Promise.reject(new Error(msg().editor.noteEditor.noImageStore))
          : undefined,
      }),
    ],
    content,
    editable,
    autofocus: autoFocus ? "end" : false,
    editorProps: { attributes: proseAttributes(label, spellCheck, dimChecked, calc, calcRight) },
    onUpdate: ({ editor: e }) => onChangeRef.current?.(e.getJSON()),
  });
  // 언어가 바뀌면 안내 글(placeholder)·접근성 라벨을 새 언어로 다시 그린다 (SYS-14)
  const locale = useLocale();
  React.useEffect(() => {
    if (editor && !editor.isDestroyed)
      editor.view.dispatch(editor.state.tr.setMeta("locale", locale));
  }, [editor, locale]);

  React.useLayoutEffect(() => {
    editorRef.current = editor;
  }, [editor]);
  const onEditorRef = React.useRef(onEditor);
  React.useLayoutEffect(() => {
    onEditorRef.current = onEditor;
  }, [onEditor]);
  React.useEffect(() => {
    onEditorRef.current?.(editor);
    return () => onEditorRef.current?.(null);
  }, [editor]);
  // 설정이 바뀌면 열린 에디터에도 바로 반영한다(다시 만들지 않는다)
  React.useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setOptions({
      editorProps: {
        ...editor.options.editorProps,
        attributes: proseAttributes(label, spellCheck, dimChecked, calc, calcRight),
      },
    });
  }, [editor, label, spellCheck, dimChecked, calc, calcRight]);
  const mentionListId = React.useId().replace(/:/g, "") + "-mention";

  React.useEffect(() => {
    editor?.setEditable(editable);
  }, [editor, editable]);

  if (!editor) return null;
  return (
    <div data-slot="note-editor" className={cn("relative", className)}>
      <MentionProvider value={mentions ?? null}>
        <ImageProvider value={images?.load ?? null}>
          <SubpageProvider value={subpages ?? null}>
            <BreadcrumbProvider value={breadcrumb ?? null}>
              <AttachmentProvider value={attachments ?? null}>
                <EditorContent editor={editor} />
              </AttachmentProvider>
            </BreadcrumbProvider>
          </SubpageProvider>
        </ImageProvider>
      </MentionProvider>
      <TableMenu editor={editor} />
      {editable ? (
        <>
          <FloatingToolbar editor={editor} onOpenLink={onOpenLink} />
          <BlockHandle editor={editor} />
          {editor ? (
            <LinkPasteLayer editor={editor} state={linkPasteMenu} onImport={importPasteContent} />
          ) : null}
          <SlashLayer
            editor={editor}
            state={slash.state}
            activeIndex={slash.active}
            onActiveChange={slash.setActive}
            onSelect={slash.select}
          />
          {mention.state && mentions ? (
            <CaretPopup
              editor={editor}
              clientRect={mention.state.clientRect}
              listId={mentionListId}
              activeOptionId={
                mention.state.items[mention.active]
                  ? mentionOptionId(mentionListId, mention.state.items[mention.active]!)
                  : undefined
              }
            >
              <MentionMenu
                id={mentionListId}
                items={mention.state.items}
                query={mention.state.query}
                activeIndex={mention.active}
                onActiveChange={mention.setActive}
                onSelect={mention.select}
              />
            </CaretPopup>
          ) : null}
          {linkAt ? (
            <Popover
              open
              onOpenChange={(open) => {
                if (!open) setLinkAt(null);
              }}
            >
              <PopoverAnchor virtualRef={linkAnchor} />
              <PopoverContent
                align="start"
                // 폭은 안의 폼이 정한다(탭이 있으면 w-96). 팝오버 기본 max-w-85에 걸리면 폼이 밖으로 넘친다
                className="w-auto max-w-none"
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  editorRef.current?.commands.focus();
                }}
              >
                <LinkInsertForm
                  defaultForm={linkAt.form}
                  allowBlocks={linkAt.blocks}
                  onInsert={insertLink}
                  onCancel={() => setLinkAt(null)}
                  sources={linkPreview?.searchSources?.()}
                  onSearch={
                    linkPreview?.search ? (source, q) => linkPreview.search!(source, q) : undefined
                  }
                  onConnect={(source) => {
                    setLinkAt(null);
                    linkPreview?.connectSource?.(source);
                  }}
                  defaultTab={lastLinkTab}
                  onTabChange={(tab) => {
                    lastLinkTab = tab;
                  }}
                />
              </PopoverContent>
            </Popover>
          ) : null}
          {embedAt !== null ? (
            <Popover
              open
              onOpenChange={(open) => {
                if (!open) setEmbedAt(null);
              }}
            >
              <PopoverAnchor virtualRef={embedAnchor} />
              <PopoverContent
                align="start"
                // 폭은 안의 폼이 정한다 (링크 팝오버와 같은 이유)
                className="w-auto max-w-none"
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  editorRef.current?.commands.focus();
                }}
              >
                <EmbedInsert onInsert={insertEmbed} onCancel={() => setEmbedAt(null)} />
              </PopoverContent>
            </Popover>
          ) : null}
          {emojiAt !== null ? (
            <EmojiInlinePopover
              open
              anchor={emojiAnchor}
              onOpenChange={(open) => {
                if (!open) setEmojiAt(null);
              }}
              onSelect={insertEmoji}
              onCloseAutoFocus={(event) => {
                // 닫히면 포커스는 편집기로 돌아간다
                event.preventDefault();
                editorRef.current?.commands.focus();
              }}
            />
          ) : null}
          {emojiMenu.state && emojiMenu.state.items.length ? (
            <CaretPopup
              editor={editor}
              clientRect={emojiMenu.state.clientRect}
              listId={emojiListId}
              activeOptionId={
                emojiMenu.state.items[emojiMenu.active]
                  ? `${emojiListId}-${emojiMenu.active}`
                  : undefined
              }
            >
              <EmojiShortcodeMenu
                id={emojiListId}
                items={emojiMenu.state.items}
                activeIndex={emojiMenu.active}
                onActiveChange={emojiMenu.setActive}
                onSelect={emojiMenu.select}
              />
            </CaretPopup>
          ) : null}
          <MathPopover editor={editor} target={mathTarget} onClose={() => setMathTarget(null)} />
        </>
      ) : null}
    </div>
  );
}

/** 렌더 밖(플러그인 콜백)에서 최신 값을 읽는 상자 */
function latest<T>(initial: T) {
  let value = initial;
  return {
    get: () => value,
    set: (next: T) => {
      value = next;
    },
  };
}

type SuggestState<T> = {
  query: string;
  items: T[];
  range: Range;
  clientRect: () => DOMRect | null;
};

/**
 * 제안 목록 상태(슬래시 메뉴 · 멘션) — Suggestion 플러그인(콜백)과 React 상태를 잇는다.
 * 방향키로 고르고 Enter·Tab으로 넣는다.
 */
function useSuggestMenu<T>(run: (item: T, range: Range) => void) {
  const [state, setState] = React.useState<SuggestState<T> | null>(null);
  const [active, setActive] = React.useState(0);
  const live = React.useRef({ state, active, run });
  React.useLayoutEffect(() => {
    live.current = { state, active, run };
  });

  const select = React.useCallback((item: T) => {
    const st = live.current.state;
    if (st) live.current.run(item, st.range);
  }, []);

  // 플러그인은 처음 만든 콜백을 계속 쓰므로 한 번만 만들고 ref로 최신 상태를 본다
  const callbacks = React.useMemo(
    () => ({
      onChange: (next: SuggestState<T> | null) => {
        setState((prev) => {
          if (!next || prev?.query !== next.query) setActive(0);
          return next;
        });
      },
      onKeyDown: (event: KeyboardEvent) => {
        const { state: st, active: i } = live.current;
        if (!st) return false;
        const n = st.items.length;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          if (n) setActive((i + (event.key === "ArrowDown" ? 1 : n - 1)) % n);
          return true;
        }
        if ((event.key === "Enter" || event.key === "Tab") && n) {
          select(st.items[Math.min(i, n - 1)]!);
          return true;
        }
        return false;
      },
    }),
    [select],
  );

  return { state, active, setActive, select, callbacks };
}
