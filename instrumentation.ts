/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		// Node's 250 ms per-address default abandons slow IPv4 connects on DNS64 networks with no IPv6 route.
		(await import("node:net")).setDefaultAutoSelectFamilyAttemptTimeout(2000);
		const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
		initializeModelCatalog();
		// agy model check (plan 058): never awaited, so start-up does not wait for the CLI.
		const { initializeAntigravityModels, refreshAntigravityModels } = await import("./src/server/antigravity-models.ts");
		initializeAntigravityModels();
		void refreshAntigravityModels().catch(() => undefined);
		const { initializePlugins } = await import("./src/server/plugins.ts");
		try { await initializePlugins(); }
		catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }
		// Quitting ends a running break (plan 027 part 2): sweep once at startup
		// (crash / force quit), and on SIGTERM / SIGINT before exiting as before.
		const { endRunningBreaks } = await import("./src/server/break-shutdown.ts");
		try { endRunningBreaks(Date.now()); }
		catch (error) { console.error("[break-shutdown] Startup sweep failed:", error); }
		for (const signal of ["SIGTERM", "SIGINT"] as const) {
			process.once(signal, () => {
				try { endRunningBreaks(Date.now()); }
				catch (error) { console.error("[break-shutdown] Could not end running breaks:", error); }
				process.exit(0);
			});
		}
	}
}
