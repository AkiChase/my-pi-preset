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
  - Provide every field as a string; never JSON null. Set title and caption to "null" when omitted.
  - For images, set both offset and limit to "null". For text, code, or Markdown files, offset is a positive integer string or "null", and limit is a positive integer string or "default".
  - Examples:
    Image: {"path":"charts/latency.png","title":"P99 Latency","caption":"Generated from benchmark run","offset":"null","limit":"null"}
    Code range: {"path":"src/server.ts","title":"Request handler","caption":"null","offset":"40","limit":"60"}`;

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
