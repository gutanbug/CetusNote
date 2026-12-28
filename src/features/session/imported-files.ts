/**
 * 가져온 파일 기억 (EDIT-51) — 끌어 놓거나 「연결 프로그램」으로 연 파일을 어느 문서로 가져왔는지 적는다.
 * 같은 파일을 다시 열면 문서를 또 만들지 않고 그 문서로 간다.
 *
 * 웹뷰는 끌어 놓은 파일의 원본 경로를 알 수 없어서, 경로가 아니라 내용 해시(SHA-256) + 파일 이름으로 같은 파일을 가린다.
 * 원본이 바뀌면 해시가 달라져 새 문서로 가져온다. 페이지 파일에는 넣지 않고 워크스페이스별 settings.json에 둔다
 * (읽던 위치 PAGE-15와 같다 — 이 기기에서만 기억한다).
 */
export type ImportedFile = { hash: string; name: string; pageId: string };

/** 기억하는 파일 수 (가장 오래된 것부터 버린다) */
export const IMPORTED_LIMIT = 200;

const HASH = /^[0-9a-f]{64}$/;

/** 설정 파일에서 읽는다. 깨진 항목은 버린다 */
export function readImported(raw: unknown, limit = IMPORTED_LIMIT): ImportedFile[] {
  if (!Array.isArray(raw)) return [];
  const out: ImportedFile[] = [];
  for (const r of raw) {
    if (typeof r !== "object" || r === null) continue;
    const o = r as Record<string, unknown>;
    if (typeof o.hash !== "string" || !HASH.test(o.hash)) continue;
    if (typeof o.name !== "string" || typeof o.pageId !== "string" || !o.pageId) continue;
    out.push({ hash: o.hash, name: o.name, pageId: o.pageId });
  }
  return out.slice(-limit);
}

/** 이 파일을 이 문서로 가져왔다고 적는다(같은 파일은 옮겨 적는다, 최근 것이 뒤) */
export function rememberImported(
  list: ImportedFile[],
  entry: ImportedFile,
  limit = IMPORTED_LIMIT,
): ImportedFile[] {
  return [...list.filter((f) => !(f.hash === entry.hash && f.name === entry.name)), entry].slice(
    -limit,
  );
}

/** 같은 파일(내용 · 이름)을 가져온 문서 id. 없으면 undefined */
export function findImported(list: ImportedFile[], hash: string, name: string): string | undefined {
  for (let i = list.length - 1; i >= 0; i--) {
    const f = list[i]!;
    if (f.hash === hash && f.name === name) return f.pageId;
  }
  return undefined;
}

/** 파일 내용의 SHA-256(16진수). Web Crypto를 쓸 수 없으면 null — 그때는 기억하지 않고 늘 새로 가져온다 */
export async function hashBytes(bytes: BufferSource): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  try {
    const digest = new Uint8Array(await subtle.digest("SHA-256", bytes));
    return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}
