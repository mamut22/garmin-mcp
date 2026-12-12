// Skrzynka trenera: pytania i uwagi ze strony www, odpowiedzi wpisuje agent przez narzędzia MCP.

import type { Env } from "./env";

export const SKRZYNKA_KEY = "biegapka:skrzynka";
const MAX_WIADOMOSCI = 60;
export const MAX_DLUGOSC = 2000;

export interface Wiadomosc {
  id: string;
  kiedy: string; // ISO
  rodzaj: "pytanie" | "uwaga";
  tresc: string;
  odpowiedz?: string;
  odpowiedzKiedy?: string;
}

export async function czytajSkrzynke(env: Env): Promise<Wiadomosc[]> {
  return (await env.OAUTH_KV.get<Wiadomosc[]>(SKRZYNKA_KEY, "json")) ?? [];
}

async function zapisz(env: Env, lista: Wiadomosc[]): Promise<void> {
  await env.OAUTH_KV.put(SKRZYNKA_KEY, JSON.stringify(lista.slice(-MAX_WIADOMOSCI)));
}

export async function dodajWiadomosc(env: Env, rodzaj: Wiadomosc["rodzaj"], tresc: string): Promise<Wiadomosc> {
  const lista = await czytajSkrzynke(env);
  const b = crypto.getRandomValues(new Uint8Array(6));
  const w: Wiadomosc = {
    id: [...b].map((x) => x.toString(16).padStart(2, "0")).join(""),
    kiedy: new Date().toISOString(),
    rodzaj,
    tresc: tresc.slice(0, MAX_DLUGOSC),
  };
  lista.push(w);
  await zapisz(env, lista);
  return w;
}

/** Wpisuje odpowiedź do wiadomości o danym id. Zwraca false, gdy takiej nie ma. */
export async function odpowiedz(env: Env, id: string, tekst: string): Promise<boolean> {
  const lista = await czytajSkrzynke(env);
  const w = lista.find((x) => x.id === id);
  if (!w) return false;
  w.odpowiedz = tekst.slice(0, 6000);
  w.odpowiedzKiedy = new Date().toISOString();
  await zapisz(env, lista);
  return true;
}
