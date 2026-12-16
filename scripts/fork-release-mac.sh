#!/bin/bash
# Fork release, Mac part (owner, 2026-12-16): GitHub's hosted Mac runners queue for up to an hour,
# so the Mac app is built on this Mac instead. fork-release.yml creates the draft release and
# uploads the Linux build; this script builds the Mac app from the draft's exact commit, uploads
# it with the fork-mac.yml feed, checks every asset, and publishes the release as Latest.
#
# Usage: scripts/fork-release-mac.sh [vX.Y.Z-fork.N]   (default: the only fork draft)
# Needs: gh (logged in with write access to the fork), Node 26, Xcode 26+ (actool).
set -euo pipefail

REPO=jbps24/learnharness
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LINUX_WAIT_SECONDS=${LINUX_WAIT_SECONDS:-3600}

if [[ $# -gt 0 ]]; then
	TAG="$1"
else
	drafts=$(gh release list --repo "$REPO" --limit 100 --json tagName,isDraft --jq '.[] | select(.isDraft and (.tagName | test("^v[0-9]+\\.[0-9]+\\.[0-9]+-fork\\.[0-9]+$"))) | .tagName')
	count=$(grep -c . <<<"$drafts" || true)
	if [[ "$count" != 1 ]]; then
		echo "fork-release-mac: expected exactly one fork draft release, found $count${drafts:+: $(tr '\n' ' ' <<<"$drafts")}" >&2
		echo "fork-release-mac: pass the tag, e.g. scripts/fork-release-mac.sh v0.9.1-fork.1" >&2
		exit 1
	fi
	TAG="$drafts"
fi

info=$(gh release view "$TAG" --repo "$REPO" --json isDraft,targetCommitish --jq '"\(.isDraft) \(.targetCommitish)"')
read -r IS_DRAFT SHA <<<"$info"
if [[ "$IS_DRAFT" != true ]]; then
	echo "fork-release-mac: $TAG is already published; nothing to do." >&2
	exit 1
fi
if [[ ! "$SHA" =~ ^[0-9a-f]{40}$ ]]; then
	echo "fork-release-mac: $TAG has no commit target ($SHA)." >&2
	exit 1
fi
VERSION="${TAG#v}"
echo "fork-release-mac: $TAG at ${SHA:0:8}"

# A clean checkout of exactly the released commit: no dev data/, no local credentials, no edits.
WT="$(mktemp -d "${TMPDIR:-/tmp}/lh-fork-release-mac.XXXXXX")"
cleanup() { git -C "$ROOT" worktree remove --force "$WT" >/dev/null 2>&1 || rm -rf "$WT"; }
trap cleanup EXIT
git -C "$ROOT" fetch --quiet origin "$SHA"
git -C "$ROOT" worktree add --quiet --detach "$WT" "$SHA"
cd "$WT"

# The same steps as the former Mac job in fork-release.yml.
unset ELECTRON_RUN_AS_NODE
export NEXT_TELEMETRY_DISABLED=1
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
npm ci
npm run plugins:setup
# This checkout only, never committed; next.config.ts bakes LH_VERSION from package.json.
npm pkg set version="$VERSION"
NODE_OPTIONS=--max-old-space-size=4096 npm run build
node scripts/smoke-provider-runtime.mjs
node scripts/build-server.mjs
node scripts/smoke-server.mjs --electron
# Ad-hoc signed (no Developer ID), as before: the in-app Mac updater checks the bundle id and
# codesign --verify --deep --strict. Hardened runtime stays off (dyld refuses the ad-hoc framework).
GH_TOKEN="$(gh auth token)" CSC_IDENTITY_AUTO_DISCOVERY=false \
	npx electron-builder --mac --arm64 --publish always -c.mac.notarize=false -c.mac.identity=- -c.mac.hardenedRuntime=false
codesign --verify --deep --strict --verbose=2 dist/mac-arm64/LearnHarness.app

# Publish only when every asset and both feeds are on the draft (the Linux job may still run).
missing_assets() {
	local names
	names=$(gh release view "$TAG" --repo "$REPO" --json assets --jq '.assets[].name')
	for suffix in -arm64.dmg -arm64-mac.zip -arm64-mac.zip.blockmap .AppImage .deb; do
		grep -q -- "${suffix//./\\.}\$" <<<"$names" || echo "*$suffix"
	done
	for feed in fork-mac.yml fork-linux.yml; do
		grep -qx -- "$feed" <<<"$names" || echo "$feed"
	done
}
waited=0
while missing=$(missing_assets) && [[ -n "$missing" ]]; do
	if (( waited >= LINUX_WAIT_SECONDS )); then
		echo "fork-release-mac: still missing after $((waited / 60)) min: $(tr '\n' ' ' <<<"$missing")" >&2
		echo "fork-release-mac: $TAG stays a draft. Check the Fork release run, then publish with:" >&2
		echo "  gh release edit $TAG --repo $REPO --draft=false --prerelease=false --latest" >&2
		exit 1
	fi
	echo "fork-release-mac: waiting for $(tr '\n' ' ' <<<"$missing")"
	sleep 30
	waited=$((waited + 30))
done

gh release edit "$TAG" --repo "$REPO" --draft=false --prerelease=false --latest
echo "fork-release-mac: published $TAG as Latest: https://github.com/$REPO/releases/tag/$TAG"
