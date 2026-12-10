import { msg } from "../i18n";
import type {
  CollectionFilter,
  CollectionSettings,
  CollectionSort,
  CollectionView,
  CollectionViewQuery,
  DocJSON,
  Page,
  PageFont,
  PageKind,
  PageTemplate,
  BoardCalc,
  BoardGroupBy,
  BoardSettings,
  BuiltinProperty,
  FieldDef,
  FieldId,
  FieldOption,
  FieldType,
  FieldValue,
  PropertySlot,
  RecordOpenMode,
  StatusOption,
  WorkspaceMeta,
} from "./types";
import { ensureBlockIds } from "../block-ids";
import { isValidId, ulid } from "./ulid";

export const PAGE_SCHEMA_VERSION = 11;
export const WORKSPACE_SCHEMA_VERSION = 1;

/** 기본 상태 4단계 — 일반 문서와 새 컬렉션이 쓴다 */
export const DEFAULT_STATUSES: readonly StatusOption[] = [
  { name: "할 일", color: "gray" }, // i18n-ignore — 저장되는 값
  { name: "진행 중", color: "blue" }, // i18n-ignore — 저장되는 값
  { name: "검토", color: "orange" }, // i18n-ignore — 저장되는 값
  { name: "완료", color: "green" }, // i18n-ignore — 저장되는 값
];
/** 소프트 컬러 이름 (UI-TagChip SOFT_COLORS와 같다) */
export const COLOR_NAMES = [
  "gray",
  "brown",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
  "red",
] as const;
const GROUP_BYS: readonly BoardGroupBy[] = ["status", "assignee", "tags"];
const CALCS: readonly BoardCalc[] = ["count", "due", "late", "none"];
/** 상태 이름 최대 길이 */
export const STATUS_MAX = 40;
const FONTS: readonly PageFont[] = ["default", "serif", "mono"];
const KINDS: readonly PageKind[] = ["page", "folder", "collection"];
const VIEWS: readonly CollectionView[] = ["grid", "board", "calendar"];
const SORT_FIELDS: readonly CollectionSort["field"][] = [
  "title",
  "status",
  "assignee",
  "start",
  "due",
  "tags",
  "updated",
];
const FILTER_FIELDS: readonly string[] = ["status", "assignee", "tags"];
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/* ---------- 사용자 속성 (COLL-08, 스키마 5) ---------- */

/** 기본 속성 — 순서는 처음 보이는 순서 */
export const BUILTIN_PROPERTIES: readonly BuiltinProperty[] = [
  "status",
  "assignee",
  "start",
  "due",
  "tags",
];
export const FIELD_TYPES: readonly FieldType[] = [
  "text",
  "number",
  "select",
  "multi",
  "date",
  "checkbox",
  "url",
  "email",
  "phone",
  "created",
  "updated",
];
const OPEN_MODES: readonly RecordOpenMode[] = ["modal", "side", "tab"];
/** 사용자 속성 id — "f" + 소문자·숫자 */
const FIELD_ID = /^f[a-z0-9]{4,20}$/;
export const isFieldId = (v: unknown): v is FieldId => typeof v === "string" && FIELD_ID.test(v);
/** 속성·옵션 이름, 텍스트 값의 최대 길이 */
export const FIELD_NAME_MAX = 60;
export const FIELD_TEXT_MAX = 2000;
/** 한 컬렉션의 사용자 속성 최대 개수 */
export const FIELDS_MAX = 50;

const isColor = (c: unknown): c is string =>
  typeof c === "string" && (COLOR_NAMES as readonly string[]).includes(c);

function normalizeOptions(v: unknown): FieldOption[] {
  const out: FieldOption[] = [];
  if (!Array.isArray(v)) return out;
  for (const o of v) {
    if (!isObj(o) || typeof o.name !== "string") continue;
    const name = o.name.trim().slice(0, FIELD_NAME_MAX);
    if (!name || out.some((x) => x.name === name)) continue;
    out.push({ name, color: isColor(o.color) ? o.color : "gray" });
  }
  return out;
}

function normalizeFields(v: unknown): FieldDef[] {
  const out: FieldDef[] = [];
  if (!Array.isArray(v)) return out;
  for (const f of v) {
    if (out.length >= FIELDS_MAX) break;
    if (!isObj(f) || !isFieldId(f.id) || out.some((x) => x.id === f.id)) continue;
    const type = FIELD_TYPES.includes(f.type as FieldType) ? (f.type as FieldType) : "text";
    const name = typeof f.name === "string" ? f.name.trim().slice(0, FIELD_NAME_MAX) : "";
    out.push({
      id: f.id,
      name: name || "속성", // i18n-ignore — 저장되는 기본 속성 이름
      type,
      options: type === "select" || type === "multi" ? normalizeOptions(f.options) : [],
    });
  }
  return out;
}

/** 속성 순서: 아는 키만, 한 번씩. 빠진 기본 속성·사용자 속성은 뒤에 보이게 붙인다 */
function normalizeProperties(v: unknown, fields: FieldDef[]): PropertySlot[] {
  const known = new Set<string>([...BUILTIN_PROPERTIES, ...fields.map((f) => f.id)]);
  const out: PropertySlot[] = [];
  if (Array.isArray(v))
    for (const s of v) {
      if (!isObj(s) || typeof s.key !== "string" || !known.has(s.key)) continue;
      if (out.some((x) => x.key === s.key)) continue;
      out.push({
        key: s.key as PropertySlot["key"],
        hidden: s.hidden === true,
        card: s.card === true,
      });
    }
  // 기본 속성은 예전처럼 카드에 담당·마감·태그가 보이게(상태는 보드 칸이 이미 보여 준다)
  for (const key of known)
    if (!out.some((x) => x.key === key))
      out.push({
        key: key as PropertySlot["key"],
        hidden: false,
        card: key === "assignee" || key === "due" || key === "tags",
      });
  return out;
}

/** 레코드 값: 사용자 속성 id 키만, 값 모양이 맞는 것만 (어느 종류인지는 부모 컬렉션이 안다) */
function normalizeValues(v: unknown): Record<FieldId, FieldValue> {
  const out: Record<FieldId, FieldValue> = {};
  if (!isObj(v)) return out;
  for (const [k, x] of Object.entries(v)) {
    if (!isFieldId(k)) continue;
    if (typeof x === "string") {
      if (x) out[k] = x.slice(0, FIELD_TEXT_MAX);
    } else if (typeof x === "number") {
      if (Number.isFinite(x)) out[k] = x;
    } else if (typeof x === "boolean") out[k] = x;
    else if (Array.isArray(x)) {
      const list = strList(x).map((s) => s.slice(0, FIELD_NAME_MAX));
      if (list.length) out[k] = list;
    }
  }
  return out;
}

/** 표에서 왼쪽에 붙일 속성 칸 수의 상한 (COLL-02). 실제 칸 수는 표가 보이는 속성 수에 맞춘다 */
const PINNED_MAX = 16;

/** 보기 하나의 정렬·필터를 맞춘다. 지운 사용자 속성을 가리키는 값은 버린다 (스키마 10) */
function normalizeQuery(raw: Raw, fields: FieldDef[]): CollectionViewQuery {
  const sort = isObj(raw.sort) ? raw.sort : null;
  const filters: CollectionFilter[] = [];
  if (Array.isArray(raw.filters))
    for (const f of raw.filters) {
      if (!isObj(f) || typeof f.value !== "string" || !f.value) continue;
      const field = f.field as CollectionFilter["field"];
      if (!FILTER_FIELDS.includes(field) && !isFieldId(field)) continue;
      if (filters.some((x) => x.field === field && x.value === f.value)) continue;
      filters.push({ field, value: f.value });
    }
  return {
    sort:
      sort &&
      (SORT_FIELDS.includes(sort.field as CollectionSort["field"]) ||
        fields.some((f) => f.id === sort.field))
        ? {
            field: sort.field as CollectionSort["field"],
            dir: sort.dir === "desc" ? "desc" : "asc",
          }
        : null,
    filters: filters.filter((f) => !isFieldId(f.field) || fields.some((x) => x.id === f.field)),
  };
}

/** 컬렉션 보기 설정을 맞춘다. 모르는 값은 기본값으로 */
export function normalizeCollection(v: unknown): CollectionSettings {
  const raw = isObj(v) ? v : {};
  // 상태 목록: 없으면(스키마 3 이하) 기본 4단계. 빈 목록은 사용자가 다 지운 것이라 그대로 둔다
  let statuses: StatusOption[] = DEFAULT_STATUSES.map((o) => ({ ...o }));
  if (Array.isArray(raw.statuses)) {
    statuses = [];
    for (const o of raw.statuses) {
      if (!isObj(o) || typeof o.name !== "string") continue;
      const name = o.name.trim().slice(0, STATUS_MAX);
      if (!name || statuses.some((x) => x.name === name)) continue;
      statuses.push({ name, color: isColor(o.color) ? o.color : "gray" });
    }
  }
  const b = isObj(raw.board) ? raw.board : {};
  const colors: Record<string, string> = {};
  if (isObj(b.colors)) for (const [k, c] of Object.entries(b.colors)) if (isColor(c)) colors[k] = c;
  const board: BoardSettings = {
    groupBy: GROUP_BYS.includes(b.groupBy as BoardGroupBy) ? (b.groupBy as BoardGroupBy) : "status",
    hidden: [...new Set(strList(b.hidden))],
    colors,
    calc: CALCS.includes(b.calc as BoardCalc) ? (b.calc as BoardCalc) : "count",
  };
  const fields = normalizeFields(raw.fields);
  // 보기마다 정렬·필터 (스키마 10). 보기 칸이 없으면(스키마 9 이하) 예전 최상위 정렬·필터를 세 보기 모두에 쓴다
  const legacy = { sort: raw.sort, filters: raw.filters };
  const perView = isObj(raw.viewState) ? raw.viewState : {};
  const viewState = Object.fromEntries(
    VIEWS.map((view) => [
      view,
      normalizeQuery(isObj(perView[view]) ? (perView[view] as Raw) : legacy, fields),
    ]),
  ) as Record<CollectionView, CollectionViewQuery>;
  const pinned =
    typeof raw.pinned === "number" && Number.isInteger(raw.pinned) && raw.pinned > 0
      ? Math.min(raw.pinned, PINNED_MAX)
      : 0;
  // 표 열 너비(px): 키는 "title"·기본 속성·사용자 속성 id, 값은 40~2000 사이 정수만 남긴다 (스키마 9)
  const widths: Record<string, number> = {};
  if (isObj(raw.widths))
    for (const [k, w] of Object.entries(raw.widths)) {
      const known =
        k === "title" || isFieldId(k) || (BUILTIN_PROPERTIES as readonly string[]).includes(k);
      if (known && typeof w === "number" && Number.isFinite(w) && w >= 40 && w <= 2000)
        widths[k] = Math.round(w);
    }
  return {
    statuses,
    widths,
    board,
    fields,
    properties: normalizeProperties(raw.properties, fields),
    openMode: OPEN_MODES.includes(raw.openMode as RecordOpenMode)
      ? (raw.openMode as RecordOpenMode)
      : null,
    view: VIEWS.includes(raw.view as CollectionView) ? (raw.view as CollectionView) : "grid",
    viewState,
    pinned,
  };
}

type Raw = Record<string, unknown>;

const isObj = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback: string) => (typeof v === "string" ? v : fallback);
const strOrNull = (v: unknown) => (typeof v === "string" && v ? v : null);
const strList = (v: unknown) =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && !!x))] : [];

/**
 * 버전별 마이그레이션: key 버전에서 key+1 버전으로 바꾼다.
 * 형식을 바꿀 때 PAGE_SCHEMA_VERSION을 올리고 여기에 단계를 더한다.
 */
const PAGE_MIGRATIONS: Record<number, (raw: Raw) => Raw> = {
  // 2: 폴더(SHELL-14). 그전 파일은 모두 문서
  1: (raw) => ({ ...raw, kind: "page" }),
  // 3: 컬렉션(COLL-01) — 담당·마감 속성, kind "collection". 기존 파일은 그대로(빈 값으로 채움)
  2: (raw) => raw,
  // 4: 컬렉션마다 상태 목록·보드 설정, 상태는 자유 이름. 기존 값은 그대로(기본 4단계로 채움)
  3: (raw) => raw,
  // 5: 사용자 속성(COLL-08)·열기 방식(COLL-07). 기존 값은 그대로(속성 없음·기본 순서로 채움)
  4: (raw) => raw,
  // 6: 템플릿(PAGE-14) — template 필드. 기존 파일은 템플릿이 아니다(null)
  5: (raw) => raw,
  // 7: 본문 폭을 세 값(상속·기본·전체 폭)으로 — fullWidth true → "wide", false → 없음(상위를 따른다)
  6: (raw) => {
    const layout = isObj(raw.layout) ? raw.layout : {};
    const { fullWidth, ...rest } = layout;
    return { ...raw, layout: fullWidth === true ? { ...rest, width: "wide" } : rest };
  },
  // 8: 시작일(COLL-03). 기존 파일은 그대로 읽고 start는 null로 채운다
  7: (raw) => raw,
  // 9: 표 열 너비(COLL-02) — collection.widths. 기존 파일은 그대로 읽고 빈 객체(기본 너비)로 채운다
  8: (raw) => raw,
  // 10: 보기마다 정렬·필터(COLL-06)·표 고정 칸 수(COLL-02). 기존 정렬·필터는 표·보드·캘린더 모두에 복사하고 고정은 0
  9: (raw) => {
    if (!isObj(raw.collection)) return raw;
    const { sort = null, filters = [], ...rest } = raw.collection;
    const query = { sort, filters };
    return {
      ...raw,
      collection: {
        ...rest,
        viewState: { grid: query, board: query, calendar: query },
        pinned: 0,
      },
    };
  },
  // 11: 블록 id(SYNC-10) — 모든 블록 노드의 attrs.bid. 채우기는 normalizePage가 매번 한다(빠진 것만, 결정적으로)
  10: (raw) => raw,
};

const TEMPLATE_TEXT_MAX = 120;
function normalizeTemplate(v: unknown): PageTemplate | null {
  if (!isObj(v)) return null;
  const category = typeof v.category === "string" && v.category.trim() ? v.category.trim() : "work";
  return {
    category: category.slice(0, 40),
    description: str(v.description, "").slice(0, TEMPLATE_TEXT_MAX),
    pageTitle: str(v.pageTitle, "").slice(0, TEMPLATE_TEXT_MAX),
    builtin: typeof v.builtin === "string" && v.builtin ? v.builtin.slice(0, 40) : null,
  };
}

export class SchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SchemaError";
  }
}

/**
 * 파일에서 읽은 페이지를 지금 형식으로 맞춘다. 빠진 값은 기본값으로 채우고 모르는 키는 버린다.
 * 앱보다 새 버전의 파일이면 SchemaError — 덮어써서 정보를 잃지 않게 열지 않는다.
 */
export function normalizePage(input: unknown): Page {
  if (!isObj(input)) throw new SchemaError(msg().storage.schema.notObject);
  let raw = input;
  let version = typeof raw.schemaVersion === "number" ? raw.schemaVersion : 1;
  if (version > PAGE_SCHEMA_VERSION) throw new SchemaError(msg().storage.schema.newerPage(version));
  while (version < PAGE_SCHEMA_VERSION) {
    const step = PAGE_MIGRATIONS[version];
    if (!step) throw new SchemaError(msg().storage.schema.noMigration(version));
    raw = step(raw);
    version++;
  }
  if (!isValidId(raw.id)) throw new SchemaError(msg().storage.schema.invalidId);

  const props = isObj(raw.props) ? raw.props : {};
  const layout = isObj(raw.layout) ? raw.layout : {};
  const now = new Date().toISOString();
  const createdAt = str(raw.createdAt, now);
  const kind = KINDS.includes(raw.kind as PageKind) ? (raw.kind as PageKind) : "page";
  const assignee = strOrNull(typeof props.assignee === "string" ? props.assignee.trim() : null);
  return {
    schemaVersion: PAGE_SCHEMA_VERSION,
    id: raw.id,
    kind,
    title: str(raw.title, ""),
    icon: strOrNull(raw.icon),
    cover: strOrNull(raw.cover),
    parentId: isValidId(raw.parentId) && raw.parentId !== raw.id ? raw.parentId : null,
    props: {
      tags: strList(props.tags),
      status:
        typeof props.status === "string" && props.status.trim()
          ? props.status.trim().slice(0, STATUS_MAX)
          : null,
      assignee: assignee ? assignee.slice(0, 80) : null,
      start: typeof props.start === "string" && DATE.test(props.start) ? props.start : null,
      due: typeof props.due === "string" && DATE.test(props.due) ? props.due : null,
      values: normalizeValues(props.values),
    },
    collection: kind === "collection" ? normalizeCollection(raw.collection) : null,
    layout: {
      ...(layout.width === "wide" || layout.width === "default" ? { width: layout.width } : {}),
      font: FONTS.includes(layout.font as PageFont) ? (layout.font as PageFont) : "default",
    },
    content:
      isObj(raw.content) && raw.content.type === "doc"
        ? ensureBlockIds(raw.content as DocJSON, raw.id)
        : { type: "doc", content: [] },
    createdAt,
    updatedAt: str(raw.updatedAt, createdAt),
    trashedAt: strOrNull(raw.trashedAt),
    // 템플릿은 문서만
    template: kind === "page" ? normalizeTemplate(raw.template) : null,
  };
}

// i18n-ignore — 저장되는 기본 워크스페이스 이름
export function normalizeWorkspace(input: unknown, fallbackName = "내 노트"): WorkspaceMeta {
  // i18n-ignore — 저장되는 기본 워크스페이스 이름
  const raw = isObj(input) ? input : {};
  const version = typeof raw.schemaVersion === "number" ? raw.schemaVersion : 1;
  if (version > WORKSPACE_SCHEMA_VERSION)
    throw new SchemaError(msg().storage.schema.newerWorkspace(version));
  const order: Record<string, string[]> = {};
  if (isObj(raw.order))
    for (const [key, ids] of Object.entries(raw.order)) {
      if (key === "root" || isValidId(key)) order[key] = strList(ids).filter(isValidId);
    }
  const tags: Record<string, string> = {};
  if (isObj(raw.tags))
    for (const [name, color] of Object.entries(raw.tags))
      if (name && typeof color === "string") tags[name] = color;
  return {
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
    name: str(raw.name, "") || fallbackName,
    order,
    favorites: strList(raw.favorites).filter(isValidId),
    tags,
    quickNotes: Array.isArray(raw.quickNotes)
      ? raw.quickNotes.flatMap((n: unknown) => {
          if (!isObj(n) || typeof n.text !== "string" || !n.text.trim()) return [];
          const id = typeof n.id === "string" && isValidId(n.id) ? n.id : ulid();
          const createdAt =
            typeof n.createdAt === "string" ? n.createdAt : new Date(0).toISOString();
          return [{ id, text: n.text, createdAt }];
        })
      : [],
    templatesSeeded: raw.templatesSeeded === true,
  };
}

/**
 * parent 아래에 kind를 둘 수 있는가 (SHELL-14, COLL-01). 루트·폴더·문서 아래에는 무엇이든
 * (2026-11-20 사용자 요청), 컬렉션 아래에는 문서만(컬렉션의 자식 문서가 레코드).
 */
export function canContain(parent: Pick<Page, "kind"> | null | undefined, kind: PageKind): boolean {
  return !parent || parent.kind !== "collection" || kind === "page";
}

/** 새 페이지 (PAGE-01) · 새 폴더 (SHELL-14: kind "folder") */
export function createPage(
  init: Partial<
    Pick<Page, "id" | "kind" | "title" | "icon" | "parentId" | "content" | "props" | "template">
  > = {},
): Page {
  const now = new Date().toISOString();
  return normalizePage({
    schemaVersion: PAGE_SCHEMA_VERSION,
    id: ulid(),
    ...init,
    createdAt: now,
    updatedAt: now,
  });
}
