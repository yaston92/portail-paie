import { NextResponse } from "next/server";
import { COOKIE_ESPACE } from "@/lib/espace";

/** Ouvre l'espace client d'une société rattachée au même email. */
export async function GET(request: Request) {
  const dossier = new URL(request.url).searchParams.get("dossier");
  const valeur = dossier && /^[0-9a-f-]{36}$/i.test(dossier) ? `client:${dossier}` : "client";
  const redirection = NextResponse.redirect(new URL("/client", request.url));
  redirection.cookies.set(COOKIE_ESPACE, valeur, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
  });
  return redirection;
}
