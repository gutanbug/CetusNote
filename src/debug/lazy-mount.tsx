import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * 화면 근처에 온 견본만 mount한다 (Debug 화면 전용).
 *
 * 모든 스토리를 한 번에 그리면 DOM 노드 114만 개 · JS 힙 3.6GB · 에디터 277개였다(2026-12-04 측정, 나란히 보기).
 * content-visibility는 그리기만 건너뛰고 React 트리와 DOM은 그대로 남기므로 메모리를 줄이지 못한다.
 *
 * - 스크롤 칸(`main`) 기준 위아래 MOUNT_MARGIN 안에 들어오면 mount한다.
 * - UNMOUNT_MARGIN 밖으로 나가면 지금 높이를 기억하고 unmount한다(자리는 그 높이로 남겨 스크롤이 튀지 않게).
 *   두 여백이 달라서 경계에서 붙였다 뗐다 하지 않는다.
 * - eager면 처음부터 mount하고 떼지 않는다(검색으로 몇 개만 남았을 때 · 스크린샷 도구가 바로 찾게).
 */
const MOUNT_MARGIN = "1200px 0px";
const UNMOUNT_MARGIN = "4000px 0px";
/** 높이를 모를 때의 자리 크기 (견본 블록 중간값 정도) */
const ESTIMATE_PX = 600;

export function LazyMount({
  id,
  className,
  eager = false,
  children,
}: {
  id?: string;
  className?: string;
  eager?: boolean;
  children: () => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  /** mount 여부 + unmount할 때 잰 높이(자리 크기) */
  const [view, setView] = useState<{ mounted: boolean; height: number | null }>({
    mounted: eager,
    height: null,
  });
  const mountedRef = useRef(eager);

  useEffect(() => {
    // eager는 렌더에서 바로 mount로 본다 (관찰하지 않는다)
    if (eager) return;
    const el = ref.current;
    if (!el) return;
    const root = el.closest("main");
    const set = (next: boolean) => {
      if (mountedRef.current === next) return;
      mountedRef.current = next;
      setView((v) => ({
        mounted: next,
        height: next ? v.height : el.getBoundingClientRect().height,
      }));
    };
    const near = new IntersectionObserver(([e]) => e?.isIntersecting && set(true), {
      root,
      rootMargin: MOUNT_MARGIN,
    });
    const far = new IntersectionObserver(([e]) => e && !e.isIntersecting && set(false), {
      root,
      rootMargin: UNMOUNT_MARGIN,
    });
    near.observe(el);
    far.observe(el);
    return () => {
      near.disconnect();
      far.disconnect();
    };
  }, [eager]);

  const mounted = eager || view.mounted;
  return (
    <div
      ref={ref}
      id={id}
      className={className}
      data-lazy={mounted ? "mounted" : "placeholder"}
      style={mounted ? undefined : { height: view.height ?? ESTIMATE_PX }}
    >
      {mounted ? children() : null}
    </div>
  );
}
