/* Pure helpers for fork builds (version `<base>-fork.<N>`); no Electron import. */
const path = require("node:path");
const fsConstants = require("node:fs").constants;

const FORK_REPO = "jbps24/learnharness";

function isForkVersion(v) {
	return typeof v === "string" && /^\d+\.\d+\.\d+-fork\.\d+$/.test(v);
}

function zipEntry(info) {
	const files = Array.isArray(info?.files) ? info.files : [];
	return files.find((f) => typeof f?.url === "string" && f.url.endsWith(".zip")) ?? null;
}

function downloadUrl(version, fileName) {
	return `https://github.com/${FORK_REPO}/releases/download/v${version}/${encodeURIComponent(fileName)}`;
}

/** `<x>.app/Contents/MacOS/<exe>` → `<x>.app` (three levels up). */
function bundleFromExec(execPath) {
	return path.dirname(path.dirname(path.dirname(execPath)));
}

function canSwap(bundlePath, accessSync) {
	if (bundlePath.includes("/AppTranslocation/")) return false;
	try {
		accessSync(path.dirname(bundlePath), fsConstants.W_OK);
		return true;
	} catch {
		return false;
	}
}

// Args: $1 pid, $2 staged app, $3 target app, $4 relaunch|stay. Paths are only
// ever used quoted as positional args, never interpolated into the script text.
const HELPER_SCRIPT = `
i=0
while kill -0 "$1" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -gt 240 ]; then exit 1; fi
  sleep 0.5
done
mv "$3" "$3.lh-old" || exit 1
if ditto "$2" "$3"; then
  xattr -dr com.apple.quarantine "$3" || true
  rm -rf "$3.lh-old" "$2"
  if [ "$4" = "relaunch" ]; then open "$3"; fi
else
  rm -rf "$3"
  mv "$3.lh-old" "$3"
  exit 1
fi
`;

module.exports = { FORK_REPO, isForkVersion, zipEntry, downloadUrl, bundleFromExec, canSwap, HELPER_SCRIPT };
