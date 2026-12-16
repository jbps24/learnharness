import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream, type AssistantMessage, type AssistantMessageEvent, type Api, type SimpleStreamOptions, type StreamFunction, type Tool, type JsonObject } from "@earendil-works/pi-ai";
import { externalCliEnv } from "../../core/auth-env.ts";
import { toClaudeInput } from "../claude-code/transcript.ts";
import { AGY_STRIPPED_ENV, getAntigravityBinary } from "./binary.ts";
import { agyResumableLink, deleteLink, fingerprint, isSafeChatId, workspaceFor, writeLink } from "./link.ts";
import { currentAntigravityModels } from "./provider.ts";
import { AGY_MAX_INPUT_BYTES, antigravityTooLargeMessage, buildAntigravityPrompt, buildAntigravityResumePrompt } from "./request.ts";

export const AGY_SESSION_SETTINGS = {
	useG1Credits: false,
	permissions: { deny: ["command(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "mcp(*)"] },
};

// The CLI generates an action envelope. Pi executes the declared harness tools,
// including questions that wait for the learner, then supplies results next turn.
// No shell/MCP tools or global permission changes are needed.
export function actionSchema(tools: Tool[]) {
	return {
		type: "object", additionalProperties: false,
		properties: {
			text: { type: "string" },
			toolCalls: { type: "array", maxItems: tools.length ? 16 : 0, items: {
				type: "object", additionalProperties: false,
				properties: { name: { type: "string", ...(tools.length ? { enum: tools.map((t) => t.name) } : {}) }, arguments: { type: "object", additionalProperties: true } },
				required: ["name", "arguments"],
			} },
		}, required: ["text", "toolCalls"],
	};
}

export function parseActions(value: unknown, tools: Tool[]): { text: string; toolCalls: { name: string; arguments: JsonObject }[] } {
	if (!value || typeof value !== "object") throw new Error("Antigravity returned no structured action output.");
	const raw = value as Record<string, unknown>;
	if (typeof raw.text !== "string" || !Array.isArray(raw.toolCalls) || raw.toolCalls.length > 16) throw new Error("Antigravity returned an invalid action envelope.");
	const toolCalls = raw.toolCalls.map((call: unknown) => {
		if (!call || typeof call !== "object") throw new Error("Antigravity returned an invalid tool call.");
		const c = call as Record<string, unknown>;
		if (typeof c.name !== "string" || !tools.some((t) => t.name === c.name) || !c.arguments || typeof c.arguments !== "object" || Array.isArray(c.arguments)) throw new Error("Antigravity requested an undeclared or invalid harness tool.");
		return { name: c.name, arguments: c.arguments as JsonObject };
	});
	return { text: raw.text, toolCalls };
}

/** The turn's error when agy returned no answer on the retry either. */
export const ANTIGRAVITY_NO_ANSWER = "The Antigravity model did not finish its answer (twice). Try again or choose another model.";

/** The model the one retry after an unusable run goes to. */
export const ANTIGRAVITY_FALLBACK_MODEL = "claude-sonnet-5-5";

/** True when agy's prose continues the transcript with turns it made up. */
export function inventedTurns(response: unknown): boolean {
	return typeof response === "string" && /^\[(user|assistant|tool call [^\]\n]+|tool result [^\]\n]+)\]/m.test(response);
}

/** Chats with a run in flight. A second run for the same chat cannot share the
 *  chat's workspace or agy conversation, so it replays in full from a temporary
 *  folder and leaves the link alone. */
const chatsInFlight = new Set<string>();

type Built = { prompt: string; images: { path: string; data: string }[] };

/** What one agy run reported: its result event, the usage of the last
 *  model call in its step_update events (result.usage is cumulative over the conversation, so it
 *  is not used) and the id of the conversation it ran in. */
type AgyRun = { result: Record<string, unknown>; usage: Record<string, number>; conversationId?: string };

export type RunAntigravity =(binary: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcessWithoutNullStreams;

export function createAntigravityStream(run: RunAntigravity = (binary, args, options) => spawn(binary, args, { ...options, stdio: "pipe" }), findBinary = getAntigravityBinary): StreamFunction<Api, SimpleStreamOptions> {
	return (model, context, options = {}) => {
		const stream = createAssistantMessageEventStream();
		const message: AssistantMessage = {
			role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, stopReason: "pending", timestamp: Date.now(),
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		};
		void (async () => {
			let terminal: AssistantMessageEvent | undefined;
			let tempDir: string | undefined;
			let ownedChat: string | undefined;
			const staged: string[] = [];
			let child: ChildProcessWithoutNullStreams | undefined;
			let killTimer: NodeJS.Timeout | undefined;
			const abort = () => {
				child?.kill("SIGTERM");
				killTimer = setTimeout(() => child?.kill("SIGKILL"), 2000);
				killTimer.unref();
			};
			try {
				if (options.signal?.aborted) throw new Error("Request was aborted");
				const binary = findBinary();
				if (!binary) throw new Error("Antigravity CLI not found. Install agy and sign in with your Google account.");
				// A chat's run uses the chat's fixed workspace, so its agy conversation can be
				// resumed. Any other run (no or unsafe session id, or a second run for a chat
				// already running) gets a temporary folder and no link.
				const chatId = options.sessionId && isSafeChatId(options.sessionId) && !chatsInFlight.has(options.sessionId) ? options.sessionId : undefined;
				let workdir: string;
				if (chatId) {
					chatsInFlight.add(chatId);
					ownedChat = chatId;
					workdir = workspaceFor(chatId);
				} else {
					workdir = tempDir = await mkdtemp(join(tmpdir(), "learnharness-agy-"));
					await mkdir(join(/* turbopackIgnore: true */ workdir, ".agents"));
					// Workspace MCP configuration prevents automatic project server imports.
					await writeFile(join(/* turbopackIgnore: true */ workdir, ".agents", "mcp_config.json"), '{"mcpServers":{}}', { mode: 0o600 });
				}
				const input = toClaudeInput(context.messages);
				const conversation = context.messages.filter((m) => m.role !== "system");
				const imagePath = (index: number, ext: string) => join(/* turbopackIgnore: true */ workdir, `input-${index}.${ext}`);
				// Resume the chat's agy conversation only when it was built from exactly this
				// model, system prompt, tools and message prefix. The message after the prefix
				// is agy's own reply, so only what follows it is sent.
				const stored = agyResumableLink(chatId, model.id, input.systemPrompt, input.tools, conversation);
				const sent = stored?.messageCount ?? 0;
				const resumeFrom = stored && sent + 1 < conversation.length ? stored : null;
				const settingsFor = (images: Built["images"]) => ({ ...AGY_SESSION_SETTINGS, permissions: { ...AGY_SESSION_SETTINGS.permissions,
					deny: [...AGY_SESSION_SETTINGS.permissions.deny, ...(images.length ? [] : ["read_file(*)"])],
					allow: images.length ? [`read_file(${workdir}/)`] : [],
				} });
				// Writes the request's images and prompt file; they are removed after the run.
				const stage = async (built: Built) => {
					// Backstop: agy would silently cut the newest turns past its cap.
					const bytes = Buffer.byteLength(built.prompt);
					if (bytes > AGY_MAX_INPUT_BYTES) throw new Error(antigravityTooLargeMessage(bytes));
					for (const image of built.images) {
						staged.push(image.path);
						await writeFile(image.path, Buffer.from(image.data, "base64"), { mode: 0o600 });
					}
					const promptFile = join(/* turbopackIgnore: true */ workdir, "request.txt");
					staged.push(promptFile);
					await writeFile(promptFile, built.prompt, { mode: 0o600 });
					return built;
				};
				const argsFor = (modelId: string, effort: string | null | undefined, images: Built["images"], conversationId?: string) => ["--input-format", "stream-json", "--output-format", "stream-json", "--disable-slash-commands",
					"--settings", JSON.stringify(settingsFor(images)), "--json-schema", JSON.stringify(actionSchema(input.tools)), "--print-timeout", "5m",
					...(modelId === "default" ? [] : ["--model", modelId]),
					...(effort ? ["--effort", effort] : []),
					...(conversationId ? ["--conversation", conversationId] : []),
				];
				// Pi has already clamped reasoning to this model's supported levels.
				const effort = options.reasoning && model.thinkingLevelMap?.[options.reasoning];
				const fallbackMap = currentAntigravityModels().find((m) => m.id === ANTIGRAVITY_FALLBACK_MODEL)?.thinkingLevelMap;
				const fallbackLevel = options.reasoning === "xhigh" || options.reasoning === "max" ? "high" : options.reasoning;
				const fallbackEffort = fallbackLevel && fallbackMap?.[fallbackLevel];
				const first = await stage(resumeFrom ? buildAntigravityResumePrompt(conversation.slice(sent + 1), imagePath) : buildAntigravityPrompt(input, imagePath));
				if (options.signal?.aborted) throw new Error("Request was aborted");
				const env = externalCliEnv();
				// Use the CLI's saved account; never select API-key/ADC auth from the app environment.
				for (const name of AGY_STRIPPED_ENV) delete env[name];
				options.signal?.addEventListener("abort", abort, { once: true });
				stream.push({ type: "start", partial: message });
				const attempt = (runArgs: string[], prompt: string) => new Promise<AgyRun>((resolve, reject) => {
					child = run(binary, runArgs, { cwd: workdir, env });
					let stdout = "", stderr = "";
					child!.stdout.setEncoding("utf8").on("data", (chunk: string) => {
						stdout += chunk;
						if (stdout.length > 16 * 1024 * 1024) { abort(); reject(new Error("Antigravity output exceeded 16 MiB.")); }
					});
					child!.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-8192); });
					child!.once("error", reject);
					child!.stdin.on("error", reject);
					child!.once("close", (code) => {
						if (options.signal?.aborted) return reject(new Error("Request was aborted"));
						try {
							const events = stdout.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
							const result = events.findLast((e) => e.event === "result")?.result as Record<string, unknown> | undefined;
							if (code !== 0 || !result || result.status !== "SUCCESS") throw new Error(typeof result?.error === "string" ? result.error : stderr || "Antigravity ended without a successful result.");
							const usage: Record<string, number> = {};
							const lastCall = events.findLast((e) => {
								const u = (e.step_update as Record<string, unknown> | undefined)?.usage;
								return e.event === "step_update" && !!u && typeof u === "object";
							});
							const lastUsage = (lastCall?.step_update as Record<string, unknown> | undefined)?.usage as Record<string, unknown> | undefined;
							for (const key of ["input_tokens", "output_tokens", "cache_read_tokens"]) {
								const value = lastUsage?.[key];
								usage[key] = typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
							}
							const init = events.find((e) => e.event === "init");
							resolve({ result, usage, conversationId: typeof init?.conversation_id === "string" && init.conversation_id ? init.conversation_id : undefined });
						} catch (error) { reject(error); }
					});
					child!.stdin.end(JSON.stringify({ event: "user", message: { content: prompt } }) + "\n");
				});
				const envelopeText = (e: Record<string, unknown>) => {
					const so = e.structured_output;
					return so && typeof so === "object" && typeof (so as { text?: unknown }).text === "string" ? (so as { text: string }).text : undefined;
				};
				const unusable = (e: Record<string, unknown>) => e.structured_output == null || inventedTurns(e.response) || inventedTurns(envelopeText(e));
				let trimmedRetry = false;
					let final = await attempt(argsFor(model.id, effort, first.images, resumeFrom?.conversationId), first.prompt);
				const firstRun = final;
				// A run is unusable for three reasons: Gemini sometimes writes its answer
				// as prose and never calls agy's finish tool (worst when the prose runs
				// into the print timeout; agy still reports SUCCESS, just without
				// structured output), or its prose invents transcript turns ("[user]",
				// "[tool result ..."), or a tool call or turn is written into the
				// envelope's text ("[tool call explain] {...}"). One retry goes to the fallback model, Claude
				// Sonnet 5.5, recorded as the message's model. It starts a new agy
				// conversation with the full replay, so the chat's link is dropped first.
				if (unusable(final.result)) {
					if (ownedChat) deleteLink(ownedChat);
					if (options.signal?.aborted) throw new Error("Request was aborted");
					let built = buildAntigravityPrompt(input, imagePath);
						// Over the cap: leave out the oldest messages after the leading context
						// (everything before the first assistant message), an assistant message
						// together with its tool results, until the prompt fits.
						if (Buffer.byteLength(built.prompt) > AGY_MAX_INPUT_BYTES) {
							trimmedRetry = true;
							let start = conversation.findIndex((m) => m.role === "assistant");
							if (start === -1) start = conversation.length;
							const leading = conversation.slice(0, start);
							// The newest message (or trailing tool call with its results) always stays.
							while (start < conversation.length - 1) {
								let next = start + 1;
								while (next < conversation.length - 1 && conversation[next]!.role !== "assistant") next++;
								if (conversation[next]!.role === "toolResult") break;
								start = next;
								const trimmed = toClaudeInput([...leading, ...conversation.slice(start)]);
								built = buildAntigravityPrompt({ ...trimmed, systemPrompt: input.systemPrompt, tools: input.tools }, imagePath);
								if (Buffer.byteLength(built.prompt) <= AGY_MAX_INPUT_BYTES) break;
							}
						}
						const replay = await stage(built);
					final = await attempt(argsFor(ANTIGRAVITY_FALLBACK_MODEL, fallbackEffort, replay.images), replay.prompt);
					if (unusable(final.result)) throw new Error(ANTIGRAVITY_NO_ANSWER);
					message.model = ANTIGRAVITY_FALLBACK_MODEL;
				}
				const actions = parseActions(final.result.structured_output, input.tools);
				// A trimmed retry's agy conversation holds less than the fingerprint claims: no link.
				if (ownedChat && !trimmedRetry) {
					const conversationId = final.conversationId ?? (final === firstRun ? resumeFrom?.conversationId : undefined);
					if (conversationId) writeLink(ownedChat, { conversationId, fingerprint: fingerprint(input.systemPrompt, input.tools, conversation), model: message.model, messageCount: conversation.length });
				}
				const count = (key: string) => Math.max(0, final.usage[key] ?? 0);
				message.usage.input = count("input_tokens");
				message.usage.output = count("output_tokens");
				message.usage.cacheRead = count("cache_read_tokens");
				message.usage.totalTokens = message.usage.input + message.usage.output + message.usage.cacheRead;
				if (actions.text) {
					const contentIndex = message.content.length;
					message.content.push({ type: "text", text: actions.text });
					stream.push({ type: "text_start", contentIndex, partial: message });
					stream.push({ type: "text_delta", contentIndex, delta: actions.text, partial: message });
					stream.push({ type: "text_end", contentIndex, content: actions.text, partial: message });
				}
				for (const call of actions.toolCalls) {
					const contentIndex = message.content.length;
					const toolCall = { type: "toolCall" as const, id: randomUUID(), ...call };
					message.content.push(toolCall);
					stream.push({ type: "toolcall_start", contentIndex, partial: message });
					stream.push({ type: "toolcall_end", contentIndex, toolCall, partial: message });
				}
				message.stopReason = actions.toolCalls.length ? "toolUse" : "stop";
				terminal = { type: "done", reason: message.stopReason, message };
			} catch (error) {
				message.stopReason = options.signal?.aborted ? "aborted" : "error";
				message.errorMessage = error instanceof Error ? error.message : String(error);
				terminal = { type: "error", reason: message.stopReason, error: message };
			} finally {
				options.signal?.removeEventListener("abort", abort);
				if (killTimer) clearTimeout(killTimer);
				if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
				if (ownedChat) chatsInFlight.delete(ownedChat);
				if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
				for (const file of staged) await rm(file, { force: true }).catch(() => {});
				if (terminal) stream.push(terminal);
				stream.end();
			}
		})();
		return stream;
	};
}

export const streamAntigravity = createAntigravityStream();
