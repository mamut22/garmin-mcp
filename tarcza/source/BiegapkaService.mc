// Pobieranie danych z BIEGapki w tle (co 15 minut, przez telefon).

import Toybox.Background;
import Toybox.Communications;
import Toybox.Lang;
import Toybox.System;

(:background)
class BiegapkaService extends System.ServiceDelegate {

    function initialize() {
        ServiceDelegate.initialize();
    }

    function onTemporalEvent() {
        Communications.makeWebRequest(
            Stale.URL,
            { "kod" => kodZegarka() },
            {
                :method => Communications.HTTP_REQUEST_METHOD_GET,
                :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON
            },
            method(:poOdpowiedzi)
        );
    }

    function poOdpowiedzi(kodHttp, dane) {
        if (kodHttp == 200 && dane instanceof Dictionary) {
            Background.exit(dane);
        } else {
            Background.exit({ "s" => "blad", "http" => kodHttp });
        }
    }
}
