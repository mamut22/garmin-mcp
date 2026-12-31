import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { authHandler } from "./auth";
import type { Env } from "./env";
import { publicOrigin } from "./env";
import { mcpHandler } from "./mcp";
import { formaKrok, generujPlanTygodnia } from "./web";

// The provider advertises the Worker's own address in its OAuth metadata. That address is the one
// the request came in on (or PUBLIC_URL, if set), so one provider is built per address and reused.
// A Worker only receives requests for its own routes, so this is a short, fixed list.
const providers = new Map<string, OAuthProvider<Env>>();

function getProvider(origin: string): OAuthProvider<Env> {
  let provider = providers.get(origin);
  if (!provider) {
    // /mcp requires a valid OAuth access token; everything else (login pages, OAuth endpoints) is public.
    provider = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: mcpHandler as never,
      defaultHandler: authHandler as never,
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/token",
      clientRegistrationEndpoint: "/register",
      accessTokenTTL: 60 * 60,
      resourceMetadata: {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        resource_name: "Garmin MCP",
      },
    });
    providers.set(origin, provider);
  }
  return provider;
}

/**
 * Darmowy Cloudflare KV: 1000 zapisów na dobę. Po przekroczeniu zapis rzuca błąd i padała cała strona.
 * Przy przeglądaniu (GET) i w tle zapis ponad limit tylko się pomija: strona działa, a pamięć podręczna
 * (np. token Garmina) po prostu się nie odświeży. Przy wysyłaniu formularzy (POST) błąd zostaje widoczny.
 */
function odpornyKV(env: Env): Env {
  const kv = env.OAUTH_KV;
  const pomin = (e: unknown) => {
    if (/limit exceeded/i.test(String((e as Error)?.message ?? e))) { console.warn("KV: limit zapisów, pomijam", String(e)); return; }
    throw e;
  };
  const owiniety = new Proxy(kv, {
    get(t, p) {
      if (p === "put" || p === "delete") return (...a: unknown[]) => (t[p] as (...x: unknown[]) => Promise<void>).apply(t, a).catch(pomin);
      const v = Reflect.get(t, p);
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  return { ...env, OAUTH_KV: owiniety };
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const e = request.method === "GET" || request.method === "HEAD" ? odpornyKV(env) : env;
    return getProvider(publicOrigin(request, e)).fetch(request, e, ctx);
  },
  // Poniedziałek rano: trener układa plan na nowy tydzień (wymaga klucza Claude API).
  // Co 15 minut: jeden bieg indeksu formy liczony w tle (najwyżej 96 na dobę).
  scheduled(event: ScheduledController, rawEnv: Env, ctx: ExecutionContext): void {
    const env = odpornyKV(rawEnv);
    if (event.cron === "5 3 * * 1") ctx.waitUntil(generujPlanTygodnia(env, true).then(() => undefined));
    else ctx.waitUntil(formaKrok(env).catch((e) => console.error("forma w tle", e)));
  },
} satisfies ExportedHandler<Env>;
