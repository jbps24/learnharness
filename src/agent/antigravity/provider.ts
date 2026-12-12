import { createProvider, type Api, type Model, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";
import { ANTIGRAVITY_PROVIDER } from "../../core/contracts/antigravity.ts";
import { agyModelsState, type AgyFamily } from "./models-discovery.ts";

// One entry per model family; the thinking level goes to the CLI as --effort.
// Families and efforts follow `agy models` (CLI 1.5.30). The CLI has no
// version-less aliases, so new families need a manual update here.
// Default follows the user's CLI model. Explicit slugs fail if the account lacks access.
const MODELS: readonly AgyFamily[] = [
	["default", "Antigravity · CLI default", ["low", "medium", "high"]],
	["gemini-4-hydrogen", "Gemini 4 Hydrogen", ["low", "medium", "high", "xhigh"]],
	["gemini-4-neon", "Gemini 4 Neon", ["low", "medium", "high", "xhigh"]],
	["gemini-4-carbon", "Gemini 4 Carbon", ["low", "medium", "high"]],
	["claude-opus-5-5", "Claude Opus 5.5", ["low", "medium", "high"]],
	["claude-sonnet-5-5", "Claude Sonnet 5.5", ["low", "medium", "high"]],
];

type MapLevel = keyof NonNullable<Model<Api>["thinkingLevelMap"]>;
const LEVELS: readonly MapLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

const modelOf = ([id, name, efforts]: AgyFamily): Model<Api> => ({
	id, name, api: "antigravity-cli", provider: ANTIGRAVITY_PROVIDER, baseUrl: "",
	input: ["text", "image"], reasoning: true,
	thinkingLevelMap: Object.fromEntries(LEVELS.map((level) => [level, (efforts as readonly MapLevel[]).includes(level) ? level : null])),
	// Internal compaction budgets only; effective CLI limits and prices are unknown.
	contextWindow: 128_000, maxTokens: 16_384,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
});

export const ANTIGRAVITY_MODELS: Model<Api>[] = MODELS.map(modelOf);

let built: { families: readonly AgyFamily[]; models: Model<Api>[] } | undefined;

// The discovered families (plan 058) when there are any, else the bundled table.
export function currentAntigravityModels(): Model<Api>[] {
	const { families } = agyModelsState();
	if (families.length === 0) return ANTIGRAVITY_MODELS;
	if (built?.families !== families) built = { families, models: [ANTIGRAVITY_MODELS[0]!, ...families.map(modelOf)] };
	return built.models;
}

export function createAntigravityProvider(stream: StreamFunction<Api, SimpleStreamOptions>) {
	const provider = createProvider({
		id: ANTIGRAVITY_PROVIDER, name: "Google Antigravity CLI",
		auth: { apiKey: { name: "Google account sign-in", resolve: async () => ({ auth: {}, source: "agy CLI" }) } },
		models: ANTIGRAVITY_MODELS, api: { stream, streamSimple: stream },
	});
	// Read the list on every call so a refresh shows without rebuilding the provider.
	return { ...provider, getModels: currentAntigravityModels, getAllModels: currentAntigravityModels };
}
