// BIEGapka: prywatna strona www z panelem treningowym, liczona z danych Garmina właściciela serwera.
// Logowanie przez GitHub (tylko konto z ALLOWED_GITHUB_LOGIN), sesja w ciasteczku, ustawienia w KV.

import type { Env } from "./env";
import { allowedLogin } from "./env";
import { garminGet, GarminError } from "./garmin";

const SESSION_COOKIE = "__Host-biegapka_sesja";
const SESSION_TTL_S = 30 * 24 * 3600;
const SETTINGS_KEY = "biegapka:ustawienia";

// ---------- pomocnicze ----------

export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function randomId(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}

async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const redirect = (to: string, headers: HeadersInit = {}) => new Response(null, { status: 302, headers: { Location: to, ...headers } });

function html(title: string, body: string, status = 200, headers: HeadersInit = {}): Response {
  const doc = `<!doctype html><html lang="pl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="BIEGapka">
<meta name="theme-color" content="#f6f5f1" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#15171a" media="(prefers-color-scheme: dark)">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ctext y='.9em' font-size='90'%3E%E2%9B%B0%EF%B8%8F%3C/text%3E%3C/svg%3E">
<title>${esc(title)}</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`;
  return new Response(doc, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
      ...headers,
    },
  });
}

const CSS = `
:root{color-scheme:light dark;--bg:#f6f5f1;--card:#fff;--ink:#1d1f22;--muted:#63676e;--line:#e3e1dc;--accent:#2f6fb0;--ok:#2f7d4f;--warn:#b7791f;--bad:#c0392b;--grid:#ecebe7}
@media (prefers-color-scheme:dark){:root{--bg:#15171a;--card:#1e2125;--ink:#ecedef;--muted:#a2a7ae;--line:#33373d;--accent:#6aa6e0;--ok:#6cc28f;--warn:#e0b45c;--bad:#ef7b6e;--grid:#2a2e33}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.45 system-ui,-apple-system,sans-serif}
main{max-width:1000px;margin:0 auto;padding:max(16px,env(safe-area-inset-top)) 16px 32px}
h1{font-size:28px;margin:0}h2{font-size:17px;margin:0}
.lead{color:var(--muted);margin:4px 0 16px}.sub{color:var(--muted);font-size:13px;margin:0}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:12px;margin-bottom:12px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;display:flex;flex-direction:column;gap:8px;min-width:0}
.big{font-size:44px;line-height:1.1;font-variant-numeric:tabular-nums}.status{font-size:26px;line-height:1.2}
.ok{color:var(--ok)}.warn{color:var(--warn)}.bad{color:var(--bad)}
dl{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0}dt{color:var(--muted)}dd{margin:0;font-variant-numeric:tabular-nums}
.comp{margin-top:4px}.comp-head{display:flex;justify-content:space-between;gap:8px}
.bar{height:6px;border-radius:3px;background:var(--grid);overflow:hidden}.bar span{display:block;height:100%;border-radius:3px}
svg{display:block;width:100%;height:auto}svg text{font-size:11px;fill:var(--muted);font-family:system-ui,sans-serif}
.tw{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}
th,td{text-align:right;padding:6px 8px;border-bottom:1px solid var(--line);white-space:nowrap}th:nth-child(-n+2),td:nth-child(-n+2){text-align:left}th{color:var(--muted);font-weight:500}
.hot{color:var(--bad);font-weight:600}
nav{display:flex;gap:16px;flex-wrap:wrap;margin:8px 0 16px}a{color:var(--accent)}
form{display:flex;flex-direction:column;gap:12px}label{display:flex;flex-direction:column;gap:4px;font-size:14px}
input,textarea{font:inherit;padding:10px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--ink)}
button{font:inherit;background:var(--accent);color:#fff;border:0;border-radius:8px;padding:12px 16px;cursor:pointer}
details summary{cursor:pointer;color:var(--muted)}details li{color:var(--muted);font-size:13px}
.note{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--warn);border-radius:8px;padding:12px}
`;

// ---------- sesja ----------

async function sessionLogin(request: Request, env: Env): Promise<string | null> {
  const id = readCookie(request, SESSION_COOKIE);
  if (!id) return null;
  const login = await env.OAUTH_KV.get(`sesja:${id}`);
  if (!login) return null;
  if (login === "haslo") return env.PANEL_HASLO ? login : null;
  return login === allowedLogin(env) ? login : null;
}

/** Wywoływane z /callback, gdy logowanie zaczęło się na stronie www. */
export async function startSession(env: Env, login: string): Promise<Response> {
  const id = randomId();
  await env.OAUTH_KV.put(`sesja:${id}`, login === "haslo" ? login : login.toLowerCase(), { expirationTtl: SESSION_TTL_S });
  return redirect("/panel", {
    "Set-Cookie": `${SESSION_COOKIE}=${id}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_S}`,
  });
}

const formularzHasla = (blad = "") => html("BIEGapka · logowanie", `<h1>BIEGapka</h1>${blad ? `<p class="note">${esc(blad)}</p>` : ""}
<form method="post" action="/logowanie" class="card"><label>Hasło<input name="haslo" type="password" autocomplete="current-password" required autofocus></label><button type="submit">Zaloguj</button></form>`, blad ? 401 : 200);

/** Logowanie hasłem (gdy ustawiony jest sekret PANEL_HASLO). Po 10 błędnych próbach w 15 minut blokada. */
async function loginHaslem(request: Request, env: Env): Promise<Response> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "nieznane";
  const klucz = `proby:${await sha256(ip)}`;
  const proby = Number((await env.OAUTH_KV.get(klucz)) ?? 0);
  if (proby >= 10) return formularzHasla("Za dużo prób. Spróbuj za 15 minut.");
  const f = await request.formData();
  const ok = (await sha256(`h:${String(f.get("haslo") ?? "")}`)) === (await sha256(`h:${env.PANEL_HASLO ?? ""}`));
  if (!ok || !env.PANEL_HASLO) {
    await env.OAUTH_KV.put(klucz, String(proby + 1), { expirationTtl: 900 });
    return formularzHasla("Złe hasło.");
  }
  await env.OAUTH_KV.delete(klucz);
  return startSession(env, "haslo");
}

/** Początek logowania na stronie www: hasło (jeśli ustawione) albo GitHub. */
async function login(request: Request, env: Env): Promise<Response> {
  if (env.PANEL_HASLO) return request.method === "POST" ? loginHaslem(request, env) : formularzHasla();
  if (!allowedLogin(env)) return html("Serwer nieskonfigurowany", "<p>Brakuje sekretu ALLOWED_GITHUB_LOGIN.</p>", 500);
  const state = randomId();
  await env.OAUTH_KV.put(`web:${state}`, "1", { expirationTtl: 600 });
  const gh = new URL("https://github.com/login/oauth/authorize");
  gh.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  gh.searchParams.set("redirect_uri", new URL("/callback", request.url).href);
  gh.searchParams.set("scope", "read:user");
  gh.searchParams.set("state", state);
  gh.searchParams.set("allow_signup", "false");
  return redirect(gh.href, { "Set-Cookie": `__Host-garmin_mcp_state=${state}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600` });
}

async function logout(request: Request, env: Env): Promise<Response> {
  const id = readCookie(request, SESSION_COOKIE);
  if (id) await env.OAUTH_KV.delete(`sesja:${id}`);
  return redirect("/", { "Set-Cookie": `${SESSION_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0` });
}

// ---------- ustawienia ----------

interface Ustawienia {
  imie: string;
  bieg: string;
  dataStartu: string; // YYYY-MM-DD
  dystansKm: number;
  przewyzszenieM: number;
  limitHr: number | null; // od lekarza albo ze stref; puste = bez limitu
  rhrProg: number | null; // puste = średnia z 14 dni + 5
  tygGodz: number | null;
  tygPrzewM: number | null;
  najdlGodz: number | null;
  najdlPrzewM: number | null;
  strefa: string;
  // Szczegóły biegu
  linkStrony: string;
  linkRegulamin: string;
  godzinaStartu: string; // HH:MM
  limitH: number | null; // limit całkowity w godzinach
  punktyTxt: string; // linie: „Nazwa; km; limit od startu h:mm” (limit opcjonalny)
  obowiazkoweTxt: string; // jedna rzecz w linii
  zalecaneTxt: string;
}

const DOMYSLNE: Ustawienia = {
  imie: "", bieg: "", dataStartu: "", dystansKm: 0, przewyzszenieM: 0, limitHr: null, rhrProg: null,
  tygGodz: null, tygPrzewM: null, najdlGodz: null, najdlPrzewM: null, strefa: "Europe/Warsaw",
  linkStrony: "", linkRegulamin: "", godzinaStartu: "", limitH: null, punktyTxt: "", obowiazkoweTxt: "", zalecaneTxt: "",
};
const PROFIL_KEY = "biegapka:profil";
const SPAKOWANE_KEY = "biegapka:spakowane";

async function readSettings(env: Env): Promise<Ustawienia> {
  const s = await env.OAUTH_KV.get<Partial<Ustawienia>>(SETTINGS_KEY, "json");
  return { ...DOMYSLNE, ...(s ?? {}) };
}

/** Cele szczytowe: wpisane ręcznie albo wyliczone z biegu docelowego (szacunek). */
function cele(u: Ustawienia) {
  const auto = {
    tygGodz: 8,
    tygPrzewM: Math.round(Math.max(300, 0.6 * u.przewyzszenieM) / 50) * 50,
    najdlGodz: Math.round(Math.min(6, Math.max(1.5, u.dystansKm * 0.09)) * 2) / 2,
    najdlPrzewM: Math.round(Math.max(200, 0.45 * u.przewyzszenieM) / 50) * 50,
    podejscieM: Math.round(Math.max(150, 0.25 * u.przewyzszenieM) / 50) * 50,
  };
  return {
    tygGodz: u.tygGodz ?? auto.tygGodz,
    tygPrzewM: u.tygPrzewM ?? auto.tygPrzewM,
    najdlGodz: u.najdlGodz ?? auto.najdlGodz,
    najdlPrzewM: u.najdlPrzewM ?? auto.najdlPrzewM,
    podejscieM: auto.podejscieM,
    auto,
  };
}

// Liczba z pola formularza: przyjmuje też „65 km”, „3 260 m” albo „6,5”.
const num = (v: unknown, min: number, max: number): number | null => {
  const t = String(v ?? "").replace(/\s/g, "").replace(",", ".");
  const m = t.match(/\d+(\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};
const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
const link = (v: unknown) => { const t = text(v, 500); return /^https:\/\/[^\s"<>]+$/.test(t) ? t : ""; };
const linie = (t: string) => t.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);

interface Punkt { nazwa: string; km: number; limitMin: number | null }
/** „Nazwa; km; h:mm” w każdej linii. Zwraca punkty posortowane po km i numery błędnych linii. */
function punkty(t: string): { lista: Punkt[]; bledne: number[] } {
  const lista: Punkt[] = [], bledne: number[] = [];
  linie(t).forEach((l, i) => {
    const [n, k, lim] = l.split(";").map((x) => x.trim());
    const km = k ? Number(k.replace(",", ".")) : NaN;
    const m = String(lim ?? "").match(/^(\d{1,3}):([0-5]\d)$/);
    if (!n || !Number.isFinite(km) || km < 0 || (lim && !m)) { bledne.push(i + 1); return; }
    lista.push({ nazwa: n.slice(0, 60), km, limitMin: m ? Number(m[1]) * 60 + Number(m[2]) : null });
  });
  return { lista: lista.sort((a, b) => a.km - b.km), bledne };
}

async function csrfFor(request: Request): Promise<string> {
  return (await sha256(`csrf:${readCookie(request, SESSION_COOKIE) ?? ""}`)).slice(0, 32);
}

async function settingsPage(request: Request, env: Env, saved = false, blad = "", wpisane?: Ustawienia): Promise<Response> {
  const u = wpisane ?? (await readSettings(env));
  const c = cele(u);
  const profil = await env.OAUTH_KV.get<Profil>(PROFIL_KEY, "json");
  const token = await csrfFor(request);
  const v = (x: unknown) => (x == null || x === 0 || x === "" ? "" : esc(x));
  return html("BIEGapka · ustawienia", `
<h1>Ustawienia</h1>
<nav><a href="/panel">← Panel</a></nav>
${saved ? '<p class="note">Zapisano. <a href="/panel">Przejdź do panelu</a></p>' : ""}${blad ? `<p class="note"><b>Nie zapisano.</b> ${esc(blad)}</p>` : ""}
<form method="post" action="/ustawienia" class="card">
  <input type="hidden" name="csrf" value="${token}">
  <label>Imię (na panelu)<input name="imie" maxlength="40" value="${v(u.imie)}"></label>
  <label>Bieg docelowy<input name="bieg" maxlength="80" required value="${v(u.bieg)}" placeholder="np. Dziki Groń 65 km"></label>
  <label>Data startu<input name="dataStartu" type="date" required value="${v(u.dataStartu)}"></label>
  <label>Dystans (km)<input name="dystansKm" inputmode="decimal" required value="${v(u.dystansKm)}"></label>
  <label>Przewyższenie trasy (m w górę)<input name="przewyzszenieM" inputmode="numeric" required value="${v(u.przewyzszenieM)}"></label>
  <label>Limit tętna (bpm), jeśli masz go od lekarza lub trenera. Puste = bez limitu.<input name="limitHr" inputmode="numeric" value="${v(u.limitHr)}"></label>
  <label>Próg RHR na odpoczynek (bpm). Puste = Twoja średnia z 14 dni + 5.<input name="rhrProg" inputmode="numeric" value="${v(u.rhrProg)}"></label>
  <details><summary>Cele szczytowe (puste = wyliczone z biegu)</summary>
    <label>Godzin treningu w tygodniu (teraz: ${c.tygGodz})<input name="tygGodz" inputmode="decimal" value="${v(u.tygGodz)}"></label>
    <label>Przewyższenie w tygodniu, m (teraz: ${c.tygPrzewM})<input name="tygPrzewM" inputmode="numeric" value="${v(u.tygPrzewM)}"></label>
    <label>Najdłuższy wysiłek, godziny (teraz: ${c.najdlGodz})<input name="najdlGodz" inputmode="decimal" value="${v(u.najdlGodz)}"></label>
    <label>Najdłuższy wysiłek, m w górę (teraz: ${c.najdlPrzewM})<input name="najdlPrzewM" inputmode="numeric" value="${v(u.najdlPrzewM)}"></label>
  </details>
  <details${u.punktyTxt || u.obowiazkoweTxt ? "" : " open"}><summary>Szczegóły biegu (strona, limity, wyposażenie)</summary>
    <label>Strona biegu (https://…)<input name="linkStrony" inputmode="url" value="${v(u.linkStrony)}"></label>
    <label>Regulamin (https://…)<input name="linkRegulamin" inputmode="url" value="${v(u.linkRegulamin)}"></label>
    <label>Godzina startu<input name="godzinaStartu" type="time" value="${v(u.godzinaStartu)}"></label>
    <label>Limit całkowity (godziny)<input name="limitH" inputmode="decimal" value="${v(u.limitH)}"></label>
    <label>Punkty i limity: jedna linia na punkt, „Nazwa; km; limit od startu h:mm”. Limit można pominąć.<textarea name="punktyTxt" rows="8" placeholder="Dom Śląski; 7,5&#10;Koniec I pętli; 20; 3:00&#10;Meta; 39,5; 7:00">${esc(u.punktyTxt)}</textarea></label>
    <label>Wyposażenie obowiązkowe (jedna rzecz w linii)<textarea name="obowiazkoweTxt" rows="6">${esc(u.obowiazkoweTxt)}</textarea></label>
    <label>Wyposażenie zalecane (jedna rzecz w linii)<textarea name="zalecaneTxt" rows="5">${esc(u.zalecaneTxt)}</textarea></label>
  </details>
  <button type="submit">Zapisz</button>
</form>
<form method="post" action="/ustawienia/gpx" enctype="multipart/form-data" class="card" style="margin-top:12px">
  <input type="hidden" name="csrf" value="${token}">
  <h2>Profil trasy (plik GPX)</h2>
  <p class="sub">${profil ? `Wgrany: ${esc(profil.nazwa)}, ${profil.km} km, ${profil.wGore} m w górę. Nowy plik zastąpi obecny.` : "Pobierz plik GPX ze strony biegu i wgraj go tutaj."}</p>
  <input type="file" name="gpx" accept=".gpx,application/gpx+xml,application/xml,text/xml" required>
  <button type="submit">Wgraj GPX</button>
</form>`);
}

async function saveSettings(request: Request, env: Env): Promise<Response> {
  const f = await request.formData();
  if (String(f.get("csrf") ?? "") !== (await csrfFor(request))) return html("Błąd", "<p>Formularz wygasł. <a href=\"/ustawienia\">Spróbuj ponownie</a>.</p>", 400);
  const data = text(f.get("dataStartu"), 10);
  const u: Ustawienia = {
    ...(await readSettings(env)),
    imie: text(f.get("imie"), 40),
    bieg: text(f.get("bieg"), 80),
    dataStartu: /^\d{4}-\d{2}-\d{2}$/.test(data) ? data : "",
    dystansKm: num(f.get("dystansKm"), 1, 1000) ?? 0,
    przewyzszenieM: num(f.get("przewyzszenieM"), 0, 30000) ?? 0,
    limitHr: num(f.get("limitHr"), 80, 230),
    rhrProg: num(f.get("rhrProg"), 30, 120),
    tygGodz: num(f.get("tygGodz"), 1, 40),
    tygPrzewM: num(f.get("tygPrzewM"), 0, 20000),
    najdlGodz: num(f.get("najdlGodz"), 0.5, 30),
    najdlPrzewM: num(f.get("najdlPrzewM"), 0, 10000),
    linkStrony: link(f.get("linkStrony")),
    linkRegulamin: link(f.get("linkRegulamin")),
    godzinaStartu: /^\d{2}:\d{2}$/.test(text(f.get("godzinaStartu"), 5)) ? text(f.get("godzinaStartu"), 5) : "",
    limitH: num(f.get("limitH"), 0.5, 400),
    punktyTxt: text(f.get("punktyTxt"), 4000),
    obowiazkoweTxt: text(f.get("obowiazkoweTxt"), 3000),
    zalecaneTxt: text(f.get("zalecaneTxt"), 3000),
  };
  const braki: string[] = [];
  if (!u.bieg) braki.push("bieg docelowy");
  if (!u.dataStartu) braki.push("data startu");
  if (!u.dystansKm) braki.push("dystans (liczba km, 1–1000)");
  if (f.get("przewyzszenieM") && num(f.get("przewyzszenieM"), 0, 30000) == null) braki.push("przewyższenie (liczba metrów)");
  if (String(f.get("limitHr") ?? "").trim() && u.limitHr == null) braki.push("limit tętna (80–230)");
  if (String(f.get("rhrProg") ?? "").trim() && u.rhrProg == null) braki.push("próg RHR (30–120)");
  if ((text(f.get("linkStrony"), 500) && !u.linkStrony) || (text(f.get("linkRegulamin"), 500) && !u.linkRegulamin)) braki.push("linki muszą zaczynać się od https://");
  const zlePunkty = punkty(u.punktyTxt).bledne;
  if (zlePunkty.length) braki.push(`punkty (linie: ${zlePunkty.join(", ")}) w formacie „Nazwa; km; h:mm”`);
  if (braki.length) return settingsPage(request, env, false, `Popraw: ${braki.join(", ")}.`, u);
  await env.OAUTH_KV.put(SETTINGS_KEY, JSON.stringify(u));
  return settingsPage(request, env, true);
}

// ---------- dane z Garmina ----------

interface Akt { data: string; nazwa: string; typ: string; czasMin: number; km: number; wGore: number; srHr: number | null; maxHr: number | null }
interface Noc { data: string; senH: number; ocena: number | null }
interface Dzien { data: string; rhr: number | null }
interface Hrv { data: string; hrv: number | null; od: number | null; do: number | null }

const BIEG = ["running", "trail_running", "treadmill_running", "track_running"];
const TEREN = ["running", "trail_running", "hiking", "walking", "mountaineering"];
const RUCH = [...new Set([...BIEG, ...TEREN, "floor_climbing", "stair_climbing"])];
const NAZWY: Record<string, string> = {
  running: "Bieg", trail_running: "Bieg w terenie", treadmill_running: "Bieżnia", track_running: "Stadion", hiking: "Wędrówka",
  walking: "Marsz", mountaineering: "Góry", floor_climbing: "Schody", stair_climbing: "Schody", strength_training: "Siłownia",
  cycling: "Rower", open_water_swimming: "Woda", lap_swimming: "Basen",
};

function dzisW(strefa: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: strefa, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
function plus(d: string, n: number): string {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
const dniMiedzy = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
const r1 = (x: number) => Math.round(x * 10) / 10;
const mean = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
const p01 = (x: number) => Math.max(0, Math.min(1, x));
const hm = (min: number) => `${Math.floor(min / 60)}:${String(Math.round(min % 60)).padStart(2, "0")}`;
const dm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

async function pobierz(env: Env, dzis: string) {
  const s28 = plus(dzis, -27), s14 = plus(dzis, -13);
  const [akt, sen, dni, hrv] = await Promise.all([
    garminGet(env, "/activitylist-service/activities/search/activities", { startDate: s28, endDate: dzis, start: 0, limit: 100 }),
    garminGet(env, "/sleep-service/sleep/dailySleepSummariesByDate", { startDate: s14, endDate: dzis }),
    garminGet(env, "/usersummary-service/v2/dailysummaries", { startDate: s14, endDate: dzis }),
    garminGet(env, `/hrv-service/hrv/daily/${s14}/${dzis}`),
  ]);
  const aktList: J[] = Array.isArray(akt) ? akt : (akt as J)?.activities ?? [];
  const aktywnosci: Akt[] = aktList.map((a: J) => ({
    data: String(a.startTimeLocal ?? "").slice(0, 10),
    nazwa: String(a.activityName ?? ""),
    typ: String(a.activityType?.typeKey ?? ""),
    czasMin: Math.round((a.duration ?? 0) / 60),
    km: Math.round((a.distance ?? 0) / 10) / 100,
    wGore: Math.round(a.elevationGain ?? 0),
    srHr: a.averageHR == null ? null : Math.round(a.averageHR),
    maxHr: a.maxHR == null ? null : Math.round(a.maxHR),
  }));
  const noce: Noc[] = (Array.isArray(sen) ? sen : [])
    .filter((s: J) => s.sleepTimeSeconds > 0)
    .map((s: J) => ({ data: s.calendarDate, senH: r1(s.sleepTimeSeconds / 3600), ocena: s.sleepScores?.overall?.value ?? null }))
    .sort((a: Noc, b: Noc) => a.data.localeCompare(b.data));
  const dniList: Dzien[] = ((dni as J)?.data ?? [])
    .map((d: J) => ({ data: d.calendarDate, rhr: d.heartRate?.restingValue ?? null }))
    .sort((a: Dzien, b: Dzien) => a.data.localeCompare(b.data));
  const hrvList: Hrv[] = ((hrv as J)?.hrvSummaries ?? [])
    .map((h: J) => ({ data: h.calendarDate, hrv: h.lastNightAvg ?? null, od: h.baseline?.balancedLow ?? null, do: h.baseline?.balancedUpper ?? null }))
    .sort((a: Hrv, b: Hrv) => a.data.localeCompare(b.data));
  return { aktywnosci, noce, dni: dniList, hrv: hrvList, obcieteAkt: aktList.length >= 100 };
}

// ---------- obliczenia (te same wzory co w panelu Claude) ----------

function policz(u: Ustawienia, dzis: string, d: Awaited<ReturnType<typeof pobierz>>) {
  const c = cele(u);
  const tygodnie = [3, 2, 1, 0].map((i) => {
    const od = plus(dzis, -7 * i - 6), dok = plus(dzis, -7 * i);
    const a = d.aktywnosci.filter((r) => RUCH.includes(r.typ) && r.data >= od && r.data <= dok);
    return { etykieta: `${dm(od)}–${dm(dok)}`, godz: r1(a.reduce((s, r) => s + r.czasMin, 0) / 60), wGore: a.reduce((s, r) => s + r.wGore, 0), n: a.length };
  });

  let best: Akt | null = null, bestS = 0;
  for (const r of d.aktywnosci.filter((r) => TEREN.includes(r.typ))) {
    const s = 0.5 * p01(r.czasMin / (60 * c.najdlGodz)) + 0.5 * p01(r.wGore / Math.max(1, c.najdlPrzewM));
    if (s > bestS) { bestS = s; best = r; }
  }
  const srPrzew = mean(tygodnie.map((t) => t.wGore));
  const srGodz = mean(tygodnie.map((t) => t.godz));

  const polowa = plus(dzis, -13);
  const plaskie = d.aktywnosci.filter((r) => BIEG.includes(r.typ) && r.km >= 3 && (r.srHr ?? 0) > 0 && r.czasMin > 0 && r.wGore / r.km <= 10);
  const ef = (r: Akt) => (r.km * 1000 / r.czasMin) / (r.srHr as number);
  const e1 = mean(plaskie.filter((r) => r.data < polowa).map(ef));
  const e2 = mean(plaskie.filter((r) => r.data >= polowa).map(ef));
  const zmiana = Number.isFinite(e1) && Number.isFinite(e2) ? e2 / e1 - 1 : null;

  const limit = u.limitHr;
  const podejscia = d.aktywnosci.filter((r) => RUCH.includes(r.typ) && r.wGore >= 50);
  const ok = limit ? podejscia.filter((r) => (r.maxHr ?? 0) > 0 && (r.maxHr as number) <= limit) : podejscia;
  const maxPodj = ok.reduce((m, r) => Math.max(m, r.wGore), 0);
  const przekroczenia = limit ? d.aktywnosci.filter((r) => (r.maxHr ?? 0) > limit) : [];

  const skladowe = [
    { nazwa: "Najdłuższy wysiłek w terenie", waga: 25, proc: Math.round(100 * bestS),
      opis: best ? `${hm(best.czasMin)} h, ${best.wGore} m w górę (cel ${c.najdlGodz} h, ${c.najdlPrzewM} m)` : "brak w 28 dniach" },
    { nazwa: "Tygodniowe przewyższenie", waga: 25, proc: Math.round(100 * p01(srPrzew / Math.max(1, c.tygPrzewM))),
      opis: `średnio ${Math.round(srPrzew)} m (cel ${c.tygPrzewM} m)` },
    { nazwa: "Tygodniowa objętość", waga: 20, proc: Math.round(100 * p01(srGodz / c.tygGodz)),
      opis: `średnio ${srGodz.toFixed(1)} h (cel ${c.tygGodz} h)` },
    { nazwa: "Wydajność tlenowa", waga: 15, proc: zmiana == null ? 0 : Math.round(100 * p01(0.5 + zmiana / 0.1)),
      opis: zmiana == null ? "za mało płaskich biegów w obu połowach okresu" : `zmiana ${zmiana >= 0 ? "+" : ""}${(100 * zmiana).toFixed(1)}% (szacunek)` },
    { nazwa: limit ? "Tętno na podbiegach" : "Podejścia", waga: 15, proc: Math.round(100 * p01(maxPodj / c.podejscieM)),
      opis: limit ? `najwięcej ${maxPodj} m w górę bez przekroczenia ${limit} (cel ${c.podejscieM} m)` : `najwięcej ${maxPodj} m w górę w jednej aktywności (cel ${c.podejscieM} m; bez limitu tętna)` },
  ];
  const gotowosc = Math.round(skladowe.reduce((s, k) => s + k.proc * k.waga, 0) / 100);

  // Decyzja na dziś
  const rhrList = d.dni.filter((x) => (x.rhr ?? 0) > 0);
  const rhrSr = mean(rhrList.map((x) => x.rhr as number));
  const prog = u.rhrProg ?? (Number.isFinite(rhrSr) ? Math.round(rhrSr) + 5 : null);
  const ost = d.noce[d.noce.length - 1], przed = d.noce[d.noce.length - 2];
  const rd = rhrList[rhrList.length - 1];
  const hd = d.hrv.filter((h) => (h.hrv ?? 0) > 0).pop();
  const slaba = (n?: Noc) => !!n && (n.senH < 6 || (n.ocena != null && n.ocena < 60));
  const powody: string[] = [];
  if (rd && prog != null && (rd.rhr as number) >= prog) powody.push(`RHR ${rd.rhr} (próg ${prog})`);
  if (ost && ost.senH < 6) powody.push(`sen ${ost.senH} h (poniżej 6 h)`);
  if (ost && ost.ocena != null && ost.ocena < 60) powody.push(`ocena snu ${ost.ocena} (poniżej 60)`);
  if (slaba(ost) && slaba(przed)) powody.push("dwie słabe noce z rzędu: lżejszy tydzień");

  // Fazy liczone wstecz od startu
  let faza = "—", dniDo: number | null = null;
  if (u.dataStartu) {
    dniDo = dniMiedzy(dzis, u.dataStartu);
    faza = dniDo < 0 ? "po starcie" : dniDo <= 14 ? "Roztrenowanie" : dniDo <= 56 ? "Specyfika" : dniDo <= 98 ? "Budowa" : "Baza";
  }
  return { c, tygodnie, skladowe, gotowosc, powody, ost, rd, hd, prog, przekroczenia, faza, dniDo, limit };
}

// ---------- wykresy SVG (rysowane na serwerze) ----------

function bars(rows: { l: string; v: number; bad?: boolean; t: string }[], cel: number | null, celL: string, fmt: (v: number) => string, aria: string): string {
  const W = 360, H = 170, m = { t: 18, r: 4, b: 22, l: 4 };
  const top = Math.max(...rows.map((r) => r.v), cel ?? 0, 0.001) * 1.15;
  const y = (v: number) => H - m.b - (v / top) * (H - m.t - m.b);
  const bw = (W - m.l - m.r) / Math.max(1, rows.length);
  const w = bw * 0.72;
  const co = Math.ceil(rows.length / 7);
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}"><line x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}" stroke="var(--line)"/>`;
  rows.forEach((r, i) => {
    const x = m.l + i * bw + (bw - w) / 2;
    s += `<rect x="${x.toFixed(1)}" y="${y(r.v).toFixed(1)}" width="${w.toFixed(1)}" height="${(y(0) - y(r.v)).toFixed(1)}" rx="3" fill="${r.bad ? "var(--bad)" : "var(--accent)"}"><title>${esc(r.t)}</title></rect>`;
    if (w >= 24) s += `<text x="${(x + w / 2).toFixed(1)}" y="${(y(r.v) - 4).toFixed(1)}" text-anchor="middle">${esc(fmt(r.v))}</text>`;
    if ((rows.length - 1 - i) % co === 0) s += `<text x="${(x + w / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle">${esc(r.l)}</text>`;
  });
  if (cel != null) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(cel)}" y2="${y(cel)}" stroke="var(--muted)" stroke-dasharray="4 3"/><text x="${W - m.r}" y="${y(cel) - 4}" text-anchor="end">${esc(celL)}</text>`;
  return s + "</svg>";
}

function line(rows: { d: string; v: number | null }[], opt: { pas?: [number, number] | null; prog?: number | null; progL?: string; bad?: (v: number) => boolean; aria: string; jedn: string }): string {
  const W = 360, H = 170, m = { t: 12, r: 8, b: 22, l: 28 };
  const vals = rows.map((r) => r.v).filter((v): v is number => v != null).concat(opt.pas ?? [], opt.prog != null ? [opt.prog] : []);
  if (!vals.length) return '<p class="sub">Brak danych.</p>';
  const lo = Math.floor(Math.min(...vals) - 3), hi = Math.ceil(Math.max(...vals) + 3);
  const y = (v: number) => H - m.b - ((v - lo) / (hi - lo)) * (H - m.t - m.b);
  const x = (i: number) => m.l + 6 + (i * (W - m.l - m.r - 12)) / Math.max(1, rows.length - 1);
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opt.aria)}">`;
  const step = Math.max(1, Math.round((hi - lo) / 4));
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}" stroke="var(--grid)"/><text x="${m.l - 4}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  if (opt.pas && opt.pas[0] != null) s += `<rect x="${m.l}" width="${W - m.l - m.r}" y="${y(opt.pas[1])}" height="${Math.max(0, y(opt.pas[0]) - y(opt.pas[1]))}" fill="var(--grid)" opacity=".8"/>`;
  if (opt.prog != null) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(opt.prog)}" y2="${y(opt.prog)}" stroke="var(--bad)" stroke-dasharray="4 3"/><text x="${W - m.r}" y="${y(opt.prog) - 4}" text-anchor="end">${esc(opt.progL ?? "")}</text>`;
  const pts = rows.map((r, i) => (r.v == null ? null : [x(i), y(r.v), r] as const)).filter(Boolean) as [number, number, { d: string; v: number }][];
  s += `<polyline fill="none" stroke="var(--accent)" stroke-width="2" points="${pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ")}"/>`;
  for (const [px, py, r] of pts) s += `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="4" fill="${opt.bad && opt.bad(r.v) ? "var(--bad)" : "var(--accent)"}"><title>${esc(`${dm(r.d)}: ${r.v} ${opt.jedn}`)}</title></circle>`;
  const co = Math.ceil(rows.length / 7);
  rows.forEach((r, i) => { if ((rows.length - 1 - i) % co === 0) s += `<text x="${x(i).toFixed(1)}" y="${H - 6}" text-anchor="middle">${dm(r.d)}</text>`; });
  return s + "</svg>";
}

// ---------- panel ----------

async function panel(env: Env): Promise<Response> {
  const u = await readSettings(env);
  if (!u.bieg || !u.dataStartu) return redirect("/ustawienia");
  const dzis = dzisW(u.strefa);
  let d;
  try {
    d = await pobierz(env, dzis);
  } catch (err) {
    const msg = err instanceof GarminError ? err.message : String((err as Error)?.message ?? err);
    const klucz = err instanceof GarminError && (err.status === 401 || err.status === 403 || /token|key/i.test(msg));
    return html("BIEGapka", `<h1>BIEGapka</h1><p class="note">Nie udało się pobrać danych z Garmina: ${esc(msg)}${klucz ? "<br><br>Najczęstsza przyczyna: klucz Garmina wygasł albo został usunięty. Utwórz nowy w Garmin Connect (Ustawienia → Personal API Key) i wpisz go w Cloudflare jako sekret <b>GARMIN_API_KEY</b> (Settings → Variables and secrets, nie w sekcji Builds), potem Deploy." : ""}</p><nav><a href="/panel">Spróbuj ponownie</a></nav>`, 502);
  }
  const w = policz(u, dzis, d);
  const odp = w.powody.length > 0;
  const kolor = (p: number) => (p >= 80 ? "var(--ok)" : p >= 40 ? "var(--accent)" : "var(--warn)");

  const tabela = d.aktywnosci
    .slice()
    .sort((a, b) => b.data.localeCompare(a.data))
    .map((r) => `<tr><td>${dm(r.data)}</td><td title="${esc(r.nazwa)}">${esc(NAZWY[r.typ] ?? r.typ)}</td><td>${r.czasMin}</td><td>${r.km || ""}</td><td>${r.wGore || ""}</td><td>${r.srHr ?? ""}</td><td${w.limit && (r.maxHr ?? 0) > w.limit ? ' class="hot"' : ""}>${r.maxHr ?? ""}</td></tr>`)
    .join("");

  const body = `
<h1>${esc(u.imie ? `BIEGapka · ${u.imie}` : "BIEGapka")}</h1>
<p class="lead">${esc(u.bieg)} (${u.dystansKm} km, ${u.przewyzszenieM} m w górę) · faza: <b>${esc(w.faza)}</b>${w.dniDo != null && w.dniDo >= 0 ? ` · do startu: <b>${w.dniDo} dni</b>` : ""}</p>
<nav><a href="/bieg">Bieg: trasa, limity, wyposażenie</a><a href="/ustawienia">Ustawienia</a><a href="/panel">Odśwież</a><a href="/wyloguj">Wyloguj</a></nav>

<section class="grid">
  <article class="card">
    <h2>Dziś</h2>
    <div class="status ${odp ? "bad" : "ok"}">${odp ? "Odpoczynek lub lekki ruch" : "Trening według planu"}</div>
    <p class="sub">${odp ? `Powód: ${esc(w.powody.join(" · "))}` : "RHR, sen i jego ocena w normie."}${w.limit ? ` Limit tętna ${w.limit}.` : ""}</p>
    <dl>
      <dt>Sen</dt><dd>${w.ost ? `${w.ost.senH} h, ocena ${w.ost.ocena ?? "—"}` : "—"}</dd>
      <dt>RHR</dt><dd>${w.rd ? `${w.rd.rhr} bpm` : "—"}${w.prog != null ? ` (próg odpoczynku ${w.prog}${u.rhrProg == null ? ", szacunek" : ""})` : ""}</dd>
      <dt>HRV</dt><dd>${w.hd ? `${w.hd.hrv} ms${w.hd.od != null ? ` (baza ${w.hd.od}–${w.hd.do})` : ""}` : "—"}</dd>
    </dl>
  </article>
  <article class="card">
    <h2>Gotowość do startu</h2>
    <p class="sub">Ostatnie 28 dni · każda składowa to % celu szczytowego</p>
    <div class="big">${w.gotowosc}%</div>
    ${w.skladowe.map((k) => `<div class="comp"><div class="comp-head"><span>${esc(k.nazwa)} (${k.waga}%)</span><b>${k.proc}%</b></div><div class="bar"><span style="width:${Math.max(2, k.proc)}%;background:${kolor(k.proc)}"></span></div><p class="sub">${esc(k.opis)}</p></div>`).join("")}
  </article>
</section>

<section class="grid">
  <article class="card"><h2>Czas treningu w tygodniu</h2><p class="sub">7-dniowe bloki · cel ${w.c.tygGodz} h</p>
    ${bars(w.tygodnie.map((t) => ({ l: t.etykieta, v: t.godz, t: `${t.etykieta}: ${t.godz} h, treningów ${t.n}` })), w.c.tygGodz, `cel ${w.c.tygGodz} h`, (v) => `${v.toFixed(1)} h`, "Godziny treningu w ostatnich czterech tygodniach")}</article>
  <article class="card"><h2>Przewyższenie w tygodniu</h2><p class="sub">Z wchodzeniem po schodach · cel ${w.c.tygPrzewM} m</p>
    ${bars(w.tygodnie.map((t) => ({ l: t.etykieta, v: t.wGore, t: `${t.etykieta}: ${t.wGore} m` })), w.c.tygPrzewM, `cel ${w.c.tygPrzewM} m`, (v) => `${Math.round(v)} m`, "Przewyższenie w ostatnich czterech tygodniach")}</article>
</section>

<section class="grid">
  <article class="card"><h2>Sen</h2><p class="sub">14 nocy · granica 6 h</p>
    ${bars(d.noce.map((n) => ({ l: dm(n.data), v: n.senH, bad: n.senH < 6, t: `${dm(n.data)}: ${n.senH} h, ocena ${n.ocena ?? "—"}` })), 6, "6 h", (v) => v.toFixed(1), "Godziny snu w ostatnich 14 nocach")}</article>
  <article class="card"><h2>Tętno spoczynkowe</h2><p class="sub">14 dni${w.prog != null ? ` · próg odpoczynku ${w.prog}` : ""}</p>
    ${line(d.dni.map((x) => ({ d: x.data, v: x.rhr })), { prog: w.prog, progL: w.prog != null ? `odpoczynek od ${w.prog}` : "", bad: (v) => w.prog != null && v >= w.prog, aria: "Tętno spoczynkowe w ostatnich 14 dniach", jedn: "bpm" })}</article>
  <article class="card"><h2>HRV</h2><p class="sub">14 nocy · pas: baza z Garmina</p>
    ${line(d.hrv.map((h) => ({ d: h.data, v: h.hrv })), { pas: w.hd && w.hd.od != null && w.hd.do != null ? [w.hd.od, w.hd.do] : null, bad: (v) => !!w.hd && w.hd.od != null && v < w.hd.od, aria: "HRV z nocy w ostatnich 14 dniach", jedn: "ms" })}</article>
</section>

<article class="card">
  <h2>Treningi, ostatnie 28 dni</h2>
  <p class="sub">${w.limit ? `Na czerwono tętno maksymalne powyżej ${w.limit} · przekroczeń: <b class="${w.przekroczenia.length ? "hot" : ""}">${w.przekroczenia.length}</b>` : "Bez ustawionego limitu tętna"}${d.obcieteAkt ? " · pokazane pierwsze 100 aktywności" : ""}</p>
  <div class="tw"><table><thead><tr><th>Data</th><th>Rodzaj</th><th>Min</th><th>km</th><th>W górę</th><th>Śr. HR</th><th>Max HR</th></tr></thead><tbody>${tabela}</tbody></table></div>
</article>

<details style="margin-top:12px"><summary>Jak liczona jest gotowość</summary><ul>
  <li>Każda składowa to wartość z ostatnich 28 dni podzielona przez cel szczytowy (najwyżej 100%). Wynik to średnia ważona.</li>
  <li>Cele bez ręcznego wpisu są wyliczane z biegu: tygodniowe przewyższenie ok. 60% przewyższenia trasy, najdłuższy wysiłek ok. 45% przewyższenia i do 6 h, podejście ok. 25%. To szacunek, popraw go w Ustawieniach.</li>
  <li>Wydajność tlenowa: prędkość na uderzenie serca w płaskich biegach, ostatnie 14 dni wobec 14 wcześniejszych. Bez zmiany 50%, poprawa o 5% lub więcej 100%.</li>
  <li>Dane: Garmin Connect, pobierane przy każdym otwarciu. Panel nie zastępuje lekarza ani trenera.</li>
</ul></details>`;
  return html("BIEGapka", body);
}

// ---------- profil trasy (GPX) ----------

interface Profil { nazwa: string; km: number; wGore: number; wDol: number; min: number; max: number; pkt: [number, number][] }

function haversine(a: [number, number], b: [number, number]): number {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Suma podejść i zejść z progiem 5 m, żeby szum wysokości nie zawyżał wyniku. */
function podejscia(ele: number[]): { up: number; down: number } {
  let up = 0, down = 0, ref = ele[0];
  for (const e of ele) {
    if (e - ref >= 5) { up += e - ref; ref = e; } else if (ref - e >= 5) { down += ref - e; ref = e; }
  }
  return { up: Math.round(up), down: Math.round(down) };
}

function parseGpx(xml: string, plik: string): Profil | null {
  const nazwa = (xml.match(/<name>\s*(?:<!\[CDATA\[)?([^<\]]{1,80})/)?.[1] ?? plik).trim();
  const pts: { ll: [number, number]; e: number | null }[] = [];
  const re = /<(trkpt|rtept)\b([^>]*)>([\s\S]*?)<\/\1>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) && pts.length < 200000) {
    const lat = Number(m[2].match(/lat="([-\d.]+)"/)?.[1]), lon = Number(m[2].match(/lon="([-\d.]+)"/)?.[1]);
    const ele = m[3].match(/<ele>([-\d.]+)<\/ele>/);
    if (Number.isFinite(lat) && Number.isFinite(lon)) pts.push({ ll: [lat, lon], e: ele ? Number(ele[1]) : null });
  }
  if (pts.length < 2 || pts.every((p) => p.e == null)) return null;
  let last = pts.find((p) => p.e != null)!.e as number;
  const ele = pts.map((p) => (last = p.e ?? last));
  const dist = [0];
  for (let i = 1; i < pts.length; i++) dist.push(dist[i - 1] + haversine(pts[i - 1].ll, pts[i].ll));
  const totalKm = dist[dist.length - 1] / 1000;
  const { up, down } = podejscia(ele);
  const krok = Math.max(totalKm / 400, 0.02);
  const pkt: [number, number][] = [];
  let nast = 0;
  for (let i = 0; i < pts.length; i++) {
    const km = dist[i] / 1000;
    if (km >= nast || i === pts.length - 1) { pkt.push([Math.round(km * 1000) / 1000, Math.round(ele[i])]); nast = km + krok; }
  }
  return { nazwa: nazwa.slice(0, 80), km: Math.round(totalKm * 10) / 10, wGore: up, wDol: down, min: Math.round(Math.min(...ele)), max: Math.round(Math.max(...ele)), pkt };
}

async function saveGpx(request: Request, env: Env): Promise<Response> {
  const f = await request.formData();
  if (String(f.get("csrf") ?? "") !== (await csrfFor(request))) return html("Błąd", '<p>Formularz wygasł. <a href="/ustawienia">Spróbuj ponownie</a>.</p>', 400);
  const plik = f.get("gpx") as unknown as { text?: () => Promise<string>; name?: string; size?: number } | null;
  if (!plik || typeof plik.text !== "function") return settingsPage(request, env, false, "Nie wybrano pliku GPX.");
  if ((plik.size ?? 0) > 20_000_000) return settingsPage(request, env, false, "Plik jest za duży (limit 20 MB).");
  const profil = parseGpx(await plik.text(), plik.name ?? "trasa.gpx");
  if (!profil) return settingsPage(request, env, false, "W pliku nie ma punktów trasy z wysokością. Czy to na pewno plik GPX trasy?");
  await env.OAUTH_KV.put(PROFIL_KEY, JSON.stringify(profil));
  return settingsPage(request, env, true);
}

/** Podejścia i zejścia między dwoma kilometrami trasy, z profilu. */
function odcinekProfilu(p: Profil, od: number, doKm: number) {
  const e = p.pkt.filter(([k]) => k >= od - 1e-9 && k <= doKm + 1e-9).map(([, el]) => el);
  return e.length > 1 ? podejscia(e) : { up: 0, down: 0 };
}

function profilSvg(p: Profil, pk: Punkt[]): string {
  const W = 360, H = 190, m = { t: 26, r: 8, b: 22, l: 34 };
  const lo = Math.floor(p.min / 100) * 100, hi = Math.ceil(p.max / 100) * 100 + 50;
  const x = (km: number) => m.l + (km / p.km) * (W - m.l - m.r);
  const y = (e: number) => H - m.b - ((e - lo) / (hi - lo)) * (H - m.t - m.b);
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`Profil trasy: ${p.km} km, ${p.wGore} m w górę`)}">`;
  const krokE = hi - lo > 1200 ? 500 : 200;
  for (let e = Math.ceil(lo / krokE) * krokE; e <= hi; e += krokE) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(e)}" y2="${y(e)}" stroke="var(--grid)"/><text x="${m.l - 4}" y="${y(e) + 4}" text-anchor="end">${e}</text>`;
  const krokK = p.km > 60 ? 20 : p.km > 25 ? 10 : 5;
  for (let k = 0; k <= p.km; k += krokK) s += `<text x="${x(k)}" y="${H - 6}" text-anchor="middle">${k} km</text>`;
  const pts = p.pkt.map(([k, e]) => `${x(k).toFixed(1)},${y(e).toFixed(1)}`).join(" ");
  s += `<polygon points="${x(0).toFixed(1)},${y(lo)} ${pts} ${x(p.km).toFixed(1)},${y(lo)}" fill="var(--accent)" opacity=".18"/>`;
  s += `<polyline points="${pts}" fill="none" stroke="var(--accent)" stroke-width="1.8"/>`;
  pk.filter((q) => q.km > 0 && q.km <= p.km + 0.5).forEach((q, i) => {
    const near = p.pkt.reduce((b, c) => (Math.abs(c[0] - q.km) < Math.abs(b[0] - q.km) ? c : b));
    const xx = x(Math.min(q.km, p.km)), yy = y(near[1]);
    s += `<line x1="${xx.toFixed(1)}" x2="${xx.toFixed(1)}" y1="${yy.toFixed(1)}" y2="${(H - m.b).toFixed(1)}" stroke="${q.limitMin != null ? "var(--bad)" : "var(--muted)"}" stroke-dasharray="2 2"/><circle cx="${xx.toFixed(1)}" cy="${yy.toFixed(1)}" r="3.5" fill="${q.limitMin != null ? "var(--bad)" : "var(--ink)"}"><title>${esc(`${q.nazwa}: ${q.km} km, ${near[1]} m${q.limitMin != null ? `, limit ${hm(q.limitMin)}` : ""}`)}</title></circle><text x="${xx.toFixed(1)}" y="${(12 + (i % 2) * 11).toFixed(1)}" text-anchor="middle">${i + 1}</text>`;
  });
  return s + "</svg>";
}

const zegar = (start: string, min: number) => {
  const [h, mm] = start.split(":").map(Number);
  const t = h * 60 + mm + Math.round(min);
  return `${String(Math.floor(t / 60) % 24).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}${t >= 1440 ? " (+1 d)" : ""}`;
};
const tempo = (minNaKm: number) => `${Math.floor(minNaKm)}:${String(Math.round((minNaKm % 1) * 60)).padStart(2, "0")}`;

async function biegPage(request: Request, env: Env, zapisano = false): Promise<Response> {
  const u = await readSettings(env);
  if (!u.bieg) return redirect("/ustawienia");
  const profil = await env.OAUTH_KV.get<Profil>(PROFIL_KEY, "json");
  const spak = new Set((await env.OAUTH_KV.get<string[]>(SPAKOWANE_KEY, "json")) ?? []);
  const pk = punkty(u.punktyTxt).lista;
  const token = await csrfFor(request);

  // Tempo bazowe z biegów w ostatnich 28 dniach (szacunek): średnie min/km z biegów ≥ 3 km.
  let tempoBaz: number | null = null;
  try {
    const dzis = dzisW(u.strefa);
    const akt = (await pobierz(env, dzis)).aktywnosci.filter((r) => BIEG.includes(r.typ) && r.km >= 3 && r.czasMin > 0);
    if (akt.length) tempoBaz = mean(akt.map((r) => r.czasMin / r.km));
  } catch { /* bez prognozy, gdy Garmin nie odpowie */ }
  const tempoWys = tempoBaz != null ? tempoBaz * 1.25 : null; // min na km-wysiłku w terenie

  const meta: Punkt[] = [...pk];
  const kmMety = profil?.km ?? u.dystansKm;
  if (u.limitH && !meta.some((q) => q.limitMin === Math.round((u.limitH as number) * 60))) meta.push({ nazwa: "Meta (limit całkowity)", km: kmMety, limitMin: Math.round(u.limitH * 60) });
  meta.sort((a, b) => a.km - b.km);
  let poprzedni = 0, wysilekNar = 0;
  const wiersze = meta.map((q, i) => {
    const seg = profil ? odcinekProfilu(profil, poprzedni, q.km) : { up: 0, down: 0 };
    const odcKm = q.km - poprzedni;
    wysilekNar += odcKm + seg.up / 100;
    const prog = tempoWys != null ? wysilekNar * tempoWys : null;
    const zapas = q.limitMin != null && prog != null ? q.limitMin - prog : null;
    const wym = q.limitMin != null && q.km > 0 ? q.limitMin / q.km : null;
    poprzedni = q.km;
    const kl = zapas != null ? (zapas < 0 ? "hot" : zapas < 20 ? "warn" : "ok") : "";
    return `<tr><td style="white-space:normal"><b>${i + 1}. ${esc(q.nazwa)}</b><br><span class="sub">${q.km} km${profil ? ` · ↑${seg.up} ↓${seg.down} m` : ""}</span></td><td>${q.limitMin != null ? `${hm(q.limitMin)}${u.godzinaStartu ? `<br><span class="sub">${zegar(u.godzinaStartu, q.limitMin)}</span>` : ""}${wym != null ? `<br><span class="sub">${tempo(wym)}/km</span>` : ""}` : "—"}</td><td>${prog != null ? hm(prog) : "—"}${zapas != null ? `<br><b class="${kl}">${zapas < 0 ? "−" : "+"}${hm(Math.abs(zapas))}</b>` : ""}</td></tr>`;
  }).join("");

  const lista = (txt: string, rodzaj: string) => linie(txt).map((it) => `<label style="flex-direction:row;align-items:center;gap:10px"><input type="checkbox" name="p" value="${esc(it)}"${spak.has(it) ? " checked" : ""} style="width:22px;height:22px">${esc(it)}${rodzaj === "zal" ? ' <span class="sub">(zalecane)</span>' : ""}</label>`).join("");
  const obow = linie(u.obowiazkoweTxt);
  const ileObow = obow.filter((x) => spak.has(x)).length;

  const body = `
<h1>${esc(u.bieg)}</h1>
<p class="lead">${u.dataStartu ? esc(u.dataStartu.split("-").reverse().join(".")) : ""}${u.godzinaStartu ? `, start ${esc(u.godzinaStartu)}` : ""} · ${u.dystansKm} km, ${u.przewyzszenieM} m w górę${u.limitH ? ` · limit ${u.limitH} h` : ""}</p>
<nav><a href="/panel">← Panel</a><a href="/ustawienia">Ustawienia</a>${u.linkStrony ? `<a href="${esc(u.linkStrony)}" rel="noopener noreferrer" target="_blank">Strona biegu ↗</a>` : ""}${u.linkRegulamin ? `<a href="${esc(u.linkRegulamin)}" rel="noopener noreferrer" target="_blank">Regulamin ↗</a>` : ""}</nav>
${zapisano ? '<p class="note">Zapisano listę.</p>' : ""}
<article class="card"><h2>Profil trasy</h2>
${profil ? `<p class="sub">Z pliku GPX „${esc(profil.nazwa)}”: ${profil.km} km, ${profil.wGore} m w górę, ${profil.wDol} m w dół, od ${profil.min} do ${profil.max} m n.p.m. Czerwone kropki to punkty z limitem.</p>${profilSvg(profil, meta)}` : '<p class="sub">Brak profilu. Wgraj plik GPX trasy w <a href="/ustawienia">Ustawieniach</a>.</p>'}
</article>
<article class="card" style="margin-top:12px"><h2>Punkty i limity</h2>
${meta.length ? `<p class="sub">Limit liczony od startu; pod nim godzina zamknięcia punktu i średnie tempo od startu potrzebne, żeby zdążyć. Prognoza i zapas to <b>szacunek</b>: ${tempoBaz != null ? `Twoje średnie tempo z biegów w ostatnich 28 dniach (${tempo(tempoBaz)}/km) × 1,25 na teren, liczone na km-wysiłku (km + metry w górę / 100)` : "brak biegów z Garmina do prognozy"}. Nie uwzględnia zbiegów technicznych, pogody ani postojów.</p>
<div class="tw"><table><thead><tr><th>Punkt</th><th>Limit<br>godzina · tempo</th><th>Prognoza<br>zapas</th></tr></thead><tbody>${wiersze}</tbody></table></div>` : '<p class="sub">Dodaj punkty i limity w <a href="/ustawienia">Ustawieniach</a>.</p>'}
</article>
<form method="post" action="/bieg/lista" class="card" style="margin-top:12px">
  <input type="hidden" name="csrf" value="${token}">
  <h2>Wyposażenie</h2>
  ${obow.length ? `<p class="sub">Obowiązkowe spakowane: <b class="${ileObow === obow.length ? "ok" : "warn"}">${ileObow} z ${obow.length}</b>. Brak rzeczy obowiązkowej zwykle oznacza karę albo dyskwalifikację.</p>` : '<p class="sub">Dodaj listę w <a href="/ustawienia">Ustawieniach</a>.</p>'}
  ${lista(u.obowiazkoweTxt, "obow")}${lista(u.zalecaneTxt, "zal")}
  ${obow.length || linie(u.zalecaneTxt).length ? '<button type="submit">Zapisz listę</button>' : ""}
</form>`;
  return html(`BIEGapka · ${u.bieg}`, body);
}

async function savePacking(request: Request, env: Env): Promise<Response> {
  const f = await request.formData();
  if (String(f.get("csrf") ?? "") !== (await csrfFor(request))) return html("Błąd", '<p>Formularz wygasł. <a href="/bieg">Spróbuj ponownie</a>.</p>', 400);
  const u = await readSettings(env);
  const dozwolone = new Set([...linie(u.obowiazkoweTxt), ...linie(u.zalecaneTxt)]);
  const wybrane = f.getAll("p").map(String).filter((x) => dozwolone.has(x));
  await env.OAUTH_KV.put(SPAKOWANE_KEY, JSON.stringify(wybrane));
  return biegPage(request, env, true);
}

// ---------- strona startowa i routing ----------

function start(): Response {
  return html("BIEGapka", `<h1>BIEGapka</h1><p class="lead">Prywatny panel treningowy z danych Garmina.</p><p><a href="/logowanie">Zaloguj się</a></p>`);
}

/** Obsługuje ścieżki strony www. Zwraca null dla innych ścieżek. */
export async function webHandler(request: Request, env: Env): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  const m = request.method;
  if (pathname === "/logowanie" && (m === "GET" || m === "POST")) return login(request, env);
  if (pathname === "/wyloguj" && m === "GET") return logout(request, env);
  if (!["/panel", "/ustawienia", "/ustawienia/gpx", "/bieg", "/bieg/lista", "/start"].includes(pathname)) return null;
  if (pathname === "/start") return start();
  if (!(await sessionLogin(request, env))) return redirect("/start");
  if (pathname === "/panel" && m === "GET") return panel(env);
  if (pathname === "/ustawienia" && m === "GET") return settingsPage(request, env);
  if (pathname === "/ustawienia" && m === "POST") return saveSettings(request, env);
  if (pathname === "/ustawienia/gpx" && m === "POST") return saveGpx(request, env);
  if (pathname === "/bieg" && m === "GET") return biegPage(request, env);
  if (pathname === "/bieg/lista" && m === "POST") return savePacking(request, env);
  return new Response("Not found", { status: 404 });
}
