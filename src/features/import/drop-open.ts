// 끌어 놓기로 받은 파일을 노트 안에서 어떻게 열지 정한다 (EDIT-49). 순수 함수만 둔다.
// 파일 읽기 · 변환 · 에디터 삽입은 screens/main/open-dropped.ts와 components/editor/attachment.tsx가 한다.
import type { JSONContent } from "@tiptap/core";
import { AUTO_LANGUAGE, normalizeLanguage } from "@/lib/code-language";

/** 글 파일로 열 수 있는 최대 크기. 이보다 크면 첨부 카드 */
export const MAX_OPEN_TEXT_BYTES = 1024 * 1024;
/** 표(CSV · TSV)는 이 행 수(머리글 포함)까지 표로 만든다. 넘으면 첨부 카드 */
export const MAX_OPEN_TABLE_ROWS = 500;

export type DropDocumentFormat = "markdown" | "text" | "html" | "docx";

/**
 * 파일 종류 판정 결과.
 * - native: 그림 · PDF · 영상 · 소리 — 기존 블록(그림 · PDF · 미디어)이 맡는다
 * - attachment: 열 수 없는 파일(압축 · 실행 파일 · 오피스 등) — 첨부 카드
 * - sniff: 종류를 모르는 파일 — 내용이 글이면 일반 텍스트 코드 블록, 아니면 첨부 카드
 */
export type DropKind =
  | { kind: "native" }
  | { kind: "attachment" }
  | { kind: "sniff" }
  | { kind: "document"; format: DropDocumentFormat }
  | { kind: "code"; language: string }
  | { kind: "table"; delimiter: "," | "\t" }
  | { kind: "notebook" };

export type DropFileInfo = { name: string; type: string };

const NATIVE_EXT = new Set([
  // 그림 (svg 포함: 그림으로 넣는다)
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "heic",
  "heif",
  "bmp",
  "tif",
  "tiff",
  "avif",
  "ico",
  "svg",
  "pdf",
  // 영상 · 소리
  "mp4",
  "mov",
  "m4v",
  "webm",
  "avi",
  "mkv",
  "mpeg",
  "mpg",
  "mp3",
  "m4a",
  "wav",
  "aac",
  "flac",
  "ogg",
  "oga",
  "opus",
  "aiff",
]);

const ATTACHMENT_EXT = new Set([
  "zip",
  "gz",
  "tgz",
  "tar",
  "bz2",
  "xz",
  "7z",
  "rar",
  "dmg",
  "pkg",
  "iso",
  "exe",
  "msi",
  "app",
  "bin",
  "dll",
  "so",
  "dylib",
  "a",
  "o",
  "obj",
  "lib",
  "class",
  "jar",
  "war",
  "pyc",
  "wasm",
  "sqlite",
  "sqlite3",
  "db",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "doc",
  "pages",
  "numbers",
  "key",
  "rtf",
  "psd",
  "ai",
  "sketch",
  "fig",
  "ttf",
  "otf",
  "woff",
  "woff2",
  "eot",
  "epub",
  "mobi",
]);

/** 파일 이름 전체로 정하는 것 (확장자가 없거나 확장자로 알 수 없는 것) */
const NAME_LANGUAGE: Record<string, string> = {
  makefile: "makefile",
  gnumakefile: "makefile",
  dockerfile: "plaintext",
  containerfile: "plaintext",
  gemfile: "ruby",
  rakefile: "ruby",
  podfile: "ruby",
  vagrantfile: "ruby",
  brewfile: "ruby",
  jenkinsfile: "plaintext",
  procfile: "plaintext",
  "cmakelists.txt": "plaintext",
  ".gitignore": "plaintext",
  ".gitattributes": "plaintext",
  ".dockerignore": "plaintext",
  ".npmignore": "plaintext",
  ".gitkeep": "plaintext",
  ".editorconfig": "ini",
  ".npmrc": "ini",
  ".env": "ini",
  ".prettierrc": "json",
  ".eslintrc": "json",
  ".babelrc": "json",
  ".stylelintrc": "json",
  ".swcrc": "json",
  ".bashrc": "bash",
  ".zshrc": "bash",
  ".bash_profile": "bash",
  ".profile": "bash",
  ".zprofile": "bash",
  ".zshenv": "bash",
  // Linux
  pkgbuild: "bash",
  ".bash_logout": "bash",
  ".xinitrc": "bash",
  ".xprofile": "bash",
  ".inputrc": "plaintext",
  ".vimrc": "plaintext",
  ".gitconfig": "ini",
  ".gitmodules": "ini",
};

/** 확장자 → 코드 블록 언어. lowlight `common`에 없는 언어는 가까운 것이나 일반 텍스트로 둔다 */
const CODE_BY_EXT: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "json",
  json5: "json",
  geojson: "json",
  webmanifest: "json",
  jsonl: "json",
  ndjson: "json",
  py: "python",
  pyi: "python",
  pyw: "python",
  rb: "ruby",
  rake: "ruby",
  gemspec: "ruby",
  go: "go",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  cs: "csharp",
  m: "objectivec",
  mm: "objectivec",
  ino: "arduino",
  vb: "vbnet",
  php: "php",
  pl: "perl",
  pm: "perl",
  lua: "lua",
  r: "r",
  sql: "sql",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  ksh: "bash",
  graphql: "graphql",
  gql: "graphql",
  graphqls: "graphql",
  xml: "xml",
  xsd: "xml",
  xsl: "xml",
  xslt: "xml",
  plist: "xml",
  xaml: "xml",
  csproj: "xml",
  vue: "xml",
  svelte: "xml",
  astro: "xml",
  css: "css",
  scss: "scss",
  less: "less",
  yaml: "yaml",
  yml: "yaml",
  toml: "ini",
  ini: "ini",
  cfg: "ini",
  conf: "ini",
  properties: "ini",
  env: "ini",
  diff: "diff",
  patch: "diff",
  mk: "makefile",
  wat: "wasm",
  mmd: "mermaid",
  mermaid: "mermaid",
  // lowlight에 없는 언어: 일반 텍스트로 연다 (글 그대로 보존)
  dart: "plaintext",
  scala: "plaintext",
  sc: "plaintext",
  ex: "plaintext",
  exs: "plaintext",
  erl: "plaintext",
  hrl: "plaintext",
  hs: "plaintext",
  clj: "plaintext",
  cljs: "plaintext",
  elm: "plaintext",
  nim: "plaintext",
  zig: "plaintext",
  fs: "plaintext",
  fsx: "plaintext",
  fsi: "plaintext",
  jl: "plaintext",
  ml: "plaintext",
  lisp: "plaintext",
  scm: "plaintext",
  rkt: "plaintext",
  tcl: "plaintext",
  vim: "plaintext",
  sol: "plaintext",
  coffee: "plaintext",
  fish: "plaintext",
  ps1: "plaintext",
  psd1: "plaintext",
  vbs: "plaintext",
  // Windows · .NET 프로젝트 파일
  sln: "plaintext",
  vcxproj: "xml",
  props: "xml",
  targets: "xml",
  nuspec: "xml",
  resx: "xml",
  manifest: "xml",
  reg: "ini",
  inf: "ini",
  // Linux · systemd · 패키징
  desktop: "ini",
  service: "ini",
  timer: "ini",
  socket: "ini",
  mount: "ini",
  rules: "plaintext",
  spec: "plaintext",
  ebuild: "bash",
  psm1: "plaintext",
  bat: "plaintext",
  cmd: "plaintext",
  sass: "plaintext",
  styl: "plaintext",
  cmake: "plaintext",
  tf: "plaintext",
  tfvars: "plaintext",
  hcl: "plaintext",
  gradle: "plaintext",
  groovy: "plaintext",
  proto: "plaintext",
  prisma: "plaintext",
  rego: "plaintext",
  http: "plaintext",
  erb: "plaintext",
  haml: "plaintext",
  pug: "plaintext",
  jade: "plaintext",
  ejs: "plaintext",
  hbs: "plaintext",
  handlebars: "plaintext",
  asm: "plaintext",
  s: "plaintext",
  dot: "plaintext",
  gv: "plaintext",
  lock: "plaintext",
  tex: "plaintext",
  sty: "plaintext",
  cls: "plaintext",
  bib: "plaintext",
  rst: "plaintext",
  adoc: "plaintext",
  asciidoc: "plaintext",
  org: "plaintext",
  log: "plaintext",
};

const DOCUMENT_BY_EXT: Record<string, DropDocumentFormat> = {
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  txt: "text",
  text: "text",
  html: "html",
  htm: "html",
  xhtml: "html",
  docx: "docx",
};

const MIME_KIND: Record<string, DropKind> = {
  "text/markdown": { kind: "document", format: "markdown" },
  "text/html": { kind: "document", format: "html" },
  "application/xhtml+xml": { kind: "document", format: "html" },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": {
    kind: "document",
    format: "docx",
  },
  "text/csv": { kind: "table", delimiter: "," },
  "text/tab-separated-values": { kind: "table", delimiter: "\t" },
  "application/json": { kind: "code", language: "json" },
  "application/x-yaml": { kind: "code", language: "yaml" },
  "text/yaml": { kind: "code", language: "yaml" },
  "application/xml": { kind: "code", language: "xml" },
  "text/xml": { kind: "code", language: "xml" },
  "text/css": { kind: "code", language: "css" },
  "text/javascript": { kind: "code", language: "javascript" },
  "application/javascript": { kind: "code", language: "javascript" },
  "application/x-sh": { kind: "code", language: "bash" },
  "application/x-ipynb+json": { kind: "notebook" },
  // Linux shared-mime-info (확장자를 모를 때만 쓴다)
  "application/x-shellscript": { kind: "code", language: "bash" },
  "application/x-perl": { kind: "code", language: "perl" },
  "application/x-ruby": { kind: "code", language: "ruby" },
  "application/x-php": { kind: "code", language: "php" },
  "application/sql": { kind: "code", language: "sql" },
  "application/toml": { kind: "code", language: "ini" },
  "application/x-desktop": { kind: "code", language: "ini" },
};

/** 코드 블록 언어 이름을 에디터가 아는 이름으로 맞춘다. 모르면 일반 텍스트 */
export function editorLanguage(name: string): string {
  const language = normalizeLanguage(name);
  return language === AUTO_LANGUAGE ? "plaintext" : language;
}

function extensionOf(lowerName: string): string | undefined {
  const dot = lowerName.lastIndexOf(".");
  return dot > 0 && dot < lowerName.length - 1 ? lowerName.slice(dot + 1) : undefined;
}

/** 파일 이름·형식으로 여는 방법을 정한다. 내용은 보지 않는다(sniff는 호출하는 쪽이 본다) */
export function classifyDroppedFile(file: DropFileInfo): DropKind {
  const lower = file.name.trim().toLowerCase();
  const type = (file.type || "").toLowerCase();
  const ext = extensionOf(lower);
  // 확장자를 MIME보다 먼저 본다. Windows 레지스트리와 Linux shared-mime-info는 `.ts`·`.mts`를
  // MPEG-TS 영상(video/mp2t 등)으로, Excel이 깔린 Windows는 `.csv`를 application/vnd.ms-excel로 알려 준다
  if (ext && NATIVE_EXT.has(ext)) return { kind: "native" };
  if (ext && ATTACHMENT_EXT.has(ext)) return { kind: "attachment" };
  if (lower.startsWith(".env.")) return { kind: "code", language: "ini" };
  const named = NAME_LANGUAGE[lower];
  if (named) return { kind: "code", language: editorLanguage(named) };
  if (ext) {
    const document = DOCUMENT_BY_EXT[ext];
    if (document) return { kind: "document", format: document };
    if (ext === "csv") return { kind: "table", delimiter: "," };
    if (ext === "tsv") return { kind: "table", delimiter: "\t" };
    if (ext === "ipynb") return { kind: "notebook" };
    const code = CODE_BY_EXT[ext];
    if (code) return { kind: "code", language: editorLanguage(code) };
  }
  if (
    type.startsWith("image/") ||
    type.startsWith("video/") ||
    type.startsWith("audio/") ||
    type === "application/pdf"
  )
    return { kind: "native" };
  const byMime = MIME_KIND[type];
  if (byMime) return byMime;
  // 알 수 없는 파일은 내용을 보고 정한다. macOS·WebView2는 빈 MIME을, Linux(WebKitGTK)는
  // application/octet-stream이나 application/x-*(셸 스크립트 등)를 준다. 바이너리는 sniff에서 걸러진다
  if (
    type === "" ||
    type.startsWith("text/") ||
    type === "application/octet-stream" ||
    type.startsWith("application/x-")
  )
    return { kind: "sniff" };
  return { kind: "attachment" };
}

/** 확장자 없는 스크립트의 첫 줄 `#!` → 코드 블록 언어 (Linux·macOS 실행 파일) */
export function shebangLanguage(text: string): string | undefined {
  const first = /^#!\s*(\S+)(?:\s+(\S+))?/.exec(text);
  if (!first) return undefined;
  const program = (first[1]?.endsWith("/env") ? first[2] : first[1]) ?? "";
  const name = program.slice(program.lastIndexOf("/") + 1).replace(/[\d.]+$/, "");
  const byName: Record<string, string> = {
    sh: "bash",
    bash: "bash",
    zsh: "bash",
    dash: "bash",
    ksh: "bash",
    fish: "shell",
    python: "python",
    node: "javascript",
    deno: "typescript",
    bun: "typescript",
    ruby: "ruby",
    perl: "perl",
    php: "php",
    lua: "lua",
    rscript: "r",
    pwsh: "plaintext",
  };
  const language = byName[name.toLowerCase()];
  return language ? editorLanguage(language) : undefined;
}

/**
 * 바이트 → 글. 너무 크거나 글이 아니면 null (첨부 카드로 둔다). BOM은 뗀다.
 * - UTF-8 (BOM 있음·없음)
 * - UTF-16 LE·BE — BOM이 있을 때만 (Windows 메모장 「유니코드」, PowerShell 5 `>` 출력)
 * - CP949(EUC-KR 확장) — UTF-8이 아니고 한글 음절이 있을 때만 (한국어 Windows의 메모장 ANSI, Excel CSV)
 * 그 밖에 NUL 바이트가 있으면 바이너리로 본다.
 */
export function decodeText(bytes: Uint8Array): string | null {
  if (bytes.byteLength > MAX_OPEN_TEXT_BYTES) return null;
  const utf16 =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : undefined;
  if (utf16) {
    if (bytes.byteLength % 2 !== 0) return null;
    const text = strictDecode(utf16, bytes.subarray(2));
    return text !== null && !text.includes("\0") ? text : null;
  }
  if (bytes.includes(0)) return null;
  const utf8 = strictDecode("utf-8", bytes);
  if (utf8 !== null) return utf8.charCodeAt(0) === 0xfeff ? utf8.slice(1) : utf8;
  const korean = strictDecode("euc-kr", bytes);
  return korean !== null && /[\uac00-\ud7a3]/.test(korean) ? korean : null;
}

function strictDecode(label: string, bytes: Uint8Array): string | null {
  try {
    return new TextDecoder(label, { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** RFC 4180 방식으로 구분자 글을 행 · 칸으로 나눈다. 큰따옴표 안의 구분자 · 줄바꿈, "" 이스케이프를 지원한다. 빈 줄은 건너뛴다 */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        field += ch;
        i += 1;
      }
      continue;
    }
    // 필드 맨 앞(앞 공백·탭 뒤 포함)의 큰따옴표는 인용을 연다. 공백은 인용 필드의 일부가 아니다
    if (ch === '"' && /^[ \t]*$/.test(field)) {
      inQuotes = true;
      field = "";
      i += 1;
      continue;
    }
    if (ch === delimiter) {
      row.push(field);
      field = "";
      i += 1;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

function tableCell(text: string, header: boolean): JSONContent {
  const clean = text.replace(/\r\n|\r|\n/g, " ");
  return {
    type: header ? "tableHeader" : "tableCell",
    content: [
      clean
        ? { type: "paragraph", content: [{ type: "text", text: clean }] }
        : { type: "paragraph" },
    ],
  };
}

/** 행 · 칸 → 표 블록. 첫 행은 머리글. 행이 없거나 MAX_OPEN_TABLE_ROWS를 넘으면 null */
export function delimitedTableNode(rows: string[][]): JSONContent | null {
  if (rows.length === 0 || rows.length > MAX_OPEN_TABLE_ROWS) return null;
  const width = Math.max(...rows.map((r) => r.length));
  return {
    type: "table",
    content: rows.map((row, r) => ({
      type: "tableRow",
      content: Array.from({ length: width }, (_, c) => tableCell(row[c] ?? "", r === 0)),
    })),
  };
}

/** 코드 블록. 끝의 줄바꿈 하나는 뗀다. 빈 코드는 내용 없이 만든다 */
export function codeBlockNode(language: string, code: string): JSONContent {
  const normalized = code.replace(/\r\n?/g, "\n");
  const text = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return {
    type: "codeBlock",
    attrs: { language: editorLanguage(language) },
    ...(text ? { content: [{ type: "text", text }] } : {}),
  };
}

export type NotebookCell =
  { kind: "markdown"; source: string } | { kind: "code"; source: string; language: string };

type NotebookJson = {
  cells?: unknown;
  metadata?: { language_info?: { name?: unknown }; kernelspec?: { language?: unknown } };
};

/**
 * Jupyter(.ipynb) → 셀 목록. markdown 셀은 글로, code 셀은 코드 블록으로 쓴다 (출력은 버린다).
 * 언어는 노트북 메타데이터(language_info → kernelspec)를 따르고 없으면 Python. 형식이 맞지 않으면 null
 */
export function notebookCells(json: string): NotebookCell[] | null {
  let nb: NotebookJson;
  try {
    nb = JSON.parse(json) as NotebookJson;
  } catch {
    return null;
  }
  if (!nb || typeof nb !== "object" || !Array.isArray(nb.cells)) return null;
  const meta = nb.metadata;
  const named = meta?.language_info?.name ?? meta?.kernelspec?.language;
  const language = editorLanguage(typeof named === "string" ? named : "python");
  const cells: NotebookCell[] = [];
  for (const raw of nb.cells as Array<{ cell_type?: unknown; source?: unknown }>) {
    const source = Array.isArray(raw?.source)
      ? raw.source.map(String).join("")
      : typeof raw?.source === "string"
        ? raw.source
        : "";
    if (!source.trim()) continue;
    if (raw.cell_type === "markdown") cells.push({ kind: "markdown", source });
    else if (raw.cell_type === "code") cells.push({ kind: "code", source, language });
    else if (raw.cell_type === "raw") cells.push({ kind: "code", source, language: "plaintext" });
  }
  return cells;
}
