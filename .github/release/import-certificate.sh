#!/usr/bin/env bash
set -euo pipefail
umask 077
cert="$RUNNER_TEMP/cert.p12"
plain="$RUNNER_TEMP/cert.pem"
packed="$RUNNER_TEMP/packed.p12"
trap 'rm -f "$cert" "$plain" "$packed"' EXIT
keychain_password=$(openssl rand -base64 32)
printf '%s' "$APPLE_SIGNING_CERTIFICATE" | base64 --decode > "$cert"
unset APPLE_SIGNING_CERTIFICATE
# macOS refuses a certificate file with an empty password, so it gets one for the import. The system's own openssl packs
# it in the older format that `security` reads.
export IMPORT_PASSWORD=$keychain_password
/usr/bin/openssl pkcs12 -in "$cert" -passin pass: -nodes -out "$plain" # it can't read both parts from a pipe
/usr/bin/openssl pkcs12 -export -in "$plain" -out "$packed" -passout env:IMPORT_PASSWORD
rm -f "$plain"
security create-keychain -p "$keychain_password" build.keychain
security set-keychain-settings -lut 21600 build.keychain
security unlock-keychain -p "$keychain_password" build.keychain
security import "$packed" -k build.keychain -P "$IMPORT_PASSWORD" -T /usr/bin/codesign -T /usr/bin/security -T /usr/bin/productsign
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_password" build.keychain > /dev/null
security list-keychains -d user -s build.keychain $(security list-keychains -d user | tr -d '"')
security find-identity -v -p codesigning build.keychain | grep -F "Developer ID Application:"
