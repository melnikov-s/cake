import type { IntegrationIdentity } from "../../contracts/integrations/icons";
import { cn } from "@/lib/utils";
import { MarkdownLink } from "./ai-elements/markdown";
import { CopyButton } from "./ui/copy-button";
import { CloudIcon } from "./ui/icons";
import { IntegrationIcon } from "./ui/integration-icon";

const className = "flex h-7.5 min-w-0 items-center gap-1.5 px-2 text-foreground";

/** Says that a session works in the cloud, and leads to its web page if it has one. */
export function CloudWorkspaceBadge({
  name,
  integration,
  url,
}: {
  /** The integration's name. */
  name: string;
  integration?: IntegrationIdentity;
  url?: string;
}) {
  const content = (
    <>
      {integration ? (
        <IntegrationIcon integration={integration} decorative className="size-[18px]" />
      ) : (
        <span className="flex shrink-0 text-muted-foreground">
          <CloudIcon />
        </span>
      )}
      {/* The narrowest panes shorten the generic words before the integration's name, and need
          more of their room for a link and its copy button. */}
      <span className="min-w-0 truncate">
        {!url && "Cloud"}
        <span className="@max-[15.5rem]/worktree:sr-only">
          {url ? "Cloud workspace · " : " workspace"}
        </span>
        {!url && " · "}
        {name}
      </span>
    </>
  );
  if (!url)
    return (
      <span data-testid="cloud-workspace-badge" className={className}>
        {content}
      </span>
    );
  return (
    <div className="flex min-w-0 items-center">
      <MarkdownLink
        data-testid="cloud-workspace-badge"
        href={url}
        aria-label={`Open Cloud workspace · ${name} in browser`}
        className={cn(className, "font-normal no-underline hover:underline [&>svg]:shrink-0")}
        showIcon
      >
        {content}
      </MarkdownLink>
      <CopyButton label="session link" getText={async () => url} />
    </div>
  );
}
