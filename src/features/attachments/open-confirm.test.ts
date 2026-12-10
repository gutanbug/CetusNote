import { beforeEach, describe, expect, it, vi } from "vitest";
import { StorageError, type Storage } from "@/lib/storage";
import { openAttachment, openAttachmentConfirmed, openConfirmStore } from "./index";

function fakeStorage(openAsset: Storage["openAsset"]) {
  return { openAsset: vi.fn(openAsset) } as unknown as Storage & {
    openAsset: ReturnType<typeof vi.fn>;
  };
}

describe("열기 전 확인 (실행형 첨부)", () => {
  beforeEach(() => openConfirmStore.getState().close());

  it("실행형이라 거절되면 확인 대화상자를 연다. 예외는 던지지 않는다", async () => {
    const storage = fakeStorage(async () => {
      throw new StorageError("confirm_required", "확인이 필요해요");
    });
    await expect(openAttachment("assets/a/b-run.sh", storage)).resolves.toBeUndefined();
    expect(openConfirmStore.getState().path).toBe("assets/a/b-run.sh");
  });

  it("일반 파일은 바로 열고 대화상자를 열지 않는다", async () => {
    const storage = fakeStorage(async () => {});
    await openAttachment("assets/a/b-doc.pdf", storage);
    expect(storage.openAsset).toHaveBeenCalledWith("assets/a/b-doc.pdf");
    expect(openConfirmStore.getState().path).toBeNull();
  });

  it("다른 실패는 그대로 던진다 (대화상자를 열지 않음)", async () => {
    const storage = fakeStorage(async () => {
      throw new StorageError("not_found", "파일이 없어요");
    });
    await expect(openAttachment("assets/a/b-x.pdf", storage)).rejects.toMatchObject({
      code: "not_found",
    });
    expect(openConfirmStore.getState().path).toBeNull();
  });

  it("확인 뒤에는 confirmed 플래그를 실어 연다", async () => {
    const storage = fakeStorage(async () => {});
    await openAttachmentConfirmed("assets/a/b-run.sh", storage);
    expect(storage.openAsset).toHaveBeenCalledWith("assets/a/b-run.sh", true);
  });
});
