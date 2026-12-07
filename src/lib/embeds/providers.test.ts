import { describe, expect, it } from "vitest";
import {
  clampEmbedHeight,
  embedDomain,
  embedUrlFor,
  EMBED_HEIGHT_MAX,
  EMBED_HEIGHT_MIN,
  isBlockedHost,
  parseYouTubeStart,
  providerInfo,
  resolveEmbed,
  youtubeFrameUrl,
} from "./providers";

function ok(input: string) {
  const r = resolveEmbed(input);
  if (!r.ok) throw new Error(`expected ok for ${input}: ${r.reason}`);
  return r;
}

describe("resolveEmbed — YouTube", () => {
  it("watch 주소를 nocookie 임베드로 바꾼다", () => {
    const r = ok("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(r.provider).toBe("youtube");
    expect(r.embedUrl).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    expect(r.size).toEqual({ ratio: "16/9" });
    expect(r.known).toBe(true);
  });
  it("youtu.be · shorts · embed 형식", () => {
    expect(ok("https://youtu.be/dQw4w9WgXcQ").embedUrl).toBe(
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    );
    expect(ok("https://www.youtube.com/shorts/dQw4w9WgXcQ").embedUrl).toBe(
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    );
    expect(ok("https://www.youtube.com/embed/dQw4w9WgXcQ").embedUrl).toBe(
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    );
  });
  it("t= 초 단위와 1m30s 형식을 start로 옮긴다", () => {
    expect(ok("https://youtu.be/dQw4w9WgXcQ?t=90").embedUrl).toMatch(/\?start=90$/);
    expect(ok("https://youtu.be/dQw4w9WgXcQ?t=1m30s").embedUrl).toMatch(/\?start=90$/);
    expect(ok("https://www.youtube.com/watch?v=dQw4w9WgXcQ&start=45").embedUrl).toMatch(
      /\?start=45$/,
    );
  });
  it("시작 시각이 없거나 0이면 start를 붙이지 않는다", () => {
    expect(ok("https://youtu.be/dQw4w9WgXcQ?t=0").embedUrl).not.toContain("start=");
  });
  it("ID 자리에 이상한 글자가 있으면 웹으로 넣는다", () => {
    const r = ok("https://www.youtube.com/watch?v=<script>");
    expect(r.provider).toBe("web");
    expect(r.known).toBe(false);
  });
  it("홈 페이지처럼 영상이 아닌 주소는 웹이다", () => {
    expect(ok("https://www.youtube.com/feed/trending").provider).toBe("web");
  });
});

describe("resolveEmbed — 다른 서비스", () => {
  it("Vimeo 숫자 ID를 player 주소로 바꾼다", () => {
    const r = ok("https://vimeo.com/76979871");
    expect(r.provider).toBe("vimeo");
    expect(r.embedUrl).toBe("https://player.vimeo.com/video/76979871");
    expect(r.size).toEqual({ ratio: "16/9" });
  });
  it("Figma는 호스트만 바꾸고 embed-host를 붙인다", () => {
    const r = ok("https://www.figma.com/file/AbC123/Name?node-id=1-2");
    expect(r.provider).toBe("figma");
    expect(r.embedUrl).toBe(
      "https://embed.figma.com/file/AbC123/Name?node-id=1-2&embed-host=cetusnote",
    );
    expect(r.size).toEqual({ height: "lg" });
  });
  it("Figma embed-host를 두 번 붙이지 않는다", () => {
    const once = embedUrlFor("https://www.figma.com/design/AbC123/x", "figma");
    expect(once).toBe("https://embed.figma.com/design/AbC123/x?embed-host=cetusnote");
    expect(embedUrlFor(once ?? "", "figma")).toBe(once);
  });
  it("Figma 다른 경로는 웹이다", () => {
    expect(ok("https://www.figma.com/community").provider).toBe("web");
  });
  it("Google 문서류는 /preview로 바꾼다", () => {
    const r = ok("https://docs.google.com/document/d/1aBcDeFgHiJkLmNoPqRsT/edit");
    expect(r.provider).toBe("google");
    expect(r.embedUrl).toBe("https://docs.google.com/document/d/1aBcDeFgHiJkLmNoPqRsT/preview");
  });
  it("Google 게시 주소는 embedded=true를 붙인다", () => {
    const r = ok("https://docs.google.com/spreadsheets/d/e/2PACX-1vAbCdEfGhIjK/pubhtml");
    expect(r.embedUrl).toBe(
      "https://docs.google.com/spreadsheets/d/e/2PACX-1vAbCdEfGhIjK/pubhtml?embedded=true",
    );
  });
  it("Google Drive 파일과 폼", () => {
    expect(
      ok("https://drive.google.com/file/d/1aBcDeFgHiJkLmNoPqRsT/view?usp=sharing").embedUrl,
    ).toBe("https://drive.google.com/file/d/1aBcDeFgHiJkLmNoPqRsT/preview");
    expect(ok("https://docs.google.com/forms/d/e/1FAIpQLSfAbCdEfGhIj/viewform").embedUrl).toBe(
      "https://docs.google.com/forms/d/e/1FAIpQLSfAbCdEfGhIj/viewform?embedded=true",
    );
  });
  it("Google 지도 퍼가기 주소는 그대로 쓴다", () => {
    const r = ok("https://www.google.com/maps/embed?pb=!1m18!1m12");
    expect(r.provider).toBe("maps");
    expect(r.embedUrl).toBe("https://www.google.com/maps/embed?pb=!1m18!1m12");
    expect(r.size).toEqual({ ratio: "4/3" });
  });
  it("Google 지도 장소와 검색 주소는 output=embed 형식으로 바꾼다", () => {
    expect(ok("https://www.google.com/maps/place/Seoul+Station").embedUrl).toBe(
      "https://maps.google.com/maps?q=Seoul%20Station&output=embed",
    );
    expect(ok("https://www.google.com/maps?q=%EA%B0%95%EB%82%A8").embedUrl).toBe(
      "https://maps.google.com/maps?q=%EA%B0%95%EB%82%A8&output=embed",
    );
  });
  it("짧은 지도 주소는 웹으로 넣는다", () => {
    expect(ok("https://maps.app.goo.gl/AbCdEf123").provider).toBe("web");
  });
  it("Spotify 트랙은 낮은 틀, 앨범은 보통 틀", () => {
    const track = ok("https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=abc");
    expect(track.provider).toBe("spotify");
    expect(track.embedUrl).toBe("https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC");
    expect(track.size).toEqual({ height: "sm" });
    const album = ok("https://open.spotify.com/intl-ko/album/1AbCdEfGhIjKlMnOpQrStU");
    expect(album.embedUrl).toBe("https://open.spotify.com/embed/album/1AbCdEfGhIjKlMnOpQrStU");
    expect(album.size).toEqual({ height: "md" });
  });
});

describe("resolveEmbed — 입력 형태", () => {
  it("iframe 코드에서 src를 꺼낸다 (큰따옴표 · 작은따옴표)", () => {
    const a = ok('<iframe width="560" src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>');
    expect(a.provider).toBe("youtube");
    const b = ok("<iframe src='https://vimeo.com/76979871' allowfullscreen></iframe>");
    expect(b.provider).toBe("vimeo");
  });
  it("iframe의 &amp;를 &로 되돌린다", () => {
    const r = ok('<iframe src="https://www.figma.com/file/AbC123/x?a=1&amp;b=2"></iframe>');
    expect(r.url).toContain("a=1&b=2");
  });
  it("iframe src가 이미 embed 주소면 서비스를 알아본다", () => {
    expect(ok("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ").provider).toBe("youtube");
    expect(ok("https://player.vimeo.com/video/76979871").provider).toBe("vimeo");
    expect(ok("https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC").provider).toBe(
      "spotify",
    );
  });
  it("iframe에 src가 없으면 거부한다", () => {
    expect(resolveEmbed("<iframe width=100></iframe>")).toEqual({ ok: false, reason: "invalid" });
  });
  it("스킴 없는 도메인은 https로 본다", () => {
    const r = ok("youtube.com/watch?v=dQw4w9WgXcQ");
    expect(r.url).toBe("https://youtube.com/watch?v=dQw4w9WgXcQ");
    expect(r.provider).toBe("youtube");
  });
  it("앞뒤 공백은 지운다", () => {
    expect(ok("   https://example.com/a  ").url).toBe("https://example.com/a");
  });
  it("유니코드 도메인과 경로를 받는다", () => {
    const r = ok("https://한국.example/노트?q=검색");
    expect(r.provider).toBe("web");
    expect(r.url.startsWith("https://xn--")).toBe(true);
  });
  it("일반 웹 주소는 web이고 그대로 넣는다", () => {
    const r = ok("https://example.com/page?x=1#top");
    expect(r).toMatchObject({ provider: "web", known: false, size: { height: "md" } });
    expect(r.embedUrl).toBe("https://example.com/page?x=1#top");
  });
});

describe("resolveEmbed — 거부", () => {
  it.each([
    ["빈 문자열", ""],
    ["공백만", "   "],
    ["http://", "http://example.com/"],
    ["javascript:", "javascript:alert(1)"],
    ["data:", "data:text/html,<script>alert(1)</script>"],
    ["file:", "file:///etc/passwd"],
    ["ftp:", "ftp://example.com/a"],
    ["자격 증명", "https://user:pw@example.com/"],
    ["사용자 이름만", "https://user@example.com/"],
    ["루프백 IPv4", "https://127.0.0.1/"],
    ["루프백 십진수", "https://2130706433/"],
    ["루프백 16진수", "https://0x7f.0.0.1/"],
    ["사설망 10.x", "https://10.1.2.3/"],
    ["사설망 192.168", "https://192.168.0.10/"],
    ["링크 로컬", "https://169.254.169.254/latest/meta-data"],
    ["IPv6 루프백", "https://[::1]/"],
    ["IPv6 고유 로컬", "https://[fd00::1]/"],
    ["localhost", "https://localhost:3000/"],
    ["localhost 하위", "https://app.localhost/"],
    ["한 단어 호스트", "https://intranet/"],
    ["내부 도메인", "https://wiki.internal/"],
    ["프로토콜 상대", "//example.com/a"],
    ["안쪽 공백", "https://exa mple.com/"],
    ["줄바꿈", "https://example.com/\n<script>"],
    ["너무 긴 입력", `https://example.com/${"a".repeat(3000)}`],
  ])("%s", (_name, input) => {
    expect(resolveEmbed(input).ok).toBe(false);
  });
  it("스킴 문제는 unsupported, 파싱 실패는 invalid", () => {
    expect(resolveEmbed("http://example.com")).toEqual({ ok: false, reason: "unsupported" });
    expect(resolveEmbed("https://")).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("isBlockedHost", () => {
  it("공인 주소는 막지 않는다", () => {
    expect(isBlockedHost("8.8.8.8")).toBe(false);
    expect(isBlockedHost("172.32.0.1")).toBe(false);
    expect(isBlockedHost("example.co.kr")).toBe(false);
  });
  it("172.16~31 대역은 막는다", () => {
    expect(isBlockedHost("172.16.0.1")).toBe(true);
    expect(isBlockedHost("172.31.255.1")).toBe(true);
  });
});

describe("embedUrlFor", () => {
  it("저장된 주소를 서비스 규칙으로 틀 주소로 만든다", () => {
    expect(embedUrlFor("https://youtu.be/dQw4w9WgXcQ?t=30", "youtube")).toBe(
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=30",
    );
  });
  it("검사를 통과하지 못하면 null", () => {
    expect(embedUrlFor("http://example.com", "web")).toBeNull();
    expect(embedUrlFor("https://127.0.0.1/", "web")).toBeNull();
  });
  it("규칙에 맞지 않으면 원래 주소를 그대로 쓴다", () => {
    expect(embedUrlFor("https://example.com/a", "youtube")).toBe("https://example.com/a");
  });
});

describe("parseYouTubeStart", () => {
  it.each([
    ["90", 90],
    ["90s", 90],
    ["1m30s", 90],
    ["1h2m3s", 3723],
    ["2m", 120],
    ["0", null],
    ["", null],
    ["abc", null],
    ["1x", null],
  ])("%s → %s", (input, expected) => {
    expect(parseYouTubeStart(input)).toBe(expected);
  });
});

describe("clampEmbedHeight · embedDomain · providerInfo", () => {
  it("높이는 160~1200으로 자르고 정수로 만든다", () => {
    expect(clampEmbedHeight(10)).toBe(EMBED_HEIGHT_MIN);
    expect(clampEmbedHeight(5000)).toBe(EMBED_HEIGHT_MAX);
    expect(clampEmbedHeight(300.6)).toBe(301);
    expect(clampEmbedHeight(Number.NaN)).toBeUndefined();
    expect(clampEmbedHeight("300")).toBeUndefined();
  });
  it("도메인에서 www.를 뺀다", () => {
    expect(embedDomain("https://www.example.com/a")).toBe("example.com");
    expect(embedDomain("not a url")).toBe("not a url");
  });
  it("서비스 이름은 브랜드 이름 그대로다", () => {
    expect(providerInfo("maps")).toEqual({ name: "Google Maps", kind: "map" });
    expect(providerInfo("spotify").kind).toBe("music");
  });
});

describe("youtubeFrameUrl (EDIT-46, ADR-033)", () => {
  const origin = "http://127.0.0.1:5555";
  const id = "dQw4w9WgXcQ";

  it("루프백 틀 주소를 만든다 (id만, 시작 시각 있으면 붙인다)", () => {
    expect(youtubeFrameUrl(origin, `https://youtu.be/${id}`)).toBe(`${origin}/yt/${id}`);
    expect(youtubeFrameUrl(origin, `https://www.youtube.com/watch?v=${id}&t=90`)).toBe(
      `${origin}/yt/${id}?start=90`,
    );
    expect(youtubeFrameUrl(origin, `https://youtu.be/${id}?t=1m30s`)).toBe(
      `${origin}/yt/${id}?start=90`,
    );
  });

  it("서버가 받지 않는 형식이면 null — 직접 주소를 쓴다", () => {
    // 11자가 아닌 id
    expect(youtubeFrameUrl(origin, "https://youtube.com/watch?v=abcdefghij")).toBeNull();
    expect(youtubeFrameUrl(origin, "https://youtube.com/watch?v=abcdefghijklmnop")).toBeNull();
    // 7자리 이상 시작 시각
    expect(youtubeFrameUrl(origin, `https://youtu.be/${id}?t=1234567`)).toBeNull();
    // YouTube가 아닌 주소
    expect(youtubeFrameUrl(origin, "https://vimeo.com/123456789")).toBeNull();
    expect(youtubeFrameUrl(origin, "not a url")).toBeNull();
  });
});

describe("제공자 주소 형태 (EMBED-§3 보강)", () => {
  it("Vimeo 비공개 해시를 ?h=로 살린다", () => {
    expect(ok("https://vimeo.com/123456789/abcdef1234").embedUrl).toBe(
      "https://player.vimeo.com/video/123456789?h=abcdef1234",
    );
    expect(ok("https://player.vimeo.com/video/123456789?h=abcdef1234").embedUrl).toBe(
      "https://player.vimeo.com/video/123456789?h=abcdef1234",
    );
    expect(ok("https://vimeo.com/123456789?h=abcdef1234").embedUrl).toBe(
      "https://player.vimeo.com/video/123456789?h=abcdef1234",
    );
    // 해시가 아닌 뒷부분은 버린다
    expect(ok("https://vimeo.com/123456789/comments").embedUrl).toBe(
      "https://player.vimeo.com/video/123456789",
    );
  });

  it("Google 계정 번호 /u/n/ 과 Forms 편집 주소를 받는다", () => {
    expect(ok("https://docs.google.com/document/u/0/d/1aBcDeFgHiJkLmNoPqRsT/edit").embedUrl).toBe(
      "https://docs.google.com/document/d/1aBcDeFgHiJkLmNoPqRsT/preview",
    );
    expect(
      ok("https://docs.google.com/spreadsheets/u/2/d/1aBcDeFgHiJkLmNoPqRsT/edit#gid=0").embedUrl,
    ).toBe("https://docs.google.com/spreadsheets/d/1aBcDeFgHiJkLmNoPqRsT/preview");
    expect(ok("https://docs.google.com/forms/d/1aBcDeFgHiJkLmNoPqRsT/edit").embedUrl).toBe(
      "https://docs.google.com/forms/d/1aBcDeFgHiJkLmNoPqRsT/viewform?embedded=true",
    );
  });

  it("Google 지도 좌표 주소 @위도,경도[,줌z]를 받고 범위를 검사한다", () => {
    const r = ok("https://www.google.com/maps/@37.5665,126.9780,15z");
    expect(r.provider).toBe("maps");
    expect(r.embedUrl).toBe("https://maps.google.com/maps?q=37.5665,126.9780&z=15&output=embed");
    expect(ok("https://www.google.com/maps/@37.5665,126.9780").embedUrl).toBe(
      "https://maps.google.com/maps?q=37.5665,126.9780&output=embed",
    );
    expect(ok("https://www.google.com/maps/@91,126.9780,15z").provider).toBe("web");
    expect(ok("https://www.google.com/maps/@37.5665,181,15z").provider).toBe("web");
    expect(ok("https://www.google.com/maps/@37.5665,126.9780,22z").provider).toBe("web");
  });
});
