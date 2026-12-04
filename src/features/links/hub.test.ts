import { describe, expect, it, vi } from "vitest";
import type { Editor } from "@tiptap/core";
import { createMemoryStorage } from "@/lib/storage/memory";
import { connectRequestFor, createLinkHub, matchesConnection } from "./hub";

const SITE = "https://cetus.atlassian.net";
const JIRA = `${SITE}/browse/NOTE-1`;
const GH = "https://github.com/acme/app/issues/7";

function setup() {
  const storage = createMemoryStorage();
  const fetchSpy = vi.spyOn(storage, "fetchLink");
  const opened: string[] = [];
  const openSettings = vi.fn();
  const hub = createLinkHub({
    storage,
    open: (u) => opened.push(u),
    copy: () => {},
    openSettings,
    sleep: async () => {},
  });
  return { hub, fetchSpy, opened, openSettings };
}

const atlassian = { kind: "atlassian" as const, site: SITE, email: "me@example.com" };

describe("connections and link refresh (external-links §4 · §5)", () => {
  it("a URL that was unauthorized resolves after a matching connection is saved", async () => {
    const { hub } = setup();
    hub.host.request(JIRA);
    await vi.waitFor(() => expect(hub.host.get(JIRA)?.state).toBe("unauthorized"));

    const saved = await hub.connections.getState().save({ ...atlassian, token: "ok" });
    expect(saved?.site).toBe(SITE);
    expect(hub.connections.getState().list).toHaveLength(1);

    await vi.waitFor(() => expect(hub.host.get(JIRA)?.state).toBe("resolved"));
  });

  it("removing a connection does not refetch; the next forced refresh shows unauthorized", async () => {
    const { hub, fetchSpy } = setup();
    hub.host.request(JIRA);
    await hub.connections.getState().save({ ...atlassian, token: "ok" });
    await vi.waitFor(() => expect(hub.host.get(JIRA)?.state).toBe("resolved"));

    const before = fetchSpy.mock.calls.length;
    const [conn] = hub.connections.getState().list;
    expect(await hub.connections.getState().remove(conn!.id)).toBe(true);
    expect(hub.connections.getState().list).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchSpy.mock.calls.length).toBe(before);
    expect(hub.host.get(JIRA)?.state).toBe("resolved");

    hub.host.request(JIRA, { force: true });
    await vi.waitFor(() => expect(hub.host.get(JIRA)?.state).toBe("unauthorized"));
  });

  it("verify reports the account for a good token and the reason for a bad one", async () => {
    const { hub } = setup();
    const store = hub.connections.getState();
    expect(await store.verify({ ...atlassian, token: "ok" })).toMatchObject({ status: "verified" });
    expect(hub.connections.getState().verifyState.status).toBe("verified");

    const bad = await store.verify({ ...atlassian, token: "bad" });
    expect(bad).toEqual({ status: "failed", reason: "unauthorized" });
    expect(hub.connections.getState().list).toHaveLength(0);

    expect(await store.save({ ...atlassian, token: "bad" })).toBeNull();
    expect(hub.connections.getState().verifyState).toEqual({
      status: "failed",
      reason: "unauthorized",
    });
  });

  it("allows only one GitHub connection", async () => {
    const { hub } = setup();
    const store = hub.connections.getState();
    expect(await store.save({ kind: "github", token: "ok" })).not.toBeNull();
    expect(await store.save({ kind: "github", token: "ok" })).toBeNull();
    expect(hub.connections.getState().verifyState).toEqual({ status: "failed", reason: "invalid" });
    expect(hub.connections.getState().list).toHaveLength(1);
  });

  it("connect(url) leaves a settings request with the kind and the site origin, then opens settings", () => {
    const { hub, openSettings } = setup();
    hub.host.connect(JIRA);
    expect(openSettings).toHaveBeenCalledOnce();
    const req = hub.connections.getState().takeConnect();
    expect(req).toMatchObject({ kind: "atlassian", site: SITE });
    expect(hub.connections.getState().takeConnect()).toBeNull();

    hub.host.connect(GH);
    expect(hub.connections.getState().takeConnect()).toMatchObject({ kind: "github" });
  });

  it("snapshots reach every registered editor", async () => {
    const { hub } = setup();
    await hub.connections.getState().save({ ...atlassian, token: "ok" });
    const update = vi.fn();
    const editor = {
      isDestroyed: false,
      commands: { updateLinkSnapshots: update },
      state: { doc: { descendants: () => {} } },
    } as unknown as Editor;
    const unregister = hub.registerEditor(editor);
    hub.host.request(JIRA);
    await vi.waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0]?.[0]).toBe(JIRA);
    unregister();
  });
});

describe("matching helpers", () => {
  it("matches Atlassian connections by site host and GitHub by provider", () => {
    const conn = { id: "a", kind: "atlassian" as const, site: SITE };
    expect(matchesConnection({ provider: "jira", site: SITE, key: "NOTE-1" }, conn)).toBe(true);
    expect(
      matchesConnection(
        { provider: "jira", site: "https://other.atlassian.net", key: "X-1" },
        conn,
      ),
    ).toBe(false);
    expect(connectRequestFor(GH)).toEqual({ kind: "github" });
  });
});
