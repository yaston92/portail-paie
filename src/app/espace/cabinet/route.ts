import { NextResponse } from "next/server";
import { COOKIE_ESPACE } from "@/lib/espace";

/** Revient à l'espace cabinet. */
export async function GET(request: Request) {
  const redirection = NextResponse.redirect(new URL("/cabinet", request.url));
  redirection.cookies.set(COOKIE_ESPACE, "", { path: "/", maxAge: 0 });
  return redirection;
}
