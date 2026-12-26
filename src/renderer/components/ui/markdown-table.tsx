import type { ComponentProps, ReactNode } from "react";
import { TableCopyDropdown } from "streamdown";
import { cn } from "@/lib/utils";
import { FullscreenButton } from "./fullscreen-button";

/** Presents parsed Markdown cells without owning fullscreen state or reparsing their content. */
export function MarkdownTable({
  children,
  className,
  onFullscreen,
  ...props
}: ComponentProps<"table"> & { onFullscreen?(table: ReactNode): void }) {
  return (
    <div className="relative my-4 flex flex-col gap-2" data-streamdown="table-wrapper">
      <div className="flex items-center justify-end gap-1 touch:[&_button]:grid touch:[&_button]:min-h-11 touch:[&_button]:min-w-11 touch:[&_button]:place-items-center">
        <TableCopyDropdown />
        {onFullscreen && (
          <FullscreenButton
            label="View table fullscreen"
            onClick={() =>
              onFullscreen(
                <MarkdownTable {...props} className={className}>
                  {children}
                </MarkdownTable>,
              )
            }
          />
        )}
      </div>
      <div className="overflow-auto rounded-md border border-border bg-background">
        <table
          {...props}
          className={cn(
            "w-full divide-y divide-border [&_thead]:sticky [&_thead]:top-0",
            // The table scrolls inside itself, so short values can stay on one line.
            "phone:w-max phone:min-w-full phone:[&_td]:max-w-[60vw]",
            className,
          )}
          data-streamdown="table"
        >
          {children}
        </table>
      </div>
    </div>
  );
}
