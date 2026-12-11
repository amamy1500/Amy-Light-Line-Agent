import { NextResponse } from "next/server";
import { cleanName, OPERATOR_COOKIE, roleForToken, sessionCookieValue, WHO_COOKIE } from "@/lib/server/auth";
import { readEnv } from "@/lib/server/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MONTH = 60 * 60 * 24 * 30;

export async function POST(req: Request): Promise<Response> {
  const env = readEnv();
  const form = await req.formData();
  const token = form.get("token");
  const name = cleanName(form.get("name"));
  const login = new URL("/login", env.publicBaseUrl);

  const role = typeof token === "string" ? roleForToken(token) : null;
  if (!role || typeof token !== "string") {
    login.searchParams.set("error", "That access code did not match.");
    return NextResponse.redirect(login, 303);
  }
  if (!name) {
    login.searchParams.set("error", "Add your first name, so notes and calls show who did them.");
    return NextResponse.redirect(login, 303);
  }

  const response = NextResponse.redirect(new URL("/overview", env.publicBaseUrl), 303);
  const cookie = { httpOnly: true, secure: env.isProduction, sameSite: "lax" as const, path: "/", maxAge: MONTH };
  response.cookies.set(OPERATOR_COOKIE, sessionCookieValue(role, token), cookie);
  response.cookies.set(WHO_COOKIE, encodeURIComponent(name), cookie);
  return response;
}
