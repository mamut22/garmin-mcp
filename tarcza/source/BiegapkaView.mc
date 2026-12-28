// Wygląd tarczy: pierścień gotowości, odliczanie do startu, decyzja na dziś,
// godzina, tętno, lek, kroki i zielony profil trasy z punktami odżywczymi.

import Toybox.Activity;
import Toybox.ActivityMonitor;
import Toybox.Application;
import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Math;
import Toybox.System;
import Toybox.Time;
import Toybox.Time.Gregorian;
import Toybox.WatchUi;

class BiegapkaView extends WatchUi.WatchFace {

    // Jasny motyw jak logo (ekran MIP, 64 kolory): białe tło, ciemny tekst.
    const TLO = 0xFFFFFF;
    const AKCENT = 0x005500;   // ciemna zieleń: nagłówek, pierścień
    const ZIELONY = 0x00AA00;  // zadanie do zrobienia / zrobione
    const CZERWONY = 0xAA0000; // odpoczynek, tętno, zaległy lek
    const TEKST = 0x000000;
    const SZARY = 0x555555;
    const TOR = 0xAAAAAA;      // tło pierścienia

    var dniTyg;
    var tlo;

    function initialize() {
        WatchFace.initialize();
        dniTyg = ["ND", "PN", "WT", "SR", "CZ", "PT", "SB"];
        tlo = WatchUi.loadResource(Rez.Drawables.Tlo);
    }

    function onUpdate(dc) {
        var w = dc.getWidth();
        var h = dc.getHeight();
        var cx = w / 2;
        var cy = h / 2;

        dc.setColor(TLO, TLO);
        dc.clear();
        dc.drawBitmap((w - 260) / 2, (h - 260) / 2, tlo);

        var surowe = Application.Storage.getValue("dane");
        var dane = null;
        if (surowe instanceof Dictionary) {
            dane = surowe;
        }
        var ok = dane != null && "ok".equals(dane["s"]);

        var teraz = System.getClockTime();
        var info = Gregorian.info(Time.now(), Time.FORMAT_SHORT);

        rysujPierscien(dc, cx, cy, ok ? liczba(dane, "got") : null);

        // 1. Bieg i odliczanie
        var gora = "BIEGAPKA";
        if (ok) {
            var dni = liczba(dane, "dni");
            var nazwa = krotkaNazwa(dane["bieg"]);
            if (dni != null && dni == 0) {
                gora = "DZIEN ZAWODOW!";
            } else if (dni != null && dni > 0) {
                gora = nazwa + " - " + dni + (dni == 1 ? " DZIEN" : " DNI");
            } else {
                gora = nazwa;
            }
        }
        napis(dc, cx, (h * 0.185).toNumber(), Graphics.FONT_XTINY, gora, AKCENT, Graphics.TEXT_JUSTIFY_CENTER, 1);

        // 2. Decyzja na dziś albo parowanie
        var yDec = (h * 0.28).toNumber();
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
            var kolor = daneStare() ? SZARY : TEKST;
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
            napis(dc, cx + 6, yDec, Graphics.FONT_TINY, tekst, kolor, Graphics.TEXT_JUSTIFY_CENTER, 1);
        } else {
            napis(dc, cx, yDec, Graphics.FONT_TINY, "KOD " + kodZegarka(), TEKST, Graphics.TEXT_JUSTIFY_CENTER, 1);
        }

        // 3. Godzina
        // Zawsze format 24-godzinny (18:22, nie 06:22), niezależnie od ustawień zegarka.
        var czas = teraz.hour.format("%02d") + ":" + teraz.min.format("%02d");
        napis(dc, cx, (h * 0.455).toNumber(), Graphics.FONT_NUMBER_HOT, czas, TEKST, Graphics.TEXT_JUSTIFY_CENTER, 1);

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
        napis(dc, x0, yData, Graphics.FONT_XTINY, data, TEKST, Graphics.TEXT_JUSTIFY_LEFT, 1);
        if (lek != null) {
            napis(dc, x0 + szerD + 12, yData, Graphics.FONT_XTINY, lek[0], lek[1], Graphics.TEXT_JUSTIFY_LEFT, 1);
        }

        // 5. Tętno, lek, kroki (albo wskazówka parowania)
        var yRz = (h * 0.715).toNumber();
        if (ok) {
            var font = Graphics.FONT_TINY;
            // tętno: czerwone serce + wartość
            var xHr = (w * 0.22).toNumber();
            var hr = tetno();
            rysujSerce(dc, xHr + 6, yRz);
            napis(dc, xHr + 15, yRz, font, hr == null ? "--" : hr.toString(), TEKST, Graphics.TEXT_JUSTIFY_LEFT, 1);


            // kroki: ślady stóp + liczba
            var xKr = (w * 0.78).toNumber();
            var tekstKr = kroki();
            var szerKr = dc.getTextWidthInPixels(tekstKr, font);
            rysujSlady(dc, xKr - szerKr - 9, yRz);
            napis(dc, xKr, yRz, font, tekstKr, TEKST, Graphics.TEXT_JUSTIFY_RIGHT, 1);
        } else {
            var opis = "POLACZ W USTAWIENIACH";
            if (dane != null && "brak_ustawien".equals(dane["s"])) {
                opis = "UZUPELNIJ USTAWIENIA";
            } else if (dane == null) {
                opis = "LACZENIE... DO 5 MIN";
            }
            napis(dc, cx, yRz, Graphics.FONT_XTINY, opis, TEKST, Graphics.TEXT_JUSTIFY_CENTER, 1);
        }
    }

    // Napis z szarą obwódką: czytelny na logo, bez „wygryzania” białych dziur w tle.
    function napis(dc, x, y, font, txt, kolor, wyrown, gr) {
        var just = wyrown | Graphics.TEXT_JUSTIFY_VCENTER;
        dc.setColor(TOR, Graphics.COLOR_TRANSPARENT);
        for (var ox = -gr; ox <= gr; ox += gr) {
            for (var oy = -gr; oy <= gr; oy += gr) {
                if (ox != 0 || oy != 0) {
                    dc.drawText(x + ox, y + oy, font, txt, just);
                }
            }
        }
        dc.setColor(kolor, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x, y, font, txt, just);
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
        dc.setColor(TEKST, Graphics.COLOR_TRANSPARENT);
        dc.fillEllipse(x - 3, y - 2, 2, 4);
        dc.fillEllipse(x + 3, y + 2, 2, 4);
    }

    // Pierścień gotowości do startu (0–100%) ze znacznikami co 10%.
    function rysujPierscien(dc, cx, cy, got) {
        var r = cx - 5;
        dc.setPenWidth(6);
        dc.setColor(TOR, Graphics.COLOR_TRANSPARENT);
        dc.drawCircle(cx, cy, r);
        if (got != null && got > 0) {
            dc.setColor(AKCENT, Graphics.COLOR_TRANSPARENT);
            if (got >= 100) {
                dc.drawCircle(cx, cy, r);
            } else {
                var koniec = 90 - (got * 360) / 100;
                if (koniec < 0) {
                    koniec = koniec + 360;
                }
                dc.drawArc(cx, cy, r, Graphics.ARC_CLOCKWISE, 90, koniec);
            }
        }
        // Znaczniki wewnątrz pierścienia co 10%: małe kwadraty obrócone wzdłuż promienia.
        var rm = r - 10;
        for (var i = 0; i < 10; i++) {
            var kat = Math.toRadians(i * 36);
            var sn = Math.sin(kat);
            var cs = Math.cos(kat);
            var x = cx + rm * sn;
            var y = cy - rm * cs;
            var b = 2.2;
            var pts = [];
            var rogi = [[-b, -b], [b, -b], [b, b], [-b, b]];
            for (var k = 0; k < 4; k++) {
                var px = rogi[k][0];
                var py = rogi[k][1];
                pts.add([(x + px * cs - py * sn).toNumber(), (y + px * sn + py * cs).toNumber()]);
            }
            var prog = i == 0 ? 100 : i * 10;
            dc.setColor(got != null && got >= prog ? AKCENT : TOR, Graphics.COLOR_TRANSPARENT);
            dc.fillPolygon(pts);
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
            return ["LEK " + nastepny, TEKST];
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
