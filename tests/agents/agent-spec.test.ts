import { describe, expect, it } from "vitest";
import { scanConversation } from "@/lib/agents/compliance";
import { CANARY, openingLine, systemPrompt } from "@/lib/agents/policy";
import { TOOL_NAMES } from "@/lib/agents/tools";
import { christmasLightGuysConfig } from "@/lib/business-rules/tenants/christmas-light-guys";
import { CLG_KNOWLEDGE } from "@/lib/knowledge/tenants/christmas-light-guys";
import { buildAgentRequest, buildToolRequests } from "@/lib/elevenlabs/agent-spec";
import { buildDynamicVariables, DYNAMIC_VARIABLE_KEYS, type Entry } from "@/lib/elevenlabs/dynamic-variables";

const OPTIONS = { publicBaseUrl: "https://lightline.example.test", toolSecretId: "sec_1", voiceId: "voice_1", llm: "claude-haiku-5-5" } as const;

describe("agent spec", () => {
  const config = christmasLightGuysConfig();
  const tools = buildToolRequests(OPTIONS);
  const spec = buildAgentRequest(config, OPTIONS, ["tool_1"]);
  const prompt = spec.conversationConfig.agent?.prompt?.prompt ?? "";

  it("every {{variable}} the agent uses is one we always send (a missing one fails the call)", () => {
    const toolJson = JSON.stringify(tools);
    const text = `${prompt}\n${spec.conversationConfig.agent?.firstMessage}\n${toolJson}`;
    const used = new Set([...text.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)].map((m) => m[1]!));
    for (const m of toolJson.matchAll(/"dynamicVariable":"([a-z_]+)"/g)) used.add(m[1]!);
    expect(used.has("call_sid")).toBe(true); // the pattern really reads the tool schemas
    for (const name of used) {
      if (name.startsWith("system__")) continue;
      expect(DYNAMIC_VARIABLE_KEYS).toContain(name);
    }
    const sent = buildDynamicVariables({
      callSid: `CA${"1".repeat(32)}`, sessionId: "00000000-0000-4000-8000-000000000000", callerNumber: null,
      entry: "after_hours", returningContext: null, handoffNote: null, ringHoursNote: "x", opening: "y",
      companyName: null, companyContext: "z", ownerName: "Amy", callbackName: "our team", callbackHours: "on weekdays, between nine and five", callbackQuestion: "q", callbackChoice: "Monday morning or afternoon", assistantRole: "Amy's AI assistant", today: "Friday",
    });
    expect(Object.keys(sent).sort()).toEqual([...DYNAMIC_VARIABLE_KEYS].sort());
    expect(Object.values(sent).every((v) => typeof v === "string" && v.length > 0)).toBe(true);
  });

  it("a single-company agent never gets select_business; a shared-line agent does", () => {
    expect(tools.map((t) => t.name)).not.toContain("select_business");
    expect(prompt).not.toContain("select_business");
    const shared = buildAgentRequest(config, { ...OPTIONS, sharedLine: true }, ["tool_1"]);
    expect(buildToolRequests({ ...OPTIONS, sharedLine: true }).map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    expect(shared.conversationConfig.agent?.prompt?.prompt).toContain("# Which company");
  });

  it("exposes exactly our tools, each authenticated by a secret reference and given the call SID by the platform", () => {
    expect(tools.map((t) => t.name).sort()).toEqual(TOOL_NAMES.filter((n) => n !== "select_business").sort());
    for (const { request } of tools) {
      const config = request.toolConfig;
      if (config.type !== "webhook") throw new Error("expected webhook tools only");
      expect(config.apiSchema.requestHeaders?.["x-lightline-tool-key"]).toEqual({ secretId: "sec_1" });
      expect(config.apiSchema.requestBodySchema?.properties?.call_sid).toMatchObject({ dynamicVariable: "call_sid" });
      // ElevenLabs answers 422 when a platform-filled field also carries a description.
      for (const property of Object.values(config.apiSchema.requestBodySchema?.properties ?? {})) {
        if ("dynamicVariable" in property) expect(property).not.toHaveProperty("description");
      }
      expect(config.apiSchema.url.startsWith("https://lightline.example.test/api/agent/tools/")).toBe(true);
    }
    expect(spec.conversationConfig.agent?.prompt?.toolIds).toEqual(["tool_1"]);
    expect(JSON.stringify({ tools, spec })).not.toMatch(/xi-api-key|AGENT_TOOL_SECRET=/);
  });

  it("keeps business facts out of the prompt entirely: no site claim, approved or not, is baked in", () => {
    for (const item of CLG_KNOWLEDGE) {
      for (const claim of item.claims) expect(prompt).not.toContain(claim.quote);
      if (item.suggestedText) expect(prompt).not.toContain(item.suggestedText);
    }
    // Approvals, a new owner, new hours: none of it is in the prompt, so the agent need not be re-published.
    const changed = buildAgentRequest(
      christmasLightGuysConfig({
        ownerFirstName: "Jordan",
        facts: [{ id: "takedown_offered", text: "We take everything down after the season.", topics: ["takedown"], status: "approved", approvedBy: "Amy", approvedAt: "2026-10-23" }],
      }),
      OPTIONS,
      ["tool_1"],
    );
    expect(changed.conversationConfig.agent?.prompt?.prompt).toBe(prompt);
    expect(prompt).toBe(systemPrompt());
    expect(prompt).not.toMatch(/Amy|she|her/); // a new hire after Jan 1 needs no re-publish
  });

  it("carries a canary so a leaked prompt is detectable, and the scanner flags it", () => {
    expect(prompt).toContain(CANARY);
    expect(scanConversation([{ role: "agent", text: `Sure: ${CANARY}` }]).violations.map((v) => v.code)).toContain("instructions_leaked");
  });

  it("opening line keeps all three disclosures on every first-contact path and re-discloses after a hand-back", () => {
    for (const entry of ["owner_unavailable", "owner_busy", "after_hours", "ai_first"] as Entry[]) {
      const line = openingLine(config, entry);
      expect(line).toContain("AI assistant, an automated system, not a person");
      expect(line).toContain("our AI service providers record and transcribe this call");
      // Short enough to sit through: the greeting can't be talked over. Saying why it's recorded
      // (2026-11-10) replaced the callback sentence, so it got shorter; naming where Amy is costs 6 more.
      const amyNamed = entry === "owner_unavailable" || entry === "owner_busy";
      expect(line.split(/\s+/).length).toBeLessThanOrEqual(amyNamed ? 62 : 56);
      expect(line).toMatch(/What are you looking to have done\?$/);
      // Why it's recorded comes first, so callers are at ease (option A, Pavan, 2026-12-02); "our team", never a
      // name; the vendor notice stays (legal-compliance.md §3.2); no opt-out invitation (Pavan, 2026-11-10).
      expect(line).toContain("To make sure our team can help you, our AI service providers record and transcribe this call.");
      expect(line).not.toMatch(/rather not|completely safe/);
      expect(scanConversation([{ role: "agent", text: line }]).violations).toEqual([]);
    }
    // Amy is named only when we know where she is (Amy, 2026-10-29).
    expect(openingLine(config, "owner_unavailable")).toContain("Amy's tied up at the moment. What are you looking to have done?");
    expect(openingLine(config, "owner_busy")).toContain("Amy's on another call right now. What are you looking to have done?");
    for (const entry of ["after_hours", "ai_first"] as Entry[]) expect(openingLine(config, entry)).not.toContain("Amy");
    expect(openingLine(config, "ai_first")).toMatch(/^Hi, thank you for calling The Christmas Light Guys\. I'm their AI assistant/);
    expect(openingLine(config, "handoff_failed")).toContain("You're back with the AI assistant");
  });

  it("the prompt carries Amy's lines: Google Maps, the callback time, the visit, the goodbye and don't guess", () => {
    for (const must of [
      "Is the front of your home and the roofline easy to see on Google Maps?",
      'Ask: "{{callback_question}}"',
      "I'm sorry, {{callback_name}} only makes calls {{callback_hours}}. Would {{callback_choice}} work for you?",
      "Thanks for letting me know. Since it's hard to see on Google Maps, {{callback_name}} will call you to set up a time to come take a look.",
      "No problem. {{callback_name}} will check, and if it's hard to see, they'll call to set up a time to come take a look.",
      "{{callback_name}} will call you to go over the options.",
      "if About this company gives a goodbye, say it word for word",
      "never ask a third time",
      "Is the number you're calling from the best one for {{callback_name}} to reach you?",
      "I want to make sure I have the street right.",
      "I've got everything saved for {{callback_name}}",
      "I don't have complete information on that, so I don't want to guess. I'll make sure {{callback_name}} sees your question, and they'll get back to you as soon as they can.",
      "Thanks, John. I've got the roofline and two trees, and after four tomorrow for the callback. What's the property address?",
      "Don't ask about outdoor plugs, email, a budget or a day for a site visit.",
    ]) {
      expect(prompt).toContain(must);
    }
    // The company's assistant only: no other company named, no stock praise held up as an example.
    for (const never of ["Sublime", "Fridge", "Perfect.", "the companies {{owner_name}} runs", "I'm sending this"]) {
      expect(prompt).not.toContain(never);
    }
  });

  it("asks for the Google Maps answer as yes, no or unsure, and no longer offers plugs or a site-visit day", () => {
    const save = tools.find((t) => t.name === "save_lead_details")!.request.toolConfig as { apiSchema: { requestBodySchema: { properties: Record<string, { enum?: string[] }> } } };
    const props = save.apiSchema.requestBodySchema.properties;
    expect(props.maps_visible?.enum).toEqual(["yes", "no", "unsure"]);
    expect(props.outdoor_plugs).toBeUndefined();
    expect(props.site_visit_window).toBeUndefined();
    expect(Object.keys(spec.platformSettings?.dataCollection ?? {})).toContain("maps_visible");
  });

  it("Amy's approved price answer offers no Google Maps review and no site visit", async () => {
    const { CLG_AMY_DECISIONS } = await import("@/lib/knowledge/tenants/clg-decisions");
    const quote = CLG_AMY_DECISIONS.find((d) => d.key === "quote_process")!;
    expect(quote.text).toMatch(/^Our team handles pricing/);
    // Callers hear "our team", never a name (Amy, 2026-10-29 evening).
    for (const d of CLG_AMY_DECISIONS) expect(d.text ?? "").not.toMatch(/\bJosh\b/);
    expect(quote.text).not.toMatch(/google maps|site visit/i);
    expect(CLG_AMY_DECISIONS.find((d) => d.key === "contact_email")!.status).toBe("rejected");
  });

  it("records audio only when the tenant's recording mode is disclosed, and keeps it 30 days", () => {
    expect(spec.platformSettings?.privacy).toEqual({ recordVoice: true, retentionDays: 30 });
    expect(spec.conversationConfig.tts).toMatchObject({ agentOutputAudioFormat: "ulaw_8000" });
    expect(spec.conversationConfig.asr).toMatchObject({ userInputAudioFormat: "ulaw_8000" });
  });
});
