import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	CONFIG_FILENAME,
	CURRENCY_PRESETS,
	DEFAULT_COST_DISPLAY,
	convertCost,
	formatApproxCost,
	formatStatusBarCost,
	formatTaskDetailCost,
	loadCostDisplayConfig,
} from "../cost-display.ts";
import { formatCost } from "../../agent-tasks/src/activity.ts";

function withTempDir(run: (dir: string) => void) {
	const dir = mkdtempSync(join(tmpdir(), "cost-display-test-"));
	try {
		run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

void it("defaults silently to USD when cost-display.json is absent", () => withTempDir(dir => {
	const result = loadCostDisplayConfig(dir);
	assert.deepEqual(result.config, DEFAULT_COST_DISPLAY);
	assert.deepEqual(result.warnings, []);
	assert.equal(result.path, undefined);
}));

void it("loads CNY preset and allows explicit rate/symbol overrides", () => withTempDir(dir => {
	const file = join(dir, CONFIG_FILENAME);
	writeFileSync(file, JSON.stringify({ currency: "cny" }));
	const preset = loadCostDisplayConfig(dir);
	assert.deepEqual(preset.config, { currency: "CNY", symbol: "¥", rate: 7 });
	assert.deepEqual(preset.warnings, []);
	assert.equal(preset.path, file);

	writeFileSync(file, JSON.stringify({ currency: "CNY", rate: 7.25 }));
	const customRate = loadCostDisplayConfig(dir);
	assert.deepEqual(customRate.config, { currency: "CNY", symbol: "¥", rate: 7.25 });
	assert.deepEqual(customRate.warnings, []);

	writeFileSync(file, JSON.stringify({ currency: "eur", symbol: "€", rate: 0.92 }));
	const customCurrency = loadCostDisplayConfig(dir);
	assert.deepEqual(customCurrency.config, { currency: "EUR", symbol: "€", rate: 0.92 });
	assert.deepEqual(customCurrency.warnings, []);
}));

void it("falls back safely and collects warnings on malformed or invalid config values", () => withTempDir(dir => {
	const file = join(dir, CONFIG_FILENAME);
	writeFileSync(file, "{bad json");
	const malformed = loadCostDisplayConfig(dir);
	assert.deepEqual(malformed.config, DEFAULT_COST_DISPLAY);
	assert.equal(malformed.warnings.length, 1);

	writeFileSync(file, JSON.stringify([1, 2, 3]));
	const nonObject = loadCostDisplayConfig(dir);
	assert.deepEqual(nonObject.config, DEFAULT_COST_DISPLAY);
	assert.equal(nonObject.warnings.length, 1);

	writeFileSync(file, JSON.stringify({
		currency: "CNY",
		rate: -3,
		symbol: "\u001b[31m\n\t",
		extra: true,
	}));
	const invalidFields = loadCostDisplayConfig(dir);
	assert.deepEqual(invalidFields.config, { currency: "CNY", symbol: "¥", rate: 7 });
	assert.equal(invalidFields.warnings.length, 3);
}));

void it("strips ANSI sequences and control characters from custom symbols", () => withTempDir(dir => {
	writeFileSync(join(dir, CONFIG_FILENAME), JSON.stringify({
		currency: "CNY",
		symbol: " \u001b[31mRMB\u001b[0m\n ",
	}));
	const result = loadCostDisplayConfig(dir);
	assert.equal(result.config.symbol, "RMB");
	assert.deepEqual(result.warnings, []);
}));

void it("formats status-bar, task-ui detail and agent-tasks costs consistently in USD and CNY", () => {
	const cny = CURRENCY_PRESETS.CNY;
	assert.equal(convertCost(0.5, cny), 3.5);

	assert.deepEqual(formatStatusBarCost(0.1234), { symbol: "$", amount: "0.123" });
	assert.deepEqual(formatStatusBarCost(1.5), { symbol: "$", amount: "1.50" });
	assert.deepEqual(formatStatusBarCost(0.2, cny), { symbol: "¥", amount: "1.40" });
	assert.deepEqual(formatStatusBarCost(0.05, cny), { symbol: "¥", amount: "0.350" });

	assert.equal(formatTaskDetailCost(undefined), "");
	assert.equal(formatTaskDetailCost(0), "");
	assert.equal(formatTaskDetailCost(0.005), " · $0.0050");
	assert.equal(formatTaskDetailCost(0.034), " · $0.03");
	assert.equal(formatTaskDetailCost(0.034, cny), " · ¥0.24");
	assert.equal(formatTaskDetailCost(0.001, cny), " · ¥0.0070");

	assert.equal(formatApproxCost(0), "");
	assert.equal(formatApproxCost(0.00001), "<$0.0001");
	assert.equal(formatApproxCost(0.00001, cny), "<¥0.0001");
	assert.equal(formatApproxCost(0.0042), "~$0.0042");
	assert.equal(formatApproxCost(0.2, cny), "~¥1.40");
	assert.equal(formatCost(0.2, cny), "~¥1.40");
	assert.equal(formatCost(0.0042), "~$0.0042");
});
