"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Icon } from "./ui";

/**
 * The console's few browser-side helpers. Everything else is server-rendered and works without JavaScript;
 * these only make it quicker (fresh list, "/" to search, copy a number, light or dark).
 */

const THEME_COOKIE = "ll-theme";

/** Light or dark for this browser, remembered in a cookie so the server renders it without a flash. */
export function ThemeToggle() {
  const [dark, setDark] = useState<boolean | null>(null);
  useEffect(() => {
    const set = document.documentElement.dataset.theme;
    setDark(set ? set === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches);
  }, []);
  const flip = () => {
    const next = dark ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    document.cookie = `${THEME_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
    setDark(!dark);
  };
  return (
    <button type="button" className="theme-toggle" onClick={flip} aria-label={dark ? "Switch to light mode" : "Switch to dark mode"} title={dark ? "Light mode" : "Dark mode"}>
      <Icon name={dark ? "sun" : "moon"} size={16} />
    </button>
  );
}

/**
 * "(3) Lightline" in the browser tab: how many callers need Amy, visible even when the tab is in the background
 * (Pavan, 2026-12-03: the console reminds, email doesn't). Updates with every refresh.
 */
export function TabCount({ count }: { count: number }) {
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\)\s*/, "") || "Lightline";
    document.title = count > 0 ? `(${count}) ${base}` : base;
  }, [count]);
  return null;
}

/** Re-reads the page every `seconds` while it's on screen, so a new caller shows up without a reload. */
export function LiveRefresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const id = window.setInterval(() => {
      const typing = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement;
      if (document.visibilityState === "visible" && !typing) router.refresh();
    }, seconds * 1000);
    return () => window.clearInterval(id);
  }, [router, seconds]);
  return null;
}

/** "/" jumps to the search box, the way most inboxes do. */
export function SearchHotkey({ inputId }: { inputId: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
      const input = document.getElementById(inputId) as HTMLInputElement | null;
      if (!input) return;
      e.preventDefault();
      input.focus();
      input.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inputId]);
  return null;
}

/** Copies text (a phone number) and says so for a moment. */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard blocked (older browser or no permission): nothing to undo; the number stays on screen.
    }
  };
  return (
    <button type="button" className="btn" onClick={copy} aria-live="polite">
      <Icon name={copied ? "check" : "copy"} size={16} /> {copied ? "Copied" : label}
    </button>
  );
}

/**
 * The Call button: opens the phone app as a plain tel: link, and quietly tells the console a call was started,
 * so the caller's row asks "How did it go?" afterwards (Pavan, 2026-12-03). Works the same if the beacon fails.
 */
export function CallButton({
  leadId,
  phone,
  label,
  primary = true,
  small = false,
  warn,
  ariaLabel,
}: {
  leadId: string;
  phone: string;
  label: string;
  primary?: boolean;
  small?: boolean;
  /** Outside calling hours: asked first, so a late-night tap doesn't break calling rules by accident. */
  warn?: string | null;
  /** What a screen reader says when the visible label is just "Call": "Call Linda Shaw". */
  ariaLabel?: string;
}) {
  const router = useRouter();
  const started = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (warn && !window.confirm(warn)) {
      e.preventDefault();
      return;
    }
    try {
      const form = new FormData();
      form.set("action", "dialed");
      navigator.sendBeacon(`/api/leads/${leadId}/follow-up`, form);
    } catch {
      // No beacon (very old browser): the call still goes through; only the "How did it go?" prompt is missed.
    }
    window.setTimeout(() => router.refresh(), 1200);
  };
  return (
    <a className={`btn${primary ? " primary" : ""}${small ? " sm" : ""}`} href={`tel:${phone}`} onClick={started} aria-label={ariaLabel ?? label}>
      <Icon name="phone" size={16} /> <span>{label}</span>
    </a>
  );
}

/**
 * What a tap did, with Undo, for half a minute; then it fades and the address forgets it, so a refresh
 * doesn't bring it back.
 */
export function UndoBar({ message, eventId, back, tone = "ok" }: { message: string; eventId: string | null; back: string; tone?: "ok" | "bad" }) {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const id = window.setTimeout(() => {
      setShown(false);
      const url = new URL(window.location.href);
      for (const key of ["notice", "error", "undo"]) url.searchParams.delete(key);
      window.history.replaceState(window.history.state, "", url.toString());
    }, 30_000);
    return () => window.clearTimeout(id);
  }, []);
  if (!shown) return null;
  return (
    <div className={`undo-bar ${tone}`} role="status" aria-live="polite">
      <Icon name={tone === "ok" ? "check" : "alert"} size={16} />
      <span className="grow">{message}</span>
      {eventId && (
        <form method="post" action="/api/follow-up/undo">
          <input type="hidden" name="event" value={eventId} />
          <input type="hidden" name="back" value={back} />
          <button type="submit" className="btn sm">
            <Icon name="undo" size={14} /> Undo
          </button>
        </form>
      )}
      <button type="button" className="btn ghost sm" onClick={() => setShown(false)} aria-label="Dismiss">
        ✕
      </button>
    </div>
  );
}

/**
 * "Are you sure?" before a save that changes live calls in a big way (Pavan, 2026-12-03): turning the assistant
 * off, or changing which phone rings. Sits inside the form; does nothing for any other save.
 */
export function SubmitGuard({ checks }: { checks: Array<{ name: string; when: "equals" | "changed"; value?: string; message: string }> }) {
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  useEffect(() => {
    const form = anchor?.closest("form");
    if (!form) return;
    const initial = new FormData(form);
    const onSubmit = (e: SubmitEvent) => {
      const now = new FormData(form);
      for (const c of checks) {
        const value = String(now.get(c.name) ?? "");
        const hit = c.when === "equals" ? value === c.value && String(initial.get(c.name) ?? "") !== c.value : value !== String(initial.get(c.name) ?? "");
        if (hit && !window.confirm(c.message)) {
          e.preventDefault();
          return;
        }
      }
    };
    form.addEventListener("submit", onSubmit);
    return () => form.removeEventListener("submit", onSubmit);
  }, [anchor, checks]);
  return <span ref={setAnchor} hidden />;
}

/**
 * Catch-up: tick every caller on the page, or every one in a group ("Waiting over a week"), in one go.
 * Ticks only boxes that belong to the bulk form; Amy can still untick any before choosing what to do.
 */
export function TickAll({ group, label }: { group?: string; label: string }) {
  const tick = () => {
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="checkbox"][form="bulk"][name="lead"]')).filter(
      (b) => !group || b.dataset.group === group,
    );
    const allOn = boxes.length > 0 && boxes.every((b) => b.checked);
    for (const b of boxes) b.checked = !allOn;
  };
  return (
    <button type="button" className="btn sm ghost" onClick={tick}>
      <Icon name="check" size={14} /> {label}
    </button>
  );
}
