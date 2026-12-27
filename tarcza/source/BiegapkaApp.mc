// Tarcza BIEGapki: aplikacja i obsługa danych pobranych w tle.
// Podpis: stały klucz z sekretu DEVELOPER_KEY_B64 (kod parowania nie zmienia się przy aktualizacjach).

import Toybox.Application;
import Toybox.Background;
import Toybox.Lang;
import Toybox.System;
import Toybox.Time;
import Toybox.WatchUi;

// Adres BIEGapki. Inny serwer (np. Karolci) = podmiana tej linijki przy budowaniu.
(:background)
module Stale {
    const URL = "https://biegapka.mamut22.workers.dev/api/tarcza";
}

// Kod zegarka do parowania: stały dla tego zegarka i tej tarczy.
(:background)
function kodZegarka() {
    var id = System.getDeviceSettings().uniqueIdentifier;
    if (id == null) {
        return "BRAKKODU";
    }
    var s = id.toString();
    if (s.length() > 10) {
        s = s.substring(0, 10);
    }
    return s.toUpper();
}

(:background)
class BiegapkaApp extends Application.AppBase {

    function initialize() {
        AppBase.initialize();
    }

    function onStart(state) {
    }

    function onStop(state) {
    }

    function getInitialView() {
        zaplanujPobieranie(300);
        return [new BiegapkaView()];
    }

    function getServiceDelegate() {
        return [new BiegapkaService()];
    }

    // Wynik pobrania w tle trafia tutaj (już na pierwszym planie).
    function onBackgroundData(dane) {
        var s = null;
        if (dane instanceof Dictionary) {
            s = dane["s"];
        }
        if ("ok".equals(s) || "czeka".equals(s) || "zly_kod".equals(s) || "brak_ustawien".equals(s)) {
            Application.Storage.setValue("dane", dane);
            Application.Storage.setValue("czas", Time.now().value());
            Application.Storage.setValue("blad", null);
        } else {
            // Chwilowy błąd sieci lub Garmina: zostają ostatnie dobre dane.
            Application.Storage.setValue("blad", Time.now().value());
        }
        zaplanujPobieranie("ok".equals(s) ? 900 : 300);
        WatchUi.requestUpdate();
    }

    function zaplanujPobieranie(sekundy) {
        if (Toybox.System has :ServiceDelegate) {
            Background.registerForTemporalEvent(new Time.Duration(sekundy));
        }
    }
}
