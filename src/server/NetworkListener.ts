import { NodeSocketServer } from "@effect/platform-node-shared";
import { exactHost, exactOrigin, exactHttpsOrigin } from "../contracts/desktop/network-access";
import {
  Array as Arr,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Result,
  Schema,
  Scope,
} from "effect";
import { RpcSerialization } from "effect/rpc";
import { Socket, SocketServer } from "effect/socket";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
  browserAssetAt,
  type BrowserAsset,
  browserAssetCaching,
  encodeBrowserAsset,
  immutableCaching,
  isPublicBrowserAsset,
  loadBrowserAssets,
} from "./browserAssets";
import {
  inlineWidgetFrame,
  inlineWidgetOutput,
  inlineWidgetResource,
} from "../services/widgets/inline-widget-document-registry";
import { extensionCompanionModuleSource } from "../services/pi/runtime/extension-companion-module-registry";
import { inlineWidgetContentSecurityPolicy } from "../services/electron/inline-widget-policy";
import { editorOriginMeta, editorPortMeta } from "../contracts/vscode/editor-page";
import {
  browserSaveLimitMeta,
  MAX_BROWSER_MESSAGE_BYTES,
  MAX_BROWSER_SAVE_BYTES,
} from "../contracts/artifacts/large-state-saves";
import { VsCodeServer } from "../services/vscode/VsCodeServer";
import { linkedFilesPath } from "../contracts/filesystem/linked-file-address";
import { serveLinkedFile } from "../services/filesystem/linked-files";
import { httpsHosts, isPublicRequest, type ProxyExpectations } from "./publicRequests";
import { connectionDeadlines, limitWaitingConnections } from "./waitingConnections";
import { makeLargeSaves, MAX_SIGNED_IN_FRAME_BYTES } from "./largeSaves";
import { editorProxyTarget, proxyEditorHttp, proxyEditorSocket } from "./editorProxy";
import { EditorBrowserPort } from "../services/vscode/EditorBrowserPort";
import type { VsCodeServer as VsCodeServerType } from "../services/vscode/VsCodeServer";
import { previewProxyTarget, proxyPreviewHttp, proxyPreviewSocket } from "./previewProxy";
import type { CakeChatRuntimeConfiguration } from "../services/cake-chats/CakeChatConfiguration";
import { makeBackendRpcServerLive } from "../ipc/server/BackendRpcServer";
import { standaloneSocketProtocol } from "../ipc/transport/StandaloneSocketProtocol";
import { PIECES_PROTOCOL } from "../ipc/transport/socketPieces";
import { pieceSplitter } from "../ipc/transport/pieceSplitter";
import { parseRendererRpcMessage } from "../ipc/transport/ElectronRpcTransport";
import { cakeRpcPayloadSchemas } from "../contracts/application/cake-rpc-contract";
import { RendererRequestCoordinator } from "../services/renderer-requests/RendererRequestCoordinator";
import type { PreviewLeases } from "../services/browser/PreviewLeases";
import type { RemoteAccess } from "../services/remote-access/RemoteAccess";
import {
  SignedInBrowsersAccess,
  type SignedInBrowsersControl,
} from "../services/remote-access/SignedInBrowsersAccess";

const unexpectedOrigin = "Unexpected Origin";
const publicWithoutSignIn = "Public access needs sign-in";

export const NetworkListenerOptions = Schema.Struct({
  browserAssetsDirectory: Schema.optionalKey(Schema.NonEmptyString),
  bind: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(253))),
  port: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65535 })),
  path: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^\/[a-zA-Z0-9/_-]+$/), Schema.isMaxLength(256)),
  ),
  allowedHosts: Schema.optionalKey(Schema.Array(exactHost).check(Schema.isMaxLength(64))),
  allowedOrigins: Schema.optionalKey(Schema.Array(exactOrigin).check(Schema.isMaxLength(64))),
  editorPort: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65535 })),
  ),
  editorPublicOrigin: Schema.optionalKey(exactHttpsOrigin),
  allowMissingOrigin: Schema.optionalKey(Schema.Boolean),
  proxyAuthenticates: Schema.optionalKey(Schema.Boolean),
  maxPayloadBytes: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 16 * 1024 * 1024 })),
  ),
});
export interface NetworkListenerOptions extends Schema.Schema.Type<typeof NetworkListenerOptions> {}

export class NetworkListenerError extends Schema.TaggedError<NetworkListenerError>()(
  "NetworkListenerError",
  {
    message: Schema.String,
    retryableBind: Schema.optionalKey(Schema.Boolean),
  },
) {}

const retryableBind = (error: unknown) =>
  error instanceof Error &&
  "code" in error &&
  ["EADDRNOTAVAIL", "EADDRINUSE", "ENETDOWN", "ENETUNREACH"].includes(String(error.code));

const listenError =
  (address: string) => (error: NetworkListenerError | SocketServer.SocketServerError) =>
    error._tag === "NetworkListenerError"
      ? error
      : new NetworkListenerError({
          retryableBind: retryableBind(error.reason.cause),
          message: `Cannot listen on ${address}: ${String(error.reason.cause)}`,
        });

/** Widget files have exact addresses: by the token of one opening, or by their content. */
function widgetRoute(url = "") {
  const match =
    /^\/widget-assets\/(document|frame|output)\/([0-9a-f-]{36}|[0-9a-f]{64})(?:\/(assets\/[^?#]*))?$/.exec(
      url,
    );
  if (!match) return undefined;
  try {
    return { kind: match[1]!, id: match[2]!, path: decodeURIComponent(match[3] ?? "") };
  } catch {
    return undefined;
  }
}

function widgetFile({ kind, id, path }: NonNullable<ReturnType<typeof widgetRoute>>) {
  if (kind === "document") return inlineWidgetResource(id, path);
  if (kind === "output") return inlineWidgetOutput(id, path);
  const frame = path ? undefined : inlineWidgetFrame(id);
  return frame === undefined
    ? undefined
    : { data: Buffer.from(frame, "utf8"), contentType: "text/html; charset=utf-8" };
}

/** Tells the page what it has to know before it connects. The values need no escaping: a constant, a
 * port and an exact origin. */
const withPageFacts = (html: Uint8Array, facts: Record<string, string | undefined>) => {
  const metas = Object.entries(facts)
    .filter(([, content]) => content !== undefined)
    .map(([name, content]) => `<meta name="${name}" content="${content}">`)
    .join("");
  return Buffer.from(
    Buffer.from(html)
      .toString("utf8")
      .replace(/<head>/i, (head) => head + metas),
  );
};

function sendAsset(request: IncomingMessage, response: ServerResponse, asset: BrowserAsset) {
  response.setHeader("Content-Type", asset.contentType);
  response.setHeader("Vary", "Accept-Encoding");
  void encodeBrowserAsset(asset, request.headers["accept-encoding"]).then(
    ({ body, encoding }) => {
      if (response.destroyed) return;
      if (encoding) response.setHeader("Content-Encoding", encoding);
      response.setHeader("Content-Length", body.byteLength);
      response.writeHead(200);
      response.end(request.method === "HEAD" ? undefined : body);
    },
    () => response.destroy(),
  );
}

/** Streams a file that a link already opened. It ends when the browser's sign-in does. */
async function sendLinkedFile(
  request: IncomingMessage,
  response: ServerResponse,
  allowed: () => boolean,
) {
  const { status, headers, body } = await serveLinkedFile(
    request.url ?? "",
    { method: request.method, range: request.headers.range },
    allowed,
  );
  response.writeHead(status, headers);
  if (!body) {
    response.end();
    return;
  }
  // SAFETY: both types describe Node's one web stream; the cast only joins duplicate lib definitions.
  const source = Readable.fromWeb(body as ReadableStream);
  // Players drop a stream whenever they seek.
  await pipeline(source, response).catch(() => response.destroy());
}

/** Explicitly invoked by a host, never on import. Owns sockets/requests only.
 * Supply acquired backend Services in the caller's Context, NOT a new backend Layer.
 * Authentication, when supplied, protects the whole listener, except the Home Screen manifest and
 * icons. Whoever signs in has full authority. Without it, requests from the public internet are
 * refused.
 * Shared ClientConnections
 * safely separates socket identities from simultaneous desktop IPC identities.
 */
export const openNetworkListener = Effect.fn("NetworkListener.open")(function* (
  input: NetworkListenerOptions,
  configuration: {
    readonly homeDirectory: string;
    readonly cakeChat: CakeChatRuntimeConfiguration;
  },
  previews?: PreviewLeases["Service"],
  authentication?: RemoteAccess,
  signedInBrowsers?: SignedInBrowsersControl,
) {
  const options = yield* Schema.decodeUnknownEffect(NetworkListenerOptions)(input).pipe(
    Effect.mapError(
      (error) =>
        new NetworkListenerError({
          message: `Invalid network listener configuration: ${error.message}`,
        }),
    ),
  );
  const bind = options.bind ?? "127.0.0.1";
  const path = options.path ?? "/rpc";
  const maxMessageBytes = options.maxPayloadBytes ?? MAX_BROWSER_MESSAGE_BYTES;
  if (authentication && (bind !== "127.0.0.1" || options.editorPublicOrigin))
    return yield* new NetworkListenerError({
      message: "An address with sign-in requires loopback and does not expose editors.",
    });
  if (options.editorPublicOrigin) {
    const editorHostname = new URL(options.editorPublicOrigin).hostname.toLowerCase();
    const appHosts = options.allowedHosts ?? [bind];
    if (
      !options.browserAssetsDirectory ||
      !options.editorPort ||
      options.allowedOrigins?.includes(options.editorPublicOrigin) ||
      appHosts.some(
        (host) => new URL(`http://${host}`).hostname.toLowerCase() === editorHostname,
      ) ||
      options.allowedOrigins?.some(
        (origin) => new URL(origin).hostname.toLowerCase() === editorHostname,
      )
    )
      return yield* new NetworkListenerError({
        message:
          "Public editor requires browser assets, a fixed editor port, and an origin and Host distinct from the application",
      });
  }
  const scope = yield* Scope.fork(yield* Effect.scope);
  const acquire = Effect.gen(function* () {
    if (authentication) yield* Effect.addFinalizer(() => Effect.sync(() => authentication.close()));
    const editor = yield* VsCodeServer;
    const requests = yield* RendererRequestCoordinator;
    const largeSaves = yield* makeLargeSaves;
    if (previews) yield* Effect.addFinalizer(() => previews.shutdown());
    const listenerAbort = new AbortController();
    yield* Effect.addFinalizer(() => Effect.sync(() => listenerAbort.abort()));
    const assets = options.browserAssetsDirectory
      ? yield* loadBrowserAssets(options.browserAssetsDirectory)
      : undefined;
    const expectedProxy = {
      httpsHosts: httpsHosts([...(options.allowedOrigins ?? []), options.editorPublicOrigin]),
      proxyAuthenticates: options.proxyAuthenticates === true,
    };
    const isolatedEditor = assets !== undefined;
    const editorServer =
      isolatedEditor && !authentication
        ? yield* openIsolatedEditorListener(
            bind,
            options.allowedHosts,
            options.editorPort ?? 0,
            options.editorPublicOrigin,
            expectedProxy,
            editor,
            listenerAbort.signal,
          )
        : undefined;
    const editorPort = editorServer?.port;
    const entry = assets?.get("/");
    if (assets && entry)
      assets.set("/", {
        ...entry,
        body: withPageFacts(entry.body, {
          "cake-sign-in": authentication && "required",
          [browserSaveLimitMeta]: String(
            authentication ? Math.max(maxMessageBytes, MAX_BROWSER_SAVE_BYTES) : maxMessageBytes,
          ),
          [editorPortMeta]: editorPort?.toString(),
          [editorOriginMeta]: options.editorPublicOrigin,
        }),
      });
    const directEditorOrigins =
      editorPort === undefined
        ? []
        : (options.allowedHosts ?? [bind]).map((host) => {
            const authority = host === bind ? bracketHost(host) : host;
            const hostname = bracketHost(new URL(`http://${authority}`).hostname);
            return `http://${hostname}:${editorPort}`;
          });
    const isGoogleCallback = (request: IncomingMessage) =>
      authentication?.isGoogleCallback(request) === true;
    const refusal = (request: IncomingMessage, upgrade: boolean): string | undefined => {
      if (!authentication && isPublicRequest(request, expectedProxy)) return publicWithoutSignIn;
      const names = request.rawHeaders
        .filter((_value, index) => index % 2 === 0)
        .map((name) => name.toLowerCase());
      if (
        names.filter((name) => name === "host").length !== 1 ||
        names.filter((name) => name === "origin").length > 1
      )
        return "Ambiguous Host or Origin";
      const authority = `${bind.includes(":") ? `[${bind}]` : bind}:${request.socket.localPort}`;
      const hosts = options.allowedHosts?.map((entry) => entry.toLowerCase()) ?? [
        new URL(`http://${authority}`).host,
      ];
      const host = request.headers.host?.toLowerCase();
      if (!host || !hosts.includes(host)) return "Unexpected Host";
      const origin = request.headers.origin;
      // Google posts the sign-in result from accounts.google.com/gsi/transform. That page sets a
      // no-referrer policy, so browsers send Origin:null. Any site can send null too, so it proves
      // nothing. It is safe here because this callback never trusts Origin: it needs the HttpOnly
      // nonce cookie, the same nonce in a Google-signed token, and Google's double-submit token.
      if (
        !upgrade &&
        isGoogleCallback(request) &&
        (origin === "https://accounts.google.com" || origin === "null")
      )
        return undefined;
      // Opaque sandbox frames send Origin:null for fonts. Only a live exact resource
      // capability may cross that origin; RPC, application and workspace routes cannot.
      if (
        origin === "null" &&
        !upgrade &&
        (request.method === "GET" || request.method === "HEAD")
      ) {
        const route = widgetRoute(request.url);
        if (route?.path && widgetFile(route)) return undefined;
      }
      // Serving explicitly enables exact HTTP same-origin access. Explicit origins replace this default.
      const editorRoute = !isolatedEditor && request.url?.startsWith("/editor/") === true;
      const previewRoute = request.url?.startsWith("/preview/") === true;
      const origins =
        editorRoute || previewRoute
          ? [new URL(`http://${host}`).origin, new URL(`https://${host}`).origin]
          : (options.allowedOrigins ?? (assets ? [new URL(`http://${host}`).origin] : []));
      if (
        origin === undefined
          ? upgrade && (editorRoute || previewRoute || options.allowMissingOrigin !== true)
          : origin === options.editorPublicOrigin ||
            directEditorOrigins.includes(origin) ||
            !origins.includes(origin)
      )
        return unexpectedOrigin;
      return undefined;
    };
    const serveApplication = (request: IncomingMessage, response: ServerResponse) => {
      // Arbitrary editor/preview content must not run on the authenticated Cake origin.
      if (
        authentication &&
        (request.url?.startsWith("/editor/") || request.url?.startsWith("/preview/"))
      ) {
        response.writeHead(403);
        response.end("Editors and previews are not available at this address");
        return;
      }
      if (request.url?.startsWith("/preview/")) {
        const target = previews && previewProxyTarget(previews, request);
        if (!target) {
          response.writeHead(403);
          response.end("Invalid preview lease or bridge");
          return;
        }
        proxyPreviewHttp(request, response, target, listenerAbort.signal);
        return;
      }
      if (!isolatedEditor && request.url?.startsWith("/editor/")) {
        const target = editorProxyTarget(editor, request.url);
        if (!target) {
          response.writeHead(403);
          response.end("Invalid editor lease or route");
          return;
        }
        proxyEditorHttp(request, response, target, listenerAbort.signal);
        return;
      }
      if (request.method !== "GET" && request.method !== "HEAD") {
        response.writeHead(405, { Allow: "GET, HEAD" });
        response.end();
        return;
      }
      if (request.url?.startsWith(linkedFilesPath)) {
        void sendLinkedFile(
          request,
          response,
          () => !authentication || authentication.signedIn(request),
        );
        return;
      }
      // Exact, capability-addressed in-memory publications only. Never proxy a path or
      // read a workspace file on behalf of a sandboxed frame.
      const route = widgetRoute(request.url);
      const resource = route && widgetFile(route);
      const moduleToken = /^\/widget-assets\/module\/([0-9a-f]{64})$/.exec(request.url ?? "")?.[1];
      const module = moduleToken ? extensionCompanionModuleSource(moduleToken) : undefined;
      if (resource !== undefined || module !== undefined) {
        const asset = {
          body: resource?.data ?? Buffer.from(module ?? "", "utf8"),
          contentType: resource?.contentType ?? "text/javascript; charset=utf-8",
        };
        response.setHeader("Referrer-Policy", "no-referrer");
        if (resource !== undefined) {
          if (route?.kind === "output") {
            response.setHeader("Cache-Control", immutableCaching);
            // The body can be compressed, and a download shows how far it is.
            response.setHeader("Cake-Content-Length", asset.body.byteLength);
          }
          if (route?.kind !== "output" || route.path)
            response.setHeader("Access-Control-Allow-Origin", "*");
          // Keep published content opaque even when opened outside its sandboxed iframe.
          response.setHeader(
            "Content-Security-Policy",
            `${inlineWidgetContentSecurityPolicy}; sandbox allow-scripts allow-downloads`,
          );
        }
        sendAsset(request, response, asset);
        return;
      }
      const asset = assets && browserAssetAt(assets, request.url ?? "");
      if (!asset) {
        response.writeHead(404);
        response.end("Not found");
        return;
      }
      const caching = browserAssetCaching(request.url ?? "");
      if (caching) response.setHeader("Cache-Control", caching);
      const browserHost = bracketHost(new URL(`http://${request.headers.host}`).hostname);
      const frameOrigin =
        editorPort === undefined
          ? "'none'"
          : [`http://${browserHost}:${editorPort}`, options.editorPublicOrigin]
              .filter((origin) => origin !== undefined)
              .join(" ");
      response.setHeader(
        "Content-Security-Policy",
        `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; frame-src 'self' blob: ${frameOrigin}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`,
      );
      sendAsset(request, response, asset);
    };
    const http = yield* Effect.acquireRelease(
      Effect.sync(() =>
        createServer(connectionDeadlines(authentication !== undefined), (request, response) => {
          waiting.begin(response);
          const denied = refusal(request, false);
          response.setHeader("X-Content-Type-Options", "nosniff");
          response.setHeader("Cache-Control", "no-store");
          if (denied) {
            if (denied === unexpectedOrigin && isGoogleCallback(request)) {
              authentication?.rejectGoogleCallback(response);
              return;
            }
            // Closing also ends a body that is still arriving.
            response.writeHead(403, { Connection: "close" });
            response.end(denied);
            return;
          }
          if (authentication && !isPublicBrowserAsset(request.method, request.url)) {
            void authentication
              .handleHttp(request, response)
              .then((handled) => {
                if (handled || response.destroyed) return;
                waiting.admit(request.socket);
                serveApplication(request, response);
              })
              .catch(() => {
                if (!response.headersSent) response.writeHead(500);
                response.end("Remote authentication failed");
              });
            return;
          }
          if (!authentication) waiting.admit(request.socket);
          serveApplication(request, response);
        }),
      ),
      (server) =>
        Effect.callback<void>((resume) => {
          server.close(() => resume(Effect.void));
          server.closeAllConnections();
        }),
    );
    const waiting = limitWaitingConnections(http);
    // Only Cake's own messages are compressed. Editors and previews keep their streams as they are.
    http.on("upgrade", (request: IncomingMessage) => {
      if (request.url !== path) delete request.headers["sec-websocket-extensions"];
    });
    const [socketServer] = yield* Effect.all(
      [
        NodeSocketServer.makeWebSocket({
          server: http,
          // The editor's extension-host initialization exceeds the RPC message cap.
          // RPC keeps its own stricter bound before decoding below.
          maxPayload: authentication ? MAX_SIGNED_IN_FRAME_BYTES : 16 * 1024 * 1024,
          // Chats are long, repetitive text. Compressed they cost a phone a fraction of the data.
          perMessageDeflate: { threshold: 1024 },
          // ws validates Upgrade/method/version; these checks precede its upgrade acceptance.
          verifyClient: (info, done) => {
            if (authentication && info.req.url !== path)
              return done(false, 403, "Only Cake RPC is available at this address");
            const previewRoute = info.req.url?.startsWith("/preview/") === true;
            if (
              info.req.url !== path &&
              (isolatedEditor || !editorProxyTarget(editor, info.req.url ?? "", true)) &&
              !previewRoute
            )
              return done(false, 404, "Unknown RPC, editor or preview path");
            const denied = refusal(info.req, true);
            if (denied) return done(false, 403, denied);
            if (authentication && !authentication.authorizeUpgrade(info.req))
              return done(false, 401, "Sign-in required");
            if (previewRoute && (!previews || !previewProxyTarget(previews, info.req)))
              return done(false, 403, "Invalid preview lease or bridge");
            waiting.admit(info.req.socket);
            done(true);
          },
        }),
        Effect.callback<void, NetworkListenerError>((resume) => {
          http.once("error", (error) =>
            resume(
              Effect.fail(
                new NetworkListenerError({
                  message: `Cannot listen on ${bind}:${options.port}: ${String(error)}`,
                  retryableBind: retryableBind(error),
                }),
              ),
            ),
          );
          http.listen(options.port, bind, () => resume(Effect.void));
        }),
      ],
      { concurrency: "unbounded" },
    ).pipe(Effect.mapError(listenError(`${bind}:${options.port}`)));
    if (previews) yield* previews.configure();
    const ownedSockets = SocketServer.SocketServer.of({
      ...socketServer,
      run: (handler) =>
        socketServer.run((socket) =>
          Effect.gen(function* () {
            // NodeSocketServer supplies IncomingMessage at runtime but SocketServer.run's generic
            // signature does not express that provided service.
            const request = yield* Effect.serviceOption(NodeSocketServer.IncomingMessage);
            if (Option.isNone(request))
              return yield* Effect.die("Node WebSocket request context missing");
            // Closing a listener must not wait for a peer to finish a WebSocket close handshake.
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                request.value.socket.destroy();
              }),
            );
            if (request.value.url?.startsWith("/preview/")) {
              const target = previews && previewProxyTarget(previews, request.value);
              if (!target) return;
              const protocol = request.value.headers["sec-websocket-protocol"];
              if (
                protocol !== undefined &&
                (!Predicate.isString(protocol) ||
                  protocol.length > 128 ||
                  !/^[a-zA-Z0-9._-]+$/.test(protocol))
              )
                return;
              return yield* proxyPreviewSocket(target, protocol);
            }
            if (request.value.url !== path) {
              const target = isolatedEditor
                ? undefined
                : editorProxyTarget(editor, request.value.url ?? "", true);
              if (!target) return;
              return yield* proxyEditorSocket(target);
            }
            const activity = yield* recordConnection(request.value);
            const admitSave = yield* largeSaves.connect(request.value.socket);
            const inPieces = request.value.headers["sec-websocket-protocol"]
              ?.split(",")
              .some((protocol) => protocol.trim() === PIECES_PROTOCOL);
            const pieces = inPieces ? pieceSplitter() : undefined;
            const bounded = Socket.make({
              writer: Effect.map(socket.writer, (writer) => ({
                ...writer,
                write: (data) => {
                  if (!pieces || !Predicate.isString(data)) {
                    activity.sent(data);
                    return writer.write(data);
                  }
                  const frames = pieces.split(data);
                  frames.forEach(activity.sent);
                  return writer.writeAll(frames);
                },
              })),
              reader: Effect.gen(function* () {
                const reader = yield* socket.reader;
                const writer = yield* socket.writer;
                const pull: Socket.Reader["pull"] = Effect.gen(function* () {
                  const frames = yield* reader.pull;
                  activity.received(frames);
                  const batch = yield* Effect.filter(
                    frames.filter(
                      (frame) => !(pieces && Predicate.isString(frame) && pieces.accept(frame)),
                    ),
                    Effect.fn("NetworkListener.checkFrame")(function* (data: string | Uint8Array) {
                      const size = Predicate.isString(data)
                        ? Buffer.byteLength(data)
                        : data.byteLength;
                      if (
                        size > maxMessageBytes &&
                        authentication?.activeOn(request.value.socket) !== undefined
                      ) {
                        const save = yield* admitSave(data, size);
                        if (save?.accepted) return true;
                        if (save) {
                          activity.sent(save.answer);
                          yield* writer.write(save.answer);
                          return false;
                        }
                      }
                      // Ordinary RPC retains its configured ceiling. Only a pending targeted
                      // widget PNG or browser screenshot can use the separate 12-MiB image cap.
                      const capturePayload = (() => {
                        if (size <= 1024 * 1024 || size > 12 * 1024 * 1024) return undefined;
                        try {
                          const parsed = parseRendererRpcMessage(
                            JSON.parse(
                              Predicate.isString(data) ? data : Buffer.from(data).toString("utf8"),
                            ),
                          );
                          if (
                            Result.isFailure(parsed) ||
                            parsed.success._tag !== "Request" ||
                            parsed.success.tag !== "widgets.respond-widget-capture"
                          )
                            return undefined;
                          const payload = Schema.decodeUnknownOption(
                            cakeRpcPayloadSchemas["respond-widget-capture"],
                          )(parsed.success.payload);
                          return Option.isSome(payload) ? payload.value : undefined;
                        } catch {
                          return undefined;
                        }
                      })();
                      const browserScreenshot = (() => {
                        if (size <= 1024 * 1024 || size > 12 * 1024 * 1024) return undefined;
                        try {
                          const parsed = parseRendererRpcMessage(
                            JSON.parse(
                              Predicate.isString(data) ? data : Buffer.from(data).toString("utf8"),
                            ),
                          );
                          if (
                            Result.isFailure(parsed) ||
                            parsed.success._tag !== "Request" ||
                            parsed.success.tag !== "browser.respond-browser-native"
                          )
                            return undefined;
                          const payload = Schema.decodeUnknownOption(
                            cakeRpcPayloadSchemas["respond-browser-native"],
                          )(parsed.success.payload);
                          if (Option.isNone(payload) || payload.value.result.status !== "completed")
                            return undefined;
                          const screenshot = Schema.decodeUnknownOption(
                            Schema.Struct({
                              data: Schema.String.check(Schema.isMaxLength(11_000_000)),
                            }),
                          )(payload.value.result.value);
                          if (Option.isNone(screenshot)) return undefined;
                          return payload.value;
                        } catch {
                          return undefined;
                        }
                      })();
                      const largeCapture = yield* capturePayload
                        ? requests.hasPendingWidgetCapture(
                            capturePayload.requestId,
                            capturePayload.sessionId,
                          )
                        : browserScreenshot
                          ? requests.hasPendingBrowserScreenshot(
                              browserScreenshot.requestId,
                              browserScreenshot.sessionId,
                            )
                          : Effect.succeed(false);
                      if (size > (largeCapture ? 12 * 1024 * 1024 : maxMessageBytes)) {
                        yield* writer.write(new Socket.CloseEvent(1009, "RPC message too large"));
                        return yield* new Socket.SocketError({
                          reason: new Socket.SocketCloseError({
                            code: 1009,
                            closeReason: "RPC message too large",
                          }),
                        });
                      }
                      return true;
                    }),
                  );
                  if (!Arr.isReadonlyArrayNonEmpty(batch)) return yield* pull;
                  return batch;
                });
                return { ...reader, pull };
              }),
            });
            return yield* handler(bounded);
          }).pipe(Effect.scoped),
        ),
    });
    const browsersAccess = Layer.succeed(SignedInBrowsersAccess, {
      signInOf: (socket) => authentication?.activeOn(socket),
      control: signedInBrowsers,
    });
    const protocol = standaloneSocketProtocol(largeSaves.answered).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(SocketServer.SocketServer, ownedSockets),
          RpcSerialization.layerJson,
          browsersAccess,
        ),
      ),
    );
    yield* Layer.buildWithScope(
      makeBackendRpcServerLive(configuration.homeDirectory, configuration.cakeChat).pipe(
        Layer.provide(protocol),
        Layer.provide(
          Layer.succeed(EditorBrowserPort, {
            port: editorPort,
            publicOrigin: options.editorPublicOrigin,
          }),
        ),
        Layer.provide(browsersAccess),
      ),
      scope,
    );
    return { address: socketServer.address, editorPort };
  });
  const address = yield* acquire.pipe(
    Scope.provide(scope),
    Effect.onError(() => Scope.close(scope, Exit.void)),
  );
  return {
    address: address.address,
    path,
    editorPort: address.editorPort,
    close: () => Scope.close(scope, Exit.void),
  };
});

const closeCauses = new Map([
  [1000, "closed by the page"],
  [1001, "page left"],
  [1006, "lost"],
  [1009, "message too large"],
  [4000, "page got no answer"],
]);
let connectionCount = 0;
type Frame = string | Uint8Array | Socket.CloseEvent;

/** Logs when a browser connects and how its connection ended, never what it sent or who it is. */
const recordConnection = Effect.fn("NetworkListener.recordConnection")(function* (
  request: IncomingMessage,
) {
  const connection = ++connectionCount;
  const opened = Date.now();
  let lastReceived = opened;
  let bytesReceived = 0;
  let bytesSent = 0;
  let code: number | undefined;
  const ws = yield* Effect.serviceOption(Socket.WebSocket);
  if (Option.isSome(ws))
    ws.value.addEventListener("close", (event) => {
      code = event.code;
    });
  const phone = /iPhone|iPad|Android/.test(request.headers["user-agent"] ?? "");
  yield* Effect.logInfo("Browser connected", { connection, phone });
  yield* Effect.addFinalizer(() => {
    const now = Date.now();
    return Effect.logInfo("Browser disconnected", {
      connection,
      phone,
      ...(code === undefined
        ? { cause: "closed by Cake" }
        : { code, cause: closeCauses.get(code) ?? "other" }),
      seconds: Math.round((now - opened) / 1_000),
      idleSeconds: Math.round((now - lastReceived) / 1_000),
      bytesReceived,
      bytesSent,
    });
  });
  const size = (data: Frame) =>
    Predicate.isString(data) || data instanceof Uint8Array ? Buffer.byteLength(data) : 0;
  return {
    received: (batch: readonly Frame[]) => {
      lastReceived = Date.now();
      for (const data of batch) bytesReceived += size(data);
    },
    sent: (data: Frame) => {
      bytesSent += size(data);
    },
  };
});

/** The browser editor is a separate, editor-only HTTP origin. The scope owning the
 * application listener also closes this socket and every proxied request. */
const openIsolatedEditorListener = Effect.fn("NetworkListener.editor")(function* (
  bind: string,
  allowedHosts: ReadonlyArray<string> | undefined,
  configuredPort: number,
  publicOrigin: string | undefined,
  expectedProxy: ProxyExpectations,
  editor: VsCodeServerType["Service"],
  signal: AbortSignal,
) {
  const refuse = (request: IncomingMessage) =>
    isPublicRequest(request, expectedProxy)
      ? publicWithoutSignIn
      : refuseEditorRequest(request, bind, allowedHosts, publicOrigin);
  const http = yield* Effect.acquireRelease(
    Effect.sync(() =>
      createServer(connectionDeadlines(false), (request, response) => {
        waiting.begin(response);
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("Cache-Control", "no-store");
        const denied = refuse(request);
        if (denied) {
          response.writeHead(403, { Connection: "close" });
          response.end(denied);
          return;
        }
        const target = editorProxyTarget(editor, request.url ?? "");
        if (!target) {
          response.writeHead(403);
          response.end("Invalid editor lease or route");
          return;
        }
        waiting.admit(request.socket);
        proxyEditorHttp(request, response, target, signal);
      }),
    ),
    (server) =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
        server.closeAllConnections();
      }),
  );
  const waiting = limitWaitingConnections(http);
  const [socketServer] = yield* Effect.all(
    [
      NodeSocketServer.makeWebSocket({
        server: http,
        maxPayload: 16 * 1024 * 1024,
        perMessageDeflate: false,
        verifyClient: (info, done) => {
          const denied = refuse(info.req);
          if (denied) return done(false, 403, denied);
          if (!editorProxyTarget(editor, info.req.url ?? "", true))
            return done(false, 404, "Invalid editor lease or socket path");
          waiting.admit(info.req.socket);
          done(true);
        },
      }),
      Effect.callback<void, NetworkListenerError>((resume) => {
        http.once("error", (error) =>
          resume(
            Effect.fail(
              new NetworkListenerError({
                retryableBind: retryableBind(error),
                message: `Cannot listen on editor ${bind}:${configuredPort}: ${String(error)}`,
              }),
            ),
          ),
        );
        http.listen(configuredPort, bind, () => resume(Effect.void));
      }),
    ],
    { concurrency: "unbounded" },
  ).pipe(Effect.mapError(listenError(`editor ${bind}:${configuredPort}`)));
  yield* socketServer
    .run(() =>
      Effect.gen(function* () {
        const request = yield* Effect.serviceOption(NodeSocketServer.IncomingMessage);
        if (Option.isNone(request)) return yield* Effect.die("Node editor request missing");
        yield* Effect.addFinalizer(() => Effect.sync(() => request.value.socket.destroy()));
        const target = editorProxyTarget(editor, request.value.url ?? "", true);
        if (target) yield* proxyEditorSocket(target);
      }).pipe(Effect.scoped),
    )
    .pipe(Effect.forkScoped);
  const address = socketServer.address;
  if (address._tag === "UnixPathAddress")
    return yield* new NetworkListenerError({
      message: "Editor listener did not acquire a TCP port",
    });
  return { port: address.port };
});

function bracketHost(hostname: string): string {
  return hostname.includes(":") && !hostname.startsWith("[") ? `[${hostname}]` : hostname;
}

function refuseEditorRequest(
  request: IncomingMessage,
  bind: string,
  allowedHosts: ReadonlyArray<string> | undefined,
  publicOrigin: string | undefined,
): string | undefined {
  const names = request.rawHeaders
    .filter((_value, index) => index % 2 === 0)
    .map((name) => name.toLowerCase());
  if (
    names.filter((name) => name === "host").length !== 1 ||
    names.filter((name) => name === "origin").length > 1
  )
    return "Ambiguous Host or Origin";
  const port = request.socket.localPort;
  if (!request.socket.localAddress || !port) return "Unexpected socket address";
  const host = request.headers.host?.toLowerCase();
  const hostnames = allowedHosts?.map((entry) => new URL(`http://${entry}`).hostname) ?? [bind];
  const expectedHosts = hostnames.map((name) => `${bracketHost(name)}:${port}`.toLowerCase());
  const external = publicOrigin !== undefined && host === new URL(publicOrigin).host;
  if (!host || (!expectedHosts.includes(host) && !external)) return "Unexpected Host";
  const origin = request.headers.origin;
  const expected = external ? publicOrigin : `http://${host}`;
  if (origin !== undefined && origin !== expected) return "Unexpected Origin";
  if (request.headers.upgrade && origin !== expected) return "Missing editor socket Origin";
  return undefined;
}
