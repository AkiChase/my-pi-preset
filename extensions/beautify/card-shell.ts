import type { Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Box, type Component } from "@earendil-works/pi-tui";
import type { RenderContext } from "./types.ts";

interface ShellCell { context: RenderContext; theme: Theme; call?: Component; result?: Component }

const SHELL_STATE = "beautify.card-shell";

/** Tool card framing with the same padding and status backgrounds as the host default shell. */
export function createToolCardBox(context: RenderContext, theme: Theme): Box {
  return new Box(context.outputPad, 1, line => theme.bg(
    context.isPartial ? "toolPendingBg" : context.isError ? "toolErrorBg" : "toolSuccessBg", line));
}

/**
 * Move a default-shell renderer's framing inside its call component. The host
 * toggles expansion only for clicks inside a rendered component, so owning the
 * padding makes the whole card clickable. No mouse event is consumed here:
 * press/drag stay available to host text selection and link activation.
 */
export function withClickableShell(renderers: ToolRenderers): ToolRenderers {
  const cellOf = (theme: Theme, context: RenderContext): ShellCell => {
    const state = context.state as Record<string, unknown>;
    const cell = (state[SHELL_STATE] ??= { context, theme }) as ShellCell;
    cell.context = context; cell.theme = theme;
    return cell;
  };
  return {
    ...renderers,
    renderShell: "self",
    renderCall: (args, theme, context) => {
      const cell = cellOf(theme, context as RenderContext);
      cell.call = renderers.renderCall?.(args, theme, { ...context, lastComponent: cell.call });
      const build = () => {
        const box = createToolCardBox(cell.context, cell.theme);
        if (cell.call) box.addChild(cell.call);
        if (cell.result) box.addChild(cell.result);
        return box;
      };
      let box = build();
      return {
        invalidate() { cell.call?.invalidate(); cell.result?.invalidate(); },
        render(width) { box = build(); return box.render(width); },
        handleMouse: event => box.handleMouse(event),
      };
    },
    renderResult: (result, options, theme, context) => {
      const cell = cellOf(theme, context as RenderContext);
      cell.result = renderers.renderResult?.(result, options, theme, { ...context, lastComponent: cell.result });
      return { invalidate() {}, render: () => [] };
    },
  };
}
