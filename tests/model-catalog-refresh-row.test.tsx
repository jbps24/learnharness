import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelCatalogRefreshRow } from "../components/settings/agent-section.tsx";

// plan 058 part 2: ModelCatalogRefreshRow idle hint becomes "Check Pi and Antigravity for new models"
test("ModelCatalogRefreshRow shows the Pi and Antigravity idle hint", () => {
	const html = renderToStaticMarkup(<ModelCatalogRefreshRow />);
	assert.ok(html.includes("Check Pi and Antigravity for new models"), `expected updated idle hint in: ${html}`);
	assert.equal(html.includes("Check Pi for new models"), false);
});
