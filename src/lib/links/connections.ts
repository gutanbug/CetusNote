/**
 * 외부 링크 연결 타입 (external-links.md §5.4 · §6). 백엔드(Rust 커맨드)와 같은 모양을 쓴다.
 * 토큰은 여기에 없다 — 토큰은 OS 키체인에만 있다.
 */

/** 연결 종류 — Atlassian(Jira · Confluence) 또는 GitHub */
export type ConnectionKind = "atlassian" | "github";

/** 앱 설정에 남는 연결 목록 항목 (토큰 제외) */
export type Connection = {
  id: string;
  kind: ConnectionKind;
  /** Atlassian 사이트 주소 (https://acme.atlassian.net) */
  site?: string;
  email?: string;
  /** 확인된 계정 이름 (이메일 또는 로그인 이름) */
  account?: string;
  verifiedAt?: string;
};

/**
 * 추가 · 수정 폼의 입력. 수정할 때 `token`이 비면 저장된 토큰을 그대로 쓴다.
 * (`id`는 수정일 때만 있다.)
 */
export type ConnectionInput = {
  id?: string;
  kind: ConnectionKind;
  site?: string;
  email?: string;
  token?: string;
};

/** 가져오기·확인 실패 이유 (§6 `reason`) */
export type VerifyReason =
  "unauthorized" | "forbidden" | "notFound" | "network" | "rateLimited" | "unsupported" | "invalid";

/** `connection_verify` 결과 — 저장하지 않고 확인만 한다 */
export type VerifyResult = { ok: true; account: string } | { ok: false; reason: VerifyReason };

export const CONNECTION_KINDS: readonly ConnectionKind[] = ["atlassian", "github"];

/** 「토큰 만드는 곳」 주소 (§5.2) */
export const TOKEN_HELP_URL: Record<ConnectionKind, string> = {
  atlassian: "https://id.atlassian.com/manage-profile/security/api-tokens",
  github: "https://github.com/settings/tokens",
};
