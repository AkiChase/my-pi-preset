import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const CONFIG_FILENAME = "cost-display.json";

export interface CostDisplayConfig {
	readonly currency: string;
	readonly symbol: string;
	readonly rate: number;
}

export const CURRENCY_PRESETS: Readonly<Record<string, CostDisplayConfig>> = Object.freeze({
	USD: Object.freeze({ currency: "USD", symbol: "$", rate: 1 }),
	CNY: Object.freeze({ currency: "CNY", symbol: "¥", rate: 7 }),
});

export const DEFAULT_COST_DISPLAY: CostDisplayConfig = CURRENCY_PRESETS.USD;

const ALLOWED_KEYS = new Set(["currency", "symbol", "rate"]);

function getConfigDir(): string {
	return process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
}

function sanitizeSymbol(raw: string): string {
	return raw
		.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
		.replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
		.trim();
}

export function loadCostDisplayConfig(agentDir = getConfigDir()): {
	config: CostDisplayConfig;
	warnings: string[];
	path: string | undefined;
} {
	const warnings: string[] = [];
	const path = join(agentDir, CONFIG_FILENAME);
	let raw: Record<string, unknown> = {};
	let found = false;
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
		found = true;
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			raw = parsed as Record<string, unknown>;
		} else {
			warnings.push(`${path}: expected a JSON object — using default`);
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			warnings.push(`${path}: ${String(error)}`);
		}
	}

	for (const key of Object.keys(raw)) {
		if (!ALLOWED_KEYS.has(key)) warnings.push(`${path}: unknown key "${key}"`);
	}

	let currency = DEFAULT_COST_DISPLAY.currency;
	if (raw.currency !== undefined) {
		if (typeof raw.currency === "string" && raw.currency.trim() !== "") {
			currency = raw.currency.trim().toUpperCase();
		} else {
			warnings.push("currency: expected a non-empty string — using default");
		}
	}

	const base = CURRENCY_PRESETS[currency] ?? DEFAULT_COST_DISPLAY;

	let symbol = base.symbol;
	if (raw.symbol !== undefined) {
		if (typeof raw.symbol === "string") {
			const cleaned = sanitizeSymbol(raw.symbol);
			if (cleaned) symbol = cleaned;
			else warnings.push("symbol: expected a non-empty printable string — using default");
		} else {
			warnings.push("symbol: expected a string — using default");
		}
	}

	let rate = base.rate;
	if (raw.rate !== undefined) {
		if (typeof raw.rate === "number" && Number.isFinite(raw.rate) && raw.rate > 0) {
			rate = raw.rate;
		} else {
			warnings.push("rate: expected a positive finite number — using default");
		}
	}

	return {
		config: Object.freeze({ currency, symbol, rate }),
		warnings,
		path: found ? path : undefined,
	};
}

export function convertCost(usdCost: number, config: CostDisplayConfig = DEFAULT_COST_DISPLAY): number {
	return usdCost * config.rate;
}

export function formatStatusBarCost(
	usdCost: number,
	config: CostDisplayConfig = DEFAULT_COST_DISPLAY,
): { symbol: string; amount: string } {
	const converted = convertCost(usdCost, config);
	const amount = converted >= 1 ? converted.toFixed(2) : converted.toFixed(3);
	return { symbol: config.symbol, amount };
}

export function formatTaskDetailCost(
	usdCost: number | undefined,
	config: CostDisplayConfig = DEFAULT_COST_DISPLAY,
): string {
	if (usdCost === undefined || !Number.isFinite(usdCost) || !(usdCost > 0)) return "";
	const converted = convertCost(usdCost, config);
	return ` · ${config.symbol}${converted < 0.01 ? converted.toFixed(4) : converted.toFixed(2)}`;
}

export function formatApproxCost(
	usdCost: number,
	config: CostDisplayConfig = DEFAULT_COST_DISPLAY,
): string {
	if (!Number.isFinite(usdCost) || !(usdCost > 0)) return "";
	const converted = convertCost(usdCost, config);
	if (converted < 0.0001) return `<${config.symbol}0.0001`;
	if (converted >= 1) return `~${config.symbol}${converted.toFixed(2)}`;
	const rounded = Number(converted.toFixed(4));
	return `~${config.symbol}${rounded.toFixed(Math.max(2, (String(rounded).split(".")[1] ?? "").length))}`;
}
