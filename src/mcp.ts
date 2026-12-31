import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import type { Env, Props } from "./env";
import { allowedLogin } from "./env";
import { garminGet, GarminError, type Query } from "./garmin";
import { chunkRange, daySpan, MAX_CHUNK_DAYS, MAX_RANGE_DAYS, mergeChunks } from "./ranges";
import { czytajSkrzynke, odpowiedz } from "./trener";
import { wszystkiePomiary } from "./waga";
import * as Z from "./zdrowko";
import { PLAN_KEY } from "./plan";
import * as F from "./forma";
import * as O from "./odcinki";
import * as D from "./dziennik";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const range = {
  startDate: date.describe(`First day, inclusive (YYYY-MM-DD). Ranges up to ${MAX_RANGE_DAYS} days are fine.`),
  endDate: date.describe("Last day, inclusive (YYYY-MM-DD)"),
};
const day = { date: date.describe("Calendar day (YYYY-MM-DD)") };

const MAX_CHARS = 200_000;

// Fields Garmin returns that Claude doesn't need and that identify you or where you live:
// owner name/ID/photo URLs on activities, and GPS start/end points (often your front door).
const DROP_KEY = /^(owner|userProfilePk$|userProfilePK$|userId$)|(Latitude|Longitude)$|^(polyline|geoPolylineDTO)$/i;

export function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (!DROP_KEY.test(k)) out[k] = scrub(v);
    return out;
  }
  return value;
}

function result(data: unknown) {
  let text = JSON.stringify(scrub(data), null, 1) ?? "null";
  if (text.length > MAX_CHARS) text = text.slice(0, MAX_CHARS) + "\n…[truncated: ask for a shorter range]";
  return { content: [{ type: "text" as const, text }] };
}

function failure(err: unknown) {
  const message = err instanceof GarminError ? err.message : `Unexpected error: ${(err as Error)?.message ?? err}`;
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

type Shape = Record<string, z.ZodType>;

function buildServer(env: Env): McpServer {
  const server = new McpServer({ name: "garmin-mcp", version: "0.1.0" });

  const tool = <S extends Shape>(
    name: string,
    description: string,
    inputSchema: S,
    call: (args: z.infer<z.ZodObject<S>>) => [string, Query?],
  ) => {
    server.registerTool(
      name,
      { description, inputSchema, annotations: { readOnlyHint: true, openWorldHint: true } },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (async (args: any) => {
        try {
          if (inputSchema !== (range as unknown)) {
            const [path, query] = call(args);
            return result(await garminGet(env, path, query));
          }
          // Date-range tool: Garmin allows at most 28 days per request, so split longer ranges.
          const span = daySpan(args.startDate, args.endDate);
          if (!(span >= 1)) throw new GarminError(400, "endDate must be on or after startDate.");
          if (span > MAX_RANGE_DAYS) throw new GarminError(400, `Ask for at most ${MAX_RANGE_DAYS} days at a time.`);
          const parts: unknown[] = [];
          for (const [startDate, endDate] of chunkRange(args.startDate, args.endDate, MAX_CHUNK_DAYS)) {
            const [path, query] = call({ ...args, startDate, endDate });
            parts.push(await garminGet(env, path, query));
          }
          return result(mergeChunks(parts));
        } catch (err) {
          return failure(err);
        }
      }) as never,
    );
  };

  tool("get_daily_summaries", "Daily summary per day: steps, calories, distance, intensity minutes, resting heart rate, stress, Body Battery.", range,
    (a) => ["/usersummary-service/v2/dailysummaries", { startDate: a.startDate, endDate: a.endDate }]);

  tool("get_daily_steps", "Total steps and step goal per day.", range,
    (a) => [`/usersummary-service/stats/steps/daily/${a.startDate}/${a.endDate}`]);

  tool("get_daily_stress", "Average and max stress per day.", range,
    (a) => [`/usersummary-service/stats/stress/daily/${a.startDate}/${a.endDate}`]);

  tool("get_sleep_summaries", "Sleep summary per night (matched to the day you woke up): duration, stages, score.", range,
    (a) => ["/sleep-service/sleep/dailySleepSummariesByDate", { startDate: a.startDate, endDate: a.endDate }]);

  tool("get_sleep_detail", "Detailed sleep for one night, including stage timeline, HR, SpO2 and respiration when available.", day,
    (a) => ["/sleep-service/sleep/dailySleep", { date: a.date }]);

  tool("get_daily_heart_rate", "Heart rate through one day, plus resting, min and max HR. Large: ask for one day at a time.", day,
    (a) => ["/wellness-service/wellness/dailyHeartRate", { date: a.date }]);

  tool("get_hrv_summaries", "Overnight heart rate variability (HRV) summary per day, with baseline and status.", range,
    (a) => [`/hrv-service/hrv/daily/${a.startDate}/${a.endDate}`]);

  tool("get_body_battery", "Body Battery per day: charged, drained, highest and lowest.", range,
    (a) => ["/wellness-service/wellness/bodyBattery/reports/daily", { startDate: a.startDate, endDate: a.endDate }]);

  tool("get_spo2", "Blood oxygen (SpO2) for one day.", day,
    (a) => [`/wellness-service/wellness/daily/spo2acclimation/${a.date}`]);

  tool("get_weight", "Weight and body-composition measurements in a date range.", range,
    (a) => [`/weight-service/weight/range/${a.startDate}/${a.endDate}`]);

  tool("get_vo2_max", "VO2 Max estimates per day.", range,
    (a) => [`/metrics-service/metrics/maxmet/daily/${a.startDate}/${a.endDate}`]);

  tool("get_fitness_age", "Fitness age on a given day.", day,
    (a) => [`/fitnessage-service/fitnessage/v2/${a.date}`]);

  tool("get_hydration", "Hydration log per day.", range,
    (a) => [`/usersummary-service/stats/hydration/daily/${a.startDate}/${a.endDate}`]);

  tool(
    "search_activities",
    "List recorded activities (walks, strength training, swims…) newest first, optionally filtered by date and parent activity type.",
    {
      startDate: date.optional().describe("First day, inclusive (YYYY-MM-DD)"),
      endDate: date.optional().describe("Last day, inclusive (YYYY-MM-DD)"),
      activityType: z.string().optional().describe("Parent activity type key, e.g. walking, fitness_equipment. See list_activity_types."),
      start: z.number().int().min(0).default(0).describe("Offset for paging"),
      limit: z.number().int().min(1).max(100).default(20),
    },
    (a) => ["/activitylist-service/activities/search/activities", { startDate: a.startDate, endDate: a.endDate, activityType: a.activityType, start: a.start, limit: a.limit }],
  );

  tool("get_activity", "Full details for one activity by ID (from search_activities).", { activityId: z.union([z.number().int(), z.string().regex(/^\d+$/)]) },
    (a) => [`/activity-service/activity/${a.activityId}`]);

  tool("get_activity_workouts", "Sets and reps logged for a strength workout activity.", { activityId: z.union([z.number().int(), z.string().regex(/^\d+$/)]) },
    (a) => [`/activity-service/activity/${a.activityId}/workouts`]);

  tool("list_activity_types", "Activity type keys and their parents, for filtering search_activities.", {},
    () => ["/activity-service/activity/activityTypes/simple"]);

  tool("get_heart_rate_zones", "Your heart rate zones as configured in Garmin Connect.", {},
    () => ["/biometric-service/heartRateZones/v2"]);

  tool("get_profile_settings", "Profile settings: units, time zone, height, weight, etc.", {},
    () => ["/userprofile-service/userprofile/settings"]);

  // Skrzynka trenera BIEGapki (pytania i uwagi ze strony www).
  server.registerTool(
    "get_trener_wiadomosci",
    {
      description: "BIEGapka: pytania i uwagi do trenera wpisane na stronie www, z odpowiedziami (jeśli są), ustawienia biegacza (bieg docelowy, data, limit tętna, progi), jego osobiste zasady dla trenera (ustawienia.zasady) waga z 90 dni (Garmin i wpisy ręczne), jeśli biegacz włączył wagę, oraz Zdrówko (dzisiejsze suplementy: wzięte czy nie, harmonogram i pomiary ciśnienia z 14 dni, średnia z 30 dni), jeśli biegacz je włączył, oraz planTygodnia (plan ułożony w BIEGapce przez trenera, przeliczany po każdej aktywności). Wiadomości bez pola odpowiedz czekają na odpowiedź.",
      inputSchema: { tylkoBezOdpowiedzi: z.boolean().default(false).describe("true = tylko wiadomości bez odpowiedzi") },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (async (args: { tylkoBezOdpowiedzi?: boolean }) => {
      const lista = await czytajSkrzynke(env);
      const ustawienia = await env.OAUTH_KV.get<{ wagaPokaz?: boolean; strefa?: string } & Z.UstZdrowka>("biegapka:ustawienia", "json");
      const wiadomosci = args.tylkoBezOdpowiedzi ? lista.filter((w) => !w.odpowiedz) : lista;
      let waga: unknown = "wyłączona przez biegacza: nie komentuj wagi";
      if (ustawienia?.wagaPokaz) {
        const dzis = new Intl.DateTimeFormat("en-CA", { timeZone: ustawienia.strefa || "Europe/Warsaw" }).format(new Date());
        const od = new Date(Date.parse(`${dzis}T12:00:00Z`) - 89 * 864e5).toISOString().slice(0, 10);
        waga = await wszystkiePomiary(env, od, dzis);
      }
      let zdrowko: unknown = "wyłączone przez biegacza";
      if (ustawienia?.zdrowkoPokaz) {
        const dz = new Intl.DateTimeFormat("en-CA", { timeZone: ustawienia.strefa || "Europe/Warsaw" }).format(new Date());
        const minus = (n: number) => new Date(Date.parse(`${dz}T12:00:00Z`) - n * 864e5).toISOString().slice(0, 10);
        zdrowko = Z.podsumowanie(await Z.czytaj(env), ustawienia, dz, null, minus(13), minus(29));
      }
      const plan = await env.OAUTH_KV.get(PLAN_KEY, "json");
      return { content: [{ type: "text" as const, text: JSON.stringify({ ustawienia, waga, zdrowko, planTygodnia: plan, wiadomosci }, null, 1) }] };
    }) as never,
  );
  server.registerTool(
    "get_forma",
    {
      description: "BIEGapka: własny indeks formy (trend na szosie, trend w terenie, podejścia w metrach na godzinę przy stałym tętnie). Szacunek w punktach, nie VO2max: porównuj tylko zmiany tego samego biegacza.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (async () => {
      const ust = await env.OAUTH_KV.get<{ formaPokaz?: boolean }>("biegapka:ustawienia", "json");
      const zm = Object.values(await F.czytajZmeczenie(env)).sort((a, b) => a.d.localeCompare(b.d)).slice(-8)
        .map((z) => ({ data: z.d, km: z.km, minut: z.min, teren: !!z.tr, indeksGodzinami: z.x, podejsciaGodzinami: z.g, zmianaPo2hProc: F.odpornosc(z) }));
      const odZb = await O.czytajPrzejscia(env);
      const odcinki = Object.fromEntries(Object.entries(odZb.p).map(([n, l]) => [n, l.slice(-10).map((x) => ({ data: x.d, czasS: x.t, km: x.km, przewyzszenieM: x.g, tetnoSr: x.hr, tetnoMaks: x.hm, sekundPonadLimit: x.pl, czasPrzyTetnieOdniesieniaS: x.tn }))]));
      const dane = ust?.formaPokaz ? { staleOdcinki: { opis: "Przejścia stałych odcinków (jak segmenty Stravy). Na podbiegach czas przeliczony na tętno odniesienia (63% rezerwy) pokazuje formę.", odcinki }, ...F.podsumowanieFormy(await F.czytajWyniki(env), await F.czytajCfg(env), await D.czytaj(env)), odpornoscNaZmeczenie: { opis: "Biegi od 2,5 h: indeks i podejścia (m/h) w kolejnych godzinach; zmiana po 2 h względem pierwszych 2 h w %. Bliżej zera = lepiej.", biegi: zm } } : "wyłączony przez biegacza";
      return { content: [{ type: "text" as const, text: JSON.stringify(dane, null, 1) }] };
    }) as never,
  );
  server.registerTool(
    "odpowiedz_trenera",
    {
      description: "BIEGapka: zapisuje odpowiedź trenera na pytanie lub uwagę o podanym id. Odpowiedź pojawi się na stronie www biegacza. Zwykły tekst po polsku, bez Markdown.",
      inputSchema: {
        id: z.string().regex(/^[0-9a-f]{12}$/).describe("id wiadomości z get_trener_wiadomosci"),
        odpowiedz: z.string().min(1).max(6000).describe("treść odpowiedzi"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (async (args: { id: string; odpowiedz: string }) => {
      const ok = await odpowiedz(env, args.id, args.odpowiedz);
      return { content: [{ type: "text" as const, text: ok ? "Zapisano odpowiedź." : "Nie ma wiadomości o tym id." }], isError: !ok };
    }) as never,
  );

  return server;
}

/** Stateless MCP over Streamable HTTP. Reached only after the OAuth provider has validated the token. */
export const mcpHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext & { props?: Props }): Promise<Response> {
    if (!ctx.props?.login || ctx.props.login.toLowerCase() !== allowedLogin(env)) {
      return new Response("Forbidden", { status: 403 });
    }
    const server = buildServer(env);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(request);
  },
};
