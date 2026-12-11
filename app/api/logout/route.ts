import { NextResponse } from "next/server";
import { OPERATOR_COOKIE, WHO_COOKIE } from "@/lib/server/auth";
import { readEnv } from "@/lib/server/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Sign out: forget the code and the name on this device. */
export async function POST(): Promise<Response> {
  const response = NextResponse.redirect(new URL("/login", readEnv().publicBaseUrl), 303);
  response.cookies.delete(OPERATOR_COOKIE);
  response.cookies.delete(WHO_COOKIE);
  return response;
}
