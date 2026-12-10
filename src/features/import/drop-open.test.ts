import { describe, expect, it } from "vitest";
import {
  MAX_OPEN_TABLE_ROWS,
  MAX_OPEN_TEXT_BYTES,
  classifyDroppedFile,
  codeBlockNode,
  decodeText,
  delimitedTableNode,
  editorLanguage,
  notebookCells,
  parseDelimited,
  shebangLanguage,
} from "./drop-open";

const file = (name: string, type = "") => classifyDroppedFile({ name, type });

describe("classifyDroppedFile", () => {
  it("leaves images, PDFs, video and audio to the existing blocks", () => {
    for (const name of ["a.png", "a.JPG", "logo.svg", "doc.pdf", "clip.mp4", "song.m4a"])
      expect(file(name)).toEqual({ kind: "native" });
    expect(file("photo", "image/heic")).toEqual({ kind: "native" });
  });

  it("keeps archives, executables and office files as attachments", () => {
    for (const name of ["a.zip", "setup.exe", "sheet.xlsx", "old.doc", "memo.rtf", "x.wasm"])
      expect(file(name)).toEqual({ kind: "attachment" });
    expect(file("data.bin", "application/octet-stream")).toEqual({ kind: "attachment" });
  });

  it("opens documents by extension", () => {
    expect(file("note.md")).toEqual({ kind: "document", format: "markdown" });
    expect(file("note.MDX")).toEqual({ kind: "document", format: "markdown" });
    expect(file("note.txt")).toEqual({ kind: "document", format: "text" });
    expect(file("page.htm")).toEqual({ kind: "document", format: "html" });
    expect(file("a.docx")).toEqual({ kind: "document", format: "docx" });
  });

  it("opens tables and notebooks", () => {
    expect(file("data.csv")).toEqual({ kind: "table", delimiter: "," });
    expect(file("data.tsv")).toEqual({ kind: "table", delimiter: "\t" });
    expect(file("analysis.ipynb")).toEqual({ kind: "notebook" });
  });

  it("maps code and config files to a language", () => {
    expect(file("main.ts")).toEqual({ kind: "code", language: "typescript" });
    expect(file("app.PY")).toEqual({ kind: "code", language: "python" });
    expect(file("config.toml")).toEqual({ kind: "code", language: "ini" });
    expect(file("ci.yml")).toEqual({ kind: "code", language: "yaml" });
    expect(file("query.sql")).toEqual({ kind: "code", language: "sql" });
  });

  it("recognises files by name when they have no extension", () => {
    expect(file("Makefile")).toEqual({ kind: "code", language: "makefile" });
    expect(file("Dockerfile")).toEqual({ kind: "code", language: "plaintext" });
    expect(file(".gitignore")).toEqual({ kind: "code", language: "plaintext" });
    expect(file(".env.local")).toEqual({ kind: "code", language: "ini" });
  });

  it("uses MIME type when the extension is unknown", () => {
    expect(file("export", "text/csv")).toEqual({ kind: "table", delimiter: "," });
    expect(file("feed", "application/json")).toEqual({ kind: "code", language: "json" });
  });

  it("sniffs unknown text-like files", () => {
    expect(file("LICENSE")).toEqual({ kind: "sniff" });
    expect(file("notes.zzz", "text/plain")).toEqual({ kind: "sniff" });
  });
});

describe("language mapping", () => {
  it("only emits names the editor's code block knows", () => {
    const exts = [
      "ts",
      "tsx",
      "js",
      "jsx",
      "mjs",
      "json",
      "jsonc",
      "py",
      "rb",
      "go",
      "rs",
      "java",
      "kt",
      "swift",
      "c",
      "h",
      "cpp",
      "hpp",
      "cs",
      "m",
      "php",
      "scala",
      "dart",
      "lua",
      "r",
      "pl",
      "sh",
      "zsh",
      "fish",
      "ps1",
      "bat",
      "sql",
      "yaml",
      "toml",
      "ini",
      "env",
      "xml",
      "vue",
      "css",
      "scss",
      "sass",
      "less",
      "graphql",
      "proto",
      "tf",
      "gradle",
      "diff",
      "patch",
      "mk",
      "ino",
      "vb",
      "wat",
      "mmd",
      "ex",
      "hs",
      "clj",
      "zig",
      "tex",
      "bib",
      "rst",
      "adoc",
      "org",
      "log",
    ];
    for (const ext of exts) {
      const result = file(`x.${ext}`);
      expect(result.kind, ext).toBe("code");
      if (result.kind === "code")
        expect(editorLanguage(result.language), ext).toBe(result.language);
    }
  });

  it("falls back to plaintext for unknown names", () => {
    expect(editorLanguage("not-a-language")).toBe("plaintext");
    expect(editorLanguage("")).toBe("plaintext");
    expect(editorLanguage("ts")).toBe("typescript");
  });
});

describe("decodeText", () => {
  it("decodes UTF-8 and strips a BOM", () => {
    expect(decodeText(new TextEncoder().encode("﻿hello 한글"))).toBe("hello 한글");
  });

  it("rejects binary (NUL) and non-UTF-8 bytes", () => {
    expect(decodeText(new Uint8Array([104, 0, 105]))).toBeNull();
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x41]))).toBeNull();
  });

  it("rejects text over the size cap", () => {
    expect(decodeText(new Uint8Array(MAX_OPEN_TEXT_BYTES + 1).fill(97))).toBeNull();
  });
});

describe("parseDelimited", () => {
  it("handles quoted fields, escaped quotes, embedded newlines and CRLF", () => {
    const rows = parseDelimited('a,"b,c","say ""hi"""\r\n1,"two\nlines",3\r\n', ",");
    expect(rows).toEqual([
      ["a", "b,c", 'say "hi"'],
      ["1", "two\nlines", "3"],
    ]);
  });

  it("skips blank lines and keeps a last row without a newline", () => {
    expect(parseDelimited("x,y\n\n1,2", ",")).toEqual([
      ["x", "y"],
      ["1", "2"],
    ]);
  });

  it("splits on tabs for TSV", () => {
    expect(parseDelimited("a\tb\n1\t2\n", "\t")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("treats a quote after leading spaces as the start of a quoted field", () => {
    expect(parseDelimited('a, "b,c", "d"\n', ",")).toEqual([["a", "b,c", "d"]]);
    expect(parseDelimited('x,\t"y,z"\n', ",")).toEqual([["x", "y,z"]]);
  });

  it("keeps a quote in the middle of an unquoted field as a literal", () => {
    expect(parseDelimited('5" 화면,b\n', ",")).toEqual([['5" 화면', "b"]]);
  });
});

describe("delimitedTableNode", () => {
  it("makes the first row a header and pads short rows", () => {
    const table = delimitedTableNode([["h1", "h2"], ["only"]]);
    expect(table?.type).toBe("table");
    const [head, body] = table!.content!;
    expect(head!.content!.every((c) => c.type === "tableHeader")).toBe(true);
    expect(body!.content!.map((c) => c.type)).toEqual(["tableCell", "tableCell"]);
    expect(body!.content![1]!.content![0]!.type).toBe("paragraph");
    expect(body!.content![1]!.content![0]!.content).toBeUndefined();
  });

  it("returns null past the row cap, and for no rows", () => {
    expect(delimitedTableNode([])).toBeNull();
    const rows = Array.from({ length: MAX_OPEN_TABLE_ROWS + 1 }, (_, i) => [String(i)]);
    expect(delimitedTableNode(rows)).toBeNull();
    expect(delimitedTableNode(rows.slice(0, MAX_OPEN_TABLE_ROWS))).not.toBeNull();
  });
});

describe("codeBlockNode", () => {
  it("drops one trailing newline and normalises line endings", () => {
    const node = codeBlockNode("ts", "const a = 1;\r\nconst b = 2;\n");
    expect(node.attrs).toEqual({ language: "typescript" });
    expect(node.content).toEqual([{ type: "text", text: "const a = 1;\nconst b = 2;" }]);
  });

  it("creates an empty block without content", () => {
    expect(codeBlockNode("plaintext", "").content).toBeUndefined();
  });
});

describe("notebookCells", () => {
  it("keeps markdown and code cells, skipping empty ones and outputs", () => {
    const nb = JSON.stringify({
      metadata: { kernelspec: { language: "python" } },
      cells: [
        { cell_type: "markdown", source: ["# Title\n", "text"] },
        { cell_type: "code", source: "print(1)", outputs: [{ text: "1" }] },
        { cell_type: "code", source: "   " },
      ],
    });
    expect(notebookCells(nb)).toEqual([
      { kind: "markdown", source: "# Title\ntext" },
      { kind: "code", source: "print(1)", language: "python" },
    ]);
  });

  it("uses language_info when present and defaults to Python", () => {
    const withInfo = JSON.stringify({
      metadata: { language_info: { name: "javascript" } },
      cells: [{ cell_type: "code", source: "1" }],
    });
    expect(notebookCells(withInfo)).toEqual([
      { kind: "code", source: "1", language: "javascript" },
    ]);
    const plain = JSON.stringify({ cells: [{ cell_type: "code", source: "1" }] });
    expect(notebookCells(plain)).toEqual([{ kind: "code", source: "1", language: "python" }]);
  });

  it("returns null for invalid notebooks", () => {
    expect(notebookCells("not json")).toBeNull();
    expect(notebookCells(JSON.stringify({ nbformat: 4 }))).toBeNull();
  });
});

describe("Windows · Linux file drops", () => {
  it("trusts the extension over OS MIME guesses (.ts is not MPEG-TS video)", () => {
    // Linux shared-mime-info · Chromium
    expect(file("main.ts", "video/mp2t")).toEqual({ kind: "code", language: "typescript" });
    // Windows registry
    expect(file("main.ts", "video/vnd.dlna.mpeg-tts")).toEqual({
      kind: "code",
      language: "typescript",
    });
    expect(file("mod.mts", "video/mp2t")).toEqual({ kind: "code", language: "typescript" });
    // Excel이 깔린 Windows
    expect(file("data.csv", "application/vnd.ms-excel")).toEqual({
      kind: "table",
      delimiter: ",",
    });
    // 진짜 영상은 그대로
    expect(file("clip.m2ts", "video/mp2t")).toEqual({ kind: "native" });
  });

  it("matches Windows upper-case names and extensions", () => {
    expect(file("README.MD")).toEqual({ kind: "document", format: "markdown" });
    expect(file("MAKEFILE")).toEqual({ kind: "code", language: "makefile" });
    expect(file("Setup.PS1")).toEqual({ kind: "code", language: "plaintext" });
  });

  it("opens Windows and Linux config files as code", () => {
    expect(file("App.csproj", "")).toEqual({ kind: "code", language: "xml" });
    expect(file("settings.reg", "")).toEqual({ kind: "code", language: "ini" });
    expect(file("nginx.service", "")).toEqual({ kind: "code", language: "ini" });
    expect(file("app.desktop", "application/x-desktop")).toEqual({ kind: "code", language: "ini" });
    expect(file("PKGBUILD")).toEqual({ kind: "code", language: "bash" });
  });

  it("sniffs extension-less files that Linux labels octet-stream or x-*", () => {
    expect(file("configure", "application/octet-stream")).toEqual({ kind: "sniff" });
    expect(file("run", "application/x-shellscript")).toEqual({ kind: "code", language: "bash" });
    expect(file("notes", "application/x-unknown")).toEqual({ kind: "sniff" });
    expect(file("archive.bin", "application/vnd.ms-cab-compressed")).toEqual({
      kind: "attachment",
    });
  });

  it("reads the shebang of extension-less scripts", () => {
    expect(shebangLanguage("#!/bin/sh\necho hi")).toBe("bash");
    expect(shebangLanguage("#!/usr/bin/env python3\nprint(1)")).toBe("python");
    expect(shebangLanguage("#!/usr/bin/env node\n")).toBe("javascript");
    expect(shebangLanguage("echo hi")).toBeUndefined();
  });

  it("decodes UTF-16 with a BOM (Windows Notepad, PowerShell 5 redirection)", () => {
    const le = new Uint8Array([0xff, 0xfe, 0x68, 0, 0x69, 0, 0x5c, 0xd5]);
    expect(decodeText(le)).toBe("hi한");
    const be = new Uint8Array([0xfe, 0xff, 0, 0x68, 0xd5, 0x5c]);
    expect(decodeText(be)).toBe("h한");
  });

  it("decodes CP949 Korean text (Korean Windows ANSI, Excel CSV)", () => {
    // "이름,나이\r\n홍길동,30" in CP949
    const cp949 = new Uint8Array([
      0xc0, 0xcc, 0xb8, 0xa7, 0x2c, 0xb3, 0xaa, 0xc0, 0xcc, 0x0d, 0x0a, 0xc8, 0xab, 0xb1, 0xe6,
      0xb5, 0xbf, 0x2c, 0x33, 0x30,
    ]);
    expect(decodeText(cp949)).toBe("이름,나이\r\n홍길동,30");
    expect(parseDelimited(decodeText(cp949) ?? "", ",")).toEqual([
      ["이름", "나이"],
      ["홍길동", "30"],
    ]);
  });

  it("still rejects binaries and non-Korean legacy bytes", () => {
    expect(decodeText(new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03]))).toBeNull(); // PE(exe)
    expect(decodeText(new Uint8Array([0xe9, 0x74, 0xe9]))).toBeNull(); // latin-1 "été"
  });

  it("keeps CRLF out of code blocks", () => {
    expect(codeBlockNode("bash", "a\r\nb\r\n").content?.[0]?.text).toBe("a\nb");
  });
});
