import type { Passkeys } from "../../contracts/desktop/passkeys";

/** Everything Cake keeps about a passkey. The private key never leaves the owner's devices. */
export interface StoredPasskey {
  readonly id: string;
  readonly name: string;
  readonly origin: string;
  readonly credentialId: string;
  readonly publicKey: string;
  readonly counter: number;
  /** Several devices share it, for example through iCloud. */
  readonly synced: boolean;
  readonly addedAt: number;
  readonly lastUsedAt?: number;
}

/** Devices that share a passkey don't share a counter, and most report zero. For them it says
 * nothing about a copy, and checking it would lock the owner out. */
export const expectedCounter = ({ synced, counter }: StoredPasskey) => (synced ? 0 : counter);

/** The same rule as the library's, for a passkey used twice while both were being checked. */
export const counterAdvanced = (passkey: StoredPasskey, next: number) => {
  const expected = expectedCounter(passkey);
  return next > expected || (next === 0 && expected === 0);
};

/** "iPhone", then "iPhone 2". */
export function availableName(device: string, passkeys: ReadonlyArray<StoredPasskey>) {
  const taken = new Set(passkeys.map(({ name }) => name));
  let name = device;
  for (let number = 2; taken.has(name); number++) name = `${device} ${number}`;
  return name;
}

export function describePasskeys(
  stored: ReadonlyArray<StoredPasskey>,
  origin: string | undefined,
): Passkeys["passkeys"] {
  return stored.map(({ id, name, origin: own, addedAt, lastUsedAt }) => ({
    id,
    name,
    origin: own,
    addedAt,
    ...(lastUsedAt === undefined ? null : { lastUsedAt }),
    works: own === origin,
  }));
}
