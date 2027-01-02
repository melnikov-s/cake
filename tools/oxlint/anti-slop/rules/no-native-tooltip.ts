import { defineRule } from "@oxlint/plugins";

/** Ban the native tooltip of HTML elements. A frame's `title` is its accessible name. */
export const noNativeTooltipRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Disallow `title` on HTML elements; an iPad never shows a native tooltip.",
    },
    messages: {
      nativeTooltip:
        "Replace `title` with `data-tooltip`, or with `describedTooltip()` if nothing else says it to a screen reader. See src/renderer/components/ui/tooltip.tsx.",
    },
  },
  createOnce(context) {
    return {
      JSXAttribute(node) {
        if (node.name.type !== "JSXIdentifier" || node.name.name !== "title") return;
        const element = node.parent;
        if (element.type !== "JSXOpeningElement" || element.name.type !== "JSXIdentifier") return;
        if (!/^[a-z]/.test(element.name.name) || element.name.name === "iframe") return;
        context.report({ node, messageId: "nativeTooltip" });
      },
    };
  },
});
