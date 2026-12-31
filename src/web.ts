// BIEGapka: prywatna strona www z panelem treningowym, liczona z danych Garmina właściciela serwera.
// Logowanie przez GitHub (tylko konto z ALLOWED_GITHUB_LOGIN), sesja w ciasteczku, ustawienia w KV.

import type { Env } from "./env";
import { allowedLogin } from "./env";
import { garminGet, GarminError } from "./garmin";
import { czytajSkrzynke, dodajWiadomosc, MAX_DLUGOSC } from "./trener";
import { dodajReczny, usunReczny, wszystkiePomiary, type Pomiar } from "./waga";
import { zapytajClaude, zapytajClaudeTekst, SYSTEM } from "./zywo";
import * as P from "./plan";
import * as O from "./odcinki";
import * as Z from "./zdrowko";
import * as ZG from "./zegarek";
import { odpowiedz as zapiszOdpowiedz } from "./trener";
import * as F from "./forma";
import * as D from "./dziennik";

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
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"><meta name="apple-mobile-web-app-title" content="BIEGapka">
<meta name="theme-color" content="#2F5D46">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Crect width='100' height='100' fill='%232F5D46'/%3E%3Cpath d='M8 82 L36 36 L52 58 L70 22 L92 82 Z' fill='%23F4F0E6'/%3E%3C/svg%3E">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,400;12..96,600;12..96,800&family=IBM+Plex+Mono:wght@500;600&family=Inter:wght@400;500;600&display=swap">
<title>${esc(title)}</title><style>${CSS}</style></head><body><div class="app">${body}</div></body></html>`;
  return new Response(doc, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
      ...headers,
    },
  });
}

// Wygląd „D”: górski nagłówek, białe kanciaste kafelki, trzy kroje pisma.
// Znaki wodne kafelków: stylizowane sylwetki prawdziwych szczytów (nie dokładne profile).
const SZCZYTY: [string, string, string][] = [
  ["PRZEHYBA · 1175", "0,58 22,52 44,46 64,41 84,37 100,34 112,31 124,32 138,36 152,40 166,45 180,48", ""],
  ["GIEWONT · 1894", "0,58 30,53 55,47 74,41 90,31 101,16 108,9 114,11 121,22 133,28 148,34 164,41 180,45", "<path d='M108 9V3M105.5 5H110.5'/>"],
  ["TRZY KORONY · 982", "0,60 38,54 58,46 68,31 72,35 78,23 83,29 89,17 94,25 100,13 105,22 111,26 117,20 123,32 140,44 180,56", ""],
  ["ŚNIEŻKA · 1603", "0,60 38,53 66,40 82,22 92,15 106,15 116,22 130,37 158,50 180,54", "<path d='M95 15V11H103V15M97 11V9H101V11'/>"],
  ["BABIA GÓRA · 1725", "0,60 28,52 56,39 84,27 104,20 120,21 138,29 158,42 180,52", ""],
  ["MATTERHORN · 4478", "0,62 38,57 66,49 88,33 100,13 105,7 111,12 118,25 132,33 150,40 180,50", ""],
  ["FITZ ROY · 3405", "0,62 28,55 48,47 60,35 66,41 74,25 80,31 90,7 98,19 104,15 110,27 118,31 128,23 134,35 154,45 180,55", ""],
];
function znakWodny([nazwa, pkt, extra]: [string, string, string]): string {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='180' height='72' viewBox='0 0 180 72'><polygon points='${pkt} 180,64 0,64' fill='#F7F4EE'/><polyline points='${pkt}' fill='none' stroke='#DCD3C1' stroke-width='1.3' stroke-linejoin='miter'/><g fill='none' stroke='#DCD3C1' stroke-width='1.1'>${extra}</g><text x='178' y='71' text-anchor='end' font-family='monospace' font-size='6.5' letter-spacing='1' fill='#CFC6B2'>${nazwa}</text></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg).replace(/'/g, "%27")}")`;
}
const ZNAKI_CSS = SZCZYTY.map((g, i) => `.card:not(.glowny):nth-child(${SZCZYTY.length}n+${i + 1}){background-image:${znakWodny(g)}}`).join("\n");

const CSS = `
.card:not(.glowny){background-repeat:no-repeat;background-position:right 0 bottom 0;background-size:180px 72px}
.kafle .card:not(.glowny){background-size:130px 52px}
${ZNAKI_CSS}
:root{color-scheme:light;--bg:#EFEAE0;--card:#FFFFFF;--ink:#1F221C;--muted:#6B6E64;--soft:#55584F;--line:#E6E1D5;--green:#2F5D46;--green2:#3A6C53;--cream:#F4F0E6;--accent:#F2B544;--bad:#C4452F;--ok:#2F7D4F;--warn:#B7791F}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 Inter,system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}
.app{max-width:560px;margin:0 auto;min-height:100vh}
.disp{font-family:'Bricolage Grotesque',system-ui,sans-serif;letter-spacing:-.02em}
.mono{font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:10.5px;letter-spacing:.12em;text-transform:uppercase;color:var(--muted)}
.hero{position:relative;background:var(--green);color:var(--cream);padding:calc(18px + env(safe-area-inset-top)) 20px 112px;overflow:hidden}
.hero img.foto{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.hero .cien{position:absolute;inset:0;background:rgba(31,58,44,.5)}
.hero svg.gory{position:absolute;left:0;bottom:0;width:100%;height:130px}
.hero .top{position:relative;display:flex;justify-content:space-between;align-items:flex-start;gap:12px}
.hero .mono{color:var(--cream);opacity:.8}
.hero h1{font-family:'Bricolage Grotesque',system-ui,sans-serif;font-weight:800;font-size:32px;letter-spacing:-.02em;line-height:1;margin:6px 0 0}
.hero .licz{font-family:'Bricolage Grotesque',system-ui,sans-serif;font-weight:800;font-size:32px;line-height:1;text-align:right}
.logo{display:inline-flex;align-items:baseline;font-family:'Bricolage Grotesque',system-ui,sans-serif;line-height:1}
.logo .bieg{display:inline-block;position:relative;transform:skewX(-14deg);font-weight:800;font-size:34px;letter-spacing:-.01em}
.logo .bieg::before{content:"";position:absolute;right:100%;margin-right:4px;top:24%;width:15px;height:52%;background:linear-gradient(var(--accent),var(--accent)) right 0/100% 3px no-repeat,linear-gradient(var(--accent),var(--accent)) right 50%/66% 3px no-repeat,linear-gradient(var(--accent),var(--accent)) right 100%/38% 3px no-repeat}
.logo .apka{font-weight:500;font-size:21px;letter-spacing:0;margin-left:3px;opacity:.9}
.hero .kto{font-family:'Bricolage Grotesque',system-ui,sans-serif;font-weight:600;font-size:20px;line-height:1.1;margin-top:8px}
.hero.zbiegiem{padding-bottom:156px}
.hero .pkty{position:absolute;left:0;right:0;bottom:0;height:130px;pointer-events:none}
.hero .pkt{position:absolute;transform:translate(-50%,50%)}
.hero .pkt i{display:block;width:9px;height:9px;background:var(--accent);transform:rotate(45deg);box-shadow:0 0 0 2px rgba(31,58,44,.55)}
.hero .pkt em{position:absolute;bottom:13px;left:50%;transform:translateX(-50%);font:600 9.5px 'IBM Plex Mono',ui-monospace,monospace;font-style:normal;color:var(--cream);white-space:nowrap;text-shadow:0 1px 4px rgba(0,0,0,.5)}
.hero a.bieglink{position:absolute;left:0;right:0;bottom:0;height:130px;display:flex;align-items:flex-end;justify-content:space-between;gap:10px;padding:0 20px 30px;color:var(--cream);text-decoration:none;font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:11px;letter-spacing:.12em;text-transform:uppercase;text-shadow:0 1px 6px rgba(0,0,0,.35)}
.hero a.bieglink b{white-space:nowrap;font-weight:600;border-bottom:1px solid currentColor}
.hero a.wstecz{position:relative;display:inline-flex;align-items:center;gap:6px;color:var(--cream);text-decoration:none;min-height:44px;font-size:14px}
.tresc{position:relative;margin-top:-14px;padding:0 14px calc(28px + env(safe-area-inset-bottom));display:flex;flex-direction:column;gap:10px}
.card{position:relative;background:var(--card);padding:18px;display:flex;flex-direction:column;gap:10px;min-width:0;color:var(--ink);text-decoration:none;clip-path:polygon(0 0,calc(100% - 18px) 0,100% 18px,100% 100%,0 100%)}
a.card:active{background:#FAF8F3}
.duzy{font-family:'Bricolage Grotesque',system-ui,sans-serif;font-weight:800;letter-spacing:-.03em;line-height:.92;font-size:46px}
.duzy small{font-size:18px;font-weight:400;letter-spacing:0;margin-left:2px}
.sub{color:var(--soft);font-size:13px;margin:0}
.card .mono{font-size:11.5px;letter-spacing:.11em;color:#3F433A;font-weight:600}
.kafle{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.kafle .card{min-height:128px}
.skladowe{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;border-top:1px solid var(--line);padding-top:12px}
.skladowe b{font-family:'Bricolage Grotesque',system-ui,sans-serif;font-weight:600;font-size:21px;display:block}
.skladowe span{font-size:10px;line-height:1.2;color:var(--muted);display:block;hyphens:auto}
.ok{color:var(--ok)}.warn{color:var(--warn)}.bad{color:var(--bad)}.hot{color:var(--bad);font-weight:600}
.kropka{display:inline-block;width:8px;height:8px;background:var(--bad);margin-right:8px}.kropka.ok{background:var(--ok)}
svg{display:block;width:100%;height:auto}svg text{font-size:10px;fill:var(--muted);font-family:'IBM Plex Mono',ui-monospace,monospace}
.lista>div{display:flex;align-items:center;gap:12px;padding:12px 0;border-bottom:1px solid var(--line)}.lista>div:last-child{border-bottom:0}
.lista .co{flex-grow:1;display:flex;flex-direction:column;gap:2px}.lista .co b{font-size:15px;font-weight:600}.lista .co span{font-size:12px;color:var(--muted)}
.lista .hr{font-family:'Bricolage Grotesque',system-ui,sans-serif;font-weight:600;font-size:22px}
.tw{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}
th,td{text-align:right;padding:8px 6px;border-bottom:1px solid var(--line);white-space:nowrap}th:first-child,td:first-child{text-align:left}th{font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);font-weight:500}
nav.linki{display:flex;gap:18px;flex-wrap:wrap;font-size:14px}nav.linki a{color:var(--green);font-weight:600}
form{display:flex;flex-direction:column;gap:12px}label{display:flex;flex-direction:column;gap:4px;font-size:14px}
input,textarea,select{font:inherit;padding:11px;border-radius:0;border:1px solid var(--line);background:#FBFAF6;color:var(--ink)}
input[type=checkbox]{width:22px;height:22px;accent-color:var(--green)}
button{font:inherit;font-weight:600;background:var(--ink);color:var(--cream);border:0;border-radius:0;padding:13px 16px;cursor:pointer}
.glowny{gap:10px;padding-top:36px;padding-bottom:20px;clip-path:polygon(0 20px,36% 20px,42% 9px,47% 15px,54% 2px,60% 13px,66% 6px,72% 16px,79% 0,86% 11px,91% 5px,96% 13px,100% 18px,100% 100%,0 100%)}.glowny .naglowek{display:flex;justify-content:space-between;align-items:center}.glowny .tytul{font-family:'Bricolage Grotesque',system-ui,sans-serif;font-weight:700;font-size:26px;line-height:1.05;letter-spacing:-.01em}
.glowny .wiersz{display:flex;justify-content:space-between;align-items:flex-end;gap:12px}
button.tog{display:flex;align-items:center;gap:8px;background:transparent;color:var(--ink);border:1px solid var(--line);padding:9px 12px;font-size:14px;white-space:nowrap}
button.tog.ok{background:var(--green);color:var(--cream);border-color:var(--green)}
.lista .co span.ocena-norma{color:var(--green)}.lista .co span.ocena-podwyzszone{color:var(--warn)}.lista .co span.ocena-pilne{color:var(--bad);font-weight:600}
button.drugi{background:transparent;color:var(--bad);border:1px solid var(--line)}
details summary{cursor:pointer;color:var(--soft);font-weight:500;min-height:32px}details li{color:var(--soft);font-size:13px;margin-bottom:6px}
.note{background:var(--card);border-left:4px solid var(--accent);padding:12px 14px;font-size:14px}
a{color:var(--green)}
`;

/** Sylwetka gór w nagłówku: z profilu GPX trasy, a bez niego rysowana. */
function sylwetka(p: Profil | null): string {
  let tyl = "M0 130 L0 84 L46 52 L84 72 L150 18 L200 64 L244 38 L300 80 L338 54 L390 74 L390 130 Z";
  if (p && p.pkt.length > 3) {
    const lo = p.min, hi = Math.max(p.max, lo + 1);
    const pts = p.pkt.map(([k, e]) => `${((k / p.km) * 390).toFixed(1)} ${(96 - ((e - lo) / (hi - lo)) * 84).toFixed(1)}`);
    tyl = `M0 130 L${pts.join(" L")} L390 130 Z`;
  }
  return `<svg class="gory" viewBox="0 0 390 130" preserveAspectRatio="none" aria-hidden="true"><path d="${tyl}" fill="#3A6C53" opacity=".92"/></svg>`;
}

/** Punkty z ustawień (np. odżywcze) jako znaczniki na zielonym profilu w nagłówku. */
function znacznikiPunktow(p: Profil | null, pk: Punkt[]): string {
  if (!p || p.pkt.length <= 3 || !pk.length) return "";
  const lo = p.min, hi = Math.max(p.max, lo + 1);
  const znaki = pk.filter((q) => q.km > 0.3 && q.km < p.km - 0.3).map((q) => {
    const najb = p.pkt.reduce((a, b) => (Math.abs(b[0] - q.km) < Math.abs(a[0] - q.km) ? b : a));
    const y = 96 - ((najb[1] - lo) / (hi - lo)) * 84; // ta sama skala co sylwetka (130 px wysokości)
    return `<span class="pkt" style="left:${((q.km / p.km) * 100).toFixed(2)}%;bottom:${(130 - y).toFixed(1)}px" title="${esc(`${q.nazwa}: ${q.km} km`)}"><i></i><em>${String(q.km).replace(".", ",")}</em></span>`;
  });
  return znaki.length ? `<div class="pkty" aria-hidden="true">${znaki.join("")}</div>` : "";
}

const LOGO = '<span class="logo" aria-label="BIEGapka"><span class="bieg">BIEG</span><span class="apka">apka</span></span>';

interface Glowka { nad: string; tytul: string; prawo?: [string, string]; wstecz?: boolean | string; logo?: boolean; bieg?: string }
/** Cała strona: górski nagłówek (zdjęcie + sylwetka z GPX) i treść w kafelkach. */
async function strona(env: Env, title: string, g: Glowka, tresc: string, status = 200): Promise<Response> {
  const u = await readSettings(env);
  const profil = await env.OAUTH_KV.get<Profil>(PROFIL_KEY, "json");
  const foto = u.zdjecie ? `<img class="foto" src="/tlo?v=${esc(u.zdjecie)}" alt=""><div class="cien"></div>` : "";
  const body = `<header class="hero${g.bieg ? " zbiegiem" : ""}">${foto}${sylwetka(profil)}
  ${g.wstecz ? `<a class="wstecz" href="${typeof g.wstecz === "string" ? g.wstecz : "/panel"}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>Wróć</a>` : ""}
  <div class="top"><div><span class="mono">${esc(g.nad)}</span>${g.logo ? `<h1>${LOGO}</h1>${g.tytul ? `<div class="kto">${esc(g.tytul)}</div>` : ""}` : `<h1>${esc(g.tytul)}</h1>`}</div>${g.prawo ? `<div><div class="licz">${esc(g.prawo[0])}</div><div class="mono" style="text-align:right">${esc(g.prawo[1])}</div></div>` : ""}</div>
  ${g.bieg ? znacznikiPunktow(profil, punkty(u.punktyTxt).lista) : ""}
  ${g.bieg ? `<a class="bieglink" href="/bieg" aria-label="Szczegóły trasy i biegu"><span>${esc(g.bieg)}</span><b>Trasa →</b></a>` : ""}
</header><main class="tresc">${tresc}</main>`;
  return html(title, body, status);
}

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

const prostaStrona = (title: string, tytul: string, tresc: string, status = 200) =>
  html(title, `<header class="hero">${sylwetka(null)}<div class="top"><div><span class="mono">Prywatny panel treningowy</span><h1>${tytul === "BIEGapka" ? LOGO : esc(tytul)}</h1></div></div></header><main class="tresc">${tresc}</main>`, status);

const formularzHasla = (blad = "") => prostaStrona("BIEGapka · logowanie", "BIEGapka", `${blad ? `<p class="note">${esc(blad)}</p>` : ""}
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
  miejsce: string; // np. „Pieniny · Szczawnica”
  zdjecie: string; // znacznik wersji wgranego zdjęcia tła, pusty = brak
  // Trener i waga
  zasady: string; // osobiste zasady dla trenera (zdrowie, granice, cele), czyta je agent
  wagaPokaz: boolean; // kafelek wagi na panelu
  wagaCel: number | null; // kg, puste = bez celu
  // Zdrówko: suplementy i ciśnienie
  zdrowkoPokaz: boolean;
  lekiTxt: string; // „Nazwa; 10:00, 22:00; do RRRR-MM-DD” w liniach
  suplementyTxt: string; // „Nazwa; codziennie | trening | pon, śr, sob” w liniach
  cisnienieDni: number[]; // 0 = nd … 6 = sob
  cisnieniePory: "rano" | "wieczor" | "oba";
  formaPokaz: boolean; // własny indeks formy (szosa, teren, podejścia)
  odcinkiTxt: string; // stałe odcinki: „Nazwa | start | meta” w liniach
}

const DOMYSLNE: Ustawienia = {
  imie: "", bieg: "", dataStartu: "", dystansKm: 0, przewyzszenieM: 0, limitHr: null, rhrProg: null,
  tygGodz: null, tygPrzewM: null, najdlGodz: null, najdlPrzewM: null, strefa: "Europe/Warsaw",
  linkStrony: "", linkRegulamin: "", godzinaStartu: "", limitH: null, punktyTxt: "", obowiazkoweTxt: "", zalecaneTxt: "", miejsce: "", zdjecie: "",
  zasady: "", wagaPokaz: false, wagaCel: null,
  zdrowkoPokaz: false, lekiTxt: "", suplementyTxt: "", cisnienieDni: [], cisnieniePory: "oba",
  formaPokaz: false, odcinkiTxt: "",
};
const ZDJECIE_KEY = "biegapka:zdjecie";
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
  return strona(env, "BIEGapka · ustawienia", { nad: "Twój bieg i cele", tytul: "Ustawienia", wstecz: true }, `
${saved ? '<p class="note">Zapisano. <a href="/panel">Przejdź do panelu</a></p>' : ""}${blad ? `<p class="note"><b>Nie zapisano.</b> ${esc(blad)}</p>` : ""}
<form method="post" action="/ustawienia" class="card">
  <input type="hidden" name="csrf" value="${token}">
  <label>Imię (na panelu)<input name="imie" maxlength="40" value="${v(u.imie)}"></label>
  <label>Bieg docelowy<input name="bieg" maxlength="80" required value="${v(u.bieg)}" placeholder="np. Dziki Groń 65 km"></label>
  <label>Miejsce (w nagłówku)<input name="miejsce" maxlength="60" value="${v(u.miejsce)}" placeholder="np. Pieniny · Szczawnica"></label>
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
  <details${u.zasady ? "" : " open"}><summary>Zasady dla trenera</summary>
    <label>Twoje zasady: zdrowie, granice od lekarza, na co trener ma uważać, jak ma do Ciebie pisać. Trener czyta je przed każdą odpowiedzią i przed planem.<textarea name="zasady" rows="12" maxlength="4000" placeholder="Np. Limit tętna od lekarza: 150. Po bólu kolana bez zbiegów. Pisz krótko.">${esc(u.zasady)}</textarea></label>
  </details>
  <details${u.wagaPokaz ? " open" : ""}><summary>Waga</summary>
    <label style="flex-direction:row;align-items:center;gap:10px"><input type="checkbox" name="wagaPokaz" value="1"${u.wagaPokaz ? " checked" : ""}>Pokazuj wagę na panelu i w raportach trenera</label>
    <label>Cel (kg), opcjonalnie<input name="wagaCel" inputmode="decimal" value="${v(u.wagaCel)}"></label>
    <p class="sub">Pomiary z wagi Garmin albo wpisane w Garmin Connect pojawiają się same. Możesz też wpisywać wagę tutaj: <a href="/waga">Waga</a>.</p>
  </details>
  <details${u.formaPokaz ? " open" : ""}><summary>Indeks formy</summary>
    <label style="flex-direction:row;align-items:center;gap:10px"><input type="checkbox" name="formaPokaz" value="1"${u.formaPokaz ? " checked" : ""}>Włącz indeks formy (szosa, teren i podejścia, liczony z plików biegów)</label>
    <label>Stałe odcinki: jeden w linii, „Nazwa | start | meta”, punkty jako szerokość, długość geograficzna. Przejście liczy się, gdy bieg minie start i metę w odległości do 30 m. Zmiana listy przelicza historię w tle (do 2 dni).<textarea name="odcinkiTxt" rows="4" maxlength="2000" placeholder="ZAJOB | 54.56154, 18.36763 | 54.56332, 18.36752">${esc(u.odcinkiTxt)}</textarea></label>
    <p class="sub">Do pogody (Open-Meteo) i mapy plaż (OpenStreetMap) wysyłana jest tylko zaokrąglona okolica biegu, bez śladu GPS. Wyniki: <a href="/forma">Forma</a>.</p>
  </details>
  <details${u.zdrowkoPokaz ? " open" : ""}><summary>Zdrówko: suplementy i ciśnienie</summary>
    <label style="flex-direction:row;align-items:center;gap:10px"><input type="checkbox" name="zdrowkoPokaz" value="1"${u.zdrowkoPokaz ? " checked" : ""}>Włącz Zdrówko (stan na ekranie głównym, przypomnienia, dane dla trenera)</label>
    <label>Leki: jeden w linii, „Nazwa; godziny; do data”. Data końca jest opcjonalna.<textarea name="lekiTxt" rows="3" maxlength="1000" placeholder="Lek przeciwzapalny; 10:00, 22:00; do 2026-12-31">${esc(u.lekiTxt)}</textarea></label>
    <label>Suplementy: jeden w linii, „Nazwa; kiedy”. Kiedy: codziennie, trening (tylko w dni treningowe) albo dni tygodnia, np. pon, śr, sob.<textarea name="suplementyTxt" rows="5" maxlength="1500" placeholder="Magnez; codziennie&#10;Witamina D; codziennie&#10;Białko; trening">${esc(u.suplementyTxt)}</textarea></label>
    <fieldset style="border:0;padding:0;margin:0;display:flex;flex-direction:column;gap:8px"><legend class="sub" style="margin-bottom:6px">Dni pomiaru ciśnienia</legend>
      <div style="display:flex;flex-wrap:wrap;gap:6px 14px">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<label style="flex-direction:row;align-items:center;gap:6px"><input type="checkbox" name="cisnienieDni" value="${d}"${u.cisnienieDni.includes(d) ? " checked" : ""}>${Z.DNI[d]}</label>`).join("")}</div>
    </fieldset>
    <label>Pora pomiaru<select name="cisnieniePory">${(["oba", "rano", "wieczor"] as const).map((p) => `<option value="${p}"${u.cisnieniePory === p ? " selected" : ""}>${p === "oba" ? "rano i wieczorem" : p === "rano" ? "rano" : "wieczorem"}</option>`).join("")}</select></label>
    <p class="sub">Codzienne odhaczanie i pomiary: <a href="/zdrowko">Zdrówko</a>.</p>
  </details>
  <button type="submit">Zapisz</button>
</form>
${await kartaZegarka(env, token)}
<form method="post" action="/ustawienia/gpx" enctype="multipart/form-data" class="card">
  <input type="hidden" name="csrf" value="${token}">
  <span class="mono">Profil trasy (plik GPX)</span>
  <p class="sub">${profil ? `Wgrany: ${esc(profil.nazwa)}, ${profil.km} km, ${profil.wGore} m w górę. Nowy plik zastąpi obecny.` : "Pobierz plik GPX ze strony biegu i wgraj go tutaj."}</p>
  <input type="file" name="gpx" accept=".gpx,application/gpx+xml,application/xml,text/xml" required>
  <button type="submit">Wgraj GPX</button>
  <p class="sub">Z profilu trasy rysowane są góry w nagłówku.</p>
</form>
<form method="post" action="/ustawienia/zdjecie" enctype="multipart/form-data" class="card">
  <input type="hidden" name="csrf" value="${token}">
  <span class="mono">Zdjęcie w tle nagłówka</span>
  <p class="sub">${u.zdjecie ? "Zdjęcie jest wgrane. Nowe zastąpi obecne." : "Twoje zdjęcie gór, trasy albo startu (JPG lub PNG, do 8 MB)."}</p>
  <input type="file" name="zdjecie" accept="image/jpeg,image/png,image/webp">
  <button type="submit">Wgraj zdjęcie</button>
  ${u.zdjecie ? '<button type="submit" name="usun" value="1" class="drugi" formnovalidate>Usuń zdjęcie</button>' : ""}
</form>`);
}

/** Zdjęcie tła: zapis w KV (do 8 MB), podgląd tylko dla zalogowanych. */
async function saveZdjecie(request: Request, env: Env): Promise<Response> {
  const f = await request.formData();
  if (String(f.get("csrf") ?? "") !== (await csrfFor(request))) return html("Błąd", '<p>Formularz wygasł. <a href="/ustawienia">Spróbuj ponownie</a>.</p>', 400);
  const u = await readSettings(env);
  if (f.get("usun")) {
    await env.OAUTH_KV.delete(ZDJECIE_KEY);
    await env.OAUTH_KV.put(SETTINGS_KEY, JSON.stringify({ ...u, zdjecie: "" }));
    return settingsPage(request, env, true);
  }
  const plik = f.get("zdjecie") as unknown as { arrayBuffer?: () => Promise<ArrayBuffer>; type?: string; size?: number } | null;
  if (!plik || typeof plik.arrayBuffer !== "function" || !plik.size) return settingsPage(request, env, false, "Nie wybrano zdjęcia.");
  if (plik.size > 8_000_000) return settingsPage(request, env, false, "Zdjęcie jest za duże (limit 8 MB). Wyślij mniejsze albo zrób zrzut ekranu zdjęcia.");
  const buf = new Uint8Array(await plik.arrayBuffer());
  const typ = buf[0] === 0xff && buf[1] === 0xd8 ? "image/jpeg" : buf[0] === 0x89 && buf[1] === 0x50 ? "image/png" : buf[8] === 0x57 && buf[9] === 0x45 ? "image/webp" : "";
  if (!typ) return settingsPage(request, env, false, "To nie jest zdjęcie JPG, PNG ani WebP. Na iPhonie wybierz zdjęcie z galerii, Safari samo zamieni format.");
  await env.OAUTH_KV.put(ZDJECIE_KEY, buf, { metadata: { typ } });
  await env.OAUTH_KV.put(SETTINGS_KEY, JSON.stringify({ ...u, zdjecie: Date.now().toString(36) }));
  return settingsPage(request, env, true);
}

async function tlo(env: Env): Promise<Response> {
  const { value, metadata } = await env.OAUTH_KV.getWithMetadata<{ typ: string }>(ZDJECIE_KEY, "arrayBuffer");
  if (!value) return new Response("Brak", { status: 404 });
  return new Response(value, { headers: { "Content-Type": metadata?.typ ?? "image/jpeg", "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" } });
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
    miejsce: text(f.get("miejsce"), 60),
    zasady: text(f.get("zasady"), 4000),
    wagaPokaz: f.get("wagaPokaz") === "1",
    wagaCel: num(f.get("wagaCel"), 30, 250),
    formaPokaz: f.get("formaPokaz") === "1",
    odcinkiTxt: text(f.get("odcinkiTxt"), 2000),
    zdrowkoPokaz: f.get("zdrowkoPokaz") === "1",
    suplementyTxt: text(f.get("suplementyTxt"), 1500),
    lekiTxt: text(f.get("lekiTxt"), 1000),
    cisnienieDni: [...new Set(f.getAll("cisnienieDni").map((x) => Number(x)).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6))].sort(),
    cisnieniePory: (["rano", "wieczor", "oba"] as const).find((x) => x === f.get("cisnieniePory")) ?? "oba",
  };
  const braki: string[] = [];
  if (!u.bieg) braki.push("bieg docelowy");
  if (!u.dataStartu) braki.push("data startu");
  if (!u.dystansKm) braki.push("dystans (liczba km, 1–1000)");
  if (f.get("przewyzszenieM") && num(f.get("przewyzszenieM"), 0, 30000) == null) braki.push("przewyższenie (liczba metrów)");
  if (String(f.get("limitHr") ?? "").trim() && u.limitHr == null) braki.push("limit tętna (80–230)");
  if (String(f.get("rhrProg") ?? "").trim() && u.rhrProg == null) braki.push("próg RHR (30–120)");
  if (String(f.get("wagaCel") ?? "").trim() && u.wagaCel == null) braki.push("cel wagi (30–250 kg)");
  for (const b of Z.parseSuplementy(u.suplementyTxt).bledy) braki.push(`suplementy, ${b}`);
  for (const b of O.parseOdcinki(u.odcinkiTxt).bledy) braki.push(b);
  for (const b of Z.parseLeki(u.lekiTxt).bledy) braki.push(b);
  if ((text(f.get("linkStrony"), 500) && !u.linkStrony) || (text(f.get("linkRegulamin"), 500) && !u.linkRegulamin)) braki.push("linki muszą zaczynać się od https://");
  const zlePunkty = punkty(u.punktyTxt).bledne;
  if (zlePunkty.length) braki.push(`punkty (linie: ${zlePunkty.join(", ")}) w formacie „Nazwa; km; h:mm”`);
  if (braki.length) return settingsPage(request, env, false, `Popraw: ${braki.join(", ")}.`, u);
  await env.OAUTH_KV.put(SETTINGS_KEY, JSON.stringify(u));
  return settingsPage(request, env, true);
}

// ---------- dane z Garmina ----------

interface Akt { data: string; nazwa: string; typ: string; czasMin: number; km: number; wGore: number; srHr: number | null; maxHr: number | null }
interface Noc { data: string; senH: number; ocena: number | null; potrzebaMin: number | null }
interface Dzien { data: string; rhr: number | null; bb: number | null }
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
    .map((s: J) => ({ data: s.calendarDate, senH: r1(s.sleepTimeSeconds / 3600), ocena: s.sleepScores?.overall?.value ?? null, potrzebaMin: s.nextSleepNeed?.actual ?? null }))
    .sort((a: Noc, b: Noc) => a.data.localeCompare(b.data));
  const dniList: Dzien[] = ((dni as J)?.data ?? [])
    .map((d: J) => ({ data: d.calendarDate, rhr: d.heartRate?.restingValue ?? null, bb: d.bodyBattery?.maxValue ?? null }))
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
  if (ost && ost.senH < 6) powody.push(`sen ${String(ost.senH).replace(".", ",")} h (poniżej 6 h)`);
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

function bars(rows: { l: string; v: number; bad?: boolean; wyr?: boolean; t: string }[], cel: number | null, celL: string, fmt: (v: number) => string, aria: string): string {
  const W = 360, H = 170, m = { t: 18, r: 4, b: 22, l: 4 };
  const top = Math.max(...rows.map((r) => r.v), cel ?? 0, 0.001) * 1.15;
  const y = (v: number) => H - m.b - (v / top) * (H - m.t - m.b);
  const bw = (W - m.l - m.r) / Math.max(1, rows.length);
  const w = bw * 0.72;
  const co = Math.ceil(rows.length / 7);
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}"><line x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}" stroke="var(--line)"/>`;
  rows.forEach((r, i) => {
    const x = m.l + i * bw + (bw - w) / 2;
    s += `<rect x="${x.toFixed(1)}" y="${y(r.v).toFixed(1)}" width="${w.toFixed(1)}" height="${(y(0) - y(r.v)).toFixed(1)}" fill="${r.bad ? "var(--bad)" : r.wyr ? "var(--accent)" : "var(--ink)"}"><title>${esc(r.t)}</title></rect>`;
    if (w >= 24) s += `<text x="${(x + w / 2).toFixed(1)}" y="${(y(r.v) - 4).toFixed(1)}" text-anchor="middle">${esc(fmt(r.v))}</text>`;
    if ((rows.length - 1 - i) % co === 0) s += `<text x="${(x + w / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle">${esc(r.l)}</text>`;
  });
  if (cel != null) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(cel)}" y2="${y(cel)}" stroke="var(--bad)" stroke-dasharray="3 4"/><text x="${W - m.r}" y="${y(cel) - 4}" text-anchor="end" style="fill:var(--bad)">${esc(celL)}</text>`;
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
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${m.l - 4}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  if (opt.pas && opt.pas[0] != null) s += `<rect x="${m.l}" width="${W - m.l - m.r}" y="${y(opt.pas[1])}" height="${Math.max(0, y(opt.pas[0]) - y(opt.pas[1]))}" fill="var(--bg)"/>`;
  if (opt.prog != null) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(opt.prog)}" y2="${y(opt.prog)}" stroke="var(--bad)" stroke-dasharray="3 4"/><text x="${W - m.r}" y="${y(opt.prog) - 4}" text-anchor="end" style="fill:var(--bad)">${esc(opt.progL ?? "")}</text>`;
  const pts = rows.map((r, i) => (r.v == null ? null : [x(i), y(r.v), r] as const)).filter(Boolean) as [number, number, { d: string; v: number }][];
  s += `<polyline fill="none" stroke="var(--ink)" stroke-width="2.5" stroke-linejoin="round" points="${pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ")}"/>`;
  for (const [px, py, r] of pts) s += `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="4.5" stroke="var(--ink)" stroke-width="2" fill="${opt.bad && opt.bad(r.v) ? "var(--bad)" : "#FFFFFF"}"><title>${esc(`${dm(r.d)}: ${r.v} ${opt.jedn}`)}</title></circle>`;
  const co = Math.ceil(rows.length / 7);
  rows.forEach((r, i) => { if ((rows.length - 1 - i) % co === 0) s += `<text x="${x(i).toFixed(1)}" y="${H - 6}" text-anchor="middle">${dm(r.d)}</text>`; });
  return s + "</svg>";
}

// ---------- panel ----------

/** Wspólne pobranie i przeliczenie dla stron z danymi Garmina; przy błędzie gotowa strona z komunikatem. */
const POBRANE_KEY = "biegapka:pobrane";
const POBRANE_MS = 58 * 60_000; // zegarek pyta co 15 minut: co czwarte pytanie pobiera nowe dane
/** Dane Garmina dla tarczy, pamiętane przez godzinę. Strony www zawsze pobierają świeże. */
async function pobierzDlaTarczy(env: Env, dzis: string): Promise<Awaited<ReturnType<typeof pobierz>>> {
  const c = await env.OAUTH_KV.get<{ dzis: string; kiedy: number; d: Awaited<ReturnType<typeof pobierz>> }>(POBRANE_KEY, "json");
  if (c && c.dzis === dzis && Date.now() - c.kiedy < POBRANE_MS) return c.d;
  const d = await pobierz(env, dzis);
  await env.OAUTH_KV.put(POBRANE_KEY, JSON.stringify({ dzis, kiedy: Date.now(), d }), { expirationTtl: 2 * 3600 });
  return d;
}

async function dane(env: Env, tarcza = false): Promise<{ u: Ustawienia; dzis: string; d: Awaited<ReturnType<typeof pobierz>>; w: ReturnType<typeof policz>; chory: string | null } | Response> {
  const u = await readSettings(env);
  if (!u.bieg || !u.dataStartu) return redirect("/ustawienia");
  const dzis = dzisW(u.strefa);
  try {
    const d = tarcza ? await pobierzDlaTarczy(env, dzis) : await pobierz(env, dzis);
    const w = policz(u, dzis, d);
    const chory = D.powodChoroby(await D.czytaj(env), dzis);
    if (chory) w.powody.unshift(chory);
    return { u, dzis, d, w, chory };
  } catch (err) {
    const msg = err instanceof GarminError ? err.message : String((err as Error)?.message ?? err);
    const klucz = err instanceof GarminError && (err.status === 401 || err.status === 403 || /token|key/i.test(msg));
    const chwilowo = err instanceof GarminError && [429, 500, 502, 503, 504].includes(err.status);
    return strona(env, "BIEGapka", { nad: "Garmin nie odpowiada", tytul: u.imie, logo: true }, `<div class="card">${chwilowo ? "<p><b>Serwery Garmina chwilowo nie odpowiadają.</b> To po ich stronie, Twoje dane są bezpieczne. Spróbuj za minutę lub dwie.</p>" : ""}<p class="${chwilowo ? "sub" : ""}">${chwilowo ? "Szczegóły: " : "Nie udało się pobrać danych z Garmina: "}${esc(msg)}</p>${klucz ? "<p class=\"sub\">Najczęstsza przyczyna: klucz Garmina wygasł albo został usunięty. Utwórz nowy w Garmin Connect (Ustawienia → Personal API Key) i wpisz go w Cloudflare jako sekret <b>GARMIN_API_KEY</b> (Settings → Variables and secrets, nie w sekcji Builds), potem Deploy.</p>" : ""}<nav class="linki"><a href="/panel">Spróbuj ponownie</a></nav></div>`, 502);
  }
}

const DNI_TYG = ["nd", "pon", "wt", "śr", "czw", "pt", "sob"];
const nadDzis = (dzis: string, faza: string) => `${DNI_TYG[new Date(`${dzis}T12:00:00Z`).getUTCDay()]} ${dm(dzis)} · faza ${faza.toLowerCase()}`;
const liczba = (x: number, miejsca = 1) => x.toFixed(miejsca).replace(".", ",");

/** Droga na szczyt: kropka na ścieżce w miejscu, które odpowiada gotowości. */
function droga(proc: number): string {
  const P: [number, number][] = [[4, 64], [66, 44], [112, 52], [170, 24], [222, 34], [312, 6]];
  const seg = P.slice(1).map((q, i) => Math.hypot(q[0] - P[i][0], q[1] - P[i][1]));
  const total = seg.reduce((a, b) => a + b, 0);
  const pozycja = (f: number): [number, number, number] => {
    let reszta = Math.max(0, Math.min(1, f)) * total;
    for (let i = 0; i < seg.length; i++) {
      if (reszta <= seg[i] || i === seg.length - 1) { const t = Math.min(1, reszta / seg[i]); return [P[i][0] + (P[i + 1][0] - P[i][0]) * t, P[i][1] + (P[i + 1][1] - P[i][1]) * t, i]; }
      reszta -= seg[i];
    }
    return [P[5][0], P[5][1], 4];
  };
  const [x, y, i] = pozycja(proc / 100);
  const przebyta = [...P.slice(0, i + 1), [x, y]].map((q) => q.map((n) => n.toFixed(1)).join(",")).join(" ");
  const znak = (f: number, l: string) => { const [a, b] = pozycja(f); return `<line x1="${a.toFixed(1)}" x2="${a.toFixed(1)}" y1="${(b + 6).toFixed(1)}" y2="${(b + 14).toFixed(1)}" stroke="var(--muted)"/><text x="${a.toFixed(1)}" y="${(b + 24).toFixed(1)}" text-anchor="middle">${l}</text>`; };
  return `<svg viewBox="0 0 318 76" role="img" aria-label="Droga na szczyt: ${proc} procent">
<polyline points="${P.map((q) => q.join(",")).join(" ")}" fill="none" stroke="var(--line)" stroke-width="5" stroke-linecap="square" stroke-dasharray="1 9"/>
<polyline points="${przebyta}" fill="none" stroke="var(--ink)" stroke-width="5" stroke-linejoin="miter"/>
${znak(0.5, "50%")}${znak(0.8, "80%")}
<path d="M304 6 L312 0 L312 12 Z" fill="var(--bad)"/>
<rect x="${(x - 7).toFixed(1)}" y="${(y - 7).toFixed(1)}" width="14" height="14" transform="rotate(45 ${x.toFixed(1)} ${y.toFixed(1)})" fill="var(--accent)" stroke="var(--ink)" stroke-width="2"/></svg>`;
}

async function treningStrona(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const r = await dane(env);
  if (r instanceof Response) return r;
  const { u, dzis, d, w } = r;
  const odp = w.powody.length > 0;
  const { plan, zad } = await zadanieDzis(env, dzis, d, w, ctx);
  const token = await csrfFor(request);
  const spak = new Set((await env.OAUTH_KV.get<string[]>(SPAKOWANE_KEY, "json")) ?? []);
  const obow = linie(u.obowiazkoweTxt);
  const profil = await env.OAUTH_KV.get<Profil>(PROFIL_KEY, "json");
  const tydz = w.tygodnie[3];
  const srSen = mean(d.noce.slice(-7).map((n) => n.senH));
  const krotko = ["najdłuższy wysiłek", "przewyż­szenie", "objętość", "wydajność tlenowa", w.limit ? "tętno na podbiegach" : "podejścia"];
  const maxHr = d.aktywnosci.reduce((m, a) => Math.max(m, a.maxHr ?? 0), 0);

  const mini = profil
    ? (() => { const lo = profil.min, hi = Math.max(profil.max, lo + 1); const pts = profil.pkt.map(([k, e]) => `${((k / profil.km) * 322).toFixed(1)},${(42 - ((e - lo) / (hi - lo)) * 38).toFixed(1)}`).join(" "); return `<svg viewBox="0 0 322 44" aria-hidden="true"><polygon points="0,44 ${pts} 322,44" fill="var(--bg)"/><polyline points="${pts}" fill="none" stroke="var(--ink)" stroke-width="1.5"/></svg>`; })()
    : "";

  const tresc = `
<a class="card" href="/dzis">
  <div style="display:flex;justify-content:space-between"><span class="mono"><span class="kropka ${KOLOR_ZAD[zad.stan]}"></span>Dziś</span><span class="mono">dlaczego →</span></div>
  <span class="disp" style="font-weight:600;font-size:30px;line-height:1.05">${zad.stan === "zrobione" ? "Zrobione ✓ Odpocznij, Dziku." : zad.stan === "odpoczynek" ? "Odpoczynek." : `${esc(zad.nazwa)}.`}</span>
  <p class="sub" style="font-size:14px">${esc(zad.powod)}${w.limit ? ` Limit tętna ${w.limit}.` : ""}</p>
</a>

${kartaPlanu(plan, dzis, d.aktywnosci, token, !!env.ANTHROPIC_API_KEY)}

<section class="card">
  <div style="display:flex;justify-content:space-between"><span class="mono">Droga na szczyt</span><span class="mono">28 dni</span></div>
  <div style="display:flex;align-items:flex-end;gap:12px"><span class="duzy" style="font-size:76px">${w.gotowosc}<small style="font-size:34px;color:#9A9C93">%</small></span><span class="sub" style="padding-bottom:4px">gotowości do startu<br>${w.faza !== "—" ? `faza: ${esc(w.faza)}` : ""}</span></div>
  ${droga(w.gotowosc)}
  <div class="skladowe">${w.skladowe.map((k, i) => `<div title="${esc(`${k.nazwa}: ${k.opis}`)}"><b>${k.proc}</b><span>${krotko[i]}</span></div>`).join("")}</div>
  <details><summary>Co oznaczają te liczby</summary><ul>${w.skladowe.map((k) => `<li><b>${esc(k.nazwa)} ${k.proc}%</b> (waga ${k.waga}%): ${esc(k.opis)}</li>`).join("")}</ul></details>
</section>

<div class="kafle">
  <a class="card" href="/regeneracja"><span class="mono">Sen</span><span class="duzy"${w.ost && w.ost.senH < 6 ? ' style="color:var(--bad)"' : ""}>${w.ost ? liczba(w.ost.senH) : "—"}<small>h</small></span><span class="sub">ocena ${w.ost?.ocena ?? "—"}${Number.isFinite(srSen) ? ` · średnio ${liczba(srSen)} h` : ""}</span></a>
  <a class="card" href="/regeneracja"><span class="mono">Tętno spocz.</span><span class="duzy"${w.rd && w.prog != null && (w.rd.rhr as number) >= w.prog ? ' style="color:var(--bad)"' : ""}>${w.rd?.rhr ?? "—"}</span><span class="sub">${w.prog != null ? `próg odpoczynku ${w.prog}` : ""}</span></a>
  <a class="card" href="/regeneracja"><span class="mono">HRV</span><span class="duzy">${w.hd?.hrv ?? "—"}<small>ms</small></span><span class="sub">${w.hd && w.hd.od != null ? `baza ${w.hd.od}–${w.hd.do}` : ""}</span></a>
  <a class="card" href="/treningi"><span class="mono">Ten tydzień</span><span class="duzy">${liczba(tydz.godz)}<small>h</small></span><span class="sub">${tydz.wGore} m w górę · cel ${w.c.tygGodz} h</span></a>
</div>

${w.limit ? `<a class="card" href="/treningi" style="flex-direction:row;justify-content:space-between;align-items:center"><span style="display:flex;flex-direction:column;gap:2px"><span class="mono">Limit tętna ${w.limit} · 28 dni</span><span>najwyżej ${maxHr} bpm</span></span><span class="duzy" style="font-size:34px${w.przekroczenia.length ? ";color:var(--bad)" : ""}">${w.przekroczenia.length}×</span></a>` : `<a class="card" href="/treningi"><span class="mono">Treningi · 28 dni</span><span>${d.aktywnosci.length} aktywności</span></a>`}

${u.formaPokaz ? await kafelFormy(env) : ""}
${u.wagaPokaz ? await kafelWagi(env, u, dzis) : ""}

<a class="card" href="/bieg">
  <div style="display:flex;justify-content:space-between;gap:8px"><span class="mono">Bieg docelowy</span><span class="mono">${esc(u.dataStartu.split("-").reverse().slice(0, 2).join("."))}${u.godzinaStartu ? ` · ${esc(u.godzinaStartu)}` : ""}</span></div>
  <span class="disp" style="font-weight:600;font-size:26px;line-height:1.05">${esc(u.bieg)}</span>
  ${mini}
  <div class="sub" style="display:flex;flex-wrap:wrap;gap:6px 16px"><span><b style="color:var(--ink)">${u.dystansKm}</b> km</span><span><b style="color:var(--ink)">${u.przewyzszenieM}</b> m</span>${u.limitH ? `<span><b style="color:var(--ink)">${liczba(u.limitH, u.limitH % 1 ? 1 : 0)}</b> h limit</span>` : ""}${obow.length ? `<span>sprzęt <b style="color:var(--ink)">${obow.filter((x) => spak.has(x)).length}/${obow.length}</b></span>` : ""}</div>
</a>

<nav class="linki" style="padding:6px 4px">${u.formaPokaz ? '<a href="/dziennik">Dziennik</a>' : ""}<a href="/ustawienia">Ustawienia</a><a href="/trening">Odśwież</a></nav>`;
  return strona(env, "BIEGapka · trening", { nad: nadDzis(dzis, w.faza), tytul: "Trening wg planu", wstecz: true }, tresc);
}

/** Ekran główny: trzy kafelki prowadzące dalej, bieg w nagłówku. */
async function panel(env: Env, ctx?: ExecutionContext): Promise<Response> {
  const r = await dane(env);
  if (r instanceof Response) return r;
  const { u, dzis, d, w } = r;
  const { zad } = await zadanieDzis(env, dzis, d, w, ctx);
  const ost = w.ost;
  const tresc = `
<a class="card glowny" href="/trening">
  <div class="naglowek"><span class="mono">1 · Trening wg planu</span><span class="mono">dalej →</span></div>
  <div class="wiersz"><span class="tytul"><span class="kropka ${KOLOR_ZAD[zad.stan]}"></span>${zad.stan === "zrobione" ? "Zrobione ✓ Odpocznij, Dziku" : zad.stan === "odpoczynek" ? "Dziś: odpoczynek" : `Dziś: ${esc(zad.nazwa)}`}</span><span class="duzy" style="font-size:54px">${w.gotowosc}<small style="font-size:24px;color:#9A9C93">%</small></span></div>
  <span class="sub">${esc(zad.powod)} Gotowość do startu ${w.gotowosc}%${w.faza !== "—" ? `, faza: ${esc(w.faza)}` : ""}.</span>
  <div class="sub" style="display:flex;flex-wrap:wrap;gap:4px 14px"><span>sen <b style="color:var(--ink)">${ost ? liczba(ost.senH) : "—"} h</b></span><span>RHR <b style="color:var(--ink)">${w.rd?.rhr ?? "—"}</b></span><span>HRV <b style="color:var(--ink)">${w.hd?.hrv ?? "—"}</b></span><span>tydzień <b style="color:var(--ink)">${liczba(w.tygodnie[3].godz)} h</b></span>${w.limit ? `<span>limit ${w.limit}: <b style="color:${w.przekroczenia.length ? "var(--bad)" : "var(--ink)"}">${w.przekroczenia.length}×</b></span>` : ""}</div>
</a>
${await kafelZdrowka(env, u, dzis, d.aktywnosci)}
${await kafelTrenera(env)}
<nav class="linki" style="padding:6px 4px">${u.formaPokaz ? '<a href="/dziennik">Dziennik</a>' : ""}<a href="/ustawienia">Ustawienia</a><a href="/panel">Odśwież</a><a href="/wyloguj">Wyloguj</a></nav>`;
  const data = u.dataStartu ? u.dataStartu.split("-").reverse().slice(0, 2).join(".") : "";
  const maKm = u.dystansKm && new RegExp(`\\b${u.dystansKm}\\s*km`, "i").test(u.bieg); // „Dziki Groń 65 km” ma już dystans w nazwie
  const bieg = [u.bieg, data, u.dystansKm && !maKm ? `${u.dystansKm} km` : "", u.przewyzszenieM ? `${u.przewyzszenieM} m` : ""].filter(Boolean).join(" · ");
  return strona(env, "BIEGapka", { nad: nadDzis(dzis, w.faza), tytul: u.imie, logo: true, bieg, prawo: w.dniDo != null && w.dniDo >= 0 ? [String(w.dniDo), w.dniDo === 1 ? "dzień do startu" : "dni do startu"] : undefined }, tresc);
}

/** Uzasadnienie decyzji „Dziś”: każde kryterium z wartością, progiem i wynikiem. */
async function dzisStrona(env: Env, ctx?: ExecutionContext): Promise<Response> {
  const r = await dane(env);
  if (r instanceof Response) return r;
  const { d, w, dzis, chory } = r;
  const { zad } = await zadanieDzis(env, dzis, d, w, ctx);
  const ost = w.ost, przed = d.noce[d.noce.length - 2];
  const slaba = (n?: Noc) => !!n && (n.senH < 6 || (n.ocena != null && n.ocena < 60));
  const k = (nazwa: string, wartosc: string, prog: string, zle: boolean | null) =>
    `<div><div class="co"><b>${esc(nazwa)}</b><span>${esc(prog)}</span></div><span class="hr"${zle ? ' style="color:var(--bad)"' : ""}>${esc(wartosc)}</span><span class="mono" style="width:28px;text-align:right;font-size:17px;${zle ? "color:var(--bad)" : zle === false ? "color:var(--ok)" : ""}">${zle == null ? "–" : zle ? "✕" : "✓"}</span></div>`;
  const kryteria = [
    chory ? k("Choroba", "tak", chory, true) : "",
    k("Tętno spoczynkowe", w.rd ? `${w.rd.rhr}` : "—", w.prog != null ? `odpoczynek od ${w.prog} bpm${r.u.rhrProg == null ? " (Twoja średnia + 5)" : ""}` : "brak progu", w.rd && w.prog != null ? (w.rd.rhr as number) >= w.prog : null),
    k("Sen ostatniej nocy", ost ? `${liczba(ost.senH)} h` : "—", "odpoczynek poniżej 6 h", ost ? ost.senH < 6 : null),
    k("Ocena snu", ost?.ocena != null ? `${ost.ocena}` : "—", "odpoczynek poniżej 60", ost?.ocena != null ? ost.ocena < 60 : null),
    k("Dwie słabe noce z rzędu", slaba(ost) && slaba(przed) ? "tak" : "nie", "wtedy lżejszy cały tydzień", ost ? slaba(ost) && slaba(przed) : null),
  ].join("");
  const potrzeba = ost?.potrzebaMin ?? null;
  const hrvZle = w.hd && w.hd.od != null && w.hd.hrv != null ? w.hd.hrv < w.hd.od : null;
  const dzisBb = d.dni.filter((x) => x.bb != null).pop();
  const odp = w.powody.length > 0;
  const co = chory
    ? `<li>Bez treningu, dopóki trwa choroba. Odpoczywaj, pij i śpij.</li><li>Gorączka, ból w klatce piersiowej, kołatanie serca, duszność lub omdlenie: skontaktuj się z lekarzem.</li><li>Powrót do biegania stopniowo. Przy chorobie serca ustal go z lekarzem.</li><li>Gdy wyzdrowiejesz, zakończ chorobę w <a href="/dziennik">Dzienniku</a>.</li>`
    : odp
    ? `<li>Zamiast treningu spacer 30–45 minut w spokojnym tempie albo rozciąganie i mobilność.</li><li>Bez długiego i górskiego treningu dzisiaj.</li><li>Wcześniej do łóżka${potrzeba ? `: Garmin szacuje, że dziś potrzebujesz ok. ${hm(potrzeba)} snu` : ""}.</li>${slaba(ost) && slaba(przed) ? "<li>Dwie słabe noce z rzędu: zmniejsz obciążenie całego tygodnia.</li>" : ""}`
    : `<li>Trening według planu.</li>${w.limit ? `<li>Pilnuj limitu ${w.limit}: gdy na podejściu tętno się do niego zbliża, przejdź do marszu.</li>` : ""}<li>Spokojny koniec: bez przyspieszania na ostatnich kilometrach.</li>`;
  const tresc = `
<section class="card">
  <span class="mono"><span class="kropka ${KOLOR_ZAD[zad.stan]}"></span>Decyzja na dziś</span>
  <span class="disp" style="font-weight:600;font-size:30px;line-height:1.05">${zad.stan === "zrobione" ? "Zrobione ✓ Odpocznij, Dziku." : zad.stan === "odpoczynek" ? "Odpoczynek." : `${esc(zad.nazwa)}.`}</span>
  <p class="sub" style="font-size:14px">${esc(zad.powod)}${zad.stan !== "do" && zad.zPlanu && zad.zPlanu !== "Odpoczynek" ? ` W planie na dziś: ${esc(zad.zPlanu)}.` : ""}</p>
  <p class="sub" style="font-size:14px">${odp ? "Wystarczy jedno niespełnione kryterium, żeby dzień był dniem odpoczynku. Tak działa ta zasada: lepiej odpuścić jeden trening niż złapać przemęczenie." : "Wszystkie kryteria spełnione."}</p>
</section>
<section class="card"><div style="display:flex;justify-content:space-between"><span class="mono">Kryterium</span><span class="mono">Dziś</span></div><div class="lista">${kryteria}</div></section>
<section class="card"><span class="mono">Co to znaczy w praktyce</span><ul style="margin:0;padding-left:18px;display:flex;flex-direction:column;gap:6px">${co}</ul></section>
<section class="card"><span class="mono">Dla kontekstu (nie decyduje)</span><div class="lista">
  ${k("HRV z nocy", w.hd?.hrv != null ? `${w.hd.hrv}` : "—", w.hd && w.hd.od != null ? `baza ${w.hd.od}–${w.hd.do} ms` : "brak bazy", hrvZle)}
  ${dzisBb ? k("Body Battery (max dziś)", `${dzisBb.bb}`, "energia według Garmina, 0–100", null) : ""}
  ${potrzeba ? k("Potrzeba snu tej nocy", hm(potrzeba), "szacunek Garmina", null) : ""}
</div></section>
<p class="sub" style="padding:0 4px">Dane: Garmin, ostatnia noc i dzisiejszy poranek. Progi ustawisz w <a href="/ustawienia">Ustawieniach</a>.</p>`;
  return strona(env, "BIEGapka · dziś", { nad: nadDzis(r.dzis, w.faza), tytul: "Dlaczego tak", wstecz: "/trening" }, tresc);
}

const kiedyPl = (iso: string) => new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

// ---------- waga ----------

function statyWagi(p: Pomiar[], dzis: string) {
  const ost = p[p.length - 1] ?? null;
  const sr = (od: number, dok: number) => mean(p.filter((x) => x.data >= plus(dzis, od) && x.data <= plus(dzis, dok)).map((x) => x.kg));
  const sr7 = sr(-6, 0);
  const wczesniej = sr(-34, -21);
  const zmiana = Number.isFinite(sr7) && Number.isFinite(wczesniej) ? sr7 - wczesniej : null;
  return { ost, sr7: Number.isFinite(sr7) ? sr7 : null, zmiana };
}
const plusMinus = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : "±"}${liczba(Math.abs(x))}`;

async function kafelWagi(env: Env, u: Ustawienia, dzis: string): Promise<string> {
  const p = await wszystkiePomiary(env, plus(dzis, -89), dzis);
  const s = statyWagi(p, dzis);
  return `<a class="card" href="/waga" style="flex-direction:row;justify-content:space-between;align-items:center;gap:12px">
  <span style="display:flex;flex-direction:column;gap:2px"><span class="mono">Waga${s.ost ? ` · ${dm(s.ost.data)}` : ""}</span><span class="sub">${s.sr7 != null ? `średnio 7 dni ${liczba(s.sr7)} kg` : "brak pomiaru w tym tygodniu"}${s.zmiana != null ? ` · ${plusMinus(s.zmiana)} kg w 4 tyg.` : ""}${u.wagaCel ? ` · cel ${liczba(u.wagaCel, u.wagaCel % 1 ? 1 : 0)}` : ""}</span></span>
  <span class="duzy" style="font-size:34px">${s.ost ? `${liczba(s.ost.kg)}<small>kg</small>` : "wpisz →"}</span>
</a>`;
}

async function wagaStrona(request: Request, env: Env, info = ""): Promise<Response> {
  const u = await readSettings(env);
  const dzis = dzisW(u.strefa);
  const p = await wszystkiePomiary(env, plus(dzis, -89), dzis);
  const s = statyWagi(p, dzis);
  const token = await csrfFor(request);
  const mapa = new Map(p.map((x) => [x.data, x.kg]));
  const dni = Array.from({ length: 90 }, (_, i) => plus(dzis, i - 89));
  const pierwszy = p.length ? dni.indexOf(p[0].data) : 0;
  const wykres = p.length >= 2
    ? line(dni.slice(Math.max(0, pierwszy)).map((d) => ({ d, v: mapa.get(d) ?? null })), { prog: u.wagaCel, progL: u.wagaCel ? `cel ${liczba(u.wagaCel, u.wagaCel % 1 ? 1 : 0)} kg` : "", aria: "Waga w ostatnich 90 dniach", jedn: "kg" })
    : '<p class="sub">Wykres pojawi się po dwóch pomiarach.</p>';
  const lista = [...p].reverse().slice(0, 20).map((x) => `<div><div class="co"><b>${liczba(x.kg)} kg</b><span>${dm(x.data)} · ${x.zrodlo === "garmin" ? "Garmin" : "wpisane ręcznie"}</span></div>${x.zrodlo === "recznie" ? `<form method="post" action="/waga" style="margin:0"><input type="hidden" name="csrf" value="${token}"><input type="hidden" name="usun" value="${esc(x.data)}"><button type="submit" class="drugi" style="padding:8px 10px;font-size:13px">Usuń</button></form>` : ""}</div>`).join("");
  const tresc = `${info ? `<p class="note">${esc(info)}</p>` : ""}
<section class="card"><div style="display:flex;justify-content:space-between;align-items:flex-end;gap:8px"><div><span class="mono">Ostatni pomiar</span><div class="duzy" style="font-size:44px">${s.ost ? liczba(s.ost.kg) : "—"}<small>kg</small></div></div><span class="sub" style="text-align:right">${s.sr7 != null ? `średnio 7 dni ${liczba(s.sr7)}` : ""}${s.zmiana != null ? `<br>${plusMinus(s.zmiana)} kg w 4 tygodnie` : ""}</span></div>
${wykres}</section>
<form method="post" action="/waga" class="card">
  <input type="hidden" name="csrf" value="${token}">
  <span class="mono">Wpisz pomiar</span>
  <div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px"><label style="min-width:0">Data<input name="data" type="date" required value="${dzis}" max="${dzis}" style="width:100%;min-width:0"></label><label style="min-width:0">Waga (kg)<input name="kg" inputmode="decimal" required placeholder="np. 88,4" style="width:100%;min-width:0"></label></div>
  <button type="submit">Zapisz</button>
  <p class="sub">Najlepiej rano, po toalecie, przed jedzeniem: wtedy pomiary da się porównywać. Liczy się trend z tygodnia, nie pojedynczy dzień.</p>
</form>
${lista ? `<section class="card"><span class="mono">Ostatnie pomiary</span><div class="lista">${lista}</div></section>` : ""}
${u.wagaPokaz ? "" : '<p class="sub" style="padding:0 4px">Kafelek wagi na panelu jest wyłączony. Włączysz go w <a href="/ustawienia">Ustawieniach</a>.</p>'}`;
  return strona(env, "BIEGapka · waga", { nad: "Ostatnie 90 dni · Garmin i wpisy", tytul: "Waga", wstecz: "/trening" }, tresc);
}

async function zapiszWage(request: Request, env: Env): Promise<Response> {
  const f = await request.formData();
  if (String(f.get("csrf") ?? "") !== (await csrfFor(request))) return html("Błąd", '<p>Formularz wygasł. <a href="/waga">Spróbuj ponownie</a>.</p>', 400);
  const usun = text(f.get("usun"), 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(usun)) { await usunReczny(env, usun); return redirect("/waga"); }
  const data = text(f.get("data"), 10);
  const kg = num(f.get("kg"), 30, 250);
  const dzis = dzisW((await readSettings(env)).strefa);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || data > dzis) return wagaStrona(request, env, "Podaj datę z przeszłości albo dzisiejszą.");
  if (kg == null) return wagaStrona(request, env, "Podaj wagę w kilogramach, np. 88,4.");
  await dodajReczny(env, data, kg);
  return redirect("/waga");
}

// ---------- indeks formy ----------

const FORMA_DNI = 730, FORMA_SWIEZE = 60;
const HISTORIA_KEY = "forma:historia3"; // 3: z czasem, startem i przewyższeniem biegu

/** Biegi z ostatnich 2 lat, które można policzyć: co najmniej 3 km i 20 minut. Starsze niż 60 dni pamiętane przez tydzień. */
async function biegiDoFormy(env: Env, dzis: string): Promise<F.BiegDoLiczenia[]> {
  const granica = plus(dzis, -FORMA_SWIEZE);
  const stare = async () => {
    const h = await env.OAUTH_KV.get<F.BiegDoLiczenia[]>(HISTORIA_KEY, "json");
    if (h) return h;
    const l = await biegiZGarmina(env, plus(dzis, -FORMA_DNI), plus(granica, -1));
    await env.OAUTH_KV.put(HISTORIA_KEY, JSON.stringify(l), { expirationTtl: 7 * 86400 });
    return l;
  };
  // zapas 7 dni: pamiętana historia może kończyć się tydzień wcześniej niż dzisiejsza granica
  const [a, b] = await Promise.all([biegiZGarmina(env, plus(granica, -8), dzis), stare()]);
  return [...new Map([...b, ...a].map((x) => [x.id, x])).values()];
}

async function biegiZGarmina(env: Env, od: string, do_: string): Promise<F.BiegDoLiczenia[]> {
  const out: F.BiegDoLiczenia[] = [];
  for (let start = 0; start < 600; start += 100) {
    const r = await garminGet(env, "/activitylist-service/activities/search/activities", { startDate: od, endDate: do_, activityType: "running", start, limit: 100 });
    const l: J[] = Array.isArray(r) ? r : (r as J)?.activities ?? [];
    for (const a of l) {
      const typ = a.activityType?.typeKey;
      if (!["running", "trail_running", "track_running"].includes(typ) || !(a.distance >= 3000) || !(a.duration >= 1200) || !/^\d+$/.test(String(a.activityId))) continue;
      out.push({ id: String(a.activityId), data: String(a.startTimeLocal ?? "").slice(0, 10), teren: typ === "trail_running", km: Math.round(a.distance / 100) / 10, min: Math.round(Number(a.movingDuration ?? a.duration) / 60) || 0,
        la: Number(a.startLatitude) || undefined, lo: Number(a.startLongitude) || undefined, gora: Math.round(Number(a.elevationGain) || 0) });
    }
    if (l.length < 100) break;
  }
  return out;
}

/** Tętno maks. z Garmina i spoczynkowe (mediana z 28 dni), zapamiętane przy pierwszym liczeniu. */
async function cfgFormy(env: Env, dzis: string): Promise<F.Cfg | null> {
  const jest = await F.czytajCfg(env);
  if (jest) return jest;
  const [strefy, dni] = await Promise.all([
    garminGet(env, "/biometric-service/heartRateZones/v2"),
    garminGet(env, "/usersummary-service/v2/dailysummaries", { startDate: plus(dzis, -27), endDate: dzis }),
  ]);
  const st: J[] = Array.isArray(strefy) ? strefy : [];
  const hrMax = Number((st.find((x) => x.sport === "RUNNING") ?? st.find((x) => x.sport === "DEFAULT") ?? st[0])?.maxHeartRateUsed);
  const rhr = F.mediana(((dni as J)?.data ?? []).map((x: J) => Number(x.heartRate?.restingValue)).filter((x: number) => x > 25 && x < 110));
  if (!(hrMax >= 130 && hrMax <= 230) || rhr == null) return null;
  const c = { hrMax, hrSpocz: Math.round(rhr) };
  await F.zapiszCfg(env, c);
  return c;
}

/** Biegi policzone przed chwilą: lista kluczy w KV pokazuje nowy wynik z opóźnieniem do minuty. */
const swiezoPoliczone = (request: Request) => (new URL(request.url).searchParams.get("po") ?? "").split(",").filter((x) => /^\d{1,20}$/.test(x)).slice(-60);

/**
 * Stary adres liczenia: tylko przekierowanie. Przycisk „Przelicz wszystko od nowa” usunięty na prośbę
 * Cezarego (przypadkowe kliknięcie kasowało 2 lata wyników i zużywało dzienny limit zapisów KV).
 */
async function formaLicz(_request: Request, _env: Env): Promise<Response> {
  return redirect("/forma");
}

/**
 * Jeden krok liczenia formy w tle (cron co 15 minut). Darmowy Cloudflare daje mało czasu procesora,
 * więc jeden bieg na wywołanie; strona nie musi być otwarta.
 */
export async function formaKrok(env: Env): Promise<void> {
  const u = await readSettings(env);
  if (!u.formaPokaz || !u.bieg) return;
  const dzis = dzisW(u.strefa);
  let q = await F.czytajKolejke(env);
  const odLista = O.parseOdcinki(u.odcinkiTxt).lista;
  const odc: F.DoOdcinkow = { lista: odLista, skrot: O.skrotOdcinkow(odLista) };
  // nowa lista odcinków: od razu nowa kolejka; poza tym co 6 godzin, gdy nie ma nic do liczenia, albo na prośbę strony (puste „kiedy”)
  if (!q || (q.odH ?? "") !== odc.skrot || (q.ids.length === 0 && (q.kiedy === "" || (!q.zm?.length && Date.now() - Date.parse(q.kiedy) > 6 * 3600e3)))) {
    // sprawdź nowe biegi i te do ponowienia
    const [biegi, wyniki, zmJest] = await Promise.all([biegiDoFormy(env, dzis), F.czytajWyniki(env), F.czytajZmeczenie(env)]);
    const brak = biegi.filter((x) => !wyniki.has(x.id));
    // długie biegi policzone wcześniej, bez rozpisania na godziny (nowe długie liczą się od razu w całości)
    const zm = biegi.filter((x) => (x.min ?? 0) >= F.DLUGI_MIN && wyniki.has(x.id) && !zmJest[x.id]).sort((a, c) => a.data.localeCompare(c.data));
    const ponow = biegi.filter((x) => { const w = wyniki.get(x.id); return !!w && F.doPonowienia(w); }).slice(0, 5);
    // biegi w terenie policzone przed dodaniem zbiegów i tętna na zbiegach: jeden raz od nowa (najwyżej 100 na dobę, ok. 2 zapisy na bieg)
    const uzup = biegi.filter((x) => { const w = wyniki.get(x.id); return !!w && w.tr === 1 && w.zh === undefined && !w.e && !ponow.includes(x); });
    for (const x of uzup) wyniki.set(x.id, { ...wyniki.get(x.id)!, pr: 0 });
    // od najstarszego: każdy bieg na piasku ma już wtedy poziom odniesienia z szosy
    // stałe odcinki: nowa lista = przeszukanie starszych biegów w terenie lub z podbiegami, do 20 km od odcinków
    let od = q?.od ?? [];
    if ((q?.odH ?? "") !== odc.skrot) {
      if (odc.lista.length || q?.odH) await O.wyczyscPrzejscia(env, odc.skrot);
      const blisko = (x: F.BiegDoLiczenia) => x.la != null && x.lo != null && odc.lista.some((o) => Math.abs(o.start[0] - x.la!) < 0.18 && Math.abs(o.start[1] - x.lo!) < 0.3);
      od = odc.lista.length ? biegi.filter((x) => wyniki.has(x.id) && !uzup.includes(x) && (x.teren || (x.gora ?? 0) >= 100) && blisko(x)).sort((a, c) => c.data.localeCompare(a.data)) : [];
    }
    q = { ids: [...brak, ...uzup, ...ponow].sort((a, c) => a.data.localeCompare(c.data)), kiedy: new Date().toISOString(), wyniki: Object.fromEntries(wyniki), zm, zmPr: q?.zmPr ?? {}, od, odH: odc.skrot, profil: q?.profil };
    await F.zapiszKolejke(env, q);
    return;
  }
  // dzienny limit: darmowy Cloudflare KV ma 1000 zapisów na dobę na całe konto (oba profile razem)
  const doba = new Date().toISOString().slice(0, 10);
  if (q.dzien !== doba) { q.dzien = doba; q.ile = 0; }
  if ((q.ile ?? 0) >= F.NA_DOBE) return;
  // poprzedni krok: wynik zapisany już przez F.przelicz, tu tylko odczyt i przesunięcie kolejki (bez zapisu)
  let b: F.BiegDoLiczenia | undefined, proba = 1, zmiana = false;
  while ((b = q.ids[0])) {
    const pr = q.wyniki[b.id]?.pr ?? 0; // próby rozpoczęte
    if (pr === 0) { proba = 1; break; } // jeszcze nie liczony
    const w = await F.czytajWynik(env, b.id);
    if (w && (w.pr ?? 1) >= pr) {
      q.wyniki[b.id] = w;
      if (!F.doPonowienia(w) || pr >= F.MAX_PROB) { q.ids.shift(); zmiana = true; continue; }
    } else if (pr >= F.MAX_PROB) { q.ids.shift(); zmiana = true; continue; } // przerwane 3 razy: pomijamy
    proba = pr + 1;
    break;
  }
  // kolejka główna pusta: rozpisz na godziny jeden starszy długi bieg (odporność na zmęczenie)
  let tylkoZm = false;
  if (!b) {
    const zmJest = q.zm?.length ? await F.czytajZmeczenie(env) : {};
    q.zmPr ??= {};
    while (q.zm?.length && (zmJest[q.zm[0].id] || (q.zmPr[q.zm[0].id] ?? 0) >= 2)) { q.zm.shift(); zmiana = true; }
    b = q.zm?.[0];
    if (!b) {
      // stałe odcinki w starszych biegach: jedna próba na bieg, najnowsze najpierw
      const c = q.od?.shift();
      // zapis tylko wtedy, gdy coś się zmieniło: pusta kolejka nie kosztuje żadnego zapisu
      if (!c) { if (zmiana) await F.zapiszKolejke(env, q); return; }
      const cfgO = await cfgFormy(env, dzis);
      if (!cfgO) return;
      q.ile = (q.ile ?? 0) + 1;
      await F.zapiszKolejke(env, q);
      await F.szukajOdcinkow(env, c, cfgO, u.limitHr, odc);
      return;
    }
    q.zmPr[b.id] = (q.zmPr[b.id] ?? 0) + 1;
    tylkoZm = true;
  }
  const cfg = await cfgFormy(env, dzis);
  if (!cfg) return;
  // wzrost i masa z profilu: raz na dobę, zapisywane razem z kolejką (bez dodatkowego zapisu)
  if (q.profil?.d !== doba) {
    const profil = ((await garminGet(env, "/userprofile-service/userprofile/settings").catch(() => null)) as J)?.userData;
    if (profil) q.profil = {
      d: doba,
      wzrost: Number(profil.height) >= 120 && Number(profil.height) <= 230 ? Number(profil.height) : 175,
      masa: Number(profil.weight) > 1000 ? Number(profil.weight) / 1000 : Number(profil.weight) || 75,
    };
  }
  const wzrost = q.profil?.wzrost ?? 175;
  let masa = q.profil?.masa ?? 75;
  if (u.wagaPokaz) masa = (await wszystkiePomiary(env, plus(b.data, -60), plus(b.data, 14))).sort((p, r) => Math.abs(dniMiedzy(p.data, b!.data)) - Math.abs(dniMiedzy(r.data, b!.data)))[0]?.kg ?? masa;
  const odn = F.trend(new Map(Object.entries(q.wyniki)), false).filter((p) => p.d <= b!.data).pop()?.tr ?? null;
  // jeden zapis kolejki PRZED liczeniem (numer próby), jeden zapis wyniku po: razem 2 zapisy na bieg
  if (!tylkoZm) q.wyniki[b.id] = { ...(q.wyniki[b.id] ?? { d: b.data, tr: b.teren ? 1 : 0, km: b.km, n: 0, x: null, ps: 0, po: 0, gn: 0, m: 0 }), pr: proba };
  q.ile = (q.ile ?? 0) + 1;
  await F.zapiszKolejke(env, q);
  await F.przelicz(env, b, cfg, masa, wzrost, odn, proba, tylkoZm, u.limitHr, tylkoZm ? null : odc);
}

// ---------- VO2max z Garmina: do porównania kierunku z indeksem formy ----------

const VO2_KEY = "forma:vo2garmin2"; // 2: historia na stałe, dociągane tylko ostatnie 90 dni
interface PunktVo2 { d: string; v: number }

/** Dzienne VO2max z Garmina (bieganie) z 2 lat. Najwyżej co 12 h: pierwszy raz całość (9 zapytań), potem 1. */
async function vo2Garmin(env: Env, dzis: string): Promise<PunktVo2[]> {
  const jest = await env.OAUTH_KV.get<{ kiedy: number; l: PunktVo2[] }>(VO2_KEY, "json");
  if (jest && Date.now() - jest.kiedy < 12 * 3600e3) return jest.l;
  // po przerwie dłuższej niż 60 dni ostatnie okno mogłoby nie sięgnąć zapisanej historii: wtedy całość od nowa
  const stare = jest && Date.now() - jest.kiedy < 60 * 864e5 ? jest.l : null;
  const out = new Map<string, number>((stare ?? []).map((p) => [p.d, p.v]));
  let ok = true;
  // okna po 90 dni: Garmin nie zawsze oddaje dłuższy zakres w jednym zapytaniu
  for (let k = 0; k < (stare ? 1 : Math.ceil(FORMA_DNI / 90)); k++) {
    const do_ = plus(dzis, -90 * k), od = plus(do_, -89);
    const r = await garminGet(env, `/metrics-service/metrics/maxmet/daily/${od}/${do_}`).catch(() => { ok = false; return null; });
    for (const x of (Array.isArray(r) ? r : []) as J[]) {
      const g = x?.generic ?? x;
      const d = String(g?.calendarDate ?? "").slice(0, 10), v = Number(g?.vo2MaxPreciseValue ?? g?.vo2MaxValue);
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && v > 20 && v < 95) out.set(d, Math.round(v * 10) / 10);
    }
  }
  const l = [...out].map(([d, v]) => ({ d, v })).filter((p) => p.d >= plus(dzis, -FORMA_DNI)).sort((a, b) => a.d.localeCompare(b.d));
  if (!ok && stare) return l; // chwilowy błąd: zapisana historia zostaje bez zmian
  // niepełna historia (błąd któregoś okna) wygasa po 12 h, żeby pobrać ją jeszcze raz w całości
  if (l.length) await env.OAUTH_KV.put(VO2_KEY, JSON.stringify({ kiedy: Date.now(), l }), ok ? {} : { expirationTtl: 12 * 3600 });
  return l;
}

/** Jeden punkt na tydzień (ostatnia wartość tygodnia), od podanej daty. */
const vo2Tygodniowo = (l: PunktVo2[], od: string): PunktVo2[] => {
  const m = new Map<string, PunktVo2>();
  for (const p of l) if (p.d >= od) m.set(P.poniedzialek(p.d), p);
  return [...m.values()];
};

async function kafelFormy(env: Env): Promise<string> {
  const [m, dz] = await Promise.all([F.czytajWyniki(env), D.czytaj(env)]);
  const s = F.trend(m, false, dz).pop(), t = F.trend(m, true, dz).pop(), g = [...m.values()].filter((x) => x.g != null).sort((a, b) => a.d.localeCompare(b.d)).pop();
  return `<a class="card" href="/forma" style="flex-direction:row;justify-content:space-between;align-items:center;gap:12px">
  <span style="display:flex;flex-direction:column;gap:2px"><span class="mono">Indeks formy</span><span class="sub">${t ? `teren ${liczba(t.tr)}` : "teren: brak danych"}${g ? ` · podejścia ${g.g} m/h` : ""}</span></span>
  <span class="duzy" style="font-size:34px">${s ? `${liczba(s.tr)}<small>szosa</small>` : "policz →"}</span>
</a>`;
}

async function formaStrona(request: Request, env: Env): Promise<Response> {
  const u = await readSettings(env);
  const glowka = { nad: "Szosa · teren · podejścia", tytul: "Forma", wstecz: "/trening" };
  if (!u.formaPokaz) return strona(env, "BIEGapka · forma", glowka, '<section class="card"><p>Indeks formy jest wyłączony. Włączysz go w <a href="/ustawienia">Ustawieniach</a>, w sekcji „Indeks formy”.</p></section>');
  const dzis = dzisW(u.strefa);
  const wyniki = await F.czytajWyniki(env);
  let biegi: F.BiegDoLiczenia[] = [], info = "";
  try { biegi = await biegiDoFormy(env, dzis); } catch { info = "Garmin chwilowo nie odpowiada, pokazuję zapisane wyniki."; }
  const po = swiezoPoliczone(request);
  const kolejka = await F.czytajKolejke(env);
  const czekaBiegi = biegi.filter((b) => !wyniki.has(b.id) && !po.includes(b.id));
  const czeka = Math.max(czekaBiegi.length, kolejka?.ids.length ?? 0);
  // nowe biegi, a kolejka pusta: poproś tło o sprawdzenie przy najbliższym kroku. Kolejki nie kasujemy:
  // zniknęłyby z niej stałe odcinki i cała historia byłaby przeszukiwana od nowa po każdym biegu.
  if (czekaBiegi.length && kolejka && kolejka.ids.length === 0 && kolejka.kiedy !== "") await F.zapiszKolejke(env, { ...kolejka, kiedy: "" });
  const brakTetna = new URL(request.url).searchParams.get("brak") === "1";
  if (brakTetna) info = "Garmin nie podał tętna maksymalnego albo spoczynkowego, więc nie da się liczyć. Ustaw strefy tętna w Garmin Connect i odśwież stronę.";
  const cfg = await F.czytajCfg(env);
  const token = await csrfFor(request);
  const dz = await D.czytaj(env);
  const w = [...wyniki.values()].sort((a, b) => a.d.localeCompare(b.d));
  const sz = F.trend(wyniki, false, dz), te = F.trend(wyniki, true, dz), podej = w.filter((x) => x.g != null);
  const zmiana = (l: F.PunktTrendu[]) => {
    const o = l[l.length - 1];
    const s = o && l.filter((p) => p.d <= plus(o.d, -42)).pop();
    return o && s ? `${plusMinus(o.tr - s.tr)} pkt od ${dm(s.d)}` : "za mało biegów na porównanie";
  };
  const karta = (nazwa: string, l: F.PunktTrendu[]) => { const o = l[l.length - 1]; return `<section class="card"><span class="mono">${nazwa}</span><span class="duzy">${o ? liczba(o.tr) : "—"}<small>pkt</small></span><span class="sub">${o ? zmiana(l) : "brak danych"}</span></section>`; };
  const wykres = (l: F.PunktTrendu[], opis: string) => l.length >= 2 ? line(l.slice(-60).map((p) => ({ d: p.d, v: p.tr })), { aria: opis, jedn: "pkt" }) : '<p class="sub">Wykres pojawi się po dwóch biegach.</p>';
  const uwagi = (x: F.Wynik, id: string) => [
    D.poChorobie(dz, x.d) === "chory" ? "w chorobie, poza trendem" : D.poChorobie(dz, x.d) === "po" ? "tuż po chorobie, poza trendem" : "",
    x.tr && (x.sn ?? 0) >= F.SNIEG_CM ? `śnieg ok. ${x.sn} cm` : "", dz.bloto[id] === 2 ? "dużo błota" : dz.bloto[id] === 1 ? "trochę błota" : "",
    (x.se ?? 9) < F.MALO_SNU_H ? `sen ${liczba(x.se!)} h` : "", dz.dni[x.d]?.lek ? `lek: ${dz.dni[x.d].lek}` : "",
    x.ps >= 5 ? `piasek ${x.ps}%` : "", x.po ? `pominięto ${x.po / 2} min sypkiego piasku` : "", (x.t ?? 0) >= F.UPAL_C ? `upał ${Math.round(x.t!)}°C` : "",
    (x.w ?? 0) >= F.WIATR_MS ? `wiatr ${Math.round(x.w!)} m/s` : "", x.dr != null && x.dr <= -5 ? `spadek w 2. połowie ${liczba(Math.abs(x.dr))}%` : "",
    x.x == null && !x.e ? "za mało równych odcinków" : "", x.e ? `błąd: ${x.e}` : "", !x.m && !x.e && x.tr ? "bez mapy podłoża" : "",
  ].filter(Boolean).join(" · ");
  const lista = [...wyniki].sort((a, b) => b[1].d.localeCompare(a[1].d)).slice(0, 25).map(([id, x]) => `<div><div class="co"><b>${x.tr ? "Teren" : "Szosa"} · ${liczba(x.km)} km</b><span>${esc([dm(x.d), uwagi(x, id)].filter(Boolean).join(" · "))}</span></div><span class="hr">${x.x != null ? liczba(x.x) : "—"}</span></div>`).join("");
  const oBloto = [...wyniki].filter(([id, x]) => x.tr && !x.e && dz.bloto[id] == null && (x.r ?? 0) >= F.DESZCZ_MM && (x.sn ?? 0) < F.SNIEG_CM && (x.t ?? 0) > 0 && x.d >= plus(dzis, -30)).sort((a, b) => b[1].d.localeCompare(a[1].d))[0];
  const pytanieBloto = oBloto ? `<form method="post" action="/dziennik" class="card"><input type="hidden" name="csrf" value="${token}"><input type="hidden" name="blotoId" value="${esc(oBloto[0])}"><span class="mono">Bieg w terenie ${dm(oBloto[1].d)}</span><p>Przez 3 dni przed biegiem spadło ok. ${liczba(oBloto[1].r!, 0)} mm deszczu. Było błoto?</p><div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px"><button class="tog" name="bloto" value="0" style="justify-content:center">Nie</button><button class="tog" name="bloto" value="1" style="justify-content:center">Trochę</button><button class="tog" name="bloto" value="2" style="justify-content:center">Dużo</button></div></form>` : "";
  const czynniki = F.wplywy(wyniki, dz).map((c) => `<div><div class="co"><b>${esc(c.nazwa)}</b><span>${c.n < 20 ? `za mało danych: ${c.n} z 20 biegów` : c.pewny ? `wyraźny związek w ${c.n} biegach` : `brak pewnego związku w ${c.n} biegach`}</span></div><span class="hr">${c.n >= 20 && c.pewny ? plusMinus(c.naJednostke) : "—"}</span></div>`).join("");
  const pias = F.piasekZDanych(wyniki);
  // odporność na zmęczenie: długie biegi godzina po godzinie
  const zmM = await F.czytajZmeczenie(env);
  const zmL = Object.entries(zmM).map(([id, z]) => ({ id, z, o: F.odpornosc(z) })).sort((a, b) => a.z.d.localeCompare(b.z.d));
  const proc = (v: number | null) => (v == null ? "—" : `${plusMinus(v)}%`);
  const czasH = (min: number) => `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min`;
  const zmWykres = zmL.filter((e) => e.o.x != null).map((e) => ({ d: e.z.d, v: e.o.x }));
  const zmLista = [...zmL].reverse().slice(0, 10).map(({ z, o }) => `<div><div class="co"><b>${z.tr ? "Teren" : "Szosa"} · ${liczba(z.km)} km · ${czasH(z.min)}</b><span>${esc([dm(z.d), z.x.some((v) => v != null) ? `indeks w kolejnych godzinach: ${z.x.map((v) => (v == null ? "—" : liczba(v))).join(" · ")}` : "", z.g.some((v) => v != null) ? `podejścia: ${z.g.map((v) => (v == null ? "—" : v)).join(" · ")} m/h` : "", z.z?.some((v) => v != null) ? `zbiegi: ${z.z.map((v) => (v == null ? "—" : v)).join(" · ")} m/h` : ""].filter(Boolean).join(" · "))}</span></div><span class="hr">${proc(o.x)}${o.g != null ? `<small style="display:block;font-size:12px">podejścia ${proc(o.g)}</small>` : ""}${o.z != null ? `<small style="display:block;font-size:12px">zbiegi ${proc(o.z)}</small>` : ""}</span></div>`).join("");
  const zbiegi = w.filter((x) => x.zb != null || x.zh != null);
  const lim = u.limitHr;
  const zbOpis = (x: F.Wynik) => [dm(x.d), x.zb != null ? `${liczba((x.zbn ?? 0) / 2, 0)} min stromego zbiegu${(x.zbn ?? 0) < 40 ? " (wstępny)" : ""}` : "", x.zh != null ? `tętno ${x.zh}, maks. ${x.zhm}` : "", x.zhl ? `${x.zhl >= 60 ? `${liczba(x.zhl / 60, 1)} min` : `${x.zhl} s`} ponad ${lim}` : ""].filter(Boolean).join(" · ");
  const kartaZb = `<section class="card"><span class="mono">Zbiegi · metry w dół na godzinę i tętno</span>
  <div class="lista">${[...zbiegi].reverse().slice(0, 10).map((x) => `<div><div class="co"><b>${x.zb != null ? `${x.zb} m/h` : "łagodne zbiegi"}</b><span>${esc(zbOpis(x))}</span></div>${x.zhm != null ? `<span class="hr" style="${lim && x.zhm > lim ? "color:var(--bad)" : ""}">${x.zhm}</span>` : ""}</div>`).join("") || '<p class="sub">Brak zbiegów. Starsze biegi w terenie doliczą się w tle.</p>'}</div>
  <p class="sub">Metry w dół: zbiegi od 10%, ciągły ruch, bez przeliczania na tętno, bo na zbiegu nie mówi ono o wysiłku. Tętno: wszystkie zbiegi od 5%; liczba po prawej to najwyższe tętno na zbiegu${lim ? `, na czerwono powyżej limitu ${lim}` : ""}. Szybki zbieg też podnosi tętno: ${lim ? `limit ${lim} obowiązuje również w dół` : "pilnuj go również w dół"}. Najlepiej porównywać te same zbiegi.</p></section>`;
  // stałe odcinki
  const odLista = O.parseOdcinki(u.odcinkiTxt).lista;
  const odZb = odLista.length ? await O.czytajPrzejscia(env) : { skrot: "", p: {} };
  const odAktualne = odZb.skrot === O.skrotOdcinkow(odLista);
  const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, "0")}`;
  const odKarty = odLista.map((o) => {
    const l = odAktualne ? odZb.p[o.nazwa] ?? [] : [];
    const ost = l[l.length - 1];
    const podbieg = ost ? ost.g / Math.max(1, ost.km * 1000) >= 0.05 : false, zbieg = ost ? ost.g / Math.max(1, ost.km * 1000) <= -0.05 : false;
    const naj = podbieg ? l.filter((x) => x.tn != null).sort((a, b) => a.tn! - b.tn!)[0] : [...l].sort((a, b) => a.t - b.t)[0];
    const wiersze = [...l].reverse().slice(0, 8).map((x) => `<div><div class="co"><b>${dm(x.d)} · ${mmss(x.t)}${x === naj && l.length > 1 ? " · najlepszy" : ""}</b><span>${esc([x.hr != null ? `tętno ${x.hr}, maks. ${x.hm}` : "bez tętna", x.pl ? `${mmss(x.pl)} min ponad ${u.limitHr}` : "", x.tn != null ? `przy ${cfg ? Math.round(cfg.hrSpocz + 0.63 * (cfg.hrMax - cfg.hrSpocz)) : "stałym"} bpm: ${mmss(x.tn)}` : ""].filter(Boolean).join(" · "))}</span></div>${x.hm != null ? `<span class="hr" style="${u.limitHr && x.hm > u.limitHr ? "color:var(--bad)" : ""}">${x.hm}</span>` : ""}</div>`).join("");
    const opis = ost ? `${podbieg ? "podbieg" : zbieg ? "zbieg" : "odcinek"} · ${liczba(ost.km, 2)} km · ${ost.g > 0 ? "+" : ""}${ost.g} m${podbieg || zbieg ? ` · ${Math.round((100 * Math.abs(ost.g)) / Math.max(1, ost.km * 1000))}%` : ""}` : odAktualne ? "brak przejść w policzonych biegach" : "szukam przejść w starszych biegach";
    return `<div style="margin-top:10px"><b>${esc(o.nazwa)}</b><span class="sub" style="display:block">${esc(opis)}</span><div class="lista">${wiersze}</div></div>`;
  }).join("");
  const kartaOd = odLista.length ? `<section class="card"><span class="mono">Stałe odcinki</span>${odKarty}
  <p class="sub">Liczba po prawej to najwyższe tętno na odcinku${u.limitHr ? `, na czerwono powyżej ${u.limitHr}` : ""}. Na podbiegu porównuj czas przeliczony na to samo tętno: pokazuje formę, a nie to, jak mocno było danego dnia. Na zbiegu tętno nie mówi o wysiłku, więc liczy się czas i to, czy tętno zostało pod limitem. Odcinki zmienisz w <a href="/ustawienia">Ustawieniach</a>.</p></section>` : "";
  const kartaZm = `<section class="card"><span class="mono">Odporność na zmęczenie · biegi od 2,5 h</span>
  ${zmWykres.length >= 2 ? line(zmWykres, { aria: "Zmiana indeksu po 2 godzinach biegu, w procentach", jedn: "%", prog: -5, progL: "−5%" }) : ""}
  <div class="lista">${zmLista || '<p class="sub">Brak biegów od 2,5 h. Pierwszy długi bieg policzy się sam, w ciągu kilku godzin od zapisu w Garminie.</p>'}</div>
  <p class="sub">Wyliczenie BIEGapki: o ile procent zmienia się indeks (płaskie odcinki, przy tym samym tętnie), tempo podejść i zbiegów po 2 godzinach, w porównaniu z pierwszymi dwiema. Bliżej zera znaczy lepiej. Spadek do ok. 5% to znak dobrej bazy tlenowej (Uphill Athlete). „—” znaczy za mało równych odcinków w danej godzinie, co w górach i przy marszu jest normalne.</p></section>`;
  // VO2max z Garmina: ten sam okres co wykres szosy, jeden punkt na tydzień
  const vo2 = await vo2Garmin(env, dzis).catch(() => [] as PunktVo2[]);
  const odVo2 = sz.slice(-60)[0]?.d ?? plus(dzis, -420);
  const vo2T = vo2Tygodniowo(vo2, odVo2);
  const zmiana6 = (l: { d: string; v: number }[]) => {
    const o = l[l.length - 1], s = o && l.filter((p) => p.d <= plus(o.d, -42)).pop();
    return o && s ? plusMinus(o.v - s.v) : "—";
  };
  // średnia różnica indeks szosa − Garmin w tych samych tygodniach (wyliczenie BIEGapki)
  const szT = new Map(sz.map((p) => [P.poniedzialek(p.d), p.tr]));
  const roz = vo2T.map((p) => (szT.has(P.poniedzialek(p.d)) ? szT.get(P.poniedzialek(p.d))! - p.v : null)).filter((x): x is number => x != null);
  const sredniaRoz = roz.length >= 4 ? roz.reduce((a, b) => a + b, 0) / roz.length : null;
  const kartaVo2 = vo2T.length >= 2 ? `<section class="card"><span class="mono">VO₂max z Garmina · dla porównania</span>${line(vo2T, { aria: "VO2max z Garmina, jeden punkt na tydzień", jedn: "ml/kg/min" })}
  <div class="lista"><div><div class="co"><b>Kierunek w 6 tygodni</b><span>Garmin VO₂max · indeks szosa · indeks teren</span></div><span class="hr">${zmiana6(vo2T)} · ${zmiana6(sz.map((p) => ({ d: p.d, v: p.tr })))} · ${zmiana6(te.map((p) => ({ d: p.d, v: p.tr })))}</span></div></div>
  <p class="sub">Dane: Garmin, ostatnia wartość ${liczba(vo2T[vo2T.length - 1].v)} (${dm(vo2T[vo2T.length - 1].d)}). Garmin liczy własną metodą, więc porównuj kierunek, nie wartości.${sredniaRoz != null ? ` Wyliczenie BIEGapki: indeks na szosie jest średnio ${sredniaRoz >= 0 ? "wyżej" : "niżej"} o ${liczba(Math.abs(sredniaRoz))} pkt.` : ""}</p></section>` : "";
  const tresc = `${info ? `<p class="note">${esc(info)}</p>` : ""}${czeka && !info ? `<p class="note"><b>Liczę biegi w tle: zostało ${czeka}</b> (jeden co 15 minut, najwyżej ${F.NA_DOBE} na dobę, ok. ${czeka <= F.NA_DOBE ? `${liczba(czeka / 4)} h` : `${Math.ceil(czeka / F.NA_DOBE)} doby`}). Nie musisz trzymać otwartej strony: policzone wyniki zostają zapisane na stałe.</p>` : ""}
${pytanieBloto}
<div class="kafle">${karta("Szosa", sz)}${karta("Teren", te)}</div>
<section class="card"><span class="mono">Trend na szosie</span>${wykres(sz, "Trend indeksu formy na szosie")}</section>
<section class="card"><span class="mono">Trend w terenie</span>${wykres(te, "Trend indeksu formy w terenie")}</section>
${kartaVo2}
<section class="card"><span class="mono">Podejścia · metry w górę na godzinę</span>
  <div class="lista">${[...podej].reverse().slice(0, 10).map((x) => `<div><div class="co"><b>${x.g} m/h</b><span>${dm(x.d)} · ${liczba(x.gn / 2, 0)} min pomiaru${x.gn < 40 ? " · wstępny, za krótki" : ""}</span></div></div>`).join("") || '<p class="sub">Brak podejść o nachyleniu od 10%, trwających razem co najmniej 5 minut.</p>'}</div>
  <p class="sub">Przeliczone na to samo tętno${cfg ? ` (${Math.round(cfg.hrSpocz + 0.63 * (cfg.hrMax - cfg.hrSpocz))} bpm)` : ""}. Wiarygodne od 20 minut podejścia.${u.limitHr ? ` Nie przyspieszaj dla wyniku: limit ${u.limitHr} obowiązuje zawsze.` : ""}</p>
</section>
${kartaZb}
${kartaOd}
${kartaZm}
<section class="card"><span class="mono">Co przesuwa Twój indeks</span><div class="lista">${czynniki}</div><p class="sub">Czynnik dostanie przelicznik dopiero, gdy związek będzie wyraźny na Twoich danych. Kawę, leki i chorobę wpiszesz w <a href="/dziennik">Dzienniku</a>.</p></section>
<section class="card"><div style="display:flex;justify-content:space-between"><span class="mono">Bieg</span><span class="mono">indeks</span></div><div class="lista">${lista || '<p class="sub">Jeszcze nic nie policzono.</p>'}</div></section>
<section class="card"><details><summary>Jak to liczymy i czego to nie mówi</summary><ul>
  <li>${esc(F.OPIS_METODY)}</li>
  <li>Liczą się 30-sekundowe odcinki po pierwszych 10 minutach${cfg ? `, przy tętnie ${Math.round(cfg.hrSpocz + F.OKNO.od * (cfg.hrMax - cfg.hrSpocz))}–${Math.round(cfg.hrSpocz + F.OKNO.do * (cfg.hrMax - cfg.hrSpocz))}` : ""}, bez marszu, stromizn, postojów i skoków czujnika. Najwyżej z pierwszych 2 godzin, bo potem zmęczenie zaniża wynik. Trend to mediana z 5 biegów.</li>
  <li>Każdy odcinek jest przeliczany na to samo tętno, więc szybki i spokojny bieg da się porównać. Szybszy bieg nie podnosi indeksu.</li>
  <li>Poprawki: podbiegi (Minetti 2002), zbiegi według tętna (Strava 2017), wysokość n.p.m. (Wehrlin i Hallén 2006), wiatr z kierunkiem biegu, podłoże. Dodatkowo ok. 1,3% na każdy m/s wiatru: tak wyszło na biegach z lat 2025–2026.</li>
  <li>Podłoże: szosa 1,00, teren ${liczba(F.WSP.las, 2)}, piasek ${liczba(F.WSP.piasek, 2)}. Wartości wstępne, wyliczone z kilku biegów.${pias ? ` Z Twoich ${pias.ile} biegów po plaży wychodzi teraz ${liczba(pias.wsp, 2)}.` : ""}</li>
  <li>Mniejsza waga w trendzie, bez przelicznika: upał, silny wiatr, piasek, śnieg i błoto. Sen na 133 biegach nie miał wpływu, więc tylko go pokazujemy. Biegi w chorobie i do 7 dni po niej nie wchodzą do trendu.</li>
  <li>Kawa: w metaanalizie kofeina nie zmieniała tętna ani zużycia tlenu przy spokojnym wysiłku (Glaister i Gissane 2018), więc tylko ją zapisujemy.</li>
  <li>Bez poprawki: odwodnienie, leki i zmęczenie.</li>
  <li>Tętno z nadgarstka bywa błędne. Pasek piersiowy da pewniejszy wynik.</li>
  ${cfg ? `<li>Przyjęte tętno: maksymalne ${cfg.hrMax} (z Garmina), spoczynkowe ${cfg.hrSpocz}. Są stałe, żeby biegi dało się porównywać.</li>` : ""}
</ul></details>
<p class="sub">Pogoda: Open-Meteo.com (CC BY 4.0). Mapa: © autorzy OpenStreetMap (ODbL).</p>
</section>`;
  const res = await strona(env, "BIEGapka · forma", glowka, tresc);
  if (czeka && !info) res.headers.set("Refresh", "900"); // tylko podgląd postępu, liczenie idzie w tle
  return res;
}

// ---------- dziennik: kawa, leki doraźne, choroba ----------

async function dziennikStrona(request: Request, env: Env, info = ""): Promise<Response> {
  const u = await readSettings(env), dzis = dzisW(u.strefa), dz = await D.czytaj(env), token = await csrfFor(request);
  const q = new URL(request.url).searchParams.get("d") ?? "";
  const data = /^\d{4}-\d{2}-\d{2}$/.test(q) && q <= dzis && q >= plus(dzis, -60) ? q : dzis;
  const dzien = dz.dni[data] ?? {}, ch = D.trwa(dz), po = !ch && D.poChorobie(dz, dzis) === "po";
  const ukryte = `<input type="hidden" name="csrf" value="${token}">`;
  const dni = Array.from({ length: 14 }, (_, i) => plus(dzis, -i));
  const tresc = `${info ? `<p class="note">${esc(info)}</p>` : ""}
<form method="post" action="/dziennik" class="card">${ukryte}<input type="hidden" name="data" value="${data}">
  <span class="mono">${data === dzis ? "Dziś" : dm(data)}</span>
  <label>Kawy (filiżanki)<input name="kawa" inputmode="numeric" value="${dzien.kawa ?? ""}" placeholder="np. 2; zero też się liczy"></label>
  <label>Lek wzięty doraźnie (nazwa)<input name="lek" maxlength="60" value="${esc(dzien.lek ?? "")}" placeholder="np. przeciwbólowy"></label>
  <button type="submit" name="co" value="dzien">Zapisz</button>
  <p class="sub">Stałe leki odhaczasz w <a href="/zdrowko">Zdrówku</a>. Niektóre leki zmieniają tętno albo ciśnienie: zapytaj lekarza lub farmaceutę, czy możesz przy nich trenować.</p>
</form>
<form method="post" action="/dziennik" class="card">${ukryte}
  <span class="mono">${ch ? '<span class="kropka"></span>' : ""}Choroba</span>
  ${ch ? `<p><b>${esc(ch.opis || "zgłoszona")}</b>, od ${dm(ch.od)}. BIEGapka pokazuje odpoczynek, dopóki tego nie zakończysz.</p><button type="submit" name="co" value="zdrowy">Koniec choroby</button>`
    : `<label>Co Ci dolega?<input name="opis" maxlength="120" placeholder="np. katar i ból gardła, bez gorączki"></label><button type="submit" name="co" value="chory">Zgłoś chorobę</button>${po ? '<p class="note">Jesteś tuż po chorobie. Zacznij od marszu albo krótkiego, bardzo spokojnego biegu i obserwuj tętno.</p>' : ""}`}
  <p class="sub">Przy gorączce, bólu w klatce piersiowej, kołataniu serca, duszności lub omdleniu nie trenuj i skontaktuj się z lekarzem. Przy chorobie serca powrót po infekcji też ustal z lekarzem.</p>
</form>
<section class="card"><span class="mono">Ostatnie 14 dni</span><div class="lista">${dni.map((x) => { const v = dz.dni[x], c = D.poChorobie(dz, x) === "chory"; return `<div><div class="co"><b>${dm(x)}</b><span>${esc([v?.kawa != null ? `kawy: ${v.kawa}` : "", v?.lek ? `lek: ${v.lek}` : "", c ? "choroba" : ""].filter(Boolean).join(" · ") || "brak wpisu")}</span></div><a href="/dziennik?d=${x}">zmień</a></div>`; }).join("")}</div></section>
<p class="sub" style="padding:0 4px">Sen i stres BIEGapka bierze sama z Garmina, deszcz i śnieg z pogody. Wpisy z dziennika widzi też trener.</p>`;
  return strona(env, "BIEGapka · dziennik", { nad: "Kawa · leki · choroba", tytul: "Dziennik", wstecz: "/trening" }, tresc);
}

async function zapiszDziennik(request: Request, env: Env): Promise<Response> {
  const f = await request.formData();
  if (String(f.get("csrf") ?? "") !== (await csrfFor(request))) return html("Błąd", '<p>Formularz wygasł. <a href="/dziennik">Spróbuj ponownie</a>.</p>', 400);
  const dzis = dzisW((await readSettings(env)).strefa), co = f.get("co");
  const id = text(f.get("blotoId"), 20), bl = Number(f.get("bloto"));
  if (/^\d{1,20}$/.test(id)) {
    if ([0, 1, 2].includes(bl) && f.get("bloto") != null) await D.zmien(env, (d) => { d.bloto[id] = bl as D.Bloto; });
    return redirect("/forma");
  }
  if (co === "chory") await D.zmien(env, (d) => { if (!D.trwa(d)) d.choroby.push({ od: dzis, opis: text(f.get("opis"), 120) }); });
  else if (co === "zdrowy") await D.zmien(env, (d) => { const c = D.trwa(d); if (c) c.do = dzis; });
  else {
    const data = text(f.get("data"), 10), surowa = String(f.get("kawa") ?? "").trim(), kawa = num(surowa, 0, 20);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || data > dzis || data < plus(dzis, -60)) return dziennikStrona(request, env, "Wybierz dzień z ostatnich 60 dni.");
    if (surowa && kawa == null) return dziennikStrona(request, env, "Podaj liczbę filiżanek od 0 do 20.");
    const lek = text(f.get("lek"), 60);
    await D.zmien(env, (d) => { if (kawa == null && !lek) delete d.dni[data]; else d.dni[data] = { ...(kawa != null ? { kawa } : {}), ...(lek ? { lek } : {}) }; });
  }
  return redirect("/dziennik");
}

// ---------- zdrówko: suplementy i ciśnienie ----------

/** Dzień treningowy = dziś w Garminie jest aktywność inna niż marsz. */
const treningowa = (typ: string) => typ !== "walking" && typ !== "";
function treningZAktywnosci(akt: { data: string; typ: string; nazwa?: string }[], dzis: string): string[] {
  return akt.filter((a) => a.data === dzis && treningowa(a.typ)).map((a) => a.nazwa || NAZWY[a.typ] || a.typ);
}
async function treningDzis(env: Env, dzis: string): Promise<string[] | null> {
  try {
    const r = await garminGet(env, "/activitylist-service/activities/search/activities", { startDate: dzis, endDate: dzis, start: 0, limit: 20 });
    const lista: J[] = Array.isArray(r) ? r : (r as J)?.activities ?? [];
    return treningZAktywnosci(lista.map((a: J) => ({ data: String(a.startTimeLocal ?? "").slice(0, 10), typ: String(a.activityType?.typeKey ?? "") })), dzis);
  } catch {
    return null; // Garmin nie odpowiada: decyzja ręczna
  }
}

const cisTxt = (p: { s: number; r: number; hr: number | null }) => `${p.s}/${p.r}${p.hr ? ` · tętno ${p.hr}` : ""}`;

async function kafelZdrowka(env: Env, u: Ustawienia, dzis: string, akt: Akt[]): Promise<string> {
  const baza = await Z.czytaj(env);
  const dz = baza[dzis] ?? { suple: [], cis: [] };
  const trening = dz.trening ?? treningZAktywnosci(akt, dzis).length > 0;
  const sup = Z.parseSuplementy(u.suplementyTxt).lista.filter((x) => Z.naDzis(x, dzis, trening));
  const wziete = sup.filter((x) => dz.suple.includes(x.nazwa)).length;
  const dawki = Z.dawki(u, dz, dzis);
  const teraz = godzinaTeraz(u.strefa);
  const zalegla = dawki.filter((x) => !x.wzieta && x.godz <= teraz);
  const nastepna = dawki.find((x) => !x.wzieta && x.godz > teraz);
  const pomiar = Z.dzienPomiaru(u, dzis);
  const pory = Z.poryPomiaru(u);
  const cisLinia = pomiar
    ? `ciśnienie: ${pory.map((p) => `${Z.NAZWA_PORY[p]} ${dz.cis.some((c) => c.pora === p) ? "✓" : "–"}`).join(" · ")}`
    : (() => { const n = Z.nastepnyPomiar(u, dzis); return n ? `ciśnienie: następny pomiar ${n}` : ""; })();
  const pilne = dz.cis.some(Z.pilnaSesja);
  const pusto = !u.zdrowkoPokaz || (!sup.length && !dawki.length && !(u.cisnienieDni ?? []).length);
  const czesci = [
    dawki.length ? `<span>leki <b style="color:${zalegla.length ? "var(--bad)" : "var(--ink)"}">${dawki.filter((x) => x.wzieta).length}/${dawki.length}</b></span>` : "",
    sup.length ? `<span>suplementy <b style="color:var(--ink)">${wziete}/${sup.length}</b></span>` : "",
    cisLinia ? `<span>${esc(cisLinia)}</span>` : "",
  ].filter(Boolean).join("");
  const glowne = pilne ? "Bardzo wysokie ciśnienie: skontaktuj się z lekarzem"
    : zalegla.length ? `Pora na lek: ${esc(zalegla.map((x) => `${x.lek.nazwa} ${x.godz}`).join(", "))}`
    : nastepna ? `Następny lek: ${esc(nastepna.lek.nazwa)} o ${nastepna.godz}`
    : pusto ? "Leki, suplementy i ciśnienie" : "Na dziś wszystko w porządku ✓";
  return `<a class="card glowny" href="/zdrowko">
  <div class="naglowek"><span class="mono">2 · Zdrówko</span><span class="mono">dalej →</span></div>
  <span class="tytul"${pilne || zalegla.length ? ' style="color:var(--bad)"' : ""}>${glowne}</span>
  ${pusto ? `<span class="sub">${u.zdrowkoPokaz ? "Dodaj leki, suplementy i dni pomiaru ciśnienia" : "Włącz Zdrówko i dodaj leki, suplementy oraz dni pomiaru ciśnienia"} w Ustawieniach → Zdrówko.</span>` : `<div class="sub" style="display:flex;flex-wrap:wrap;gap:4px 14px">${czesci}</div>`}
</a>`;
}

/** Godzina „HH:MM” w strefie biegacza. */
function godzinaTeraz(strefa: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: strefa, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
}

async function zdrowkoStrona(request: Request, env: Env, info = ""): Promise<Response> {
  const u = await readSettings(env);
  const dzis = dzisW(u.strefa);
  const [baza, garminTrening] = await Promise.all([Z.czytaj(env), treningDzis(env, dzis)]);
  const dz = baza[dzis] ?? { suple: [], cis: [] };
  const auto = garminTrening ? garminTrening.length > 0 : false;
  const trening = dz.trening ?? auto;
  const token = await csrfFor(request);
  const ukryte = `<input type="hidden" name="csrf" value="${token}">`;
  const wszystkie = Z.parseSuplementy(u.suplementyTxt).lista;
  const dzisiaj = wszystkie.filter((x) => Z.naDzis(x, dzis, trening));
  const nieDzis = wszystkie.filter((x) => !Z.naDzis(x, dzis, trening));
  const wziete = dzisiaj.filter((x) => dz.suple.includes(x.nazwa)).length;

  const trenTxt = dz.trening != null
    ? `Dzień treningowy: ${trening ? "tak" : "nie"} (ustawione ręcznie)`
    : garminTrening == null ? "Dzień treningowy: Garmin nie odpowiada, ustaw ręcznie"
    : `Dzień treningowy: ${auto ? `tak (Garmin: ${garminTrening.join(", ")})` : "nie (brak treningu w Garminie)"}`;

  const supHtml = wszystkie.length
    ? `<form method="post" action="/zdrowko" class="lista">${ukryte}<input type="hidden" name="akcja" value="suple">${dzisiaj.map((x) => {
        const ok = dz.suple.includes(x.nazwa);
        return `<div><div class="co"><b>${esc(x.nazwa)}</b><span>${esc(Z.opisKiedy(x))}</span></div><button type="submit" name="nazwa" value="${esc(x.nazwa)}" class="tog${ok ? " ok" : ""}">${ok ? "✓ Wzięte" : "Odhacz"}</button></div>`;
      }).join("")}</form>
      ${nieDzis.length ? `<p class="sub">Dziś nie: ${nieDzis.map((x) => `${esc(x.nazwa)} (${esc(Z.opisKiedy(x))})`).join(", ")}.</p>` : ""}`
    : '<p class="sub">Nie masz jeszcze listy suplementów. Dodaj ją w <a href="/ustawienia">Ustawieniach</a> → Zdrówko.</p>';

  const dawki = Z.dawki(u, dz, dzis);
  const teraz = godzinaTeraz(u.strefa);
  const godzOdhaczenia = (iso: string) => new Intl.DateTimeFormat("pl-PL", { timeZone: u.strefa, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  const lekiHtml = dawki.length ? `<section class="card">
  <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:8px"><span class="mono">Leki · dziś</span><span class="duzy" style="font-size:34px">${dawki.filter((x) => x.wzieta).length}<small>/${dawki.length}</small></span></div>
  <form method="post" action="/zdrowko" class="lista">${ukryte}<input type="hidden" name="akcja" value="lek">${dawki.map((x) => {
    const stan = x.wzieta ? `wzięty o ${godzOdhaczenia(x.wzieta)}` : x.godz <= teraz ? "pora minęła, jeszcze nie odhaczony" : "zaplanowany";
    return `<div><div class="co"><b>${x.godz} · ${esc(x.lek.nazwa)}</b><span${!x.wzieta && x.godz <= teraz ? ' style="color:var(--bad)"' : ""}>${stan}${x.lek.do ? ` · do ${dm(x.lek.do)}` : ""}</span></div><button type="submit" name="dawka" value="${esc(Z.kluczDawki(x.lek, x.godz))}" class="tog${x.wzieta ? " ok" : ""}">${x.wzieta ? "✓ Wzięty" : "Odhacz"}</button></div>`;
  }).join("")}</form>
</section>` : "";
  const pomiar = Z.dzienPomiaru(u, dzis);
  const pory = Z.poryPomiaru(u);
  const nast = Z.nastepnyPomiar(u, dzis);
  const brakuje = pomiar ? pory.filter((p) => !dz.cis.some((c) => c.pora === p)) : [];
  const domyslnaPora = brakuje[0] ?? (Number(new Intl.DateTimeFormat("en-GB", { timeZone: u.strefa, hour: "2-digit", hour12: false }).format(new Date())) < 14 ? "rano" : "wieczor");
  const pomiaryDzis = dz.cis.map((c) => {
    const o = Z.pilnaSesja(c) ? "pilne" : Z.ocenaCisnienia(c.s, c.r);
    const od = Z.odczytySesji(c);
    return `<div><div class="co"><b>${Z.NAZWA_PORY[c.pora]}: ${od.length > 1 ? "średnio " : ""}${cisTxt(c)}</b>${od.length > 1 ? `<span>z ${od.length} pomiarów: ${od.map((x) => `${x.s}/${x.r}${x.hr ? ` (${x.hr})` : ""}`).join(", ")}</span>` : ""}<span class="ocena-${o}">${Z.OPIS_OCENY[o]}</span></div><form method="post" action="/zdrowko" style="margin:0">${ukryte}<input type="hidden" name="akcja" value="usun"><input type="hidden" name="id" value="${esc(c.id)}"><button type="submit" class="drugi" style="padding:8px 10px;font-size:13px">Usuń</button></form></div>`;
  }).join("");
  const pilne = dz.cis.some(Z.pilnaSesja);

  const historia = Array.from({ length: 14 }, (_, i) => plus(dzis, -i - 1)).map((d) => {
    const v = baza[d];
    if (!v || (!v.suple.length && !v.cis.length && !Object.keys(v.leki ?? {}).length)) return "";
    const tr = v.trening ?? false;
    const nalezne = wszystkie.filter((x) => Z.naDzis(x, d, tr)).length;
    const rano = v.cis.find((c) => c.pora === "rano"), wiecz = v.cis.find((c) => c.pora === "wieczor");
    const dw = Z.dawki(u, v, d);
    return `<div><div class="co"><b>${Z.DNI[Z.dzienTyg(d)]} ${dm(d)}</b><span>${dw.length ? `leki ${dw.filter((x) => x.wzieta).length}/${dw.length} · ` : ""}suplementy ${v.suple.length}${nalezne ? `/${nalezne}` : ""}${rano ? ` · rano ${cisTxt(rano)}` : ""}${wiecz ? ` · wieczorem ${cisTxt(wiecz)}` : ""}</span></div></div>`;
  }).join("");
  const sr30 = Z.sredniaCisnienia(baza, plus(dzis, -29), dzis);

  const tresc = `${info ? `<p class="note">${esc(info)}</p>` : ""}
${pilne ? '<p class="note" style="border-left-color:var(--bad)"><b>Bardzo wysokie ciśnienie (180/110 lub więcej).</b> Odpocznij kilka minut i zmierz ponownie. Jeśli nadal tak jest, skontaktuj się pilnie z lekarzem. Przy bólu w klatce piersiowej, duszności, zaburzeniach mowy, widzenia albo osłabieniu ręki lub nogi dzwoń pod 112.</p>' : ""}
${lekiHtml}
<section class="card">
  <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:8px"><span class="mono">Suplementy · ${Z.DNI_PELNE[Z.dzienTyg(dzis)]}</span>${dzisiaj.length ? `<span class="duzy" style="font-size:34px">${wziete}<small>/${dzisiaj.length}</small></span>` : ""}</div>
  ${supHtml}
  <form method="post" action="/zdrowko" style="flex-direction:row;align-items:center;justify-content:space-between;gap:10px;margin:0;border-top:1px solid var(--line);padding-top:12px">${ukryte}<input type="hidden" name="akcja" value="trening"><input type="hidden" name="wartosc" value="${trening ? "nie" : "tak"}"><span class="sub">${esc(trenTxt)}</span><button type="submit" class="tog">${trening ? "To nie trening" : "To trening"}</button></form>
</section>
<section class="card">
  <span class="mono">Ciśnienie</span>
  <p style="margin:0">${pomiar ? `Dziś dzień pomiaru: <b>${pory.map((p) => Z.NAZWA_PORY[p]).join(" i ")}</b>.${brakuje.length ? ` Brakuje: ${brakuje.map((p) => Z.NAZWA_PORY[p]).join(" i ")}.` : " Komplet ✓"}` : nast ? `Dziś bez pomiaru. Następny: <b>${esc(nast)}</b>.` : 'Ustaw dni pomiaru w <a href="/ustawienia">Ustawieniach</a>.'}</p>
  ${pomiaryDzis ? `<div class="lista">${pomiaryDzis}</div>` : ""}
  <form method="post" action="/zdrowko" style="display:flex;flex-direction:column;gap:10px;margin:0">${ukryte}<input type="hidden" name="akcja" value="cis">
    <div style="display:grid;grid-template-columns:auto repeat(3,minmax(0,1fr));gap:8px;align-items:end">
      <span></span><span class="sub">Skurczowe</span><span class="sub">Rozkurczowe</span><span class="sub">Tętno</span>
      ${[1, 2, 3].map((i) => `<span class="mono" style="padding-bottom:13px">${i}.</span><input name="s${i}" inputmode="numeric"${i === 1 ? " required" : ""} placeholder="${i === 1 ? "125" : "opcj."}" aria-label="Pomiar ${i}: skurczowe" style="width:100%;min-width:0"><input name="r${i}" inputmode="numeric"${i === 1 ? " required" : ""} placeholder="${i === 1 ? "78" : ""}" aria-label="Pomiar ${i}: rozkurczowe" style="width:100%;min-width:0"><input name="hr${i}" inputmode="numeric" placeholder="" aria-label="Pomiar ${i}: tętno" style="width:100%;min-width:0">`).join("")}
    </div>
    <label>Pora<select name="pora"><option value="rano"${domyslnaPora === "rano" ? " selected" : ""}>rano</option><option value="wieczor"${domyslnaPora === "wieczor" ? " selected" : ""}>wieczorem</option></select></label>
    <button type="submit">Zapisz pomiary</button>
    <p class="sub" style="margin:0">Wpisz 2–3 pomiary naraz albo dopisuj je po kolei: kolejne pomiary z tej samej pory dołączają do sesji, a BIEGapka liczy średnią (najwyżej ${Z.MAX_ODCZYTOW}).</p>
  </form>
  <p class="sub">Mierz po 5 minutach odpoczynku, siedząc, z ręką na wysokości serca: 2–3 pomiary co minutę. Norma domowa: poniżej 135/85.${sr30 ? ` Średnia z 30 dni: <b>${sr30.s}/${sr30.r}</b> (sesje pomiarowe: ${sr30.n}).` : ""}</p>
</section>
${historia ? `<section class="card"><span class="mono">Ostatnie 14 dni</span><div class="lista">${historia}</div></section>` : ""}
${u.zdrowkoPokaz ? "" : '<p class="sub" style="padding:0 4px">Zdrówko jest wyłączone: trener i przypomnienia go nie widzą. Włączysz je w <a href="/ustawienia">Ustawieniach</a>.</p>'}`;
  return strona(env, "BIEGapka · zdrówko", { nad: "Leki, suplementy i ciśnienie", tytul: "Zdrówko", wstecz: true }, tresc);
}

async function zapiszZdrowko(request: Request, env: Env): Promise<Response> {
  const f = await request.formData();
  if (String(f.get("csrf") ?? "") !== (await csrfFor(request))) return html("Błąd", '<p>Formularz wygasł. <a href="/zdrowko">Spróbuj ponownie</a>.</p>', 400);
  const u = await readSettings(env);
  const dzis = dzisW(u.strefa);
  const akcja = String(f.get("akcja") ?? "");
  if (akcja === "suple") {
    const nazwa = text(f.get("nazwa"), 40);
    if (!Z.parseSuplementy(u.suplementyTxt).lista.some((x) => x.nazwa === nazwa)) return redirect("/zdrowko");
    await Z.zmienDzien(env, dzis, (d) => { d.suple = d.suple.includes(nazwa) ? d.suple.filter((x) => x !== nazwa) : [...d.suple, nazwa]; });
  } else if (akcja === "lek") {
    const klucz = text(f.get("dawka"), 50);
    if (!Z.dawki(u, undefined, dzis).some((x) => Z.kluczDawki(x.lek, x.godz) === klucz)) return redirect("/zdrowko");
    await Z.zmienDzien(env, dzis, (d) => {
      const l = { ...(d.leki ?? {}) };
      if (l[klucz]) delete l[klucz]; else l[klucz] = new Date().toISOString();
      d.leki = l;
    });
  } else if (akcja === "trening") {
    const v = f.get("wartosc") === "tak";
    await Z.zmienDzien(env, dzis, (d) => { d.trening = v; });
  } else if (akcja === "usun") {
    const id = text(f.get("id"), 16);
    await Z.zmienDzien(env, dzis, (d) => { d.cis = d.cis.filter((c) => c.id !== id); });
  } else if (akcja === "cis") {
    const nowe: Z.Odczyt[] = [];
    for (const i of [1, 2, 3]) {
      const sR = String(f.get(`s${i}`) ?? "").trim(), rR = String(f.get(`r${i}`) ?? "").trim(), hR = String(f.get(`hr${i}`) ?? "").trim();
      if (!sR && !rR && !hR) continue;
      const sk = num(sR, 60, 260), rk = num(rR, 30, 160);
      const hr = hR ? num(hR, 30, 220) : null;
      if (sk == null || rk == null || sk <= rk) return zdrowkoStrona(request, env, `Pomiar ${i}: podaj ciśnienie skurczowe i rozkurczowe, np. 125 i 78 (skurczowe jest wyższe).`);
      if (hR && hr == null) return zdrowkoStrona(request, env, `Pomiar ${i}: tętno podaj jako liczbę 30–220 albo zostaw puste.`);
      nowe.push({ s: Math.round(sk), r: Math.round(rk), hr: hr == null ? null : Math.round(hr) });
    }
    if (!nowe.length) return zdrowkoStrona(request, env, "Wpisz przynajmniej jeden pomiar.");
    const pora: Z.Pora = f.get("pora") === "wieczor" ? "wieczor" : "rano";
    const dzien = (await Z.czytaj(env))[dzis];
    const stara = dzien?.cis.find((c) => c.pora === pora);
    const odczyty = [...(stara ? Z.odczytySesji(stara) : []), ...nowe];
    if (odczyty.length > Z.MAX_ODCZYTOW) return zdrowkoStrona(request, env, `Na jedną porę zapisuję najwyżej ${Z.MAX_ODCZYTOW} pomiarów. Usuń sesję, jeśli chcesz zacząć od nowa.`);
    const sr = Z.usrednij(odczyty);
    const id = stara?.id ?? [...crypto.getRandomValues(new Uint8Array(6))].map((x) => x.toString(16).padStart(2, "0")).join("");
    await Z.zmienDzien(env, dzis, (d) => {
      d.cis = d.cis.filter((c) => c.pora !== pora);
      d.cis.push({ id, pora, ...sr, kiedy: new Date().toISOString(), odczyty });
      d.cis.sort((x, y) => (x.pora === y.pora ? 0 : x.pora === "rano" ? -1 : 1));
    });
  }
  return redirect("/zdrowko");
}

// ---------- plan tygodnia i zadanie na dziś ----------

/** Ślad wykonanych treningów w tym tygodniu: zmienia się z każdą nową aktywnością (poza marszem). */
function sladTygodnia(akt: Akt[], pon: string, dzis: string): string {
  return akt.filter((a) => a.data >= pon && a.data <= dzis && treningowa(a.typ)).map((a) => `${a.data}/${a.typ}/${a.czasMin}`).sort().join(",");
}

/**
 * Plan na bieżący tydzień. Brak planu → plan domyślny i (w tle) prośba do Claude o nowy.
 * Nowa aktywność od ostatniego ułożenia → plan przelicza się w tle (dni minione zostają).
 */
async function planNaTydzien(env: Env, dzis: string, akt: Akt[], ctx?: ExecutionContext): Promise<P.Plan> {
  const pon = P.poniedzialek(dzis);
  const plan = await P.czytajPlan(env);
  const slad = sladTygodnia(akt, pon, dzis);
  if (plan && plan.tydzien === pon) {
    if (plan.zrodlo === "claude" && plan.slad !== slad && env.ANTHROPIC_API_KEY && ctx) ctx.waitUntil(generujPlanTygodnia(env));
    return plan;
  }
  if (env.ANTHROPIC_API_KEY && ctx) ctx.waitUntil(generujPlanTygodnia(env));
  return P.planDomyslny(pon);
}

/** Układa albo przelicza plan tygodnia przez Claude (poniedziałkowy cron, nowa aktywność, przycisk). */
export async function generujPlanTygodnia(env: Env, wymus = false): Promise<P.Plan | null> {
  const u = await readSettings(env);
  if (!u.bieg || !env.ANTHROPIC_API_KEY) return null;
  const dzis = dzisW(u.strefa);
  const pon = P.poniedzialek(dzis);
  let akt: Akt[] = [], pobrane: Awaited<ReturnType<typeof pobierz>> | undefined;
  try { pobrane = await pobierz(env, dzis); akt = pobrane.aktywnosci; } catch { /* bez Garmina: plan bez wykonanych treningów */ }
  const slad = sladTygodnia(akt, pon, dzis);
  const ist = await P.czytajPlan(env);
  const tenTydzien = ist && ist.tydzien === pon && ist.zrodlo === "claude" ? ist : null;
  if (!wymus) {
    if (tenTydzien && tenTydzien.slad === slad) return tenTydzien;
    if (await env.OAUTH_KV.get(P.PLAN_LOCK)) return null; // już się układa
  }
  await env.OAUTH_KV.put(P.PLAN_LOCK, "1", { expirationTtl: 120 });
  const wykonane = akt.filter((a) => a.data >= pon && a.data <= dzis && treningowa(a.typ)).map((a) => `${a.data}: ${a.nazwa || NAZWY[a.typ] || a.typ}, ${a.czasMin} min, ${a.km} km, ${a.wGore} m w górę, HR śr. ${a.srHr ?? "-"}`);
  const zrobioneDzis = treningZAktywnosci(akt, dzis).length > 0;
  const aktualizacja = tenTydzien
    ? `\n\nOBECNY PLAN TEGO TYGODNIA:\n${tenTydzien.dni.map((x) => `${x.data}: ${x.nazwa}`).join("\n")}\n\nWYKONANE W TYM TYGODNIU (Garmin):\n${wykonane.join("\n") || "nic"}\n\nTo jest AKTUALIZACJA planu po nowej aktywności. Dni przed ${dzis} przepisz bez zmian.${zrobioneDzis ? ` Dzisiejszy trening (${dzis}) jest już wykonany: przepisz dzisiejszy dzień bez zmian.` : ""} Kolejne dni dopasuj do tego, co faktycznie zostało zrobione: pominięty trening przesuń albo odpuść, dodatkowy wysiłek uwzględnij w regeneracji. Nie zwiększaj obciążenia, żeby nadrobić.`
    : "";
  const tekst = await zapytajClaudeTekst(env, SYSTEM, `KONTEKST (dane z Garmina i ustawień biegacza):\n${await kontekstTrenera(env, false, pobrane)}${aktualizacja}\n\n${P.poleceniePlanu(pon)}`, 2500);
  let plan = tekst ? P.parsujPlan(tekst, pon) : null;
  if (plan && tenTydzien) {
    // Przeszłość się nie zmienia: dni minione (i dzisiejszy, gdy już zrobiony) zostają ze starego planu.
    plan = { ...plan, dni: plan.dni.map((x, i) => (x.data < dzis || (x.data === dzis && zrobioneDzis) ? tenTydzien.dni[i] ?? x : x)) };
  }
  if (plan) {
    await P.zapiszPlan(env, { ...plan, slad });
    await env.OAUTH_KV.delete(POBRANE_KEY); // nowy trening: tarcza pobierze świeże dane przy najbliższym pytaniu
  }
  await env.OAUTH_KV.delete(P.PLAN_LOCK);
  return plan;
}

async function zadanieDzis(env: Env, dzis: string, d: Awaited<ReturnType<typeof pobierz>>, w: ReturnType<typeof policz>, ctx?: ExecutionContext) {
  const plan = await planNaTydzien(env, dzis, d.aktywnosci, ctx);
  return { plan, zad: P.zadanie(plan, dzis, treningZAktywnosci(d.aktywnosci, dzis), w.powody) };
}

const KOLOR_ZAD: Record<P.StanZadania, string> = { do: "ok", zrobione: "ok", odpoczynek: "" };

async function ulozPlanTeraz(request: Request, env: Env): Promise<Response> {
  const f = await request.formData();
  if (String(f.get("csrf") ?? "") !== (await csrfFor(request))) return html("Błąd", '<p>Formularz wygasł. <a href="/trening">Spróbuj ponownie</a>.</p>', 400);
  if (!env.ANTHROPIC_API_KEY) return redirect("/trening#plan");
  await generujPlanTygodnia(env, true);
  return redirect("/trening#plan");
}

function kartaPlanu(plan: P.Plan, dzis: string, akt: Akt[], token: string, maKlucz: boolean): string {
  const wiersze = plan.dni.map((x) => {
    const zrob = treningZAktywnosci(akt, x.data);
    const dzisiaj = x.data === dzis;
    const minelo = x.data < dzis;
    const znak = zrob.length ? '<span style="color:var(--green);font-weight:600">✓</span>' : minelo && x.typ !== "odpoczynek" ? '<span style="color:#9A9C93">–</span>' : "";
    return `<div${dzisiaj ? ' style="background:#F4F1E8;margin:0 -8px;padding-left:8px;padding-right:8px"' : ""}><div class="co"><b>${DNI_TYG[new Date(`${x.data}T12:00:00Z`).getUTCDay()]} ${dm(x.data)}${dzisiaj ? " · dziś" : ""}</b><span>${esc(x.nazwa)}${zrob.length ? ` · zrobione: ${esc(zrob.join(", "))}` : ""}</span></div>${znak}</div>`;
  }).join("");
  return `<section class="card" id="plan"><div style="display:flex;justify-content:space-between"><span class="mono">Plan tygodnia</span><span class="mono">${plan.zrodlo === "claude" ? "od trenera" : "domyślny"}</span></div>
  <div class="lista">${wiersze}</div>
  ${maKlucz ? `<form method="post" action="/trening/plan" style="margin:0"><input type="hidden" name="csrf" value="${token}"><button type="submit" class="drugi">Ułóż plan od nowa</button></form><p class="sub" style="margin:0">Trener układa plan co poniedziałek rano i przelicza go po każdej nowej aktywności z Garmina (dni minione zostają bez zmian). Przycisk ułoży go od razu, np. po zmianie samopoczucia (ok. 20 sekund).</p>` : '<p class="sub" style="margin:0">Plan domyślny. Plan od trenera wymaga klucza Claude API w Cloudflare.</p>'}
</section>`;
}

// ---------- tarcza Garmin ----------

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });

/** Dane dla tarczy zegarka: krótko, bez polskich znaków. Dostęp tylko dla zatwierdzonego zegarka. */
async function apiTarcza(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const kod = (new URL(request.url).searchParams.get("kod") ?? "").toUpperCase();
  if (!ZG.poprawnyKod(kod)) return json({ s: "zly_kod" }, 400);
  if (!(await ZG.sprawdzZegarek(env, kod))) return json({ s: "czeka" });
  const r = await dane(env, true);
  if (r instanceof Response) return json({ s: r.status >= 300 && r.status < 400 ? "brak_ustawien" : "garmin_blad" });
  const { u, dzis, d, w } = r;
  const dz = (await Z.czytaj(env))[dzis];
  const trening = dz?.trening ?? treningZAktywnosci(d.aktywnosci, dzis).length > 0;
  const sup = u.zdrowkoPokaz ? Z.parseSuplementy(u.suplementyTxt).lista.filter((x) => Z.naDzis(x, dzis, trening)) : [];
  const profil = await env.OAUTH_KV.get<Profil>(PROFIL_KEY, "json");
  let prof: number[] = [];
  let pkt: number[] = [];
  if (profil && profil.pkt.length > 3) {
    const n = 40, lo = profil.min, hi = Math.max(profil.max, lo + 1);
    prof = Array.from({ length: n }, (_, i) => {
      const km = (profil.km * i) / (n - 1);
      const p = profil.pkt.reduce((a, b) => (Math.abs(b[0] - km) < Math.abs(a[0] - km) ? b : a));
      return Math.round(((p[1] - lo) / (hi - lo)) * 99);
    });
    pkt = punkty(u.punktyTxt).lista.filter((q) => q.km > 0.3 && q.km < profil.km - 0.3).map((q) => Math.round((q.km / profil.km) * 100));
  }
  const ost = w.ost;
  const { zad } = await zadanieDzis(env, dzis, d, w, ctx);
  return json({
    s: "ok",
    zad: { s: zad.stan === "do" ? "do" : zad.stan === "zrobione" ? "zrob" : "odp", t: ZG.ascii(zad.krotko).slice(0, 16) },
    d: dzis,
    bieg: ZG.ascii(u.bieg).slice(0, 22),
    dni: w.dniDo,
    dec: w.powody.length ? "O" : "T",
    got: w.gotowosc,
    rhr: w.rd?.rhr ?? null,
    sen: ost ? Math.round(ost.senH * 10) / 10 : null,
    leki: u.zdrowkoPokaz ? Z.dawki(u, dz, dzis).map((x) => ({ g: x.godz, w: x.wzieta ? 1 : 0 })) : [],
    sup: sup.length ? [sup.filter((x) => dz?.suple.includes(x.nazwa)).length, sup.length] : null,
    cis: u.zdrowkoPokaz && Z.dzienPomiaru(u, dzis) ? Z.poryPomiaru(u).filter((p) => !dz?.cis.some((c) => c.pora === p)).length : 0,
    prof,
    pkt,
  });
}

async function kartaZegarka(env: Env, token: string): Promise<string> {
  const z = await ZG.czytajZegarki(env);
  const wiersz = (k: ZG.Zegarek, akcja: "zatwierdz" | "odlacz", etykieta: string, opis: string) =>
    `<div><div class="co"><b style="font-family:'IBM Plex Mono',monospace">${esc(k.kod)}</b><span>${opis} ${dm(k.kiedy.slice(0, 10))}</span></div><form method="post" action="/ustawienia/zegarek" style="margin:0"><input type="hidden" name="csrf" value="${token}"><input type="hidden" name="akcja" value="${akcja}"><input type="hidden" name="kod" value="${esc(k.kod)}"><button type="submit" class="${akcja === "zatwierdz" ? "tog ok" : "drugi"}" style="padding:8px 10px;font-size:13px">${etykieta}</button></form></div>`;
  return `<section class="card" id="zegarek"><span class="mono">Zegarek Garmin (tarcza BIEGapki)</span>
  <p class="sub" style="margin:0">Tarcza pokazuje na zegarku swój kod. Gdy zegarek się zgłosi, kod pojawi się tutaj: zatwierdź go, jeśli zgadza się z kodem na tarczy.</p>
  ${z.oczekujace.length ? `<div class="lista">${z.oczekujace.map((k) => wiersz(k, "zatwierdz", "Zatwierdź", "zgłosił się")).join("")}</div>` : ""}
  ${z.zatwierdzone.length ? `<div class="lista">${z.zatwierdzone.map((k) => wiersz(k, "odlacz", "Odłącz", "połączony od")).join("")}</div>` : ""}
  ${!z.oczekujace.length && !z.zatwierdzone.length ? '<p class="sub" style="margin:0">Brak zegarków.</p>' : ""}
</section>`;
}

async function zapiszZegarek(request: Request, env: Env): Promise<Response> {
  const f = await request.formData();
  if (String(f.get("csrf") ?? "") !== (await csrfFor(request))) return html("Błąd", '<p>Formularz wygasł. <a href="/ustawienia">Spróbuj ponownie</a>.</p>', 400);
  const kod = String(f.get("kod") ?? "").toUpperCase();
  if (ZG.poprawnyKod(kod)) {
    if (f.get("akcja") === "zatwierdz") await ZG.zatwierdz(env, kod);
    else if (f.get("akcja") === "odlacz") await ZG.odlacz(env, kod);
  }
  return redirect("/ustawienia#zegarek");
}

// ---------- trener na żywo (Claude API) ----------

/** Zwięzły kontekst dla trenera: ustawienia, zasady, ostatnie dane z Garmina, waga i wcześniejsze rozmowy. */
async function kontekstTrenera(env: Env, zPlanem = true, pobrane?: Awaited<ReturnType<typeof pobierz>>): Promise<string> {
  const u = await readSettings(env);
  const dzis = dzisW(u.strefa);
  const l: string[] = [];
  l.push(`Dziś: ${dzis}. Biegacz: ${u.imie || "—"}. Bieg docelowy: ${u.bieg}, start ${u.dataStartu}, ${u.dystansKm} km, ${u.przewyzszenieM} m w górę${u.limitH ? `, limit ${u.limitH} h` : ""}.`);
  l.push(`Limit tętna z ustawień: ${u.limitHr ?? "brak"}. Próg RHR na odpoczynek: ${u.rhrProg ?? "średnia z 14 dni + 5"}.`);
  l.push(`ZASADY BIEGACZA (nadrzędne):\n${u.zasady || "(brak — nie zakładaj niczego o zdrowiu tej osoby)"}`);
  try {
    const d = pobrane ?? (await pobierz(env, dzis));
    const w = policz(u, dzis, d);
    const chory = D.powodChoroby(await D.czytaj(env), dzis);
    if (chory) w.powody.unshift(chory);
    l.push(`Faza planu: ${w.faza}, dni do startu: ${w.dniDo ?? "—"}. Gotowość do startu ${w.gotowosc}% (${w.skladowe.map((k) => `${k.nazwa} ${k.proc}%: ${k.opis}`).join("; ")}).`);
    l.push(`Decyzja panelu na dziś: ${w.powody.length ? `odpoczynek (${w.powody.join("; ")})` : "trening według planu"}.`);
    if (zPlanem) {
      const plan = await P.czytajPlan(env);
      if (plan && plan.tydzien === P.poniedzialek(dzis)) {
        const z = P.zadanie(plan, dzis, treningZAktywnosci(d.aktywnosci, dzis), w.powody);
        l.push(`Plan tygodnia w BIEGapce (${plan.zrodlo === "claude" ? "ułożony przez trenera" : "domyślny"}):\n${plan.dni.map((x) => `${x.data}: ${x.nazwa}`).join("\n")}\nZadanie na dziś: ${z.nazwa} (${z.powod})`);
      }
    }
    const akt = d.aktywnosci.filter((a) => a.data >= plus(dzis, -13)).map((a) => `${a.data} ${NAZWY[a.typ] ?? a.typ}: ${a.czasMin} min, ${a.km} km, ${a.wGore} m w górę, HR śr. ${a.srHr ?? "-"} / max ${a.maxHr ?? "-"}`);
    l.push(`Treningi z 14 dni (Garmin):\n${akt.join("\n") || "brak"}`);
    l.push(`Sen 7 nocy (Garmin): ${d.noce.slice(-7).map((n) => `${n.data} ${n.senH} h, ocena ${n.ocena ?? "-"}`).join("; ") || "brak"}`);
    l.push(`RHR 7 dni: ${d.dni.slice(-7).map((x) => `${x.data} ${x.rhr ?? "-"}`).join("; ") || "brak"}. Body Battery dziś: ${d.dni[d.dni.length - 1]?.bb ?? "-"}.`);
    l.push(`HRV 7 nocy: ${d.hrv.slice(-7).map((h) => `${h.data} ${h.hrv ?? "-"}`).join("; ") || "brak"}${w.hd && w.hd.od != null ? ` (baza ${w.hd.od}–${w.hd.do})` : ""}.`);
  } catch (err) {
    l.push(`Dane z Garmina chwilowo niedostępne (${String((err as Error)?.message ?? err).slice(0, 100)}). Odpowiedz na podstawie ustawień i zasad, zaznacz brak danych.`);
  }
  if (u.wagaPokaz) {
    const s = statyWagi(await wszystkiePomiary(env, plus(dzis, -89), dzis), dzis);
    l.push(`Waga: ostatnia ${s.ost ? `${s.ost.kg} kg (${s.ost.data})` : "brak"}, średnia 7 dni ${s.sr7 != null ? r1(s.sr7) : "-"} kg, zmiana w 4 tygodnie ${s.zmiana != null ? r1(s.zmiana) : "-"} kg, cel ${u.wagaCel ?? "-"} kg.`);
  } else l.push("Waga: wyłączona przez biegacza, nie komentuj wagi.");
  if (u.formaPokaz) l.push(`Indeks formy BIEGapki: ${JSON.stringify(F.podsumowanieFormy(await F.czytajWyniki(env), await F.czytajCfg(env), await D.czytaj(env)))}`);
  l.push(`Dziennik biegacza z 14 dni (choroby, kawa, leki doraźne): ${JSON.stringify(D.podsumowanie(await D.czytaj(env), plus(dzis, -13)))}`);
  if (u.zdrowkoPokaz) {
    const pz = Z.podsumowanie(await Z.czytaj(env), u, dzis, null, plus(dzis, -13), plus(dzis, -29));
    l.push(`Zdrówko (suplementy i ciśnienie domowe, norma <135/85): ${JSON.stringify(pz)}`);
  }
  const wczesniej = (await czytajSkrzynke(env)).filter((w) => w.odpowiedz).slice(-5);
  if (wczesniej.length) l.push(`Wcześniejsze rozmowy (dla ciągłości):\n${wczesniej.map((w) => `[${w.kiedy.slice(0, 10)}] ${w.rodzaj}: ${w.tresc}\nTrener: ${w.odpowiedz}`).join("\n")}`);
  return l.join("\n\n");
}

async function odpowiedzNaZywo(env: Env, id: string, pytanie: string): Promise<void> {
  const tekst = await zapytajClaude(env, await kontekstTrenera(env), pytanie);
  if (tekst) await zapiszOdpowiedz(env, id, tekst);
}

async function kafelTrenera(env: Env): Promise<string> {
  const lista = await czytajSkrzynke(env);
  const czeka = lista.filter((w) => !w.odpowiedz).length;
  const ostatnia = [...lista].reverse().find((w) => w.odpowiedz);
  return `<a class="card glowny" href="/trener">
  <div class="naglowek"><span class="mono">3 · Czat z trenerem</span><span class="mono">${czeka ? `${czeka} czeka` : "zapytaj →"}</span></div>
  ${ostatnia ? `<span class="tytul">Ostatnia odpowiedź</span>` : ""}
  ${ostatnia ? `<span class="sub" style="font-size:14px;color:var(--ink);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden">${esc(ostatnia.odpowiedz)}</span>` : `<span class="disp" style="font-weight:600;font-size:22px;line-height:1.1">Masz pytanie albo uwagę?</span><span class="sub">${env.ANTHROPIC_API_KEY ? "Odpowiedź po kilkunastu sekundach." : "Trener sprawdza skrzynkę ok. 12:30 i 20:30."}</span>`}
</a>`;
}

async function trenerStrona(request: Request, env: Env, info = ""): Promise<Response> {
  const lista = (await czytajSkrzynke(env)).slice().reverse();
  const token = await csrfFor(request);
  const czeka = lista.filter((w) => !w.odpowiedz).length;
  const piszeTeraz = (w: { odpowiedz?: string; kiedy: string }) => !!env.ANTHROPIC_API_KEY && !w.odpowiedz && Date.now() - Date.parse(w.kiedy) < 90_000;
  const pisze = lista.some(piszeTeraz);
  const watki = lista.map((w) => `<section class="card">
  <div style="display:flex;justify-content:space-between;gap:8px"><span class="mono">${w.rodzaj === "uwaga" ? "Uwaga" : "Pytanie"} · ${esc(kiedyPl(w.kiedy))}</span>${w.odpowiedz ? "" : piszeTeraz(w) ? '<span class="mono" style="color:var(--green)">trener pisze…</span>' : '<span class="mono" style="color:var(--warn)">czeka</span>'}</div>
  <p style="margin:0;white-space:pre-wrap">${esc(w.tresc)}</p>
  ${w.odpowiedz ? `<div style="border-top:1px solid var(--line);padding-top:10px;display:flex;flex-direction:column;gap:6px"><span class="mono" style="color:var(--green)">Trener · ${esc(kiedyPl(w.odpowiedzKiedy ?? w.kiedy))}</span><p style="margin:0;white-space:pre-wrap">${esc(w.odpowiedz)}</p></div>` : ""}
</section>`).join("");
  const tresc = `${info ? `<p class="note">${esc(info)}</p>` : ""}
<form method="post" action="/trener" class="card">
  <input type="hidden" name="csrf" value="${token}">
  <span class="mono">Napisz do trenera</span>
  <div style="display:flex;gap:18px"><label style="flex-direction:row;align-items:center;gap:8px"><input type="radio" name="rodzaj" value="pytanie" checked style="width:20px;height:20px;accent-color:var(--green)">Pytanie</label><label style="flex-direction:row;align-items:center;gap:8px"><input type="radio" name="rodzaj" value="uwaga" style="width:20px;height:20px;accent-color:var(--green)">Uwaga (np. ból, samopoczucie)</label></div>
  <textarea name="tresc" rows="5" maxlength="${MAX_DLUGOSC}" required placeholder="Np. Czy w niedzielę mogę zrobić 2 h w terenie po słabej nocy? / Biodro boli 3/10 po zbiegach."></textarea>
  <button type="submit">Wyślij</button>
  <p class="sub">${env.ANTHROPIC_API_KEY ? "Odpowiedź pojawi się tutaj po kilkunastu sekundach. Gdyby się nie udało, trener sprawdzi skrzynkę ok. 12:30 i 20:30." : "Trener sprawdza skrzynkę ok. 12:30 i 20:30."} Uwagi trener uwzględni też w poniedziałkowym planie. W nagłym przypadku zdrowotnym dzwoń pod 112, nie pisz tutaj.</p>
</form>
${watki || '<p class="sub" style="padding:0 4px">Na razie pusto.</p>'}`;
  const res = await strona(env, "BIEGapka · trener", { nad: czeka ? `${czeka} wiadomości czeka na odpowiedź` : "Pytania i uwagi", tytul: "Trener", wstecz: true }, tresc);
  if (pisze) res.headers.set("Refresh", "5"); // strona sama się odświeża, aż odpowiedź będzie gotowa
  return res;
}

async function wyslijDoTrenera(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const f = await request.formData();
  if (String(f.get("csrf") ?? "") !== (await csrfFor(request))) return html("Błąd", '<p>Formularz wygasł. <a href="/trener">Spróbuj ponownie</a>.</p>', 400);
  const tresc = text(f.get("tresc"), MAX_DLUGOSC);
  if (!tresc) return trenerStrona(request, env, "Wiadomość jest pusta.");
  if ((await czytajSkrzynke(env)).filter((w) => !w.odpowiedz).length >= 20) return trenerStrona(request, env, "20 wiadomości czeka już na odpowiedź. Poczekaj na trenera.");
  const w = await dodajWiadomosc(env, f.get("rodzaj") === "uwaga" ? "uwaga" : "pytanie", tresc);
  if (env.ANTHROPIC_API_KEY && ctx) ctx.waitUntil(odpowiedzNaZywo(env, w.id, `${w.rodzaj === "uwaga" ? "Uwaga" : "Pytanie"}: ${w.tresc}`));
  return redirect("/trener?wyslano=1");
}

async function regeneracja(env: Env): Promise<Response> {
  const r = await dane(env);
  if (r instanceof Response) return r;
  const { d, w } = r;
  const srSen = mean(d.noce.map((n) => n.senH)), srOc = mean(d.noce.filter((n) => n.ocena != null).map((n) => n.ocena as number));
  const pod = w.hd && w.hd.od != null ? d.hrv.filter((h) => (h.hrv ?? 99) < (w.hd!.od as number)).length : 0;
  const dniProg = w.prog != null ? d.dni.filter((x) => (x.rhr ?? 0) >= (w.prog as number)).length : 0;
  const tresc = `
<section class="card"><div style="display:flex;justify-content:space-between;align-items:flex-end;gap:8px"><div><span class="mono">Sen</span><div class="duzy" style="font-size:44px">${Number.isFinite(srSen) ? liczba(srSen) : "—"}<small>h średnio</small></div></div><span class="sub" style="text-align:right">ocena średnio ${Number.isFinite(srOc) ? Math.round(srOc) : "—"}<br>ostatnia noc ${w.ost ? liczba(w.ost.senH) : "—"} h</span></div>
${bars(d.noce.map((n, i, a) => ({ l: dm(n.data), v: n.senH, bad: n.senH < 6, wyr: i === a.length - 1 && n.senH >= 6, t: `${dm(n.data)}: ${n.senH} h, ocena ${n.ocena ?? "—"}` })), 6, "6 h", (v) => liczba(v), "Godziny snu w ostatnich 14 nocach")}</section>
<section class="card"><div style="display:flex;justify-content:space-between;align-items:flex-end;gap:8px"><div><span class="mono">Tętno spoczynkowe</span><div class="duzy" style="font-size:44px">${w.rd?.rhr ?? "—"}<small>bpm dziś</small></div></div><span class="sub" style="text-align:right">${dniProg} dni z ${w.prog ?? "—"}+<br>${r.u.rhrProg == null ? "próg: Twoja średnia + 5" : "próg z ustawień"}</span></div>
${line(d.dni.map((x) => ({ d: x.data, v: x.rhr })), { prog: w.prog, progL: w.prog != null ? `odpoczynek od ${w.prog}` : "", bad: (v) => w.prog != null && v >= w.prog, aria: "Tętno spoczynkowe w ostatnich 14 dniach", jedn: "bpm" })}</section>
<section class="card"><div style="display:flex;justify-content:space-between;align-items:flex-end;gap:8px"><div><span class="mono">HRV z nocy</span><div class="duzy" style="font-size:44px">${w.hd?.hrv ?? "—"}<small>ms</small></div></div><span class="sub" style="text-align:right">${w.hd && w.hd.od != null ? `baza ${w.hd.od}–${w.hd.do}<br>${pod} noce poniżej` : ""}</span></div>
${line(d.hrv.map((h) => ({ d: h.data, v: h.hrv })), { pas: w.hd && w.hd.od != null && w.hd.do != null ? [w.hd.od, w.hd.do] : null, bad: (v) => !!w.hd && w.hd.od != null && v < w.hd.od, aria: "HRV z nocy w ostatnich 14 dniach", jedn: "ms" })}</section>
<section class="card" style="flex-direction:row;gap:12px"><span class="duzy" style="font-size:26px">!</span><span class="sub">Zasada: RHR ${w.prog ?? "—"}+, sen poniżej 6 h albo ocena snu poniżej 60 oznacza odpoczynek. Dwie słabe noce z rzędu: lżejszy tydzień.</span></section>`;
  return strona(env, "BIEGapka · regeneracja", { nad: "Ostatnie 14 nocy · Garmin", tytul: "Regeneracja", wstecz: "/trening" }, tresc);
}

async function treningi(env: Env): Promise<Response> {
  const r = await dane(env);
  if (r instanceof Response) return r;
  const { d, w } = r;
  const srG = mean(w.tygodnie.map((t) => t.godz)), srM = mean(w.tygodnie.map((t) => t.wGore));
  const lista = d.aktywnosci.slice().sort((a, b) => b.data.localeCompare(a.data)).map((a) => {
    const naz = NAZWY[a.typ] ?? a.typ;
    const gora = a.km ? `${liczba(a.km, 2)} km` : "";
    const opis = [dm(a.data), `${a.czasMin} min`, a.wGore ? `${a.wGore} m w górę` : "", a.srHr ? `śr. HR ${a.srHr}` : ""].filter(Boolean).join(" · ");
    const zle = w.limit && (a.maxHr ?? 0) > w.limit;
    return `<div><div class="co"><b>${esc(naz)}${gora ? ` · ${gora}` : ""}</b><span title="${esc(a.nazwa)}">${esc(opis)}</span></div><span class="hr"${zle ? ' style="color:var(--bad)"' : ""}>${a.maxHr ?? "—"}</span></div>`;
  }).join("");
  const tresc = `
<section class="card">
  <div class="kafle" style="gap:12px"><div><span class="mono">Średnio / tydz.</span><div class="duzy" style="font-size:40px">${liczba(srG)}<small>h</small></div><span class="sub">cel ${w.c.tygGodz} h</span></div><div><span class="mono">W górę / tydz.</span><div class="duzy" style="font-size:40px">${Math.round(srM)}<small>m</small></div><span class="sub">cel ${w.c.tygPrzewM} m</span></div></div>
  ${bars(w.tygodnie.map((t, i) => ({ l: t.etykieta, v: t.godz, wyr: i === 3, t: `${t.etykieta}: ${t.godz} h, ${t.wGore} m w górę, treningów ${t.n}` })), w.c.tygGodz, `cel ${w.c.tygGodz} h`, (v) => `${liczba(v)} h`, "Godziny treningu w ostatnich czterech tygodniach")}
  <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));text-align:center" class="sub">${w.tygodnie.map((t) => `<span>${t.wGore} m</span>`).join("")}</div>
</section>
<section class="card"><div style="display:flex;justify-content:space-between"><span class="mono">Aktywność</span><span class="mono">max HR</span></div><div class="lista">${lista || '<p class="sub">Brak aktywności w 28 dniach.</p>'}</div></section>
${w.limit ? `<p class="sub" style="padding:0 4px">Na czerwono tętno powyżej limitu ${w.limit}.${d.obcieteAkt ? " Pokazane pierwsze 100 aktywności." : ""}</p>` : ""}`;
  return strona(env, "BIEGapka · treningi", { nad: "Ostatnie 28 dni · Garmin", tytul: "Treningi", wstecz: "/trening" }, tresc);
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
  for (let e = Math.ceil(lo / krokE) * krokE; e <= hi; e += krokE) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(e)}" y2="${y(e)}" stroke="var(--line)"/><text x="${m.l - 4}" y="${y(e) + 4}" text-anchor="end">${e}</text>`;
  const krokK = p.km > 60 ? 20 : p.km > 25 ? 10 : 5;
  for (let k = 0; k <= p.km; k += krokK) s += `<text x="${x(k)}" y="${H - 6}" text-anchor="middle">${k} km</text>`;
  const pts = p.pkt.map(([k, e]) => `${x(k).toFixed(1)},${y(e).toFixed(1)}`).join(" ");
  s += `<polygon points="${x(0).toFixed(1)},${y(lo)} ${pts} ${x(p.km).toFixed(1)},${y(lo)}" fill="var(--bg)"/>`;
  s += `<polyline points="${pts}" fill="none" stroke="var(--ink)" stroke-width="1.8"/>`;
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

  const lista = (txt: string, rodzaj: string) => linie(txt).map((it) => `<label style="flex-direction:row;align-items:center;gap:10px"><input type="checkbox" name="p" value="${esc(it)}"${spak.has(it) ? " checked" : ""}>${esc(it)}${rodzaj === "zal" ? ' <span class="sub">(zalecane)</span>' : ""}</label>`).join("");
  const obow = linie(u.obowiazkoweTxt);
  const ileObow = obow.filter((x) => spak.has(x)).length;

  const body = `
<section class="card"><span class="mono">${u.dataStartu ? esc(u.dataStartu.split("-").reverse().join(".")) : ""}${u.godzinaStartu ? ` · start ${esc(u.godzinaStartu)}` : ""}</span>
<div class="sub" style="display:flex;flex-wrap:wrap;gap:6px 16px;font-size:14px"><span><b class="disp" style="font-size:24px;color:var(--ink)">${u.dystansKm}</b> km</span><span><b class="disp" style="font-size:24px;color:var(--ink)">${u.przewyzszenieM}</b> m w górę</span>${u.limitH ? `<span><b class="disp" style="font-size:24px;color:var(--ink)">${liczba(u.limitH, u.limitH % 1 ? 1 : 0)}</b> h limit</span>` : ""}</div>
<nav class="linki">${u.linkStrony ? `<a href="${esc(u.linkStrony)}" rel="noopener noreferrer" target="_blank">Strona biegu ↗</a>` : ""}${u.linkRegulamin ? `<a href="${esc(u.linkRegulamin)}" rel="noopener noreferrer" target="_blank">Regulamin ↗</a>` : ""}<a href="/ustawienia">Ustawienia</a></nav></section>
${zapisano ? '<p class="note">Zapisano listę.</p>' : ""}
<article class="card"><span class="mono">Profil trasy</span>
${profil ? `<p class="sub">Z pliku GPX „${esc(profil.nazwa)}”: ${profil.km} km, ${profil.wGore} m w górę, ${profil.wDol} m w dół, od ${profil.min} do ${profil.max} m n.p.m. Czerwone kropki to punkty z limitem.</p>${profilSvg(profil, meta)}` : '<p class="sub">Brak profilu. Wgraj plik GPX trasy w <a href="/ustawienia">Ustawieniach</a>.</p>'}
</article>
<article class="card"><span class="mono">Punkty i limity</span>
${meta.length ? `<p class="sub">Limit liczony od startu; pod nim godzina zamknięcia punktu i średnie tempo od startu potrzebne, żeby zdążyć. Prognoza i zapas to <b>szacunek</b>: ${tempoBaz != null ? `Twoje średnie tempo z biegów w ostatnich 28 dniach (${tempo(tempoBaz)}/km) × 1,25 na teren, liczone na km-wysiłku (km + metry w górę / 100)` : "brak biegów z Garmina do prognozy"}. Nie uwzględnia zbiegów technicznych, pogody ani postojów.</p>
<div class="tw"><table><thead><tr><th>Punkt</th><th>Limit<br>godzina · tempo</th><th>Prognoza<br>zapas</th></tr></thead><tbody>${wiersze}</tbody></table></div>` : '<p class="sub">Dodaj punkty i limity w <a href="/ustawienia">Ustawieniach</a>.</p>'}
</article>
<form method="post" action="/bieg/lista" class="card">
  <input type="hidden" name="csrf" value="${token}">
  <span class="mono">Wyposażenie</span>
  ${obow.length ? `<p class="sub">Obowiązkowe spakowane: <b class="${ileObow === obow.length ? "ok" : "warn"}">${ileObow} z ${obow.length}</b>. Brak rzeczy obowiązkowej zwykle oznacza karę albo dyskwalifikację.</p>` : '<p class="sub">Dodaj listę w <a href="/ustawienia">Ustawieniach</a>.</p>'}
  ${lista(u.obowiazkoweTxt, "obow")}${lista(u.zalecaneTxt, "zal")}
  ${obow.length || linie(u.zalecaneTxt).length ? '<button type="submit">Zapisz listę</button>' : ""}
</form>`;
  return strona(env, `BIEGapka · ${u.bieg}`, { nad: u.miejsce || "Bieg docelowy", tytul: u.bieg, wstecz: true }, body);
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
  return prostaStrona("BIEGapka", "BIEGapka", `<section class="card"><span class="disp" style="font-weight:600;font-size:26px;line-height:1.1">Panel treningowy z danych Garmina.</span><a href="/logowanie" style="display:block;background:var(--ink);color:var(--cream);padding:14px 16px;text-decoration:none;font-weight:600;text-align:center">Zaloguj się</a></section>`);
}

/** Obsługuje ścieżki strony www. Zwraca null dla innych ścieżek. */
export async function webHandler(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  const m = request.method;
  if (pathname === "/logowanie" && (m === "GET" || m === "POST")) return login(request, env);
  if (pathname === "/wyloguj" && m === "GET") return logout(request, env);
  if (pathname === "/api/tarcza" && m === "GET") return apiTarcza(request, env, ctx);
  if (!["/panel", "/trening", "/dzis", "/trener", "/regeneracja", "/treningi", "/waga", "/zdrowko", "/tlo", "/ustawienia", "/ustawienia/gpx", "/ustawienia/zdjecie", "/bieg", "/bieg/lista", "/ustawienia/zegarek", "/trening/plan", "/forma", "/forma/licz", "/dziennik", "/start"].includes(pathname)) return null;
  if (pathname === "/start") return start();
  if (!(await sessionLogin(request, env))) return redirect("/start");
  if (pathname === "/panel" && m === "GET") return panel(env, ctx);
  if (pathname === "/trening" && m === "GET") return treningStrona(request, env, ctx);
  if (pathname === "/trening/plan" && m === "POST") return ulozPlanTeraz(request, env);
  if (pathname === "/regeneracja" && m === "GET") return regeneracja(env);
  if (pathname === "/dzis" && m === "GET") return dzisStrona(env, ctx);
  if (pathname === "/trener" && m === "GET") return trenerStrona(request, env, new URL(request.url).searchParams.get("wyslano") ? (env.ANTHROPIC_API_KEY ? "Wysłano. Trener pisze odpowiedź, strona odświeży się sama." : "Wysłano. Trener sprawdza skrzynkę ok. 12:30 i 20:30.") : "");
  if (pathname === "/trener" && m === "POST") return wyslijDoTrenera(request, env, ctx);
  if (pathname === "/treningi" && m === "GET") return treningi(env);
  if (pathname === "/dziennik" && m === "GET") return dziennikStrona(request, env);
  if (pathname === "/dziennik" && m === "POST") return zapiszDziennik(request, env);
  if (pathname === "/forma" && m === "GET") return formaStrona(request, env);
  if (pathname === "/forma/licz" && (m === "GET" || m === "POST")) return formaLicz(request, env);
  if (pathname === "/waga" && m === "GET") return wagaStrona(request, env);
  if (pathname === "/zdrowko" && m === "GET") return zdrowkoStrona(request, env);
  if (pathname === "/zdrowko" && m === "POST") return zapiszZdrowko(request, env);
  if (pathname === "/waga" && m === "POST") return zapiszWage(request, env);
  if (pathname === "/tlo" && m === "GET") return tlo(env);
  if (pathname === "/ustawienia/zdjecie" && m === "POST") return saveZdjecie(request, env);
  if (pathname === "/ustawienia" && m === "GET") return settingsPage(request, env);
  if (pathname === "/ustawienia" && m === "POST") return saveSettings(request, env);
  if (pathname === "/ustawienia/gpx" && m === "POST") return saveGpx(request, env);
  if (pathname === "/ustawienia/zegarek" && m === "POST") return zapiszZegarek(request, env);
  if (pathname === "/bieg" && m === "GET") return biegPage(request, env);
  if (pathname === "/bieg/lista" && m === "POST") return savePacking(request, env);
  return new Response("Not found", { status: 404 });
}
