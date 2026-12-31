// Indeks formy BIEGapki: własny wskaźnik wydolności z biegu (nie pomiar VO2max).
//
// Zasada: ile tlenu powinien kosztować ten odcinek (tempo, nachylenie, podłoże, wiatr) i jaką część
// rezerwy tętna zajął. Źródła wzorów:
//  - koszt biegu po płaskim 0,2 ml/kg na metr: równanie ACSM;
//  - podbiegi i marsz: Minetti i in. 2002 (doi 10.1152/japplphysiol.01177.2001);
//  - zbiegi: krzywa oparta na tętnie, minimum 0,88 przy -9% (Robb/Strava 2017), bo tętno na zbiegu
//    jest wyższe, niż wynika z kosztu tlenowego (Lemire i in. 2020);
//  - opóźnienie tętna 55 s (Hunt i in. 2015);
//  - wysokość: -6,3% VO2max na 1000 m powyżej 300 m (Wehrlin i Hallén 2006);
//  - wiatr: ostrożny współczynnik 2% kosztu na 1% masy ciała oporu. Badania różnią się: 6,13%
//    (da Silva i in. 2022), a tunel aerodynamiczny daje dużo mniej (Yamashita i in. 2024);
//  - piasek 1,15 i las 1,05: wyliczone z biegów właściciela BIEGapki (XII 2026), nie z literatury.
//
// Ślad GPS służy tylko do obliczeń w pamięci: nie jest zapisywany ani zwracany. Do serwisu pogody idzie
// współrzędna zaokrąglona do 0,1°, a do OpenStreetMap prostokąt zaokrąglony na zewnątrz do 0,02°.

import type { Env } from "./env";
import { garminBajty, garminGet } from "./garmin";
import { poChorobie, type Dziennik } from "./dziennik";
import { znajdzPrzejscia, zapiszPrzejscia, type Odcinek } from "./odcinki";

/** Stałe odcinki do wyszukania w biegu: lista i skrót definicji. */
export interface DoOdcinkow { lista: Odcinek[]; skrot: string }

/** Zmiana wersji przelicza wszystkie biegi od nowa. */
const WERSJA = 3;
const PREFIKS = `forma:${WERSJA}:`;
const CFG_KEY = "biegapka:forma:cfg";

export const WSP = { szosa: 1, las: 1.05, piasek: 1.15 } as const;
const OSLONA = { szosa: 0.5, las: 0.25, piasek: 0.8 } as const; // część wiatru z 10 m, która dociera do biegacza
const K_WIATR = 0.02;
const MIN_OKIEN = 10; // 5 minut użytecznych odcinków
// Ustalone na 162 biegach jednej osoby z lat 2025–2026, wiatr sprawdzony krzyżowo między latami:
export const OKNO = { od: 0.55, do: 0.785 } as const; // część rezerwy tętna
const F0 = 0.646; // tętno odniesienia: do niego przeliczany jest każdy odcinek
const NA_TETNO = 0.65; // indeks spada o ok. 0,5% na każde uderzenie (0,65 na całą rezerwę)
export const NA_WIATR = 0.013; // na 1 m/s, ponad fizyczną poprawkę oporu
const WIATR0 = 3;
const CZAS_INDEKSU = 7200, CZAS_ZAPISU = 3 * 3600; // po 2 h zmęczenie zaniża indeks; podejścia z pierwszych 3 h
export const UPAL_C = 25;
export const WIATR_MS = 5;
export const SNIEG_CM = 3;
export const DESZCZ_MM = 10; // od tylu mm w 72 h pytamy o błoto
export const MALO_SNU_H = 5;

export interface Cfg { hrMax: number; hrSpocz: number }
export interface Pogoda { temp: number; wilg: number; wiatr: number; skad: number; deszcz72: number | null; snieg: number | null }
/** Wynik biegu. Mieści się w metadanych KV (do 1024 bajtów), bez współrzędnych. */
export interface Wynik {
  d: string; // data
  tr: 0 | 1; // 1 = bieg w terenie
  km: number;
  n: number; // liczba odcinków 30 s
  x: number | null; // indeks
  ps: number; // udział piasku, %
  px?: number | null; // indeks samych odcinków na piasku, bez korekty podłoża
  po: number; // pominięte odcinki (sypki piasek)
  g?: number | null; // podejścia: m w górę na godzinę przy tętnie odniesienia
  gn: number; // podejścia: liczba odcinków 30 s
  zb?: number | null; // zbiegi od 10%: metry w dół na godzinę (bez przeliczania na tętno)
  zbn?: number; // zbiegi: liczba odcinków 30 s
  zh?: number | null; // tętno na zbiegach od 5% (mediana), bpm
  zhm?: number | null; // najwyższe tętno na zbiegach, bpm
  zhl?: number | null; // sekundy na zbiegach powyżej limitu tętna (null = bez limitu)
  dr?: number | null; // zmiana indeksu w drugiej połowie, %
  t?: number | null; // temperatura
  w?: number | null; // wiatr m/s
  m: 0 | 1; // 1 = mapa podłoża sprawdzona
  r?: number | null; // opad z 72 h przed biegiem, mm
  sn?: number | null; // śnieg na ziemi, cm
  se?: number | null; // sen przed biegiem, h
  st?: number | null; // stres dzień wcześniej (Garmin)
  e?: string; // błąd
  pr?: number; // liczba prób policzenia (błąd lub brak mapy: najwyżej 3)
  mb?: 1; // bieg z GPS bez mapy podłoża: spróbujemy jeszcze raz pobrać mapę
}

// ---------- plik z Garmina: ZIP i FIT ----------

/** Pierwszy plik .fit z archiwum ZIP (bez bibliotek; rozmiary z katalogu centralnego). */
export async function rozpakujFit(zip: Uint8Array): Promise<Uint8Array> {
  if (zip[8] === 0x2e && zip[9] === 0x46) return zip; // już FIT (".F")
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let k = zip.length - 22;
  while (k >= 0 && v.getUint32(k, true) !== 0x06054b50) k--;
  if (k < 0) throw new Error("to nie jest plik ZIP");
  let p = v.getUint32(k + 16, true);
  for (let i = v.getUint16(k + 10, true); i > 0; i--) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const metoda = v.getUint16(p + 10, true), rozm = v.getUint32(p + 20, true);
    const ln = v.getUint16(p + 28, true), le = v.getUint16(p + 30, true), lk = v.getUint16(p + 32, true);
    const nazwa = new TextDecoder().decode(zip.subarray(p + 46, p + 46 + ln));
    if (/\.fit$/i.test(nazwa)) {
      const h = v.getUint32(p + 42, true);
      const od = h + 30 + v.getUint16(h + 26, true) + v.getUint16(h + 28, true);
      const dane = zip.subarray(od, od + rozm);
      if (metoda === 0) return dane;
      if (metoda !== 8) throw new Error(`nieznana kompresja ZIP (${metoda})`);
      const s = new Response(dane as unknown as BodyInit).body!.pipeThrough(new DecompressionStream("deflate-raw"));
      return new Uint8Array(await new Response(s).arrayBuffer());
    }
    p += 46 + ln + le + lk;
  }
  throw new Error("w archiwum nie ma pliku FIT");
}

export interface Zapis { n: number; t: Float64Array; hr: Float32Array; dyst: Float32Array; wys: Float32Array; kad: Float32Array; lat: Float32Array; lon: Float32Array }

interface Def { le: boolean; rozm: number; rekord: boolean; pola: { nr: number; od: number; rozm: number }[] }
const FIT_EPOKA = 631065600;

/** Tylko wiadomości „record” (20) i tylko potrzebne pola: szybko i bez zewnętrznych bibliotek. */
export function czytajFit(b: Uint8Array): Zapis {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 14 || v.getUint32(8, true) !== 0x5449462e) throw new Error("to nie jest plik FIT");
  let p = b[0];
  const koniec = Math.min(b.length, p + v.getUint32(4, true));
  const max = Math.ceil(b.length / 8);
  const t = new Float64Array(max), hr = new Float32Array(max), dyst = new Float32Array(max), wys = new Float32Array(max);
  const kad = new Float32Array(max), lat = new Float32Array(max), lon = new Float32Array(max);
  const defs: (Def | undefined)[] = [];
  let n = 0, czas = 0;
  const POTRZEBNE = new Set([253, 0, 1, 2, 3, 4, 5, 78]);
  while (p < koniec) {
    const h = b[p++];
    let typ: number;
    if (h & 0x80) {
      typ = (h >> 5) & 3;
      const o = h & 31;
      czas += (o - (czas & 31) + 32) & 31;
    } else if (h & 0x40) {
      typ = h & 15;
      const le = b[p + 1] === 0;
      const nrGl = v.getUint16(p + 2, le);
      const ile = b[p + 4];
      p += 5;
      const pola: Def["pola"] = [];
      let od = 0;
      for (let i = 0; i < ile; i++, p += 3) {
        if (nrGl === 20 ? POTRZEBNE.has(b[p]) : b[p] === 253) pola.push({ nr: b[p], od, rozm: b[p + 1] });
        od += b[p + 1];
      }
      if (h & 0x20) { const dev = b[p++]; for (let i = 0; i < dev; i++, p += 3) od += b[p + 1]; }
      defs[typ] = { le, rozm: od, rekord: nrGl === 20, pola };
      continue;
    } else typ = h & 15;
    const d = defs[typ];
    if (!d) throw new Error("uszkodzony plik FIT");
    if (p + d.rozm > koniec) break;
    let rh = NaN, rd = NaN, rw = NaN, rk = NaN, ry = NaN, rx = NaN;
    for (const f of d.pola) {
      const q = p + f.od;
      if (f.nr === 253) { if (f.rozm === 4) { const c = v.getUint32(q, d.le); if (c !== 0xffffffff) czas = c; } }
      else if (f.nr === 3) { if (b[q] !== 255) rh = b[q]; }
      else if (f.nr === 4) { if (b[q] !== 255) rk = b[q]; }
      else if (f.nr === 5) { const x = v.getUint32(q, d.le); if (x !== 0xffffffff) rd = x / 100; }
      else if (f.nr === 2) { const x = v.getUint16(q, d.le); if (x !== 0xffff && Number.isNaN(rw)) rw = x / 5 - 500; }
      else if (f.nr === 78) { const x = v.getUint32(q, d.le); if (x !== 0xffffffff) rw = x / 5 - 500; }
      else if (f.nr === 0) { const x = v.getInt32(q, d.le); if (x !== 0x7fffffff) ry = (x * 180) / 2147483648; }
      else if (f.nr === 1) { const x = v.getInt32(q, d.le); if (x !== 0x7fffffff) rx = (x * 180) / 2147483648; }
    }
    p += d.rozm;
    if (!d.rekord || !czas) continue;
    const c = czas + FIT_EPOKA;
    if (n && c <= t[n - 1]) continue;
    t[n] = c; hr[n] = rh; dyst[n] = rd; wys[n] = rw; kad[n] = rk; lat[n] = ry; lon[n] = rx;
    n++;
  }
  return { n, t, hr, dyst, wys, kad, lat, lon };
}

// ---------- obliczenia ----------

/** Średnia krocząca o szerokości 2r+1 (na brzegach krótsza). */
function wygladz(x: Float64Array, r: number): Float64Array {
  const n = x.length, y = new Float64Array(n);
  let s = 0;
  for (let i = 0; i < Math.min(r, n); i++) s += x[i];
  for (let i = 0; i < n; i++) {
    if (i + r < n) s += x[i + r];
    if (i - r - 1 >= 0) s -= x[i - r - 1];
    y[i] = s / (Math.min(n - 1, i + r) - Math.max(0, i - r) + 1);
  }
  return y;
}
function pochodna(x: Float64Array): Float64Array {
  const n = x.length, y = new Float64Array(n);
  for (let i = 0; i < n; i++) { const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1); y[i] = b > a ? (x[b] - x[a]) / (b - a) : 0; }
  return y;
}
/** Opóźniona odpowiedź tętna: filtr wykładniczy ze stałą 55 s. */
function opoznij(x: Float64Array): Float64Array {
  const a = Math.exp(-1 / 55), y = new Float64Array(x.length);
  let s = x[0] ?? 0;
  for (let i = 0; i < x.length; i++) y[i] = s = (1 - a) * x[i] + a * s;
  return y;
}
export function mediana(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
}

/** Koszt względem biegu po płaskim (1 = płasko). */
export function wspNachylenia(i: number, marsz: boolean): number {
  if (marsz) return (((((280.5 * i - 58.7) * i - 76.8) * i + 51.9) * i + 19.6) * i + 2.5) / 3.6;
  if (i >= 0) return (((((155.4 * i - 30.4) * i - 43.3) * i + 46.3) * i + 19.5) * i + 3.6) / 3.6;
  return i >= -0.18 ? 1 - 0.12 * (1 - ((i + 0.09) / 0.09) ** 2) : 1 + (-0.18 - i);
}

export type Pierscien = [number, number][]; // [lat, lon]
export interface Dodatki { teren: boolean; masa: number; wzrostCm: number; pogoda: Pogoda | null; plaze: Pierscien[] | null; odniesienie: number | null; pelny?: boolean; limit?: number | null }
/** Długi bieg godzina po godzinie: indeks i podejścia (null = za mało odcinków w tej godzinie). */
export interface Godziny { x: (number | null)[]; g: (number | null)[]; z?: (number | null)[] }
const CZAS_PELNY = 12 * 3600; // odporność na zmęczenie: do 12 h biegu
export const DLUGI_MIN = 150; // od 2,5 h liczymy odporność na zmęczenie

/** Czy punkt leży na plaży; bufor w metrach, bo granica plaży w OSM kończy się na linii wody. */
export function naPlazy(la: number, lo: number, plaze: Pierscien[], bufor: number): boolean {
  const mx = 111320 * Math.cos((la * Math.PI) / 180), my = 110540;
  for (const r of plaze) {
    let wewn = false, blisko = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const y1 = (r[i][0] - la) * my, x1 = (r[i][1] - lo) * mx, y2 = (r[j][0] - la) * my, x2 = (r[j][1] - lo) * mx;
      if (y1 > 0 !== y2 > 0 && 0 < ((x2 - x1) * -y1) / (y2 - y1) + x1) wewn = !wewn;
      if (bufor && !blisko) {
        const dx = x2 - x1, dy = y2 - y1, l = dx * dx + dy * dy;
        const s = l ? Math.max(0, Math.min(1, -(x1 * dx + y1 * dy) / l)) : 0;
        const ex = x1 + s * dx, ey = y1 + s * dy;
        if (ex * ex + ey * ey <= bufor * bufor) blisko = true;
      }
    }
    if (wewn || blisko) return true;
  }
  return false;
}

/** Cały bieg → indeks, podejścia, udział piasku. Czyste obliczenia, bez sieci. */
export function policzBieg(z: Zapis, cfg: Cfg, o: Dodatki): Omit<Wynik, "d" | "km" | "e"> & { godz?: Godziny } {
  const pusty = { tr: (o.teren ? 1 : 0) as 0 | 1, n: 0, x: null, ps: 0, po: 0, gn: 0, t: o.pogoda?.temp ?? null, w: o.pogoda?.wiatr ?? null, r: o.pogoda?.deszcz72 ?? null, sn: o.pogoda?.snieg ?? null, m: (o.plaze ? 1 : 0) as 0 | 1 };
  if (z.n < 300) return pusty;
  // siatka co 1 s
  const N = Math.min(Math.round(z.t[z.n - 1] - z.t[0]) + 1, o.pelny ? CZAS_PELNY : CZAS_ZAPISU);
  const siatka = (src: Float32Array): Float64Array => {
    const y = new Float64Array(N).fill(NaN);
    let j = -1; // ostatnia poprawna próbka
    for (let i = 0; i < z.n; i++) {
      if (Number.isNaN(src[i])) continue;
      const b = Math.round(z.t[i] - z.t[0]);
      if (b >= N) break;
      if (j < 0) for (let s = 0; s <= b; s++) y[s] = src[i];
      else { const a = Math.round(z.t[j] - z.t[0]); for (let s = a + 1; s <= b; s++) y[s] = src[j] + ((src[i] - src[j]) * (s - a)) / (b - a); }
      j = i;
    }
    if (j >= 0) for (let s = Math.round(z.t[j] - z.t[0]) + 1; s < N; s++) y[s] = src[j];
    return y;
  };
  const h = siatka(z.hr), ds = siatka(z.dyst), wys = wygladz(siatka(z.wys), 15), kd = siatka(z.kad);
  if (Number.isNaN(h[0]) || Number.isNaN(ds[0]) || Number.isNaN(wys[0])) return pusty;
  const maKad = !Number.isNaN(kd[0]);
  const v = wygladz(pochodna(ds), 7), vz = wygladz(pochodna(wys), 15);

  // odrzucone sekundy: przerwy w zapisie, skoki tętna, tętno powyżej maksymalnego; margines 60 s
  const zle = new Uint8Array(N);
  const kiepskie = new Int32Array(N + 1);
  const zn = (a: number, b: number) => { kiepskie[Math.max(0, a - 60)]++; kiepskie[Math.min(N, b + 61)]--; };
  for (let i = 1; i < z.n; i++) if (z.t[i] - z.t[i - 1] > 5) zn(Math.round(z.t[i - 1] - z.t[0]), Math.min(N - 1, Math.round(z.t[i] - z.t[0])));
  for (let i = 5; i < N; i++) if (Math.abs(h[i] - h[i - 5]) > 12 || h[i] > cfg.hrMax) zn(i, i);
  for (let i = 0, s = 0; i < N; i++) { s += kiepskie[i]; zle[i] = s > 0 ? 1 : 0; }

  // podłoże i kierunek co 10 s
  const maGps = z.lat.length > 0;
  const la = siatkaRzadka(z, z.lat, N), lo = siatkaRzadka(z, z.lon, N);
  const K = Math.ceil(N / 10);
  const piasek = new Uint8Array(K), ux = new Float32Array(K), uy = new Float32Array(K);
  if (maGps) for (let k = 0; k < K; k++) {
    if (Number.isNaN(la[k])) continue;
    // podłoże sprawdzane co 30 s (tyle trwa odcinek), żeby nie liczyć długich granic plaży za często
    if (o.plaze?.length) piasek[k] = k % 3 === 0 || Number.isNaN(la[k - (k % 3)]) ? (naPlazy(la[k], lo[k], o.plaze, o.teren ? 20 : 0) ? 1 : 0) : piasek[k - (k % 3)];
    const a = Math.max(0, k - 1), b = Math.min(K - 1, k + 1);
    const y = (la[b] - la[a]) * 110540, x = (lo[b] - lo[a]) * 111320 * Math.cos((la[k] * Math.PI) / 180), l = Math.hypot(x, y);
    if (l > 5) { ux[k] = x / l; uy[k] = y / l; }
  }

  // opór powietrza: siła w % masy ciała; powierzchnia czołowa 0,266 × powierzchnia ciała (Du Bois)
  const czolo = 0.266 * 0.007184 * o.masa ** 0.425 * o.wzrostCm ** 0.725;
  const gest = (1.293 * 273) / (273 + (o.pogoda?.temp ?? 15));
  const kat = ((o.pogoda?.skad ?? 0) * Math.PI) / 180, W = o.pogoda?.wiatr ?? 0;
  const podl = o.teren ? "las" : "szosa";

  const koszt = new Float64Array(N), surowy = new Float64Array(N), g = new Float64Array(N), marsz = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const a = Math.max(0, i - 20), b = Math.min(N - 1, i + 20), dx = ds[b] - ds[a];
    const nach = dx > 15 ? Math.max(-0.4, Math.min(0.4, (wys[b] - wys[a]) / dx)) : 0;
    g[i] = nach;
    const m = (maKad && kd[i] < 70) || v[i] < 1.4;
    marsz[i] = m ? 1 : 0;
    const k = (i / 10) | 0, rodzaj = piasek[k] ? "piasek" : podl;
    const wx = -W * OSLONA[rodzaj] * Math.sin(kat), wy = -W * OSLONA[rodzaj] * Math.cos(kat);
    const jest = ux[k] !== 0 || uy[k] !== 0;
    const rx = v[i] * ux[k] - wx, ry = v[i] * uy[k] - wy;
    const wzdluz = jest ? rx * ux[k] + ry * uy[k] : v[i], calk = jest ? Math.hypot(rx, ry) : v[i];
    const opor = ((0.5 * gest * 0.9 * czolo * calk * wzdluz) / (o.masa * 9.81)) * 100;
    surowy[i] = 12 * v[i] * Math.sqrt(1 + nach * nach) * wspNachylenia(nach, m) * (1 + K_WIATR * opor);
    koszt[i] = surowy[i] * WSP[rodzaj];
  }
  const y = opoznij(koszt), ys = opoznij(surowy), gl = opoznij(g);

  const rez = cfg.hrMax - cfg.hrSpocz;
  const wyn: { s: number; x: number; ps: number; xs: number }[] = [], gora: number[] = [];
  // odporność na zmęczenie: te same odcinki i przeliczenia, ale bez limitu 2 h, osobno dla każdej godziny
  const hx: number[][] = [], hg: number[][] = [], hz: number[][] = [], dol: number[] = [];
  // tętno na zbiegach od 5% (szerzej niż metry w dół: szybkie zbiegi bywają też po łagodnym)
  const hzb: number[] = []; let hzMax = 0, hzPonad = 0;
  const doGodz = (t: number[][], s: number, v: number) => { const k = Math.floor(s / 3600); (t[k] ??= []).push(v); };
  for (let s = 600; s + 30 <= N; s += 30) {
    let sh = 0, sy = 0, sys = 0, sg = 0, sw = 0, svz = 0, sp = 0, vmin = 9, vm30 = 9, zl = 0, gt = 0, mr = 0;
    for (let i = s - 60; i < s + 30; i++) { if (v[i] < vmin) vmin = v[i]; mr += marsz[i]; if (i >= s - 30) zl |= zle[i]; }
    for (let i = s; i < s + 30; i++) { sh += h[i]; sy += y[i]; sys += ys[i]; sg += gl[i]; sw += wys[i]; svz += vz[i]; sp += piasek[(i / 10) | 0]; gt += g[i]; if (v[i] < vm30) vm30 = v[i]; }
    if (zl) continue;
    const hr = sh / 30, f = (hr - cfg.hrSpocz) / rez, wm = sw / 30;
    // podejścia: nachylenie od 10%, przeliczone na 63% rezerwy tętna
    // warunek ruchu w pionie, nie w poziomie: na bardzo stromym podejściu marsz bywa wolniejszy niż 0,4 m/s
    const vzs = svz / 30;
    if (gt / 30 >= 0.1 && vzs >= 0.05 && vm30 > 0.15 && f >= 0.52 && f <= 0.76) {
      const gm = (vzs * 3600 * 0.63) / f;
      if (s < CZAS_ZAPISU) gora.push(gm);
      if (o.pelny) doGodz(hg, s, gm);
    }
    // zbiegi: nachylenie od -10%, ciągły ruch; bez tętna, bo na zbiegu nie odpowiada wysiłkowi
    if (s < CZAS_ZAPISU && gt / 30 <= -0.05 && vm30 > 0.8) {
      hzb.push(hr);
      for (let i = s; i < s + 30; i++) { if (h[i] > hzMax) hzMax = h[i]; if (o.limit && h[i] > o.limit) hzPonad++; }
    }
    if (gt / 30 <= -0.1 && vzs <= -0.05 && vm30 > 0.3) {
      const zm = -vzs * 3600;
      if (s < CZAS_ZAPISU) dol.push(zm);
      if (o.pelny) doGodz(hz, s, zm);
    }
    // indeks tylko z biegu po łagodnym terenie: marsz i strome odcinki zaniżały go o 10–30%
    if (vmin < 0.7 || mr > 4 || f < OKNO.od || f > OKNO.do || sg / 30 < -0.05 || sg / 30 > 0.08) continue;
    const A = Math.max(0.5, 1 - (0.063 * Math.max(0, wm - 300)) / 1000) / (1 + NA_TETNO * (f - F0));
    const q = { s, x: (3.5 + sy / 30 / f) / A, xs: (3.5 + sys / 30 / f) / A, ps: sp / 30 };
    if (o.pelny && !(q.ps > 0.5 && o.odniesienie != null && q.x < 0.8 * o.odniesienie)) doGodz(hx, s, q.x);
    if (s < CZAS_INDEKSU) wyn.push(q);
  }
  // sypki piasek: odcinek na plaży dużo słabszy od zwykłego poziomu biegacza nie mówi nic o formie
  const uzyte = wyn.filter((q) => !(q.ps > 0.5 && o.odniesienie != null && q.x < 0.8 * o.odniesienie));
  const po = wyn.length - uzyte.length;
  const kw = o.pogoda ? 1 + NA_WIATR * (Math.min(10, W) - WIATR0) : 1;
  const r1 = (x: number | null) => (x == null ? null : Math.round(x * 10) / 10);
  const dosc = uzyte.length >= MIN_OKIEN;
  const pol = uzyte.length >> 1;
  const a = mediana(uzyte.slice(0, pol).map((q) => q.x)), b = mediana(uzyte.slice(pol).map((q) => q.x));
  const naPiasku = uzyte.filter((q) => q.ps > 0.5);
  let ileP = 0, ileGps = 0;
  for (let k = 0; k < K; k++) if (!Number.isNaN(la[k])) { ileGps++; ileP += piasek[k]; } // bez postojów i dziur w GPS
  return {
    ...pusty,
    n: uzyte.length,
    x: dosc ? r1(mediana(uzyte.map((q) => q.x))! * kw) : null,
    ps: Math.round((100 * ileP) / Math.max(1, ileGps)),
    px: naPiasku.length >= MIN_OKIEN ? r1(mediana(naPiasku.map((q) => q.xs))! * kw) : null,
    po,
    g: gora.length >= MIN_OKIEN ? Math.round(mediana(gora)!) : null,
    gn: gora.length,
    dr: uzyte.length >= 40 && a && b ? r1((100 * (b - a)) / a) : null,
    zb: dol.length >= MIN_OKIEN ? Math.round(mediana(dol)!) : null,
    zbn: dol.length,
    zh: hzb.length >= 4 ? Math.round(mediana(hzb)!) : null,
    zhm: hzb.length >= 4 ? Math.round(hzMax) : null,
    zhl: hzb.length >= 4 && o.limit ? hzPonad : null,
    ...(o.pelny ? { godz: {
      z: Array.from({ length: Math.ceil(N / 3600) }, (_, k) => (hz[k]?.length ?? 0) >= MIN_OKIEN ? Math.round(mediana(hz[k])!) : null),
      x: Array.from({ length: Math.ceil(N / 3600) }, (_, k) => (hx[k]?.length ?? 0) >= MIN_OKIEN ? r1(mediana(hx[k])! * kw) : null),
      g: Array.from({ length: Math.ceil(N / 3600) }, (_, k) => (hg[k]?.length ?? 0) >= MIN_OKIEN ? Math.round(mediana(hg[k])!) : null),
    } } : {}),
  };
}

// ---------- odporność na zmęczenie (długie biegi) ----------

export const ZM_KEY = "forma:zmeczenie";
export interface Zm { d: string; km: number; min: number; tr: 0 | 1; x: (number | null)[]; g: (number | null)[]; z?: (number | null)[] }
export async function czytajZmeczenie(env: Env): Promise<Record<string, Zm>> {
  return (await env.OAUTH_KV.get<Record<string, Zm>>(ZM_KEY, "json")) ?? {};
}
async function zapiszZmeczenie(env: Env, id: string, z: Zm): Promise<void> {
  const m = await czytajZmeczenie(env);
  m[id] = z;
  await env.OAUTH_KV.put(ZM_KEY, JSON.stringify(m));
}
/** Zmiana po 2 h względem pierwszych 2 h, w %: indeks (płaskie, przy stałym tętnie) i podejścia. */
export function odpornosc(z: Zm): { x: number | null; g: number | null; z: number | null } {
  const zm = (l: (number | null)[]) => {
    const a = mediana(l.slice(0, 2).filter((v): v is number => v != null)), b = mediana(l.slice(2).filter((v): v is number => v != null));
    return a && b ? Math.round((1000 * (b - a)) / a) / 10 : null;
  };
  return { x: zm(z.x), g: zm(z.g), z: zm(z.z ?? []) };
}

/** Współrzędna co 10 s (najbliższa próbka do 5 s), bez interpolacji przez przerwy. */
function siatkaRzadka(z: Zapis, src: Float32Array, N: number): Float32Array {
  const y = new Float32Array(Math.ceil(N / 10)).fill(NaN);
  for (let i = 0; i < z.n; i++) {
    if (Number.isNaN(src[i])) continue;
    const k = Math.round((z.t[i] - z.t[0]) / 10);
    if (k < y.length && Number.isNaN(y[k])) y[k] = src[i];
  }
  return y;
}

// ---------- pogoda i mapa ----------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

/** Open-Meteo: godzina najbliższa środkowi biegu. Błąd = brak pogody, a nie brak wyniku. */
export async function pogoda(lat: number, lon: number, czasS: number): Promise<Pogoda | null> {
  try {
    const d = new Date(czasS * 1000), dzien = d.toISOString().slice(0, 10);
    const u = new URL("https://historical-forecast-api.open-meteo.com/v1/forecast");
    for (const [k, v] of Object.entries({
      latitude: lat.toFixed(1), longitude: lon.toFixed(1), start_date: new Date((czasS - 3 * 86400) * 1000).toISOString().slice(0, 10), end_date: dzien,
      hourly: "temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,precipitation,snow_depth", wind_speed_unit: "ms", timezone: "GMT",
    })) u.searchParams.set(k, v);
    const r = await fetch(u, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const h = ((await r.json()) as J)?.hourly;
    const i = 72 + Math.min(23, d.getUTCHours() + (d.getUTCMinutes() >= 30 ? 1 : 0)); // trzy doby wcześniej + godzina biegu
    const w = { temp: h?.temperature_2m?.[i], wilg: h?.relative_humidity_2m?.[i], wiatr: h?.wind_speed_10m?.[i], skad: h?.wind_direction_10m?.[i] };
    if (!Object.values(w).every((x) => typeof x === "number")) return null;
    const op = (h?.precipitation ?? []).slice(i - 72, i).filter((x: unknown) => typeof x === "number") as number[];
    const sn = h?.snow_depth?.[i];
    return { ...(w as Pogoda), deszcz72: op.length >= 60 ? Math.round(op.reduce((a, b) => a + b, 0) * 10) / 10 : null, snieg: typeof sn === "number" ? Math.round(sn * 100) : null };
  } catch {
    return null;
  }
}

/** Plaże z OpenStreetMap w prostokącie obejmującym bieg. null = mapa niedostępna. */
export async function plaze(env: Env, minLa: number, minLo: number, maxLa: number, maxLo: number): Promise<Pierscien[] | null> {
  const s = 0.02;
  const bb = [Math.floor(minLa / s) * s, Math.floor(minLo / s) * s, Math.ceil(maxLa / s) * s, Math.ceil(maxLo / s) * s].map((x) => x.toFixed(2)).join(",");
  const klucz = `forma:mapa:${bb}`;
  const zap = await env.OAUTH_KV.get<Pierscien[]>(klucz, "json");
  if (zap) return zap;
  try {
    const q = `[out:json][timeout:20];(way["natural"~"^(beach|sand)$"](${bb});relation["natural"~"^(beach|sand)$"](${bb}););out geom;`;
    const r = await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "BIEGapka/1.0 (prywatny panel treningowy)" },
      body: `data=${encodeURIComponent(q)}`,
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) return null;
    const w = pierscienie(await r.json());
    if (w) await env.OAUTH_KV.put(klucz, JSON.stringify(w), { expirationTtl: 180 * 86400 });
    return w;
  } catch {
    return null;
  }
}

export function pierscienie(j: J): Pierscien[] | null {
  if (!Array.isArray(j?.elements)) return null;
  const linie: Pierscien[] = [];
  const pkt = (g: J[]): Pierscien => g.filter(Boolean).map((p) => [Math.round(p.lat * 1e5) / 1e5, Math.round(p.lon * 1e5) / 1e5]);
  for (const e of j.elements) {
    if (e.type === "way" && e.geometry) linie.push(pkt(e.geometry));
    // relacja: odcinki granicy trzeba skleić w zamknięte pierścienie
    if (e.type === "relation") linie.push(...sklej((e.members ?? []).filter((m: J) => m.type === "way" && m.role !== "inner" && m.geometry).map((m: J) => pkt(m.geometry))));
  }
  return linie.filter((r) => r.length >= 4);
}

function sklej(cz: Pierscien[]): Pierscien[] {
  const out: Pierscien[] = [], rowne = (a: [number, number], b: [number, number]) => a[0] === b[0] && a[1] === b[1];
  const reszta = cz.filter((c) => c.length > 1);
  while (reszta.length) {
    let r = reszta.pop()!;
    for (let zm = true; zm && !rowne(r[0], r[r.length - 1]); ) {
      zm = false;
      for (let i = 0; i < reszta.length; i++) {
        const c = reszta[i], k = r[r.length - 1];
        if (rowne(c[0], k)) r = [...r, ...c.slice(1)];
        else if (rowne(c[c.length - 1], k)) r = [...r, ...[...c].reverse().slice(1)];
        else continue;
        reszta.splice(i, 1); zm = true; break;
      }
    }
    out.push(r);
  }
  return out;
}

// ---------- zapis i kolejka ----------

export async function czytajCfg(env: Env): Promise<Cfg | null> {
  return env.OAUTH_KV.get<Cfg>(CFG_KEY, "json");
}
/** Tętno maks. i spoczynkowe zapisane raz: zmiana w trakcie zepsułaby porównywalność. */
export async function zapiszCfg(env: Env, c: Cfg): Promise<void> {
  await env.OAUTH_KV.put(CFG_KEY, JSON.stringify(c));
}

/** Każdy bieg to osobny klucz z wynikiem w metadanych: jedno zapytanie zwraca wszystko. */
/** Jeden zapisany wynik (odczyt, nie zapis: odczytów darmowy KV ma 100 razy więcej). */
export async function czytajWynik(env: Env, id: string): Promise<Wynik | null> {
  return (await env.OAUTH_KV.getWithMetadata<Wynik>(PREFIKS + id)).metadata ?? null;
}
export async function czytajWyniki(env: Env): Promise<Map<string, Wynik>> {
  const m = new Map<string, Wynik>();
  let cursor: string | undefined;
  do {
    const l = await env.OAUTH_KV.list<Wynik>({ prefix: PREFIKS, cursor });
    for (const k of l.keys) if (k.metadata) m.set(k.name.slice(PREFIKS.length), k.metadata);
    cursor = l.list_complete ? undefined : l.cursor;
  } while (cursor);
  return m;
}

/** Sen z nocy przed biegiem i stres z poprzedniego dnia, z Garmina. Brak danych nie blokuje wyniku. */
async function senIStres(env: Env, data: string): Promise<{ se: number | null; st: number | null }> {
  const wczoraj = new Date(Date.parse(`${data}T12:00:00Z`) - 864e5).toISOString().slice(0, 10);
  const [s, d] = await Promise.all([
    garminGet(env, "/sleep-service/sleep/dailySleepSummariesByDate", { startDate: data, endDate: data }).catch(() => null),
    garminGet(env, `/usersummary-service/stats/stress/daily/${wczoraj}/${wczoraj}`).catch(() => null),
  ]);
  const sek = Number((s as J)?.[0]?.sleepTimeSeconds), stres = Number((d as J)?.[0]?.values?.overallStressLevel ?? (d as J)?.[0]?.overallStressLevel);
  return { se: sek > 0 ? Math.round(sek / 360) / 10 : null, st: stres > 0 ? stres : null };
}

export interface BiegDoLiczenia { id: string; data: string; teren: boolean; km: number; min?: number; la?: number; lo?: number; gora?: number }

/** Pobiera plik biegu, liczy i zapisuje. Błąd też jest zapisywany (na dobę), żeby kolejka nie stanęła. */
export async function przelicz(env: Env, b: BiegDoLiczenia, cfg: Cfg, masa: number, wzrostCm: number, odniesienie: number | null, proba = 1, tylkoZm = false, limit: number | null = null, odc: DoOdcinkow | null = null): Promise<Wynik> {
  // Wyniki zapisują się NA STAŁE (bez wygasania): wcześniej wygasały po dobie i wszystko liczyło się od nowa.
  const blad = async (e: string): Promise<Wynik> => {
    const w: Wynik = { d: b.data, tr: b.teren ? 1 : 0, km: b.km, n: 0, x: null, ps: 0, po: 0, gn: 0, m: 0, e, pr: proba };
    await env.OAUTH_KV.put(PREFIKS + b.id, "1", { metadata: w });
    return w;
  };
  // bez znacznika przed obliczeniami: próbę zapisuje kolejka (oszczędność zapisów w darmowym KV)
  try {
    const z = czytajFit(await rozpakujFit(await garminBajty(env, `/download-service/files/activity/${b.id}`)));
    if (odc?.lista.length) await zapiszPrzejscia(env, odc.skrot, b.id, znajdzPrzejscia(z, odc.lista, b.id, b.data, cfg, limit));
    let laMin = 90, laMax = -90, loMin = 180, loMax = -180, sLa = 0, sLo = 0, ile = 0;
    for (let i = 0; i < z.n; i += 5) {
      const a = z.lat[i], o = z.lon[i];
      if (Number.isNaN(a) || Number.isNaN(o)) continue;
      if (a < laMin) laMin = a; if (a > laMax) laMax = a; if (o < loMin) loMin = o; if (o > loMax) loMax = o;
      sLa += a; sLo += o; ile++;
    }
    const maGps = ile > 20;
    const [pog, pl] = maGps
      ? await Promise.all([pogoda(sLa / ile, sLo / ile, (z.t[0] + z.t[z.n - 1]) / 2), plaze(env, laMin, loMin, laMax, loMax)])
      : [null, null];
    const pelny = (b.min ?? 0) >= DLUGI_MIN;
    const { godz, ...wynik } = policzBieg(z, cfg, { teren: b.teren, masa, wzrostCm, pogoda: pog, plaze: pl, odniesienie, pelny, limit });
    // długi bieg: godzina po godzinie do osobnego klucza (metadane wyniku mają limit 1 KB)
    if (godz) await zapiszZmeczenie(env, b.id, { d: b.data, km: b.km, min: b.min ?? 0, tr: b.teren ? 1 : 0, ...godz });
    if (tylkoZm) return { d: b.data, km: b.km, ...wynik, pr: proba };
    const w: Wynik = { d: b.data, km: b.km, ...(await senIStres(env, b.data)), ...wynik, pr: proba };
    // bez mapy wynik też zostaje; oznaczony, żeby w tle spróbować jeszcze raz pobrać mapę
    if (maGps && !pl) w.mb = 1;
    await env.OAUTH_KV.put(PREFIKS + b.id, "1", { metadata: w });
    return w;
  } catch (err) {
    if (tylkoZm) throw err;
    return blad(String((err as Error)?.message ?? err).slice(0, 120));
  }
}

/** Tylko stałe odcinki w starszym biegu: pobranie pliku i wyszukanie przejść (zapis tylko, gdy coś jest). */
export async function szukajOdcinkow(env: Env, b: BiegDoLiczenia, cfg: Cfg, limit: number | null, odc: DoOdcinkow): Promise<void> {
  const z = czytajFit(await rozpakujFit(await garminBajty(env, `/download-service/files/activity/${b.id}`)));
  await zapiszPrzejscia(env, odc.skrot, b.id, znajdzPrzejscia(z, odc.lista, b.id, b.data, cfg, limit));
}

// ---------- trend ----------

/** Waga biegu w trendzie: im więcej zakłóceń, tym mniejsza; w chorobie i do 7 dni po niej zero. */
export function waga(w: Wynik, id?: string, dz?: Dziennik): number {
  if (dz && poChorobie(dz, w.d)) return 0;
  const bl = id && dz ? dz.bloto[id] ?? 0 : 0;
  return (w.ps >= 30 ? 0.5 : 1) * ((w.t ?? 0) >= UPAL_C ? 0.5 : 1) * ((w.w ?? 0) >= WIATR_MS ? 0.7 : 1)
    * (w.tr && (w.sn ?? 0) >= SNIEG_CM ? 0.5 : 1) * (bl === 2 ? 0.5 : bl === 1 ? 0.8 : 1);
}
export function medianaWazona(xs: [number, number][]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a[0] - b[0]), pol = s.reduce((a, b) => a + b[1], 0) / 2;
  let c = 0;
  for (let i = 0; i < s.length; i++) {
    c += s[i][1];
    if (Math.abs(c - pol) < 1e-9 && i + 1 < s.length) return (s[i][0] + s[i + 1][0]) / 2;
    if (c > pol) return s[i][0];
  }
  return s[s.length - 1][0];
}
export interface PunktTrendu { d: string; x: number; tr: number }
/** Trend: mediana ważona z 5 ostatnich biegów tego samego rodzaju (szosa albo teren). */
export function trend(wyniki: Map<string, Wynik>, teren: boolean, dz?: Dziennik): PunktTrendu[] {
  const l = [...wyniki].filter(([id, w]) => w.x != null && !!w.tr === teren && waga(w, id, dz) > 0).sort((a, b) => a[1].d.localeCompare(b[1].d));
  return l.map(([, w], i) => ({ d: w.d, x: w.x!, tr: Math.round(10 * medianaWazona(l.slice(Math.max(0, i - 4), i + 1).map(([id, q]) => [q.x!, waga(q, id, dz)]))!) / 10 }));
}

export interface Wplyw { nazwa: string; n: number; r: number; naJednostke: number; pewny: boolean }
/**
 * Czy dany czynnik w ogóle przesuwa indeks tego biegacza? Porównuje odchylenie biegu od mediany
 * podobnych biegów z ±30 dni. „Pewny” dopiero od 20 biegów i gdy efekt zostaje po usunięciu
 * dwóch najbardziej skrajnych biegów: pojedyncze dni potrafią udawać zależność.
 */
export function wplywy(wyniki: Map<string, Wynik>, dz: Dziennik): Wplyw[] {
  const l = [...wyniki].filter(([, w]) => w.x != null && !poChorobie(dz, w.d));
  const odch = l.flatMap(([id, w]) => {
    const t = Date.parse(w.d), s = l.filter(([j, q]) => j !== id && q.tr === w.tr && Math.abs(Date.parse(q.d) - t) <= 30 * 864e5).map(([, q]) => q.x!);
    return s.length >= 2 ? [{ y: w.x! - mediana(s)!, w }] : [];
  });
  const licz = (p: [number, number][]) => {
    const n = p.length, mx = p.reduce((a, q) => a + q[0], 0) / n, my = p.reduce((a, q) => a + q[1], 0) / n;
    let xy = 0, xx = 0, yy = 0;
    for (const [x, y] of p) { xy += (x - mx) * (y - my); xx += (x - mx) ** 2; yy += (y - my) ** 2; }
    return xx && yy ? { r: xy / Math.sqrt(xx * yy), b: xy / xx } : null;
  };
  const istotne = (r: number, n: number) => Math.abs(r) * Math.sqrt((n - 2) / Math.max(1e-9, 1 - r * r)) > 2.8; // ok. p < 0,01, bo sprawdzamy kilka czynników
  const cechy: [string, (w: Wynik) => number | null | undefined][] = [
    ["Sen (na godzinę)", (w) => w.se], ["Stres dzień wcześniej (na 10 pkt)", (w) => (w.st == null ? null : w.st / 10)],
    ["Temperatura (na 10°C)", (w) => (w.t == null ? null : w.t / 10)], ["Wiatr, po poprawce (na 1 m/s)", (w) => w.w], ["Kawa (na filiżankę)", (w) => dz.dni[w.d]?.kawa],
  ];
  return cechy.flatMap(([nazwa, f]) => {
    const p = odch.flatMap(({ y, w }): [number, number][] => { const x = f(w); return x == null ? [] : [[x, y]]; });
    const c = p.length >= 8 ? licz(p) : null;
    if (!c) return [{ nazwa, n: p.length, r: 0, naJednostke: 0, pewny: false }];
    const bez = licz([...p].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(2));
    return [{ nazwa, n: p.length, r: Math.round(c.r * 100) / 100, naJednostke: Math.round(c.b * 10) / 10, pewny: p.length >= 20 && istotne(c.r, p.length) && !!bez && bez.r * c.r > 0 && istotne(bez.r, p.length - 2) }];
  });
}
/** Przelicznik piasku wynikający z danych: szosa podzielona przez surowy indeks z plaży. */
export function piasekZDanych(wyniki: Map<string, Wynik>): { wsp: number; ile: number } | null {
  const sz = trend(wyniki, false), xs: number[] = [];
  for (const w of wyniki.values()) {
    if (w.px == null) continue;
    const p = sz.filter((q) => q.d <= w.d).pop() ?? sz[0];
    if (p) xs.push((p.tr - 3.5) / (w.px - 3.5));
  }
  return xs.length ? { wsp: Math.round(100 * mediana(xs)!) / 100, ile: xs.length } : null;
}

// ---------- kolejka liczenia w tle (cron co minutę, jeden bieg na wywołanie) ----------

export const KOLEJKA_KEY = "forma:kolejka";
export const MAX_PROB = 3;
export interface Kolejka { ids: BiegDoLiczenia[]; kiedy: string; wyniki: Record<string, Wynik>; dzien?: string; ile?: number; zm?: BiegDoLiczenia[]; zmPr?: Record<string, number>; od?: BiegDoLiczenia[]; odH?: string }
/** Najwyżej tyle biegów na dobę (ok. 2 zapisy na bieg; darmowy KV: 1000 zapisów na dobę na całe konto). */
export const NA_DOBE = 100;

export async function czytajKolejke(env: Env): Promise<Kolejka | null> {
  return env.OAUTH_KV.get<Kolejka>(KOLEJKA_KEY, "json");
}
export async function zapiszKolejke(env: Env, k: Kolejka): Promise<void> {
  await env.OAUTH_KV.put(KOLEJKA_KEY, JSON.stringify(k));
}
/** Bieg do ponowienia: błąd albo brak mapy, mniej niż 3 próby. */
export const doPonowienia = (w: Wynik) => (w.pr ?? 1) < MAX_PROB && (!!w.e || w.mb === 1);

const CZYSC_KEY = "forma:czysc";
/** Zleca usunięcie wyników i zapamiętanych tętn: potem wszystko liczy się od nowa. */
export async function wyczysc(env: Env): Promise<void> {
  await env.OAUTH_KV.put(CZYSC_KEY, JSON.stringify([...(await czytajWyniki(env)).keys()]), { expirationTtl: 86400 });
  await env.OAUTH_KV.delete(CFG_KEY);
  await env.OAUTH_KV.delete(KOLEJKA_KEY);
}
/** Usuwa porcję zleconych wyników (darmowy Cloudflare: do 50 operacji na żądanie). Zwraca, czy zostało coś jeszcze. */
export async function czyscPorcje(env: Env): Promise<boolean> {
  const l = await env.OAUTH_KV.get<string[]>(CZYSC_KEY, "json");
  if (!l) return false;
  await Promise.all(l.slice(0, 40).map((k) => env.OAUTH_KV.delete(PREFIKS + k)));
  const reszta = l.slice(40);
  if (reszta.length) await env.OAUTH_KV.put(CZYSC_KEY, JSON.stringify(reszta), { expirationTtl: 86400 });
  else await env.OAUTH_KV.delete(CZYSC_KEY);
  return reszta.length > 0;
}

export const OPIS_METODY = "Indeks formy to wydolność tlenowa widoczna w spokojnym biegu: ile tlenu kosztuje Twoje tempo przy stałym tętnie (ok. 65% rezerwy tętna), przeliczone na warunki porównywalne (płasko, bez wiatru, twarde podłoże, nisko). Rośnie, gdy przy tym samym tętnie biegniesz szybciej. To szacunek w punktach, nie pomiar VO2max i nie wartość porównywalna z Garminem ani z innymi osobami. Znaczenie ma zmiana trendu: pojedynczy bieg waha się o ok. 2–4 pkt. Szosa i teren mają osobne trendy.";

/** Zwięzłe dane dla trenera i narzędzia MCP (bez współrzędnych). */
export function podsumowanieFormy(m: Map<string, Wynik>, cfg: Cfg | null, dz: Dziennik) {
  const w = [...m.values()].filter((x) => !x.e).sort((a, b) => a.d.localeCompare(b.d));
  return {
    opis: OPIS_METODY,
    tetnoMaksIPrzyjeteSpoczynkowe: cfg,
    trendSzosa: trend(m, false, dz).slice(-12).map((p) => ({ data: p.d, bieg: p.x, trend: p.tr })),
    trendTeren: trend(m, true, dz).slice(-12).map((p) => ({ data: p.d, bieg: p.x, trend: p.tr })),
    podejscia: w.filter((x) => x.g != null).slice(-8).map((x) => ({ data: x.d, metrowWGoreNaGodzine: x.g, minutPomiaru: x.gn / 2, wiarygodne: x.gn >= 40 })),
    zbiegi: { opis: "Metry w dół na godzinę: nachylenie od -10%, ciągły ruch, bez przeliczania na tętno. Tętno: zbiegi od -5% w biegu (mediana, maksimum, sekundy powyżej limitu tętna).", biegi: w.filter((x) => x.zb != null || x.zh != null).slice(-8).map((x) => ({ data: x.d, metrowWDolNaGodzine: x.zb ?? null, minutPomiaru: (x.zbn ?? 0) / 2, wiarygodne: (x.zbn ?? 0) >= 40, tetnoMediana: x.zh ?? null, tetnoMaks: x.zhm ?? null, sekundPonadLimit: x.zhl ?? null })) },
    przelicznikPiasku: { uzywany: WSP.piasek, zDanych: piasekZDanych(m) },
    czynniki: wplywy(m, dz),
  };
}
