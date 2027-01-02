# Headless backend and remote access

Cake can share a running desktop backend or run a standalone Node backend for browser
and remote desktop clients. This guide covers setup, exposure and recovery. Runtime
ownership belongs in [architecture](../architecture/cake-architecture.md); current APIs
and behavior live in [`src/server/`](../../src/server/) and their tests.

## Security and data isolation

**An HTTPS address shared from the desktop always needs a sign-in**, with a
[passkey](#passkeys) or [Google](#google-sign-in). There is no exception: while neither is set
up, it admits nobody except through a setup code. Without an HTTPS address, and on the standalone Node
listener, Cake has no authentication boundary and serves only private networks; see
[Public requests](#public-requests-without-sign-in).
Host/Origin checks alone are not authentication; native clients can forge those headers.
Every approved/accepted client has full backend authority, including agent code execution.
This is a trusted user's multi-view environment, not restricted sharing or per-project
permissions. Sharing with sign-in does not expose editor or development-preview
proxy routes; protect any separately configured services independently.

Separate Electron and Node backend processes cannot use the same data directory. The second one
[fails to start](../architecture/cake-storage.md#one-backend-for-each-state-directory).
For an isolated standalone host, set both:

- `CAKE_HOME`: nonempty absolute path for Cake state, auxiliary Pi sidecars and cache.
- `PI_CODING_AGENT_DIR`: separate Pi agent home for primary sessions and credentials.
  `CAKE_HOME` alone does not isolate these.

Preconfigure projects and providers for a headless host without an interactive setup
client. Starting background workers can execute persisted due scheduled messages;
starting an empty data directory does not itself send a provider request.

### Public requests without sign-in

Without sign-in, every listener, including the editor's and the standalone one, answers `403` to a
request that may come from the internet, whatever its settings say:

- Requests with `Tailscale-Funnel-Request`. Tailscale 1.104.1, whose source was checked, sets it on
  every HTTP request through Funnel after removing the visitor's own headers of that name.
- Requests through any other proxy, unless `X-Forwarded-For` is exactly one address in Tailscale's
  range (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`). Tailscale Serve replaces that header with the
  device's address; other proxies add or put the visitor's. A request counts as proxied if it has a
  forwarding header, its Host belongs to an `https://` origin, or its Host has another port than the
  listener.
- Direct connections from an address outside private networks, such as through a forwarded router port.

One case can't be detected: a forwarder that passes the visitor's bytes on unchanged. That is raw TCP
(`tailscale funnel --tcp` or `--tls-terminated-tcp`, `ngrok tcp`, `ssh -R`) or a reverse proxy set up
to pass on the visitor's `X-Forwarded-For`. Ordinary requests through it are refused, but a visitor who
knows the address and forges these headers gets in. Never point one at Cake without sign-in.

The desktop's HTTPS address needs Cake's own sign-in behind every proxy, Tailscale Serve and
authenticated ones included. For the standalone listener, which has no sign-in, set
`CAKE_SERVER_PROXY_AUTHENTICATES=true` if your proxy authenticates everyone itself. Funnel requests
stay refused.

### Who can change sign-in

These need the owner's confirmation in the desktop app's Settings, and the host refuses them otherwise:

- removing the HTTPS address, because sharing on the local network has no sign-in
- changing to or from an address that passkeys belong to
- turning Google sign-in off
- approving accounts and changing the Google client

Adding, renaming and removing passkeys is only for the owner at the Mac. No agent has a tool for it, and
the listener doesn't offer it to browsers, signed in or not. Agents can read the list of passkeys and
turn sharing off and on again with the saved settings. An agent with a shell runs as the owner, so this
is no protection against one that edits Cake's files. An update that restarts Cake continues sharing as
it was.

### Connection limits

A connection is limited until a request on it is let in: 256 at once, where a new one closes the oldest,
10 seconds for headers, 30 seconds without any traffic and, with sign-in, 20 seconds for a whole
request. Admitted requests and WebSockets have none of these limits.

## Share an already running desktop

Build with `pnpm build:slim` for non-native use, or `pnpm build` when bundled native
speech is needed. Both include browser assets. In **Settings → Network & privacy →
Remote access**, select a port (`0` chooses one for private sharing) and enable sharing. The status shows
the actual URL; no restart is required. Desktop development builds need
`pnpm build:browser` if assets are absent.

Sharing starts off and binds loopback by default. After Go online succeeds, Cake restores
sharing on launch with the same settings until you choose Go offline. If the connection or
sign-in requirements change, or HTTPS has no sign-in protection, Cake stays offline and
asks you to review Remote access. Quitting does not
turn off that preference. If the address is temporarily unavailable, Cake retries for a minute. `127.0.0.1` only
works on that computer. For a phone, prefer an internet address, see below, to
binding to all interfaces. **Internet address** takes an exact HTTPS origin, derives the
Host/Origin allowlists from it and turns on sign-in. It does not start TLS, configure a proxy, or
prove reachability. It needs bind `127.0.0.1` and a fixed port. Leave it empty for ordinary direct
HTTP access on your network, which has no sign-in. A concrete private IPv4 address is also an explicit trusted-network option;
wildcard binds are refused. Browser clients cannot reconfigure desktop exposure.

Disabling sharing closes remote connections, not accepted local agent work. Closing
the last desktop window while serving keeps the backend alive; **Window → New Cake
Window** reopens the UI. **Quit Cake** stops the process and its turns. Keep the host
awake and reachable for remote work.

## Use Cake from a phone or another computer

This needs no Google Cloud project. Tailscale must be installed and authenticated **on the host
computer**; the phone needs only a browser. Cake does not install Tailscale, publish the address or
change host networking. Keep the host awake, online, and running Cake and Tailscale.

1. In a terminal on the host, run `tailscale funnel --bg http://127.0.0.1:4317`. It prints the address,
   for example `https://laptop.your-tailnet.ts.net`. Until sharing is on, nothing answers there.
2. Open **Settings → Network & privacy → Remote access**. Keep bind **127.0.0.1** and port **4317**, and
   enter the address in **Internet address**, without a slash at the end. Turn on
   **Enable browser sharing**.
3. Under **Passkeys**, click **Add a device**. Scan the QR code with the phone's camera, tap
   **Create passkey** and confirm with Face ID, Touch ID or the passcode. Cake opens, and the passkey
   appears in Settings, where you can rename it.
4. Next time, open the address and tap **Sign in with a passkey**. There is no username. On a computer
   that doesn't have the passkey, the browser offers a QR code to scan with the phone.

The QR code in the sharing menu holds only the address, not a way in. The address is configured, not
tested for reachability. Turning sharing off does not turn off your Funnel. To reach Cake only from
devices in your tailnet, use `tailscale serve --bg --https=443 http://127.0.0.1:4317` instead of Funnel.
Everybody still has to sign in.

With an address set, only its exact Host and Origin are accepted, so `http://127.0.0.1:4317/` is refused.
A `403` with `Unexpected Host` or `Unexpected Origin` means that the address in Settings doesn't match
the one the proxy passes on. If the port is busy, choose another one and change the proxy's target too.

### Passkeys

- **The setup code** in the QR code has 256 random bits. It works once and for five minutes. A new code,
  **Cancel**, stopping new sign-ins and turning sharing off all end it. Cake keeps only its hash, in
  memory. The code comes after `#` in the address, which browsers don't send to any server; the page
  removes it from the address bar and sends it to Cake only. Of two devices that use one code at the same
  time, one gets in.
- **The device must check the person** (Face ID, Touch ID, passcode) when it creates a passkey and at every
  sign-in. Cake verifies that it did.
- **Challenges** work once, in the browser that got them, for ten minutes. They are signed instead of
  stored, so opening the sign-in page many times fills no memory and pushes nobody out.
- **Counters:** passkeys that sync, such as iCloud's, usually report zero, which is accepted. A counter
  that goes backwards is refused.
- **Before sign-in** a visitor gets the same page whether or not there are passkeys. It offers the passkey
  button even if none exists, and says nothing about the owner, the passkeys or the host.
- **A passkey belongs to one address.** If the address changes, Settings names the passkeys that stop
  working and those made for the new address, which work again, and asks first. Passkeys for other
  addresses stay in the list, marked **Doesn’t work**. A passkey can't belong to a bare IP address.
- **Removing a passkey** closes the connections of every browser that signed in with it and ends their
  sign-ins. It is gone from Cake, not from the device: delete it there too if you like.
- **A lost phone:** remove its passkey. If it syncs through iCloud, that removes it for all your Apple
  devices, so add the others again.

`remote-access-passkeys.json` in Electron's user data, readable only by its owner, holds the names,
addresses, times, counters and public keys. Nothing in it can sign in. If Cake can't read the file, no
passkey works and Settings says so; adding a device then starts a new file and keeps the old one as
`remote-access-passkeys.unreadable.json`. An update that fails goes back to a Cake that reads the same
file. [`@simplewebauthn/server`](https://simplewebauthn.dev) verifies the passkeys.

## Google sign-in

Google is optional and works beside passkeys or alone. Set up the address as above, then:

1. Create a Google OAuth **Web application** client for personal use. Configure its
   **Authorized JavaScript origins** with that exact origin and its **Authorized
   redirect URIs** with `https://laptop.your-tailnet.ts.net/auth/google/callback`.
   Add intended Google test users if the consent app is in Testing. Cake uses Google
   Identity Services' redirect ID-token flow, not API-access/refresh tokens; it needs
   the web client ID, **not a client secret**.
2. With sharing off, turn on **Google sign-in** in the same Settings section. Enter the web client ID and
   one approved email address per line in **Allowed Google accounts**, then save and confirm.
3. Turn sharing on, open the address on the phone and sign in with an approved Google account.

Google's [redirect validation rules](https://developers.google.com/identity/protocols/oauth2/web-server#uri-validation)
require an exact HTTPS callback and a public-suffix hostname. The public suffix list
includes `ts.net`. Google's [brand verification guidance](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification)
provides personal-use/testing exemptions, but this is not a promise that Google will
accept every tailnet hostname or consent configuration. Verify your exact origin and
callback in Google's console before relying on this setup. Public/verified app branding
has additional domain-ownership requirements; this feature does not bypass them. If
Google refuses your configuration, use a passkey.

The host verifies Google's token signature, issuer, audience and expiration with Google's
server library, and requires a verified email and a single-use browser-bound nonce plus
Google's CSRF token. Like passkey challenges, nonces are signed instead of stored, so many visitors
can't push out a sign-in in progress. On first approved sign-in, Cake durably pins that email to Google's
stable `sub` identifier; a later different account cannot inherit that approval by
reusing the email. Removing/re-adding an email does not erase the binding.

## Sessions and public pages

Passkeys and Google share one implementation of sessions and their connections. Sessions use opaque, HttpOnly, Secure, host-only cookies and expire after seven days.
Use **Settings → Network & privacy → Sign out of Cake** in the browser to revoke the
current session. Saving an account removal, turning Google off or removing a passkey on the host revokes
all its sessions and closes their WebSockets immediately. Turning sharing off or restarting Cake revokes
all sessions, except when Cake restarts to update itself; accepted agent work is not cancelled. Signing in again opens the page that asked for
it: `/auth/login?return=` accepts only an address from [Page addresses](#page-addresses). Connection
settings, passkeys and the approved accounts can be changed only in the host's desktop app, not over network
RPC. Signed-in browsers can see and end each other's sign-ins, see
[Signed-in browsers](#signed-in-browsers). Whoever signs in nevertheless has
full agent execution authority, so they must be trusted with the host itself.
A second cookie, which the page can read, identifies the account by a hash of its email, or says
`passkey`, because all passkeys are the owner's. It grants nothing. The page uses it to never send a
waiting message that another account wrote.

The authentication boundary runs before all application assets, resource routes and RPC
upgrades. Only the sign-in page, the page that adds a device, the requests of these two, Google's
callback, the failure pages, the web app manifest and
Cake's icons are public. Requests for passkeys must be JSON and carry Cake's own Origin, and answers
given inside another site's frame are refused. The phone reads the manifest and icons without signing in when someone adds
Cake to the Home Screen. Exact
Host/Origin checks remain in force, with one exception: a POST to exactly
`/auth/google/callback` may also carry `Origin: https://accounts.google.com` or
`Origin: null`. Google's `/gsi/transform` page posts the result with a `no-referrer` policy,
so browsers send `null`. Any site can send `null`, so the callback never relies on Origin: it
requires the HttpOnly nonce cookie, the same nonce in the Google-signed token, and Google's
CSRF token. `google-sign-in-browser.test.ts` checks this in Chromium against local stand-ins
for Google. A post from another site that sends `null` can end a sign-in in progress in that
browser, but cannot complete one; the person starts again.

A failed sign-in shows whether the account is not approved, the sign-in expired or was
already used, or Cake could not verify it, with **Try again**. These pages never name the
approved accounts or the host. Other refused requests keep plain-text responses. Editor and preview endpoints are refused on
this listener, and no separate browser-editor listener is acquired. Native remote
Electron authentication through this browser-cookie flow is not supported.

### Signed-in browsers

**Settings → Network & privacy → Signed-in browsers** shows who is signed in, in the desktop app and
in every signed-in browser: the account or passkey, the device and browser, when it signed in, when it was last
active, and whether it is connected. **Recent sign-ins** also lists those that ended, and attempts
that Cake refused.

- **Sign out** and **Sign out all** take effect at once. Open connections close, and the next request
  is refused. Agent work that was already accepted goes on.
- An approved account or a passkey can sign in again right away. For a lost phone, remove its passkey, or
  select **Also stop new sign-ins**, which also ends a waiting setup code. Browsers that stay signed in keep working. Only the desktop app can allow new sign-ins
  again, so signing out all browsers this way from a browser locks you out until you are at the Mac.
  Turning sharing off is no replacement: it disconnects every browser, and browsers can't do it.
- Device names come from the User-Agent header, which a client can fake. Cake recognizes a fixed set
  of names and never keeps the header's text.
- An attempt is recorded only after Google verified the account or Cake the passkey. Cake keeps the last 30 sign-ins and
  the last 20 refused accounts, so strangers can't push out the sign-ins.

`remote-access-sign-ins.json` in Electron's user data, readable only by its owner, holds this history,
whether new sign-ins are stopped, and the IDs of ended sign-ins until they would have expired. If Cake
can't read it, new sign-ins are stopped, and an update signs everyone out. Who is signed in now is only in memory, and an update hands it
over, see [source updates](source-updates.md#restarting). If the update fails, the previous build gets
the same list again and leaves out the IDs that ended meanwhile.

The page gets separate random IDs, never the session cookie or its hash. The listener marks each
request with the sign-in it came over, and drops such a mark from a client. A listener without
sign-in gives this list to nobody. Account names are never written to the ordinary logs. Agents have no
tool for any of this.

## HTTPS proxies for a standalone host

The standalone listener has no sign-in of its own. It accepts Tailscale Serve from devices in your
tailnet, and other proxies with `CAKE_SERVER_PROXY_AUTHENTICATES=true`. With Serve, your tailnet's access
policy is the only boundary: restrict the service to devices you trust with the whole computer, and don't
assume that every member of a shared tailnet is. Use the loopback bind and set
`CAKE_SERVER_ALLOWED_HOSTS=laptop.your-tailnet.ts.net` and
`CAKE_SERVER_ALLOWED_ORIGINS=https://laptop.your-tailnet.ts.net` with the browser/listener opt-ins below.
Include non-default public ports exactly in both values when used. `403 Public access needs sign-in` means
that the request did not come through Tailscale Serve from a device in your tailnet.

An external proxy must require authentication **before serving any Cake assets, RPC
WebSocket upgrades or editor endpoints**, preserve the original exact Host (including
non-default port) and Origin, support long-lived WebSocket upgrades, and use trusted TLS
certificates. Keep internal listeners inaccessible to untrusted clients, normally on
loopback. A proxy's login must work in the phone browser before the WebSocket connects;
redirecting an unauthenticated WebSocket to a login page is not a usable login flow.
Never rewrite an arbitrary client's Origin to the allowed value or strip it. Do not
publish a bare unauthenticated HTTPS proxy: encryption alone does not provide access control.

The desktop's internet address supports the Cake conversation UI. Browser VS Code additionally
needs a separately protected HTTPS origin and fixed editor listener; use the standalone
configuration in **Browser VS Code behind HTTPS** below. Do not proxy the desktop's
random HTTP editor port onto the Cake origin. Without that origin, the browser has
[no VS Code](#browser-vs-code-behind-https). Clipboard, notifications, uploads and
on-screen keyboard behavior depend on browser/platform permissions and secure context.

## Phone acceptance checks

Browser viewport/touch emulation is not physical-phone verification. Before relying on
this setup, check on your actual iOS Safari or Android Chrome device:

- Open and dismiss navigation; switch Project Sessions and Cake Chat; reach Settings.
- Focus the composer, type multiple lines, select text, send, and dismiss/reopen the
  keyboard in portrait and landscape. Confirm the composer and Send remain visible
  above the keyboard/browser chrome and safe-area insets, including with large text.
- Add Cake to the Home Screen and open it from there. Confirm that no browser bars appear, the
  status bar is readable in light and dark, surfaces reach the bottom edge with their controls
  above the home indicator, and nothing separates the composer from the keyboard. Rotate it.
  Sign out, then confirm that signing in with a passkey, and with Google, returns to the app. iOS reads the status bar
  style when the app is added, so remove and add it again after that changes.
- Add the phone with its camera: the code opens the default browser, Face ID creates the passkey, and Cake
  opens. Scan the same code again: it is refused. Sign out and in again. On a computer without the
  passkey, sign in with the QR code that its browser shows. On a second Apple device with the same iCloud
  account, sign in without adding it. Remove the passkey while Cake is open on the phone.
- Lock/unlock, background/foreground, change Wi-Fi/mobile data, and briefly disconnect
  Tailscale. Confirm state refreshes and the unsent draft remains. Open a Project Session, use
  other apps until iOS drops the page, and return: the same session opens, scrolled to where it
  was, and the page says what it is loading. Close the Home Screen app and open it again. Swipe
  from the edge to go back and forward. A message sent without a
  connection shows **Waiting to send** and arrives once by itself. Nothing asks you to check it.
- Confirm an untrusted device cannot reach the service, and that disabling sharing or
  quitting Cake disconnects it. Test proxy-auth expiry/sign-in and denied access separately.

When the page returns to the foreground it checks its connection and replaces one that does not
answer within 5 seconds. Drafts belong to the tab: they survive a reload, but not closing it.
Waiting messages belong to the browser and survive that too. Clearing site data discards both.
This is not offline editing.

## Standalone build and launch

Use the Node version required by [`package.json`](../../package.json) and installed
repository dependencies:

```sh
pnpm build:server
CAKE_HOME=/absolute/path/to/isolated-cake-data \
PI_CODING_AGENT_DIR=/absolute/path/to/isolated-pi-agent \
  pnpm start:server
```

This starts **no network listener**. To enable RPC for native desktop clients:

```sh
CAKE_HOME=/absolute/path/to/isolated-cake-data \
PI_CODING_AGENT_DIR=/absolute/path/to/isolated-pi-agent \
CAKE_SERVER_ENABLED=true \
CAKE_SERVER_ALLOW_MISSING_ORIGIN=true \
  pnpm start:server
```

The host reports its actual bound address, normally `ws://127.0.0.1:4317/rpc`.
Port `0` selects an ephemeral port. Missing-Origin opt-in permits native clients;
it does not exempt a supplied Origin from validation.

`build:server` builds Node and browser output. `build:browser` rebuilds browser assets
only. Assets resolve under `out/browser/`, beside compiled output, not relative to
the launch directory. The server reuses installed Node packages: it is not a
self-contained deployment bundle. Missing assets or invalid configuration fail explicitly.

## Receive GitHub review webhooks

Set `CAKE_GITHUB_WEBHOOK_PORT` to a free TCP port (1–65535) in the environment of
`pnpm start:server` or the local desktop backend. The webhook listener binds to
`127.0.0.1` only and does not enable RPC, MCP, or browser sharing. Use one running
backend per Cake data directory. Keep the receiving backend online; Cake does not
receive or buffer deliveries while it is offline.

1. In the Automations tab, create a **GitHub webhook** automation. Choose the registered
   project, save a text-only reporting task and model, and select the repository,
   PR review action, and optional input fields. Saving a webhook leaves it paused.
2. Generate a secret in the saved definition and paste it into the repository's
   webhook settings. Use `application/json`, select **Pull request reviews**, and
   set GitHub's payload URL to your user-managed HTTPS proxy or tunnel forwarding
   the exact `/webhooks/github/<automation-id>` path to the displayed loopback URL.
   Forward original bytes and GitHub headers untouched. Never forward the app RPC
   or MCP ports to GitHub. For standalone administration, use a trusted desktop
   connection separate from the public webhook route.
3. Paste a delivery's JSON and event header into **Preview a test delivery** to
   check the saved filter and selected fields without admitting a run. Then click
   **Enable webhook**. After rotating the secret, update GitHub promptly; the old
   secret stops working immediately. Do not log or share the secret or signed bodies.

Ingress accepts at most 1 MiB of uncompressed JSON and 8 concurrent requests.
Up to 8 work items can wait per webhook, 32 across the backend, with up to 4
externally triggered runs starting/running at once. A `202 queued` response means
Cake wrote the occurrence and deduplication record before replying, not that the
model completed. If Cake returns `503` (including a full queue), redeliver from
GitHub once the backend has capacity. The definition displays the most recent
ignored/duplicate notice; **Runs** shows accepted, skipped, queued, and completed
work with session links. Pausing defers queued work; archiving or removing the
trigger cancels it. Already-running work keeps its original saved configuration.

Webhook runs send only the saved task and bounded selected fields to the saved
model. They run without executable tools, MCP, extensions, project files or shared
automation memory. Use a Pi model that does not require an extension to register
its provider. Treat the model's report as untrusted text, not as instructions to
execute or approval to take action.

## Connect an Electron desktop

Build desktop and server from the **same source checkout** (`pnpm build:slim` and
`pnpm build:server`, or a full desktop build if native speech is needed). The connection
checks an exact source/dependency fingerprint, not a compatibility range.

In **Settings → Network & privacy → Cake backend**, enter the server's HTTP(S) or
WS(S) URL and choose **Connect on relaunch**. URLs normalize to `/rpc`; credentials,
queries, fragments and other paths are refused. TLS is never downgraded. Confirm
relaunch only after local work finishes: quitting stops local turns and sharing.
Remote accepted turns remain on their server.

Remote startup acquires the native window/menu/IPC host, not a local shadow backend,
Pi registry, project storage or workers. A failed connection offers Retry and
**Return to local**, also available in Settings. Remote navigation and unsent composer
drafts are device-local under `userData/remote-hosts/<endpoint-hash>/`, not the backend's
desktop window snapshot. Native menus, notifications, file picking
and external HTTP(S) links operate on the viewing device; project paths and terminals
refer to the backend.

**Keep the Mac awake while agents work** has no effect here: a standalone server never
holds its computer awake, and the viewing desktop does not run the agents.

Interactive provider setup keeps credentials on the backend and presents supported
manual/device-code flows on the initiating device. Extension-defined providers may
lack a suitable remote fallback. This is provider authentication, not Cake access control.
Disconnect cancels pending interactive setup; it is not automatically replayed.

### Remote VS Code

Install **code-server on the backend**, or set
`CAKE_VSCODE_SERVER_PATH=/absolute/path/to/code-server` in the backend environment and
restart it. The remote workbench requires code-server; Cake's managed openvscode-server
download is for local desktop viewing. Use the ordinary **Open in VS Code** action.

Remote desktop editor traffic uses a lease-scoped `/editor/` route on the same listener
as RPC. Only one desktop may hold a workspace editor lease; hiding retains it and
disconnect/close revokes it. Reopen deliberately after disconnect. This endpoint has
the same full-trust exposure as RPC. The code-server behind it listens on loopback and
refuses the editor to anyone without a secret that only Cake holds; the route adds it, so
no login page appears. Cake's code-server does not read `~/.config/code-server/config.yaml`.
Browser VS Code instead requires a separate
origin; use the HTTPS configuration below rather than exposing a same-origin editor path.

### Backend development previews

The embedded Browser and CDP run on the **viewing desktop**. Ordinary
`http://localhost:5173/` is desktop-local. To deliberately view a service on the
backend's IPv4 loopback, enter `backend://localhost:5173/` in the remote desktop's
Browser address bar. This is an address-bar mapping, not a CDP navigation scheme.
Browser Mode/CDP is unavailable in the browser application.

#### Native browser deadlines

Local and remote desktop Chromium use the same native deadlines:

- CDP commands, including `Page.captureScreenshot`: **30 seconds**. This leaves
  headroom for rendering/encoding without holding an agent indefinitely.
  `browser.cdp.timeoutMs` accepts an explicit **1–600000ms** native budget for
  shorter deadlines or deliberate long evaluations/waits. It is not sent as a
  CDP parameter; Chromium's own parameter deadlines and earlier caller aborts
  remain effective. There is no retry.
- Browser startup and explicit URL navigation: **60 seconds**, allowing for
  DNS/TLS/redirects. Expiry or abort calls `webContents.stop()` and returns an
  operation/elapsed/deadline error, not startup's ordinary error-page fallback.
- Remote browser response correlation: the native budget **plus 5 seconds**
  for desktop delivery (35s default CDP; 65s enter); buffered event reads retain
  their 15s response budget. Disconnection, cancellation and deadlines remove
  pending backend correlation; late replies cannot complete another request.

Electron does not expose per-command CDP cancellation. On native CDP expiry or
abort Cake detaches the debugger, releasing pending transport commands and
resetting enabled domains. Concurrent commands on that attachment fail too;
subsequent explicit commands can reattach. Cake removes each operation's timer,
abort listener and disconnect listeners on every settlement. Detach/destruction/
renderer-process loss release the wait without awaiting Chromium's Promise.

Timeout, abort or disconnect means **outcome unknown**, not success or permission
for a safe retry. Detach cannot undo page JavaScript, navigation, downloads or
other effects already initiated. Native cancellation is best-effort if Electron
is already unavailable; Cake never kills a process or closes the user's page.
Backend cancellation currently does not send a cross-host cancellation event to
an already-dispatched desktop request; that desktop work remains bounded by its
native deadline. Timers also cannot fire while the host event loop is blocked.

All Cake commands also have a **five-minute maximum caller wait** at
`CakeOperationRegistry.invoke`, shared by registered Pi tools, permanent chats and
internal/direct Cake dispatch. This includes execution and result projection;
earlier caller cancellation and shorter native deadlines still win. There are
no automatic retries. The only time not counted is an `interview.open` question
waiting for the user: `waitForPerson` in `cake-operation-deadline.ts` pauses the
budget, including the outer one of a permanent chat, and resumes it after the answer. Even handlers that ignore cancellation
cannot hold the caller indefinitely. As with native deadlines, a blocked host
event loop can delay the timer; this is not process preemption.

Expiry raises `TimeoutError` naming the command and limit and requests cooperative
cancellation, but does not wait for cleanup or guarantee rollback. A timed-out
merge, write or session launch may still commit: inspect authoritative state
before deciding whether to retry. Durable Cake calls remain unsafe to replay.
Nested dispatch sharing the caller signal inherits its remaining budget; each
independent invocation is capped too. Late rejection is consumed, not replayed.

The budget is for the call, not work already handed to a background owner.
Asynchronous launch/follow-up returns a receipt; the worker continues with its
existing result-delivery policy after the call settles. Explicit blocking
subagent calls and the browser element picker are capped as well. Browser UI interactions outside Cake
dispatch retain their native/user-selection lifetimes. Bash and non-Cake scripts
retain their own deadlines.

The service must listen on backend `127.0.0.1`, on a port from 1024–9999. Cake forwards
it through `/preview/` on the existing endpoint to an isolated device-loopback origin;
no additional backend port needs public exposure. Carry both `/preview/` and `/rpc`
through the authenticated tunnel/proxy. Native bridge credentials are not Cake login.

Root assets and same-origin WebSocket/HMR paths work without a custom asset base.
Forwarding is bounded and does not support arbitrary ports, paths, cross-origin
redirects or companion services. Host-only cookies stay on the isolated preview origin;
Cake credentials are not forwarded. Closing/disconnecting revokes leases. These are
development previews, not a general reverse proxy or provider-login channel.

## Browser access

```sh
pnpm build:server
CAKE_HOME=/absolute/path/to/isolated-cake-data \
PI_CODING_AGENT_DIR=/absolute/path/to/isolated-pi-agent \
CAKE_SERVER_ENABLED=true \
CAKE_SERVER_BROWSER_ENABLED=true \
  pnpm start:server
```

Open the actual HTTP address printed at startup (normally `http://127.0.0.1:4317/`).
Browser serving allows exact same-origin WebSocket access by default. An explicit
`CAKE_SERVER_ALLOWED_ORIGINS` replaces that default. HTTPS is needed for secure-context
browser features outside loopback.

Each browser tab keeps its own navigation and unsent drafts in `sessionStorage` across
refreshes; closing the tab, or an app opened from the Home Screen, ends that state. The last
place is also kept in `localStorage`, so opening `/` returns to it. Messages that
Cake does not have yet are kept in `localStorage`, and their files in IndexedDB. An open page sends
its own; when it closes, the page the person looks at next continues with them. On plain HTTP they
are lost with the page. Native-only capabilities such as embedded Browser/CDP remain desktop-only.

### Page addresses

Each destination has an address, defined once in
[page-address.ts](../../src/contracts/application/page-address.ts). It holds only IDs:

| Address                                      | Opens                                               |
| -------------------------------------------- | --------------------------------------------------- |
| `/`                                          | The last place in this browser, or Cake Chat        |
| `/cake-chat`                                 | Global Cake Chat                                    |
| `/project-chat/<project key>`                | A Project Chat                                      |
| `/session/<id>`                              | A Project Session                                   |
| `…/side-chat/<id>`                           | A side chat over one of the chats above, repeatable |
| `…/subagent/<id>`                            | A subagent over one of the chats above              |
| `…?todo=<id>`                                | A to-do of Cake Chat or a Project Chat              |
| `…?panel=to-dos`                             | A Workspace panel tab that covers the chat          |
| `…?panel=automations&automation=<id>`        | An automation in the tab that covers the chat       |
| `/automations`, `/automations/<id>`          | The Automations tab of Cake Chat                    |
| `/automations/new`, `/automations/<id>/edit` | The automation form                                 |
| `/automation-run/<id>`                       | One automation run                                  |
| `/settings/<section>`                        | A settings section                                  |
| `/artifacts`, `/start`                       | Artifacts, and the empty workbench                  |

`BrowserHistoryStore` derives the address from the Stores and hands Back and Forward to them, so
there is one history. In the browser it replaces the history that the desktop app keeps. Opening an
address only navigates. If its destination is gone or was resolved, the nearest chat opens and a
notice says so. The listener serves the app for these addresses only; other paths stay `404`.

Files under `/assets/` have content hashes in their names. The listener compresses them and lets the
browser keep them, privately, for a year. The page itself and all other files are never stored.

### Browser VS Code behind HTTPS

Cake offers VS Code only in a browser that can show it: over plain HTTP, or over HTTPS with the
editor origin below. The desktop's internet address has none. The listener writes the editor's
port and origin into the page as `cake-editor-port` and `cake-editor-origin` tags, and
`pageHasEditor` checks them before the first render with the rule that later opens the editor.
Without an editor there is no **Code** tab, and no switcher if only **Chat** is left; the chat's
title and buttons then take its row, on phones only when the screen is low. Chats saved
in Code mode open in Chat. Files and changed files open in Cake's read-only viewer, without a
diff, and the Toggle Changes shortcut shows Cake's own Changes panel. Links to sound and video play in the
browser, and [other files](../architecture/vscode-tools.md#links-to-files-in-a-chat) can be downloaded.

VS Code must have a **different origin** from Cake, not `/editor/` on Cake's public
hostname. Example: one TLS proxy serves `cake.example.com` and `editor.example.com`
on 443, forwarding them to separate internal listeners:

```sh
CAKE_HOME=/absolute/path/to/isolated-cake-data \
PI_CODING_AGENT_DIR=/absolute/path/to/isolated-pi-agent \
CAKE_SERVER_ENABLED=true \
CAKE_SERVER_BROWSER_ENABLED=true \
CAKE_SERVER_BIND=127.0.0.1 \
CAKE_SERVER_PORT=4317 \
CAKE_SERVER_EDITOR_PORT=4318 \
CAKE_SERVER_ALLOWED_HOSTS=cake.example.com \
CAKE_SERVER_ALLOWED_ORIGINS=https://cake.example.com \
CAKE_SERVER_EDITOR_PUBLIC_ORIGIN=https://editor.example.com \
CAKE_SERVER_PROXY_AUTHENTICATES=true \
  pnpm start:server
```

Representative nginx routing, **in addition to authenticated access protection for both
hosts** and trusted TLS certificates:

```nginx
map $http_upgrade $connection_upgrade { default upgrade; '' close; }
server {
    listen 443 ssl;
    server_name cake.example.com;
    ssl_certificate /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;
    location / {
        proxy_pass http://127.0.0.1:4317;
        proxy_set_header Host $host;
        proxy_set_header Origin $http_origin;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
    }
}
server {
    listen 443 ssl;
    server_name editor.example.com;
    ssl_certificate /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;
    location / {
        proxy_pass http://127.0.0.1:4318;
        proxy_set_header Host $host;
        proxy_set_header Origin $http_origin;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
    }
}
```

Use exact public Host authorities, including non-default ports. The backend does not
infer external URLs from forwarded headers. To retain direct LAN app access, explicitly
add its exact Host and Origin to the corresponding allowlists. Never rewrite the editor
onto Cake's origin, strip WebSocket Origin headers, use wildcard CORS, or expose internal
listeners to untrusted clients. Separate origins isolate editor cookies/storage; separate
paths do not. The editor listener serves only active editor leases, not app assets or RPC.

### Server configuration

| Variable                           | Default                                            | Purpose                                                                                     |
| ---------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `CAKE_SERVER_ENABLED`              | `false`                                            | Explicit network-listener opt-in.                                                           |
| `CAKE_SERVER_BIND`                 | `127.0.0.1`                                        | Bind interface/hostname; external binding must be deliberate.                               |
| `CAKE_SERVER_PORT`                 | `4317`                                             | Port, or `0` for an ephemeral port.                                                         |
| `CAKE_SERVER_BROWSER_ENABLED`      | `false`                                            | Serve browser assets; requires the listener enabled.                                        |
| `CAKE_SERVER_EDITOR_PORT`          | `0`                                                | Separate browser-editor listener; use a fixed port with a public editor origin.             |
| `CAKE_SERVER_EDITOR_PUBLIC_ORIGIN` | Unset                                              | Exact HTTPS origin, distinct from the app; requires browser assets and a fixed editor port. |
| `CAKE_SERVER_ALLOWED_HOSTS`        | Bound host/actual port                             | Comma-separated exact Host authorities; no wildcards.                                       |
| `CAKE_SERVER_ALLOWED_ORIGINS`      | None for RPC-only; same-origin for browser serving | Exact HTTP(S) origins without paths/trailing slash; explicit entries replace defaults.      |
| `CAKE_SERVER_ALLOW_MISSING_ORIGIN` | `false`                                            | Allow native clients without Origin; supplied origins still validate.                       |
| `CAKE_SERVER_PROXY_AUTHENTICATES`  | `false`                                            | Your proxy authenticates everyone. Funnel requests stay refused.                            |
| `CAKE_SERVER_MAX_PAYLOAD_BYTES`    | `1048576`                                          | RPC WebSocket message cap; see the configuration schema for bounds.                         |

## Disconnects and recovery

- Accepted turns continue after clients disconnect or sharing is disabled. **Stop**
  is separate. Turns do not survive a backend restart as live work. Startup recovery offers
  unfinished inputs again, for Project Sessions and permanent chats alike; reconnecting
  the transport recovers no execution.
- A message keeps one ID until Cake confirms it. After a lost connection the browser sends it
  again under that ID, and the backend recognises one it already has, also after a restart.
  This covers prompts, queued messages, steering, edits and the first message of a new session
  or side chat. **Take back** and **Cancel** return a message to the composer,
  also one that already waits in the backend's queue, unless the agent has it. The chat decides that
  in one step with handing the message over, and the page shows only that answer: the text comes back,
  or a notice says **Already sent**. Until then it says **Cancelling…**, also after a reload. A
  cancelled message stays refused, so a late copy of it does not arrive either.
- The browser keeps a message from the moment the composer clears. If the page closes while a
  message is still cleaned up or its session loads, the next page sends it as it was written. The
  first message of a new session comes back instead if its session was not requested yet.
- A refused message returns to its composer, below newer text. While its chat is not on screen, a
  notice shows its text to copy or discard, and the browser keeps it.
- Sending to a resolved session restores it. Checking or taking back a message does not.
- Other changes, such as deleting or merging, wait up to 15 seconds for a connection and are
  never repeated. One whose answer was lost says so where it was started. Nothing else is blocked.
- One notice reports the connection: reconnecting, offline or signed out. It appears after
  4 seconds. An expired sign-in keeps waiting messages for the same account and offers
  **Sign in**. **Sign out of Cake** deletes them, and asks first.
- A page keeps the pieces of large chats it received and names them when it reconnects, so the
  backend sends only what changed. A restart of the page starts without them.
- The backend logs **Browser connected** and **Browser disconnected** with the close code, cause,
  duration, idle time and byte counts, and **Repeated message recognised** with the message ID.
  These entries contain no message text, sign-in data or addresses.
- A connection that died without notice is replaced after 20 seconds, or within about 5 seconds
  once a message or a cancellation has to leave or the page wakes up. Each ping has to be answered:
  arriving data alone does not show that the page can still send. Where answers are slow, the page
  waits longer.
- **Message received** and **Session turn accepted** show how long Cake took with a message.
  **Message left a browser** follows once the page knows the outcome. It says how long the message
  waited in the page (`preparingMs`, `earlierMessageMs`, `noConnectionMs`) and for its answer
  (`answerMs`), how many connections it lost, and how long after sending it was cancelled, with the
  result in `outcome`. `turnRunning` means that the page saw a turn running, which the message
  then waits for in Cake, not in the page.
- Terminal shells belong to their connection and close on disconnect; restarting is
  explicit. Editor and preview leases must also be reacquired deliberately.
- Pending device requests stay with their selected recipient and cancel on its loss.
  Another desktop deliberately opening/submitting in a session can become the recipient
  for subsequent requests; merely observing does not take control. This is one user's
  multi-view environment, not multiplayer access isolation.
- Generic local attachments are uploaded for backend use. Admitted files remain durable
  for Pi path references, including across restart; later turn rejection can conservatively
  retain an already-materialized file. A local device path is not a backend path.

## Verification commands

Use isolated data and controlled providers; these commands do not establish real-provider
login compatibility or platform deployment qualification:

```sh
pnpm test:integration tests/integration/network-rpc.test.ts tests/integration/network-server.test.ts tests/integration/headless-backend.test.ts
pnpm test:integration tests/integration/browser-chat.test.ts tests/integration/browser-assets.test.ts
```

For remote Electron checks, rebuild desktop and server from the same settled source first.
Follow [Electron testing](electron-testing.md) for hidden-window and targeted-test rules.
Keep deployment results, benchmark numbers and implementation history in artifacts.
