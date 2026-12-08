import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { focusRing, press } from "@/components/ui/styles";
import { useMessages } from "@/lib/i18n";
import { PROVIDER_NAME } from "@/lib/links/describe";
import { parseLinkUrl } from "@/lib/links/parse-url";
import type { LinkSnapshot } from "@/lib/links/types";
import type {
  LinkSearchItem,
  LinkSearchResult,
  LinkSearchSource,
  LinkSearchSourceInfo,
} from "@/lib/links/search";
import { cn } from "@/lib/utils";
import * as React from "react";
import { LinkSearchPanel } from "./link-search-panel";

export type LinkInsertForm = "chip" | "card" | "content";

export type LinkInsertFormProps = {
  /** 입력 칸 기본값 (빈 줄이 아니면 부르는 쪽이 채운다) */
  initialUrl?: string;
  /** 기본 표시 형태 — 빈 줄이면 카드, 아니면 칩 */
  defaultForm?: LinkInsertForm;
  /** 검색 결과에서 넣을 때는 스냅숏이 함께 온다 — 노드를 바로 채운다 */
  onInsert: (url: string, form: LinkInsertForm, snapshot?: LinkSnapshot) => void;
  /** 아무것도 넣지 않고 닫는다 */
  onCancel: () => void;
  /** 검색 탭. 없거나 비어 있으면 주소 칸만 보인다 */
  sources?: LinkSearchSourceInfo[];
  onSearch?: (source: LinkSearchSource, query: string) => Promise<LinkSearchResult>;
  /** 「연결하기」 — 연결이 없는 서비스의 탭에서 */
  onConnect?: (source: LinkSearchSource) => void;
  /** 처음 여는 탭 (기본 "url") */
  defaultTab?: "url" | LinkSearchSource;
  onTabChange?: (tab: "url" | LinkSearchSource) => void;
  /** 블록을 넣을 수 있는 자리인지. 아니면 카드·내용은 보이지 않는다 (EDIT-48) */
  allowBlocks?: boolean;
};

type Tab = "url" | LinkSearchSource;

/**
 * ED-LinkInsert — 슬래시 「외부 링크」의 팝오버 내용 (EDIT-40 · EDIT-41, external-links §2.2 · §2.4).
 * 주소 칸(URL을 붙여 넣는 길) 또는 검색 탭(Jira · GitHub에서 찾아 넣는 길) 중 하나를 고르고, 칩 · 카드를 고른다.
 * 팝오버 자체(위치·열기)는 부르는 쪽이 OV-Popover로 감싼다.
 */
export function LinkInsertForm({
  initialUrl = "",
  defaultForm = "card",
  onInsert,
  onCancel,
  sources = [],
  onSearch,
  onConnect,
  defaultTab = "url",
  onTabChange,
  allowBlocks = true,
}: LinkInsertFormProps) {
  const t = useMessages().editor.linkPreview.insert;
  const baseId = React.useId();
  const inputId = React.useId();
  const errorId = React.useId();
  const hasTabs = sources.length > 0;
  const [tab, setTab] = React.useState<Tab>(() =>
    defaultTab !== "url" && sources.some((s) => s.source === defaultTab) ? defaultTab : "url",
  );
  const [url, setUrl] = React.useState(initialUrl);
  const [form, setForm] = React.useState<LinkInsertForm>(() =>
    tab === "confluence" && allowBlocks ? "content" : defaultForm,
  );
  const [invalid, setInvalid] = React.useState(false);
  const [activeItem, setActiveItem] = React.useState<LinkSearchItem | null>(null);
  const tabRefs = React.useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});

  const tabs: Tab[] = ["url", ...sources.map((s) => s.source)];
  const tabLabel = (value: Tab) => (value === "url" ? t.url : PROVIDER_NAME[value]);
  const tabId = (value: Tab) => `${baseId}-tab-${value}`;
  const panelId = (value: Tab) => `${baseId}-panel-${value}`;
  const sourceInfo = sources.find((s) => s.source === tab);

  // 내용 가져오기는 Confluence 주소이고 블록을 넣을 자리일 때만 (EDIT-48). Confluence 탭은 내용을 기본으로 고른다
  const confluenceTarget =
    tab === "confluence" || (tab === "url" && parseLinkUrl(url.trim())?.provider === "confluence");
  const contentOffered = allowBlocks && confluenceTarget;
  const shownForm: LinkInsertForm =
    (form === "content" && !contentOffered) || (form === "card" && !allowBlocks) ? "chip" : form;
  const formOptions: { value: LinkInsertForm; label: string }[] = [
    { value: "chip", label: t.chip },
    ...(allowBlocks ? [{ value: "card" as const, label: t.card }] : []),
    ...(contentOffered ? [{ value: "content" as const, label: t.content }] : []),
  ];

  const selectTab = (next: Tab) => {
    if (next === tab) return;
    setTab(next);
    setActiveItem(null);
    if (next === "confluence" && allowBlocks) setForm("content");
    onTabChange?.(next);
  };

  const submit = () => {
    const value = url.trim();
    if (!parseLinkUrl(value)) {
      setInvalid(true);
      return;
    }
    onInsert(value, shownForm);
  };

  const insertItem = (item: LinkSearchItem) => onInsert(item.url, shownForm, item.snapshot);

  const urlField = (
    <div className="grid gap-1.5">
      <label htmlFor={inputId} className="text-caption text-secondary">
        {t.url}
      </label>
      <Input
        id={inputId}
        autoFocus
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        placeholder={t.placeholder}
        value={url}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
        onChange={(e) => {
          setUrl(e.target.value);
          setInvalid(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
      />
      {invalid ? (
        <p id={errorId} role="alert" className="text-caption text-danger">
          {t.invalid}
        </p>
      ) : null}
    </div>
  );

  return (
    <div data-slot="link-insert" className={cn("grid gap-3", hasTabs ? "w-96" : "w-80")}>
      {hasTabs ? (
        <div
          role="tablist"
          aria-label={t.sources}
          className="inline-flex shrink-0 gap-0.5 self-start rounded-pill border border-line bg-subtle p-0.5"
        >
          {tabs.map((value) => {
            const selected = value === tab;
            return (
              <button
                key={value}
                ref={(el) => {
                  tabRefs.current[value] = el;
                }}
                type="button"
                role="tab"
                id={tabId(value)}
                aria-selected={selected}
                aria-controls={panelId(value)}
                tabIndex={selected ? 0 : -1}
                data-press=""
                onClick={() => selectTab(value)}
                onKeyDown={(e) => {
                  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                  e.preventDefault();
                  const at = tabs.indexOf(value);
                  const delta = e.key === "ArrowRight" ? 1 : -1;
                  const next = tabs[(at + delta + tabs.length) % tabs.length];
                  selectTab(next);
                  tabRefs.current[next]?.focus();
                }}
                className={cn(
                  "flex h-6 items-center rounded-pill px-3 text-caption text-secondary",
                  press,
                  "hover:text-primary force-hover:text-primary",
                  "aria-selected:bg-sel aria-selected:font-medium aria-selected:text-sel-fg aria-selected:ring-1 aria-selected:ring-accent-soft",
                  focusRing,
                )}
              >
                {tabLabel(value)}
              </button>
            );
          })}
        </div>
      ) : null}

      {!hasTabs ? (
        urlField
      ) : tab === "url" ? (
        <div id={panelId("url")} role="tabpanel" aria-labelledby={tabId("url")}>
          {urlField}
        </div>
      ) : (
        <LinkSearchPanel
          key={tab}
          source={tab}
          connected={sourceInfo?.connected ?? false}
          onSearch={onSearch}
          onConnect={onConnect}
          onActiveItemChange={setActiveItem}
          onInsert={insertItem}
          onCancel={onCancel}
          panelId={panelId(tab)}
          labelledBy={tabId(tab)}
        />
      )}

      <div className="flex items-center justify-between gap-2">
        <Segmented<LinkInsertForm>
          label={t.form}
          value={shownForm}
          onValueChange={setForm}
          options={formOptions}
        />
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={onCancel}>
            {t.cancel}
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={tab !== "url" && !activeItem}
            onClick={() => {
              if (tab === "url") submit();
              else if (activeItem) insertItem(activeItem);
            }}
          >
            {t.insert}
          </Button>
        </div>
      </div>
    </div>
  );
}
