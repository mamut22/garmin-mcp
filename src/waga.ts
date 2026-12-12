// Waga: pomiary z Garmina (waga Index albo wpis w Garmin Connect) i wpisy ręczne w BIEGapce.

import type { Env } from "./env";
import { garminGet } from "./garmin";

export const WAGA_KEY = "biegapka:waga";
const MAX_WPISOW = 400;

export interface Pomiar { data: string; kg: number; zrodlo: "garmin" | "recznie" }

export async function czytajReczne(env: Env): Promise<Pomiar[]> {
  return (await env.OAUTH_KV.get<Pomiar[]>(WAGA_KEY, "json")) ?? [];
}

/** Zapis ręczny: jeden pomiar na dzień, nowy zastępuje stary z tej samej daty. */
export async function dodajReczny(env: Env, data: string, kg: number): Promise<void> {
  const lista = (await czytajReczne(env)).filter((p) => p.data !== data);
  lista.push({ data, kg: Math.round(kg * 10) / 10, zrodlo: "recznie" });
  lista.sort((a, b) => a.data.localeCompare(b.data));
  await env.OAUTH_KV.put(WAGA_KEY, JSON.stringify(lista.slice(-MAX_WPISOW)));
}

export async function usunReczny(env: Env, data: string): Promise<void> {
  await env.OAUTH_KV.put(WAGA_KEY, JSON.stringify((await czytajReczne(env)).filter((p) => p.data !== data)));
}

/** Pomiary z Garmina; błąd Garmina nie psuje strony, wtedy tylko wpisy ręczne. */
export async function pomiaryGarmin(env: Env, od: string, dok: string): Promise<Pomiar[]> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r: any = await garminGet(env, `/weight-service/weight/range/${od}/${dok}`);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (r?.dailyWeightSummaries ?? []).flatMap((d: any) => {
      const g = Number(d?.latestWeight?.weight ?? d?.maxWeight ?? 0);
      const data = String(d?.summaryDate ?? d?.latestWeight?.calendarDate ?? "").slice(0, 10);
      if (!g || !/^\d{4}-\d{2}-\d{2}$/.test(data)) return [];
      const kg = g > 1000 ? g / 1000 : g; // Garmin podaje gramy
      return kg >= 25 && kg <= 300 ? [{ data, kg: Math.round(kg * 10) / 10, zrodlo: "garmin" as const }] : [];
    });
  } catch {
    return [];
  }
}

/** Jeden pomiar na dzień: wpis ręczny ma pierwszeństwo przed Garminem. */
export async function wszystkiePomiary(env: Env, od: string, dok: string): Promise<Pomiar[]> {
  const [g, r] = await Promise.all([pomiaryGarmin(env, od, dok), czytajReczne(env)]);
  const m = new Map<string, Pomiar>();
  for (const p of g) m.set(p.data, p);
  for (const p of r) if (p.data >= od && p.data <= dok) m.set(p.data, p);
  return [...m.values()].sort((a, b) => a.data.localeCompare(b.data));
}
