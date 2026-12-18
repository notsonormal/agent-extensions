// Pure decisions of the NeuralWatt daily free-energy router. No Pi imports, so
// node --test can load this file directly.

export const PROMO_END_MS = Date.parse("2027-04-01T00:00:00Z");

/** Share of each day's grant kept back for in-flight requests and quota lag. */
export const RESERVE_FRACTION = 0.1;

export const PRIMARY_PROVIDER = "neuralwatt";
export const FALLBACK_PROVIDER = "opencode-go";

export interface DailyFreeEnergy {
	kwh_included: number;
	kwh_used: number;
	kwh_remaining: number;
	reset_at: string;
	model_labels: string[];
}

export interface QuotaSnapshot {
	snapshot_at?: string;
	daily_free_energy: DailyFreeEnergy | null;
}

export type RouteChoice = typeof PRIMARY_PROVIDER | typeof FALLBACK_PROVIDER;

const DEEPSEEK_LABEL = "deepseekv41flash";

function normalizedLabel(value: string): string {
	return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function isDeepSeekCovered(labels: readonly string[]): boolean {
	return labels.some((label) => normalizedLabel(label) === DEEPSEEK_LABEL);
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

export function parseQuota(value: unknown): QuotaSnapshot | null {
	const root = asRecord(value);
	if (!root) return null;
	const snapshotAt = typeof root.snapshot_at === "string" ? root.snapshot_at : undefined;
	if (root.daily_free_energy === null || root.daily_free_energy === undefined) {
		return { snapshot_at: snapshotAt, daily_free_energy: null };
	}
	const free = asRecord(root.daily_free_energy);
	if (!free) return null;
	if (
		!isFiniteNumber(free.kwh_included) ||
		!isFiniteNumber(free.kwh_used) ||
		!isFiniteNumber(free.kwh_remaining)
	) {
		return null;
	}
	if (typeof free.reset_at !== "string") return null;
	if (!Array.isArray(free.model_labels) || !free.model_labels.every((label) => typeof label === "string")) {
		return null;
	}
	return {
		snapshot_at: snapshotAt,
		daily_free_energy: {
			kwh_included: free.kwh_included,
			kwh_used: free.kwh_used,
			kwh_remaining: free.kwh_remaining,
			reset_at: free.reset_at,
			model_labels: [...free.model_labels],
		},
	};
}

export interface RouteDecisionInput {
	quota: QuotaSnapshot | null;
	nowMs: number;
}

export function decideRoute(input: RouteDecisionInput): RouteChoice {
	if (input.nowMs >= PROMO_END_MS) return FALLBACK_PROVIDER;
	const free = input.quota?.daily_free_energy;
	if (!free) return FALLBACK_PROVIDER;
	if (!isDeepSeekCovered(free.model_labels)) return FALLBACK_PROVIDER;
	if (!(free.kwh_included > 0)) return FALLBACK_PROVIDER;
	if (!(free.kwh_remaining > free.kwh_included * RESERVE_FRACTION)) return FALLBACK_PROVIDER;
	return PRIMARY_PROVIDER;
}
