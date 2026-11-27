import { Button } from "@/components/ui/button";

/** The open detail-pass offer as a card in the dock, in place of the composer
 *  (plan 024 part 5): Start detail pass / Keep going in overview. */
export function PassDock({
	busy,
	error,
	onStartDetail,
	onStay,
}: {
	busy: boolean;
	error?: string;
	onStartDetail: () => void;
	onStay: () => void;
}) {
	return (
		<div data-testid="pass-dock" className="flex flex-col gap-1 px-4 py-3">
			<p className="font-ui text-sm font-medium">Ready for the detail pass?</p>
			<p className="text-xs text-muted-foreground">The overview is done. The detail pass goes through every node in full.</p>
			<div className="mt-1 flex flex-wrap items-center gap-2">
				<Button type="button" size="sm" disabled={busy} onClick={onStartDetail}>
					Start detail pass
				</Button>
				<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onStay}>
					Keep going in overview
				</Button>
			</div>
			{error && (
				<p data-testid="pass-dock-error" className="text-xs text-destructive">
					{error}
				</p>
			)}
		</div>
	);
}
