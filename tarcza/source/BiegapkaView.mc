// Wygląd tarczy: pierścień gotowości, odliczanie do startu, decyzja na dziś,
// godzina, tętno, lek, kroki i zielony profil trasy z punktami odżywczymi.

import Toybox.Activity;
import Toybox.ActivityMonitor;
import Toybox.Application;
import Toybox.Graphics;
import Toybox.Lang;
import Toybox.System;
import Toybox.Time;
import Toybox.Time.Gregorian;
import Toybox.WatchUi;

class BiegapkaView extends WatchUi.WatchFace {

    // Kolory dobrane do ekranu MIP (64 kolory).
    const TLO = 0x005500;
    const PROFIL = 0x00AA55;
    const ZOLTY = 0xFFAA00;
    const CZERWONY = 0xFF5500;
    const ZIELONY = 0x55FF55;
    const BIALY = 0xFFFFFF;
    const SZARY = 0xAAAAAA;
    const CZARNY = 0x000000;

    var dniTyg;

    function initialize() {
        WatchFace.initialize();
        dniTyg = ["ND", "PN", "WT", "SR", "CZ", "PT", "SB"];
    }

    function onUpdate(dc) {
        var w = dc.getWidth();
        var h = dc.getHeight();
        var cx = w / 2;
        var cy = h / 2;

        dc.setColor(TLO, TLO);
        dc.clear();

        var surowe = Application.Storage.getValue("dane");
        var dane = null;
        if (surowe instanceof Dictionary) {
            dane = surowe;
        }
        var ok = dane != null && "ok".equals(dane["s"]);

        var teraz = System.getClockTime();
        var info = Gregorian.info(Time.now(), Time.FORMAT_SHORT);

        if (ok) {
            rysujProfil(dc, w, h, dane);
            rysujPierscien(dc, cx, cy, liczba(dane, "got"));
        } else {
            dc.setPenWidth(6);
            dc.setColor(CZARNY, Graphics.COLOR_TRANSPARENT);
            dc.drawCircle(cx, cy, cx - 4);
        }

        // 1. Bieg i odliczanie
        var gora = "BIEGAPKA";
        if (ok) {
            var dni = liczba(dane, "dni");
            var nazwa = krotkaNazwa(dane["bieg"]);
            if (dni != null && dni == 0) {
                gora = "DZIEN ZAWODOW!";
            } else if (dni != null && dni > 0) {
                gora = nazwa + " - " + dni + " DNI";
            } else {
                gora = nazwa;
            }
        }
        dc.setColor(ZOLTY, Graphics.COLOR_TRANSPARENT);
        dc.drawText(cx, (h * 0.15).toNumber(), Graphics.FONT_XTINY, gora, Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);

        // 2. Decyzja na dziś albo parowanie
        var yDec = (h * 0.255).toNumber();
        if (ok) {
            // Zadanie na dziś: "do" = do zrobienia (np. BIEG 10 KM), "zrob" = zrobione, "odp" = odpoczynek
            var stan = "do";
            var tekst = "TRENING";
            var zad = dane["zad"];
            if (zad instanceof Dictionary && zad["t"] instanceof String) {
                stan = zad["s"] instanceof String ? zad["s"] : "do";
                tekst = zad["t"];
            } else if ("O".equals(dane["dec"])) {
                stan = "odp";
                tekst = "ODPOCZYNEK";
            }
            var kolor = daneStare() ? SZARY : ("odp".equals(stan) ? CZERWONY : ZIELONY);
            var szer = dc.getTextWidthInPixels(tekst, Graphics.FONT_TINY);
            var xZnak = cx - szer / 2 - 10;
            dc.setColor(kolor, Graphics.COLOR_TRANSPARENT);
            if ("zrob".equals(stan)) {
                // ptaszek: trening już zrobiony
                dc.setPenWidth(3);
                dc.drawLine(xZnak - 5, yDec, xZnak - 1, yDec + 4);
                dc.drawLine(xZnak - 1, yDec + 4, xZnak + 6, yDec - 5);
            } else {
                dc.fillRectangle(xZnak - 4, yDec - 4, 8, 8);
            }
            dc.drawText(cx + 6, yDec, Graphics.FONT_TINY, tekst, Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
        } else {
            dc.setColor(BIALY, Graphics.COLOR_TRANSPARENT);
            dc.drawText(cx, yDec, Graphics.FONT_TINY, "KOD " + kodZegarka(), Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
        }

        // 3. Godzina
        // Zawsze format 24-godzinny (18:22, nie 06:22), niezależnie od ustawień zegarka.
        var czas = teraz.hour.format("%02d") + ":" + teraz.min.format("%02d");
        dc.setColor(BIALY, Graphics.COLOR_TRANSPARENT);
        dc.drawText(cx, (h * 0.455).toNumber(), Graphics.FONT_NUMBER_HOT, czas, Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);

        // 4. Data, bateria i lek
        var bateria = System.getSystemStats().battery.toNumber();
        var dzien = dniTyg[(info.day_of_week - 1) % 7];
        var data = dzien + " " + info.day.format("%02d") + "." + (info.month as Number).format("%02d") + "  " + bateria + "%";
        // lek w tej samej linii, w swoim kolorze (czerwony, gdy pora minęła)
        var yData = (h * 0.635).toNumber();
        var lek = ok ? stanLeku(dane, info, teraz) : null;
        var szerD = dc.getTextWidthInPixels(data, Graphics.FONT_XTINY);
        var szerL = lek == null ? 0 : dc.getTextWidthInPixels(lek[0], Graphics.FONT_XTINY) + 12;
        var x0 = cx - (szerD + szerL) / 2;
        dc.setColor(SZARY, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x0, yData, Graphics.FONT_XTINY, data, Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER);
        if (lek != null) {
            dc.setColor(lek[1], Graphics.COLOR_TRANSPARENT);
            dc.drawText(x0 + szerD + 12, yData, Graphics.FONT_XTINY, lek[0], Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER);
        }

        // 5. Tętno, lek, kroki (albo wskazówka parowania)
        var yRz = (h * 0.715).toNumber();
        if (ok) {
            var font = Graphics.FONT_TINY;
            // tętno: czerwone serce + wartość
            var xHr = (w * 0.22).toNumber();
            var hr = tetno();
            rysujSerce(dc, xHr + 6, yRz);
            dc.setColor(BIALY, Graphics.COLOR_TRANSPARENT);
            dc.drawText(xHr + 15, yRz, font, hr == null ? "--" : hr.toString(), Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER);


            // kroki: ślady stóp + liczba
            var xKr = (w * 0.78).toNumber();
            var tekstKr = kroki();
            var szerKr = dc.getTextWidthInPixels(tekstKr, font);
            rysujSlady(dc, xKr - szerKr - 9, yRz);
            dc.setColor(BIALY, Graphics.COLOR_TRANSPARENT);
            dc.drawText(xKr, yRz, font, tekstKr, Graphics.TEXT_JUSTIFY_RIGHT | Graphics.TEXT_JUSTIFY_VCENTER);
        } else {
            var opis = "POLACZ W USTAWIENIACH";
            if (dane != null && "brak_ustawien".equals(dane["s"])) {
                opis = "UZUPELNIJ USTAWIENIA";
            } else if (dane == null) {
                opis = "LACZENIE... DO 5 MIN";
            }
            dc.setColor(SZARY, Graphics.COLOR_TRANSPARENT);
            dc.drawText(cx, yRz, Graphics.FONT_XTINY, opis, Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
        }
    }

    // Ikona serca (tętno).
    function rysujSerce(dc, x, y) {
        dc.setColor(CZERWONY, Graphics.COLOR_TRANSPARENT);
        dc.fillCircle(x - 3, y - 2, 3);
        dc.fillCircle(x + 3, y - 2, 3);
        dc.fillPolygon([[x - 6, y - 1], [x + 6, y - 1], [x, y + 6]]);
    }

    // Ikona śladów stóp (kroki).
    function rysujSlady(dc, x, y) {
        dc.setColor(BIALY, Graphics.COLOR_TRANSPARENT);
        dc.fillEllipse(x - 3, y - 2, 2, 4);
        dc.fillEllipse(x + 3, y + 2, 2, 4);
    }

    // Pierścień gotowości do startu wokół tarczy (0–100%).
    function rysujPierscien(dc, cx, cy, got) {
        var r = cx - 4;
        dc.setPenWidth(6);
        dc.setColor(CZARNY, Graphics.COLOR_TRANSPARENT);
        dc.drawCircle(cx, cy, r);
        if (got == null || got <= 0) {
            return;
        }
        dc.setColor(ZOLTY, Graphics.COLOR_TRANSPARENT);
        if (got >= 100) {
            dc.drawCircle(cx, cy, r);
            return;
        }
        var koniec = 90 - (got * 360) / 100;
        if (koniec < 0) {
            koniec = koniec + 360;
        }
        dc.drawArc(cx, cy, r, Graphics.ARC_CLOCKWISE, 90, koniec);
    }

    // Zielony profil trasy w dolnej części tarczy i żółte punkty odżywcze.
    function rysujProfil(dc, w, h, dane) {
        var prof = dane["prof"];
        if (!(prof instanceof Array) || prof.size() < 2) {
            return;
        }
        var n = prof.size();
        var yDol = h * 0.97;
        var yGora = h * 0.77;
        var pts = [];
        for (var i = 0; i < n; i++) {
            var x = (w * i) / (n - 1);
            var y = yDol - (prof[i] * (yDol - yGora)) / 99;
            pts.add([x.toNumber(), y.toNumber()]);
        }
        pts.add([w, h]);
        pts.add([0, h]);
        dc.setColor(PROFIL, Graphics.COLOR_TRANSPARENT);
        dc.fillPolygon(pts);

        var pkt = dane["pkt"];
        if (pkt instanceof Array) {
            dc.setColor(ZOLTY, Graphics.COLOR_TRANSPARENT);
            for (var j = 0; j < pkt.size(); j++) {
                var p = pkt[j];
                var idx = ((p * (n - 1)) / 100.0 + 0.5).toNumber();
                if (idx < 0) { idx = 0; }
                if (idx > n - 1) { idx = n - 1; }
                var xp = ((w * p) / 100.0).toNumber();
                var yp = (yDol - (prof[idx] * (yDol - yGora)) / 99).toNumber();
                dc.fillCircle(xp, yp, 3);
            }
        }
    }

    // Lek: najbliższa nieodhaczona dawka. Czerwony, gdy pora już minęła.
    function stanLeku(dane, info, teraz) {
        var leki = dane["leki"];
        if (!(leki instanceof Array) || leki.size() == 0) {
            return null;
        }
        var dzis = info.year.format("%04d") + "-" + (info.month as Number).format("%02d") + "-" + info.day.format("%02d");
        if (!dzis.equals(dane["d"])) {
            return ["LEK --", SZARY];
        }
        var min = teraz.hour * 60 + teraz.min;
        var nastepny = null;
        for (var i = 0; i < leki.size(); i++) {
            var l = leki[i];
            if (!(l instanceof Dictionary)) { continue; }
            var g = l["g"];
            if (!(g instanceof String) || g.length() < 5) { continue; }
            var m = g.substring(0, 2).toNumber() * 60 + g.substring(3, 5).toNumber();
            var wziety = l["w"] != null && l["w"] == 1;
            if (!wziety && m <= min) {
                return ["LEK! " + g, CZERWONY];
            }
            if (!wziety && nastepny == null) {
                nastepny = g;
            }
        }
        if (nastepny != null) {
            return ["LEK " + nastepny, BIALY];
        }
        return ["LEK OK", ZIELONY];
    }

    function tetno() {
        var ai = Activity.getActivityInfo();
        if (ai != null && ai.currentHeartRate != null) {
            return ai.currentHeartRate;
        }
        if (ActivityMonitor has :getHeartRateHistory) {
            var it = ActivityMonitor.getHeartRateHistory(1, true);
            var s = it.next();
            if (s != null && s.heartRate != null && s.heartRate != ActivityMonitor.INVALID_HR_SAMPLE) {
                return s.heartRate;
            }
        }
        return null;
    }

    function kroki() {
        var am = ActivityMonitor.getInfo();
        if (am == null || am.steps == null) {
            return "--";
        }
        var k = am.steps;
        if (k >= 10000) {
            return (k / 1000.0).format("%.1f") + "K";
        }
        return k.toString();
    }

    // Dane starsze niż 3 godziny: decyzja szara (brak świeżych danych).
    function daneStare() {
        var czas = Application.Storage.getValue("czas");
        if (!(czas instanceof Number)) {
            return true;
        }
        return Time.now().value() - czas > 3 * 3600;
    }

    // „DZIKI GRON 65 KM” -> „DZIKI GRON” (bez liczb, najwyżej 12 znaków).
    function krotkaNazwa(nazwa) {
        if (!(nazwa instanceof String)) {
            return "START";
        }
        var wynik = "";
        var slowo = "";
        var tekst = nazwa + " ";
        for (var i = 0; i < tekst.length(); i++) {
            var c = tekst.substring(i, i + 1);
            if (c.equals(" ")) {
                if (slowo.length() > 0 && !maCyfre(slowo)) {
                    var kandydat = wynik.length() == 0 ? slowo : wynik + " " + slowo;
                    if (kandydat.length() > 12) {
                        break;
                    }
                    wynik = kandydat;
                }
                slowo = "";
            } else {
                slowo = slowo + c;
            }
        }
        return wynik.length() > 0 ? wynik : "START";
    }

    function maCyfre(s) {
        for (var i = 0; i < s.length(); i++) {
            var c = s.substring(i, i + 1);
            if ("0123456789".find(c) != null) {
                return true;
            }
        }
        return false;
    }

    function liczba(d, klucz) {
        var v = d[klucz];
        if (v instanceof Number) {
            return v;
        }
        if (v instanceof Float || v instanceof Double || v instanceof Long) {
            return v.toNumber();
        }
        return null;
    }
}
