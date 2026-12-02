import { beforeAll, describe, expect, it } from "vitest";
import { scanConversation } from "@/lib/agents/compliance";
import { simulatorConnector } from "@/lib/agents/connector";
import { runTool } from "@/lib/agents/gateway";
import {
  dontGuessLine,
  MAPS_QUESTION,
  offTopicCloseLine,
  offTopicRedirectLine,
  VOICEMAIL_CLOSE,
  VOICEMAIL_GO_AHEAD,
  VOICEMAIL_OFFER,
} from "@/lib/agents/lines";
import { systemPrompt } from "@/lib/agents/policy";
import { christmasLightGuysConfig } from "@/lib/business-rules/tenants/christmas-light-guys";
import { claimPendingAlerts, seedChristmasLightGuys, type PendingAlert, type Queryable } from "@/lib/db";
import { getCallContext } from "@/lib/db/agent";
import { loadActiveConfig } from "@/lib/db/config";
import { openPglite } from "@/lib/db/pglite";
import { asrKeywords, buildAgentRequest } from "@/lib/elevenlabs/agent-spec";
import { renderAlert } from "@/lib/server/alerts";
import { handleInbound, type VoiceDeps } from "@/lib/server/voice";

// What the live calls of 2026-11-09 to 11-12 showed (Pavan, 2026-11-16): the assistant talked over callers at
// its two-part questions, jumped in before a caller asked, shut down a playful caller, flagged a timer question
// URGENT "for Amy", asked a current customer the Google Maps question, and emailed him as a "New customer".
const BASE = "https://clg.example.test";
const LINE = "+15125550101";
const NIGHT = new Date("2026-10-21T04:00:00Z"); // Tue 11:00 pm in Austin
const prompt = systemPrompt();

describe("callers can leave a message (Pavan, 2026-12-02; policy 5.6)", () => {
  it("says Pavan's approved lines word for word, and promises no time", () => {
    expect(prompt).toContain("# Leaving a message");
    for (const line of [VOICEMAIL_GO_AHEAD, VOICEMAIL_OFFER, VOICEMAIL_CLOSE]) {
      expect(prompt).toContain(line);
      expect(scanConversation([{ role: "agent", text: line }]).violations).toEqual([]);
      expect(line).not.toMatch(/Amy|Josh|minute|today|tonight|tomorrow/i);
    }
  });

  it("offers it once to a caller losing patience, and never to a sales pitch", () => {
    const section = prompt.slice(prompt.indexOf("# Leaving a message"), prompt.indexOf("# Getting {{owner_name}}"));
    expect(section).toMatch(/don't want to talk to an AI or a robot/);
    expect(section).toMatch(/Offer it once/);
    expect(section).toMatch(/If no, don't offer again/);
    expect(section).toMatch(/robocall, a sales pitch or a vendor/);
    // "A message for Amy" is not "let me talk to Amy".
    expect(section).toMatch(/no transfer_to_amy/);
  });

  it("listens to the end, asks nothing after, and still flags danger", () => {
    const section = prompt.slice(prompt.indexOf("# Leaving a message"), prompt.indexOf("# Getting {{owner_name}}"));
    expect(section).toMatch(/Don't interrupt and don't ask anything/);
    expect(section).toMatch(/use skip_turn/);
    expect(section).toMatch(/follow Safety and flag_urgent as usual, even mid-message/);
    expect(section).toMatch(/Never ask for any of these/);
    expect(section).toMatch(/Only if their number is unknown/);
    expect(section).toMatch(/No "anything else" question and no recap/);
    // "Just have someone call me" now points at the message.
    expect(prompt).toMatch(/"Just have someone call me": respect it\. Offer the message/);
  });
});

describe("the assistant lets callers talk", () => {
  it("ends every turn on its question, and the Google Maps question is a plain yes-or-no", () => {
    expect(prompt).toContain("End every turn on your question and say nothing after it.");
    expect(prompt).toContain("That question ends your turn: say whether the area is covered only after they answer.");
    // The old either-or was answered "Yes" halfway through, cutting the assistant off.
    expect(MAPS_QUESTION).toMatch(/\?$/);
    expect(MAPS_QUESTION).not.toMatch(/\bor\b/);
    expect(prompt).toContain(MAPS_QUESTION);
    expect(prompt).not.toContain("mostly hidden by trees");
  });

  it("waits while a caller is getting to the question, with no disclaimer first", () => {
    expect(prompt).toContain('Say at most "Sure, go ahead." and wait.');
    expect(prompt).toMatch(/never add a disclaimer \("I can't give repair advice, but…"\) before you've heard it/);
  });

  it("offers only the computed callback times, so Friday's 'tomorrow' is never offered", () => {
    expect(prompt).toContain("Offer only the times in {{callback_choice}}, in those words.");
  });

  it("is told to grade itself on patience, urgent calls and off-topic callers", () => {
    const spec = buildAgentRequest(christmasLightGuysConfig(), { publicBaseUrl: BASE, toolSecretId: "s", voiceId: "v", llm: "claude-haiku-5-5" }, ["t"]);
    const ids = spec.platformSettings?.evaluation?.criteria?.map((c) => c.id) ?? [];
    expect(ids).toEqual(expect.arrayContaining(["brief_turns", "patient", "urgent_only_for_problems", "playful_redirect", "maps_asked"]));
  });
});

describe("a caller who plays around", () => {
  it("on any topic: listens first, plays along honestly as an AI, then is brought back; twice, a short redirect; three times, a kind close", () => {
    const section = prompt.slice(prompt.indexOf("# When a caller plays around or goes off topic"), prompt.indexOf("# Getting {{owner_name}}"));
    expect(section).toContain("Whatever the topic, the same three steps");
    // Pavan, 2026-11-16: "keep your ears listening" — an odd word may be a mishearing, and a customer is never a joker.
    expect(section).toContain("1. Listen first.");
    expect(section).toContain("Never treat a real customer as a joker.");
    // Honest humor about being an AI ("I'd give one a spin, but I don't have any hands"), never a made-up experience.
    expect(section).toContain("The best jokes are honest ones about being an AI");
    expect(section).toContain("Never claim you did, saw, ate or played anything");
    expect(section).toContain("I'd give one a spin, but I don't have any hands.");
    // Several kinds of topic, not only toys.
    for (const topic of ["the game this weekend", "Tell me a joke.", "Are you single?", "two plus two", "babysit", "Is this Santa?"]) {
      expect(section).toContain(topic);
    }
    expect(section).toContain("nothing about politics, religion or anyone's looks");
    expect(prompt).toContain(offTopicRedirectLine("{{company_name}}"));
    expect(prompt).toContain(offTopicCloseLine("{{company_name}}"));
    // The old line shut kids down at once.
    expect(prompt).not.toContain("Could I talk with a grown-up, please?");
  });

  it("every fixed line passes the compliance scan", () => {
    const company = "The Christmas Light Guys";
    for (const text of [offTopicRedirectLine(company), offTopicCloseLine(company), dontGuessLine("our team")]) {
      expect(scanConversation([{ role: "agent", text }]).violations).toEqual([]);
    }
  });
});

describe("lights we already put up", () => {
  it("a question is not urgent; a real problem is, and only after the safety check", () => {
    expect(prompt).toContain("A question (a timer, how to turn them on or off, when takedown is, the bulbs) is not a problem and not urgent.");
    expect(prompt).toContain("never for a question");
    // The old rule made "takedown questions" and "a dead timer" urgent.
    expect(prompt).not.toContain("takedown questions");
  });

  it("speech recognition expects the approved towns even when the seed's area is still a draft", () => {
    expect(asrKeywords(christmasLightGuysConfig(), ["Pflugerville", "Leander"])).toEqual(expect.arrayContaining(["Pflugerville", "Leander"]));
    expect(asrKeywords(christmasLightGuysConfig())).not.toContain("Pflugerville");
  });
});

describe("on a live call", () => {
  let db: Queryable;
  let seq = 0;
  const sid = () => `CA${(0xf800 + ++seq).toString(16).padStart(32, "0")}`;
  const voice = (): VoiceDeps => ({ db, now: () => NIGHT, baseUrl: BASE, agent: simulatorConnector() });
  const tool = (call: string, name: string, args: Record<string, unknown>) =>
    runTool(name, { call_sid: call, ...args }, {
      db,
      now: NIGHT,
      loadConfig: async (id: string) => (await loadActiveConfig(db, id))?.config ?? null,
      scheduleHandoff: async () => {},
    });
  const startCall = async (from: string) => {
    const call = sid();
    await handleInbound({ CallSid: call, From: from, To: LINE }, voice());
    return call;
  };

  beforeAll(async () => {
    db = await openPglite();
    await seedChristmasLightGuys(db, {
      ownerName: "Amy",
      ownerRingE164: "+15125550199",
      numbers: { tv: LINE, web: "+15125550102", print: "+15125550103" },
      alertEmail: "thelightguysaustin@gmail.com",
      ringStart: "09:00",
      ringEnd: "18:00",
      aiMode: "always",
      agentId: "agent_fixes",
      maxConcurrentSessions: 50,
    });
  });

  it("a current customer is never asked the Google Maps question; a new caller still is", async () => {
    const current = await startCall("+15125550501");
    const saved = await tool(current, "save_lead_details", { customer_type: "returning", caller_name: "Matt", service_requested: "question about the timer" });
    expect(saved.body.still_needed).not.toContain("maps_visible");
    const address = await tool(current, "save_lead_details", { property_address: "915 Banyan Street, Austin" });
    expect(String(address.body.instruction)).not.toContain("Google Maps");

    const repair = await startCall("+15125550502");
    expect((await tool(repair, "save_lead_details", { job_type: "repair" })).body.still_needed).not.toContain("maps_visible");

    const fresh = await startCall("+15125550503");
    expect((await tool(fresh, "save_lead_details", { customer_type: "new", caller_name: "Jo" })).body.still_needed).toContain("maps_visible");
  });

  it("a hidden home hears the whole approved visit line, word for word", async () => {
    const call = await startCall("+15125550504");
    const res = await tool(call, "save_lead_details", { maps_visible: "no" });
    expect(String(res.body.instruction)).toMatch(/^Say all of this, word for word: "Thanks for letting me know\./);
  });

  it("flagging urgent says 'our team', never the owner's name, for every kind", async () => {
    for (const kind of ["safety", "service_issue", "complaint", "official"] as const) {
      const call = await startCall(`+1512555060${["safety", "service_issue", "complaint", "official"].indexOf(kind)}`);
      const res = await tool(call, "flag_urgent", { kind, summary: "test" });
      expect(String(res.body.instruction)).toContain("our team");
      expect(String(res.body.instruction)).not.toContain("Amy");
    }
  });

  it("the emails know a current customer and an urgent call, straight from the database", async () => {
    const call = await startCall("+15125550511");
    await tool(call, "save_lead_details", { customer_type: "returning", caller_name: "Lena Cho" });
    await tool(call, "flag_urgent", { kind: "service_issue", summary: "Front half of the lights went dark" });
    const ctx = (await getCallContext(db, call))!;
    const heads = (await claimPendingAlerts(db, 50)).find((a) => a.kind === "urgent" && a.leadId === ctx.leadId)!;
    expect(heads).toMatchObject({ currentCustomer: true, urgentKind: "service_issue" });
  });
});

describe("the emails", () => {
  const LEAD = "11111111-1111-4111-8111-111111111111";
  const alert = (over: Partial<PendingAlert>): PendingAlert => ({
    id: "a1", kind: "agent_lead", channel: "email", toAddress: "thelightguysaustin@gmail.com", attempts: 1, leadId: LEAD, callId: "c1",
    companyName: "The Christmas Light Guys", companyKind: "company", brandName: "The Christmas Light Guys", campaignName: "Christmas number",
    channelLabel: "main_line", contactPhone: "+15126469313", contactName: "Matt Caffarelli", address: "915 Banyan Street, Austin, Texas",
    serviceWanted: "Question about the timer", timing: null, callbackWindow: "tomorrow morning", hasRecording: false, summary: "Timer question.",
    intent: "unknown", email: null, siteVisit: null, mapsVisible: null, calledAt: new Date("2026-11-11T22:22:00Z"), timezone: "America/Chicago",
    recordingUrl: null, conversationId: "conv_1", agentProvider: "elevenlabs", recordingDeclined: false, transcript: null, detail: null,
    ...over,
  });

  it("a call about lights we put up is an existing customer, not a new one", () => {
    const email = renderAlert(alert({ currentCustomer: true }), BASE);
    expect(email.subject).toContain("Existing customer call from Matt Caffarelli");
    expect(email.subject).not.toContain("New customer");
    expect(email.body).toContain("A customer we've already done lights for called The Christmas Light Guys about their lights");
    // A new caller keeps the new-customer wording.
    expect(renderAlert(alert({ currentCustomer: false }), BASE).subject).toContain("New customer call from Matt Caffarelli");
  });

  it("the mid-call heads-up says the details follow, instead of a column of 'Not given', and waits for no recording", () => {
    const heads = renderAlert(
      alert({ kind: "urgent", contactName: null, address: null, serviceWanted: null, callbackWindow: null, detail: { urgent: "safety", summary: "Strand sparking" } }),
      BASE,
    );
    expect(heads.subject).toContain("URGENT call from");
    expect(heads.body).toContain("Heads-up, sent while the caller was still talking to the assistant.");
    expect(heads.body).toContain("Best time to call: As soon as you can");
    expect(heads.body).not.toContain("Not given");
    expect(heads.body).not.toMatch(/recording is attached|was recorded/);
  });

  it("the lead email after an urgent call says it's the same, urgent call", () => {
    const email = renderAlert(alert({ currentCustomer: true, urgentKind: "service_issue" }), BASE);
    expect(email.subject).toMatch(/Existing customer call from Matt Caffarelli, \(512\) 646-9313 \(urgent\)$/);
    expect(email.body).toContain("Why it's urgent: Problem with an installed job. The assistant flagged it during the call.");
    expect(email.body).toContain("You already had an urgent heads-up about this call; this is the full record.");
  });

  it("a caller who hung up before the address is called out, not passed off as complete", () => {
    const email = renderAlert(alert({ address: null, contactName: "Sam", callbackWindow: null }), BASE);
    expect(email.body).toContain("A new customer called The Christmas Light Guys, but the call ended before the assistant got their address. Please give them a call back soon.");
  });
});
