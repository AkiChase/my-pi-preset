import { highlightCode, type Theme, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import {
  Container,
  getCapabilities,
  getCellDimensions,
  Image,
  Markdown,
  MouseRegion,
  Text,
  type Component,
  type ImageDimensions,
  type MarkdownTheme,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import type { CardField } from "../beautify/card-primitives.ts";
import { clean, clip, middlePath, wrap } from "../beautify/layout.ts";
import { createToolCardRenderers } from "../beautify/tool-card.ts";
import { numbered } from "../beautify/tools/shared.ts";
import type { RenderContext } from "../beautify/types.ts";
import { argText } from "../shared/tool-arguments.ts";
import { loadPresentPreview, type LoadedPreview, type LoadPreviewOptions } from "./loader.ts";
import {
  COMPACT_IMAGE_HEIGHT_CELLS,
  COMPACT_IMAGE_WIDTH_CELLS,
  FIT_IMAGE_HEIGHT_CELLS,
  formatBytes,
  formatLineRange,
  type PresentFileDetails,
} from "./schema.ts";

export interface PresentRendererOptions {
  isActive?: () => boolean;
  loadPreview?: (details: PresentFileDetails) => Promise<LoadedPreview>;
  loadOptions?: LoadPreviewOptions;
}

const BODY_STATE_KEY = "present.file.body";

function isPresentDetails(value: unknown): value is PresentFileDetails {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return record.version === 1
    && typeof record.path === "string"
    && typeof record.resolvedPath === "string"
    && (record.kind === "image" || record.kind === "markdown" || record.kind === "code" || record.kind === "text")
    && typeof record.fileBytes === "number";
}

function chooseLessDistortedCellCount(upperCount: number, idealCount: number): number {
  if (upperCount <= 1) return upperCount;
  const lowerCount = upperCount - 1;
  const upperDistortion = Math.max(upperCount / idealCount, idealCount / upperCount);
  const lowerDistortion = Math.max(lowerCount / idealCount, idealCount / lowerCount);
  return lowerDistortion < upperDistortion ? lowerCount : upperCount;
}

/** Mirror pi-tui's Image cell-column calculation so click hit-testing stays inside the actual image bounds. */
function renderedImageColumns(
  dims: ImageDimensions,
  availableWidth: number,
  maxWidthCells: number,
  maxHeightCells: number,
  optimizeAspectRatio: boolean,
): number {
  const maxWidth = Math.max(1, Math.min(Math.max(1, availableWidth - 2), Math.floor(maxWidthCells)));
  const maxHeight = Math.max(1, Math.floor(maxHeightCells));
  const cell = getCellDimensions();
  const imageWidth = Math.max(1, dims.widthPx);
  const imageHeight = Math.max(1, dims.heightPx);
  const widthScale = (maxWidth * cell.widthPx) / imageWidth;
  const heightScale = (maxHeight * cell.heightPx) / imageHeight;
  const scale = Math.min(widthScale, heightScale);
  let columns = Math.max(1, Math.min(maxWidth, Math.ceil((imageWidth * scale) / cell.widthPx)));
  let rows = Math.min(maxHeight, Math.max(1, Math.ceil((imageHeight * scale) / cell.heightPx)));
  if (optimizeAspectRatio && widthScale > heightScale) {
    const idealColumns = (rows * cell.heightPx * imageWidth) / (imageHeight * cell.widthPx);
    columns = chooseLessDistortedCellCount(columns, idealColumns);
  }
  return columns;
}

function createMarkdownTheme(theme: Theme): MarkdownTheme {
  return {
    heading: text => theme.bold(theme.fg("mdHeading", text)),
    link: text => theme.fg("mdLink", text),
    linkUrl: text => theme.fg("mdLinkUrl", text),
    code: text => theme.fg("mdCode", text),
    codeBlock: text => theme.fg("mdCodeBlock", text),
    codeBlockBorder: text => theme.fg("mdCodeBlockBorder", text),
    quote: text => theme.italic(theme.fg("mdQuote", text)),
    quoteBorder: text => theme.fg("mdQuoteBorder", text),
    hr: text => theme.fg("mdHr", text),
    listBullet: text => theme.fg("mdListBullet", text),
    bold: text => theme.bold(text),
    italic: text => theme.italic(text),
    strikethrough: text => theme.strikethrough(text),
    underline: text => theme.underline(text),
    highlightCode: (code, lang) => {
      try {
        return highlightCode(code, lang);
      } catch {
        return code.split("\n");
      }
    },
  };
}

function buildStatistics(details: PresentFileDetails): CardField[] {
  const stats: CardField[] = [];
  if (details.kind === "image") {
    stats.push({ label: "image", tone: "muted" });
    if (details.widthPx && details.heightPx) {
      stats.push({ label: `${details.widthPx}×${details.heightPx}`, tone: "muted" });
    }
    stats.push({ label: formatBytes(details.fileBytes), tone: "muted" });
    return stats;
  }

  stats.push({ label: details.kind === "code" && details.language ? details.language : details.kind, tone: "muted" });
  if (details.offset !== undefined || details.limit !== undefined) {
    const start = details.offset ?? 1;
    const range = details.limit !== undefined ? `lines ${start}-${start + details.limit - 1}` : `from line ${start}`;
    stats.push({ label: range, tone: "muted" });
  } else if (details.totalLines !== undefined) {
    stats.push({ label: `${details.totalLines} ${details.totalLines === 1 ? "line" : "lines"}`, tone: "muted" });
  }
  stats.push({ label: formatBytes(details.fileBytes), tone: "muted" });
  return stats;
}

class PresentBody implements Component {
  private details: PresentFileDetails;
  private theme: Theme;
  private ctx: RenderContext;
  private readonly isActive: () => boolean;
  private readonly loadPreview: (details: PresentFileDetails) => Promise<LoadedPreview>;

  private state: "idle" | "loading" | "ready" | "error" = "idle";
  private revision = 0;
  private preview?: LoadedPreview;
  private errorMessage?: string;
  private zoomMode: "compact" | "fit" = "compact";

  private container?: Container;
  private cacheKey = "";
  private cachedLines?: readonly string[];
  private cachedWidth = -1;

  constructor(
    details: PresentFileDetails,
    theme: Theme,
    ctx: RenderContext,
    isActive: () => boolean,
    loadPreview: (details: PresentFileDetails) => Promise<LoadedPreview>,
  ) {
    this.details = details;
    this.theme = theme;
    this.ctx = ctx;
    this.isActive = isActive;
    this.loadPreview = loadPreview;
  }

  update(details: PresentFileDetails, theme: Theme, ctx: RenderContext): void {
    const detailsChanged =
      this.details.resolvedPath !== details.resolvedPath ||
      this.details.offset !== details.offset ||
      this.details.limit !== details.limit ||
      this.details.kind !== details.kind;

    this.details = details;
    this.theme = theme;
    this.ctx = ctx;

    if (!ctx.expanded || detailsChanged) {
      if (this.state !== "idle") {
        this.revision++;
        this.state = "idle";
        this.preview = undefined;
        this.errorMessage = undefined;
      }
      if (detailsChanged) {
        this.zoomMode = "compact";
      }
      this.clearRenderCache();
    }
  }

  invalidate(): void {
    this.clearRenderCache();
  }

  handleMouse(event: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
    if (!this.ctx.expanded || !this.container) return undefined;
    return this.container.handleMouse(event);
  }

  render(width: number): string[] {
    if (width < 1) return [];

    if (!this.ctx.expanded) {
      this.container = undefined;
      if (!this.details.caption) return [];
      const line = clip(clean(this.details.caption), width);
      return line ? [this.theme.fg("muted", line)] : [];
    }

    if (this.state === "idle") {
      this.startLoad();
    }

    const caps = getCapabilities();
    const key = JSON.stringify([
      this.state,
      this.revision,
      this.zoomMode,
      this.theme.name,
      Boolean(caps.images),
      this.details.title ?? "",
      this.details.caption ?? "",
      this.details.path,
      this.errorMessage ?? "",
    ]);

    if (this.cachedLines && this.cachedWidth === width && this.cacheKey === key) {
      return [...this.cachedLines];
    }

    this.cacheKey = key;
    this.cachedWidth = width;
    this.container = this.buildExpandedContainer(width, caps.images);
    const rendered = this.container.render(width);
    this.cachedLines = rendered;
    return [...rendered];
  }

  private clearRenderCache(): void {
    this.container?.invalidate();
    this.container = undefined;
    this.cacheKey = "";
    this.cachedLines = undefined;
    this.cachedWidth = -1;
  }

  private startLoad(): void {
    this.state = "loading";
    const revision = ++this.revision;
    const target = this.details;

    void this.loadPreview(target).then(
      preview => {
        if (!this.isActive() || !this.ctx.expanded || this.revision !== revision) return;
        this.preview = preview;
        this.errorMessage = undefined;
        this.state = "ready";
        this.clearRenderCache();
        try {
          this.ctx.invalidate();
        } catch {
          // Ignore invalidate failures if the host component was unmounted.
        }
      },
      err => {
        if (!this.isActive() || !this.ctx.expanded || this.revision !== revision) return;
        this.preview = undefined;
        const message = err instanceof Error ? err.message : String(err);
        this.errorMessage = clean(message);
        this.state = "error";
        this.clearRenderCache();
        try {
          this.ctx.invalidate();
        } catch {
          // Ignore invalidate failures if the host component was unmounted.
        }
      },
    );
  }

  private buildExpandedContainer(width: number, imageProtocol: ReturnType<typeof getCapabilities>["images"]): Container {
    const container = new Container();
    const { theme, details } = this;
    const supportsImages = Boolean(imageProtocol);

    // Show path line when a custom title replaced the path in the card summary.
    if (details.title) {
      container.addChild(new Text(theme.fg("muted", `path: ${clean(details.path)}`), 0, 0));
    }
    if (details.caption) {
      const captionLines = wrap(clean(details.caption), width).map(line => theme.fg("muted", line)).join("\n");
      if (captionLines) container.addChild(new Text(captionLines, 0, 0));
    }

    if (this.state === "loading") {
      container.addChild(new Text(theme.fg("muted", "Loading preview…"), 0, 0));
      return container;
    }

    if (this.state === "error") {
      const msg = this.errorMessage || "Unable to read file.";
      const errorLines = wrap(`File unavailable: ${msg}`, width).map(line => theme.fg("warning", line)).join("\n");
      container.addChild(new Text(errorLines, 0, 0));
      if (!details.title) {
        container.addChild(new Text(theme.fg("muted", `path: ${clean(details.path)}`), 0, 0));
      }
      return container;
    }

    if (!this.preview) return container;

    if (this.preview.kind === "image") {
      const fitWidth = Math.max(1, width - 2);
      const compactWidth = Math.min(fitWidth, COMPACT_IMAGE_WIDTH_CELLS);
      const canZoom = supportsImages && fitWidth > COMPACT_IMAGE_WIDTH_CELLS;
      const effectiveMode = canZoom ? this.zoomMode : "compact";
      const maxWidthCells = effectiveMode === "fit" ? fitWidth : compactWidth;
      const maxHeightCells = effectiveMode === "fit" ? FIT_IMAGE_HEIGHT_CELLS : COMPACT_IMAGE_HEIGHT_CELLS;

      const dims = this.preview.widthPx && this.preview.heightPx
        ? { widthPx: this.preview.widthPx, heightPx: this.preview.heightPx }
        : undefined;
      const hitColumns = renderedImageColumns(
        dims ?? { widthPx: 800, heightPx: 600 },
        width,
        maxWidthCells,
        maxHeightCells,
        imageProtocol === "kitty",
      );

      const imageComp = new Image(
        this.preview.base64,
        this.preview.mimeType,
        { fallbackColor: text => theme.fg("toolOutput", text) },
        { maxWidthCells, maxHeightCells, filename: details.path },
        dims,
      );

      if (canZoom) {
        container.addChild(new MouseRegion(imageComp, event => {
          if (event.type !== "click" || event.button !== "left") return undefined;
          if (event.x < 0 || event.x >= hitColumns) return undefined;
          this.zoomMode = this.zoomMode === "compact" ? "fit" : "compact";
          this.clearRenderCache();
          try {
            this.ctx.invalidate();
          } catch {
            // Ignore invalidate errors if unmounted.
          }
          return { handled: true };
        }));
        const zoomHint = effectiveMode === "fit"
          ? `fit (${hitColumns} cols) · click image for ${COMPACT_IMAGE_WIDTH_CELLS} cols · click here to collapse`
          : `${hitColumns} cols · click image for fit · click outside to collapse`;
        container.addChild(new Text(theme.fg("muted", clip(zoomHint, width)), 0, 0));
      } else {
        container.addChild(imageComp);
      }
      return container;
    }

    if (this.preview.empty) {
      container.addChild(new Text(theme.fg("muted", "(empty file)"), 0, 0));
      return container;
    }

    if (this.preview.kind === "markdown") {
      const markdown = new Markdown(
        this.preview.lines.join("\n"),
        0,
        0,
        createMarkdownTheme(theme),
      );
      container.addChild(markdown);
    } else {
      const renderedLines = this.preview.kind === "code" && this.preview.language
        ? safeHighlight(this.preview.lines.join("\n"), this.preview.language)
        : this.preview.lines;
      const start = this.preview.startLine;
      const digits = String(start + Math.max(0, this.preview.lines.length - 1)).length;
      const rows = this.preview.lines.map((rawLine, index) =>
        numbered(renderedLines[index] ?? rawLine, start + index, digits, width, theme),
      );
      container.addChild({
        invalidate() {},
        render: () => rows,
      });
    }

    if (this.preview.truncatedByLines || this.preview.truncatedByBytes) {
      const start = this.preview.startLine;
      const end = start + Math.max(0, this.preview.lines.length - 1);
      const totalSuffix = this.preview.totalLines !== undefined ? ` of ${this.preview.totalLines}` : "";
      const reason = this.preview.truncatedByBytes ? "byte limit reached" : "line limit reached";
      const notice = `… (showing lines ${start}-${end}${totalSuffix}, ${reason}; pass offset/limit to view more)`;
      const noticeLines = wrap(notice, width).map(line => theme.fg("muted", line)).join("\n");
      container.addChild(new Text(noticeLines, 0, 0));
    }

    return container;
  }
}

function safeHighlight(code: string, lang: string): string[] {
  try {
    return highlightCode(code, lang);
  } catch {
    return code.split("\n");
  }
}

function argPositiveInt(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 1 ? value : undefined;
  }
  if (typeof value === "string" && /^[0-9]+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : undefined;
  }
  return undefined;
}

export function createPresentFileRenderers(options: PresentRendererOptions = {}): ToolRenderers {
  const isActive = options.isActive ?? (() => true);
  const loadPreview = options.loadPreview ?? ((details: PresentFileDetails) => loadPresentPreview(details, options.loadOptions));

  return createToolCardRenderers("present_file", undefined, (args, result, context, theme) => {
    const rawPath = typeof args.path === "string" ? clean(args.path) : "";
    const titleArg = argText(args.title);
    const rawTitle = titleArg ? clean(titleArg) : "";

    if (!result || context.isError) {
      const lineSuffix = formatLineRange(
        argPositiveInt(args.offset),
        argPositiveInt(args.limit),
      );
      const errorText = result
        ? result.content.filter(b => b.type === "text").map(b => b.text ?? "").join("\n")
        : undefined;
      return {
        identity: "present_file",
        summary: ({ availableWidth }) => rawTitle || middlePath(rawPath || "file", availableWidth, lineSuffix),
        bodyText: context.isError ? errorText : undefined,
      };
    }

    const details = result.details;
    if (!isPresentDetails(details)) {
      return undefined;
    }

    const lineSuffix = details.kind === "image" ? "" : formatLineRange(details.offset, details.limit);
    const state = context.state as Record<string, unknown>;
    let body = state[BODY_STATE_KEY] as PresentBody | undefined;
    if (!body) {
      body = new PresentBody(details, theme, context, isActive, loadPreview);
      state[BODY_STATE_KEY] = body;
    } else {
      body.update(details, theme, context);
    }

    return {
      identity: "present_file",
      summary: ({ availableWidth }) => details.title
        ? clean(details.title)
        : middlePath(clean(details.path), availableWidth, lineSuffix),
      statistics: buildStatistics(details),
      body: context.expanded || details.caption ? body : undefined,
    };
  });
}
