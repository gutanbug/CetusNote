import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// 개발 실행(`pnpm app`)은 tauri.dev.conf.json을 기본 설정 위에 병합한다. 식별자가 같으면
// 개발 빌드와 설치된 릴리스 앱이 ~/Library/Application Support/<식별자>와 웹뷰 데이터를 함께 쓴다 (SYS-13).
const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src-tauri");
const read = (name) => JSON.parse(readFileSync(join(SRC, name), "utf8"));

describe("Tauri 설정 식별자 (SYS-13)", () => {
  const release = read("tauri.conf.json").identifier;
  const dev = read("tauri.dev.conf.json").identifier ?? release;

  it("릴리스 식별자는 바뀌지 않는다 (설치된 사용자의 설정·권한을 지키려고)", () => {
    expect(release).toBe("dev.cetusnote.app");
  });

  it("개발 실행은 릴리스와 다른 식별자로 데이터를 따로 쓴다", () => {
    expect(dev).not.toBe(release);
    expect(dev.startsWith(`${release}.`)).toBe(true);
  });

  it("개발 실행 이름은 (Dev)를 붙인다", () => {
    expect(read("tauri.dev.conf.json").productName).toMatch(/\(Dev\)$/);
  });
});

// 웹 임베드 (EDIT-46, ADR-033): frame-src만 넓히고, 임베드된 페이지가 Tauri IPC를 얻지 못하게 막는다
// frame-src의 http://127.0.0.1:*는 YouTube 틀 페이지(embed_frame.rs, 루프백)용이다
describe("웹 임베드 CSP (EDIT-46, ADR-033)", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const conf = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
  const capDir = join(root, "src-tauri/capabilities");
  const capFiles = readdirSync(capDir).filter((f) => f.endsWith(".json"));

  for (const key of ["csp", "devCsp"]) {
    it(`${key}: frame-src는 정확히 blob: https: http://127.0.0.1:*`, () => {
      expect(conf.app.security[key]["frame-src"]).toBe("blob: https: http://127.0.0.1:*");
    });

    it(`${key}: script-src·connect-src에 https:가 없다`, () => {
      expect(conf.app.security[key]["script-src"]).not.toMatch(/https:/);
      expect(conf.app.security[key]["connect-src"]).not.toMatch(/https:/);
    });
  }

  it("릴리스 script-src · connect-src는 기존 값 그대로다", () => {
    expect(conf.app.security.csp["script-src"]).toBe("'self'");
    expect(conf.app.security.csp["connect-src"]).toBe(
      "'self' ipc: http://ipc.localhost asset: http://asset.localhost",
    );
  });

  it("권한 파일 어디에도 remote 키가 없다 (임베드 페이지에 IPC를 열지 않는다)", () => {
    expect(capFiles.length).toBeGreaterThan(0);
    for (const file of capFiles) {
      const cap = JSON.parse(readFileSync(join(capDir, file), "utf8"));
      expect(cap, file).not.toHaveProperty("remote");
    }
  });
});
