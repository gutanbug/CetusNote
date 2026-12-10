import { cn } from "@/lib/utils";

/**
 * 파일을 창 위로 끌고 왔을 때 가운데에 뜨는 안내 (EDIT-50). 클릭과 끌기를 막지 않는다(pointer-events-none).
 * 바탕은 앱 바탕색을 살짝 덮고, 테두리만 포인트 색을 쓴다. 전환은 토큰 기본 길이(--dur-fast)를 따르고,
 * 움직임 줄이기에서는 globals.css 규칙으로 멈춘다(이동 없이 불투명도만 바뀐다).
 *
 * 포커스는 뺏지 않는다(포커스 가능한 요소가 없다). 화면에 떠 있는 카드는 시각용이라 숨기고,
 * 상태는 sr-only 상태 영역(role="status")이 알린다. 영역은 보임 상태일 때만 문구를 가져서
 * 나타날 때 한 번 읽힌다.
 */
export function FileDropHint({
  visible,
  title,
  hint,
}: {
  visible: boolean;
  title: string;
  hint: string;
}) {
  return (
    <>
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-app/80 transition-opacity duration-(--dur-fast) ease-(--ease)",
          visible ? "opacity-100" : "opacity-0",
        )}
      >
        {/* 테두리 포인트 색: 드롭 대상이 「선택된」 상태라는 표시 (포인트 색 규칙의 선택 상태) */}
        <div className="max-w-100 rounded-lg border border-accent bg-popover px-6 py-4 text-center text-popover-foreground shadow-popover">
          <p className="text-ui font-medium">{title}</p>
          <p className="mt-1 text-caption text-muted-foreground">{hint}</p>
        </div>
      </div>
      <div role="status" aria-live="polite" className="sr-only">
        {visible ? `${title}. ${hint}` : ""}
      </div>
    </>
  );
}
