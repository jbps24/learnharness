#!/bin/sh
# The last stage of a finished plan (owner, 2026-11-26): build the desktop app and install it to /Applications.
# The ladder runs it as [commands] after_plan once a plan's last part is green.
# A running LearnHarness is never quit from here: the build stays in dist/ and the script fails, saying so.
set -eu
cd "$(dirname "$0")/.."

npm run desktop:dist

APP=dist/mac-arm64/LearnHarness.app
[ -d "$APP" ] || { echo "install-app: no $APP after the build" >&2; exit 1; }

if pgrep -x LearnHarness >/dev/null 2>&1; then
	echo "install-app: LearnHarness is running; built $APP but did not install it (quit the app, then: rm -rf /Applications/LearnHarness.app && ditto $APP /Applications/LearnHarness.app)" >&2
	exit 2
fi

rm -rf /Applications/LearnHarness.app
ditto "$APP" /Applications/LearnHarness.app
echo "install-app: installed /Applications/LearnHarness.app"
