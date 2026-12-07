/** The file path a `file:` link points at, or null when it is not a plain local file link
 *  (plan 050): scheme in any case, host empty or `localhost`, query and fragment dropped,
 *  percent-decoded, `/C:/x` turned into `C:/x`. */
export function fileUrlPath(href: string): string | null {
	const match = /^file:(.*)$/is.exec(href.trim());
	if (!match) return null;
	let rest = match[1]!;
	const cut = rest.search(/[?#]/);
	if (cut >= 0) rest = rest.slice(0, cut);
	if (rest.startsWith("//")) {
		const slash = rest.indexOf("/", 2);
		const host = slash < 0 ? rest.slice(2) : rest.slice(2, slash);
		if (host !== "" && host.toLowerCase() !== "localhost") return null;
		rest = slash < 0 ? "" : rest.slice(slash);
	}
	let path: string;
	try {
		path = decodeURIComponent(rest);
	} catch {
		return null;
	}
	if (/^\/[A-Za-z]:(\/|$)/.test(path)) path = path.slice(1);
	return path === "" || path === "/" ? null : path;
}

/** The listed path that equals `path` after Unicode NFC and `\` → `/` (case-sensitive),
 *  as listed; null when none does. */
export function listedFilePath(path: string, listed: readonly string[]): string | null {
	const norm = (p: string) => p.normalize("NFC").replaceAll("\\", "/");
	const want = norm(path);
	return listed.find((entry) => norm(entry) === want) ?? null;
}
