import { focusRing } from "@/components/ui/styles";
import { useMessages } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export type DiffSegment = { text: string; mark?: "added" | "removed" };
export type DiffCell = { blockType: string; segments: DiffSegment[] };
export type DiffRow = {
  id: string;
  status: "same" | "changed" | "oursOnly" | "theirsOnly";
  ours: DiffCell | null;
  theirs: DiffCell | null;
  conflict?: boolean;
};
export type DiffViewProps = {
  rows: DiffRow[];
  oursLabel: string;
  theirsLabel: string;
  className?: string;
};

/** 블록 종류에 따라 글꼴만 살짝 바꾼다 (제목 굵게, 코드 고정폭, 목록 들여쓰기). */
function blockClass(blockType: string) {
  if (/heading/i.test(blockType)) return "font-medium";
  if (/code/i.test(blockType)) return "font-mono text-code";
  if (/list|task/i.test(blockType)) return "pl-4";
  return "";
}

/**
 * SY-DiffView — 이 기기 / 원격을 나란히 보는 읽기 전용 비교 표 (sync.md §11.3).
 * 블록은 id로 맞춰 같은 행에 놓고, 한쪽만 있으면 빈 칸을 둔다.
 * 추가·삭제 글자는 <ins>/<del>로 감싸고 스크린 리더용 접두어를 붙인다.
 */
function DiffView({ rows, oursLabel, theirsLabel, className }: DiffViewProps) {
  const m = useMessages();
  const copy = m.page.diffView;

  const renderCell = (cell: DiffCell) => (
    <div className={cn("break-words whitespace-pre-wrap", blockClass(cell.blockType))}>
      {cell.segments.map((seg, i) => {
        if (seg.mark === "added") {
          return (
            <ins key={i} className="rounded-sm bg-green-bg text-green-fg no-underline">
              <span className="sr-only">{copy.added}: </span>
              {seg.text}
            </ins>
          );
        }
        if (seg.mark === "removed") {
          return (
            <del key={i} className="rounded-sm bg-red-bg text-red-fg">
              <span className="sr-only">{copy.removed}: </span>
              {seg.text}
            </del>
          );
        }
        return <span key={i}>{seg.text}</span>;
      })}
    </div>
  );

  const emptyCell = (label: string) => (
    <div className="bg-subtle text-tertiary">
      <span className="sr-only">{label}</span>
      <span aria-hidden>&nbsp;</span>
    </div>
  );

  return (
    <div className={cn("flex flex-col gap-2 text-caption text-primary", className)}>
      <ul aria-hidden className="flex flex-wrap gap-4 text-caption text-tertiary">
        <li className="inline-flex items-center gap-1">
          <span className="inline-block size-2.5 rounded-pill bg-green-bg" />
          {copy.legendAdded}
        </li>
        <li className="inline-flex items-center gap-1">
          <span className="inline-block size-2.5 rounded-pill bg-red-bg" />
          {copy.legendRemoved}
        </li>
        <li className="inline-flex items-center gap-1">
          <span className="inline-block size-2.5 rounded-pill bg-yellow-fg" />
          {copy.legendConflict}
        </li>
      </ul>

      <div
        tabIndex={0}
        role="region"
        aria-label={copy.caption}
        data-slot="sync-diff-view"
        className={cn("max-h-160 overflow-auto rounded-lg border border-line bg-app", focusRing)}
      >
        <table className="w-full table-fixed border-collapse">
          <caption className="sr-only">{copy.caption}</caption>
          <thead className="sticky top-0 bg-subtle text-caption text-tertiary">
            <tr>
              <th
                scope="col"
                className="border-r border-b border-line px-3 py-2 text-left font-normal"
              >
                {oursLabel}
              </th>
              <th scope="col" className="border-b border-line px-3 py-2 text-left font-normal">
                {theirsLabel}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const statusText = row.status === "changed" ? copy.changed : null;
              return (
                <tr
                  key={row.id}
                  data-status={row.status}
                  data-conflict={row.conflict ? "true" : undefined}
                  className="align-top"
                >
                  <td className="border-r border-b border-line px-3 py-2">
                    {/* 충돌 표시는 이 기기 칸이 비어 있어도(원격에만 있는 블록) 보인다 */}
                    {row.conflict ? (
                      <span
                        aria-hidden
                        className="mr-2 inline-block size-1.5 rounded-pill bg-yellow-fg align-middle"
                      />
                    ) : null}
                    {row.conflict ? <span className="sr-only">{copy.conflict}. </span> : null}
                    {row.ours ? (
                      <>
                        {statusText ? <span className="sr-only">{statusText}. </span> : null}
                        {renderCell(row.ours)}
                      </>
                    ) : (
                      emptyCell(copy.emptyOurs)
                    )}
                  </td>
                  <td className="border-b border-line px-3 py-2">
                    {row.theirs ? renderCell(row.theirs) : emptyCell(copy.emptyTheirs)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export { DiffView };
