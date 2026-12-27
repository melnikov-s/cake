const section = document.querySelector("[data-passkey]");
const creating = section.dataset.passkey === "create";
const code = creating ? location.hash.slice(1) : "";
if (creating) {
  // First of all, so that nothing that fails later leaves the code in the address and the history.
  history.replaceState(null, "", location.pathname);
  // Scanned again in a tab that is still open.
  addEventListener("hashchange", () => location.reload());
}
const button = section.querySelector("button");
const status = section.querySelector("[role=status]");
let options = JSON.parse(section.dataset.options || "null");
let loaded = Date.now();

const toBytes = (text) =>
  Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (character) =>
    character.charCodeAt(0),
  );
const toText = (buffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

class Refused extends Error {}
const post = async (path, body) => {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const reply = await response.json();
  if (!response.ok) throw new Refused(reply.message);
  return reply;
};
const load = async () => {
  options = await (creating
    ? post("/auth/passkey/setup", { code })
    : post("/auth/passkey/options", {}));
  loaded = Date.now();
};

const describe = ({ id, rawId, type }, response) => ({ id, rawId: toText(rawId), type, response });
const create = async () => {
  const credential = await navigator.credentials.create({
    publicKey: {
      ...options,
      challenge: toBytes(options.challenge),
      user: { ...options.user, id: toBytes(options.user.id) },
      excludeCredentials: options.excludeCredentials.map((excluded) => ({
        ...excluded,
        id: toBytes(excluded.id),
      })),
    },
  });
  const { clientDataJSON, attestationObject } = credential.response;
  await post("/auth/passkey/create", {
    code,
    credential: describe(credential, {
      clientDataJSON: toText(clientDataJSON),
      attestationObject: toText(attestationObject),
    }),
  });
};
const signIn = async () => {
  const credential = await navigator.credentials.get({
    publicKey: { ...options, challenge: toBytes(options.challenge) },
  });
  const { clientDataJSON, authenticatorData, signature } = credential.response;
  await post("/auth/passkey/sign-in", {
    credential: describe(credential, {
      clientDataJSON: toText(clientDataJSON),
      authenticatorData: toText(authenticatorData),
      signature: toText(signature),
    }),
  });
};

const explain = (error) => {
  if (error instanceof Refused) return error.message;
  if (error.name === "InvalidStateError") return "This device already has a passkey for Cake.";
  if (error.name === "NotAllowedError")
    return creating ? "No passkey was created." : "You are not signed in.";
  return "Cake couldn’t be reached, or this browser can’t use passkeys.";
};

button.addEventListener("click", async () => {
  button.disabled = true;
  status.textContent = "";
  try {
    // Usually nothing to load, so the browser still sees the tap that allows a passkey.
    if (!options || Date.now() - loaded > 4 * 60 * 1000) await load();
    await (creating ? create() : signIn());
    location.replace(section.dataset.return);
  } catch (error) {
    status.textContent = explain(error);
    // Each challenge gets one answer.
    options = null;
    await load().catch(() => {});
    button.disabled = creating && !options;
  }
});

if (!window.PublicKeyCredential) {
  status.textContent = "This browser can’t use passkeys. Open this page in Safari or Chrome.";
} else if (creating) {
  // No top-level await: browsers too old for it would run nothing, and so keep the code.
  load().then(
    () => (button.disabled = false),
    (error) => (status.textContent = explain(error)),
  );
} else button.disabled = false;
