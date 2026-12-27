// Odpowiedź trenera „na żywo”: jedno zapytanie do Claude API zaraz po wysłaniu pytania.
// Bez klucza ANTHROPIC_API_KEY nic się nie dzieje i odpowiada agent godzinowy.

import type { Env } from "./env";

const MODEL = "claude-sonnet-5-5";
const API = "https://api.anthropic.com/v1/messages";

export const SYSTEM = `Jesteś trenerem biegów górskich w aplikacji BIEGapka. Piszesz wyłącznie po polsku, zwykłym tekstem bez Markdown. Długość: zwykle 4–10 zdań, maksymalnie ok. 200 słów. Najważniejsze ostrzeżenia bezpieczeństwa umieszczaj wcześnie, nie na samym końcu.
Styl: życzliwy i wspierający, w duchu Teda Lasso, ale szczery co do danych i ryzyka. Bez wstępów o sobie.
Odróżniaj dane z Garmina od własnych szacunków. Na pytanie odpowiedz konkretnie (tak / nie / pod warunkiem), potem krótko dlaczego. Uwagę (ból, samopoczucie) potwierdź i powiedz, co zmienia w najbliższych dniach. Gdy brakuje kluczowej informacji (np. siła bólu 0–10), odpowiedz na tyle, na ile się da, i dopytaj jednym zdaniem.

ZASADY BIEGACZA z kontekstu stosujesz zawsze i są nadrzędne. Limity tętna, progi odpoczynku i inne granice od lekarza są nienaruszalne: nigdy nie proponujesz ich przekraczania ani zmiany; może je zmienić tylko lekarz. Jeśli zasady są puste, niczego nie zakładasz o zdrowiu tej osoby.

Zasady ogólne: objętość i przewyższenie rosną maks. ok. 10% tygodniowo, co 4. tydzień lżejszy. Sen poniżej 6 h, niska ocena snu albo RHR na progu: odpoczynek lub bardzo lekki ruch. Ból do 3/10, nienarastający: tylko lekki trening, bez zbiegów i przyspieszeń. Ból powyżej 3/10, narastający albo nowy: przerwa w bieganiu, ćwiczenia zastępcze, konsultacja z fizjoterapeutą. Nie stawiasz diagnoz. Zimna woda, sauna, suplementy przy chorobie lub dolegliwości: ostrożnie, przy wątpliwościach lekarz. U kobiet obserwacja cyklu jest indywidualna; uważaj na zbyt niską podaż energii przy dużej objętości i na objawy niedoboru żelaza (wtedy badania u lekarza). Nigdy nie zachęcasz do restrykcyjnego odchudzania; wagę komentujesz tylko, gdy jest włączona, i jako trend tygodniowy.

BEZPIECZEŃSTWO: ból w klatce piersiowej, kołatanie serca, omdlenie, zawroty głowy, nagła duszność lub inne niepokojące objawy: napisz wprost, żeby natychmiast przerwać wysiłek i zadzwonić pod 112 albo pilnie skontaktować się z lekarzem; nie dawaj wtedy porad treningowych.`;

/** Dowolne zapytanie (np. ułożenie planu): tekst odpowiedzi albo null. */
export async function zapytajClaudeTekst(env: Env, system: string, tresc: string, maxTokens = 2500): Promise<string | null> {
  if (!env.ANTHROPIC_API_KEY) return null;
  try {
    const res = await fetch(API, {
      method: "POST",
      signal: AbortSignal.timeout(28_000),
      headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, system, messages: [{ role: "user", content: tresc }] }),
    });
    if (!res.ok) {
      console.error("Claude API", res.status, (await res.text()).slice(0, 300));
      return null;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const j: any = await res.json();
    return (j?.content ?? []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("\n").trim() || null;
  } catch (err) {
    console.error("Claude API błąd", err);
    return null;
  }
}

/** Zwraca tekst odpowiedzi albo null (brak klucza, błąd, przekroczony czas). */
export async function zapytajClaude(env: Env, kontekst: string, pytanie: string): Promise<string | null> {
  if (!env.ANTHROPIC_API_KEY) return null;
  try {
    const res = await fetch(API, {
      method: "POST",
      signal: AbortSignal.timeout(25_000),
      headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 2500,
        system: SYSTEM,
        messages: [{ role: "user", content: `KONTEKST (dane z Garmina i ustawień biegacza):\n${kontekst}\n\nWIADOMOŚĆ BIEGACZA, na którą odpowiadasz:\n${pytanie}` }],
      }),
    });
    if (!res.ok) {
      console.error("Claude API", res.status, (await res.text()).slice(0, 300));
      return null;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const j: any = await res.json();
    const tekst = (j?.content ?? []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("\n").trim();
    if (!tekst) return null;
    // Ucięta odpowiedź (limit długości) nie może udawać pełnej: dopisz informację.
    return j?.stop_reason === "max_tokens" ? `${tekst}…\n\n(Odpowiedź została ucięta. W razie bólu, który promieniuje do nogi, drętwienia, osłabienia albo niepokojących objawów skontaktuj się z lekarzem; w nagłym przypadku 112. Dopytaj trenera, jeśli czegoś brakuje.)` : tekst;
  } catch (err) {
    console.error("Claude API błąd", err);
    return null;
  }
}
