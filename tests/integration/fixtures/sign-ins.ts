import type { GoogleRemoteAccessOptions } from "../../../src/services/remote-access/GoogleRemoteAccess";

/** For tests of something else than the list of signed-in browsers. */
export const forgottenSignIns: GoogleRemoteAccessOptions["signIns"] = {
  newSignInsStopped: () => false,
  record: () => {},
  changed: () => {},
};
