import { Button } from "@/components/ui/button";

const RADIUS = 28;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** The open break offer as a card in the dock, in place of the composer
 *  (plan 023): a static ring with the break length, the learning-time line,
 *  and Take / Keep going. */
export function BreakDock({
	lengthMinutes,
	learningMinutes,
	oneMoreQuestion,
	busy,
	error,
	onTake,
	onSkip,
}: {
	lengthMinutes: number;
	learningMinutes?: number;
	oneMoreQuestion?: boolean;
	busy: boolean;
	error?: string;
	onTake: () => void;
	onSkip: () => void;
}) {
	return (
		<div data-testid="break-dock" className="flex items-center gap-4 px-4 py-3">
			<div className="relative flex size-16 shrink-0 items-center justify-center">
				<svg className="absolute inset-0 size-full -rotate-90" viewBox="0 0 64 64" aria-hidden>
					<circle
						cx="32" cy="32" r={RADIUS} fill="none" strokeWidth="2"
						className="stroke-primary"
						strokeDasharray={CIRCUMFERENCE}
						strokeDashoffset={0}
					/>
				</svg>
				<span className="font-ui text-sm font-medium tabular-nums">{`${lengthMinutes}:00`}</span>
			</div>
			<div className="flex min-w-0 flex-1 flex-col gap-1">
				<p className="font-ui text-sm font-medium">Time for a short break</p>
				{learningMinutes !== undefined && (
					<p className="text-xs text-muted-foreground">{`You've been learning for ${learningMinutes} min.`}</p>
				)}
				<div className="mt-1 flex flex-wrap items-center gap-2">
					<Button type="button" size="sm" disabled={busy} onClick={onTake}>
						{`Take a ${lengthMinutes} min break`}
					</Button>
					<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onSkip}>
						{oneMoreQuestion ? "Answer it first" : "Keep going"}
					</Button>
				</div>
				{error && (
					<p data-testid="break-dock-error" className="text-xs text-destructive">
						{error}
					</p>
				)}
			</div>
		</div>
	);
}
