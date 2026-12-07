/**
 * SQL DDL → ERD (EDIT-43). 순수 함수: DOM·Mermaid를 쓰지 않는다.
 * 읽는 것과 무시하는 것은 docs/product/embeds.md §2.3을 따른다.
 *
 * `skipped`는 「읽지 못한 문」의 수다. CREATE/ALTER TABLE인데 풀지 못한 것, 열 정의가 깨진 것,
 * 그리고 DDL이 아닌 문 중 무시 목록(INSERT · CREATE INDEX …)에 없는 것을 센다.
 */

export type DdlRef = { schema?: string; name: string };
export type DdlColumn = { name: string; type: string; pk: boolean; fk: boolean; unique: boolean };
export type DdlTable = { schema?: string; name: string; columns: DdlColumn[] };
export type DdlRelation = {
  from: DdlRef;
  fromColumns: string[];
  to: DdlRef;
  toColumns: string[];
  /** 참조하는 쪽 열이 PK 전체이거나 단일 UNIQUE면 1:1 */
  oneToOne: boolean;
};
export type DdlModel = { tables: DdlTable[]; relations: DdlRelation[]; skipped: number };

// 따옴표·백틱·대괄호 식별자, 또는 유니코드 식별자. 정규식 리터럴 안에 백틱을 쓰지 않으려고 문자열로 쓴다.
const ID = '(?:"[^"]+"|`[^`]+`|\\[[^\\]]+\\]|[\\p{L}_][\\p{L}\\p{N}_$]*)';
const QNAME = `${ID}(?:\\s*\\.\\s*${ID})*`;
const LIST = "\\(([^()]*)\\)";
const CONSTRAINT = `(?:CONSTRAINT\\s+${ID}\\s+)?`;

const RE_CREATE = new RegExp(
  `^CREATE\\s+(?:(?:GLOBAL|LOCAL|TEMPORARY|TEMP|UNLOGGED)\\s+)*TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${QNAME})\\s*\\(`,
  "iu",
);
const RE_T_PK = new RegExp(`^${CONSTRAINT}PRIMARY\\s+KEY\\s*${LIST}`, "iu");
const RE_T_UNIQUE = new RegExp(
  `^${CONSTRAINT}UNIQUE\\s*(?:KEY|INDEX)?\\s*(?:${ID}\\s*)?${LIST}`,
  "iu",
);
const RE_T_FK = new RegExp(
  `^${CONSTRAINT}FOREIGN\\s+KEY\\s*(?:${ID}\\s*)?${LIST}\\s*REFERENCES\\s+(${QNAME})\\s*(?:${LIST})?`,
  "iu",
);
const RE_T_IGNORE =
  /^(?:CONSTRAINT\s+\S+\s+)?CHECK\b|^(?:KEY|INDEX|FULLTEXT|SPATIAL)\b|^(?:LIKE|EXCLUDE|PERIOD)\b/iu;
const RE_INLINE_REF = new RegExp(`REFERENCES\\s+(${QNAME})\\s*(?:${LIST})?`, "iu");
const RE_ALTER_FK = new RegExp(
  `^ALTER\\s+TABLE\\s+(?:ONLY\\s+)?(?:IF\\s+EXISTS\\s+)?(${QNAME})\\s+ADD\\s+${CONSTRAINT}FOREIGN\\s+KEY\\s*(?:${ID}\\s*)?${LIST}\\s*REFERENCES\\s+(${QNAME})\\s*(?:${LIST})?`,
  "iu",
);
const RE_ALTER_PK = new RegExp(
  `^ALTER\\s+TABLE\\s+(?:ONLY\\s+)?(?:IF\\s+EXISTS\\s+)?(${QNAME})\\s+ADD\\s+${CONSTRAINT}PRIMARY\\s+KEY\\s*${LIST}`,
  "iu",
);
const RE_CONSTRAINT_WORD =
  /\s(NOT\s+NULL|NULL|PRIMARY\s+KEY|UNIQUE|REFERENCES|DEFAULT|CHECK|CONSTRAINT|COMMENT|AUTO_INCREMENT|AUTOINCREMENT|GENERATED|COLLATE|ON\s+UPDATE|IDENTITY)\b/iu;
/** 읽지 않아도 「못 읽은 문」으로 세지 않는 문 */
const RE_IGNORED_STATEMENT =
  /^(?:INSERT|REPLACE|SELECT|UPDATE|DELETE|WITH|VALUES|DROP|SET|USE|GRANT|REVOKE|COMMENT\s+ON|BEGIN|START|COMMIT|ROLLBACK|LOCK|UNLOCK|DELIMITER|PRAGMA|CREATE\s+(?:UNIQUE\s+|FULLTEXT\s+|SPATIAL\s+)?INDEX|CREATE\s+(?:OR\s+REPLACE\s+)?(?:VIEW|TRIGGER|FUNCTION|PROCEDURE|SEQUENCE|TYPE|SCHEMA|DATABASE|EXTENSION)\b)/iu;

const unquote = (s: string) => {
  const t = s.trim();
  if (t.startsWith('"')) return t.slice(1, -1).replace(/""/g, '"');
  if (t.startsWith("`") || t.startsWith("[")) return t.slice(1, -1);
  return t;
};

/** 주석을 공백으로 바꾼다. 따옴표 안의 `--`·`#`은 건드리지 않는다. */
export function stripComments(sql: string): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      const close = c === "[" ? "]" : c;
      const end = sql.indexOf(close, i + 1);
      const stop = end < 0 ? sql.length : end + 1;
      out += sql.slice(i, stop);
      i = stop;
    } else if ((c === "-" && sql[i + 1] === "-") || c === "#") {
      const nl = sql.indexOf("\n", i);
      i = nl < 0 ? sql.length : nl;
      out += " ";
    } else if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end < 0 ? sql.length : end + 2;
      out += " ";
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** 따옴표·괄호 밖의 구분자로만 나눈다 */
function splitTop(text: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === "'" || c === '"' || c === "`") {
      quote = c;
    } else if (c === "[") {
      quote = "]";
    } else if (c === "(") {
      depth++;
    } else if (c === ")") {
      depth--;
    } else if (c === sep && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** `(` 위치에서 짝이 맞는 `)` 안쪽을 읽는다. 짝이 없으면 null */
function readParen(text: string, open: number): string | null {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === "'" || c === '"' || c === "`") {
      quote = c;
    } else if (c === "(") {
      depth++;
    } else if (c === ")") {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return null;
}

/** `a.b."c"` → 스키마와 이름 */
function splitQName(q: string): DdlRef {
  const parts = (q.match(new RegExp(ID, "gu")) ?? []).map(unquote);
  const name = parts[parts.length - 1] ?? q.trim();
  const schema = parts.length >= 2 ? parts[parts.length - 2] : undefined;
  return schema ? { schema, name } : { name };
}

const splitCols = (list: string) =>
  splitTop(list, ",")
    .map((c) => unquote(c.trim()))
    .filter(Boolean);

type Decl = { ref: DdlRef; cols: string[] };
type RawRelation = { from: DdlRef; fromColumns: string[]; to: DdlRef; toColumns: string[] };

function parseColumn(item: string, inlineRefs: RawRelation[], ref: DdlRef): DdlColumn | null {
  const head = new RegExp(`^(${ID})\\s*`, "u").exec(item);
  if (!head) return null;
  const name = unquote(head[1]!);
  const padded = ` ${item.slice(head[0].length)}`;
  const m = RE_CONSTRAINT_WORD.exec(padded);
  const type = (m ? padded.slice(0, m.index) : padded).replace(/\s+/g, " ").trim();
  if (!type) return null;
  const tail = m ? padded.slice(m.index) : "";
  const column: DdlColumn = {
    name,
    type,
    pk: /PRIMARY\s+KEY/i.test(tail),
    fk: false,
    unique: /\bUNIQUE\b/i.test(tail),
  };
  const ref2 = RE_INLINE_REF.exec(tail);
  if (ref2) {
    inlineRefs.push({
      from: ref,
      fromColumns: [name],
      to: splitQName(ref2[1]!),
      toColumns: ref2[2] ? splitCols(ref2[2]) : [],
    });
  }
  return column;
}

/**
 * 모델을 만든다. CREATE TABLE이 하나도 없으면 tables가 비어 있다.
 * 열 제약(PK · UNIQUE · FK)과 ALTER TABLE 추가 FK는 모든 문을 읽은 뒤 한꺼번에 붙인다.
 */
export function parseDdl(sql: string): DdlModel {
  const tables: DdlTable[] = [];
  const pkDecls: Decl[] = [];
  const uniqueDecls: Decl[] = [];
  const relations: RawRelation[] = [];
  let skipped = 0;

  // 세미콜론을 빠뜨린 문장이 뒤 문장을 삼키지 않도록, 줄 머리의 DDL·DML 키워드에서 먼저 끊는다(괄호 깊이와 무관)
  const statements = stripComments(sql)
    .split(/\n(?=\s*(?:CREATE|ALTER|DROP|INSERT|SELECT|UPDATE|DELETE)\b)/i)
    .flatMap((chunk) => splitTop(chunk, ";"))
    .map((s) => s.trim())
    .filter(Boolean);

  for (const stmt of statements) {
    const create = RE_CREATE.exec(stmt);
    if (create) {
      const ref = splitQName(create[1]!);
      const body = readParen(stmt, create[0].length - 1);
      if (body === null) {
        skipped++;
        continue;
      }
      const table: DdlTable = {
        ...(ref.schema ? { schema: ref.schema } : {}),
        name: ref.name,
        columns: [],
      };
      for (const raw of splitTop(body, ",")) {
        const item = raw.trim();
        if (!item) continue;
        const pk = RE_T_PK.exec(item);
        if (pk) {
          pkDecls.push({ ref, cols: splitCols(pk[1]!) });
          continue;
        }
        const uq = RE_T_UNIQUE.exec(item);
        if (uq) {
          uniqueDecls.push({ ref, cols: splitCols(uq[1]!) });
          continue;
        }
        const fk = RE_T_FK.exec(item);
        if (fk) {
          relations.push({
            from: ref,
            fromColumns: splitCols(fk[1]!),
            to: splitQName(fk[2]!),
            toColumns: fk[3] ? splitCols(fk[3]) : [],
          });
          continue;
        }
        if (RE_T_IGNORE.test(item)) continue;
        const column = parseColumn(item, relations, ref);
        if (column) table.columns.push(column);
        else skipped++;
      }
      tables.push(table);
      continue;
    }

    const altFk = RE_ALTER_FK.exec(stmt);
    if (altFk) {
      relations.push({
        from: splitQName(altFk[1]!),
        fromColumns: splitCols(altFk[2]!),
        to: splitQName(altFk[3]!),
        toColumns: altFk[4] ? splitCols(altFk[4]) : [],
      });
      continue;
    }
    const altPk = RE_ALTER_PK.exec(stmt);
    if (altPk) {
      pkDecls.push({ ref: splitQName(altPk[1]!), cols: splitCols(altPk[2]!) });
      continue;
    }
    if (RE_IGNORED_STATEMENT.test(stmt)) continue;
    skipped++;
  }

  const findTable = (ref: DdlRef) =>
    tables.find(
      (t) =>
        t.name.toLowerCase() === ref.name.toLowerCase() &&
        (!ref.schema || t.schema?.toLowerCase() === ref.schema.toLowerCase()),
    );
  const findColumn = (t: DdlTable | undefined, name: string) =>
    t?.columns.find((c) => c.name.toLowerCase() === name.toLowerCase());

  for (const d of pkDecls)
    for (const c of d.cols) {
      const col = findColumn(findTable(d.ref), c);
      if (col) col.pk = true;
    }
  for (const d of uniqueDecls)
    if (d.cols.length === 1) {
      const col = findColumn(findTable(d.ref), d.cols[0]!);
      if (col) col.unique = true;
    }

  // 관계의 표 이름은 선언된 철자로 맞춘다: `REFERENCES users`가 `CREATE TABLE Users`와 같은 개체가 되게 한다
  const canon = (ref: DdlRef, t: DdlTable | undefined): DdlRef =>
    t ? { ...(ref.schema ? { schema: t.schema ?? ref.schema } : {}), name: t.name } : ref;
  const out: DdlRelation[] = [];
  for (const r of relations) {
    const from = findTable(r.from);
    const to = findTable(r.to);
    const fromCols = r.fromColumns.map((c) => findColumn(from, c));
    for (const col of fromCols) if (col) col.fk = true;
    const pkNames = new Set(from?.columns.filter((c) => c.pk).map((c) => c.name.toLowerCase()));
    const fkNames = new Set(r.fromColumns.map((c) => c.toLowerCase()));
    const samePk =
      pkNames.size > 0 &&
      pkNames.size === fkNames.size &&
      [...fkNames].every((n) => pkNames.has(n));
    const single = r.fromColumns.length === 1 ? fromCols[0] : undefined;
    out.push({
      ...r,
      from: canon(r.from, from),
      to: canon(r.to, to),
      oneToOne: samePk || Boolean(single?.unique),
    });
  }

  return { tables, relations: out, skipped };
}

/** Mermaid 식별자 허용 문자로 줄인다(ASCII 영숫자·밑줄). 한글 열 이름은 이 단계에서 빠진다 */
function attrName(name: string, index: number): string {
  const s = name.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  if (!s) return `col${index + 1}`;
  return /^[0-9]/.test(s) ? `c_${s}` : s;
}

/**
 * Mermaid 속성 타입 토큰(ATTRIBUTE_WORD)은 영숫자·`_ - [ ] ( ) . ,`를 허용하고 공백·따옴표는 허용하지 않는다.
 * 그래서 `VARCHAR(255)`, `DECIMAL(10,2)`은 그대로 두고, 공백은 `_`, 따옴표는 뺀다.
 */
const attrType = (type: string) => {
  const s = type
    .replace(/'/g, "")
    .replace(/\s*([,()])\s*/g, "$1")
    .replace(/\s+/g, "_")
    .replace(/[^A-Za-z0-9_()[\],.-]+/g, "_")
    .replace(/^[^A-Za-z_]+/, "")
    .replace(/_+$/, "");
  return s || "type";
};

/** 엔티티 이름은 따옴표로 감싸서 한글·공백을 그대로 둔다. 따옴표는 작은따옴표로 바꾼다 */
const entity = (name: string) => `"${name.replace(/"/g, "'")}"`;

/** ERD 모델을 Mermaid `erDiagram` 글자로 바꾼다 */
export function ddlToMermaid(model: DdlModel): string {
  const bare = new Map<string, Set<string>>();
  for (const t of model.tables) {
    const key = t.name.toLowerCase();
    const schemas = bare.get(key) ?? new Set<string>();
    schemas.add(t.schema?.toLowerCase() ?? "");
    bare.set(key, schemas);
  }
  // 같은 이름이 스키마만 다르면 스키마를 붙인다
  const display = (ref: DdlRef) =>
    ref.schema && (bare.get(ref.name.toLowerCase())?.size ?? 0) > 1
      ? `${ref.schema}.${ref.name}`
      : ref.name;

  const lines = ["erDiagram"];
  for (const t of model.tables) {
    if (t.columns.length === 0) {
      lines.push(`  ${entity(display(t))}`);
      continue;
    }
    lines.push(`  ${entity(display(t))} {`);
    t.columns.forEach((c, i) => {
      const keys = [c.pk ? "PK" : "", c.fk ? "FK" : "", c.unique && !c.pk ? "UK" : ""].filter(
        Boolean,
      );
      const tail = keys.length ? ` ${keys.join(", ")}` : "";
      lines.push(`    ${attrType(c.type)} ${attrName(c.name, i)}${tail}`);
    });
    lines.push("  }");
  }
  for (const r of model.relations) {
    // 참조되는 쪽(1)이 왼쪽, 참조하는 쪽이 오른쪽
    const right = r.oneToOne ? "o|" : "o{";
    const label = r.fromColumns.join(", ").replace(/"/g, "'") || "fk";
    lines.push(`  ${entity(display(r.to))} ||--${right} ${entity(display(r.from))} : "${label}"`);
  }
  return lines.join("\n");
}
