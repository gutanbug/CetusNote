import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { StatusChip } from "@/components/ui/status-chip";
import { useMessages } from "@/lib/i18n";
import type { Connection, ConnectionKind } from "@/lib/links/connections";
import { cn } from "@/lib/utils";
import { Ellipsis, GitBranch, Layers, Pencil, Unlink } from "lucide-react";

export type ConnectionListItem = Connection & {
  /** 「확인 필요」: 토큰이 만료됐거나 권한이 바뀌어 다시 확인해야 한다. 없으면 verifiedAt으로 정한다 */
  status?: "connected" | "check";
};

export type ConnectionListProps = {
  connections: ConnectionListItem[];
  onAdd: (kind: ConnectionKind) => void;
  onEdit: (id: string) => void;
  /** 확인 대화상자는 화면이 맡는다 */
  onRemove: (id: string) => void;
  className?: string;
};

const hostOf = (site?: string) => {
  if (!site) return null;
  try {
    return new URL(site).host;
  } catch {
    return site;
  }
};

/**
 * PG-ConnectionList — 설정 › 연결 목록 (SET-08, external-links §5.2).
 * 연결마다 서비스 아이콘 · 이름 · 계정 · 상태 · ⋯(수정 · 연결 끊기). 비었으면 한 줄 설명과 추가 버튼 두 개.
 * GitHub 연결은 하나만 두므로 이미 있으면 「GitHub 연결」을 끈다.
 */
export function ConnectionList({
  connections,
  onAdd,
  onEdit,
  onRemove,
  className,
}: ConnectionListProps) {
  const t = useMessages().page.connection;
  const hasGithub = connections.some((c) => c.kind === "github");

  const addButtons = (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="secondary" onClick={() => onAdd("atlassian")}>
        {t.addAtlassian}
      </Button>
      <Button size="sm" variant="secondary" disabled={hasGithub} onClick={() => onAdd("github")}>
        {t.addGithub}
      </Button>
    </div>
  );

  if (connections.length === 0) {
    return (
      <div
        data-slot="connection-list"
        data-empty
        className={cn("grid justify-items-start gap-3", className)}
      >
        <p className="text-ui text-secondary">{t.empty}</p>
        {addButtons}
      </div>
    );
  }

  return (
    <div data-slot="connection-list" className={cn("grid gap-3", className)}>
      <ul aria-label={t.listLabel} className="grid">
        {connections.map((c) => {
          const status = c.status ?? (c.verifiedAt ? "connected" : "check");
          const name = c.kind === "github" ? t.kind.github : (hostOf(c.site) ?? t.kind.atlassian);
          const Icon = c.kind === "github" ? GitBranch : Layers;
          return (
            <li
              key={c.id}
              data-slot="connection-row"
              data-kind={c.kind}
              data-status={status}
              className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0"
            >
              <span
                aria-hidden
                className="grid size-8 shrink-0 place-items-center rounded-md bg-subtle text-secondary"
              >
                <Icon strokeWidth={1.5} className="size-4" />
              </span>
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="truncate text-ui font-medium text-primary">{name}</span>
                <span className="truncate text-caption text-secondary">
                  {c.account ?? c.email ?? ""}
                </span>
              </span>
              <StatusChip
                status={status === "connected" ? t.connected : t.needsCheck}
                color={status === "connected" ? "green" : "orange"}
              />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton label={t.menu} noTooltip>
                    <Ellipsis strokeWidth={1.5} />
                  </IconButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    icon={<Pencil strokeWidth={1.5} />}
                    onSelect={() => onEdit(c.id)}
                  >
                    {t.edit}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    icon={<Unlink strokeWidth={1.5} />}
                    variant="danger"
                    onSelect={() => onRemove(c.id)}
                  >
                    {t.remove}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          );
        })}
      </ul>
      {addButtons}
    </div>
  );
}
