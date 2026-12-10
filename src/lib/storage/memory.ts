/* i18n-ignore-file — 브라우저 미리보기·스토리·테스트용 메모리 저장소. 실제 앱은 tauri.ts를 쓰고, 여기 오류 문구는 개발용 */
import { normalizePage, normalizeWorkspace } from "./schema";
import {
  attachmentKind,
  limitFor,
  oversizeMessage,
  type AttachmentKind,
} from "../attachments/limits";
import {
  StorageError,
  type AttachmentInfo,
  type Connection,
  type ConnectionInput,
  type ConnectionSaveResult,
  type ConnectionVerifyResult,
  type AiProvider,
  type AiSaveResult,
  type AiTestResult,
  type LinkFetchResult,
  type AttachmentPickKind,
  type DocumentFile,
  type AppImportPick,
  type EnexPick,
  type DocumentPick,
  type Page,
  type Storage,
  type WorkspaceInfo,
  type WorkspaceMeta,
} from "./types";
import { isValidId, ulid } from "./ulid";
import { createMemorySync, type MemorySyncOptions } from "./memory-sync";
import { parseLinkUrl } from "../links/parse-url";
import type { JiraIssueType, JiraStatusCategory, LinkSnapshot, LinkTarget } from "../links/types";
import type { LinkSearchItem, LinkSearchResult, LinkSearchSource } from "../links/search";
import type { LinkImageResult, LinkReadResult } from "../links/read";

type MemoryOptions = {
  pages?: Page[];
  /** 폴더 동기화 흉내 (SYNC-01) */
  sync?: MemorySyncOptions;
  workspace?: Partial<WorkspaceMeta>;
  /** null이면 첫 실행 상태(워크스페이스 없음) */
  info?: Omit<WorkspaceInfo, "token"> | null;
  /** 지난 폴더가 없어진 상태 흉내 */
  missingPath?: string;
  /** 폴더 선택 대화상자 결과 흉내 */
  pickResult?: Omit<WorkspaceInfo, "token"> | null;
  /** 저장 실패 흉내 — 이 함수가 오류를 돌려주면 writePage가 실패한다 */
  failWrite?: (page: Page) => StorageError | undefined;
  /** 폴더 전환 실패 흉내 — 이 함수가 오류를 돌려주면 switchWorkspace가 실패한다 (예: `locked`) */
  failSwitch?: (path: string) => StorageError | undefined;
  /** 바깥 변경 흉내 — true를 돌려주면 writePage가 「바깥 내용을 버전 기록에 남겼다」고 알린다 (DATA-07) */
  keepsExternal?: (page: Page) => boolean;
  /** 이미지 선택 대화상자 결과 흉내 — 바이트를 주면 그 이미지를 넣은 것으로 */
  pickAsset?: () => Uint8Array | null;
  /** 문서 고르기 대화상자 결과 흉내 (없으면 브라우저 파일 선택) */
  pickDocuments?: () => DocumentPick | null;
  /** 다른 앱에서 가져오기 고르기 결과 흉내. 없으면 unsupported (브라우저에서는 zip·폴더를 읽지 못한다) */
  pickAppSource?: (kind: "zip" | "folder") => AppImportPick | null;
  pickEnexFiles?: () => EnexPick | null;
  /** ENEX 파일 한 개의 글 (번호 → 글). 없으면 not_found */
  readEnexFile?: (id: number) => string;
  /** 다른 앱 가져오기 항목 바이트 (경로 → 바이트) */
  appImportBytes?: Record<string, Uint8Array>;
  /** 가져올 상대 경로 이미지 (dir/src → 바이트). 없으면 not_found */
  importImages?: Record<string, Uint8Array>;
  /** fetchAsset이 부르는 fetch (테스트용) */
  fetchAsset?: (url: string) => Promise<Response>;
  /** 파일 첨부 고르기 결과 흉내. 없으면 브라우저 파일 선택 */
  pickAttachment?: (
    kind: AttachmentPickKind,
  ) => { name: string; bytes: Uint8Array; mime?: string } | null;
  /** importFile이 읽을 파일 (끌어 놓기 경로 → 이름·바이트). 없으면 not_found */
  importAttachments?: Record<string, { name: string; bytes: Uint8Array; mime?: string }>;
  /** 처음부터 있는 이미지 (경로 → 바이트) */
  assets?: Record<string, Uint8Array>;
  /** 백업 불러오기 결과 흉내 (기본: 취소) */
  restoreResult?: Omit<WorkspaceInfo, "token"> | null;
  /** 처음부터 있는 자동 백업 이름 */
  backups?: string[];
};

/** 내용 앞 바이트로 이미지 종류 판별 (src-tauri storage::sniff_image와 같은 규칙) */
export function sniffImage(b: Uint8Array): string | null {
  const at = (i: number, s: string) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));
  if (at(0, "\x89PNG\r\n\x1a\n")) return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (at(0, "GIF87a") || at(0, "GIF89a")) return "gif";
  if (at(0, "RIFF") && at(8, "WEBP")) return "webp";
  if (at(4, "ftyp") && (at(8, "avif") || at(8, "avis"))) return "avif";
  return null;
}

const ASSET_MAX_BYTES = 25 * 1024 * 1024;
/** 페이지마다 남기는 버전 수 (src-tauri storage::history::HISTORY_KEEP과 같다) */
export const HISTORY_KEEP = 50;

/** UTC 밀리초 → 버전 이름 `YYYYMMDDTHHMMSSmmmZ` (Rust version_name과 같은 형식) */
export function versionName(ms: number): string {
  const d = new Date(ms);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}${p(d.getUTCMilliseconds(), 3)}Z`;
}

/** 본문의 글자 수: 모든 text 노드의 글자 합 (Rust char_count와 같은 규칙) */
export function contentChars(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((n, v) => n + contentChars(v), 0);
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    const own = typeof o.text === "string" ? [...o.text].length : 0;
    return own + Object.values(o).reduce<number>((n, v) => n + contentChars(v), 0);
  }
  return 0;
}
const ASSET_PATH = /^assets\/([0-9A-HJKMNP-TV-Z]{26})\/([A-Za-z0-9_-][A-Za-z0-9._-]{0,99})$/;

// 검색(EDIT-41) 샘플. Jira 주소는 연결된 사이트 호스트를 따른다
const SEARCH_UPDATED = "2026-12-01T09:00:00.000Z";
const JIRA_SEARCH_ROWS: [string, string, JiraIssueType, string, JiraStatusCategory][] = [
  ["CET-101", "로그인 화면 오류 수정", "bug", "진행 중", "inProgress"],
  ["CET-102", "노트 목록 정렬 기준 추가", "story", "해야 할 일", "todo"],
  ["CET-115", "Markdown 내보내기 회귀 확인", "task", "완료", "done"],
  ["CET-120", "Export PDF page break", "task", "검토 중", "inProgress"],
  ["CET-128", "검색 인덱스 재빌드 성능", "task", "해야 할 일", "todo"],
  ["CET-133", "설정 화면 키보드 이동", "story", "진행 중", "inProgress"],
  ["CET-140", "백업 복원 실패 메시지", "bug", "완료", "done"],
  ["CET-147", "링크 카드 미리보기 간격", "task", "해야 할 일", "todo"],
];
const GITHUB_SEARCH_ROWS: [
  string,
  number,
  "issue" | "pull",
  string,
  "open" | "closed" | "merged" | "draft",
][] = [
  ["acme/notes-app", 41, "pull", "Tiptap 3 업그레이드", "open"],
  ["acme/notes-app", 38, "issue", "백업 폴더 경로 오류", "closed"],
  ["acme/notes-app", 44, "pull", "링크 칩 레이아웃 정리", "merged"],
  ["acme/notes-app", 47, "issue", "Windows 단축키 충돌", "open"],
  ["acme/notes-app", 49, "pull", "검색 인덱스 증분 갱신", "draft"],
  ["acme/web-clipper", 12, "issue", "Safari 붙여넣기 이미지 누락", "open"],
  ["acme/web-clipper", 15, "pull", "표 변환 개선", "merged"],
  ["acme/web-clipper", 17, "issue", "설정 저장 시 토큰 초기화", "closed"],
];

// Confluence 검색(EDIT-48) 샘플: [페이지 id, 제목, 스페이스, 발췌]
const CONFLUENCE_SEARCH_ROWS: [string, string, string, string][] = [
  ["98304", "릴리스 체크리스트", "엔지니어링", "배포 전에 확인할 항목과 담당자를 정리합니다."],
  ["98311", "온보딩 가이드", "엔지니어링", "새로 합류한 사람이 첫 주에 할 일을 모았습니다."],
  ["98320", "디자인 원칙", "디자인", "콘텐츠가 주인공, 조용한 위계, 키보드 우선."],
  ["98342", "장애 대응 절차", "운영", "알림을 받으면 상황판을 열고 담당자를 지정합니다."],
  ["98357", "2026 로드맵", "제품", "분기별 목표와 핵심 지표를 정리한 문서입니다."],
  ["98365", "API 오류 코드 표", "엔지니어링", "서버가 돌려주는 오류 코드와 뜻."],
];

/** 읽기 창 견본 본문 (Confluence 내보내기 HTML과 비슷한 모양 — 상대 주소 이미지 · 표 · 코드 포함) */
const SAMPLE_CONFLUENCE_HTML = `<h2>목적</h2><p>배포 전에 확인할 항목을 한곳에 모읍니다. 자세한 절차는 <a href="/wiki/spaces/ENG/pages/98342">장애 대응 절차</a>를 봅니다.</p>
<h2>확인 항목</h2><ul><li><p>모든 테스트 통과</p></li><li><p>변경 기록 작성</p></li><li><p>릴리스 노트 검토</p></li></ul>
<table><tbody><tr><th><p>단계</p></th><th><p>담당</p></th></tr><tr><td><p>빌드</p></td><td><p>샘플 사용자</p></td></tr><tr><td><p>배포</p></td><td><p>운영팀</p></td></tr></tbody></table>
<pre>pnpm check &amp;&amp; pnpm tauri build</pre>
<p><img src="/wiki/download/attachments/98304/diagram.png" alt="배포 흐름" width="600"></p>
<p>문의는 <strong>#release</strong> 채널로 남겨 주세요.</p>`;
const SAMPLE_JIRA_HTML = `<p>로그인 화면에서 비밀번호를 틀리면 오류 문구가 두 번 나옵니다.</p><h3>재현</h3><ol><li>로그인 화면을 연다</li><li>틀린 비밀번호를 넣는다</li></ol><p>기대: 오류 문구 한 번.</p>`;
/** 견본 이미지 (1×1 회색 PNG) */
const SAMPLE_IMAGE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN89+7dfwAJZwPh3uRjVgAAAABJRU5ErkJggg==";

/** 빈 검색어는 앞 5개, 아니면 키·제목에 글자가 들어간 항목을 최대 10개 */
function filterSearchItems(items: LinkSearchItem[], query: string): LinkSearchItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.slice(0, 5);
  return items
    .filter((item) => {
      const s = item.snapshot;
      const hay =
        s.provider === "jira"
          ? `${s.key} ${s.summary}`
          : s.provider === "github"
            ? `${s.repo}#${s.number} ${s.title}`
            : s.provider === "confluence"
              ? `${s.title} ${s.space ?? ""}`
              : "";
      return hay.toLowerCase().includes(q);
    })
    .slice(0, 10);
}

/**
 * 스토리·테스트용 메모리 저장소. Rust 커맨드와 같은 규칙을 따른다
 * (id 검사, 휴지통 밖 페이지 영구 삭제 거부, 워크스페이스 없으면 no_workspace).
 * 값은 복사해서 보관한다 — 호출한 쪽이 객체를 고쳐도 저장된 값은 바뀌지 않는다.
 */
export function createMemoryStorage(options: MemoryOptions = {}): Storage & {
  /** 테스트에서 저장된 내용을 확인할 때 */
  snapshot(): {
    pages: Page[];
    workspace: WorkspaceMeta | null;
    exports: { fileName: string; text: string }[];
  };
  /** 바깥(다른 앱)에서 파일을 바꾼 것처럼 (DATA-07 테스트·스토리) */
  external(change: { pages?: Page[]; removed?: string[]; workspace?: WorkspaceMeta }): void;
} {
  const clone = <T>(v: T): T => structuredClone(v);
  /** 워크스페이스를 열 때마다 새 토큰을 준다 (DATA-03). 메모리 구현도 Rust와 같은 규칙을 따른다 */
  let tokenSeq = 0;
  let info: WorkspaceInfo | null = null;
  {
    const first =
      options.info === undefined ? { name: "CetusNote", path: "/memory/CetusNote" } : options.info;
    if (first) info = { ...first, token: ++tokenSeq };
  }
  const pages = new Map((options.pages ?? []).map((p) => [p.id, clone(p)]));
  let workspace: WorkspaceMeta | null = options.workspace
    ? normalizeWorkspace(options.workspace)
    : null;
  let settings: Record<string, unknown> | null = null;
  let reminders: unknown | null = null;
  const exports: { fileName: string; text: string }[] = [];
  const sync = createMemorySync(options.sync);
  /** 버전 기록: 페이지 id → 오래된 것부터 */
  const history = new Map<string, { id: string; savedAt: string; page: Page }[]>();
  /** 바깥 변경 — scanChanges가 돌려주고 비운다 */
  const outside = { changed: new Set<string>(), removed: new Set<string>(), meta: false };
  /** 자동 백업 이름(오래된 것이 앞) */
  const backups = [...(options.backups ?? [])].sort();
  const assets = new Map(Object.entries(options.assets ?? {}));
  /** 문서 가져오기로 고른 파일(번호 → 파일) — readDocumentBytes가 읽는다 */
  const picked = new Map<string, File>();
  let assetSeq = 0;
  /** 파일 첨부의 원래 이름·형식 (경로 → 값). 바이트는 assets 맵에 있다 */
  const attachmentMeta = new Map<string, { name: string; mime: string }>();
  const attachmentUrls = new Map<string, string>();
  // 외부 링크 (ADR-032). 미리보기용 가짜 서비스다. 규칙:
  // - 연결 확인 · 저장은 400ms 뒤에 된다. 토큰이 "bad"이거나 없으면 unauthorized, 사이트가 https가 아니면 invalid.
  // - 가져오기는 600ms 뒤에 된다. URL에 "error"가 있으면 network, "notfound"가 있으면 notFound.
  //   Jira·Confluence는 같은 호스트의 Atlassian 연결이 없으면 unauthorized, 있으면 견본 스냅숏.
  //   GitHub·웹 링크는 항상 성공한다. 견본에는 키·번호·제목 힌트·도메인이 그대로 들어간다.
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const siteOf = (raw: string): string | null => {
    try {
      const u = new URL(raw.trim());
      return u.protocol === "https:" ? u.origin : null;
    } catch {
      return null;
    }
  };
  /** 호환 서버 주소 검증 (Rust `validate_base_url`과 같은 규칙): https, 또는 로컬 http만 */
  const aiBaseUrl = (raw: string | undefined): string | undefined => {
    try {
      const u = new URL((raw ?? "").trim());
      const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
      if (!(u.protocol === "https:" || (u.protocol === "http:" && local))) return undefined;
      if (u.username || u.password || u.search || u.hash) return undefined;
      return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
    } catch {
      return undefined;
    }
  };
  const connections: Connection[] = [];
  /** 미리보기의 에이전트 연결 허용 값 (DATA-12). 기본은 꺼짐 */
  let mcpAccessAllowed = false;
  const connectionTokens = new Map<string, string>();
  // AI 제공자 (SET-09): 목록은 키 없이, 키는 별도 맵(키체인 자리)에 둔다
  const aiProviders: AiProvider[] = [];
  const aiKeys = new Map<string, string>();
  const checkConnection = async (input: ConnectionInput): Promise<ConnectionVerifyResult> => {
    await wait(400);
    if (input.kind === "atlassian" && !siteOf(input.site ?? ""))
      return { ok: false, reason: "invalid" };
    const token = input.token?.trim() || (input.id ? connectionTokens.get(input.id) : undefined);
    if (!token || token === "bad") return { ok: false, reason: "unauthorized" };
    return {
      ok: true,
      account: input.kind === "atlassian" ? input.email?.trim() || "샘플 사용자" : "sample-user",
    };
  };
  const sampleLink = (t: LinkTarget): LinkSnapshot => {
    const updated = "2026-12-01T09:00:00.000Z";
    switch (t.provider) {
      case "jira":
        return {
          provider: "jira",
          key: t.key,
          summary: `${t.key} 샘플 작업`,
          issueType: "task",
          status: { name: "진행 중", category: "inProgress" },
          assignee: "샘플 사용자",
          project: t.key.split("-")[0],
          updated,
        };
      case "confluence":
        return {
          provider: "confluence",
          title: t.titleHint ?? `샘플 페이지 ${t.pageId}`,
          ...(t.space ? { space: t.space } : {}),
          updated,
          excerpt: "샘플 본문입니다. 실제 내용은 서비스에서 가져와요.",
        };
      case "github":
        return {
          provider: "github",
          kind: t.kind,
          repo: `${t.owner}/${t.repo}`,
          number: t.number,
          title: `샘플 ${t.kind === "pull" ? "풀 리퀘스트" : "이슈"} ${t.number}`,
          state: t.kind === "pull" ? "merged" : "open",
          author: "sample-user",
          updated,
        };
      case "web":
        return {
          provider: "web",
          title: `${t.domain} 샘플 페이지`,
          description: "미리보기 샘플 설명입니다.",
          siteName: t.domain,
          domain: t.domain,
        };
    }
  };
  const storeAttachment = (
    pageId: string,
    picked: { name: string; bytes: Uint8Array; mime?: string },
    kind: AttachmentPickKind,
  ) => storeAttachmentImpl(pageId, picked, kind, assets, attachmentMeta);

  /** 최근 워크스페이스(맨 앞이 최근). 메모리 구현은 열 때마다 앞에 둔다 */
  const recent: WorkspaceInfo[] = info ? [{ ...info }] : [];
  const open = (w: Omit<WorkspaceInfo, "token">): WorkspaceInfo => {
    info = { ...w, token: ++tokenSeq };
    const i = recent.findIndex((x) => x.path === w.path);
    if (i >= 0) recent.splice(i, 1);
    recent.unshift({ ...info });
    return { ...info };
  };

  const need = () => {
    if (!info) throw new StorageError("no_workspace", "워크스페이스가 열려 있지 않아요");
  };

  return {
    async workspaceStatus() {
      return {
        workspace: info && { ...info },
        missingPath: info ? null : (options.missingPath ?? null),
        defaultPath: "/memory/Documents/CetusNote",
      };
    },
    async openDefaultWorkspace() {
      return open({ name: "CetusNote", path: "/memory/Documents/CetusNote" });
    },
    async recentWorkspaces() {
      return recent.map((w) => ({ ...w, current: w.path === info?.path }));
    },
    async switchWorkspace(path) {
      const w = recent.find((x) => x.path === path);
      if (!w) throw new StorageError("invalid_path", "최근 목록에 없는 폴더예요");
      const failure = options.failSwitch?.(path);
      if (failure) throw failure;
      return open({ name: w.name, path: w.path });
    },
    async forgetWorkspace(path) {
      if (path === info?.path)
        throw new StorageError("invalid_path", "지금 열린 워크스페이스는 목록에서 뺄 수 없어요");
      const i = recent.findIndex((x) => x.path === path);
      if (i >= 0) recent.splice(i, 1);
    },
    async createWorkspace(name) {
      const trimmed = name.trim();
      if (!trimmed || /[/\\:]/.test(trimmed) || trimmed.startsWith("."))
        throw new StorageError("invalid_path", "폴더 이름으로 쓸 수 없는 이름이에요");
      const path = `/memory/Documents/${trimmed}`;
      if (recent.some((w) => w.path === path))
        throw new StorageError("already_exists", "같은 이름의 폴더가 이미 있어요");
      return open({ name: trimmed, path });
    },
    async pickWorkspace() {
      const picked =
        options.pickResult === undefined
          ? { name: "CetusNote", path: "/memory/CetusNote" }
          : options.pickResult;
      return picked && open({ ...picked });
    },
    async readWorkspace() {
      need();
      return normalizeWorkspace(workspace, info!.name);
    },
    async writeWorkspace(meta) {
      need();
      workspace = clone(meta);
    },
    async appendQuickNote(note) {
      need();
      const base = normalizeWorkspace(workspace, info!.name);
      workspace = { ...base, quickNotes: [...base.quickNotes, clone(note)] };
    },
    async loadPageMeta() {
      need();
      return {
        pages: [...pages.values()].map((p) => {
          const meta = clone(p);
          delete (meta as Partial<Page>).content;
          return normalizePage(meta);
        }),
        errors: [],
      };
    },
    async loadPages() {
      need();
      return { pages: [...pages.values()].map((p) => normalizePage(clone(p))), errors: [] };
    },
    async writePage(page) {
      need();
      if (!isValidId(page.id)) throw new StorageError("invalid_id", `잘못된 페이지 id: ${page.id}`);
      const failure = options.failWrite?.(page);
      if (failure) throw failure;
      const kept = options.keepsExternal?.(page) ?? false;
      pages.set(page.id, clone(page));
      return kept;
    },
    async purgePage(id) {
      need();
      if (!isValidId(id)) throw new StorageError("invalid_id", `잘못된 페이지 id: ${id}`);
      const page = pages.get(id);
      if (!page) throw new StorageError("not_found", `페이지 없음: ${id}`);
      if (!page.trashedAt)
        throw new StorageError("not_trashed", "휴지통에 있는 페이지만 영구 삭제할 수 있어요");
      pages.delete(id);
      for (const path of assets.keys()) if (path.startsWith(`assets/${id}/`)) assets.delete(path);
      for (const path of attachmentMeta.keys())
        if (path.startsWith(`assets/${id}/`)) attachmentMeta.delete(path);
      history.delete(id);
    },
    async saveVersion(page) {
      need();
      if (!isValidId(page.id)) throw new StorageError("invalid_id", `잘못된 페이지 id: ${page.id}`);
      const list = history.get(page.id) ?? [];
      let ms = Date.now();
      // 같은 밀리초에 또 쓰면 한 밀리초씩 밀어 이름을 비운다
      while (list.some((v) => v.id === versionName(ms))) ms += 1;
      const copy = clone(page);
      const id = versionName(ms);
      const savedAt = new Date(ms).toISOString();
      list.push({ id, savedAt, page: copy });
      list.splice(0, Math.max(0, list.length - HISTORY_KEEP));
      history.set(page.id, list);
      const size = new TextEncoder().encode(JSON.stringify(copy, null, 2)).length + 1;
      return { id, savedAt, size, chars: contentChars(copy.content) };
    },
    async listVersions(pageId) {
      need();
      if (!isValidId(pageId)) throw new StorageError("invalid_id", `잘못된 페이지 id: ${pageId}`);
      return [...(history.get(pageId) ?? [])].reverse().map((v) => ({
        id: v.id,
        savedAt: v.savedAt,
        size: new TextEncoder().encode(JSON.stringify(v.page, null, 2)).length + 1,
        chars: contentChars(v.page.content),
      }));
    },
    async readVersion(pageId, versionId) {
      need();
      if (!isValidId(pageId)) throw new StorageError("invalid_id", `잘못된 페이지 id: ${pageId}`);
      if (!/^[0-9]{8}T[0-9]{9}Z$/.test(versionId))
        throw new StorageError("invalid_version", `잘못된 버전 이름: ${versionId}`);
      const found = (history.get(pageId) ?? []).find((v) => v.id === versionId);
      if (!found) throw new StorageError("not_found", `버전 없음: ${versionId}`);
      return normalizePage(clone(found.page));
    },
    async deleteVersions(pageId) {
      need();
      if (!isValidId(pageId)) throw new StorageError("invalid_id", `잘못된 페이지 id: ${pageId}`);
      history.delete(pageId);
    },
    async writeAsset(pageId, bytes) {
      need();
      if (!isValidId(pageId)) throw new StorageError("invalid_id", `잘못된 페이지 id: ${pageId}`);
      if (bytes.length > ASSET_MAX_BYTES)
        throw new StorageError("too_large", "이미지가 25MB보다 커요");
      const ext = sniffImage(bytes);
      if (!ext)
        throw new StorageError("unsupported_image", "PNG·JPEG·GIF·WebP·AVIF만 넣을 수 있어요");
      const path = `assets/${pageId}/img-${Date.now()}-${assetSeq++}.${ext}`;
      assets.set(path, bytes.slice());
      return path;
    },
    async readAsset(path) {
      need();
      if (!ASSET_PATH.test(path))
        throw new StorageError("invalid_asset", `잘못된 이미지 경로: ${path}`);
      const bytes = assets.get(path);
      if (!bytes) throw new StorageError("not_found", `이미지 없음: ${path}`);
      return bytes.slice();
    },
    async pickAsset(pageId) {
      const bytes = options.pickAsset ? options.pickAsset() : await pickFile();
      return bytes ? this.writeAsset(pageId, bytes) : null;
    },
    async pickFile(pageId, o) {
      need();
      const kind = o?.kind ?? "file";
      const picked = options.pickAttachment
        ? options.pickAttachment(kind)
        : await pickAttachmentFile(kind);
      return picked ? storeAttachment(pageId, picked, kind) : null;
    },
    async importAttachmentBytes(pageId, file, o) {
      need();
      return storeAttachment(pageId, file, o?.kind ?? "file");
    },
    async importFile(pageId, path, o) {
      need();
      const src = options.importAttachments?.[path];
      if (!src) throw new StorageError("not_found", `파일이 없어요: ${path}`);
      return storeAttachment(pageId, src, o?.kind ?? "file");
    },
    async revealAsset() {
      throw new StorageError("unsupported", "브라우저 미리보기에서는 Finder에서 보여 줄 수 없어요");
    },
    async openAsset() {
      throw new StorageError("unsupported", "브라우저 미리보기에서는 기본 앱으로 열 수 없어요");
    },
    async saveAssetAs(path) {
      need();
      const bytes = assets.get(path);
      const meta = attachmentMeta.get(path);
      if (!bytes || !meta) throw new StorageError("not_found", `파일 없음: ${path}`);
      if (typeof document === "undefined")
        throw new StorageError("unsupported", "저장 대화상자를 쓸 수 없어요");
      const url = URL.createObjectURL(new Blob([bytes.slice()], { type: meta.mime }));
      const a = document.createElement("a");
      a.href = url;
      a.download = meta.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      return meta.name;
    },
    async resolveAssetSrc(path) {
      need();
      const bytes = assets.get(path);
      const meta = attachmentMeta.get(path);
      if (!bytes || !meta) throw new StorageError("not_found", `파일 없음: ${path}`);
      let url = attachmentUrls.get(path);
      if (!url) {
        url = URL.createObjectURL(new Blob([bytes.slice()], { type: meta.mime }));
        attachmentUrls.set(path, url);
      }
      return url;
    },
    async fetchAsset(pageId, url) {
      if (!/^https?:\/\//i.test(url))
        throw new StorageError("fetch_failed", "http·https 링크만 가져올 수 있어요");
      let bytes: Uint8Array;
      try {
        const res = options.fetchAsset ? await options.fetchAsset(url) : await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        bytes = new Uint8Array(await res.arrayBuffer());
      } catch (e) {
        throw new StorageError("fetch_failed", e instanceof Error ? e.message : String(e));
      }
      return this.writeAsset(pageId, bytes);
    },
    async readReminders() {
      return reminders && clone(reminders);
    },
    async writeReminders(next) {
      reminders = clone(next);
    },
    async readSettings() {
      return settings && clone(settings);
    },
    async writeSettings(next) {
      settings = clone(next);
    },
    async setLocale() {
      // 브라우저 미리보기는 네이티브 메뉴가 없어 언어를 따로 저장하지 않는다
    },
    async setAppIcon() {
      // 브라우저 미리보기에는 Dock·창 아이콘이 없다
    },
    async appExecutablePath() {
      // 브라우저 미리보기에는 실행 파일이 없다. 명령을 보여 주기만 하도록 예시 경로를 준다
      return "/Applications/CetusNote.app/Contents/MacOS/cetusnote";
    },
    async mcpStatus() {
      // 브라우저 미리보기에는 MCP 서버가 없다. ?fakeMcp=connected|configured 로 상태를 바꿔 본다
      const fake =
        typeof location === "undefined"
          ? null
          : new URLSearchParams(location.search).get("fakeMcp");
      const accessAllowed = mcpAccessAllowed || fake === "connected";
      if (fake === "connected")
        return {
          sessions: [{ pid: 1, client: "claude-code", since: 0 }],
          claudeCode: true,
          claudeDesktop: false,
          accessAllowed,
        };
      return {
        sessions: [],
        claudeCode: fake === "configured",
        claudeDesktop: false,
        accessAllowed,
      };
    },
    async setMcpAccess(allowed: boolean) {
      mcpAccessAllowed = allowed;
    },
    async exportCsv(fileName, text) {
      exports.push({ fileName, text });
      return fileName;
    },
    async exportMarkdown(fileName, text) {
      exports.push({ fileName, text });
      return { name: fileName, skipped: 0 };
    },
    async exportWorkspaceMarkdown(manifest) {
      // 브라우저 미리보기: 대화상자 대신 목록을 JSON 파일로 내려받는다(글·이미지 경로 확인용)
      const written = manifest.files.filter((f) => "text" in f).length;
      if (typeof document !== "undefined") {
        const url = URL.createObjectURL(
          new Blob([JSON.stringify(manifest, null, 2)], { type: "application/json" }),
        );
        const a = document.createElement("a");
        a.href = url;
        a.download = `${manifest.rootName}.manifest.json`;
        a.click();
        URL.revokeObjectURL(url);
      }
      return { folder: manifest.rootName, failed: [], written };
    },
    async revealWorkspaceExport() {},
    async exportBackup(fileName) {
      need();
      return fileName;
    },
    async quitBackup() {
      need();
      // 메모리 저장소는 종료 백업을 만들지 않는다 (스토리·테스트용)
      return null;
    },
    async autoBackup(today) {
      need();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(today))
        throw new StorageError("invalid_date", `잘못된 날짜: ${today}`);
      const name = `CetusNote-${today}.zip`;
      if (backups.includes(name)) return null;
      backups.push(name);
      backups.sort();
      backups.splice(0, Math.max(0, backups.length - 7));
      return name;
    },
    async listBackups() {
      return [...backups].reverse();
    },
    async revealBackups() {},
    async restoreBackup() {
      const picked = options.restoreResult ?? null;
      return picked && open(picked);
    },
    async pickDocuments() {
      if (options.pickDocuments) return options.pickDocuments();
      return pickDocumentFiles(picked);
    },
    async takeOpenedFiles() {
      return { files: [], skipped: [] };
    },
    async readOpenedFile() {
      throw new StorageError("not_found", "열린 파일이 없어요");
    },
    onOpenedFiles() {
      return () => {};
    },
    async readDocumentBytes(id) {
      const file = picked.get(id);
      if (!file) throw new StorageError("not_found", "가져올 파일을 찾지 못했어요");
      return new Uint8Array(await file.arrayBuffer());
    },
    async pickAppSource(kind) {
      if (options.pickAppSource) return options.pickAppSource(kind);
      throw new StorageError(
        "unsupported",
        "데스크톱 앱에서만 다른 앱의 내보내기를 가져올 수 있어요",
      );
    },
    async readEnexFile(id: number) {
      if (options.readEnexFile) return options.readEnexFile(id);
      throw new StorageError("not_found", "고른 파일을 찾지 못했어요");
    },
    async pickEnexFiles() {
      if (options.pickEnexFiles) return options.pickEnexFiles();
      throw new StorageError(
        "unsupported",
        "데스크톱 앱에서만 Evernote 내보내기를 가져올 수 있어요",
      );
    },
    async readAppImportBytes(path) {
      const bytes = options.appImportBytes?.[path];
      if (!bytes) throw new StorageError("not_found", "가져올 파일을 찾지 못했어요");
      return bytes;
    },
    async readPdfText() {
      throw new StorageError("unsupported", "데스크톱 앱에서만 PDF를 가져올 수 있어요");
    },
    async importDocumentImage(pageId, dir, src) {
      const bytes = options.importImages?.[`${dir}/${src}`];
      if (!bytes) throw new StorageError("not_found", "이미지 파일이 없어요");
      return this.writeAsset(pageId, bytes);
    },
    async renderPdfPage() {
      // PDF는 데스크톱 앱(WKWebView 인쇄 엔진)에서만 만든다
      throw new StorageError("unsupported", "PDF는 데스크톱 앱에서만 만들 수 있어요");
    },
    async finishPdf() {
      throw new StorageError("unsupported", "PDF는 데스크톱 앱에서만 만들 수 있어요");
    },
    async renderPdfPreviewPage() {
      throw new StorageError("unsupported", "PDF는 데스크톱 앱에서만 만들 수 있어요");
    },
    async savePdf() {
      throw new StorageError("unsupported", "PDF는 데스크톱 앱에서만 저장할 수 있어요");
    },
    async printPdfDocument() {
      throw new StorageError("unsupported", "PDF는 데스크톱 앱에서만 만들 수 있어요");
    },
    async readPdfExportBytes() {
      throw new StorageError("unsupported", "PDF는 데스크톱 앱에서만 만들 수 있어요");
    },
    async scanChanges() {
      need();
      const out = {
        changed: [...outside.changed].sort(),
        removed: [...outside.removed].sort(),
        meta: outside.meta,
      };
      outside.changed.clear();
      outside.removed.clear();
      outside.meta = false;
      return out;
    },
    async readPages(ids) {
      need();
      return {
        pages: ids.flatMap((id) => {
          const p = pages.get(id);
          return p ? [normalizePage(clone(p))] : [];
        }),
        errors: [],
      };
    },
    external(change) {
      for (const p of change.pages ?? []) {
        pages.set(p.id, clone(p));
        outside.changed.add(p.id);
        outside.removed.delete(p.id);
      }
      for (const id of change.removed ?? []) {
        pages.delete(id);
        outside.removed.add(id);
        outside.changed.delete(id);
      }
      if (change.workspace) {
        workspace = clone(change.workspace);
        outside.meta = true;
      }
    },
    async fetchLink(url): Promise<LinkFetchResult> {
      await wait(600);
      const target = parseLinkUrl(url);
      if (!target) return { ok: false, reason: "invalid" };
      if (url.includes("error")) return { ok: false, reason: "network" };
      if (url.includes("notfound")) return { ok: false, reason: "notFound" };
      if (target.provider === "jira" || target.provider === "confluence") {
        const linked = connections.some(
          (c) =>
            c.kind === "atlassian" &&
            c.site !== undefined &&
            new URL(c.site).hostname === target.site,
        );
        if (!linked) return { ok: false, reason: "unauthorized" };
      }
      return { ok: true, snapshot: sampleLink(target) };
    },
    async readLink(url): Promise<LinkReadResult> {
      await wait(500);
      const target = parseLinkUrl(url);
      if (!target) return { ok: false, reason: "invalid" };
      if (target.provider !== "jira" && target.provider !== "confluence")
        return { ok: false, reason: "unsupported" };
      if (url.includes("error")) return { ok: false, reason: "network" };
      if (url.includes("notfound")) return { ok: false, reason: "notFound" };
      const linked = connections.some(
        (c) =>
          c.kind === "atlassian" &&
          c.site !== undefined &&
          new URL(c.site).hostname === target.site,
      );
      if (!linked) return { ok: false, reason: "unauthorized" };
      if (target.provider === "jira") {
        return {
          ok: true,
          snapshot: sampleLink(target),
          html: SAMPLE_JIRA_HTML,
          comments: [
            {
              author: "샘플 사용자",
              created: "2026-12-01T10:00:00.000Z",
              html: "<p>재현했어요.</p>",
            },
            {
              author: "리뷰어",
              created: "2026-12-02T08:30:00.000Z",
              html: "<p>수정 확인 부탁해요.</p>",
            },
          ],
        };
      }
      const row = CONFLUENCE_SEARCH_ROWS.find(([id]) => id === target.pageId);
      const snapshot = sampleLink(target);
      return {
        ok: true,
        snapshot:
          row && snapshot.provider === "confluence"
            ? { ...snapshot, title: row[1], space: row[2] }
            : snapshot,
        html: SAMPLE_CONFLUENCE_HTML,
      };
    },
    async fetchLinkImage(url): Promise<LinkImageResult> {
      await wait(200);
      const host = (() => {
        try {
          return new URL(url).hostname;
        } catch {
          return "";
        }
      })();
      const linked = connections.some(
        (c) => c.kind === "atlassian" && c.site !== undefined && new URL(c.site).hostname === host,
      );
      return linked ? { ok: true, dataUrl: SAMPLE_IMAGE } : { ok: false, reason: "invalid" };
    },
    async embedFrameOrigin(): Promise<string | null> {
      return null;
    },
    async searchLinks(source: LinkSearchSource, query: string): Promise<LinkSearchResult> {
      await wait(400);
      if (source === "jira") {
        const site = connections.find((c) => c.kind === "atlassian" && c.site !== undefined)?.site;
        if (!site) return { ok: false, reason: "unauthorized" };
        if (query.includes("error")) return { ok: false, reason: "network" };
        if (query.includes("=") && query.includes("!!")) return { ok: false, reason: "invalid" };
        const host = new URL(site).host;
        const items: LinkSearchItem[] = JIRA_SEARCH_ROWS.map(
          ([key, summary, issueType, statusName, category]) => ({
            url: `https://${host}/browse/${key}`,
            snapshot: {
              provider: "jira",
              key,
              summary,
              issueType,
              status: { name: statusName, category },
              assignee: "샘플 사용자",
              project: key.split("-")[0],
              updated: SEARCH_UPDATED,
            },
          }),
        );
        return { ok: true, items: filterSearchItems(items, query) };
      }
      if (source === "confluence") {
        const site = connections.find((c) => c.kind === "atlassian" && c.site !== undefined)?.site;
        if (!site) return { ok: false, reason: "unauthorized" };
        if (query.includes("error")) return { ok: false, reason: "network" };
        const host = new URL(site).host;
        const items: LinkSearchItem[] = CONFLUENCE_SEARCH_ROWS.map(
          ([id, title, space, excerpt]) => ({
            url: `https://${host}/wiki/spaces/ENG/pages/${id}`,
            snapshot: { provider: "confluence", title, space, excerpt, updated: SEARCH_UPDATED },
          }),
        );
        return { ok: true, items: filterSearchItems(items, query) };
      }
      if (!connections.some((c) => c.kind === "github"))
        return { ok: false, reason: "unauthorized" };
      if (query.includes("error")) return { ok: false, reason: "network" };
      const items: LinkSearchItem[] = GITHUB_SEARCH_ROWS.map(
        ([repo, number, kind, title, state]) => ({
          url: `https://github.com/${repo}/${kind === "pull" ? "pull" : "issues"}/${number}`,
          snapshot: {
            provider: "github",
            kind,
            repo,
            number,
            title,
            state,
            author: "sample-user",
            updated: SEARCH_UPDATED,
          },
        }),
      );
      return { ok: true, items: filterSearchItems(items, query) };
    },
    async listConnections() {
      return connections.map((c) => ({ ...c }));
    },
    verifyConnection: checkConnection,
    async saveConnection(input): Promise<ConnectionSaveResult> {
      const check = await checkConnection(input);
      if (!check.ok) return check;
      const existing = input.id ? connections.find((c) => c.id === input.id) : undefined;
      if (existing && existing.kind !== input.kind) return { ok: false, reason: "invalid" };
      const id = existing?.id ?? ulid();
      const token = input.token?.trim();
      if (token) connectionTokens.set(id, token);
      const connection: Connection = {
        id,
        kind: input.kind,
        ...(input.kind === "atlassian"
          ? {
              site: siteOf(input.site ?? "") ?? undefined,
              ...(input.email?.trim() ? { email: input.email.trim() } : {}),
            }
          : {}),
        account: check.account,
        verifiedAt: new Date().toISOString(),
      };
      const at = connections.findIndex((c) => c.id === id);
      if (at >= 0) connections[at] = connection;
      else connections.push(connection);
      return { ok: true, connection: { ...connection } };
    },
    async listAiProviders() {
      return aiProviders.map((p) => ({ ...p }));
    },
    async saveAiProvider(input): Promise<AiSaveResult> {
      await wait(200);
      const label = input.label.trim();
      if (!label || label.length > 40) return { ok: false, reason: "invalid" };
      const baseUrl = input.provider === "compatible" ? aiBaseUrl(input.baseUrl) : undefined;
      if (input.provider === "compatible" && !baseUrl) return { ok: false, reason: "invalid" };
      const existing = input.id ? aiProviders.find((p) => p.id === input.id) : undefined;
      if (input.id && !existing) return { ok: false, reason: "notFound" };
      if (existing && existing.provider !== input.provider) return { ok: false, reason: "invalid" };
      const key = input.apiKey?.trim() || undefined;
      if (!existing && input.provider !== "compatible" && !key)
        return { ok: false, reason: "invalid" };
      const id = existing?.id ?? ulid();
      if (key) aiKeys.set(id, key);
      const lastTested = key ? undefined : existing?.lastTested;
      const provider: AiProvider = {
        id,
        provider: input.provider,
        label,
        ...(baseUrl ? { baseUrl } : {}),
        hasKey: key ? true : (existing?.hasKey ?? false),
        last4: key ? (key.length >= 8 ? key.slice(-4) : "") : (existing?.last4 ?? ""),
        ...(lastTested ? { lastTested } : {}),
      };
      const at = aiProviders.findIndex((p) => p.id === id);
      if (at >= 0) aiProviders[at] = provider;
      else aiProviders.push(provider);
      return { ok: true, provider: { ...provider } };
    },
    async testAiProvider(id): Promise<AiTestResult> {
      await wait(400);
      const testedAt = new Date().toISOString();
      const p = aiProviders.find((x) => x.id === id);
      if (!p) return { ok: false, reason: "notFound", testedAt };
      // 미리보기는 네트워크를 쓰지 않는다. 키 유무로만 결과를 흉내 낸다
      const noKey = p.provider !== "compatible" && !aiKeys.has(id);
      p.lastTested = noKey
        ? { ok: false, at: testedAt, reason: "noKey" }
        : { ok: true, at: testedAt };
      return noKey ? { ok: false, reason: "noKey", testedAt } : { ok: true, testedAt };
    },
    async removeAiProvider(id) {
      aiKeys.delete(id);
      const at = aiProviders.findIndex((p) => p.id === id);
      if (at >= 0) aiProviders.splice(at, 1);
    },
    async removeConnection(id) {
      connectionTokens.delete(id);
      const at = connections.findIndex((c) => c.id === id);
      if (at >= 0) connections.splice(at, 1);
    },
    ...sync,
    snapshot() {
      return {
        pages: [...pages.values()].map(clone),
        workspace: workspace && clone(workspace),
        exports: [...exports],
      };
    },
  };
}

/** 브라우저 미리보기: 파일 선택 창으로 이미지를 고른다. 취소하면 null(취소 이벤트가 없는 브라우저는 응답이 없다) */
/** 브라우저 미리보기: 문서 파일 여러 개 고르기. 폴더는 알 수 없어 상대 경로 이미지는 가져오지 못한다. 고른 파일은 picked에 번호로 둔다 */
function pickDocumentFiles(picked: Map<string, File>): Promise<DocumentPick | null> {
  if (typeof document === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = ".md,.markdown,.txt,.html,.htm,.docx,.pdf";
    input.hidden = true;
    document.body.append(input);
    input.addEventListener("change", () => {
      input.remove();
      const files = [...(input.files ?? [])];
      if (!files.length) return resolve(null);
      void Promise.all(
        files.map(async (f): Promise<DocumentFile | null> => {
          const ext = f.name.split(".").pop()?.toLowerCase() ?? "";
          if (!DOCUMENT_EXTS.includes(ext)) return null;
          // 글을 못 읽은 파일은 건너뛴다 (나머지 파일의 가져오기를 막지 않는다)
          const text = TEXT_EXTS.includes(ext) ? await f.text().catch(() => undefined) : null;
          if (text === undefined) return null;
          const id = String(picked.size);
          picked.set(id, f);
          return { id, name: f.name.replace(/\.[^.]+$/, ""), ext, dir: "", text };
        }),
      ).then((list) => {
        const done = list.filter((f): f is DocumentFile => f !== null);
        const skipped = files
          .filter((_, i) => list[i] === null)
          .map((f) => f.name.replace(/\.[^.]+$/, ""));
        resolve({ files: done, skipped });
      });
    });
    input.addEventListener("cancel", () => {
      input.remove();
      resolve(null);
    });
    input.click();
  });
}

const TEXT_EXTS = ["md", "markdown", "txt", "html", "htm"];
const DOCUMENT_EXTS = [...TEXT_EXTS, "docx", "pdf"];

/** 파일 첨부 저장 (Rust `attachments::import_at`과 같은 규칙: 종류·상한 검사, 안전한 이름) */
async function storeAttachmentImpl(
  pageId: string,
  picked: { name: string; bytes: Uint8Array; mime?: string },
  kind: AttachmentPickKind,
  assets: Map<string, Uint8Array>,
  meta: Map<string, { name: string; mime: string }>,
): Promise<AttachmentInfo> {
  if (!isValidId(pageId)) throw new StorageError("invalid_id", `잘못된 페이지 id: ${pageId}`);
  const mime = picked.mime || "application/octet-stream";
  const k: AttachmentKind = attachmentKind(picked.name, mime);
  if (kind === "pdf" && k !== "pdf")
    throw new StorageError("wrong_kind", "PDF 파일만 넣을 수 있어요");
  if (kind === "media" && k !== "video" && k !== "audio")
    throw new StorageError("wrong_kind", "영상·소리 파일만 넣을 수 있어요");
  if (picked.bytes.length > limitFor(k)) throw new StorageError("too_large", oversizeMessage(k));
  const safe =
    picked.name
      .replace(/[^A-Za-z0-9._-]/g, "_")
      .replace(/^\.+/, "")
      .slice(0, 73) || "file";
  const path = `assets/${pageId}/${ulid()}-${safe}`;
  assets.set(path, picked.bytes.slice());
  meta.set(path, { name: picked.name, mime });
  return { path, name: picked.name, size: picked.bytes.length, mime, kind: k };
}

/** 파일 첨부용 브라우저 파일 선택 (이름·형식까지 돌려준다) */
function pickAttachmentFile(
  kind: AttachmentPickKind,
): Promise<{ name: string; bytes: Uint8Array; mime: string } | null> {
  if (typeof document === "undefined") return Promise.resolve(null);
  const accept =
    kind === "pdf" ? "application/pdf,.pdf" : kind === "media" ? "video/*,audio/*" : "";
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    if (accept) input.accept = accept;
    input.hidden = true;
    document.body.append(input);
    const done = () => input.remove();
    input.addEventListener("change", () => {
      done();
      const file = input.files?.[0];
      if (!file) return resolve(null);
      void file
        .arrayBuffer()
        .then((b) => resolve({ name: file.name, bytes: new Uint8Array(b), mime: file.type }));
    });
    input.addEventListener("cancel", () => {
      done();
      resolve(null);
    });
    input.click();
  });
}

function pickFile(): Promise<Uint8Array | null> {
  if (typeof document === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/png,image/jpeg,image/gif,image/webp,image/avif";
    // 문서에 붙어 있어야 change가 확실히 온다(브라우저마다 다름)
    input.hidden = true;
    document.body.append(input);
    const done = () => input.remove();
    input.addEventListener("change", () => {
      done();
      const file = input.files?.[0];
      if (!file) return resolve(null);
      void file.arrayBuffer().then((b) => resolve(new Uint8Array(b)));
    });
    input.addEventListener("cancel", () => {
      done();
      resolve(null);
    });
    input.click();
  });
}
