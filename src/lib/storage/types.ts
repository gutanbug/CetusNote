import type { AttachmentKind } from "../attachments/limits";
import type { LinkSnapshot } from "../links/types";
import type { LinkSearchResult, LinkSearchSource } from "../links/search";
import type { LinkImageResult, LinkReadResult } from "../links/read";
import type {
  Connection,
  ConnectionInput,
  ConnectionKind,
  VerifyReason,
} from "../links/connections";
export type { Connection, ConnectionInput, ConnectionKind };
/**
 * 저장 형식 타입 (docs/architecture.md §3, ADR-001).
 * 형식을 바꾸면 schemaVersion을 올리고 schema.ts에 마이그레이션을 더한다.
 */

/** Tiptap JSON 문서. 저장 계층은 내용을 해석하지 않는다. */
/** 단일 페이지 Markdown 내보내기 결과(DATA-04) */
export type MarkdownExportResult = { name: string; skipped: number };

export type DocJSON = { type: "doc"; content?: unknown[] } & Record<string, unknown>;

/**
 * 상태 이름. 일반 문서는 기본 4단계(할 일·진행 중·검토·완료), 컬렉션 레코드는
 * 그 컬렉션의 상태 목록(`collection.statuses`, 스키마 4)에서 고른다.
 */
export type PageStatus = string;
/** PDF 쪽 하나의 찍을 영역 (웹뷰 문서 좌표, pt = CSS px). DATA-06 */
export type PdfPageRect = { x: number; y: number; width: number; height: number };
export type PageFont = "default" | "serif" | "mono";
/** 본문 폭 (PAGE-05·SHELL-14·SET-03). 없으면(undefined) 상위(폴더 → 전체 설정)를 따른다 */
export type BodyWidth = "default" | "wide";

export type PageKind = "page" | "folder" | "collection";

/** 컬렉션 뷰 (COLL-02~04) */
export type CollectionView = "grid" | "board" | "calendar";
/** 정렬·필터에 쓰는 레코드 필드 (COLL-06) */
export type RecordField = "title" | "status" | "assignee" | "start" | "due" | "tags";
/** 사용자 속성 id (COLL-08, 스키마 5) — "f"로 시작해 기본 속성 이름과 겹치지 않는다 */
export type FieldId = `f${string}`;
/** 정렬 기준 — 기본 필드 · 수정일 · 사용자 속성 id */
export type CollectionSort = { field: RecordField | "updated" | FieldId; dir: "asc" | "desc" };
/**
 * 적용된 필터 칩 하나. 같은 필드끼리는 또는, 다른 필드끼리는 그리고.
 * 사용자 속성은 선택·다중 선택(옵션 이름)과 체크박스("true"/"false")만 칩으로 거른다
 */
export type CollectionFilter = { field: "status" | "assignee" | "tags" | FieldId; value: string };
/** 기본 속성 4개 — 지울 수 없고 숨기기·순서만 바꾼다 */
export type BuiltinProperty = "status" | "assignee" | "start" | "due" | "tags";
/** 사용자 속성 종류 (COLL-08). created·updated는 페이지 시각을 보여 주는 자동 값 */
export type FieldType =
  | "text"
  | "number"
  | "select"
  | "multi"
  | "date"
  | "checkbox"
  | "url"
  | "email"
  | "phone"
  | "created"
  | "updated";
/** 선택 옵션 — 이름과 소프트 컬러 이름 */
export type FieldOption = { name: string; color: string };
/** 사용자 속성 정의 — 컬렉션마다 */
export type FieldDef = { id: FieldId; name: string; type: FieldType; options: FieldOption[] };
/** 속성 순서 한 칸 — 기본 속성 이름이나 사용자 속성 id. 숨기면 표·상세에서 빠진다, card면 보드 카드에 보인다 */
export type PropertySlot = { key: BuiltinProperty | FieldId; hidden: boolean; card: boolean };
/** 레코드 값 — 텍스트류·선택·날짜(YYYY-MM-DD)는 문자열, 숫자, 체크박스, 다중 선택은 문자열 목록 */
export type FieldValue = string | number | boolean | string[];
/** 레코드를 여는 방식 (COLL-07) */
export type RecordOpenMode = "modal" | "side" | "tab";
/** 상태 하나 — 이름과 소프트 컬러 이름(UI-TagChip) */
export type StatusOption = { name: string; color: string };
/** 보드 칸을 나누는 기준 (COLL-03) */
export type BoardGroupBy = "status" | "assignee" | "tags";
/** 칸 머리에 보이는 계산 */
export type BoardCalc = "count" | "due" | "late" | "none";
/** 보드 설정 (스키마 4). 칸 키는 "<기준>:<값>"(값이 없으면 빈 문자열) */
export type BoardSettings = {
  groupBy: BoardGroupBy;
  /** 숨긴 칸 키 */
  hidden: string[];
  /** 칸 색 — 담당·"없음" 칸만. 상태는 statuses, 태그는 workspace 태그 색을 쓴다 */
  colors: Record<string, string>;
  calc: BoardCalc;
};
/** 보기 하나의 정렬·필터 (스키마 10). 보기마다 따로 둔다 (COLL-06) */
export type CollectionViewQuery = {
  sort: CollectionSort | null;
  filters: CollectionFilter[];
};
/** 컬렉션 페이지의 보기 설정 (스키마 3, 4, 10). 컬렉션이 아니면 null */
export type CollectionSettings = {
  /** 지금 보고 있는 보기 */
  view: CollectionView;
  /** 보기마다 정렬·필터 (스키마 10). 키는 보기 종류(grid = 표) */
  viewState: Record<CollectionView, CollectionViewQuery>;
  /** 표에서 제목 뒤 왼쪽에 붙여 두는 속성 칸 수 (스키마 10, COLL-02). 0이면 제목만 고정 */
  pinned: number;
  /** 이 컬렉션의 상태 목록, 보드 칸 순서 (스키마 4) */
  statuses: StatusOption[];
  board: BoardSettings;
  /** 사용자 속성 정의 (스키마 5) */
  fields: FieldDef[];
  /** 기본 속성과 사용자 속성을 합친 순서·숨김·카드 표시 (스키마 5) */
  properties: PropertySlot[];
  /** 이 컬렉션의 레코드 여는 방식. null이면 앱 기본값(settings.json recordOpen)을 따른다 */
  openMode: RecordOpenMode | null;
  /** 표 열 너비(px, 스키마 9). 키는 "title"·속성 키, 없으면 기본 너비 */
  widths: Record<string, number>;
};

export type Page = {
  schemaVersion: number;
  /** ULID — 파일 이름(pages/<id>.json)과 같다 */
  id: string;
  /**
   * page: 본문이 있는 문서. folder: 묶음만 하는 폴더(본문 없음, SHELL-14, 스키마 2).
   * 폴더는 루트·다른 폴더·문서 아래에 둘 수 있다(SHELL-14, 2026-11-26). 컬렉션 아래에는 둘 수 없다.
   * collection: 레코드(자식 문서)를 표·보드·캘린더로 보는 페이지(COLL-01, 스키마 3). 루트·폴더·문서 아래에 둘 수 있고, 자식은 문서만.
   */
  kind: PageKind;
  title: string;
  icon: string | null;
  /** 워크스페이스 기준 상대 경로 (assets/<id>/…) */
  cover: string | null;
  parentId: string | null;
  props: {
    /** 태그 이름. 색은 workspace.json의 tags에 둔다 */
    tags: string[];
    status: PageStatus | null;
    /** 담당 — 자유 입력 이름 (COLL-01, 스키마 3) */
    assignee: string | null;
    /** 시작 — 지역 날짜 YYYY-MM-DD, 없으면 null (스키마 8). 마감보다 늦어도 그대로 둔다 */
    start: string | null;
    /** 마감 — 지역 날짜 YYYY-MM-DD (스키마 3) */
    due: string | null;
    /** 사용자 속성 값 — 속성 id → 값 (COLL-08, 스키마 5). 정의는 부모 컬렉션에 있다 */
    values: Record<FieldId, FieldValue>;
  };
  collection: CollectionSettings | null;
  layout: { width?: BodyWidth; font: PageFont };
  content: DocJSON;
  /** ISO 8601 (UTC) */
  createdAt: string;
  updatedAt: string;
  /** 휴지통으로 옮긴 시각. null이면 휴지통 밖 */
  trashedAt: string | null;
  /**
   * 템플릿이면 그 정보 (PAGE-14, 스키마 6). 템플릿은 사이드바·검색·홈·멘션에 보이지 않고
   * 템플릿 갤러리에만 나온다. 페이지 제목(title)은 카드 이름이다.
   */
  template: PageTemplate | null;
};

export type PageTemplate = {
  /** 갤러리 분류 id (work · journal · study …) */
  category: string;
  /** 카드 설명 한 줄 */
  description: string;
  /** 적용한 새 문서의 제목. `{{date}}`는 오늘 날짜(YYYY-MM-DD)가 된다. 비면 제목 없음 */
  pageTitle: string;
  /** 기본 템플릿에서 왔으면 그 id (daily 등). 일일 노트(PAGE-13)가 찾는 데 쓴다 */
  builtin: string | null;
};

export type WorkspaceMeta = {
  schemaVersion: number;
  name: string;
  /** 형제 순서: 부모 id(최상위는 "root") → 자식 id 목록. 목록에 없는 페이지는 만든 순서로 뒤에 붙는다 */
  order: Record<string, string[]>;
  favorites: string[];
  /** 태그 이름 → 소프트 컬러 이름(UI-TagChip) */
  tags: Record<string, string>;
  /** 빠른 메모(QN-01) — 페이지를 만들지 않고 던져 둔 글. 오래된 것부터 */
  quickNotes: QuickNote[];
  /** 기본 템플릿을 이 워크스페이스에 사본으로 넣었는지 (PAGE-14). 지워도 다시 넣지 않는다 */
  templatesSeeded: boolean;
};

export type QuickNote = {
  id: string;
  text: string;
  /** ISO 8601 (UTC) */
  createdAt: string;
};

/** token: Rust가 워크스페이스를 열 때 주는 값. 쓰기 커맨드에 실어 보내 바뀐 뒤의 쓰기를 거절하게 한다 (DATA-03) */
export type WorkspaceInfo = { name: string; path: string; token: number };
/** 최근 워크스페이스 — 이름은 workspace.json 이름(없으면 폴더 이름) */
export type RecentWorkspace = WorkspaceInfo & { current: boolean };

export type WorkspaceStatus = {
  /** 열린 워크스페이스. null이면 첫 실행 화면(DATA-03) */
  workspace: WorkspaceInfo | null;
  /** 지난번에 쓰던 폴더가 없어졌을 때 그 경로 */
  missingPath: string | null;
  /** "기본 위치에 만들기" 경로(문서 폴더/CetusNote) */
  defaultPath: string | null;
};

export type LoadError = { file: string; message: string };

/** 파일 첨부 고르기 종류: 아무 파일 · PDF · 영상·소리 */
export type AttachmentPickKind = "file" | "pdf" | "media";

/** 첨부 파일 정보. path는 워크스페이스 기준 상대 경로(assets/<페이지 id>/…) */
export type AttachmentInfo = {
  path: string;
  name: string;
  size: number;
  mime: string;
  kind: AttachmentKind;
};

export type StorageErrorCode =
  | "no_workspace"
  | "confirm_required"
  | "stale_workspace"
  | "invalid_id"
  | "invalid_page"
  | "invalid_json"
  | "invalid_workspace"
  | "invalid_settings"
  | "not_found"
  | "not_trashed"
  | "symlink"
  | "permission_denied"
  | "disk_full"
  | "invalid_asset"
  | "wrong_kind"
  | "unsupported_image"
  | "too_large"
  | "fetch_failed"
  | "invalid_backup"
  | "invalid_archive"
  | "not_empty"
  | "invalid_path"
  | "locked"
  | "invalid_date"
  | "invalid_version"
  | "already_exists"
  | "unsupported"
  | "sync_not_dir"
  | "sync_symlink"
  | "sync_not_writable"
  | "sync_inside_workspace"
  | "sync_bad_remote"
  | "sync_bad_name"
  | "sync_not_connected"
  | "sync_unreachable"
  | "sync_not_initialized"
  | "sync_timeout"
  | "sync_key_required"
  | "sync_key_wrong"
  | "sync_json_changed"
  | "sync_encryption_tampered"
  | "sync_already_encrypted"
  | "sync_not_encrypted"
  | "sync_passphrase_short"
  | "io";

/** Rust 커맨드가 돌려주는 오류 */
export class StorageError extends Error {
  readonly code: StorageErrorCode;
  constructor(code: StorageErrorCode, message: string) {
    super(message);
    this.name = "StorageError";
    this.code = code;
  }
}

export type LoadResult = { pages: Page[]; errors: LoadError[] };

/** 버전 기록 한 줄(DATA-09). id는 UTC 시각 이름 `YYYYMMDDTHHMMSSmmmZ` (정렬 가능) */
export type PageVersion = {
  id: string;
  /** ISO 8601 UTC */
  savedAt: string;
  /** 파일 크기(바이트) */
  size: number;
  /** 본문 글자 수 */
  chars: number;
};

/**
 * 프론트엔드가 쓰는 저장소. 실제 앱은 Tauri 구현, 스토리·테스트는 메모리 구현을 쓴다.
 * 경로는 주고받지 않는다 — 폴더와 저장 위치는 Rust가 띄우는 대화상자에서 정한다.
 */
export interface Storage {
  /** 열린(또는 지난번) 워크스페이스와 첫 실행 화면에 필요한 정보 */
  workspaceStatus(): Promise<WorkspaceStatus>;
  /** 폴더 선택 대화상자. 취소하면 null */
  pickWorkspace(): Promise<WorkspaceInfo | null>;
  /** 기본 위치(문서 폴더/CetusNote)에 만들거나 연다 */
  openDefaultWorkspace(): Promise<WorkspaceInfo>;
  /** 최근 연 워크스페이스 (SHELL-15). 없어진 폴더는 빠진다 */
  recentWorkspaces(): Promise<RecentWorkspace[]>;
  /** 최근 목록의 워크스페이스로 바꾼다 */
  switchWorkspace(path: string): Promise<WorkspaceInfo>;
  /** 최근 목록에서 뺀다 (SHELL-16). 폴더는 그대로. 지금 열린 것은 뺄 수 없다 */
  forgetWorkspace(path: string): Promise<void>;
  /** 위치를 고르는 대화상자 → <위치>/<이름> 폴더를 만들어 연다. 취소하면 null */
  createWorkspace(name: string): Promise<WorkspaceInfo | null>;
  readWorkspace(): Promise<WorkspaceMeta>;
  writeWorkspace(meta: WorkspaceMeta): Promise<void>;
  /**
   * 빠른 메모 한 개를 `quickNotes` 끝에 붙인다 (QN-03). 읽기·쓰기를 백엔드가 한 번에 해서
   * 메인 창의 메타 쓰기와 겹쳐도 메모가 지워지지 않는다. 바깥에서 쓰는 빠른 입력 창이 쓴다
   */
  appendQuickNote(note: QuickNote): Promise<void>;
  loadPages(): Promise<LoadResult>;
  /**
   * 페이지 구조만 (SYS-10, ADR-022). 본문(content)은 읽지 않는다 — 돌려받은 content는 빈 문서이고,
   * 본문이 필요하면 readPages로 연다
   */
  loadPageMeta(): Promise<LoadResult>;
  /**
   * 원자적 쓰기. 바깥에서 바뀐 디스크 내용을 버전 기록에 남겼으면 true (앱 쪽 내용이 이긴다, DATA-07)
   */
  writePage(page: Page): Promise<boolean>;
  /** 휴지통에 있는 페이지만 영구 삭제(파일 + assets/<id> + 버전 기록) */
  purgePage(id: string): Promise<void>;
  /** 버전 기록(DATA-09): 페이지 전체를 새 버전으로 남긴다. 페이지마다 최근 50개까지 */
  saveVersion(page: Page): Promise<PageVersion>;
  /** 버전 목록, 최근 것이 앞. 기록이 없으면 빈 목록 */
  listVersions(pageId: string): Promise<PageVersion[]>;
  /** 버전 하나의 페이지 내용 */
  readVersion(pageId: string, versionId: string): Promise<Page>;
  /** 페이지의 버전 기록을 모두 지운다(영구 삭제 때) */
  deleteVersions(pageId: string): Promise<void>;
  /** 알림 파일(`reminders.json`, SYS-16) 원본. 파일이 없으면 null. 모양 검사와 정규화는 features/reminders가 한다 */
  readReminders(): Promise<unknown | null>;
  /** 알림 파일을 원자적으로 쓴다. 최상위 모양이 틀리면 거절하고 기존 파일을 남긴다 */
  writeReminders(value: unknown): Promise<void>;
  readSettings(): Promise<Record<string, unknown> | null>;
  writeSettings(settings: Record<string, unknown>): Promise<void>;
  /** 앱 아이콘 바꾸기(SET-07): 화이트("light")·블랙("dark"). 미리보기에서는 아무 일도 없다 */
  setAppIcon(theme: "light" | "dark"): Promise<void>;
  /** 화면 언어를 네이티브 메뉴·대화상자·오류 문구에 알린다 (SYS-14) */
  setLocale(locale: "ko" | "en"): Promise<void>;
  /** 이 앱 실행 파일 경로. 설정 「AI 연결(MCP)」의 `--mcp` 명령에 쓴다 (DATA-12). 미리보기에서는 예시 경로 */
  appExecutablePath(): Promise<string>;
  /** MCP 연결 상태 (DATA-12): 이 워크스페이스에 붙은 `--mcp` 서버와 Claude 설정 등록 여부. 미리보기는 가짜 값 */
  mcpStatus(): Promise<McpStatusInfo>;
  /** 에이전트 연결 허용 (DATA-12, 기본 꺼짐). 켜거나 끈다. 미리보기에서는 메모리에만 남는다 */
  setMcpAccess(allowed: boolean): Promise<void>;
  /**
   * 저장 대화상자 → 파일 쓰기(DATA-04). 이미지는 저장 위치 옆 `assets/`에 복사한다.
   * 취소하면 null, 저장하면 파일 이름과 복사하지 못해 건너뛴 이미지 수.
   */
  exportMarkdown(
    fileName: string,
    text: string,
    assets?: readonly { src: string; name: string }[],
  ): Promise<MarkdownExportResult | null>;
  /** 저장 대화상자(.csv) → 파일 쓰기(DATA-13). 취소하면 null, 저장하면 파일 이름 */
  exportCsv(fileName: string, text: string): Promise<string | null>;
  /**
   * 워크스페이스 전체 Markdown 내보내기(DATA-10): 폴더 고르기 → 새 폴더에 목록대로 쓴다.
   * 취소하면 null. 쓰지 못한 항목은 failed에 경로로 남는다(나머지는 쓴다).
   */
  exportWorkspaceMarkdown(manifest: WorkspaceExportManifest): Promise<WorkspaceExportReport | null>;
  /** 마지막으로 만든 워크스페이스 내보내기 폴더를 Finder로 연다 */
  revealWorkspaceExport(): Promise<void>;
  /**
   * 문서 가져오기(DATA-08): 파일 고르기(여러 개). md·txt·html은 글(text)을 바로 담고,
   * docx·pdf는 id로 readDocumentBytes·readPdfText를 부른다. 취소하면 null
   */
  pickDocuments(): Promise<DocumentPick | null>;
  /** 고른 docx 파일의 바이트 (DATA-08) */
  readDocumentBytes(id: string): Promise<Uint8Array>;
  /** 고른 PDF의 제목과 쪽마다 글자 (DATA-08). 브라우저 미리보기에서는 unsupported 오류 */
  readPdfText(id: string): Promise<PdfText>;
  /** 열기 요청으로 들어와 아직 가져가지 않은 파일 (EDIT-50). 브라우저 미리보기에서는 빈 목록 */
  takeOpenedFiles(): Promise<OpenedFiles>;
  /** takeOpenedFiles가 준 번호의 파일 바이트 */
  readOpenedFile(id: string): Promise<Uint8Array>;
  /** 열기 요청이 들어오면 listener를 부른다. 구독을 끊는 함수를 돌려준다 */
  onOpenedFiles(listener: () => void): () => void;
  /**
   * 가져온 문서의 상대 경로 이미지(`img/a.png`)를 그 페이지 assets로 복사한다.
   * dir은 pickDocuments가 준 폴더여야 하고, 이미지는 그 폴더 안에 있어야 한다.
   */
  importDocumentImage(pageId: string, dir: string, src: string): Promise<string>;
  /** 이미지 저장(EDIT-14, PAGE-03): 그 페이지의 assets에 넣고 `assets/<id>/…` 경로를 돌려준다 */
  writeAsset(pageId: string, bytes: Uint8Array): Promise<string>;
  /** writeAsset이 준 경로의 바이트 */
  readAsset(path: string): Promise<Uint8Array>;
  /** 이미지 선택 대화상자 → writeAsset. 취소하면 null */
  pickAsset(pageId: string): Promise<string | null>;
  /**
   * 파일 첨부 선택 대화상자 → 그 페이지 assets로 복사 (EDIT-31~33, ADR-025). 취소하면 null.
   * 크기 상한을 넘으면 too_large, 종류가 맞지 않으면 wrong_kind.
   */
  pickFile(pageId: string, options?: { kind?: AttachmentPickKind }): Promise<AttachmentInfo | null>;
  /** 끌어 놓기·붙여 넣기로 받은 파일 경로를 pickFile과 같은 규칙으로 복사한다 */
  importFile(
    pageId: string,
    path: string,
    options?: { kind?: AttachmentPickKind },
  ): Promise<AttachmentInfo>;
  /** 경로 없이 받은 파일 바이트(웹뷰 끌어 놓기·붙여 넣기)를 같은 규칙으로 복사한다. 상한은 저장 전에 거른다 */
  importAttachmentBytes(
    pageId: string,
    file: { name: string; bytes: Uint8Array; mime?: string },
    options?: { kind?: AttachmentPickKind },
  ): Promise<AttachmentInfo>;
  /** Finder·탐색기에서 보기 */
  revealAsset(path: string): Promise<void>;
  /** OS 기본 앱으로 열기 */
  /** 기본 앱으로 연다. 실행형 파일은 `confirmed`가 참일 때만 열린다 (아니면 `confirm_required`) */
  openAsset(path: string, confirmed?: boolean): Promise<void>;
  /** 저장 대화상자 → 복사. 취소하면 null, 저장했으면 저장한 경로 */
  saveAssetAs(path: string): Promise<string | null>;
  /** 웹뷰가 읽는 주소 (asset 프로토콜). 미리보기 웹에서는 blob URL */
  resolveAssetSrc(path: string): Promise<string>;
  /** 이미지 링크(http·https)를 내려받아 writeAsset (PAGE-10) */
  /** publicOnly: 내부망 주소(루프백·사설 등)는 거절한다 — 붙여 넣은 웹 이미지(EDIT-24) */
  fetchAsset(pageId: string, url: string, options?: { publicOnly?: boolean }): Promise<string>;
  /** 외부 링크 가져오기 (EDIT-39·40, ADR-032). URL을 해석해 맞는 연결로 가져온다. 실패도 ok: false와 사유로 돌려준다 */
  fetchLink(url: string): Promise<LinkFetchResult>;
  /** 외부 항목 검색 (EDIT-41, external-links.md §2.4). 최대 10개. 실패도 ok: false와 사유로 돌려준다 */
  searchLinks(source: LinkSearchSource, query: string): Promise<LinkSearchResult>;
  /** Jira 이슈 · Confluence 페이지 본문 읽기 (EDIT-47 · 48). 그 밖의 서비스는 unsupported */
  readLink(url: string): Promise<LinkReadResult>;
  /** Atlassian 본문 속 이미지 (연결의 사이트 호스트만, 인증 포함) → data URL */
  fetchLinkImage(url: string): Promise<LinkImageResult>;
  /** YouTube 틀 페이지의 루프백 주소 `http://127.0.0.1:포트` (EDIT-46, ADR-033). 쓸 수 없으면 null */
  embedFrameOrigin(): Promise<string | null>;
  /** 연결 목록 (토큰 없음, SET-08) */
  listConnections(): Promise<Connection[]>;
  /** 저장하지 않고 서비스에 "나는 누구인가"만 물어본다 */
  verifyConnection(input: ConnectionInput): Promise<ConnectionVerifyResult>;
  /** 확인 뒤 저장한다. 토큰이 비면 같은 연결의 기존 토큰을 쓴다 */
  saveConnection(input: ConnectionInput): Promise<ConnectionSaveResult>;
  /** 연결 목록과 키체인에서 지운다. 본문의 칩·카드는 남는다 */
  removeConnection(id: string): Promise<void>;
  /** AI 제공자 목록 (키 없음, SET-09) */
  listAiProviders(): Promise<AiProvider[]>;
  saveAiProvider(input: AiProviderInput): Promise<AiSaveResult>;
  testAiProvider(id: string): Promise<AiTestResult>;
  removeAiProvider(id: string): Promise<void>;
  /** 백업(DATA-05): 저장 대화상자 → 워크스페이스 전체 zip. 취소하면 null, 저장하면 파일 이름 */
  exportBackup(fileName: string, createdAt: string): Promise<string | null>;
  /** 하루 한 번 자동 백업(.backups/, 최근 7개). today는 지역 날짜 YYYY-MM-DD. 오늘 것이 있으면 null */
  autoBackup(today: string, createdAt: string): Promise<string | null>;
  /** 종료 때 백업: 바뀌었을 때만 `날짜-시각` 이름으로 하나 만든다. 바뀌지 않았으면 null */
  quitBackup(today: string, stamp: string, createdAt: string): Promise<string | null>;
  /** 자동 백업 파일 이름(최근 것이 앞) */
  listBackups(): Promise<string[]>;
  /** 자동 백업 폴더를 Finder로 연다 */
  revealBackups(): Promise<void>;
  /** 백업 zip 선택 → 풀 폴더 선택 → 풀고 그 폴더를 연다. 지금 워크스페이스는 그대로. 취소하면 null */
  restoreBackup(): Promise<WorkspaceInfo | null>;
  /** PDF 쪽 한 장 찍기 (DATA-06). run은 내보내기 한 번의 번호, index는 쪽 순서, rect는 웹뷰 문서 좌표(pt). 제한 시간을 넘기면 실패한다 */
  renderPdfPage(run: number, index: number, rect: PdfPageRect): Promise<void>;
  /** 찍어 둔 쪽 count장을 한 PDF로 합쳐 앱 캐시에 둔다. 돌려주는 값은 쪽 수다 (DATA-06). 마지막 PDF는 savePdf가 쓴다 */
  finishPdf(run: number, count: number): Promise<number>;
  /** 합쳐 둔 미리보기 PDF의 쪽 index를 PNG 바이트로 그린다. width는 픽셀 폭 (DATA-06). 화면용이고 저장본은 벡터 그대로다 */
  renderPdfPreviewPage(index: number, width: number): Promise<ArrayBuffer>;
  /** Windows·Linux: 인쇄 화면 전체를 OS 인쇄 엔진으로 PDF 한 파일로 쓴다 (SYS-08). macOS는 쪽마다 찍어 쓰므로 부르지 않는다 */
  printPdfDocument(run: number): Promise<void>;
  /** 마지막으로 만든 미리보기 PDF의 바이트 (SYS-08, Windows·Linux의 pdf.js 미리보기 · 쪽 그림) */
  readPdfExportBytes(): Promise<ArrayBuffer>;
  /** 마지막 PDF를 저장 대화상자에서 고른 곳에 쓴다 (DATA-06). 취소하면 null, 저장하면 파일 이름 */
  savePdf(fileName: string): Promise<string | null>;
  /** 지난번 이후 바깥에서 바뀐 것 (DATA-07). 이 앱이 읽고 쓴 것은 빠진다 */
  scanChanges(): Promise<ExternalChanges>;
  /** 페이지 몇 개 다시 읽기. 없어진 파일은 결과에서 빠진다 */
  readPages(ids: string[]): Promise<LoadResult>;
  /** 다른 앱에서 가져오기(DATA-11): zip 파일 또는 폴더를 고르고 목록을 만든다. 취소하면 null */
  pickAppSource(kind: "zip" | "folder"): Promise<AppImportPick | null>;
  /** Evernote(ENEX) 파일 여러 개를 고르고 글을 읽는다(DATA-15). 취소하면 null */
  pickEnexFiles(): Promise<EnexPick | null>;
  /** 고른 ENEX 파일 한 개의 글 (번호는 pickEnexFiles의 files[].id) */
  readEnexFile(id: number): Promise<string>;
  /** 고른 원본 안의 항목 하나의 바이트(그림 등). path는 목록의 경로 */
  readAppImportBytes(path: string): Promise<Uint8Array>;
  /** 동기화 상태 (SYNC-01). 연결하지 않았으면 connected가 false다 */
  syncStatus(): Promise<SyncStatus>;
  /** 폴더 선택 대화상자 → 검사 결과. 취소하면 null */
  syncPickRemote(): Promise<SyncProbe | null>;
  /** 원격 폴더에 연결한다. 기기 이름은 검사한 뒤 쓴다. workspaceId가 있으면 그 워크스페이스에 합류하고, 없으면 새로 만든다. 실패하면 sync_* 오류 */
  syncConnect(
    remotePath: string,
    deviceName: string,
    workspaceId?: string | null,
    passphrase?: string | null,
  ): Promise<SyncStatus>;
  /** 암호로 원격을 푼다 (SYNC-09). 키체인에 저장하고 연결을 잇는다. 틀리면 sync_key_wrong */
  syncUnlock(passphrase: string): Promise<SyncStatus>;
  /** 원격 암호화를 켠다 (SYNC-09, §18). 파일을 점진적으로 바꾼다. 10자 미만이면 sync_passphrase_short */
  syncEncryptionEnable(passphrase: string): Promise<SyncStatus>;
  /** 원격 암호화를 끈다 (SYNC-09, §18). 파일을 점진적으로 되돌린다. 키가 없으면 sync_key_required */
  syncEncryptionDisable(): Promise<SyncStatus>;
  /** 암호를 바꾼다 (SYNC-09, §18). 파일은 그대로이고 감싼 키만 다시 쓴다 */
  syncChangePassphrase(passphrase: string): Promise<SyncStatus>;
  /** 처음 맞추기 계획 (SYNC-02). 쓰기 없이 모드와 개수만 본다 */
  syncFirstPlan(): Promise<SyncFirstPlan>;
  /** 처음 맞추기 실행 (SYNC-02). 원격 내용을 로컬 페이지로 받고 이 기기 내용을 올린다 */
  syncFirstRun(args: { maxSchema: number; conflictSuffix: string }): Promise<SyncFirstResult>;
  /**
   * 지금 동기화 (SYNC-03): 받기 → 중복 기본 템플릿 정리 → 올리기. 처음 맞추기를 끝낸 뒤에만 한다(아니면 sync_not_initialized).
   * 원격 내용으로 덮기 전에는 버전 기록에 남긴다. 갈라지면 원격 내용을 충돌 사본 페이지로 만든다
   */
  syncNow(args: { maxSchema: number; conflictSuffix: string }): Promise<SyncNowResult>;
  /** 원격 저장소 정리 (SYNC-08). force가 아니면 정리 기준을 넘은 것만 지운다 */
  syncGc(force: boolean): Promise<SyncGcResult>;
  /** 이 기기 이름을 바꾼다 (원격 devices 파일도 고친다) */
  syncRenameDevice(name: string): Promise<SyncStatus>;
  /** 원격 기기 목록에서 기기 한 대를 뺀다 (SYNC-08). 그 기기가 올린 내용은 그대로 둔다. 이 기기는 뺄 수 없다(무시) */
  syncRemoveDevice(deviceId: string): Promise<SyncStatus>;
  /** 연결을 끊는다. 로컬 상태 파일만 지운다 — 원격과 페이지는 그대로 */
  syncDisconnect(): Promise<SyncStatus>;
  /**
   * 편집 중 힌트 (SYNC-05, §6.3): 이 기기 파일에 `{ pageId, at }`을 적거나(페이지 id) 지운다(null).
   * 연결하지 않았거나 처음 맞추기 전이면 아무것도 하지 않는다. 원격에 닿지 않으면 sync_unreachable
   */
  syncSetEditing(pageId: string | null): Promise<void>;
  /**
   * 충돌 해결 화면 열기 (SYNC-07, §11.2): 원격 최신을 따라잡아 다시 병합한다. 충돌이 없으면 null
   */
  syncConflictOpen(pageId: string): Promise<ConflictSession | null>;
  /** 고른 값을 저장한다 (SYNC-07). 키는 충돌 path */
  syncConflictSavePicks(pageId: string, picks: Record<string, ConflictPick>): Promise<void>;
  /**
   * 충돌 해결 저장 (SYNC-07, §11.3). `page`는 화면에서 고른 값을 반영한 최종 페이지,
   * 페이지 전체 충돌이면 `wholePage`를 준다(page는 무시). 새 충돌이 남으면 session에 그것만 담긴다
   */
  syncConflictResolve(args: {
    pageId: string;
    page: Page | null;
    wholePage?: ConflictWholePage;
  }): Promise<ConflictResolveResult>;
}

// ---- 폴더 동기화 (SYNC-01, docs/product/sync.md §9 · §10, ADR-035)

/** 원격 폴더의 기기 한 대 (`devices/<deviceId>.json`) */
export interface SyncDevice {
  deviceId: string;
  name: string;
  /** ISO 시각. 화면 표시용 */
  lastSeenAt: string | null;
  /** 이 기기 */
  current: boolean;
  /** 이 기기가 편집 중인 페이지 id (§6.3). 없으면 null. 이 기기 것이라도 그대로 준다 */
  editing: string | null;
  /** 편집 중 힌트를 적은 시각(ISO). 없으면 null */
  editingAt: string | null;
}

export interface SyncStatus {
  connected: boolean;
  /** 사용자가 고른 폴더 (CetusNote-sync/<id>는 포함하지 않는다) */
  remotePath: string | null;
  workspaceId: string | null;
  deviceId: string | null;
  /** 연결하지 않았을 때는 기본 이름(컴퓨터 이름)을 준다 */
  deviceName: string;
  /** 연결돼 있고 원격 워크스페이스 폴더를 지금 읽을 수 있다 */
  reachable: boolean;
  /** 원격 devices/*.json에서 읽은 목록. 연결하지 않았거나 읽지 못하면 [] */
  devices: SyncDevice[];
  /** 처음 맞추기를 끝냈는지 (SYNC-02). 연결하지 않았으면 false */
  initialized: boolean;
  /** 마지막으로 동기화를 끝낸 시각(ISO). 아직 없으면 null (SYNC-03) */
  lastSyncAt: string | null;
  /** 보류(§6.5)된 페이지 id. 이 앱보다 새 스키마 rev가 있어 받지도 올리지도 않은 페이지. 연결하지 않았으면 [] (SYNC-05) */
  blocked: string[];
  /** 충돌이 남은 페이지 id (SYNC-07). 연결하지 않았으면 [] */
  conflicts: string[];
  /** 페이지별 남은 충돌 수 (배너의 「N곳」). 연결하지 않았으면 {} */
  conflictCounts: Record<string, number>;
  /** 원격 암호화 상태 (SYNC-09, docs/product/sync.md §18). 연결하지 않았으면 off */
  encryption: {
    state: "off" | "on" | "disabling";
    /** 이 실행에서 키를 등록했는가 */
    unlocked: boolean;
    /** 아직 바뀌지 않은 파일 수 */
    convertLeft: number;
    /** 키를 OS 키체인에 저장했는가 */
    keychainSaved: boolean;
  };
}

// ---- 충돌 해결 (SYNC-07, docs/product/sync.md §11)

/** 충돌 종류. page = 병합 결과가 페이지 검사에 걸림 (path "page") */
export type ConflictKind = "field" | "block" | "deleteEdit" | "page";

/** 고른 값. 블록은 노드 JSON, 필드는 값 */
export type ConflictPick =
  | { choice: "ours" }
  | { choice: "theirs" }
  | { choice: "both" }
  | { choice: "custom"; content: unknown };

/** 페이지 전체 충돌에서 고르는 값 */
export type ConflictWholePage = "ours" | "theirs" | "both";

/** 충돌 한 개. path 예: "title", "props.status", "block:<bid>", "page" */
export interface ConflictItem {
  path: string;
  kind: ConflictKind;
  /** 조상 값 (필드 값 / 블록 노드 JSON). 없으면 null. page면 페이지 전체 */
  ancestor: unknown | null;
  /** 이 기기 값. null = 이 기기에서 지움 */
  ours: unknown | null;
  /** 원격 값. null = 원격에서 지움 */
  theirs: unknown | null;
}

export interface ConflictSide {
  deviceName: string;
  /** 그 쪽 마지막 수정 시각(ISO). 없으면 null */
  at: string | null;
}

/** 해결 화면이 그리는 상태 */
export interface ConflictSession {
  pageId: string;
  /** 충돌 자리는 이 기기 값으로 채운 합친 결과 */
  merged: Page;
  /** 현재 로컬 파일 */
  ours: Page;
  /** 원격 쪽 페이지 (원격 최신을 반영) */
  theirs: Page;
  conflicts: ConflictItem[];
  picks: Record<string, ConflictPick>;
  oursSide: ConflictSide;
  theirsSide: ConflictSide;
  /** 원격에 닿아 최신을 반영했는가 */
  remoteRefreshed: boolean;
}

export interface ConflictResolveResult {
  resolved: boolean;
  session: ConflictSession | null;
  /** 해결 화면을 연 뒤 이 기기 파일이 바뀌어 저장하지 않았다 (session은 새 화면) */
  localChanged: boolean;
  /** 이 저장으로 바뀐 페이지 id (해결한 페이지·휴지통으로 옮긴 사본·사이클이 받은 페이지) */
  changed: string[];
}

/** 원격 폴더 안에 있는 워크스페이스 하나 (SYNC-02 검사 결과) */
export interface SyncRemoteWorkspace {
  workspaceId: string;
  /** sync.json의 표시 이름. 없으면 null */
  name: string | null;
  createdAt: string | null;
  /** 기기 이름 목록 */
  devices: string[];
}

export type SyncProbeProblem =
  "not_dir" | "symlink" | "not_writable" | "inside_workspace" | "bad_remote";

export interface SyncProbe {
  path: string;
  /** 쓰기·이름 바꾸기 검사를 통과하고 문제가 없다 */
  ok: boolean;
  problem: SyncProbeProblem | null;
  /** 원격 폴더 안의 유효한 워크스페이스 목록 (문제가 없을 때만 채운다) */
  workspaces: SyncRemoteWorkspace[];
}

/** 처음 맞추기 방식 (SYNC-02): 원격이 비면 upload, 이 기기가 비면 download, 둘 다 있으면 merge */
export type SyncFirstMode = "upload" | "download" | "merge";

export interface SyncFirstPlan {
  mode: SyncFirstMode;
  /** 비어 있지 않은 이 기기 페이지 수 (수정하지 않은 내장 템플릿 제외) */
  localPages: number;
  /** 원격에 머리(head)가 있는 페이지 수 */
  remotePages: number;
}

export interface SyncFirstResult {
  uploaded: number;
  downloaded: number;
  same: number;
  /** 원격 내용으로 새로 만든 페이지 (충돌 사본) */
  conflictCopies: number;
  /** 지운 미수정 내장 템플릿 중복 수 */
  templatesRemoved: number;
  /** 이 앱이 읽을 수 없는 새 버전 페이지라 건너뛴 수 */
  blocked: number;
  /** 이름·크기·해시·JSON이 맞지 않아 건너뛴 수 */
  invalid: number;
  assetsUploaded: number;
  assetsDownloaded: number;
  /** 병합 전에 만든 백업 zip 경로. 병합일 때만 있다 */
  backup: string | null;
  /** 이번에 새로 쓴 페이지 id(받은 것·충돌 사본). 동기화가 쓴 파일은 바깥 변경 확인이 잡지 않으므로 이 목록을 읽어 반영한다 */
  written: string[];
  /** 이번에 지운 페이지 id(중복 기본 템플릿) */
  removed: string[];
}

/** 지금 동기화 한 번의 결과 (SYNC-03) */
export interface SyncNowResult {
  /** 원격 내용으로 바꾼 페이지 수 (되살린 것 포함) */
  downloaded: number;
  /** 올린 페이지 수 (영구 삭제 표시 제외) */
  uploaded: number;
  /** 원격의 영구 삭제를 적용해 지운 페이지 수 */
  deleted: number;
  /** 이 기기에서 영구 삭제한 페이지를 원격에 알린 수 */
  tombstonesUploaded: number;
  conflictCopies: number;
  /** 자동 병합한 페이지 수 (남은 충돌 없음) */
  merged: number;
  /** 자동 병합 뒤에도 충돌이 남은 페이지 수 */
  conflicts: number;
  templatesRemoved: number;
  /** 이 앱보다 새 버전이라 보류한 페이지 수 */
  blocked: number;
  /** 아직 읽지 못해 다음 번으로 미룬 페이지 수 */
  held: number;
  invalid: number;
  assetsUploaded: number;
  assetsDownloaded: number;
  /** 새로 쓰거나 바꾼 페이지 id. 바깥 변경 확인이 잡지 않으므로 이 목록을 읽어 반영한다 */
  written: string[];
  /** 지운 페이지 id */
  removed: string[];
  /** 동기화가 workspace.json을 다시 썼다 (화면은 메타 스토어를 다시 읽는다) */
  metaChanged: boolean;
  /** 동기화가 reminders.json을 다시 썼다 (화면은 알림 목록을 다시 읽는다) */
  remindersChanged: boolean;
  /** 이번 사이클에서 정리한 수 (정리를 하지 않았으면 null) */
  gc: SyncGcResult | null;
}

/** 저장소 정리(sync_gc) 결과: 지운 개정·에셋·로그 수 */
export interface SyncGcResult {
  revs: number;
  assets: number;
  logs: number;
}

/** 워크스페이스 내보내기 목록의 한 항목: 글이거나 워크스페이스 이미지(assets/…) 복사 */
export type WorkspaceExportFile = { path: string; text: string } | { path: string; asset: string };

export type WorkspaceExportManifest = { rootName: string; files: WorkspaceExportFile[] };

export type WorkspaceExportReport = {
  /** 만든 폴더 이름 (` (2)` 포함) */
  folder: string;
  /** 쓰지 못한 항목의 상대 경로 */
  failed: string[];
  written: number;
};

/** 문서 가져오기로 고른 파일 한 개. id는 readDocumentBytes·readPdfText에 돌려준다 */
export type DocumentFile = {
  id: string;
  /** 확장자를 뺀 파일 이름 */
  name: string;
  /** 소문자 확장자 (md · txt · html · docx · pdf) */
  ext: string;
  /** 파일이 있는 폴더 (상대 경로 이미지용). 브라우저 미리보기는 빈 문자열 */
  dir: string;
  /** md·txt·html의 글. 나머지는 null */
  text: string | null;
};
export type DocumentPick = { files: DocumentFile[]; skipped: string[] };

/** Dock·Finder「다음으로 열기」로 받은 파일 (EDIT-50). id로 readOpenedFile을 부른다 */
export type OpenedFiles = { files: { id: string; name: string }[]; skipped: string[] };
/** PDF 글: 메타데이터 제목(없으면 null)과 쪽마다 글자 */
export type PdfText = { title: string | null; pages: string[] };

/** 다른 앱에서 가져오기(DATA-11)로 고른 zip·폴더의 목록. path는 원본 안 상대 경로(`/`) */
export type AppImportText = { path: string; text: string };
/** Evernote 내보내기(.enex) 파일 목록. files.path는 파일 이름, text는 XML 글 */
/** 고른 ENEX 파일. 내용은 readEnexFile로 한 개씩 읽는다 */
export type EnexFile = { id: number; name: string; size: number };
export type EnexPick = { files: EnexFile[]; skipped: string[] };
export type AppImportPick = {
  /** 글 파일(md·csv·html·txt)의 글자 */
  texts: AppImportText[];
  /** 쓸 수 있는 모든 항목 경로(그림 포함). 바이트는 readAppImportBytes로 */
  paths: string[];
  /** 건너뛴 항목 이름(안전하지 않거나 너무 큰 것 · 심볼릭 링크) */
  skipped: string[];
};

export type ExternalChanges = { changed: string[]; removed: string[]; meta: boolean };

/** MCP 연결 상태 (DATA-12) — Rust `commands::McpStatus` */
export type McpStatusInfo = {
  sessions: { pid: number; client: string; since: number }[];
  claudeCode: boolean;
  claudeDesktop: boolean;
  /** 에이전트 연결 허용 값 (DATA-12). 꺼져 있으면 `--mcp` 서버가 도구 호출을 막는다 */
  accessAllowed: boolean;
};

// ---- 외부 링크 연결 · 가져오기 (ADR-032, 명세 docs/product/external-links.md §4·§5·§6)
// 연결 목록 모양은 lib/links/connections.ts와 같다. 토큰은 여기에 없다(키체인에만).

export type LinkFailReason = VerifyReason;

export type LinkFetchResult =
  { ok: true; snapshot: LinkSnapshot } | { ok: false; reason: LinkFailReason; retryAfter?: number };

export type ConnectionVerifyResult =
  { ok: true; account: string } | { ok: false; reason: LinkFailReason };

export type ConnectionSaveResult =
  { ok: true; connection: Connection } | { ok: false; reason: LinkFailReason };

// ---- AI 제공자 API 키 (SET-09, ADR-029). 목록에는 키가 없다(키체인에만). 키는 저장 요청에서만 나간다
export type AiProviderKind = "anthropic" | "openai" | "compatible";

/** 실패 사유 (원문 없음). `invalid`는 입력 검증, `noKey`는 키가 없어 확인하지 못함 */
export type AiReason = "invalid" | "notFound" | "noKey" | "unauthorized" | "network" | "unexpected";

export type AiProvider = {
  id: string;
  provider: AiProviderKind;
  label: string;
  /** 호환 서버 기본 주소. 상용 제공자는 없다 */
  baseUrl?: string;
  hasKey: boolean;
  /** 키 끝 4자리. 짧은 키는 빈 문자열 */
  last4: string;
  lastTested?: { ok: boolean; at: string; reason?: AiReason };
};

export type AiProviderInput = {
  id?: string;
  provider: AiProviderKind;
  label: string;
  baseUrl?: string;
  /** 저장할 때만 보낸다. 비면 기존 키를 그대로 둔다 */
  apiKey?: string;
};

export type AiSaveResult = { ok: true; provider: AiProvider } | { ok: false; reason: AiReason };

export type AiTestResult = {
  ok: boolean;
  reason?: AiReason;
  /** `unexpected`일 때의 HTTP 상태 코드 */
  status?: number;
  testedAt: string;
};
