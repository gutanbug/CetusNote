// i18n-ignore-file: Debug 견본 문구 (스토리 전용)
import { Segmented } from "@/components/ui/segmented";
import type { LinkSnapshot, LinkState } from "@/lib/links/types";
import * as React from "react";
import { NOW, minutesAgo, snapshots, urls } from "./link-fixtures";
import { LinkCard } from "./link-card";
import { LinkChipWithPreview } from "./link-hover-card";

/**
 * 링크 미리보기 흐름 견본 — Debug 스토리 전용 (ED-LinkCard · ED-LinkHoverCard의 Interactive).
 * 새로 고침 · 연결하기 · 다시 시도는 1초 뒤에 끝난다. 「원본 열기」는 여는 대신 URL을 보여 준다.
 * 가져오기는 견본 데이터로 흉내 낸다(실제 요청 없음).
 */

type Provider = "jira" | "confluence" | "github" | "web";
type Start = "resolved" | "stale" | "unauthorized" | "error" | "forbidden" | "notFound";
type Form = "card" | "chip" | "link";

const PROVIDERS: Record<Provider, { url: string; snapshot: LinkSnapshot }> = {
  jira: { url: urls.jira, snapshot: snapshots.jira },
  confluence: { url: urls.confluence, snapshot: snapshots.confluence },
  github: { url: urls.githubIssue, snapshot: snapshots.githubIssue },
  web: { url: urls.web, snapshot: snapshots.web },
};

const stateOf = (s: Start): LinkState => (s === "stale" ? "stale" : s);
const fetchedOf = (s: Start): string | null =>
  s === "stale" ? minutesAgo(60 * 20) : s === "resolved" ? minutesAgo(3) : null;

export function LinkDemo({ initialForm = "card" }: { initialForm?: Form }) {
  const [provider, setProvider] = React.useState<Provider>("jira");
  const [start, setStart] = React.useState<Start>("resolved");
  const [form, setForm] = React.useState<Form>(initialForm);
  const [state, setState] = React.useState<LinkState>(stateOf("resolved"));
  const [fetchedAt, setFetchedAt] = React.useState<string | null>(fetchedOf("resolved"));
  const [refreshing, setRefreshing] = React.useState(false);
  const [note, setNote] = React.useState("");
  const timer = React.useRef<number | undefined>(undefined);
  const data = PROVIDERS[provider];

  React.useEffect(() => () => window.clearTimeout(timer.current), []);

  // 서비스나 시작 상태를 바꾸면 처음부터 다시 그린다
  const resetAll = (nextStart: Start) => {
    window.clearTimeout(timer.current);
    setState(stateOf(nextStart));
    setFetchedAt(fetchedOf(nextStart));
    setRefreshing(false);
    setNote("");
  };

  const later = (done: () => void) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(done, 1000);
  };
  const resolve = () => {
    setState("resolved");
    setFetchedAt(NOW.toISOString());
    setRefreshing(false);
    setNote("방금 가져왔어요");
  };

  const actions = {
    onOpen: () => setNote(`열 URL: ${data.url}`),
    onRefresh: () => {
      setRefreshing(true);
      later(resolve);
    },
    onConnect: () => {
      setState("loading");
      later(resolve);
    },
    onCopyLink: () => setNote(`복사한 링크: ${data.url}`),
    onShowAsCard: () => setForm("card"),
    onShowAsChip: () => setForm("chip"),
    onShowAsLink: () => setForm("link"),
    onRemove: () => setNote("삭제했어요 (견본)"),
  };

  // 실패 뒤 「다시 시도」: 불러오는 중 → 정상
  const retry = () => {
    setState("loading");
    later(resolve);
  };

  const view = (
    <>
      {form === "card" ? (
        <LinkCard
          url={data.url}
          snapshot={data.snapshot}
          fetchedAt={fetchedAt}
          state={state}
          refreshing={refreshing}
          now={NOW}
          {...actions}
          onRefresh={state === "error" ? retry : actions.onRefresh}
        />
      ) : form === "chip" ? (
        <p className="text-ui leading-relaxed">
          <LinkChipWithPreview
            url={data.url}
            snapshot={data.snapshot}
            fetchedAt={fetchedAt}
            state={state}
            now={NOW}
            refreshing={refreshing}
            {...actions}
            onRefresh={state === "error" ? retry : actions.onRefresh}
          />
        </p>
      ) : (
        <p className="text-ui break-all text-accent underline underline-offset-2">{data.url}</p>
      )}
    </>
  );

  return (
    <div className="grid w-lg max-w-full gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented<Provider>
          label="서비스"
          value={provider}
          onValueChange={(v) => {
            setProvider(v);
            resetAll(start);
          }}
          options={[
            { value: "jira", label: "Jira" },
            { value: "confluence", label: "Confluence" },
            { value: "github", label: "GitHub" },
            { value: "web", label: "웹" },
          ]}
        />
        <Segmented<Start>
          label="시작 상태"
          value={start}
          onValueChange={(v) => {
            setStart(v);
            resetAll(v);
          }}
          options={[
            { value: "resolved", label: "정상" },
            { value: "stale", label: "오프라인" },
            { value: "unauthorized", label: "연결 필요" },
            { value: "error", label: "오류" },
            { value: "forbidden", label: "권한 없음" },
            { value: "notFound", label: "없음" },
          ]}
        />
        <Segmented<Form>
          label="표시 형태"
          value={form}
          onValueChange={setForm}
          options={[
            { value: "card", label: "카드" },
            { value: "chip", label: "칩" },
            { value: "link", label: "링크" },
          ]}
        />
      </div>
      <p aria-live="polite" className="min-h-5 text-caption text-tertiary">
        {note}
      </p>
      {view}
    </div>
  );
}
