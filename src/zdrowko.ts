// Zdrówko: codzienne suplementy (odhaczanie) i domowe pomiary ciśnienia.

import type { Env } from "./env";

export const ZDROWKO_KEY = "biegapka:zdrowko";
const MAX_DNI = 400;

export const DNI = ["nd", "pon", "wt", "śr", "czw", "pt", "sob"];
export const DNI_PELNE = ["niedziela", "poniedziałek", "wtorek", "środa", "czwartek", "piątek", "sobota"];

export type Pora = "rano" | "wieczor";
export interface Odczyt { s: number; r: number; hr: number | null }
/** Sesja pomiaru o danej porze: s/r/hr to średnia z odczytów (1–5). */
export interface Cisnienie { id: string; pora: Pora; s: number; r: number; hr: number | null; kiedy: string; odczyty?: Odczyt[] }
export const MAX_ODCZYTOW = 5;

export function odczytySesji(c: Cisnienie): Odczyt[] {
  return c.odczyty?.length ? c.odczyty : [{ s: c.s, r: c.r, hr: c.hr }];
}
export function usrednij(o: Odczyt[]): Odczyt {
  const sr = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);
  const hr = o.map((x) => x.hr).filter((x): x is number => x != null);
  return { s: sr(o.map((x) => x.s)), r: sr(o.map((x) => x.r)), hr: hr.length ? sr(hr) : null };
}
/** Pilne, gdy średnia albo którykolwiek odczyt to 180/110 lub więcej. */
export const pilnaSesja = (c: Cisnienie) => odczytySesji(c).some((o) => ocenaCisnienia(o.s, o.r) === "pilne") || ocenaCisnienia(c.s, c.r) === "pilne";
export interface DzienZ { suple: string[]; cis: Cisnienie[]; trening?: boolean | null; leki?: Record<string, string> } // leki: "Nazwa@10:00" -> kiedy odhaczone (ISO)
export type Baza = Record<string, DzienZ>;

export interface Suplement { nazwa: string; kiedy: "codziennie" | "trening" | number[] }

export interface Lek { nazwa: string; godziny: string[]; od?: string; do?: string }

export interface UstZdrowka {
  zdrowkoPokaz?: boolean;
  lekiTxt?: string;
  suplementyTxt?: string;
  cisnienieDni?: number[];
  cisnieniePory?: "rano" | "wieczor" | "oba";
}

// ---------- zapis ----------

export async function czytaj(env: Env): Promise<Baza> {
  return (await env.OAUTH_KV.get<Baza>(ZDROWKO_KEY, "json")) ?? {};
}

export async function zmienDzien(env: Env, data: string, fn: (d: DzienZ) => void): Promise<void> {
  const baza = await czytaj(env);
  const d = baza[data] ?? { suple: [], cis: [] };
  fn(d);
  baza[data] = d;
  const klucze = Object.keys(baza).sort();
  for (const k of klucze.slice(0, Math.max(0, klucze.length - MAX_DNI))) delete baza[k];
  await env.OAUTH_KV.put(ZDROWKO_KEY, JSON.stringify(baza));
}

// ---------- suplementy ----------

const NAZWA_DNIA: Record<string, number> = {
  nd: 0, niedz: 0, niedziela: 0, pon: 1, poniedzialek: 1, poniedziałek: 1, wt: 2, wtorek: 2,
  sr: 3, śr: 3, sroda: 3, środa: 3, czw: 4, czwartek: 4, pt: 5, piatek: 5, piątek: 5, sob: 6, sobota: 6,
};

/** Linie „Nazwa; kiedy”: kiedy = codziennie | trening | dni tygodnia (np. pon, śr, sob). */
export function parseSuplementy(txt: string): { lista: Suplement[]; bledy: string[] } {
  const lista: Suplement[] = [];
  const bledy: string[] = [];
  for (const [i, raw] of txt.split(/\r?\n/).entries()) {
    const linia = raw.trim();
    if (!linia) continue;
    const [nazwaR, kiedyR = "codziennie"] = linia.split(";");
    const nazwa = nazwaR.trim().slice(0, 40);
    const k = kiedyR.trim().toLowerCase();
    if (!nazwa) { bledy.push(`linia ${i + 1}: brak nazwy`); continue; }
    if (!k || k.startsWith("codzien")) lista.push({ nazwa, kiedy: "codziennie" });
    else if (k.startsWith("trening") || k.includes("treningow")) lista.push({ nazwa, kiedy: "trening" });
    else {
      const dni = k.split(/[\s,]+/).filter(Boolean).map((x) => NAZWA_DNIA[x.replace(/\.$/, "")]);
      if (!dni.length || dni.some((x) => x === undefined)) { bledy.push(`linia ${i + 1}: nie rozumiem „${kiedyR.trim()}” (codziennie, trening albo dni: pon, śr, sob)`); continue; }
      lista.push({ nazwa, kiedy: [...new Set(dni as number[])].sort() });
    }
  }
  return { lista, bledy };
}

/** Linie „Nazwa; 10:00, 22:00; do 2026-12-31” (data końca opcjonalna, także „od RRRR-MM-DD”). */
export function parseLeki(txt: string): { lista: Lek[]; bledy: string[] } {
  const lista: Lek[] = [];
  const bledy: string[] = [];
  for (const [i, raw] of txt.split(/\r?\n/).entries()) {
    const linia = raw.trim();
    if (!linia) continue;
    const [nazwaR, godzR = "", ...reszta] = linia.split(";");
    const nazwa = nazwaR.trim().slice(0, 40);
    if (!nazwa) { bledy.push(`leki, linia ${i + 1}: brak nazwy`); continue; }
    const godziny = godzR.split(/[\s,]+/).filter(Boolean).map((g) => {
      const m = g.match(/^(\d{1,2})[:.](\d{2})$/) ?? g.match(/^(\d{1,2})$/);
      if (!m) return null;
      const h = Number(m[1]), mi = Number(m[2] ?? 0);
      return h <= 23 && mi <= 59 ? `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}` : null;
    });
    if (!godziny.length || godziny.some((g) => g == null)) { bledy.push(`leki, linia ${i + 1}: podaj godziny, np. 10:00, 22:00`); continue; }
    const lek: Lek = { nazwa, godziny: [...new Set(godziny as string[])].sort() };
    for (const r of reszta) {
      const m = r.trim().toLowerCase().match(/^(od|do)\s+(\d{4}-\d{2}-\d{2})$/);
      if (m) lek[m[1] as "od" | "do"] = m[2];
      else if (r.trim()) bledy.push(`leki, linia ${i + 1}: nie rozumiem „${r.trim()}” (np. do 2026-12-31)`);
    }
    lista.push(lek);
  }
  return { lista, bledy };
}

export const lekAktywny = (l: Lek, data: string) => (!l.od || data >= l.od) && (!l.do || data <= l.do);
export const kluczDawki = (l: Lek, g: string) => `${l.nazwa}@${g}`;
/** Dawki na dany dzień: lek + godzina + czy odhaczona. */
export function dawki(u: UstZdrowka, d: DzienZ | undefined, data: string) {
  return parseLeki(u.lekiTxt ?? "").lista.filter((l) => lekAktywny(l, data)).flatMap((l) => l.godziny.map((g) => ({ lek: l, godz: g, wzieta: d?.leki?.[kluczDawki(l, g)] ?? null })));
}

export const opisKiedy = (s: Suplement) => s.kiedy === "codziennie" ? "codziennie" : s.kiedy === "trening" ? "w dni treningowe" : s.kiedy.map((d) => DNI[d]).join(", ");

export function dzienTyg(data: string): number {
  return new Date(`${data}T12:00:00Z`).getUTCDay();
}

export function naDzis(s: Suplement, data: string, trening: boolean): boolean {
  if (s.kiedy === "codziennie") return true;
  if (s.kiedy === "trening") return trening;
  return s.kiedy.includes(dzienTyg(data));
}

// ---------- ciśnienie ----------

export type Ocena = "norma" | "podwyzszone" | "pilne";
/** Domowy pomiar: norma poniżej 135/85; 180/110 i więcej: pilny kontakt z lekarzem. */
export function ocenaCisnienia(s: number, r: number): Ocena {
  if (s >= 180 || r >= 110) return "pilne";
  if (s >= 135 || r >= 85) return "podwyzszone";
  return "norma";
}
export const OPIS_OCENY: Record<Ocena, string> = {
  norma: "w normie domowej",
  podwyzszone: "powyżej normy domowej (135/85)",
  pilne: "bardzo wysokie: skontaktuj się pilnie z lekarzem",
};

export function poryPomiaru(u: UstZdrowka): Pora[] {
  return u.cisnieniePory === "rano" ? ["rano"] : u.cisnieniePory === "wieczor" ? ["wieczor"] : ["rano", "wieczor"];
}
export const NAZWA_PORY: Record<Pora, string> = { rano: "rano", wieczor: "wieczorem" };

export function dzienPomiaru(u: UstZdrowka, data: string): boolean {
  return (u.cisnienieDni ?? []).includes(dzienTyg(data));
}

export function nastepnyPomiar(u: UstZdrowka, dzis: string): string | null {
  const dni = u.cisnienieDni ?? [];
  if (!dni.length) return null;
  for (let i = 1; i <= 7; i++) {
    const d = new Date(Date.parse(`${dzis}T12:00:00Z`) + i * 864e5);
    if (dni.includes(d.getUTCDay())) return `${DNI_PELNE[d.getUTCDay()]} ${poryPomiaru(u).map((p) => NAZWA_PORY[p]).join(" i ")}`;
  }
  return null;
}

export function sredniaCisnienia(baza: Baza, od: string, dok: string): { s: number; r: number; n: number } | null {
  const pomiary = Object.entries(baza).filter(([d]) => d >= od && d <= dok).flatMap(([, v]) => v.cis);
  if (!pomiary.length) return null;
  return {
    s: Math.round(pomiary.reduce((a, p) => a + p.s, 0) / pomiary.length),
    r: Math.round(pomiary.reduce((a, p) => a + p.r, 0) / pomiary.length),
    n: pomiary.length,
  };
}

/** Zwięzłe podsumowanie dla trenera i narzędzia MCP. */
export function podsumowanie(baza: Baza, u: UstZdrowka, dzis: string, treningDzis: boolean | null, od14: string, od30: string) {
  const sup = parseSuplementy(u.suplementyTxt ?? "").lista;
  const d = baza[dzis] ?? { suple: [], cis: [] };
  const trening = d.trening ?? treningDzis; // null = nieznane (sprawdź aktywności z dziś w Garminie; marsz się nie liczy)
  return {
    dzis: {
      data: dzis,
      dzienTreningowy: trening ?? "nieznany: sprawdź dzisiejsze aktywności w Garminie (marsz się nie liczy)",
      suplementy: sup.filter((s) => s.kiedy === "trening" ? trening !== false : naDzis(s, dzis, false)).map((s) => ({ nazwa: s.nazwa, kiedy: opisKiedy(s), wziete: d.suple.includes(s.nazwa) })),
      dzienPomiaruCisnienia: dzienPomiaru(u, dzis),
      poryPomiaru: dzienPomiaru(u, dzis) ? poryPomiaru(u) : [],
      pomiaryDzis: d.cis.map((c) => ({ pora: c.pora, srednia: { s: c.s, r: c.r, hr: c.hr }, odczyty: odczytySesji(c) })),
      leki: dawki(u, d, dzis).map((x) => ({ nazwa: x.lek.nazwa, godzina: x.godz, wziety: !!x.wzieta, kiedyOdhaczony: x.wzieta })),
    },
    harmonogramCisnienia: `${(u.cisnienieDni ?? []).map((x) => DNI[x]).join(", ") || "brak"}; ${poryPomiaru(u).map((p) => NAZWA_PORY[p]).join(" i ")}`,
    cisnienie14dni: Object.entries(baza).filter(([k]) => k >= od14 && k <= dzis).flatMap(([data, v]) => v.cis.map((p) => ({ data, pora: p.pora, s: p.s, r: p.r, hr: p.hr, liczbaOdczytow: odczytySesji(p).length }))),
    sredniaCisnienia30dni: sredniaCisnienia(baza, od30, dzis),
    normaDomowa: "poniżej 135/85; 180/110 i więcej = pilnie lekarz",
  };
}
