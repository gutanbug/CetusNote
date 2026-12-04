import { describe, expect, it, vi } from "vitest";
import { createLinkLoader, stateFromOutcome, type LinkFetchOutcome } from "./link-loader";
import { linkToMarkdown, normalizeSnapshot, parseSnapshotAttr } from "./snapshot";
import type { LinkSnapshot } from "./types";

const jira: LinkSnapshot = {
  provider: "jira",
  key: "PROJ-1",
  summary: "로그인 실패",
};

/** 응답을 손으로 풀 수 있는 fetch */
function deferredFetch() {
  const calls: string[] = [];
  const resolvers: Array<(v: LinkFetchOutcome) => void> = [];
  const fetch = vi.fn(
    (url: string) =>
      new Promise<LinkFetchOutcome>((resolve) => {
        calls.push(url);
        resolvers.push(resolve);
      }),
  );
  return { fetch, calls, resolve: (i: number, v: LinkFetchOutcome) => resolvers[i](v) };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("stateFromOutcome (§4 표)", () => {
  it.each([
    [{ ok: true, snapshot: jira } as LinkFetchOutcome, false, "resolved"],
    [{ ok: false, reason: "unauthorized" } as LinkFetchOutcome, true, "unauthorized"],
    [{ ok: false, reason: "forbidden" } as LinkFetchOutcome, false, "forbidden"],
    [{ ok: false, reason: "notFound" } as LinkFetchOutcome, true, "notFound"],
    [{ ok: false, reason: "network" } as LinkFetchOutcome, true, "stale"],
    [{ ok: false, reason: "network" } as LinkFetchOutcome, false, "error"],
    [{ ok: false, reason: "rateLimited" } as LinkFetchOutcome, false, "error"],
    [{ ok: false, reason: "rateLimited" } as LinkFetchOutcome, true, "stale"],
  ])("%j with snapshot=%s → %s", (outcome, has, state) => {
    expect(stateFromOutcome(outcome, has)).toBe(state);
  });
});

describe("createLinkLoader", () => {
  it("merges concurrent requests for the same URL into one fetch", async () => {
    const f = deferredFetch();
    const loader = createLinkLoader({ fetch: f.fetch, onSnapshot: vi.fn() });
    loader.request("https://acme.atlassian.net/browse/PROJ-1");
    loader.request("https://acme.atlassian.net/browse/PROJ-1");
    loader.request("https://acme.atlassian.net/browse/PROJ-1", { force: true });
    expect(f.fetch).toHaveBeenCalledTimes(1);
    f.resolve(0, { ok: true, snapshot: jira });
    await flush();
    expect(loader.get("https://acme.atlassian.net/browse/PROJ-1")?.state).toBe("resolved");
  });

  it("skips a non-forced request for a URL it already has an entry for", async () => {
    const f = deferredFetch();
    const loader = createLinkLoader({ fetch: f.fetch, onSnapshot: vi.fn() });
    loader.request("https://a.test/x");
    f.resolve(0, { ok: true, snapshot: jira });
    await flush();
    loader.request("https://a.test/x");
    expect(f.fetch).toHaveBeenCalledTimes(1);
    loader.request("https://a.test/x", { force: true });
    expect(f.fetch).toHaveBeenCalledTimes(2);
  });

  it("caps concurrent fetches at 4 and starts the next when one settles", async () => {
    const f = deferredFetch();
    const loader = createLinkLoader({ fetch: f.fetch, onSnapshot: vi.fn() });
    for (let i = 0; i < 6; i++) loader.request(`https://a.test/${i}`);
    expect(f.fetch).toHaveBeenCalledTimes(4);
    expect(loader.pendingCount).toBe(2);
    f.resolve(0, { ok: true, snapshot: jira });
    await flush();
    expect(f.fetch).toHaveBeenCalledTimes(5);
  });

  it("reports refreshing while in flight and stores the snapshot with fetchedAt", async () => {
    const f = deferredFetch();
    const onSnapshot = vi.fn();
    const loader = createLinkLoader({
      fetch: f.fetch,
      onSnapshot,
      now: () => Date.parse("2026-12-04T00:00:00.000Z"),
    });
    const seen: boolean[] = [];
    loader.subscribe(() => seen.push(loader.get("https://a.test/y")?.refreshing ?? false));
    loader.request("https://a.test/y");
    expect(loader.get("https://a.test/y")).toEqual({ state: "loading", refreshing: true });
    f.resolve(0, { ok: true, snapshot: jira });
    await flush();
    expect(onSnapshot).toHaveBeenCalledWith("https://a.test/y", jira, "2026-12-04T00:00:00.000Z");
    expect(loader.get("https://a.test/y")).toEqual({ state: "resolved", refreshing: false });
    expect(seen[seen.length - 1]).toBe(false);
  });

  it("keeps the snapshot-backed state as stale when a refresh fails offline", async () => {
    const f = deferredFetch();
    const loader = createLinkLoader({
      fetch: f.fetch,
      onSnapshot: vi.fn(),
      knownSnapshot: () => jira,
    });
    loader.request("https://a.test/z", { force: true });
    f.resolve(0, { ok: false, reason: "network" });
    await flush();
    expect(loader.get("https://a.test/z")?.state).toBe("stale");
  });

  it("waits Retry-After seconds on 429 and retries once", async () => {
    const outcomes: LinkFetchOutcome[] = [
      { ok: false, reason: "rateLimited", retryAfter: 3 },
      { ok: true, snapshot: jira },
    ];
    const fetch = vi.fn(async () => outcomes.shift()!);
    const sleep = vi.fn(async () => {});
    const onSnapshot = vi.fn();
    const loader = createLinkLoader({ fetch, sleep, onSnapshot });
    loader.request("https://a.test/r");
    await flush();
    await flush();
    expect(sleep).toHaveBeenCalledWith(3000);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(loader.get("https://a.test/r")?.state).toBe("resolved");
  });

  it("treats a thrown fetch as a network failure", async () => {
    const loader = createLinkLoader({
      fetch: async () => {
        throw new Error("boom");
      },
      onSnapshot: vi.fn(),
    });
    loader.request("https://a.test/t");
    await flush();
    expect(loader.get("https://a.test/t")).toEqual({ state: "error", refreshing: false });
  });

  it("unsubscribes listeners", () => {
    const loader = createLinkLoader({
      fetch: async () => ({ ok: false, reason: "invalid" }),
      onSnapshot: vi.fn(),
    });
    const listener = vi.fn();
    const off = loader.subscribe(listener);
    off();
    loader.request("https://a.test/u");
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("snapshot helpers", () => {
  it("drops broken snapshots but keeps the caller's url", () => {
    expect(parseSnapshotAttr("{not json")).toBeNull();
    expect(parseSnapshotAttr(JSON.stringify({ provider: "jira" }))).toBeNull();
    expect(parseSnapshotAttr(JSON.stringify({ provider: "nope", title: "x" }))).toBeNull();
    expect(parseSnapshotAttr(JSON.stringify(jira))).toEqual(jira);
    expect(
      normalizeSnapshot({ provider: "github", repo: "a/b", title: "t", number: 7 }),
    ).not.toBeNull();
  });

  it("serializes to markdown per §7", () => {
    expect(linkToMarkdown("https://x.test/1", jira)).toBe("[PROJ-1 로그인 실패](https://x.test/1)");
    expect(linkToMarkdown("https://x.test/1", null)).toBe("<https://x.test/1>");
  });
});
