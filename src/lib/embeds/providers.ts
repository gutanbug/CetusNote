// 웹 임베드(EDIT-46)의 서비스 판별과 주소 변환 (embeds.md §3.1, ADR-033).
// 순수 함수만 둔다 — 네트워크 · Tauri · 스토어를 모른다. 틀에 넣는 주소는 렌더할 때마다 `embedUrlFor`로 만든다.

export type EmbedProvider = "youtube" | "vimeo" | "figma" | "google" | "maps" | "spotify" | "web";
export type EmbedKind = "video" | "map" | "design" | "doc" | "music" | "web";
export type EmbedRatio = "16/9" | "4/3";
export type EmbedHeightPreset = "sm" | "md" | "lg";
/** 서비스 기본 크기. 사용자가 끈 높이(node attr `height`, px)가 있으면 그것이 이긴다 */
export type EmbedSize = { ratio?: EmbedRatio; height?: EmbedHeightPreset };

export type EmbedResolution =
  | {
      ok: true;
      url: string;
      provider: EmbedProvider;
      embedUrl: string;
      size: EmbedSize;
      known: boolean;
    }
  | { ok: false; reason: "invalid" | "unsupported" };

/** 사용자가 끌어서 정하는 높이의 범위 (CSS px). 노드 속성 `height`에만 쓴다 */
export const EMBED_HEIGHT_MIN = 160;
export const EMBED_HEIGHT_MAX = 1200;
/** 「작게 · 보통 · 크게」 메뉴와 키보드 기준 높이. 사용자가 고른 크기를 인라인 스타일로 적는 자리라 px를 쓴다 (토큰 규칙의 예외) */
export const EMBED_PRESET_PX: Record<EmbedHeightPreset, number> = { sm: 240, md: 384, lg: 560 };
/** 키보드 ↑↓ 한 칸 (CSS px). 4px 리듬의 배수 */
export const EMBED_RESIZE_STEP = 32;

const MAX_INPUT_LENGTH = 2048;

const SERVICE_NAMES: Record<EmbedProvider, { name: string; kind: EmbedKind }> = {
  youtube: { name: "YouTube", kind: "video" },
  vimeo: { name: "Vimeo", kind: "video" },
  figma: { name: "Figma", kind: "design" },
  google: { name: "Google", kind: "doc" },
  maps: { name: "Google Maps", kind: "map" },
  spotify: { name: "Spotify", kind: "music" },
  web: { name: "Web", kind: "web" },
};

/** 서비스 이름(브랜드 이름이라 번역하지 않는다) · 종류(아이콘 고르기용) */
export function providerInfo(provider: EmbedProvider): { name: string; kind: EmbedKind } {
  return SERVICE_NAMES[provider];
}

/** 높이 값을 허용 범위로 자른다. 숫자가 아니면 undefined (저장하지 않는다) */
export function clampEmbedHeight(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(EMBED_HEIGHT_MAX, Math.max(EMBED_HEIGHT_MIN, Math.round(value)));
}

/** 주소의 호스트 이름(www. 뺌). 자리 표시 · 원본 줄에 쓴다. 해석할 수 없으면 원래 글자 */
export function embedDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * 입력(주소 또는 iframe 코드)을 판별한다.
 * 받는 것: https 주소, 스킴 없는 도메인(`youtube.com/watch?v=…`은 https로 본다), `<iframe src="…">` 코드.
 */
export function resolveEmbed(input: string): EmbedResolution {
  const raw = extractInput(input);
  if (raw === null) return { ok: false, reason: "invalid" };
  const u = toUrl(withScheme(raw));
  if (!u) return { ok: false, reason: "invalid" };
  const reason = checkUrl(u);
  if (reason) return { ok: false, reason };
  const hit = classify(u);
  return {
    ok: true,
    url: u.href,
    provider: hit.provider,
    embedUrl: hit.embedUrl,
    size: hit.size,
    known: hit.provider !== "web",
  };
}

/**
 * 저장된 주소를 틀에 넣을 주소로 바꾼다. 렌더할 때마다 호출한다.
 * 검사를 통과하지 못하면 null — 호출자는 틀을 만들지 않는다.
 * 주소가 `provider`의 규칙에 맞지 않으면(손으로 고친 경우) 원래 주소를 그대로 쓴다.
 */
export function embedUrlFor(url: string, provider: EmbedProvider): string | null {
  const u = toUrl(withScheme(url));
  if (!u || checkUrl(u)) return null;
  const hit = classify(u);
  return hit.provider === provider ? hit.embedUrl : u.href;
}

/**
 * YouTube를 앱 안에서 거치는 루프백 틀 주소 (EDIT-46, ADR-033): `{origin}/yt/ID[?start=N]`.
 * id·start는 `embedUrlFor`가 만든 YouTube 틀 주소에서 읽는다. 틀 서버가 받는 형식(11자 id, 1~6자리 start)이
 * 아니거나 YouTube 주소가 아니면 null — 호출자는 직접 주소를 쓴다.
 */
export function youtubeFrameUrl(origin: string, url: string): string | null {
  const embed = embedUrlFor(url, "youtube");
  if (!embed) return null;
  const u = new URL(embed);
  if (u.hostname !== "www.youtube-nocookie.com" || !u.pathname.startsWith("/embed/")) return null;
  const id = u.pathname.slice("/embed/".length);
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
  const start = u.searchParams.get("start");
  if (start === null) return `${origin}/yt/${id}`;
  if (!/^\d{1,6}$/.test(start)) return null;
  return `${origin}/yt/${id}?start=${start}`;
}

/** YouTube 시작 시각 값을 초로 바꾼다. `90`, `90s`, `1m30s`, `1h2m3s` 허용 */
export function parseYouTubeStart(value: string | null | undefined): number | null {
  if (!value) return null;
  if (/^\d+$/.test(value)) return positiveOrNull(Number(value));
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value);
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  const total = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return positiveOrNull(total);
}

// ---------------------------------------------------------------------------
// 내부

function positiveOrNull(n: number): number | null {
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 입력에서 주소 글자를 꺼낸다. 길이 · 제어 문자 · 안쪽 공백은 거른다 */
function extractInput(input: string): string | null {
  let s = input.trim();
  if (!s || s.length > MAX_INPUT_LENGTH) return null;
  if (/<\s*iframe/i.test(s)) {
    const m = /(?:^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(s);
    if (!m) return null;
    s = (m[1] ?? m[2] ?? "").trim().replace(/&amp;/g, "&");
    if (!s) return null;
  }
  if (hasControlOrSpace(s)) return null;
  return s;
}

/** 안쪽 공백 · 제어 문자가 있으면 주소가 아니다 (URL 파서가 조용히 지우므로 미리 거른다) */
function hasControlOrSpace(s: string): boolean {
  if (/\s/.test(s)) return true;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** 스킴이 없고 도메인처럼 생긴 입력에만 https://를 붙인다 */
function withScheme(raw: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return raw;
  if (/^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#]|$)/i.test(raw)) return `https://${raw}`;
  return raw;
}

function toUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

/** 틀에 넣어도 되는 주소인지 본다. 거부 사유: 스킴 · 자격 증명 · 내부망 */
function checkUrl(u: URL): "unsupported" | null {
  if (u.protocol !== "https:") return "unsupported";
  if (u.username || u.password) return "unsupported";
  if (isBlockedHost(u.hostname)) return "unsupported";
  return null;
}

/** localhost · 루프백 · 사설망 · 링크 로컬 · 한 단어 호스트를 막는다. 호스트는 URL 파서가 정규화한 값 */
export function isBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h.includes(":")) {
    return (
      h === "::" ||
      h === "::1" ||
      /^f[cd]/.test(h) ||
      /^fe[89ab]/.test(h) ||
      h.startsWith("::ffff:")
    );
  }
  if (!h.includes(".")) return true;
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h.endsWith(".home.arpa")
  ) {
    return true;
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  return false;
}

function classify(u: URL): { provider: EmbedProvider; embedUrl: string; size: EmbedSize } {
  return (
    matchYouTube(u) ??
    matchVimeo(u) ??
    matchFigma(u) ??
    matchGoogle(u) ??
    matchMaps(u) ??
    matchSpotify(u) ?? { provider: "web", embedUrl: u.href, size: { height: "md" } }
  );
}

const segmentsOf = (u: URL) => u.pathname.split("/").filter(Boolean);

function matchYouTube(u: URL) {
  const host = u.hostname.toLowerCase();
  const hosts = [
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "youtube-nocookie.com",
    "www.youtube-nocookie.com",
    "youtu.be",
  ];
  if (!hosts.includes(host)) return null;
  const seg = segmentsOf(u);
  let id: string | null = null;
  if (host === "youtu.be") id = seg[0] ?? null;
  else if (seg[0] === "watch") id = u.searchParams.get("v");
  else if (["shorts", "embed", "live", "v"].includes(seg[0] ?? "")) id = seg[1] ?? null;
  if (!id || !/^[A-Za-z0-9_-]{6,32}$/.test(id)) return null;
  const start = parseYouTubeStart(u.searchParams.get("t") ?? u.searchParams.get("start"));
  const query = start ? `?start=${start}` : "";
  return {
    provider: "youtube" as const,
    embedUrl: `https://www.youtube-nocookie.com/embed/${id}${query}`,
    size: { ratio: "16/9" as const },
  };
}

function matchVimeo(u: URL) {
  const host = u.hostname.toLowerCase();
  if (!["vimeo.com", "www.vimeo.com", "player.vimeo.com"].includes(host)) return null;
  const seg = segmentsOf(u);
  const idx = seg.findIndex((s) => /^\d{5,}$/.test(s));
  if (idx < 0) return null;
  const id = seg[idx];
  // 비공개·숨김 영상은 주소 끝의 해시(/ID/해시) 또는 ?h=해시로 열린다
  const raw = seg[idx + 1] ?? u.searchParams.get("h") ?? "";
  const hash = /^[a-f0-9]{6,32}$/i.test(raw) ? raw : null;
  return {
    provider: "vimeo" as const,
    embedUrl: `https://player.vimeo.com/video/${id}${hash ? `?h=${hash}` : ""}`,
    size: { ratio: "16/9" as const },
  };
}

const FIGMA_PATHS = new Set(["file", "design", "proto", "board", "slides"]);

function matchFigma(u: URL) {
  const host = u.hostname.toLowerCase();
  if (!["figma.com", "www.figma.com", "embed.figma.com"].includes(host)) return null;
  const seg = segmentsOf(u);
  if (!FIGMA_PATHS.has(seg[0] ?? "") || !seg[1]) return null;
  const embed = new URL(u.href);
  embed.hostname = "embed.figma.com";
  if (!embed.searchParams.has("embed-host")) embed.searchParams.set("embed-host", "cetusnote");
  return { provider: "figma" as const, embedUrl: embed.href, size: { height: "lg" as const } };
}

function matchGoogle(u: URL) {
  const host = u.hostname.toLowerCase();
  if (host === "drive.google.com") {
    const m = /^\/file\/d\/([A-Za-z0-9_-]{10,})(?:\/|$)/.exec(u.pathname);
    if (!m) return null;
    return {
      provider: "google" as const,
      embedUrl: `https://drive.google.com/file/d/${m[1]}/preview`,
      size: { height: "lg" as const },
    };
  }
  if (host !== "docs.google.com") return null;
  // /u/<n>/ 는 구글 계정 번호(로그인 여러 개일 때)라서 무시한다
  const forms =
    /^\/forms(?:\/u\/\d+)?\/d\/((?:e\/)?[A-Za-z0-9_-]{10,})\/(?:viewform|edit)\/?$/.exec(
      u.pathname,
    );
  if (forms) {
    return {
      provider: "google" as const,
      embedUrl: `https://docs.google.com/forms/d/${forms[1]}/viewform?embedded=true`,
      size: { height: "lg" as const },
    };
  }
  const m =
    /^\/(document|spreadsheets|presentation)(?:\/u\/\d+)?\/d\/((?:e\/)?[A-Za-z0-9_-]{10,})(\/[^]*)?$/.exec(
      u.pathname,
    );
  if (!m) return null;
  const rest = m[3] ?? "";
  const size = { height: "lg" as const };
  // 게시 주소(/pub · /pubhtml)는 그대로 두고 embedded=true만 붙인다
  if (/\/pub(?:html)?\/?$/.test(rest)) {
    return {
      provider: "google" as const,
      embedUrl: `https://docs.google.com${u.pathname}?embedded=true`,
      size,
    };
  }
  return {
    provider: "google" as const,
    embedUrl: `https://docs.google.com/${m[1]}/d/${m[2]}/preview`,
    size,
  };
}

function matchMaps(u: URL) {
  const host = u.hostname.toLowerCase();
  if (!["google.com", "www.google.com", "maps.google.com"].includes(host)) return null;
  const seg = segmentsOf(u);
  if (seg[0] !== "maps") return null;
  const ratio = { ratio: "4/3" as const };
  // 좌표 주소: /maps/@위도,경도[,줌z] (줌은 선택)
  const at = /^@(-?\d{1,3}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)(?:,(\d{1,2}(?:\.\d+)?)z)?$/.exec(
    seg[1] ?? "",
  );
  if (at) {
    const lat = Number(at[1]);
    const lng = Number(at[2]);
    const zoom = at[3] === undefined ? null : Number(at[3]);
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || (zoom !== null && zoom > 21)) return null;
    const z = zoom === null ? "" : `&z=${at[3]}`;
    return {
      provider: "maps" as const,
      embedUrl: `https://maps.google.com/maps?q=${at[1]},${at[2]}${z}&output=embed`,
      size: ratio,
    };
  }
  // 지도 퍼가기 주소는 그대로 쓴다
  if (seg[1] === "embed" && u.searchParams.has("pb")) {
    return { provider: "maps" as const, embedUrl: u.href, size: ratio };
  }
  let q: string | null = null;
  if (seg[1] === "place" && seg[2]) q = safeDecode(seg[2]).replace(/\+/g, " ");
  else if (seg[1] === "search" && seg[2]) q = safeDecode(seg[2]).replace(/\+/g, " ");
  else if (seg.length === 1) q = u.searchParams.get("q");
  if (!q || !q.trim()) return null;
  return {
    provider: "maps" as const,
    embedUrl: `https://maps.google.com/maps?q=${encodeURIComponent(q.trim())}&output=embed`,
    size: ratio,
  };
}

const SPOTIFY_TYPES = new Set(["track", "album", "playlist", "episode", "show", "artist"]);

function matchSpotify(u: URL) {
  if (u.hostname.toLowerCase() !== "open.spotify.com") return null;
  const seg = segmentsOf(u).filter((s, i) => !(i === 0 && /^intl-[a-z]{2,3}$/.test(s)));
  if (seg[0] === "embed") seg.shift();
  const [type, id] = seg;
  if (!type || !id || !SPOTIFY_TYPES.has(type) || !/^[A-Za-z0-9]{6,40}$/.test(id)) return null;
  return {
    provider: "spotify" as const,
    embedUrl: `https://open.spotify.com/embed/${type}/${id}`,
    size: { height: type === "track" ? ("sm" as const) : ("md" as const) },
  };
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
