// neuralwatt-daily — virtual DeepSeek model for NeuralWatt's daily free energy.
//
// Virtual:  nw-daily/deepseek-v4.1-flash
// Primary:  neuralwatt/deepseek-v4.1-flash
// Fallback: opencode-go/deepseek-v4.1-flash

import * as path from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";

import { QuotaCache } from "./cache.ts";
import {
	decideRoute,
	FALLBACK_PROVIDER,
	parseQuota,
	PRIMARY_PROVIDER,
	type QuotaSnapshot,
} from "./quota.ts";

export const PROVIDER = "nw-daily";
export const MODEL_ID = "deepseek-v4.1-flash";

const PRIMARY = { provider: PRIMARY_PROVIDER, id: MODEL_ID } as const;
const FALLBACK = { provider: FALLBACK_PROVIDER, id: MODEL_ID } as const;
const QUOTA_URL = "https://api.neuralwatt.com/v1/quota";
const FETCH_TIMEOUT_MS = 2_000;

async function fetchQuota(apiKey: string, signal?: AbortSignal): Promise<QuotaSnapshot | null> {
	const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
	const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
	try {
		const response = await fetch(QUOTA_URL, {
			headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
			signal: combined,
		});
		if (!response.ok) return null;
		return parseQuota(await response.json());
	} catch {
		return null;
	}
}

async function neuralwattKey(ctx: ExtensionContext): Promise<string | undefined> {
	try {
		const auth = await ctx.modelRegistry.getProviderAuth(PRIMARY.provider);
		return auth?.auth.apiKey ?? process.env.NEURALWATT_API_KEY;
	} catch {
		return process.env.NEURALWATT_API_KEY;
	}
}

export default function (pi: ExtensionAPI): void {
	const cache = new QuotaCache({ file: path.join(getAgentDir(), "neuralwatt-daily-quota.json") });

	async function quotaFor(ctx: ExtensionContext, signal?: AbortSignal): Promise<QuotaSnapshot | null> {
		const apiKey = await neuralwattKey(ctx);
		if (!apiKey) return null;
		return cache.get({ signal, fetch: (s) => fetchQuota(apiKey, s) });
	}

	pi.registerVirtualModel({
		provider: PROVIDER,
		id: MODEL_ID,
		name: "DeepSeek V4.1 Flash (NW daily)",
		thinkingLevels: ["low", "high", "max"],
		contextWindow: 1_000_000,
		maxTokens: 32_768,
		async route(request, ctx) {
			const primary = ctx.modelRegistry.find(PRIMARY.provider, PRIMARY.id);
			const fallback = ctx.modelRegistry.find(FALLBACK.provider, FALLBACK.id);
			const retryAfterPrimary = request.reason === "retry" && request.failed?.model.provider === PRIMARY.provider;

			if (retryAfterPrimary && fallback) {
				return { model: fallback, thinkingLevel: request.thinkingLevel };
			}
			const quota = primary ? await quotaFor(ctx, request.signal) : null;
			const choice = decideRoute({ quota, nowMs: Date.now() });
			if (choice === PRIMARY_PROVIDER && primary) {
				return { model: primary, thinkingLevel: request.thinkingLevel };
			}
			if (fallback) {
				return { model: fallback, thinkingLevel: request.thinkingLevel };
			}
			throw new Error(
				`neuralwatt-daily: fallback ${FALLBACK.provider}/${FALLBACK.id} is not in the catalog; refusing to spend NeuralWatt credit`,
			);
		},
	});
}
