// Pobieranie danych z BIEGapki w tle (co 15 minut, przez telefon).

import Toybox.Background;
import Toybox.Communications;
import Toybox.Lang;
import Toybox.PersistedContent;
import Toybox.System;

(:background)
class BiegapkaService extends System.ServiceDelegate {

    function initialize() {
        ServiceDelegate.initialize();
    }

    function onTemporalEvent() as Void {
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

    function poOdpowiedzi(kodHttp as Number, dane as Null or ByteArray or Dictionary or String or PersistedContent.Iterator) as Void {
        if (kodHttp == 200 && dane instanceof Dictionary) {
            Background.exit(dane);
        } else {
            Background.exit({ "s" => "blad", "http" => kodHttp });
        }
    }
}
