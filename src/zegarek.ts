// Tarcza Garmin: parowanie zegarka z BIEGapką (bez sekretów w pliku tarczy).
// Zegarek wysyła swój kod. Nieznany kod trafia do „oczekujących”; po zatwierdzeniu
// w Ustawieniach (po zalogowaniu) zegarek dostaje dane.

import type { Env } from "./env";

export const ZEGARKI_KEY = "biegapka:zegarki";
const MAX_OCZEKUJACYCH = 5;
const WAZNOSC_OCZEKUJACEGO_MS = 48 * 3600 * 1000;

export interface Zegarek { kod: string; kiedy: string }
export interface Zegarki { zatwierdzone: Zegarek[]; oczekujace: Zegarek[] }

export const poprawnyKod = (k: string) => /^[A-Z0-9]{6,16}$/.test(k);

export async function czytajZegarki(env: Env): Promise<Zegarki> {
  const z = (await env.OAUTH_KV.get<Zegarki>(ZEGARKI_KEY, "json")) ?? { zatwierdzone: [], oczekujace: [] };
  const granica = Date.now() - WAZNOSC_OCZEKUJACEGO_MS;
  z.oczekujace = z.oczekujace.filter((o) => Date.parse(o.kiedy) > granica);
  return z;
}

async function zapisz(env: Env, z: Zegarki): Promise<void> {
  await env.OAUTH_KV.put(ZEGARKI_KEY, JSON.stringify(z));
}

/** true = zegarek zatwierdzony; false = zapisany jako oczekujący. */
export async function sprawdzZegarek(env: Env, kod: string): Promise<boolean> {
  const z = await czytajZegarki(env);
  if (z.zatwierdzone.some((x) => x.kod === kod)) return true;
  if (!z.oczekujace.some((x) => x.kod === kod)) {
    z.oczekujace = [{ kod, kiedy: new Date().toISOString() }, ...z.oczekujace].slice(0, MAX_OCZEKUJACYCH);
    await zapisz(env, z);
  }
  return false;
}

export async function zatwierdz(env: Env, kod: string): Promise<void> {
  const z = await czytajZegarki(env);
  if (!z.oczekujace.some((x) => x.kod === kod)) return; // zatwierdzić można tylko zegarek, który się zgłosił
  z.oczekujace = z.oczekujace.filter((x) => x.kod !== kod);
  if (!z.zatwierdzone.some((x) => x.kod === kod)) z.zatwierdzone.push({ kod, kiedy: new Date().toISOString() });
  await zapisz(env, z);
}

export async function odlacz(env: Env, kod: string): Promise<void> {
  const z = await czytajZegarki(env);
  z.zatwierdzone = z.zatwierdzone.filter((x) => x.kod !== kod);
  z.oczekujace = z.oczekujace.filter((x) => x.kod !== kod);
  await zapisz(env, z);
}

/** Zegarek ma tylko podstawowe czcionki: bez polskich znaków, wielkimi literami. */
export function ascii(t: string): string {
  const mapa: Record<string, string> = { ą: "a", ć: "c", ę: "e", ł: "l", ń: "n", ó: "o", ś: "s", ź: "z", ż: "z", Ą: "A", Ć: "C", Ę: "E", Ł: "L", Ń: "N", Ó: "O", Ś: "S", Ź: "Z", Ż: "Z" };
  return t.replace(/[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/g, (c) => mapa[c] ?? c).replace(/[^\x20-\x7E]/g, "").toUpperCase();
}
