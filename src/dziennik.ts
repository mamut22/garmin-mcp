// Dziennik: kawa, leki doraźne, choroba i błoto na trasie. Czynniki, których zegarek nie widzi.
// Nic tu nie zmienia indeksu przelicznikiem: wpisy opisują bieg i zmniejszają jego wagę w trendzie.

import type { Env } from "./env";

const KLUCZ = "biegapka:dziennik";
const MAX_DNI = 400;

export interface DzienD { kawa?: number; lek?: string }
export interface Choroba { od: string; do?: string; opis: string }
export type Bloto = 0 | 1 | 2; // nie, trochę, dużo
export interface Dziennik { dni: Record<string, DzienD>; choroby: Choroba[]; bloto: Record<string, Bloto> }

export async function czytaj(env: Env): Promise<Dziennik> {
  const d = await env.OAUTH_KV.get<Partial<Dziennik>>(KLUCZ, "json");
  return { dni: d?.dni ?? {}, choroby: d?.choroby ?? [], bloto: d?.bloto ?? {} };
}
export async function zmien(env: Env, fn: (d: Dziennik) => void): Promise<void> {
  const d = await czytaj(env);
  fn(d);
  for (const k of Object.keys(d.dni).sort().slice(0, -MAX_DNI)) delete d.dni[k];
  for (const k of Object.keys(d.bloto).slice(0, -MAX_DNI)) delete d.bloto[k];
  d.choroby = d.choroby.slice(-50);
  await env.OAUTH_KV.put(KLUCZ, JSON.stringify(d));
}

export const trwa = (d: Dziennik) => d.choroby.find((c) => !c.do) ?? null;
/** Choroba w danym dniu albo do 7 dni po niej. */
export function poChorobie(d: Dziennik, data: string): "chory" | "po" | null {
  for (const c of d.choroby) {
    if (data >= c.od && (!c.do || data <= c.do)) return "chory";
    if (c.do && data > c.do && Date.parse(data) - Date.parse(c.do) <= 7 * 864e5) return "po";
  }
  return null;
}
export const powodChoroby = (d: Dziennik, dzis: string): string | null => {
  const c = trwa(d);
  return c && dzis >= c.od ? `choroba${c.opis ? `: ${c.opis}` : ""} (od ${c.od.slice(8, 10)}.${c.od.slice(5, 7)})` : null;
};
/** Wpisy z ostatnich dni dla trenera. */
export function podsumowanie(d: Dziennik, od: string) {
  return {
    choroby: d.choroby.filter((c) => !c.do || c.do >= od),
    kawyDziennie: Object.fromEntries(Object.entries(d.dni).filter(([k, v]) => k >= od && v.kawa != null).map(([k, v]) => [k, v.kawa])),
    lekiDorazne: Object.fromEntries(Object.entries(d.dni).filter(([k, v]) => k >= od && v.lek).map(([k, v]) => [k, v.lek])),
  };
}
