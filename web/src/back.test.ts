import { describe, expect, it, vi } from "vitest";
import { backStep, openOnTop } from "./back";

describe("Android's back button", () => {
  it("closes what is open, then goes back a page, then leaves; it never steps around the lock", () => {
    expect(backStep({ locked: false, open: true, canGoBack: true })).toBe("close");
    expect(backStep({ locked: false, open: false, canGoBack: true })).toBe("page");
    expect(backStep({ locked: false, open: false, canGoBack: false })).toBe("leave");
    expect(backStep({ locked: true, open: true, canGoBack: true })).toBe("leave");
  });
  it("the window on top closes first, and its owner may keep it open", () => {
    const top = { dispatchEvent: vi.fn(() => false), close: vi.fn() }, under = { dispatchEvent: vi.fn(), close: vi.fn() };
    const doc = { querySelectorAll: () => [under, top], querySelector: () => null } as unknown as Document;
    openOnTop(doc)!();
    expect(top.dispatchEvent).toHaveBeenCalledOnce();
    expect(top.close).not.toHaveBeenCalled();
    expect(under.dispatchEvent).not.toHaveBeenCalled();
  });
});
