import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { softColor } from "@/components/ui/tag-chip";
import { useMessages } from "@/lib/i18n";
import { PROVIDER_NAME, describeSnapshot } from "@/lib/links/describe";
import type {
  LinkSearchFailReason,
  LinkSearchItem,
  LinkSearchSource,
  LinkSearchResult,
} from "@/lib/links/search";
import { cn } from "@/lib/utils";
import * as React from "react";
import { LinkIcon } from "./link-glyph";

/** 검색 입력 뒤 요청까지 기다리는 시간 (§2.4) */
const DEBOUNCE_MS = 300;

export type LinkSearchPanelProps = {
  source: LinkSearchSource;
  /** 연결이 없으면 검색하지 않고 「연결하기」를 보인다 */
  connected: boolean;
  onSearch?: (source: LinkSearchSource, query: string) => Promise<LinkSearchResult>;
  onConnect?: (source: LinkSearchSource) => void;
  /** 고른 줄이 바뀔 때 부모에 알린다 (넣기 버튼이 쓴다) */
  onActiveItemChange: (item: LinkSearchItem | null) => void;
  onInsert: (item: LinkSearchItem) => void;
  onCancel: () => void;
  /** 탭 패널 id. 입력 칸의 aria-controls가 가리키는 listbox는 이 아래에 `${panelId}-list`로 둔다 */
  panelId: string;
  /** 탭의 id (tabpanel의 aria-labelledby) */
  labelledBy: string;
};

type Fail = LinkSearchFailReason | null;

/** 검색 탭 본문 — 입력 칸 · 안내 줄 · 결과 목록. 넣기 버튼 · 칩/카드 고르기는 부모 푸터가 맡는다 */
export function LinkSearchPanel({
  source,
  connected,
  onSearch,
  onConnect,
  onActiveItemChange,
  onInsert,
  onCancel,
  panelId,
  labelledBy,
}: LinkSearchPanelProps) {
  const t = useMessages().editor.linkPreview.insert;
  const inputId = React.useId();
  const listId = `${panelId}-list`;
  const hintId = React.useId();
  const service = PROVIDER_NAME[source];

  const [query, setQuery] = React.useState("");
  const [debounced, setDebounced] = React.useState("");
  const [outcome, setOutcome] = React.useState<{
    key: string;
    items: LinkSearchItem[];
    fail: Fail;
  } | null>(null);
  const [active, setActive] = React.useState(0);
  const requestKey = `${source}\n${debounced}`;
  // 마지막으로 받은 결과를 보인다. 새 요청이 나가는 동안에는 흐리게만 한다
  const items = outcome?.items ?? [];
  const fail = outcome?.fail ?? null;
  const loading = connected && outcome?.key !== requestKey;

  // 부모가 onSearch를 새로 만들어도 검색을 다시 보내지 않도록 최신 값을 ref에 둔다
  const searchRef = React.useRef(onSearch);
  React.useEffect(() => {
    searchRef.current = onSearch;
  }, [onSearch]);

  React.useEffect(() => {
    const id = window.setTimeout(() => setDebounced(query), DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [query]);

  // 최신 요청만 상태를 바꾼다: 새 요청이 나가거나 탭을 떠나면 이전 응답은 무시한다
  React.useEffect(() => {
    if (!connected) return;
    let live = true;
    const key = `${source}\n${debounced}`;
    const unsupported: LinkSearchResult = { ok: false, reason: "unsupported" };
    const search = searchRef.current ?? (async () => unsupported);
    search(source, debounced)
      .catch((): LinkSearchResult => ({ ok: false, reason: "network" }))
      .then((res) => {
        if (!live) return;
        setActive(0);
        setOutcome({ key, items: res.ok ? res.items : [], fail: res.ok ? null : res.reason });
      });
    return () => {
      live = false;
    };
  }, [debounced, source, connected]);

  const idx = items.length ? Math.min(active, items.length - 1) : -1;
  const current = idx >= 0 ? items[idx] : null;

  const move = (delta: number) => {
    if (!items.length) return;
    setActive((idx + delta + items.length) % items.length);
  };

  const failText =
    fail === "invalid"
      ? t.searchInvalid
      : fail === "forbidden"
        ? t.searchForbidden
        : fail === "rateLimited"
          ? t.searchRateLimited
          : fail
            ? t.searchFailed
            : null;
  const needsConnect = !connected || fail === "unauthorized";
  const showHint = connected && !fail;
  const busy = loading || query !== debounced;
  // 검색 중에는 오래된 결과를 넣기 버튼 대상으로 보고하지 않는다
  const reported = busy ? null : current;
  React.useEffect(() => {
    onActiveItemChange(reported);
  }, [reported, onActiveItemChange]);

  const optionId = (i: number) => `${listId}-${i}`;

  return (
    <div
      id={panelId}
      role="tabpanel"
      aria-labelledby={labelledBy}
      data-slot="link-search"
      className="grid gap-2"
    >
      <div className="grid gap-1.5">
        <Input
          id={inputId}
          role="combobox"
          aria-expanded={items.length > 0}
          aria-controls={items.length > 0 ? listId : undefined}
          aria-activedescendant={current ? optionId(idx) : undefined}
          aria-label={t.searchLabel}
          aria-describedby={hintId}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          disabled={!connected}
          placeholder={
            source === "jira"
              ? t.searchPlaceholderJira
              : source === "confluence"
                ? t.searchPlaceholderConfluence
                : t.searchPlaceholderGithub
          }
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              move(1);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              move(-1);
            } else if (e.key === "Enter") {
              // 새 검색이 끝나기 전의 오래된 결과는 넣지 않는다
              e.preventDefault();
              if (current && !busy) onInsert(current);
            } else if (e.key === "Escape") {
              e.preventDefault();
              onCancel();
            }
          }}
        />
        <p id={hintId} className="text-caption text-tertiary" role={failText ? "alert" : undefined}>
          {failText ??
            (showHint
              ? source === "jira"
                ? t.hintJira
                : source === "confluence"
                  ? t.hintConfluence
                  : t.hintGithub
              : null)}
        </p>
      </div>

      {needsConnect ? (
        <div className="flex h-60 items-center justify-between gap-3 rounded-md border border-line px-3">
          <p className="text-caption text-secondary">{t.connectNeeded(service)}</p>
          <Button size="sm" variant="ghost" onClick={() => onConnect?.(source)}>
            {t.connect}
          </Button>
        </div>
      ) : items.length === 0 ? (
        <div className="h-44 px-2 py-1.5">
          {fail ? null : (
            <p role="status" className="text-caption text-tertiary">
              {busy ? t.searchLoading : t.searchEmpty}
            </p>
          )}
        </div>
      ) : (
        <div
          id={listId}
          role="listbox"
          aria-label={t.searchResults}
          aria-busy={busy || undefined}
          className="flex h-44 flex-col gap-px overflow-y-auto"
        >
          {items.map((item, i) => {
            const view = describeSnapshot(item.snapshot);
            const selected = i === idx;
            const id =
              item.snapshot.provider === "jira"
                ? item.snapshot.key
                : item.snapshot.provider === "github"
                  ? `${item.snapshot.repo}#${item.snapshot.number}`
                  : item.url;
            return (
              <div
                key={item.url}
                id={optionId(i)}
                role="option"
                aria-selected={selected}
                data-active={selected || undefined}
                // 마우스로 눌러도 입력 칸의 포커스를 유지한다
                onMouseDown={(e) => e.preventDefault()}
                onPointerEnter={() => setActive(i)}
                onClick={() => onInsert(item)}
                className={cn(
                  "flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-ui text-primary",
                  "[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-secondary",
                  busy && "opacity-60",
                  selected ? "bg-active" : "hover:bg-hover force-hover:bg-hover",
                )}
              >
                <LinkIcon glyph={view.glyph} state="resolved" />
                {item.snapshot.provider === "confluence" ? (
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span className="min-w-0 flex-1 truncate">{view.title}</span>
                      {item.snapshot.space ? (
                        <span className="shrink-0 font-mono text-code text-secondary">
                          {item.snapshot.space}
                        </span>
                      ) : null}
                    </span>
                    {view.excerpt ? (
                      <span className="truncate text-caption text-tertiary">{view.excerpt}</span>
                    ) : null}
                  </span>
                ) : (
                  <>
                    <span className="shrink-0 font-mono text-code text-secondary">{id}</span>
                    <span className="min-w-0 flex-1 truncate">{view.title}</span>
                  </>
                )}
                {view.status ? (
                  <span
                    className={cn(
                      "shrink-0 rounded-xs px-1 text-label font-medium",
                      softColor({ color: view.status.color }),
                    )}
                  >
                    {view.status.label}
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
