import { stripBlockIds } from "../block-ids";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  canContain,
  createMemoryStorage,
  createPage,
  isValidId,
  normalizePage,
  normalizeWorkspace,
  PAGE_SCHEMA_VERSION,
  SchemaError,
  StorageError,
  ulid,
} from "./index";

const ID = "01JD0000000000000000000000";
const PARENT = "01JD0000000000000000000001";

describe("ulid", () => {
  it("Rust 검사와 같은 형식의 26자 id를 만든다", () => {
    for (let i = 0; i < 50; i++) expect(isValidId(ulid())).toBe(true);
  });
  it("시간순으로 정렬된다", () => {
    expect(ulid(1_000).slice(0, 10) < ulid(2_000).slice(0, 10)).toBe(true);
  });
  it("경로 조각·소문자·모호한 글자를 거부한다", () => {
    for (const bad of ["../x", ID.toLowerCase(), `${ID.slice(0, 25)}I`, ID + "0", 42, null])
      expect(isValidId(bad)).toBe(false);
  });
});

describe("normalizePage", () => {
  it("빠진 값은 기본값으로 채우고 모르는 키는 버린다", () => {
    const page = normalizePage({
      id: ID,
      title: "회의록",
      extra: 1,
      createdAt: "2026-11-19T09:00:00Z",
    });
    expect(page).toEqual({
      schemaVersion: PAGE_SCHEMA_VERSION,
      id: ID,
      kind: "page",
      title: "회의록",
      icon: null,
      cover: null,
      parentId: null,
      props: { tags: [], status: null, assignee: null, start: null, due: null, values: {} },
      collection: null,
      layout: { font: "default" },
      content: { type: "doc", content: [] },
      createdAt: "2026-11-19T09:00:00Z",
      updatedAt: "2026-11-19T09:00:00Z",
      trashedAt: null,
      template: null,
    });
  });

  it("잘못된 값은 안전한 값으로 바꾼다", () => {
    const page = normalizePage({
      schemaVersion: 1,
      id: ID,
      parentId: ID, // 자기 자신
      props: { tags: ["회의", "", "회의", 3], status: 7 },
      layout: { width: "huge", font: "comic" },
      content: { type: "paragraph" },
    });
    expect(page.parentId).toBeNull();
    expect(page.props).toEqual({
      tags: ["회의"],
      status: null,
      assignee: null,
      start: null,
      due: null,
      values: {},
    });
    expect(page.layout).toEqual({ font: "default" });
    expect(page.content).toEqual({ type: "doc", content: [] });
  });

  it("v7 이하 파일은 시작일이 없어 null이고, 잘못된 시작일은 버리며, 맞는 시작일은 그대로 둔다", () => {
    const base = { id: ID, title: "회의록", createdAt: "2026-11-19T09:00:00Z" };
    const missing = normalizePage({
      ...base,
      schemaVersion: 7,
      props: { tags: [], due: "2026-11-24" },
    });
    expect(missing.props.start).toBeNull();
    expect(missing.props.due).toBe("2026-11-24");
    const invalid = normalizePage({ ...base, props: { tags: [], start: "11/20" } });
    expect(invalid.props.start).toBeNull();
    const valid = normalizePage({ ...base, props: { tags: [], start: "2026-11-20" } });
    expect(valid.props.start).toBe("2026-11-20");
  });

  it("v6 전체 폭(fullWidth)을 본문 폭으로 옮긴다: true → wide, false → 상속", () => {
    const base = { id: ID, title: "x", content: { type: "doc", content: [] } };
    const wide = normalizePage({
      ...base,
      schemaVersion: 6,
      layout: { fullWidth: true, font: "mono" },
    });
    expect(wide.layout).toEqual({ width: "wide", font: "mono" });
    const plain = normalizePage({
      ...base,
      schemaVersion: 6,
      layout: { fullWidth: false, font: "default" },
    });
    expect(plain.layout).toEqual({ font: "default" });
    expect(plain.schemaVersion).toBe(11);
  });

  it("v10 파일을 v11로 읽으면 블록마다 id가 생기고, 다시 읽어도 같은 id다 (SYNC-10)", () => {
    const v10 = {
      schemaVersion: 10,
      id: ID,
      title: "옛 문서",
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "가" }] },
          { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph" }] }] },
        ],
      },
    };
    const a = normalizePage(structuredClone(v10));
    const b = normalizePage(structuredClone(v10));
    expect(a.schemaVersion).toBe(11);
    expect(a.content).toEqual(b.content);
    const list = a.content.content![1] as {
      attrs: { bid: string };
      content: { attrs: { bid: string } }[];
    };
    expect(list.attrs.bid).toMatch(/^[0-9a-z]{10}$/);
    expect(list.content[0]!.attrs.bid).not.toBe(list.attrs.bid);
    expect(() => normalizePage({ ...v10, schemaVersion: 12 })).toThrow();
  });

  it("올바른 값은 그대로 둔다", () => {
    const content = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "안녕" }] }],
    };
    const page = normalizePage({
      id: ID,
      parentId: PARENT,
      icon: "📝",
      props: { tags: ["회의"], status: "진행 중" },
      layout: { width: "wide", font: "serif" },
      content,
      trashedAt: "2026-11-19T10:00:00Z",
    });
    expect(page.parentId).toBe(PARENT);
    expect(page.icon).toBe("📝");
    expect(page.props.status).toBe("진행 중");
    expect(page.layout).toEqual({ width: "wide", font: "serif" });
    expect(stripBlockIds(page.content)).toEqual(content);
    expect(page.trashedAt).toBe("2026-11-19T10:00:00Z");
  });

  it("앱보다 새 버전의 파일과 id가 잘못된 파일은 열지 않는다", () => {
    expect(() => normalizePage({ id: ID, schemaVersion: PAGE_SCHEMA_VERSION + 1 })).toThrow(
      SchemaError,
    );
    expect(() => normalizePage({ id: "../x" })).toThrow(SchemaError);
    expect(() => normalizePage("문자열")).toThrow(SchemaError);
  });

  it("스키마 1 파일은 문서(kind page)로 읽는다 · 폴더는 그대로 (SHELL-14)", () => {
    expect(normalizePage({ schemaVersion: 1, id: ID, kind: "folder" }).kind).toBe("page");
    const folder = normalizePage({ schemaVersion: 2, id: ID, kind: "folder", title: "업무" });
    expect(folder).toMatchObject({
      schemaVersion: PAGE_SCHEMA_VERSION,
      kind: "folder",
      title: "업무",
    });
    expect(normalizePage({ schemaVersion: 2, id: ID, kind: "외계" }).kind).toBe("page");
  });

  it("스키마 3: 컬렉션·담당·마감 (COLL-01). 잘못된 값은 버린다", () => {
    const col = normalizePage({
      schemaVersion: 3,
      id: ID,
      kind: "collection",
      collection: {
        view: "board",
        sort: { field: "due", dir: "desc" },
        filters: [
          { field: "status", value: "진행 중" },
          { field: "status", value: "진행 중" },
          { field: "owner", value: "x" },
          { field: "tags", value: "" },
        ],
      },
    });
    expect(col.collection).toMatchObject({
      view: "board",
      viewState: {
        grid: {
          sort: { field: "due", dir: "desc" },
          filters: [{ field: "status", value: "진행 중" }],
        },
      },
    });
    expect(
      normalizePage({ schemaVersion: 3, id: ID, kind: "collection", collection: { view: "x" } })
        .collection,
    ).toMatchObject({ view: "grid", viewState: { grid: { sort: null, filters: [] } }, pinned: 0 });
    const rec = normalizePage({
      schemaVersion: 3,
      id: ID,
      props: { assignee: "  차민석 ", due: "2026-11-24" },
    });
    expect(rec.props).toMatchObject({ assignee: "차민석", due: "2026-11-24" });
    expect(
      normalizePage({ id: ID, props: { assignee: " ", due: "2026-13-01" } }).props,
    ).toMatchObject({ assignee: null, due: null });
    // 문서가 아니면 collection은 null
    expect(normalizePage({ id: ID, collection: { view: "board" } }).collection).toBeNull();
    expect(canContain({ kind: "collection" }, "page")).toBe(true);
    expect(canContain({ kind: "collection" }, "folder")).toBe(false);
    expect(canContain({ kind: "page" }, "collection")).toBe(true);
  });

  it("스키마 4: 컬렉션 상태 목록·보드 설정, 상태는 자유 이름", () => {
    // 스키마 3 파일은 기본 4단계와 기본 보드 설정으로 채운다
    const old = normalizePage({ schemaVersion: 3, id: ID, kind: "collection", collection: {} });
    expect(old.collection?.statuses.map((o) => o.name)).toEqual([
      "할 일",
      "진행 중",
      "검토",
      "완료",
    ]);
    expect(old.collection?.board).toEqual({
      groupBy: "status",
      hidden: [],
      colors: {},
      calc: "count",
    });
    const col = normalizePage({
      schemaVersion: 4,
      id: ID,
      kind: "collection",
      collection: {
        statuses: [
          { name: " 보류 ", color: "purple" },
          { name: "보류", color: "red" },
          { name: "", color: "red" },
          { name: "출시", color: "neon" },
        ],
        board: {
          groupBy: "tags",
          hidden: ["tags:회의", "tags:회의"],
          colors: { "tags:": "blue", x: "neon" },
          calc: "late",
        },
      },
    });
    expect(col.collection?.statuses).toEqual([
      { name: "보류", color: "purple" },
      { name: "출시", color: "gray" },
    ]);
    expect(col.collection?.board).toEqual({
      groupBy: "tags",
      hidden: ["tags:회의"],
      colors: { "tags:": "blue" },
      calc: "late",
    });
    // 다 지운 상태 목록은 빈 채로 둔다
    expect(
      normalizePage({ schemaVersion: 4, id: ID, kind: "collection", collection: { statuses: [] } })
        .collection?.statuses,
    ).toEqual([]);
    expect(normalizePage({ id: ID, props: { status: " 보류 " } }).props.status).toBe("보류");
  });

  it("스키마 9: 표 열 너비(widths)는 제목·속성 키와 40~2000 사이 정수만 남긴다 (COLL-02)", () => {
    const col = (collection: unknown) =>
      normalizePage({ schemaVersion: 8, id: ID, kind: "collection", collection }).collection;
    expect(col({ view: "grid" })?.widths).toEqual({});
    expect(col({ view: "grid", widths: [1, 2] })?.widths).toEqual({});
    expect(
      col({
        view: "grid",
        widths: {
          title: 320.4,
          status: 200,
          due: 39,
          tags: 2001,
          zzz: 200,
          flink0001: 150,
          assignee: "wide",
        },
      })?.widths,
    ).toEqual({ title: 320, status: 200, flink0001: 150 });
  });

  it("스키마 10: 예전 정렬·필터는 표·보드·캘린더에 모두 복사되고 고정은 0이다 (COLL-06)", () => {
    const page = normalizePage({
      schemaVersion: 9,
      id: ID,
      kind: "collection",
      collection: {
        view: "board",
        sort: { field: "due", dir: "desc" },
        filters: [{ field: "status", value: "검토" }],
        widths: { title: 300 },
      },
    });
    const c = page.collection!;
    expect(page.schemaVersion).toBe(PAGE_SCHEMA_VERSION);
    expect(c.view).toBe("board");
    const query = {
      sort: { field: "due", dir: "desc" },
      filters: [{ field: "status", value: "검토" }],
    };
    expect(c.viewState).toEqual({ grid: query, board: query, calendar: query });
    expect(c.pinned).toBe(0);
    expect(c.widths).toEqual({ title: 300 });
  });

  it("스키마 10: 보기마다 따로 읽고, 모르는 값·지운 속성 필터는 버리며, 고정 칸 수는 정수 0~16", () => {
    const col = (collection: unknown) =>
      normalizePage({ schemaVersion: 10, id: ID, kind: "collection", collection }).collection!;
    const c = col({
      view: "grid",
      viewState: {
        grid: { sort: null, filters: [{ field: "status", value: "완료" }] },
        board: {
          sort: { field: "title", dir: "asc" },
          filters: [{ field: "flink0001", value: "x" }],
        },
      },
      pinned: 2,
    });
    expect(c.viewState.grid).toEqual({ sort: null, filters: [{ field: "status", value: "완료" }] });
    expect(c.viewState.board).toEqual({ sort: { field: "title", dir: "asc" }, filters: [] });
    expect(c.viewState.calendar).toEqual({ sort: null, filters: [] });
    expect(c.pinned).toBe(2);
    expect(col({ view: "grid", pinned: 2.5 }).pinned).toBe(0);
    expect(col({ view: "grid", pinned: -1 }).pinned).toBe(0);
    expect(col({ view: "grid", pinned: "3" }).pinned).toBe(0);
    expect(col({ view: "grid", pinned: 99 }).pinned).toBe(16);
    // 칸이 없는 예전 값은 최상위 정렬·필터를 세 보기에 쓴다 (읽기 허용)
    expect(
      col({ view: "grid", sort: { field: "title", dir: "desc" } }).viewState.calendar.sort,
    ).toEqual({
      field: "title",
      dir: "desc",
    });
  });

  it("루트·폴더·문서 아래에는 무엇이든, 컬렉션 아래에는 문서만", () => {
    expect(canContain(null, "folder")).toBe(true);
    expect(canContain({ kind: "folder" }, "folder")).toBe(true);
    expect(canContain({ kind: "page" }, "page")).toBe(true);
    expect(canContain({ kind: "page" }, "folder")).toBe(true);
    expect(canContain({ kind: "collection" }, "collection")).toBe(false);
  });

  it("createPage는 새 id와 같은 생성·수정 시각을 갖는다", () => {
    const page = createPage({ title: "새 페이지", parentId: PARENT });
    expect(isValidId(page.id)).toBe(true);
    expect(page.parentId).toBe(PARENT);
    expect(page.updatedAt).toBe(page.createdAt);
  });
});

describe("normalizeWorkspace", () => {
  it("없으면 기본값, 잘못된 id와 키는 거른다", () => {
    expect(normalizeWorkspace(null, "노트")).toEqual({
      schemaVersion: 1,
      name: "노트",
      order: {},
      favorites: [],
      tags: {},
      quickNotes: [],
      templatesSeeded: false,
    });
    const ws = normalizeWorkspace({
      name: "내 노트",
      order: { root: [ID, "bad"], [PARENT]: [ID], "../x": [ID] },
      favorites: [ID, ID, "bad"],
      tags: { 회의: "blue", "": "red", 기획: 3 },
    });
    expect(ws.order).toEqual({ root: [ID], [PARENT]: [ID] });
    expect(ws.favorites).toEqual([ID]);
    expect(ws.tags).toEqual({ 회의: "blue" });
  });
  it("앱보다 새 버전이면 열지 않는다", () => {
    expect(() => normalizeWorkspace({ schemaVersion: 99 })).toThrow(SchemaError);
  });
});

describe("createMemoryStorage", () => {
  it("쓰고 다시 읽으면 같은 페이지 — 저장된 값은 호출한 쪽 객체와 분리된다", async () => {
    const storage = createMemoryStorage();
    const page = createPage({ title: "회의록" });
    await storage.writePage(page);
    page.title = "바뀜";
    const { pages } = await storage.loadPages();
    expect(pages).toHaveLength(1);
    expect(pages[0]!.title).toBe("회의록");
  });

  it("휴지통 밖 페이지는 영구 삭제하지 않는다 (Rust와 같은 규칙)", async () => {
    const page = createPage();
    const storage = createMemoryStorage({ pages: [page] });
    await expect(storage.purgePage(page.id)).rejects.toMatchObject({ code: "not_trashed" });
    await storage.writePage({ ...page, trashedAt: new Date().toISOString() });
    await storage.purgePage(page.id);
    expect(storage.snapshot().pages).toHaveLength(0);
    await expect(storage.purgePage("../x")).rejects.toMatchObject({ code: "invalid_id" });
  });

  it("워크스페이스가 없으면 no_workspace, 폴더를 고르면 열린다", async () => {
    const storage = createMemoryStorage({ info: null, missingPath: "/Users/me/노트" });
    expect(await storage.workspaceStatus()).toMatchObject({
      workspace: null,
      missingPath: "/Users/me/노트",
    });
    await expect(storage.loadPages()).rejects.toBeInstanceOf(StorageError);
    await storage.pickWorkspace();
    expect((await storage.loadPages()).pages).toEqual([]);
    expect((await storage.readWorkspace()).name).toBe("CetusNote");
  });

  it("저장 실패를 흉내 낼 수 있다", async () => {
    const storage = createMemoryStorage({
      failWrite: () => new StorageError("disk_full", "가득 참"),
    });
    await expect(storage.writePage(createPage())).rejects.toMatchObject({ code: "disk_full" });
  });
});

describe("이미지 (EDIT-14, PAGE-03)", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  const id = ulid();

  it("내용으로 종류를 정하고 페이지 폴더에 넣는다 — 읽으면 같은 바이트", async () => {
    const s = createMemoryStorage();
    const path = await s.writeAsset(id, PNG);
    expect(path).toMatch(new RegExp(`^assets/${id}/img-.+\\.png$`));
    expect(await s.readAsset(path)).toEqual(PNG);
  });

  it("모르는 종류·잘못된 경로·잘못된 id는 거절한다", async () => {
    const s = createMemoryStorage();
    const svg = new TextEncoder().encode("<svg/>");
    await expect(s.writeAsset(id, svg)).rejects.toMatchObject({ code: "unsupported_image" });
    await expect(s.writeAsset("../x", PNG)).rejects.toMatchObject({ code: "invalid_id" });
    await expect(s.readAsset(`assets/${id}/../../workspace.json`)).rejects.toMatchObject({
      code: "invalid_asset",
    });
  });

  it("영구 삭제하면 그 페이지 이미지도 지운다", async () => {
    const page = { ...createPage(), trashedAt: "2026-11-19T00:00:00.000Z" };
    const s = createMemoryStorage({ pages: [page] });
    const path = await s.writeAsset(page.id, PNG);
    await s.purgePage(page.id);
    await expect(s.readAsset(path)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("외부 링크 메모리 구현 (ADR-032 미리보기 규칙)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** 가져오기·확인의 지연을 넘겨 결과를 받는다 */
  async function settle<T>(p: Promise<T>): Promise<T> {
    await vi.advanceTimersByTimeAsync(1000);
    return p;
  }

  it("Jira는 같은 호스트의 Atlassian 연결이 없으면 unauthorized다", async () => {
    const s = createMemoryStorage();
    const r = await settle(s.fetchLink("https://acme.atlassian.net/browse/PROJ-1"));
    expect(r).toEqual({ ok: false, reason: "unauthorized" });
  });

  it("연결을 저장한 뒤 같은 호스트의 Jira 키를 견본 스냅숏으로 돌려준다", async () => {
    const s = createMemoryStorage();
    const saved = await settle(
      s.saveConnection({
        kind: "atlassian",
        site: "https://acme.atlassian.net/",
        email: "a@b.c",
        token: "t",
      }),
    );
    expect(saved.ok).toBe(true);
    const list = await settle(s.listConnections());
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty("token");
    const r = await settle(s.fetchLink("https://acme.atlassian.net/browse/PROJ-42"));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.snapshot).toMatchObject({ provider: "jira", key: "PROJ-42", project: "PROJ" });
    }
    // 다른 사이트는 여전히 연결이 없다
    const other = await settle(s.fetchLink("https://other.atlassian.net/browse/XY-1"));
    expect(other).toEqual({ ok: false, reason: "unauthorized" });
  });

  it("GitHub와 웹 링크는 연결 없이 성공하고 번호·도메인을 담는다", async () => {
    const s = createMemoryStorage();
    const gh = await settle(s.fetchLink("https://github.com/acme/app/pull/7"));
    expect(gh).toMatchObject({
      ok: true,
      snapshot: { provider: "github", number: 7, kind: "pull", repo: "acme/app" },
    });
    const web = await settle(s.fetchLink("https://www.example.com/post"));
    expect(web).toMatchObject({ ok: true, snapshot: { provider: "web", domain: "example.com" } });
  });

  it("notfound와 error 표식은 notFound와 network가 된다", async () => {
    const s = createMemoryStorage();
    expect(await settle(s.fetchLink("https://example.com/notfound"))).toEqual({
      ok: false,
      reason: "notFound",
    });
    expect(await settle(s.fetchLink("https://example.com/error"))).toEqual({
      ok: false,
      reason: "network",
    });
    expect(await settle(s.fetchLink("not a url"))).toEqual({ ok: false, reason: "invalid" });
  });

  it("토큰이 bad이면 확인과 저장이 unauthorized로 실패하고 목록은 비어 있다", async () => {
    const s = createMemoryStorage();
    const v = await settle(s.verifyConnection({ kind: "github", token: "bad" }));
    expect(v).toEqual({ ok: false, reason: "unauthorized" });
    const saved = await settle(s.saveConnection({ kind: "github", token: "bad" }));
    expect(saved).toEqual({ ok: false, reason: "unauthorized" });
    expect(await settle(s.listConnections())).toEqual([]);
  });

  it("수정할 때 토큰이 비면 저장된 토큰을 쓰고, 연결을 지우면 Jira는 다시 unauthorized다", async () => {
    const s = createMemoryStorage();
    const first = await settle(
      s.saveConnection({ kind: "atlassian", site: "https://acme.atlassian.net", token: "t1" }),
    );
    if (!first.ok) throw new Error("saved");
    const id = first.connection.id;
    const again = await settle(
      s.saveConnection({ id, kind: "atlassian", site: "https://acme.atlassian.net", token: "" }),
    );
    expect(again).toMatchObject({ ok: true, connection: { id } });
    expect(await settle(s.listConnections())).toHaveLength(1);
    await settle(s.removeConnection(id));
    expect(await settle(s.listConnections())).toEqual([]);
    expect(await settle(s.fetchLink("https://acme.atlassian.net/browse/PROJ-1"))).toEqual({
      ok: false,
      reason: "unauthorized",
    });
  });

  it("Atlassian 사이트가 https가 아니면 invalid다", async () => {
    const s = createMemoryStorage();
    const r = await settle(
      s.saveConnection({ kind: "atlassian", site: "http://acme.atlassian.net", token: "t" }),
    );
    expect(r).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("외부 항목 검색 메모리 구현 (EDIT-41)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function settle<T>(p: Promise<T>): Promise<T> {
    await vi.advanceTimersByTimeAsync(1000);
    return p;
  }

  it("연결이 없으면 Jira·GitHub 모두 unauthorized다", async () => {
    const s = createMemoryStorage();
    expect(await settle(s.searchLinks("jira", "로그인"))).toEqual({
      ok: false,
      reason: "unauthorized",
    });
    expect(await settle(s.searchLinks("github", "로그인"))).toEqual({
      ok: false,
      reason: "unauthorized",
    });
  });

  it("Atlassian 연결이 있으면 Jira 결과를 연결 호스트의 주소로 돌려준다", async () => {
    const s = createMemoryStorage();
    await settle(
      s.saveConnection({
        kind: "atlassian",
        site: "https://acme.atlassian.net/",
        email: "a@b.c",
        token: "t",
      }),
    );
    const r = await settle(s.searchLinks("jira", "로그인"));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.items.length).toBeGreaterThan(0);
    expect(r.items.length).toBeLessThanOrEqual(10);
    for (const item of r.items) {
      expect(item.url.startsWith("https://acme.atlassian.net/browse/")).toBe(true);
    }
    expect(r.items.every((i) => i.snapshot.provider === "jira")).toBe(true);
    const keyed = await settle(s.searchLinks("jira", "cet-115"));
    expect(keyed.ok && keyed.items.map((i) => i.url)).toEqual([
      "https://acme.atlassian.net/browse/CET-115",
    ]);
    const bang = await settle(s.searchLinks("jira", "status = Done !!"));
    expect(bang).toEqual({ ok: false, reason: "invalid" });
  });

  it("GitHub 연결이 있으면 제목으로 거른 결과를 돌려주고, 검색어 error는 network다", async () => {
    const s = createMemoryStorage();
    await settle(s.saveConnection({ kind: "github", token: "t" }));
    const r = await settle(s.searchLinks("github", "Tiptap"));
    expect(r.ok && r.items.map((i) => i.url)).toEqual([
      "https://github.com/acme/notes-app/pull/41",
    ]);
    const all = await settle(s.searchLinks("github", ""));
    expect(all.ok && all.items.length).toBe(5);
    expect(await settle(s.searchLinks("github", "error"))).toEqual({
      ok: false,
      reason: "network",
    });
  });
});
