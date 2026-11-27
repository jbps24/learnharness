export interface PassDividerData {
	pass: "overview" | "detail";
}

/** The transcript's pass marker (plan 024): a dashed rule with a chip, styled like the break divider. */
export function PassDivider({ data }: { data: PassDividerData }) {
	return (
		<div data-testid="pass-divider" className="my-4 flex w-full items-center gap-3">
			<span className="h-0 flex-1 border-t-2 border-dashed border-border/50" aria-hidden />
			<span className="flex items-center gap-2 rounded-full border border-border/80 px-2.5 py-0.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
				{data.pass === "detail" ? "Detail pass" : "Overview pass"}
			</span>
			<span className="h-0 flex-1 border-t-2 border-dashed border-border/50" aria-hidden />
		</div>
	);
}
