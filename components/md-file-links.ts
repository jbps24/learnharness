import type { Element, Root } from "hast";
import { fileUrlPath } from "@/src/core";

const MARK = "#lh-file=";

function walk(node: Root | Element, visit: (el: Element) => void) {
	for (const child of node.children) {
		if (child.type !== "element") continue;
		visit(child);
		walk(child, visit);
	}
}

function hrefOf(el: Element): string | null {
	if (el.tagName !== "a") return null;
	const href = el.properties?.href;
	return typeof href === "string" ? href : null;
}

/** Runs before sanitize: a `file:` link becomes a hash marker carrying the path, so no `file:` href
 *  ever reaches the sanitizer or the output (plan 050). */
export function rehypeMarkFileLinks() {
	return (tree: Root) =>
		walk(tree, (el) => {
			const href = hrefOf(el);
			if (href === null || !/^file:/i.test(href)) return;
			el.properties = { ...el.properties, href: MARK + encodeURIComponent(fileUrlPath(href) ?? "") };
		});
}

/** Runs after harden: a marker link becomes an `lh-file-link` element with its path. */
export function rehypeFileLinkElements() {
	return (tree: Root) =>
		walk(tree, (el) => {
			const href = hrefOf(el);
			if (href === null || !href.startsWith(MARK)) return;
			let path = "";
			try {
				path = decodeURIComponent(href.slice(MARK.length));
			} catch {
				path = "";
			}
			el.tagName = "lh-file-link";
			el.properties = { path };
		});
}
