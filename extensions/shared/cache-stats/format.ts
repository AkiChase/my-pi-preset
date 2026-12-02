import type { ThemeColor } from "@earendil-works/pi-coding-agent";

/** Match pi's own footer token formatting so the numbers stay recognizable. */
export function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
	return `${Math.round(count / 1000000)}M`;
}

export function formatGap(ms: number): string {
	const seconds = Math.max(0, Math.floor(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	if (seconds < 3600) {
		const minutes = Math.floor(seconds / 60);
		return `${minutes}m${String(seconds % 60).padStart(2, "0")}s`;
	}
	if (seconds < 86400) {
		const hours = Math.floor(seconds / 3600);
		return `${hours}h${String(Math.floor((seconds % 3600) / 60)).padStart(2, "0")}m`;
	}
	const days = Math.floor(seconds / 86400);
	return `${days}d${String(Math.floor((seconds % 86400) / 3600)).padStart(2, "0")}h`;
}

export function formatThousands(n: number): string {
	return n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function formatHitRate(hitRate: number | undefined): string {
	return hitRate === undefined ? "–" : `${(hitRate * 100).toFixed(0)}%`;
}

/** Hit-rate coloring, shared by the request field and the cache chip. */
export function hitRateColor(percent: number): ThemeColor {
	if (percent >= 80) return "success";
	if (percent >= 50) return "warning";
	return "error";
}
