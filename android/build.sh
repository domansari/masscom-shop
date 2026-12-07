#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:?Android SDK required}}"
tools="$(find "$sdk/build-tools" -mindepth 1 -maxdepth 1 -type d -name '[0-9]*' | sort -V | tail -1)"
platform="$(find "$sdk/platforms" -mindepth 1 -maxdepth 1 -type d -name 'android-[0-9]*' | sort -V | tail -1)/android.jar"
test -f "$platform"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/classes" "$work/dex" "$work/res/drawable-nodpi" out
cp ../public/dashboard-logo.png "$work/res/drawable-nodpi/shop_logo.png"
"$tools/aapt2" compile --dir "$work/res" -o "$work/resources.zip"
"$tools/aapt2" link -I "$platform" --manifest AndroidManifest.xml -o "$work/unsigned.apk" "$work/resources.zip"
javac --release 8 -cp "$platform" -d "$work/classes" src/in/co/masscom/shop/MainActivity.java
"$tools/d8" --min-api 26 --lib "$platform" --output "$work/dex" "$work/classes/in/co/masscom/shop/MainActivity.class"
(cd "$work/dex" && zip -q "$work/unsigned.apk" classes.dex)
"$tools/zipalign" -f 4 "$work/unsigned.apk" "$work/aligned.apk"
keytool -genkeypair -keystore "$work/test-signing.p12" -storepass android -keypass android \
  -alias androiddebugkey -dname 'CN=Masscom Shop Test' -validity 3650 -keyalg RSA -keysize 2048
"$tools/apksigner" sign --ks "$work/test-signing.p12" --ks-pass pass:android \
  --out out/Masscom-Shop-Android.apk "$work/aligned.apk"
"$tools/apksigner" verify --verbose out/Masscom-Shop-Android.apk
"$tools/aapt" dump badging out/Masscom-Shop-Android.apk
