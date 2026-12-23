import { afterEach, describe, expect, it, vi } from "vitest";
import { api, type Trade } from "../api";
import { deleteTrade } from "./Modals";

const trade = { id: 7, ticker: "KO", side: "sell", shares: 10, price: 60, fee: 0, date: "2025-09-08", cost_known: 1, source: "trade" } as unknown as Trade;
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("deleting a trade", () => {
  it("asks first, naming the trade, and keeps it on Cancel", async () => {
    const ask = vi.fn(() => false), del = vi.spyOn(api, "deleteTrade").mockResolvedValue(undefined as never);
    vi.stubGlobal("confirm", ask);
    expect(await deleteTrade(trade, "KO")).toBe(false);
    expect(ask).toHaveBeenCalledWith("Delete the sell of 10 KO on 2025-09-08? This cannot be undone.");
    expect(del).not.toHaveBeenCalled();
    ask.mockReturnValue(true);
    expect(await deleteTrade(trade, "KO")).toBe(true);
    expect(del).toHaveBeenCalledWith(7);
  });
});
