// Stałe odcinki: podbiegi i zbiegi, które biegacz powtarza (jak segmenty na Stravie).
// Odcinek to punkt startu i mety. Przejście liczy się, gdy ślad minie start (do 30 m), a potem metę,
// w rozsądnym czasie i dystansie. Ślad GPS służy tylko do obliczeń w pamięci i nie jest zapisywany.

import type { Env } from "./env";
import type { Zapis } from "./forma";

export interface Odcinek { nazwa: string; start: [number, number]; meta: [number, number] }
export interface Przejscie {
  id: string; // bieg w Garminie
  d: string; // data
  t: number; // czas, s
  km: number; // dystans odcinka w tym przejściu
  g: number; // zmiana wysokości, m (ujemna na zbiegu)
  hr: number | null; // średnie tętno (z przesunięciem 30 s: tętno reaguje z opóźnieniem)
  hm: number | null; // najwyższe tętno
  pl: number | null; // sekundy powyżej limitu tętna (null = bez limitu)
  tn: number | null; // podbiegi: czas przeliczony na tętno odniesienia (63% rezerwy), s
}

const R = 30; // m: jak blisko startu i mety musi przejść ślad
export const ODCINKI_KEY = "forma:odcinki";
const ODN = 0.63; // tętno odniesienia jak w podejściach

/** „Nazwa | 54.56154, 18.36763 | 54.56332, 18.36752” w liniach. */
export function parseOdcinki(txt: string): { lista: Odcinek[]; bledy: string[] } {
  const lista: Odcinek[] = [], bledy: string[] = [];
  const pkt = (s: string): [number, number] | null => {
    const m = s.trim().match(/^(-?\d{1,2}(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:[.,]\d+)?)$/);
    if (!m) return null;
    const la = Number(m[1].replace(",", ".")), lo = Number(m[2].replace(",", "."));
    return Math.abs(la) <= 90 && Math.abs(lo) <= 180 ? [la, lo] : null;
  };
  for (const l of txt.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
    const [nazwa, a, b] = l.split("|").map((x) => x?.trim() ?? "");
    const start = a ? pkt(a) : null, meta = b ? pkt(b) : null;
    if (!nazwa || !start || !meta) { bledy.push(`odcinek „${l.slice(0, 40)}”: potrzebne „Nazwa | start | meta”`); continue; }
    if (lista.some((o) => o.nazwa === nazwa)) { bledy.push(`odcinek „${nazwa}” jest dwa razy`); continue; }
    lista.push({ nazwa: nazwa.slice(0, 40), start, meta });
  }
  return { lista: lista.slice(0, 20), bledy };
}

/** Skrót definicji: zmiana odcinków przelicza historię od nowa. */
export const skrotOdcinkow = (l: Odcinek[]) => l.map((o) => `${o.nazwa}|${o.start.join(",")}|${o.meta.join(",")}`).join(";");

const odl = (la1: number, lo1: number, la2: number, lo2: number) =>
  Math.hypot((la2 - la1) * 110540, (lo2 - lo1) * 111320 * Math.cos((la1 * Math.PI) / 180));

/** Najbliższe punkty każdego przejścia przez okrąg R wokół punktu. */
function przejscia(z: Zapis, p: [number, number]): number[] {
  const out: number[] = [];
  let best = -1, bd = Infinity;
  for (let i = 0; i < z.n; i++) {
    const la = z.lat[i], lo = z.lon[i];
    if (Number.isNaN(la) || Number.isNaN(lo)) continue;
    const d = odl(la, lo, p[0], p[1]);
    if (d <= R) { if (d < bd) { bd = d; best = i; } }
    else if (best >= 0 && d > 2 * R) { out.push(best); best = -1; bd = Infinity; }
  }
  if (best >= 0) out.push(best);
  return out;
}

/** Wszystkie przejścia odcinków w jednym biegu. */
export function znajdzPrzejscia(z: Zapis, odcinki: Odcinek[], id: string, data: string, cfg: { hrMax: number; hrSpocz: number }, limit: number | null): Record<string, Przejscie[]> {
  const wynik: Record<string, Przejscie[]> = {};
  if (!z.lat.length) return wynik;
  for (const o of odcinki) {
    const prosto = odl(o.start[0], o.start[1], o.meta[0], o.meta[1]);
    const S = przejscia(z, o.start), M = przejscia(z, o.meta);
    let od = 0;
    for (const i of S) {
      if (i < od) continue;
      const j = M.find((k) => k > i);
      if (j == null) break;
      const t = z.t[j] - z.t[i], dyst = z.dyst[j] - z.dyst[i];
      // kierunek i rozsądny przebieg: nie skrót przez cały bieg ani postój na godzinę
      if (t < 10 || t > 5400 || !(dyst >= prosto * 0.8) || dyst > prosto * 3 + 300) continue;
      let sh = 0, nh = 0, hm = 0, pl = 0;
      for (let k = i; k < z.n && z.t[k] <= z.t[j] + 30; k++) {
        if (z.t[k] < z.t[i] + 30) continue;
        const h = z.hr[k];
        if (Number.isNaN(h) || h < 40) continue;
        const dt = Math.min(5, Math.max(0, (z.t[k + 1] ?? z.t[k] + 1) - z.t[k]));
        sh += h; nh++; if (h > hm) hm = h; if (limit && h > limit) pl += dt;
      }
      const hr = nh >= 5 ? sh / nh : null;
      const wi = z.wys[i], wj = z.wys[j];
      const g = Number.isNaN(wi) || Number.isNaN(wj) ? 0 : wj - wi;
      const f = hr != null ? (hr - cfg.hrSpocz) / (cfg.hrMax - cfg.hrSpocz) : null;
      const podbieg = dyst > 0 && g / dyst >= 0.05;
      (wynik[o.nazwa] ??= []).push({
        id, d: data, t: Math.round(t), km: Math.round(dyst) / 1000, g: Math.round(g),
        hr: hr != null ? Math.round(hr) : null, hm: nh >= 5 ? Math.round(hm) : null, pl: limit && nh >= 5 ? Math.round(pl) : null,
        tn: podbieg && f != null && f >= 0.4 && f <= 0.9 ? Math.round((t * f) / ODN) : null,
      });
      od = j;
    }
  }
  return wynik;
}

export interface Zbior { skrot: string; p: Record<string, Przejscie[]> }

export async function czytajPrzejscia(env: Env): Promise<Zbior> {
  return (await env.OAUTH_KV.get<Zbior>(ODCINKI_KEY, "json")) ?? { skrot: "", p: {} };
}

/** Dopisuje przejścia jednego biegu (jeden zapis KV, tylko gdy coś znaleziono). */
export async function zapiszPrzejscia(env: Env, skrot: string, id: string, nowe: Record<string, Przejscie[]>): Promise<void> {
  if (!Object.keys(nowe).length) return;
  const z = await czytajPrzejscia(env);
  const p = z.skrot === skrot ? z.p : {};
  for (const [n, l] of Object.entries(nowe)) p[n] = [...(p[n] ?? []).filter((x) => x.id !== id), ...l].sort((a, b) => a.d.localeCompare(b.d)).slice(-60);
  await env.OAUTH_KV.put(ODCINKI_KEY, JSON.stringify({ skrot, p }));
}

/** Nowa lista odcinków: stare przejścia do kosza (jeden zapis). */
export async function wyczyscPrzejscia(env: Env, skrot: string): Promise<void> {
  await env.OAUTH_KV.put(ODCINKI_KEY, JSON.stringify({ skrot, p: {} }));
}
