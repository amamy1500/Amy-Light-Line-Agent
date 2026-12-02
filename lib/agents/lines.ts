/**
 * Lines the assistant says word for word, shared by the prompt, the tools and
 * the evals so all three always agree.
 */

/** The first thing said about danger, before any tool runs (docs/research/voice-agent-edge-cases.md C1). */
export const SAFETY_LINE = "If anyone is hurt, or anything is sparking or burning, please hang up and call 911 now.";

/**
 * A caller asked for a person and nobody can be put through (Pavan, 2026-11-10): sorry, stay a moment,
 * a callback, thanks. Names no one and promises no time: callbacks go out in callback hours only.
 */
export const NO_TRANSFER_LINE =
  "I'm sorry, I can't put you through directly from here. If you can stay with me for just a couple of moments, I'll take your details, and someone from our team will call you back as soon as they can. We really appreciate your patience. You're a valued customer, and your call matters to us.";

/**
 * A caller who asks to leave a voicemail or a message, or says yes when it's offered (Pavan, 2026-12-02).
 * The post-call scan looks for this line: once it's said, the call always emails Amy straight away, even if
 * the caller hangs up mid-message (lib/agents/compliance.ts, messageTaken).
 */
export const VOICEMAIL_GO_AHEAD = "Of course. Go ahead, and I'll pass it straight to our team.";

/**
 * Offered once to a caller losing patience with the assistant: they don't want to talk to an AI, they're
 * annoyed by the questions, they're in a hurry, or "just have someone call me" (Pavan, 2026-12-02).
 */
export const VOICEMAIL_OFFER = "No problem. Would you like to leave a message for our team instead? I'll pass it straight along.";

/** After the message: no questions, no recap, then the goodbye (Pavan, 2026-12-02). Promises no time. */
export const VOICEMAIL_CLOSE = "Got it. Our team will get your message and call you back as soon as they can.";

/**
 * The Spanish greeting, used once a native speaker has checked these words
 * (Settings → Safety & languages). The disclosures are the same three as in
 * English (docs/research/legal-compliance.md §2.2).
 */
export const SPANISH_OPENING =
  "Gracias por llamar. Soy un asistente de inteligencia artificial, no una persona. Esta llamada se graba y se transcribe. ¿En qué le puedo ayudar?";

/** "our team" → "Our team": a name or team that starts a sentence. */
function sentenceStart(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * When nothing approved answers a question (Amy, 2026-10-29): don't guess, and
 * make sure the person calling back sees it. Pavan's wording, 2026-11-16: say
 * plainly that the assistant doesn't have the full answer, and that the team
 * will get back to them. `name` is who calls back.
 */
export function dontGuessLine(name: string): string {
  return `I don't have complete information on that, so I don't want to guess. I'll make sure ${name} sees your question, and they'll get back to you as soon as they can.`;
}

/**
 * The question Amy asks about every property (2026-10-29), naming the front
 * and the roofline since that is what Josh looks at (after the first live call).
 * A plain yes-or-no that ends on the question: the old "easy to see, or mostly
 * hidden by trees?" was answered "Yes" halfway through on every live call
 * (2026-11-09 to 11-11), which cut the assistant off and left the answer unclear.
 */
export const MAPS_QUESTION = "Is the front of your home and the roofline easy to see on Google Maps?";

/**
 * A caller who keeps playing around (Pavan, 2026-11-16): the second time, the
 * same redirect, shorter and without the joke. `company` is the company's name.
 */
export function offTopicRedirectLine(company: string): string {
  return `I can only help with lights for ${company}. Is there anything about lights I can help with?`;
}

/** The third time, or a call that is only a prank: a kind close, no scolding. */
export function offTopicCloseLine(company: string): string {
  return `No problem. If you ever need lights put up, give us a call. Thanks for calling ${company}!`;
}

/**
 * A home that's hard to see on Google Maps needs a visit, which the team sets
 * up on the callback (Amy, 2026-10-29). The assistant never picks the day.
 */
export function mapsHiddenLine(name: string): string {
  return `Thanks for letting me know. Since it's hard to see on Google Maps, ${name} will call you to set up a time to come take a look.`;
}

/** The caller isn't sure whether the home shows on Google Maps (Amy, 2026-10-29). */
export function mapsUnsureLine(name: string): string {
  return `No problem. ${sentenceStart(name)} will check, and if it's hard to see, they'll call to set up a time to come take a look.`;
}

/**
 * The callback question (Amy, 2026-10-29). With call hours it says them first,
 * so the caller picks a time that works for both. `name` is who calls back.
 */
export function callbackQuestion(name: string, hours: string | null = null): string {
  return hours
    ? `${sentenceStart(name)} returns calls ${hours}. When would be the best time to give you a call?`
    : `When would be the best time for ${name} to give you a call?`;
}

/** Said once when the caller picks a weekend or an evening (Amy, 2026-10-29). */
export function outsideHoursLine(name: string, hours: string, choice: string): string {
  return `I'm sorry, ${name} only makes calls ${hours}. Would ${choice} work for you?`;
}
