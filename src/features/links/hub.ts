import type { Editor } from "@tiptap/core";
import type { LinkContent, LinkPreviewHost } from "@/components/editor/link-preview-host";
import { atlassianHtmlToDoc, siteBaseOf } from "@/components/editor/atlassian-content";
import { isReadableUrlProvider } from "@/lib/links/read";
import { createStore, type StoreApi } from "zustand/vanilla";
import { createLinkLoader, type LinkLoader } from "@/lib/links/link-loader";
import type { Connection, ConnectionKind } from "@/lib/links/connections";
import { parseLinkUrl } from "@/lib/links/parse-url";
import type { LinkSnapshot, LinkTarget } from "@/lib/links/types";
import type { Storage } from "@/lib/storage";
import {
  createConnectionsStore,
  type ConnectRequest,
  type ConnectionsStore,
} from "./connections-store";

/**
 * 외부 링크 허브 (external-links.md §4 · §5): 가져오기 로더 · 연결 스토어 · 에디터 등록부 · 에디터가 쓰는 호스트를 한 묶음으로.
 * 앱은 `index.ts`에서 하나만 만들고, 테스트는 메모리 저장소로 따로 만든다.
 */

export type LinkHubDeps = {
  storage: Storage;
  /** 원본 열기 (외부 브라우저) */
  open(url: string): void;
  /** 링크 글자 복사 (토스트는 허브가 아니라 이 함수가 알린다) */
  copy(url: string): void;
  /** 설정 › 연결을 연다 (탭과 「연결하기」 요청은 허브가 남긴다) */
  openSettings(): void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

/** 읽기 창 요청 (EDIT-47). 화면(`LinkReaderDialog`)이 구독해 대화상자를 연다 */
export type LinkReaderRequest = {
  url: string;
  /** 같은 주소를 다시 열어도 새 요청으로 알 수 있게 */
  seq: number;
  onImport?: (content: LinkContent) => void;
};
export type LinkReaderState = {
  request: LinkReaderRequest | null;
  close(): void;
};

export type LinkHub = {
  host: LinkPreviewHost;
  reader: StoreApi<LinkReaderState>;
  loader: LinkLoader;
  connections: ConnectionsStore;
  /** 열린 편집기를 등록한다. 스냅숏 갱신은 등록된 모든 편집기에 간다. 해제 함수를 돌려준다 */
  registerEditor(editor: Editor): () => void;
  /** 테스트 · 디버그: 요청했던 URL 목록 */
  readonly seenUrls: readonly string[];
};

/** 연결 종류 · 사이트에 맞는 URL인지 (토큰은 연결의 호스트로만 간다 — §6 안전 규칙과 같은 기준) */
export function matchesConnection(target: LinkTarget | null, conn: Connection): boolean {
  if (!target) return false;
  if (conn.kind === "github") return target.provider === "github";
  if (target.provider !== "jira" && target.provider !== "confluence") return false;
  return !!conn.site && hostOf(target.site) === hostOf(conn.site);
}

/**
 * 주소의 호스트가 Atlassian 연결의 사이트 호스트와 같은가 (본문 속 첨부 이미지 등 페이지 주소가 아닌 것도 — EDIT-48).
 * 토큰은 이때만 붙는다(Rust `link_image`도 같은 기준으로 다시 검사한다)
 */
export function isAtlassianSiteUrl(url: string, list: readonly Connection[]): boolean {
  let host: string;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    host = u.host;
  } catch {
    return false;
  }
  return list.some((c) => c.kind === "atlassian" && !!c.site && hostOf(c.site) === host);
}

/** 사이트 호스트 — parse-url은 호스트만(`acme.atlassian.net`), 연결은 주소(`https://…`)로 저장한다 */
const hostOf = (s: string) => {
  try {
    return new URL(s.includes("://") ? s : `https://${s}`).host;
  } catch {
    return s;
  }
};

/** 「연결하기」 요청: Atlassian이면 URL의 사이트 주소, GitHub면 종류만 */
export function connectRequestFor(url: string): { kind: ConnectionKind; site?: string } {
  const target = parseLinkUrl(url);
  if (target?.provider === "github") return { kind: "github" };
  if (target?.provider === "jira" || target?.provider === "confluence") {
    return { kind: "atlassian", site: `https://${target.site}` };
  }
  return { kind: "atlassian" };
}

/** 노드 속성에 든 스냅숏 (편집기 문서를 훑는다 — 로더가 이번 세션에 받은 적 없는 URL을 채운다) */
function snapshotIn(editor: Editor, url: string): LinkSnapshot | null {
  if (editor.isDestroyed) return null;
  let found: LinkSnapshot | null = null;
  editor.state.doc.descendants((node) => {
    if (found) return false;
    if (
      (node.type.name === "linkChip" || node.type.name === "linkCard") &&
      node.attrs.url === url
    ) {
      found = (node.attrs.snapshot as LinkSnapshot | null) ?? null;
      return false;
    }
    return undefined;
  });
  return found;
}

export function createLinkHub(deps: LinkHubDeps): LinkHub {
  const editors = new Set<Editor>();
  const seen = new Set<string>();

  const loader = createLinkLoader({
    fetch: (url) => deps.storage.fetchLink(url),
    onSnapshot: (url, snapshot, fetchedAt) => {
      for (const editor of editors) {
        if (!editor.isDestroyed) editor.commands.updateLinkSnapshots(url, snapshot, fetchedAt);
      }
    },
    knownSnapshot: (url) => {
      for (const editor of editors) {
        const s = snapshotIn(editor, url);
        if (s) return s;
      }
      return null;
    },
    now: deps.now,
    sleep: deps.sleep,
  });

  const request = (url: string, opts?: { force?: boolean }) => {
    seen.add(url);
    loader.request(url, opts);
  };

  // 저장 뒤: 이 연결로 풀릴 수 있었던(unauthorized) URL만 강제로 다시 받는다 (§4 · §5.3)
  const connections = createConnectionsStore({
    storage: deps.storage,
    onSaved: (conn) => {
      for (const url of seen) {
        if (loader.get(url)?.state !== "unauthorized") continue;
        if (matchesConnection(parseLinkUrl(url), conn)) loader.request(url, { force: true });
      }
    },
  });

  let readerSeq = 0;
  const reader = createStore<LinkReaderState>()((set) => ({
    request: null,
    close: () => set({ request: null }),
  }));

  const host: LinkPreviewHost = {
    get: (url) => loader.get(url),
    subscribe: (listener) => loader.subscribe(listener),
    request,
    open: (url) => deps.open(url),
    copy: (url) => deps.copy(url),
    connect: (url) => {
      const req: Omit<ConnectRequest, "seq"> = connectRequestFor(url);
      connections.getState().connect(req);
      deps.openSettings();
    },
    searchSources: () => {
      // 순수 조회: 목록을 아직 읽지 않았으면 일단 연결된 것으로 보고 검색하게 둔다.
      // 연결이 없으면 검색 결과가 unauthorized로 와서 「연결하기」가 보인다
      const { list, loaded } = connections.getState();
      const has = (kind: ConnectionKind) => !loaded || list.some((c) => c.kind === kind);
      return [
        { source: "jira", connected: has("atlassian") },
        { source: "confluence", connected: has("atlassian") },
        { source: "github", connected: has("github") },
      ];
    },
    warmSearch: () => {
      // 목록을 아직 읽지 않았으면(설정을 연 적 없음) 읽기를 시작한다. 렌더 밖(팝오버 열림)에서 부른다
      if (!connections.getState().loaded) void connections.getState().load();
    },
    search: (source, query) => deps.storage.searchLinks(source, query),
    connectSource: (source) => {
      connections.getState().connect({ kind: source === "github" ? "github" : "atlassian" });
      deps.openSettings();
    },
    openReader: (url, opts) => {
      if (!isReadableUrlProvider(parseLinkUrl(url)?.provider)) return false;
      reader.setState({ request: { url, seq: ++readerSeq, onImport: opts?.onImport } });
      return true;
    },
    readContent: async (url) => {
      if (!isReadableUrlProvider(parseLinkUrl(url)?.provider))
        return { ok: false, reason: "unsupported" };
      const result = await deps.storage.readLink(url);
      if (!result.ok) return { ok: false, reason: result.reason };
      const doc = atlassianHtmlToDoc(result.html, { base: siteBaseOf(url), mode: "import" });
      return { ok: true, content: { url, snapshot: result.snapshot, doc } };
    },
  };

  return {
    host,
    reader,
    loader,
    connections,
    registerEditor(editor) {
      editors.add(editor);
      return () => {
        editors.delete(editor);
      };
    },
    get seenUrls() {
      return [...seen];
    },
  };
}
