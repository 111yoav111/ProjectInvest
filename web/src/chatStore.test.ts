import { describe, expect, it } from "vitest";
import { byLine } from "./chatStore";

describe("byLine", () => {
  const q = { role: "user" }, tool = { role: "tool" };
  const a = (by: string | null) => ({ role: "assistant", by });
  it("names the AI once, under the last answer it wrote in a row", () => {
    const msgs = [q, a("Ollama · qwen3"), tool, a("Ollama · qwen3"), q, a("Claude Code · claude-haiku-5-5")];
    expect(msgs.map((_, i) => byLine(msgs, i))).toEqual([null, null, null, "Ollama · qwen3", null, "Claude Code · claude-haiku-5-5"]);
  });
  it("names each AI when the AI changes between answers, and nothing for answers saved before labels existed", () => {
    const msgs = [q, a("Ollama · qwen3"), a("Claude Code · sonnet"), q, a(null)];
    expect(msgs.map((_, i) => byLine(msgs, i))).toEqual([null, "Ollama · qwen3", "Claude Code · sonnet", null, null]);
  });
});
