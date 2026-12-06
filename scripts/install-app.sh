#!/bin/sh
# The last stage of a finished plan (owner, 2026-11-26): build the desktop app and install it to /Applications.
# The ladder runs it as [commands] after_plan once a plan's last part is green.
#
# The local build lives BESIDE the GitHub fork build (owner, 2026-12-06): it is built as "LearnHarness Local"
# with its own bundle id and installed to /Applications/LearnHarness Local.app; /Applications/LearnHarness.app
# (the fork release) is never touched. Both share the same data (main.cjs pins userData to "LearnHarness"),
# so only one of the two runs at a time (single-instance lock). Local builds never self-update.
#
# A running LearnHarness Local is never quit from here: the build stays in dist/ and the script fails, saying so.
set -eu
cd "$(dirname "$0")/.."

NAME="LearnHarness Local"
npm run desktop:dist -- "-c.productName=$NAME" "-c.appId=com.learnharness.LearnHarness.local"

APP="dist/mac-arm64/$NAME.app"
DEST="/Applications/$NAME.app"
[ -d "$APP" ] || { echo "install-app: no $APP after the build" >&2; exit 1; }

if pgrep -x "$NAME" >/dev/null 2>&1; then
	echo "install-app: $NAME is running; built $APP but did not install it (quit it, then: rm -rf \"$DEST\" && ditto \"$APP\" \"$DEST\")" >&2
	exit 2
fi

rm -rf "$DEST"
ditto "$APP" "$DEST"
echo "install-app: installed $DEST (the fork build at /Applications/LearnHarness.app is untouched)"
