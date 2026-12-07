import "@/styles/globals.css";
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NoteEditor } from "./note-editor";
import type { EmbedHost } from "./embed-node";

/*
 * NoteEditor가 embedHost.frameOrigin을 노드까지 넘기는지 본다 (embeds.md §3.2).
 * 프록시가 frameOrigin을 빠뜨리면 YouTube가 직접 주소로 떨어진다.
 */

const YT_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const FAKE_ORIGIN = "http://127.0.0.1:9";

let root: Root | undefined;
let container: HTMLElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

const wait = (test: () => boolean, ms = 3000) =>
  new Promise<void>((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (test()) return resolve();
      if (Date.now() - started > ms) return reject(new Error("timeout"));
      setTimeout(tick, 30);
    };
    tick();
  });

describe("EDIT-46 · NoteEditor → 임베드 노드의 frameOrigin 전달", () => {
  it("불러온 YouTube 틀은 호스트가 준 틀 주소로 시작한다", async () => {
    const embedHost: EmbedHost = {
      open: () => {},
      copy: () => {},
      frameOrigin: () => Promise.resolve(FAKE_ORIGIN),
    };
    const content = {
      type: "doc",
      content: [
        { type: "embed", attrs: { url: YT_URL, provider: "youtube", title: null, height: null } },
      ],
    };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () =>
      root!.render(
        <TooltipProvider>
          <NoteEditor content={content} embedHost={embedHost} label="본문" />
        </TooltipProvider>,
      ),
    );
    const loadButton = await waitFor(() =>
      [...container!.querySelectorAll("button")].find((b) => b.textContent?.includes("불러오기")),
    );
    await act(async () => loadButton.click());
    await wait(() => container!.querySelector("iframe") !== null);
    const src = container!.querySelector("iframe")!.getAttribute("src") ?? "";
    expect(src.startsWith(FAKE_ORIGIN)).toBe(true);
  });
});

async function waitFor<T>(find: () => T | undefined | null | false, ms = 3000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const found = find();
    if (found) return found;
    if (Date.now() - started > ms) throw new Error("timeout");
    await act(async () => new Promise((r) => setTimeout(r, 30)));
  }
}
