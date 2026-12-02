import assert from "node:assert/strict";
import { it } from "node:test";

import { formatGap, formatHitRate, formatThousands, formatTokens, hitRateColor } from "../format.ts";

void it("preserves the status bar token formatting boundaries", () => {
	assert.deepEqual(
		[0, 999, 1_000, 1_999, 9_999, 10_000, 10_500, 999_999, 1_000_000, 1_234_567, 9_999_999, 10_000_000, 12_345_678].map(formatTokens),
		["0", "999", "1.0k", "2.0k", "10.0k", "10k", "11k", "1000k", "1.0M", "1.2M", "10.0M", "10M", "12M"],
	);
});

void it("formats gaps across second, minute, hour, and day boundaries", () => {
	assert.deepEqual(
		[0, 8_000, 59_999, 60_000, 125_000, 3_599_999, 3_600_000, 3_780_000, 86_399_999, 86_400_000, 90_000_000].map(formatGap),
		["0s", "8s", "59s", "1m00s", "2m05s", "59m59s", "1h00m", "1h03m", "23h59m", "1d00h", "1d01h"],
	);
});

void it("formats token counts with thousands separators", () => {
	assert.equal(formatThousands(0), "0");
	assert.equal(formatThousands(999), "999");
	assert.equal(formatThousands(50_377), "50,377");
	assert.equal(formatThousands(1_234_567), "1,234,567");
	assert.equal(formatThousands(-50_377), "-50,377");
});

void it("formats hit rates and preserves the existing color boundaries", () => {
	assert.equal(formatHitRate(undefined), "–");
	assert.equal(formatHitRate(0), "0%");
	assert.equal(formatHitRate(0.904), "90%");
	assert.equal(formatHitRate(1), "100%");
	assert.deepEqual([90, 80, 79, 50, 49].map(hitRateColor), ["success", "success", "warning", "warning", "error"]);
});
