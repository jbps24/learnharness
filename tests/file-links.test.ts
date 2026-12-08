import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fileUrlPath, listedFilePath } from "../src/core/file-links.ts";

describe("fileUrlPath", () => {
	// plan 050 part 1: plain path, query and #page=3 fragment dropped
	it("decodes plain file:/// path and drops query and fragment", () => {
		assert.equal(fileUrlPath("file:///tmp/notes.pdf"), "/tmp/notes.pdf");
		assert.equal(fileUrlPath("file:///tmp/notes.pdf#page=3"), "/tmp/notes.pdf");
		assert.equal(fileUrlPath("file:///tmp/notes.pdf?v=1#page=3"), "/tmp/notes.pdf");
	});

	// plan 050 part 1: %20 and umlauts percent-decoded
	it("percent-decodes spaces and umlauts and preserves literal umlauts", () => {
		assert.equal(fileUrlPath("file:///tmp/my%20notes%20%C3%BC.pdf"), "/tmp/my notes ü.pdf");
		assert.equal(fileUrlPath("file:///tmp/Übung.pdf"), "/tmp/Übung.pdf");
	});

	// plan 050 part 1: localhost host and FILE:// scheme in any case
	it("accepts localhost host and any casing of file: scheme", () => {
		assert.equal(fileUrlPath("file://localhost/tmp/a.pdf"), "/tmp/a.pdf");
		assert.equal(fileUrlPath("FILE:///tmp/a.pdf"), "/tmp/a.pdf");
		assert.equal(fileUrlPath("FiLe://localhost/tmp/a.pdf"), "/tmp/a.pdf");
	});

	// plan 050 part 1: /C:/x becomes C:/x
	it("strips leading slash before Windows drive letter", () => {
		assert.equal(fileUrlPath("file:///C:/a.pdf"), "C:/a.pdf");
		assert.equal(fileUrlPath("file:///d:/course/notes.pdf"), "d:/course/notes.pdf");
	});

	// plan 050 part 1: foreign host, bad % and empty path -> null
	it("returns null for foreign host, invalid percent encoding, empty path, or non-file scheme", () => {
		assert.equal(fileUrlPath("file://server/a.pdf"), null);
		assert.equal(fileUrlPath("file:///tmp/%ZZ.pdf"), null);
		assert.equal(fileUrlPath("file:///tmp/%E0%A4%A"), null);
		assert.equal(fileUrlPath("file://"), null);
		assert.equal(fileUrlPath("file:///"), null);
		assert.equal(fileUrlPath("file://localhost"), null);
		assert.equal(fileUrlPath("file://localhost/"), null);
		assert.equal(fileUrlPath("https://example.com/a.pdf"), null);
	});
});

describe("fileUrlPath, query or fragment right after the scheme", () => {
	// plan 050 part 1: query and fragment are dropped even when nothing precedes them
	it("returns null when the link is only a query or a fragment", () => {
		assert.equal(fileUrlPath("file:#frag"), null);
		assert.equal(fileUrlPath("file:?q=1"), null);
	});
});

describe("listedFilePath", () => {
	// plan 050 part 1: decomposed and composed ü match; returns the entry as listed
	it("matches decomposed and composed umlauts and returns the entry as listed", () => {
		const listedComposed = ["/course/\u00dcbung/\u00fc.pdf"];
		assert.equal(listedFilePath("/course/U\u0308bung/u\u0308.pdf", listedComposed), "/course/\u00dcbung/\u00fc.pdf");

		const listedDecomposed = ["/course/u\u0308.pdf"];
		assert.equal(listedFilePath("/course/\u00fc.pdf", listedDecomposed), "/course/u\u0308.pdf");
	});

	// plan 050 part 1: backslash and forward slash match; returns the entry as listed
	it("matches Windows backslashes against forward slashes and returns the entry as listed", () => {
		const listed = ["C:\\course\\notes.pdf"];
		assert.equal(listedFilePath("C:/course/notes.pdf", listed), "C:\\course\\notes.pdf");
	});

	// plan 050 part 1: case-sensitive (Regelungsysteme_181126.pdf does not match regelungsysteme_181126.pdf)
	it("is case-sensitive and returns null when unlisted or list is empty", () => {
		assert.equal(listedFilePath("/course/regelungsysteme_181126.pdf", ["/course/Regelungsysteme_181126.pdf"]), null);
		assert.equal(listedFilePath("/course/other.pdf", ["/course/notes.pdf"]), null);
		assert.equal(listedFilePath("/course/notes.pdf", []), null);
	});
});
