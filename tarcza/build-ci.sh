#!/usr/bin/env bash
# Budowanie tarczy w GitHub Actions: pobiera Connect IQ SDK przez connect-iq-sdk-manager-cli
# (konto Garmin w sekretach repozytorium) i kompiluje plik .prg dla Forerunnera 955.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p out

if [ -z "${GARMIN_USERNAME:-}" ] || [ -z "${GARMIN_PASSWORD:-}" ]; then
  echo "BRAK SEKRETOW: dodaj GARMIN_USERNAME i GARMIN_PASSWORD w Settings -> Secrets and variables -> Actions"
  exit 1
fi

echo "== Instalacja connect-iq-sdk-manager"
( cd "$HOME" && curl -fsSL --retry 6 --retry-delay 10 --retry-all-errors https://raw.githubusercontent.com/lindell/connect-iq-sdk-manager-cli/master/install.sh | sh )
export PATH="$HOME/bin:$HOME/.local/bin:$PWD/bin:/usr/local/bin:$PATH"
CLI="$(command -v connect-iq-sdk-manager || find "$HOME" / -name connect-iq-sdk-manager -type f 2>/dev/null | head -1)"
echo "CLI: $CLI"

echo "== Umowa licencyjna SDK"
"$CLI" agreement view > /tmp/umowa.txt 2>&1 || true
HASH="$(grep -oiE '[a-f0-9]{32,64}' /tmp/umowa.txt | tail -1 || true)"
echo "hash: ${HASH:-brak}"
if [ -n "$HASH" ]; then "$CLI" agreement accept --agreement-hash="$HASH"; else "$CLI" agreement accept; fi

echo "== Logowanie do Garmina"
"$CLI" login

echo "== SDK"
"$CLI" sdk set '^9.0.0' || "$CLI" sdk set '^8.0.0'
"$CLI" sdk current-path

echo "== Urzadzenia z manifestu"
"$CLI" device download -m tarcza/manifest.xml -F

export PATH="$("$CLI" sdk current-path --bin):$PATH"

echo "== Klucz dewelopera"
if [ -n "${DEVELOPER_KEY_B64:-}" ]; then
  echo "$DEVELOPER_KEY_B64" | base64 -d > /tmp/key.der
  echo "uzyty klucz z sekretu DEVELOPER_KEY_B64"
else
  openssl genrsa -out /tmp/key.pem 4096 2>/dev/null
  openssl pkcs8 -topk8 -inform PEM -outform DER -in /tmp/key.pem -out /tmp/key.der -nocrypt
  echo "wygenerowany jednorazowy klucz (brak sekretu DEVELOPER_KEY_B64)"
fi

echo "== Kompilacja"
monkeyc -d fr955 -f tarcza/monkey.jungle -o out/BIEGapka.prg -y /tmp/key.der -w
ls -la out
echo "== GOTOWE"
