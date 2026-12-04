import { NoteEditor, type NoteEditorProps } from "@/components/editor/note-editor";
import type { LinkPreviewHost } from "@/components/editor/link-preview-host";
import { toast } from "@/components/ui/toast";
import { createLinkLoader } from "@/lib/links/link-loader";
import { createMemoryStorage } from "@/lib/storage/memory";

// 견본 호스트: 가져오기는 메모리 저장소의 fetchLink를 쓰고(규칙은 memory.ts 주석), 열기 · 연결은 토스트로만 보인다.
const memory = createMemoryStorage();
const loader = createLinkLoader({ fetch: (url) => memory.fetchLink(url), onSnapshot: () => {} });

const debugLinkHost: LinkPreviewHost = {
  get: (url) => loader.get(url),
  subscribe: (listener) => loader.subscribe(listener),
  request: (url, opts) => loader.request(url, opts),
  isAvailable: () => true,
  open: (url) => toast(`열 URL: ${url}`),
  copy: (url) => {
    void navigator.clipboard?.writeText(url);
  },
  connect: () => toast("연결은 설정 › 연결에서 할 수 있어요"),
};

/** 스토리·Debug 전용: 본문 폭(--content-w)에 에디터 하나를 그린다. 외부 링크는 견본 호스트를 쓴다 */
export function EditorSpecimen(props: NoteEditorProps) {
  return (
    <div className="mx-auto w-full max-w-(--content-w)">
      <NoteEditor linkPreview={debugLinkHost} {...props} />
    </div>
  );
}
