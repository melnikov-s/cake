import type { ReactNode } from "react";
import { usageChartAreaClassName, usageChartsClassName } from "./token-usage-charts";
import { AfterLoadingDelay, Skeleton } from "./ui/skeleton";
import { usageCardClassName } from "./usage-section";
import { cn } from "../lib/utils";

const barHeights = ["h-1/4", "h-1/2", "h-3/4", "h-2/3", "h-full", "h-1/2", "h-1/3"];
const line = "flex h-5 items-center justify-between gap-4";

/** The panel's own layout before its numbers are there. */
export function TokenUsageSkeleton({ today }: { today: boolean }) {
  return (
    <AfterLoadingDelay className="grid grid-cols-1 gap-8">
      <div aria-hidden="true" className="contents">
        <div className="grid gap-2">
          <div className="flex gap-x-10 phone:gap-x-6">
            {["h-6 w-28", "h-4 w-16", "h-4 w-10"].map((size) => (
              <Figure key={size} size={size} />
            ))}
          </div>
          <div className={line}>
            <Skeleton className="w-80" />
          </div>
        </div>
        <div className={usageChartsClassName(today)}>
          {(today ? [0] : [0, 1]).map((chart) => (
            <div key={chart} className={cn(usageCardClassName, "p-4")}>
              <div className="grid gap-0.5">
                <div className={line}>
                  <Skeleton className="w-20" />
                </div>
                <div className={line}>
                  <Skeleton className="w-32" />
                </div>
              </div>
              <div className={cn(usageChartAreaClassName, "items-end gap-3")}>
                {barHeights.map((height, index) => (
                  <Skeleton key={index} className={cn("flex-1 rounded-b-none", height)} />
                ))}
              </div>
            </div>
          ))}
        </div>
        <SkeletonSection>
          <div className="grid grid-cols-1 gap-x-8 gap-y-5 border-b border-border/60 p-4 @xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <Figure size="h-6 w-20" />
            <div className="grid gap-2.5">
              <div className={line}>
                <Skeleton className="w-24" />
              </div>
              <Skeleton className="h-2 rounded-full" />
              <div className="grid gap-1.5">
                {["w-3/4", "w-2/3", "w-1/2"].map((width) => (
                  <div key={width} className={line}>
                    <Skeleton className={width} />
                  </div>
                ))}
              </div>
            </div>
          </div>
          <SkeletonRows rows={8} />
        </SkeletonSection>
        <SkeletonSection>
          <SkeletonRows rows={5} />
        </SkeletonSection>
      </div>
    </AfterLoadingDelay>
  );
}

function Figure({ size }: { size: string }) {
  return (
    <div>
      <div className={line}>
        <Skeleton className="w-20" />
      </div>
      <div className="flex h-9 items-end pb-1.5">
        <Skeleton className={size} />
      </div>
    </div>
  );
}

function SkeletonSection({ children }: { children: ReactNode }) {
  return (
    <div className="grid gap-2.5">
      <div className="flex h-7 items-center">
        <Skeleton className="w-32" />
      </div>
      <div className={usageCardClassName}>{children}</div>
    </div>
  );
}

export function SkeletonRows({ rows }: { rows: number }) {
  return (
    <div className="divide-y divide-border/60">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="px-4 py-2">
          <div className={line}>
            <Skeleton className={index % 2 ? "w-1/4" : "w-1/3"} />
            <Skeleton className="w-14" />
          </div>
        </div>
      ))}
    </div>
  );
}
