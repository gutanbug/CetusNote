import { type Messages, useMessages } from "@/lib/i18n";
import { IconButton } from "@/components/ui/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { focusRing } from "@/components/ui/styles";
import { TagChip } from "@/components/ui/tag-chip";
import { cn } from "@/lib/utils";
import { FileText, Maximize2, Plus, Type } from "lucide-react";
import * as React from "react";
import {
  AssigneePicker,
  ChecklistCount,
  DatePicker,
  EmptyValue,
  StatusPicker,
  type OpenModifiers,
  type RecordItem,
} from "./fields";
import { PropertyIcon } from "./property";
import { GRID_ROW_HEIGHT, gridRowRange } from "./grid-rows";
import { clampPinned, isPinEdgeIndex, isPinnedIndex, stickyLeft } from "./grid-pin";
import type { BuiltinKey, PropertyEntry } from "./property-types";
import { valueButton } from "./styles";
import type { Status, StatusOption } from "@/components/ui/status-chip";
import { PageIcon } from "@/components/ui/page-icon";

/** 표 열 하나 (제목 뒤). 기본 속성은 표가 칸을 그리고, 사용자 속성은 cell로 받는다 (COLL-08) */
export type GridColumn = {
  key: string;
  name: string;
  kind: PropertyEntry["kind"];
  /** 머리 버튼을 감싸는 속성 메뉴 (CL-PropertyMenu) */
  menu?: (trigger: React.ReactElement) => React.ReactNode;
  /** 사용자 속성 칸 */
  cell?: (item: RecordItem) => React.ReactNode;
};

const builtinColumns = (msgs: Messages): GridColumn[] => {
  const b = msgs.collection.model.builtin;
  return [
    { key: "status", name: b.status, kind: "status" },
    { key: "assignee", name: b.assignee, kind: "assignee" },
    { key: "start", name: b.start, kind: "start" },
    { key: "due", name: b.due, kind: "due" },
    { key: "tags", name: b.tags, kind: "tags" },
  ];
};

/** 스크롤이 일어나는 가장 가까운 조상. 없으면 창(window) */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if (oy === "auto" || oy === "scroll") return p;
  }
  return null;
}

/** 행이 콜백·옵션으로 받는 값 — 콜백은 고정 함수, 옵션은 바뀔 때만 새 객체 (SYS-11) */
type GridRowCtx = Pick<
  GridViewProps,
  | "onOpen"
  | "onOpenPage"
  | "onStatusChange"
  | "statusOptions"
  | "onAssigneeChange"
  | "onStartChange"
  | "onDueChange"
  | "assigneeChoices"
  | "tagEditor"
>;

type GridViewProps = {
  items: RecordItem[];
  /** 레코드 상세 열기 (CL-RecordDetail) */
  /** 레코드 열기 — ⌘(⌃)를 누른 채면 e로 알린다 (COLL-07: 뒤 탭에 열기) */
  onOpen: (id: string, e?: OpenModifiers) => void;
  /** 페이지로 열기 */
  onOpenPage: (id: string) => void;
  onStatusChange: (id: string, status: Status | undefined) => void;
  /** 고를 수 있는 상태 — 컬렉션 상태 목록 */
  statusOptions?: StatusOption[];
  onAssigneeChange: (id: string, name: string | undefined) => void;
  onStartChange: (id: string, date: string | undefined) => void;
  onDueChange: (id: string, date: string | undefined) => void;
  assigneeChoices: string[];
  /** 태그 편집 팝오버 안 (없으면 태그 칸은 읽기 전용) */
  tagEditor?: (id: string) => React.ReactNode;
  onNew: () => void;
  /** 레코드가 하나도 없을 때 표 안에 보일 안내 (필터 결과 0개 포함) */
  empty?: React.ReactNode;
  /** 제목 뒤 열 — 보이는 속성만, 순서대로. 없으면 기본 4개 */
  columns?: GridColumn[];
  /** 머리 맨 끝 "속성 추가" (CL-AddProperty) */
  addColumn?: React.ReactNode;
  /** 표 열 너비(px). 키는 "title"·열 키, 없으면 기본 너비 (COLL-02) */
  widths?: Record<string, number>;
  /** 열 너비를 바꾸면 알린다 — 끌기는 손을 뗄 때 한 번, 키보드는 한 칸마다 */
  onWidthsChange?: (widths: Record<string, number>) => void;
  /** 제목 뒤 왼쪽에 붙여 둔 속성 칸 수 (COLL-02). 0이면 제목만 고정 */
  pinned?: number;
  className?: string;
};

const ic = { strokeWidth: 1.5, "aria-hidden": true } as const;
const th =
  "sticky top-0 z-2 border-b border-line bg-subtle px-3 py-2 text-left text-label font-medium tracking-(--tracking-label) whitespace-nowrap text-secondary [&_svg]:mr-1 [&_svg]:inline [&_svg]:size-3.5 [&_svg]:align-text-bottom [&_svg]:text-tertiary";
/** 버튼이 없는 칸(읽기 전용 날짜 등)은 셀 자체가 탭 정지점이라 포커스 링을 셀에 준다 */
const td = cn(
  "overflow-hidden border-b border-line px-3 py-1.5 align-middle",
  focusRing,
  "focus-visible:-outline-offset-2",
);
/** 제목 열은 가로 스크롤 중에도 왼쪽에 붙는다 (배경을 줘서 뒤 칸이 비치지 않게). 고정한 속성 열도 같은 방식이다 (COLL-02) */
const stickyCell = "sticky z-1 bg-app group-hover/row:bg-hover force-hover:bg-hover";
const titleTh = "left-0 z-3";
const titleTd = cn("left-0", stickyCell);
/** 고정한 속성 머리 칸은 제목 머리와 같은 층 */
const pinnedTh = "z-3";
/** 스크롤돼 제목 열 뒤 칸이 숨어 있을 때만 쓰는 가장자리 선 (그림자 토큰은 팝오버·모달용이라 쓰지 않는다) */
const titleEdge = "border-r border-line";
/** 열 너비 (COLL-02, px): 제목 기본 320(w-80), 다른 열 160, 최소 96(w-24), 최대 640. ←/→는 16씩(Shift면 64씩) */
const GRID_WIDTH = { title: 320, column: 160, min: 96, max: 640, step: 16 } as const;
const EMPTY_WIDTHS: Record<string, number> = {};
const clampWidth = (w: number) => Math.min(GRID_WIDTH.max, Math.max(GRID_WIDTH.min, Math.round(w)));
const defaultWidth = (key: string) => (key === "title" ? GRID_WIDTH.title : GRID_WIDTH.column);

/**
 * 열 너비 조절 손잡이 (COLL-02) — role=separator. 끄는 동안은 미리 보기만 하고 손을 뗄 때 한 번 저장한다.
 * 더블클릭은 기본 너비, ←/→는 한 칸씩 바꾼다.
 */
function ColumnResizer({
  label,
  hint,
  width,
  onPreview,
  onCommit,
  onReset,
  onStep,
}: {
  label: string;
  hint: string;
  width: number;
  onPreview: (w: number | null) => void;
  onCommit: (w: number) => void;
  onReset: () => void;
  onStep: (delta: number) => void;
}) {
  const drag = React.useRef<{ x: number; start: number; last: number } | null>(null);
  const [dragging, setDragging] = React.useState(false);
  const finish = (commit: boolean) => {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    if (d && commit && d.last !== d.start) onCommit(d.last);
    else onPreview(null);
  };
  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={GRID_WIDTH.min}
      aria-valuemax={GRID_WIDTH.max}
      aria-valuetext={`${width}px`}
      tabIndex={0}
      title={hint}
      data-slot="column-resizer"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // 포인터가 없는 합성 이벤트는 캡처할 수 없다 — 그래도 이동은 받는다
        }
        drag.current = { x: e.clientX, start: width, last: width };
        setDragging(true);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const next = clampWidth(d.start + e.clientX - d.x);
        if (next === d.last) return;
        d.last = next;
        onPreview(next);
      }}
      onPointerUp={() => finish(true)}
      onPointerCancel={() => finish(false)}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onReset();
      }}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        e.stopPropagation();
        const step = e.shiftKey ? GRID_WIDTH.step * 4 : GRID_WIDTH.step;
        onStep(e.key === "ArrowRight" ? step : -step);
      }}
      className={cn(
        "group/resizer absolute inset-y-0 right-0 flex w-2 translate-x-1/2 cursor-col-resize touch-none justify-center rounded-sm select-none",
        focusRing,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "h-full w-px transition-colors duration-(--dur-fast)",
          dragging ? "bg-accent" : "bg-transparent group-hover/resizer:bg-line-strong",
        )}
      />
    </span>
  );
}

/**
 * CL-GridView — 표 뷰 (프로토타입 §12 `.gtable`). 행 높이 36px, 머리만 bg-subtle, 구분선은 border-line 하나.
 * 제목을 누르면 레코드 상세, 행에 올리면 "페이지로 열기"가 드러난다. 값 칸은 눌러서 팝오버로 고친다.
 */
function GridView({
  items,
  onOpen,
  onOpenPage,
  onStatusChange,
  statusOptions,
  onAssigneeChange,
  onStartChange,
  onDueChange,
  assigneeChoices,
  tagEditor,
  onNew,
  empty,
  columns: columnsProp,
  addColumn,
  widths = EMPTY_WIDTHS,
  onWidthsChange,
  pinned = 0,
  className,
}: GridViewProps) {
  const m = useMessages();
  const columns = React.useMemo(() => columnsProp ?? builtinColumns(m), [columnsProp, m]);
  const [scrolled, setScrolled] = React.useState(false);
  /** 끌고 있는 열의 미리 보기 너비 — 저장은 손을 뗄 때 한 번 (COLL-02) */
  const [drag, setDrag] = React.useState<{ key: string; width: number } | null>(null);
  const widthOf = (key: string) =>
    clampWidth(drag?.key === key ? drag.width : (widths[key] ?? defaultWidth(key)));
  // 고정 칸의 sticky left — 제목부터 칸 너비 합으로 쌓는다. 너비 목록이 같으면 같은 배열을 쓴다 (SYS-11)
  const pinCount = clampPinned(pinned, columns.length);
  const widthKey = [widthOf("title"), ...columns.map((c) => widthOf(c.key))].join(",");
  const lefts = React.useMemo(() => {
    const w = widthKey.split(",").map(Number);
    return w.map((_, i) => stickyLeft(w, i));
  }, [widthKey]);
  const commitWidth = (key: string, w: number) => {
    setDrag(null);
    onWidthsChange?.({ ...widths, [key]: w });
  };
  const resetWidth = (key: string) => {
    setDrag(null);
    if (!(key in widths)) return;
    const next = { ...widths };
    delete next[key];
    onWidthsChange?.(next);
  };
  const resizer = (key: string, name: string) => (
    <ColumnResizer
      label={m.collection.grid.resizeColumn(name)}
      hint={m.collection.grid.resizeHint}
      width={widthOf(key)}
      onPreview={(w) => setDrag(w === null ? null : { key, width: w })}
      onCommit={(w) => commitWidth(key, w)}
      onReset={() => resetWidth(key)}
      onStep={(d) => commitWidth(key, clampWidth(widthOf(key) + d))}
    />
  );
  const [active, setActive] = React.useState({ row: 0, col: 0 });
  const tableRef = React.useRef<HTMLTableElement>(null);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const bodyRef = React.useRef<HTMLTableSectionElement>(null);
  /** 스크롤 위치(top·높이)와 tbody가 스크롤 내용에서 있는 높이(offset). 창을 여기서 계산한다 */
  const [view, setView] = React.useState({
    top: 0,
    height: 0,
    offset: 0,
    rowHeight: GRID_ROW_HEIGHT,
  });
  const rowH = view.rowHeight;
  /** 키보드로 옮긴 셀 — 아직 그려지지 않았으면 그려진 뒤에 포커스한다 */
  const pendingFocus = React.useRef<{ row: number; col: number } | undefined>(undefined);
  const scrollerRef = React.useRef<HTMLElement | Window | null>(null);
  const span = columns.length + 1 + (addColumn ? 1 : 0);
  // 셀 이동 (role=grid): 탭 정지점은 한 곳(활성 셀의 첫 버튼)만 둔다. 나머지는 tabIndex -1.
  const count = items.length;
  const lastRow = Math.max(count - 1, 0);
  const lastCol = columns.length;
  const cur = { row: Math.min(active.row, lastRow), col: Math.min(active.col, lastCol) };

  /** 그릴 행 구간 [first, last) — 보이는 구간 + 여유 (grid-rows.ts, ADR-021과 같은 방식) */
  const { first, last } = gridRowRange(view, count);
  const drawn = items.slice(first, last);
  // 행에 넘기는 콜백은 한 번만 만들고 최신 props는 ref로 읽는다 — 부모가 다시 그려도 행 메모가 살아 있게 (SYS-11)
  const latest = React.useRef({
    onOpen,
    onOpenPage,
    onStatusChange,
    onAssigneeChange,
    onStartChange,
    onDueChange,
  });
  React.useLayoutEffect(() => {
    latest.current = {
      onOpen,
      onOpenPage,
      onStatusChange,
      onAssigneeChange,
      onStartChange,
      onDueChange,
    };
  });
  const ctx = React.useMemo<GridRowCtx>(
    () => ({
      onOpen: (id, e) => latest.current.onOpen(id, e),
      onOpenPage: (id) => latest.current.onOpenPage(id),
      onStatusChange: (id, st) => latest.current.onStatusChange(id, st),
      onAssigneeChange: (id, n) => latest.current.onAssigneeChange(id, n),
      onStartChange: (id, d) => latest.current.onStartChange(id, d),
      onDueChange: (id, d) => latest.current.onDueChange(id, d),
      statusOptions,
      assigneeChoices,
      tagEditor,
    }),
    [statusOptions, assigneeChoices, tagEditor],
  );

  /** 스크롤 영역과 tbody 위치를 다시 잰다 (스크롤·크기 변화·행 수 변화 뒤) */
  const measure = React.useCallback(() => {
    const root = rootRef.current;
    const body = bodyRef.current;
    if (!root || !body) return;
    const scroller = scrollParent(root);
    const bodyTop = body.getBoundingClientRect().top;
    const next = scroller
      ? {
          top: scroller.scrollTop,
          height: scroller.clientHeight,
          offset: bodyTop - scroller.getBoundingClientRect().top + scroller.scrollTop,
        }
      : { top: window.scrollY, height: window.innerHeight, offset: bodyTop + window.scrollY };
    scrollerRef.current = scroller ?? window;
    // 그려진 첫 행의 실제 높이 (0.5px 아래 차이는 무시해 다시 그리기를 줄인다)
    const drawnRow = body.querySelector<HTMLElement>('tr[role="row"]');
    const measured = drawnRow?.getBoundingClientRect().height ?? 0;
    setView((prev) => {
      const rowHeight =
        measured > 0 && Math.abs(measured - prev.rowHeight) > 0.5 ? measured : prev.rowHeight;
      return prev.top === next.top &&
        prev.height === next.height &&
        prev.offset === next.offset &&
        prev.rowHeight === rowHeight
        ? prev
        : { ...next, rowHeight };
    });
  }, []);
  React.useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const scroller = scrollParent(root);
    const target: HTMLElement | Window = scroller ?? window;
    target.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    const observer = new ResizeObserver(measure);
    if (scroller) observer.observe(scroller);
    observer.observe(root);
    measure();
    return () => {
      target.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
      observer.disconnect();
    };
  }, [measure]);
  // 행이 늘거나 줄거나 위쪽 내용 높이가 바뀌면 다시 잰다 (값이 같으면 다시 그리지 않는다)
  React.useLayoutEffect(() => {
    measure();
  });

  /** 행 하나가 스크롤 영역 안에 보이도록 최소한으로 스크롤한다 */
  const revealRow = (row: number) => {
    const body = bodyRef.current;
    const scroller = scrollerRef.current;
    if (!body || !scroller) return;
    const isWin = scroller === window;
    const el = scroller as HTMLElement;
    const height = isWin ? window.innerHeight : el.clientHeight;
    const top0 = isWin ? window.scrollY : el.scrollTop;
    const offset = view.offset;
    const rowTop = offset + row * rowH;
    let nextTop = top0;
    if (rowTop < top0) nextTop = rowTop;
    else if (rowTop + rowH > top0 + height) nextTop = rowTop + rowH - height;
    if (nextTop === top0) return;
    if (isWin) window.scrollTo({ top: nextTop });
    else el.scrollTop = nextTop;
  };
  /** 셀의 키보드 대상 — 셀 안 첫 버튼 (없으면 셀 자체) */
  const focusOf = (cell: HTMLElement) => cell.querySelector<HTMLElement>("button") ?? cell;
  React.useLayoutEffect(() => {
    const t = tableRef.current;
    if (!t) return;
    const want = pendingFocus.current;
    if (want) {
      const cell = t.querySelector<HTMLTableCellElement>(
        `tbody td[data-row="${want.row}"][data-col="${want.col}"]`,
      );
      if (cell) {
        pendingFocus.current = undefined;
        focusOf(cell).focus();
      }
    }
    t.querySelectorAll<HTMLTableCellElement>("tbody td[data-row]").forEach((cell) => {
      const on = Number(cell.dataset.row) === cur.row && Number(cell.dataset.col) === cur.col;
      const buttons = cell.querySelectorAll<HTMLElement>("button");
      if (!buttons.length) {
        cell.tabIndex = on ? 0 : -1;
        return;
      }
      buttons.forEach((b, i) => {
        b.tabIndex = on && i === 0 ? 0 : -1;
      });
    });
  });
  const cellAt = (r: number, c: number) =>
    tableRef.current?.querySelector<HTMLTableCellElement>(
      `tbody td[data-row="${r}"][data-col="${c}"]`,
    );
  /** 셀 안에서 누른 키만 다룬다 (메뉴·팝오버는 포털이라 여기 안 들어온다) */
  const onKeyDownCapture = (e: React.KeyboardEvent<HTMLTableElement>) => {
    if (e.defaultPrevented) return;
    const cell = (e.target as HTMLElement).closest<HTMLTableCellElement>("td[data-row]");
    if (!cell || !tableRef.current?.contains(cell)) return;
    const r = Number(cell.dataset.row);
    const c = Number(cell.dataset.col);
    const ctrl = e.ctrlKey || e.metaKey;
    let nr = r;
    let nc = c;
    switch (e.key) {
      case "ArrowDown":
        nr = Math.min(r + 1, lastRow);
        break;
      case "ArrowUp":
        nr = Math.max(r - 1, 0);
        break;
      case "ArrowRight":
        nc = Math.min(c + 1, lastCol);
        break;
      case "ArrowLeft":
        nc = Math.max(c - 1, 0);
        break;
      case "Home":
        nc = 0;
        if (ctrl) nr = 0;
        break;
      case "End":
        nc = lastCol;
        if (ctrl) nr = lastRow;
        break;
      case "Enter":
        // Enter는 셀 안 버튼이 한다(제목은 열기, 값 칸은 편집). Shift+Enter는 페이지로 열기
        if (e.shiftKey && c === 0 && items[r]) {
          e.preventDefault();
          e.stopPropagation();
          onOpenPage(items[r].id);
        }
        return;
      case "F2": {
        // F2는 Enter와 같다: 메뉴 버튼이면 Enter를 흉내 내 연다 (화살표 키는 셀 이동에 쓴다)
        const el = focusOf(cell);
        if (el === cell) return;
        e.preventDefault();
        e.stopPropagation();
        if (el.getAttribute("aria-haspopup") === "menu") {
          el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        } else {
          el.click();
        }
        return;
      }
      default:
        return;
    }
    // 화살표·Home·End는 Radix 트리거(화살표 ↓ = 메뉴 열기)보다 먼저 잡는다
    e.preventDefault();
    e.stopPropagation();
    const target = cellAt(nr, nc);
    if (target) {
      focusOf(target).focus();
      return;
    }
    // 아직 그려지지 않은 행: 보이도록 스크롤하고, 그려지면 포커스한다 (아래 layout effect)
    pendingFocus.current = { row: nr, col: nc };
    setActive({ row: nr, col: nc });
    revealRow(nr);
  };
  /** 셀에 포커스가 들어오면 활성 셀을 맞춘다 (마우스 클릭·메뉴 닫힘 복귀 포함) */
  const onFocus = (e: React.FocusEvent<HTMLTableElement>) => {
    const cell = (e.target as HTMLElement).closest<HTMLTableCellElement>("td[data-row]");
    if (cell && tableRef.current?.contains(cell)) {
      setActive({ row: Number(cell.dataset.row), col: Number(cell.dataset.col) });
    }
  };

  return (
    <div ref={rootRef} data-slot="collection-grid" className={className}>
      <div
        className="group/grid overflow-x-auto overscroll-contain rounded-lg border border-line"
        onScroll={(e) => setScrolled(e.currentTarget.scrollLeft > 0)}
      >
        <table
          ref={tableRef}
          role="grid"
          aria-label={m.collection.grid.table}
          aria-rowcount={items.length + 1}
          aria-colcount={span}
          onKeyDownCapture={onKeyDownCapture}
          onFocus={onFocus}
          className="w-full min-w-190 table-fixed border-collapse text-ui"
        >
          <colgroup>
            <col style={{ width: widthOf("title") }} />
            {columns.map((c) => (
              <col key={c.key} style={{ width: widthOf(c.key) }} />
            ))}
            {addColumn ? <col className="w-10" /> : null}
          </colgroup>
          <thead role="rowgroup">
            <tr role="row" aria-rowindex={1}>
              <th
                scope="col"
                role="columnheader"
                aria-colindex={1}
                className={cn(th, titleTh, isPinEdgeIndex(0, pinCount) && scrolled && titleEdge)}
              >
                <Type {...ic} />
                {m.collection.grid.title}
                {resizer("title", m.collection.grid.title)}
              </th>
              {columns.map((c, i) => {
                const gi = i + 1;
                const isPinned = isPinnedIndex(gi, pinCount);
                const head = (
                  <button
                    type="button"
                    aria-label={m.collection.grid.propertyMenu(c.name)}
                    className={cn(
                      "-mx-1.5 inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5",
                      "hover:bg-active hover:text-primary force-hover:bg-active force-hover:text-primary",
                      focusRing,
                    )}
                  >
                    <PropertyIcon kind={c.kind} className="mr-0 text-tertiary" />
                    <span className="truncate">{c.name}</span>
                  </button>
                );
                return (
                  <th
                    key={c.key}
                    scope="col"
                    role="columnheader"
                    aria-colindex={i + 2}
                    className={cn(
                      th,
                      isPinned && pinnedTh,
                      isPinEdgeIndex(gi, pinCount) && scrolled && titleEdge,
                    )}
                    style={isPinned ? { left: lefts[gi] } : undefined}
                  >
                    {c.menu ? (
                      c.menu(head)
                    ) : (
                      <>
                        <PropertyIcon kind={c.kind} />
                        <span className="inline-block max-w-full truncate align-bottom">
                          {c.name}
                        </span>
                      </>
                    )}
                    {resizer(c.key, c.name)}
                  </th>
                );
              })}
              {addColumn ? (
                <th scope="col" role="columnheader" className={cn(th, "w-10 px-1")}>
                  {addColumn}
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody ref={bodyRef} role="rowgroup">
            {!items.length && empty ? (
              <tr role="row" aria-rowindex={2}>
                <td role="gridcell" colSpan={span} className="px-3 py-8">
                  {empty}
                </td>
              </tr>
            ) : null}
            {first > 0 ? <tr aria-hidden="true" style={{ height: first * rowH }} /> : null}
            {drawn.map((r, di) => (
              <GridRow
                key={r.id}
                item={r}
                ri={first + di}
                last={first + di === count - 1}
                columns={columns}
                scrolled={scrolled}
                pinCount={pinCount}
                lefts={lefts}
                hasAdd={!!addColumn}
                ctx={ctx}
              />
            ))}
            {last < count ? (
              <tr aria-hidden="true" style={{ height: (count - last) * rowH }} />
            ) : null}
          </tbody>
        </table>
        {!items.length && empty ? null : (
          <button
            type="button"
            onClick={onNew}
            className={cn(
              "flex min-h-9 w-full items-center gap-2 border-t border-line px-3 py-1 text-ui text-tertiary",
              // 표 바닥 줄은 늘 보인다(옅은 글자) — 숨기면 표 끝이 비어 보인다 (2026-11-20 사용자 요청).
              // 레코드가 하나도 없을 때는 빈 상태 블록이 대신한다
              "transition-[background-color,color] duration-(--dur-fast) hover:bg-hover hover:text-primary force-hover:bg-hover force-hover:text-primary",
              focusRing,
              "focus-visible:-outline-offset-2",
            )}
          >
            <Plus {...ic} className="size-4" />
            {m.collection.grid.newRecord}
          </button>
        )}
      </div>
    </div>
  );
}

/** 표 행 하나 (SYS-11) — 레코드 항목이 같고 열 목록이 같으면 다시 그리지 않는다. 편집한 행만 그린다 */
const GridRow = React.memo(function GridRow({
  item: r,
  ri,
  last,
  columns,
  scrolled,
  pinCount,
  lefts,
  hasAdd,
  ctx,
}: {
  item: RecordItem;
  ri: number;
  last: boolean;
  columns: GridColumn[];
  scrolled: boolean;
  /** 고정한 속성 칸 수 (제목 뒤 앞에서부터) */
  pinCount: number;
  /** 칸 색인별 sticky left(px) — 고정 칸만 쓴다 */
  lefts: number[];
  hasAdd: boolean;
  ctx: GridRowCtx;
}) {
  const m = useMessages();
  const name = r.title || m.collection.untitled;
  const builtinCell = (key: BuiltinKey) =>
    key === "status" ? (
      <StatusPicker
        label={m.collection.grid.statusOf(name)}
        value={r.status}
        options={ctx.statusOptions}
        color={r.statusColor}
        onChange={(st) => ctx.onStatusChange(r.id, st)}
      />
    ) : key === "assignee" ? (
      <AssigneePicker
        label={m.collection.grid.assigneeOf(name)}
        value={r.assignee}
        choices={ctx.assigneeChoices}
        onChange={(n) => ctx.onAssigneeChange(r.id, n)}
      />
    ) : key === "start" ? (
      <DatePicker
        kind="start"
        label={m.collection.grid.startOf(name)}
        value={r.start}
        onChange={(d) => ctx.onStartChange(r.id, d)}
      />
    ) : key === "due" ? (
      <DatePicker
        label={m.collection.grid.dueOf(name)}
        value={r.due}
        onChange={(d) => ctx.onDueChange(r.id, d)}
      />
    ) : (
      <TagCell item={r} name={name} editor={ctx.tagEditor?.(r.id)} />
    );
  return (
    <tr
      role="row"
      aria-rowindex={ri + 2}
      className={cn(
        "group/row h-9 transition-colors duration-(--dur-fast) hover:bg-hover force-hover:bg-hover",
        last && "[&>td]:border-b-0",
      )}
    >
      <td
        role="gridcell"
        aria-colindex={1}
        data-row={ri}
        data-col={0}
        className={cn(td, titleTd, isPinEdgeIndex(0, pinCount) && scrolled && titleEdge)}
      >
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={(e) => ctx.onOpen(r.id, e)}
            className={cn(
              "flex min-w-0 items-center gap-2 rounded-md text-left font-medium",
              // 체크리스트 개수가 제목 바로 뒤에 붙도록, 없으면 칸을 채워 누르기 쉽게
              !r.progress && "flex-1",
              !r.title && "text-tertiary",
              focusRing,
            )}
          >
            {r.emoji ? (
              <span aria-hidden className="shrink-0">
                <PageIcon icon={r.emoji} />
              </span>
            ) : (
              <FileText {...ic} className="size-4 shrink-0 text-tertiary" />
            )}
            <span className="min-w-0 truncate" title={name}>
              {name}
            </span>
          </button>
          {r.progress ? <ChecklistCount {...r.progress} className="mr-auto" /> : null}
          <IconButton
            label={m.collection.grid.openPage(name)}
            onClick={() => ctx.onOpenPage(r.id)}
            className="opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 force-hover:opacity-100"
          >
            <Maximize2 strokeWidth={1.5} />
          </IconButton>
        </div>
      </td>
      {columns.map((c, ci) => {
        const gi = ci + 1;
        const isPinned = isPinnedIndex(gi, pinCount);
        return (
          <td
            key={c.key}
            role="gridcell"
            aria-colindex={ci + 2}
            data-row={ri}
            data-col={ci + 1}
            className={cn(
              td,
              isPinned && stickyCell,
              isPinEdgeIndex(gi, pinCount) && scrolled && titleEdge,
            )}
            style={isPinned ? { left: lefts[gi] } : undefined}
          >
            {c.cell ? c.cell(r) : builtinCell(c.kind as BuiltinKey)}
          </td>
        );
      })}
      {hasAdd ? <td role="gridcell" className={td} /> : null}
    </tr>
  );
});

function TagCell({
  item,
  name,
  editor,
}: {
  item: RecordItem;
  name: string;
  editor?: React.ReactNode;
}) {
  const m = useMessages();
  const chips = item.tags.length ? (
    <span
      className="flex min-w-0 flex-nowrap gap-1 overflow-hidden"
      title={item.tags.map((t) => t.name).join(", ")}
    >
      {item.tags.map((t) => (
        <TagChip key={t.name} color={t.color}>
          {t.name}
        </TagChip>
      ))}
    </span>
  ) : (
    <EmptyValue />
  );
  if (!editor) return <span className="flex min-w-0 px-1">{chips}</span>;
  return (
    <Popover>
      <PopoverTrigger className={valueButton} aria-label={m.collection.grid.tagsOf(name)}>
        {chips}
      </PopoverTrigger>
      <PopoverContent className="w-70 p-2">{editor}</PopoverContent>
    </Popover>
  );
}

export { GridView, type GridViewProps };
