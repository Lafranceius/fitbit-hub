#!/usr/bin/env bash
# Builds the iPhone app.
#   ios/build.sh sim     Debug build for the simulator
#   ios/build.sh ipa     unsigned .ipa for SideStore or another installer, in ios/build/
#   ios/build.sh setup   only writes Local.xcconfig and engine.js, then use Xcode
# The address comes from PUBLIC_URL in .deploy.env (git-ignored) or the environment.
set -euo pipefail
cd "$(dirname "$0")/.."
WANT="${PUBLIC_URL:-}"
[ -f .deploy.env ] && . ./.deploy.env
PUBLIC_URL="${WANT:-${PUBLIC_URL:?set PUBLIC_URL in .deploy.env}}"

scheme="${PUBLIC_URL%%://*}"; rest="${PUBLIC_URL#*://}"; rest="${rest%%/*}"
host="${rest%%:*}"; port=""; [ "$rest" != "$host" ] && port="${rest##*:}"
# Cloudflare Access sends people to its own login page. The app must be allowed to show it.
login="$(curl -s -m 15 -o /dev/null -w '%{redirect_url}' "$PUBLIC_URL/" | sed -E 's#^https?://([^/:?]+).*#\1#' || true)"
bundle="${HUB_BUNDLE_ID:-$(sed -n 's/^HUB_BUNDLE_ID = //p' ios/Local.xcconfig 2>/dev/null || true)}"
team="${DEVELOPMENT_TEAM:-$(sed -n 's/^DEVELOPMENT_TEAM = //p' ios/Local.xcconfig 2>/dev/null || true)}"
# Bundle ids are unique worldwide, so make one up once and keep it.
[ -n "$bundle" ] || bundle="app.hub$(openssl rand -hex 5)"
cat > ios/Local.xcconfig <<EOF
HUB_SCHEME = $scheme
HUB_HOST = $host
HUB_PORT = $port
HUB_LOGIN_HOST = ${login:-$host}
HUB_BUNDLE_ID = $bundle
DEVELOPMENT_TEAM = $team
EOF
npx esbuild public/js/engine.js --bundle --format=iife --global-name=HubEngine --target=safari18 --outfile=ios/App/engine.js --log-level=warning

# Outside the project: macOS tags files in Documents in a way that breaks signing.
out="$HOME/Library/Developer/Xcode/DerivedData/FitbitHub-cli"
mkdir -p "$out" ios/build
case "${1:-ipa}" in
  setup) echo "Ready. Open ios/FitbitHub.xcodeproj in Xcode." ;;
  sim)
    xcodebuild -project ios/FitbitHub.xcodeproj -scheme FitbitHub -configuration Debug -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath "$out/dd" CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- -quiet build
    echo "$out/dd/Build/Products/Debug-iphonesimulator/FitbitHub.app" ;;
  ipa)
    xcodebuild -project ios/FitbitHub.xcodeproj -scheme FitbitHub -configuration Release -sdk iphoneos -destination 'generic/platform=iOS' -derivedDataPath "$out/dd" CODE_SIGNING_ALLOWED=NO -quiet build
    app="$out/dd"/Build/Products/Release-iphoneos/FitbitHub.app
    # Installers read the wanted entitlements from the signature, so add them without an identity.
    sed "s/\$(HUB_BUNDLE_ID)/$bundle/" ios/Hub.entitlements > "$out/hub.entitlements"
    codesign -f -s - --entitlements "$out/hub.entitlements" "$app/PlugIns/HubWidget.appex"
    codesign -f -s - --entitlements "$out/hub.entitlements" "$app"
    rm -rf "$out/Payload" "$out/FitbitHub.ipa"; mkdir -p "$out/Payload"; cp -R "$app" "$out/Payload/"
    (cd "$out" && zip -qry FitbitHub.ipa Payload && rm -rf Payload)
    cp "$out/FitbitHub.ipa" ios/build/
    echo "ios/build/FitbitHub.ipa" ;;
  *) echo "sim, ipa or setup" >&2; exit 1 ;;
esac
