/** What the agent received of a widget's message, character for character. */
export function WidgetMessageSource({ text }: { text: string }) {
  return (
    <pre
      data-slot="widget-message-source"
      className="m-0 whitespace-pre-wrap font-mono text-xs leading-relaxed [overflow-wrap:anywhere]"
    >
      {text}
    </pre>
  );
}
