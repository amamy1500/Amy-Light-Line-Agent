import { describe, expect, it } from "vitest";
import { elevenLabsConnector, REGISTER_CALL_TIMEOUT_MS } from "@/lib/agents/connector";
import { RegisterCallError } from "@/lib/elevenlabs/register-call";

/**
 * Dec 2, 2026: ElevenLabs took a little over 4 s to start a call, the old 4 s limit gave up, and the caller got
 * the record-a-message fallback instead of the assistant. Twilio waits 15 s for our TwiML, so the limit sits well
 * inside that, with room for our own database work first.
 */
describe("starting a call on the assistant", () => {
  it("waits long enough for a slow start, and well inside Twilio's 15 s", () => {
    expect(REGISTER_CALL_TIMEOUT_MS).toBeGreaterThanOrEqual(8_000);
    expect(REGISTER_CALL_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });

  it("a slow vendor still times out, as a timeout, so the caller gets the fallback rather than dead air", async () => {
    // A vendor that never answers: the request is abandoned at the limit given (short here, to keep the test fast).
    const never = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch;
    const original = globalThis.fetch;
    globalThis.fetch = never;
    try {
      const connector = elevenLabsConnector("test-key", 50);
      const attempt = connector.connect({
        agentId: "agent_test",
        from: "+15125550123",
        to: "+15125550101",
        dynamicVariables: {} as never,
        actionUrl: "https://example.test/api/voice/agent-ended",
      });
      await expect(attempt).rejects.toBeInstanceOf(RegisterCallError);
      await expect(attempt).rejects.toMatchObject({ kind: "timeout" });
    } finally {
      globalThis.fetch = original;
    }
  });
});
