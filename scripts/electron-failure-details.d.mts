import type { ElectronApplication } from "@playwright/test";

export function closeWithDetails(
  application: ElectronApplication,
  cakeHome: string | undefined,
  close: () => Promise<void>,
): Promise<void>;
