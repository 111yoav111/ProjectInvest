#!/usr/bin/env bash
# The smaller release build (R8, unused resources left out) must keep what is reached by name at run time.
# Nobody can try a build on a phone before it ships, so CI checks the built APK: run with the APK's path.
set -euo pipefail
apk="$1"; bt="$ANDROID_HOME/build-tools/36.0.0"; tmp="$(mktemp -d)"
"$bt/aapt2" dump resources "$apk" > "$tmp/res.txt"
for r in drawable/ic_stat_alert drawable/splash xml/config xml/file_paths layout/widget_portfolio xml/portfolio_widget_info; do
  grep -qE "resource 0x[0-9a-f]+ $r\$" "$tmp/res.txt" || { echo "::error::release APK lost the resource $r"; exit 1; }
done
unzip -o -q "$apk" 'classes*.dex' -d "$tmp/dex"
for d in "$tmp"/dex/classes*.dex; do "$bt/dexdump" "$d" | grep "Class descriptor"; done > "$tmp/cls.txt"
for c in io/ionic/backgroundrunner/plugin/RunnerWorker io/ionic/android_js_engine/NativeWebAPI io/ionic/android_js_engine/capacitor_api/KVAPI \
         androidx/work/impl/WorkDatabase_Impl androidx/webkit/internal/WebMessageListenerAdapter kotlinx/coroutines/android/AndroidDispatcherFactory \
         'com/projectinvest/app/HomeWidget$Refresh' 'com/projectinvest/app/HomeWidget$Tick' com/projectinvest/app/AppUpdatePlugin; do
  grep -qF "'L$c;'" "$tmp/cls.txt" || { echo "::error::release APK lost the class $c"; exit 1; }
done
unzip -l "$apk" > "$tmp/files.txt"
grep -q "META-INF/services/kotlinx.coroutines.internal.MainDispatcherFactory" "$tmp/files.txt" || { echo "::error::release APK lost the coroutines service file"; exit 1; }
echo "Release APK keeps every class and resource the app reaches by name."
