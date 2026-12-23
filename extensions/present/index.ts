import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { inspectPresentFile, type InspectOperations } from "./inspect.ts";
import { createPresentFileRenderers, type PresentRendererOptions } from "./renderer.ts";
import { parsePresentFileArguments, PresentFileSchema } from "./schema.ts";

export interface PresentExtensionOptions extends PresentRendererOptions {
  inspectOperations?: InspectOperations;
}

export const PRESENT_FILE_GUIDELINE = `Present_file usage:
  - Use present_file to display an existing local file (image, Markdown, code, or plain text) directly to the user in a collapsible card. Do not use it to replace normal prose replies.
  - File contents and image bytes are NOT loaded into model context; use read when you need to inspect a file yourself.
  - Only pass offset and limit for text, code, or Markdown files; omit them for images.
  - Examples:
    Image: {"path":"charts/latency.png","title":"P99 Latency","caption":"Generated from benchmark run"}
    Code range: {"path":"src/server.ts","offset":40,"limit":60,"title":"Request handler"}`;

export default function registerPresentExtension(pi: ExtensionAPI, options: PresentExtensionOptions = {}): void {
  let active = true;
  pi.on("session_shutdown", () => {
    active = false;
  });

  const renderers = createPresentFileRenderers({
    ...options,
    isActive: () => active && (options.isActive ? options.isActive() : true),
  });

  pi.registerTool({
    name: "present_file",
    label: "present_file",
    ...renderers,
    description: "Display a local image, Markdown, code, or text file to the user in a collapsible card without loading file contents into model context.",
    promptSnippet: "Display a local image, Markdown, code, or text file to the user in a collapsible card",
    promptGuidelines: [PRESENT_FILE_GUIDELINE],
    parameters: PresentFileSchema,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const parsed = parsePresentFileArguments(params);
      const { details, summaryText } = await inspectPresentFile(parsed, ctx.cwd, options.inspectOperations);
      return {
        content: [{ type: "text", text: summaryText }],
        details,
      };
    },
  });
}
