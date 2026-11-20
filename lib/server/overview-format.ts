/**
 * Words and numbers for the overview, as pure functions so the page reads the same on every refresh and in
 * tests. Whole dollars, no false precision, and "1 of 2" instead of a percentage on a small base.
 */

/** 185000 → "$1,850". */
export function money(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString("en-US")}`;
}

/** 35 → "35 min", 135 → "2 h 15 min", 1500 → "1 d 1 h". */
export function duration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} min`;
  if (m < 24 * 60) {
    const rest = m % 60;
    return rest ? `${Math.floor(m / 60)} h ${rest} min` : `${m / 60} h`;
  }
  const days = Math.floor(m / (24 * 60));
  const hours = Math.floor((m % (24 * 60)) / 60);
  return hours ? `${days} d ${hours} h` : `${days} d`;
}

/** How long a caller has waited, at a glance: "25 min", "16 h", "2 d 3 h" (no minutes once it's hours). */
export function waited(since: Date, now: Date): string {
  const minutes = (now.getTime() - since.getTime()) / 60_000;
  if (minutes >= 60 && minutes < 24 * 60) return `${Math.round(minutes / 60)} h`;
  return duration(minutes);
}

/** "3 of 8" below ten, "38%" from ten up, "–" with nothing to divide. */
export function share(part: number, whole: number): string {
  if (whole <= 0) return "–";
  if (whole < 10) return `${part} of ${whole}`;
  return `${Math.round((part / whole) * 100)}%`;
}

/** "Good morning, Amy" by the business's clock. */
export function greeting(now: Date, timeZone: string, name: string): string {
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" }).format(now));
  const part = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  return name ? `${part}, ${name}` : part;
}

/**
 * The change against the period before, in words: "+3 vs the 7 days before", "Same as the 7 days before".
 * `unit` turns a duration change into "12 min faster".
 */
export function change(now: number, before: number, against: string, unit?: "minutes" | "cents"): { delta: number; text: string } {
  const delta = now - before;
  if (delta === 0) return { delta, text: `Same as ${against}` };
  if (unit === "minutes") return { delta, text: `${duration(Math.abs(delta))} ${delta < 0 ? "faster" : "slower"} than ${against}` };
  if (unit === "cents") return { delta, text: `${delta > 0 ? "+" : "−"}${money(Math.abs(delta))} vs ${against}` };
  return { delta, text: `${delta > 0 ? "+" : "−"}${Math.abs(delta).toLocaleString("en-US")} vs ${against}` };
}

/** When most calls come, from per-weekday and per-hour counts: "Most calls come on Saturdays, and between 10 AM and 12 PM." */
export function busiest(byWeekday: number[], byHour: number[]): string | null {
  const total = byHour.reduce((a, b) => a + b, 0);
  if (total < 5) return null;
  const day = byWeekday.indexOf(Math.max(...byWeekday));
  // The two-hour window with the most calls.
  let best = 0;
  for (let h = 1; h < 23; h++) if (byHour[h]! + byHour[h + 1]! > byHour[best]! + byHour[best + 1]!) best = h;
  const clock = (h: number) => (h === 0 ? "12 AM" : h === 12 ? "12 PM" : h < 12 ? `${h} AM` : `${h - 12} PM`);
  return `Most calls come on ${["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"][day]}, and between ${clock(best)} and ${clock((best + 2) % 24)}.`;
}
