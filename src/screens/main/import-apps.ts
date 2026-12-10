import type { JSONContent } from "@tiptap/core";
import { htmlToDoc, markdownToDoc, type ImageResolver } from "@/components/editor/markdown-import";
import { toast } from "@/components/ui/toast";
import {
  appLabel,
  parseAppExport,
  type ImportAppId,
  type ParseOutcome,
} from "@/features/import/apps/pipeline";
import { remapMentions } from "@/features/import/apps/mentions";
import { decodeSafe, type ImportNode } from "@/features/import/apps/tree";
import { convertEnexFile } from "@/features/import/apps/enex";
import { importSummary, type ImportFailure } from "@/features/import/summary";
import { metaStore } from "@/features/meta";
import { pagesStore } from "@/features/pages";
import { sessionStore } from "@/features/session";
import { nextTagColor } from "./tag-colors";
import { SOFT_COLORS } from "@/components/ui/tag-chip";
import { BUILTIN_NAMES, newFieldId, withValue } from "@/features/collection/model";
import { cellValue, type Column } from "@/features/import/apps/csv";
import { createPage, FIELDS_MAX } from "@/lib/storage/schema";
import { ulid } from "@/lib/storage/ulid";
import {
  StorageError,
  type AppImportPick,
  type FieldDef,
  type FieldId,
  type Page,
  type PageKind,
  type Storage,
} from "@/lib/storage";
import { getStorage } from "@/lib/storage/default";
import { ancestors, createDocument, openPage } from "./actions";
import { askImportDestination } from "./import-destination";
import { msg } from "@/lib/i18n";

/**
 * 다른 앱에서 가져오기(DATA-11): 앱과 zip·폴더를 고른 뒤 목록을 만들고, DATA-08과 같은 「어디에 넣을까요?」에서
 * 목적지를 정한다. 목적지 아래에 「<앱>에서 가져옴」 묶음을 만들고 그 안에 문서를 넣는다. 취소하면 아무것도 가져오지 않는다.
 */
export async function importFromApp(
  app: ImportAppId,
  kind: "zip" | "folder" | "enex",
  storage: Storage = getStorage(),
): Promise<Page[]> {
  let pick: AppImportPick | null;
  let outcome: ParseOutcome;
  try {
    if (kind === "enex") {
      // Evernote: 노트북 파일(.enex)을 여러 개 고른다. 원본 목록 대신 파일 글을 그대로 변환한다
      const enex = await storage.pickEnexFiles();
      if (!enex) return [];
      // 파일을 한 개씩 읽고 바로 변환한다. 다른 파일의 글은 들고 있지 않는다 (DATA-15)
      const blobs = new Map<string, Uint8Array>();
      const nodes: Array<ReturnType<typeof convertEnexFile>["nodes"][number]> = [];
      const skipped = [...enex.skipped];
      let read = 0;
      for (const file of enex.files) {
        let text: string;
        try {
          text = await storage.readEnexFile(file.id);
        } catch {
          skipped.push(msg().settings.importApp.skippedRead(file.name));
          continue;
        }
        const part = convertEnexFile({ name: file.name, text }, file.id, blobs);
        nodes.push(...part.nodes);
        skipped.push(...part.skipped);
        if (part.read) read++;
      }
      outcome = {
        nodes,
        skipped,
        blobs,
        error: read || !enex.files.length ? null : msg().features.import.enexReadError,
      };
      pick = { texts: [], paths: [], skipped: [] };
    } else {
      pick = await storage.pickAppSource(kind);
      if (!pick) return [];
      outcome = parseAppExport(app, pick);
    }
  } catch (error) {
    toast(error instanceof StorageError ? error.message : msg().settings.importApp.readAllFail);
    return [];
  }
  if (outcome.error) {
    toast(outcome.error);
    return [];
  }
  if (!outcome.nodes.length) {
    toast(msg().settings.importApp.noDocs);
    return [];
  }
  const documents = outcome.nodes.filter((n) => n.kind === "page").length;
  const choice = await askImportDestination(documents);
  if (!choice) return [];
  return writeImport(app, outcome, pick, choice.parentId, storage);
}

/** 항목 목록을 페이지로 만든다. 1) id와 모양 계획 2) 내용 변환 3) 스토어에 만들기 4) 멘션 연결 5) 요약 */
export async function writeImport(
  app: ImportAppId,
  outcome: ParseOutcome,
  pick: AppImportPick,
  parentId: string | null,
  storage: Storage,
): Promise<Page[]> {
  const paths = new Set(pick.paths);
  const failed: ImportFailure[] = outcome.skipped.map((name) => ({
    name,
    reason: msg().settings.importApp.readFail,
  }));
  const byKey = new Map(outcome.nodes.map((n) => [n.key, n]));

  // 1) 계획: 모든 항목의 id와 모양(폴더·컬렉션·문서)을 정한다. 스토어에는 아무것도 만들지 않는다
  // 묶음(컨테이너): 컬렉션 아래가 아니면 폴더(폴더는 문서 아래에도 둔다, SHELL-14). 컬렉션 아래면 문서
  const parent = parentId ? pagesStore.getState().pages[parentId] : undefined;
  const containerTitle = msg().settings.importApp.containerTitle(appLabel(app));
  const containerKind: PageKind = parent?.kind === "collection" ? "page" : "folder";
  const containerId = ulid();
  const ids = new Map<string, string>();
  const kindById = new Map<string, PageKind>();
  /** 계획된 항목. 목록 순서는 부모가 먼저다 */
  const plan = new Map<string, PlanItem>();
  const ensure = (node: ImportNode): string => {
    const done = ids.get(node.key);
    if (done) return done;
    const parentPage = node.parentKey ? byKey.get(node.parentKey) : undefined;
    const parentId = parentPage ? ensure(parentPage) : containerId;
    // 폴더·컬렉션은 컬렉션 아래가 아니면 둔다(맨 위·폴더·문서 아래). 컬렉션 아래는 문서(레코드)만
    const accepts =
      parentId === containerId
        ? containerKind === "folder"
        : kindById.get(parentId) !== "collection";
    const kind: PageKind =
      node.kind === "folder" && accepts
        ? "folder"
        : node.kind === "collection" && accepts
          ? "collection"
          : "page";
    const id = ulid();
    ids.set(node.key, id);
    kindById.set(id, kind);
    plan.set(id, { id, node, kind, parentId });
    return id;
  };
  for (const node of outcome.nodes) ensure(node);

  // 2) 내용 변환 (문서마다 쉬는 시간을 둬서 화면이 멈추지 않게 한다). 그림은 계획된 id 폴더에 쓴다
  const meta = metaStore.getState();
  let known = Object.keys(meta.meta?.tags ?? {}).length;
  /** 가져온 컬렉션: 속성 id와 열(레코드 값을 채울 때 쓴다), 바뀐 컬렉션 정의 */
  const collections = new Map<string, { ids: FieldId[]; columns: Column[] }>();
  const collectionBase = createPage({ kind: "collection" }).collection;
  for (const item of plan.values()) {
    if (item.kind !== "collection") continue;
    const planned = planFields(collectionBase, item.node);
    collections.set(item.node.key, { ids: planned.ids, columns: planned.columns });
    item.collection = planned.collection;
  }
  const bodies = new Map<string, { doc: JSONContent; title: string | null }>();
  let count = 0;
  for (const item of plan.values()) {
    if (item.kind !== "page") continue;
    if (++count % 20 === 0) await new Promise((r) => setTimeout(r, 0));
    try {
      // 문서 폴더(끝에 / 포함): 그림의 상대 경로 기준
      const stem = item.node.key.slice(2);
      const dir = stem.includes("/") ? stem.slice(0, stem.lastIndexOf("/") + 1) : "";
      const resolve = imageResolver(item.id, dir, paths, storage, outcome.blobs);
      let doc: JSONContent;
      let title: string | null = null;
      if (item.node.format === "html") {
        const converted = await htmlToDoc(item.node.markdown, resolve);
        doc = converted.doc;
        title = converted.title;
      } else {
        doc = await markdownToDoc(item.node.markdown, resolve);
      }
      doc = await writeBlobAttachments(doc, outcome.blobs, item.id, storage);
      doc = remapMentions(doc, ids);
      bodies.set(item.id, { doc, title });
    } catch (error) {
      const readReason =
        error instanceof StorageError ? error.message : msg().settings.importApp.readFail;
      failed.push({ name: item.node.title, reason: readReason });
    }
  }

  // 3) 스토어에 만들기: 내용이 된 문서와 그 묶음만 만든다. 부모가 빠졌으면 가장 가까운 살아 있는 상위 아래에 둔다
  const live = [...plan.values()].filter((item) => item.kind !== "page" || bodies.has(item.id));
  const created: Page[] = [];
  const alive = new Set<string>();
  if (live.length) {
    if (containerKind === "folder")
      pagesStore
        .getState()
        .create({ id: containerId, kind: "folder", title: containerTitle, parentId });
    else {
      createDocument(parentId, containerId);
      pagesStore.getState().update(containerId, { title: containerTitle });
    }
    alive.add(containerId);
  }
  for (const item of live) {
    const { node, id } = item;
    let under = item.parentId;
    while (under !== containerId && !alive.has(under)) under = plan.get(under)!.parentId;
    try {
      if (item.kind === "folder") {
        pagesStore.getState().create({ id, kind: "folder", title: node.title, parentId: under });
      } else if (item.kind === "collection") {
        pagesStore
          .getState()
          .create({ id, kind: "collection", title: node.title, parentId: under });
        if (item.collection) pagesStore.getState().update(id, { collection: item.collection });
      } else {
        const body = bodies.get(id)!;
        createDocument(under, id);
        const latest = pagesStore.getState().pages[id]!;
        pagesStore.getState().update(id, {
          title: body.title ?? node.title,
          props: valuesOf(node, { ...latest.props, tags: node.tags }, collections),
          content: body.doc as Page["content"],
        });
        if (node.createdAt || node.updatedAt)
          pagesStore
            .getState()
            .restoreTimes(id, { createdAt: node.createdAt, updatedAt: node.updatedAt });
        for (const tag of node.tags)
          if (!meta.meta?.tags[tag]) meta.setTagColor(tag, nextTagColor(known++));
        created.push(pagesStore.getState().pages[id]!);
      }
      alive.add(id);
    } catch (error) {
      const readReason =
        error instanceof StorageError ? error.message : msg().settings.importApp.readFail;
      // 만들다 만 문서가 저장소에 남았으면 지운다. 지우지 못하면 빈 문서가 남으니 결과 요약에 함께 알린다
      const discarded = item.kind === "page" ? await discardPage(id) : true;
      failed.push({
        name: node.title,
        reason: discarded ? readReason : `${readReason} · ${msg().settings.importApp.cleanupFail}`,
      });
    }
  }

  // 펼치기·열기 · 요약
  sessionStore
    .getState()
    .expand(
      ...(parentId ? [parentId, ...ancestors(parentId).map((p) => p.id)] : []),
      ...(alive.has(containerId) ? [containerId] : []),
    );
  if (created[0]) openPage(created[0].id);
  const summary = importSummary(
    created.map((p) => pagesStore.getState().pages[p.id]?.title || msg().settings.common.untitled),
    failed,
  );
  if (summary)
    toast(summary.message, summary.description ? { description: summary.description } : undefined);
  return created;
}

/** ENEX 첨부(`enex/<md5>` 경로)를 그 페이지 assets로 옮기고 경로를 바꾼다 */
/** 내용을 못 채운 새 문서를 휴지통을 거쳐 지운다. 지우지 못하면 false (purge는 휴지통에 든 문서만 지운다) */
async function discardPage(id: string): Promise<boolean> {
  try {
    pagesStore.getState().trash(id);
    await pagesStore.getState().purge(id);
    return true;
  } catch (error) {
    console.error("[import] discard failed", error);
    return false;
  }
}

async function writeBlobAttachments(
  node: JSONContent,
  blobs: Map<string, Uint8Array> | undefined,
  pageId: string,
  storage: Storage,
): Promise<JSONContent> {
  if (!blobs) return node;
  const path = node.attrs?.path;
  if (node.type === "attachment" && typeof path === "string" && blobs.has(path)) {
    const assetPath = await storage.writeAsset(pageId, blobs.get(path)!);
    node.attrs = { ...node.attrs, path: assetPath };
  }
  for (const child of node.content ?? []) await writeBlobAttachments(child, blobs, pageId, storage);
  return node;
}

/**
 * 그림 한 개 옮기기. src가 목록의 경로와 같으면 그대로, 아니면 문서 폴더 기준으로 찾는다.
 * 목록에 없으면 not_found(그림은 글 자리에 경로 글로 남는다).
 */
function imageResolver(
  pageId: string,
  dir: string,
  paths: Set<string>,
  storage: Storage,
  blobs?: Map<string, Uint8Array>,
): ImageResolver {
  return async (src) => {
    const rel = decodeSafe(src).replace(/^\.\//, "");
    // ENEX 리소스(메모리에 있는 바이트)가 먼저
    const blob = blobs?.get(rel);
    if (blob) return storage.writeAsset(pageId, blob);
    const path = paths.has(rel) ? rel : `${dir}${rel}`;
    if (!paths.has(path))
      throw new StorageError("not_found", msg().settings.importApp.imageMissing);
    return storage.writeAsset(pageId, await storage.readAppImportBytes(path));
  };
}

type Collection = NonNullable<Page["collection"]>;

/** 계획된 항목 한 개. 컬렉션이면 가져온 속성을 붙인 정의를 담는다 */
type PlanItem = {
  id: string;
  node: ImportNode;
  kind: PageKind;
  parentId: string;
  collection?: Collection;
};

/**
 * 컬렉션에 가져온 속성을 붙일 정의를 만든다(기본 속성 뒤에). 이름이 겹치면 " 2"를 붙인다.
 * 스토어에는 쓰지 않는다 — 컬렉션을 만들 때 함께 넣는다.
 */
function planFields(
  base: Collection | null | undefined,
  node: ImportNode,
): { ids: FieldId[]; columns: Column[]; collection?: Collection } {
  const columns = (node.columns ?? []).slice(0, FIELDS_MAX);
  if (!base || !columns.length) return { ids: [], columns: [] };
  const taken = new Set<string>(base.fields.map((f) => f.id));
  const names = new Set<string>(Object.values(BUILTIN_NAMES));
  const ids: FieldId[] = [];
  const defs: FieldDef[] = [];
  for (const col of columns) {
    const id = newFieldId(taken);
    taken.add(id);
    ids.push(id);
    let name = col.name;
    for (let n = 2; names.has(name); n++) name = `${col.name} ${n}`;
    names.add(name);
    defs.push({
      id,
      name,
      type: col.type,
      options: col.options.map((o, k) => ({
        name: o,
        color: SOFT_COLORS[k % SOFT_COLORS.length]!,
      })),
    });
  }
  return {
    ids,
    columns,
    collection: {
      ...base,
      fields: [...base.fields, ...defs],
      properties: [...base.properties, ...ids.map((key) => ({ key, hidden: false, card: false }))],
    },
  };
}

/** 레코드의 CSV 칸을 속성 값으로 넣는다. 컬렉션 밖이거나 칸이 없으면 그대로 */
function valuesOf(
  node: ImportNode,
  props: Page["props"],
  collections: Map<string, { ids: FieldId[]; columns: Column[] }>,
): Page["props"] {
  const info = node.parentKey ? collections.get(node.parentKey) : undefined;
  if (!info || !node.cells) return props;
  let out = props;
  info.columns.forEach((col, i) => {
    out = withValue(out, info.ids[i]!, cellValue(col, node.cells![i]));
  });
  return out;
}
