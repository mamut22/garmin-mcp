// Plan tygodnia i zadanie na dziś: co zrobić, czy już zrobione, czy odpoczynek.

import type { Env } from "./env";
import { ascii } from "./zegarek";

export const PLAN_KEY = "biegapka:plan";
export const PLAN_LOCK = "biegapka:plan:lock";

export const TYPY = ["bieg", "marsz", "gory", "sila", "rozciaganie", "odpoczynek", "inne"] as const;
export type TypTreningu = (typeof TYPY)[number];
export interface DzienPlanu { data: string; nazwa: string; krotko: string; typ: TypTreningu }
export interface Plan { tydzien: string; dni: DzienPlanu[]; zrodlo: "claude" | "domyslny"; kiedy: string; slad?: string }

export type StanZadania = "do" | "zrobione" | "odpoczynek";
export interface Zadanie { stan: StanZadania; krotko: string; nazwa: string; powod: string; zPlanu: string }

const plusDni = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

export function poniedzialek(dzis: string): string {
  const dt = new Date(`${dzis}T12:00:00Z`).getUTCDay(); // 0 = nd
  return plusDni(dzis, -((dt + 6) % 7));
}

/** Zapas, gdy nie ma planu od Claude: typowy tydzień bazowy. */
export function planDomyslny(pon: string): Plan {
  const wzor: [string, string, TypTreningu][] = [
    ["Odpoczynek", "ODPOCZYNEK", "odpoczynek"],
    ["Bieg 12 km w grupie, konwersacyjnie", "BIEG 12 KM", "bieg"],
    ["Spokojny bieg 40–50 min w Z2", "BIEG 45 MIN", "bieg"],
    ["Marsz pod górę lub schody 45 min", "MARSZ POD GORE", "marsz"],
    ["Rozciąganie i mobilność 20–30 min", "ROZCIAGANIE", "rozciaganie"],
    ["Spokojny bieg 30–40 min w Z2", "BIEG 35 MIN", "bieg"],
    ["Długi trening w terenie marsz-bieg 1,5–2 h", "DLUGI 1,5-2 H", "gory"],
  ];
  return { tydzien: pon, zrodlo: "domyslny", kiedy: new Date().toISOString(), dni: wzor.map(([nazwa, krotko, typ], i) => ({ data: plusDni(pon, i), nazwa, krotko, typ })) };
}

export async function czytajPlan(env: Env): Promise<Plan | null> {
  return env.OAUTH_KV.get<Plan>(PLAN_KEY, "json");
}
export async function zapiszPlan(env: Env, p: Plan): Promise<void> {
  await env.OAUTH_KV.put(PLAN_KEY, JSON.stringify(p));
}

export function poleceniePlanu(pon: string): string {
  return `ZADANIE: ułóż plan treningowy na tydzień od ${pon} (poniedziałek) do ${plusDni(pon, 6)} (niedziela) dla tego biegacza.
Uwzględnij jego zasady (także stałe dni treningowe, jeśli je podał), fazę przygotowań, regenerację, wcześniejsze rozmowy i zgłoszone dolegliwości. Objętość i przewyższenie rosną najwyżej o ok. 10% tygodniowo. Przy zgłoszonym bólu powyżej 3/10 zamiast biegania zaplanuj marsz, rozciąganie, ćwiczenia albo odpoczynek. Granic tętna i innych limitów od lekarza nigdy nie przekraczaj.
Odpowiedz WYŁĄCZNIE poprawnym JSON, bez komentarzy i bez Markdown, dokładnie 7 dni po kolei:
{"dni":[{"data":"RRRR-MM-DD","nazwa":"pełny opis po polsku, np. Spokojny bieg 10 km w Z2, konwersacyjnie","krotko":"skrót na zegarek, najwyżej 14 znaków, np. BIEG 10 KM","typ":"bieg|marsz|gory|sila|rozciaganie|odpoczynek|inne"}]}`;
}

/** Plan z odpowiedzi Claude; daty przypisane po kolei od poniedziałku. */
export function parsujPlan(tekst: string, pon: string): Plan | null {
  const a = tekst.indexOf("{"), b = tekst.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(tekst.slice(a, b + 1)) as { dni?: { nazwa?: unknown; krotko?: unknown; typ?: unknown }[] };
    if (!Array.isArray(j.dni) || j.dni.length < 7) return null;
    const dni = j.dni.slice(0, 7).map((d, i): DzienPlanu => {
      const nazwa = String(d.nazwa ?? "").trim().slice(0, 140) || "Trening";
      const typ = (TYPY as readonly string[]).includes(String(d.typ)) ? (d.typ as TypTreningu) : "inne";
      const krotko = (ascii(String(d.krotko ?? "")).trim() || ascii(nazwa)).slice(0, 14).trim();
      return { data: plusDni(pon, i), nazwa, krotko: typ === "odpoczynek" ? "ODPOCZYNEK" : krotko, typ };
    });
    return { tydzien: pon, dni, zrodlo: "claude", kiedy: new Date().toISOString() };
  } catch {
    return null;
  }
}

/**
 * Zadanie na dziś:
 * - jest już dziś trening w Garminie (poza marszem) → zrobione, odpocznij;
 * - słaba regeneracja (RHR, sen) → odpoczynek zamiast planu;
 * - inaczej to, co jest w planie na dziś.
 */
export function zadanie(plan: Plan, dzis: string, zrobione: string[], powodyOdpoczynku: string[]): Zadanie {
  const dzien = plan.dni.find((d) => d.data === dzis) ?? planDomyslny(poniedzialek(dzis)).dni.find((d) => d.data === dzis)!;
  const zPlanu = dzien.nazwa;
  if (zrobione.length) {
    return { stan: "zrobione", krotko: "ODPOCZNIJ DZIKU", nazwa: "Zrobione. Odpocznij, Dziku", powod: `Dziś w Garminie: ${zrobione.join(", ")}.`, zPlanu };
  }
  if (dzien.typ === "odpoczynek") {
    return { stan: "odpoczynek", krotko: "ODPOCZYNEK", nazwa: "Odpoczynek", powod: `Dzień odpoczynku w planie.${powodyOdpoczynku.length ? ` Do tego: ${powodyOdpoczynku.join("; ")}.` : ""}`, zPlanu };
  }
  if (powodyOdpoczynku.length) {
    return { stan: "odpoczynek", krotko: "ODPOCZYNEK", nazwa: "Odpoczynek", powod: `${powodyOdpoczynku.join("; ")}. W planie było: ${dzien.nazwa}.`, zPlanu };
  }
  return { stan: "do", krotko: dzien.krotko, nazwa: dzien.nazwa, powod: plan.zrodlo === "claude" ? "Z planu tygodnia." : "Z planu domyślnego (plan od trenera jeszcze się nie ułożył).", zPlanu };
}
