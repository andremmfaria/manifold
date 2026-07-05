import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/connections.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/connections.py, mounted at `/api/v1/connections`. */
@tag("Connections")
@route("/api/v1/connections")
interface Connections {
  @get
  @operationId("listConnections")
  listConnections(): Connection[] | AuthErrors;

  @post
  @operationId("createConnection")
  createConnection(@body body: ConnectionCreateRequest): {
    @statusCode statusCode: 201;
    @body body: Connection;
  } | AuthErrors | BadRequestError | UnprocessableEntityError;

  @post
  @route("/oauth/start")
  @operationId("oauthStart")
  oauthStart(
    @body body: OAuthStartRequest
  ): ConnectionAuthUrlResponse | AuthErrors | BadRequestError | UnprocessableEntityError;

  @get
  @route("/{connection_id}")
  @operationId("getConnection")
  getConnection(@path connection_id: string): Connection | AuthErrors | NotFoundError;

  @patch
  @route("/{connection_id}")
  @operationId("updateConnection")
  updateConnection(
    @path connection_id: string,
    @body body: ConnectionUpdateRequest
  ): Connection | AuthErrors | NotFoundError | UnprocessableEntityError;

  @delete
  @route("/{connection_id}")
  @operationId("deleteConnection")
  deleteConnection(@path connection_id: string): {
    @statusCode statusCode: 204;
  } | AuthErrors | NotFoundError;

  @get
  @route("/{connection_id}/auth-url")
  @operationId("getConnectionAuthUrl")
  getConnectionAuthUrl(
    @path connection_id: string
  ): ConnectionAuthUrlResponse | AuthErrors | NotFoundError;

  /** Queues a background sync (202) but falls back to running it inline, synchronously, if the
   * task broker is unreachable — in the inline-fallback case the response still reports
   * whatever terminal status the inline run reached (`success`/`failed`), not `queued`. */
  @post
  @route("/{connection_id}/sync")
  @operationId("triggerConnectionSync")
  triggerConnectionSync(@path connection_id: string): {
    @statusCode statusCode: 202;
    @body body: ConnectionSyncResponse;
  } | AuthErrors | NotFoundError;

  /** CONTRACT DECISION: response is `{items: SyncRun[]}` (no pagination envelope) plus an
   * optional `limit` query param — see ConnectionSyncRunsResponse doc comment. */
  @get
  @route("/{connection_id}/sync-runs")
  @operationId("listConnectionSyncRuns")
  listConnectionSyncRuns(
    @path connection_id: string,
    @query @minValue(1) limit?: int32
  ): ConnectionSyncRunsResponse | AuthErrors | NotFoundError;

  /** EXTENSION beyond Python parity (plan §8 Phase D, C-11): Python's JSON provider only reads
   * a server-side path/URL configured on the connection; it has no upload endpoint. This adds
   * a multipart upload that streams the file into the existing JSON-provider ingestion path,
   * backing the comp's import dropzone. Only valid for connections whose `provider_type` is
   * the JSON provider — a non-JSON connection is a 400. */
  @post
  @route("/{connection_id}/json-import")
  @operationId("importConnectionJson")
  importConnectionJson(
    @path connection_id: string,
    @header contentType: "multipart/form-data",
    /** KNOWN TOOLING LIMITATION (flagged for Phase G, when this extension gets wired to its FE
     * dropzone consumer): `@typespec/openapi3`'s OpenAPI 3.1 emitter (this package pins 3.1 per
     * Phase A) always emits an empty `{}` schema for a `HttpPart<File>`/`HttpPart<bytes>` part
     * (its `getRawBinarySchema()` helper returns `{}` with no `contentType` argument on this
     * code path — verified against the emitter source, not a contract-authoring mistake), which
     * orval's codegen in turn types as `unknown` — failing `FormData.append(name, value)`'s
     * `string | Blob` overload at compile time. Typing the part as a plain `string` here is the
     * narrowest fix that keeps `tsp compile` + `turbo build` green; the real runtime multipart
     * upload is unaffected (browsers/HTTP clients still send actual file bytes over the wire
     * regardless of this schema annotation) — only the generated TS binding's declared type is
     * coarser than ideal. Revisit if a future `@typespec/openapi3` release threads `contentType`
     * through the multipart-part binary path, or when Phase G's real consumer needs a stronger
     * (e.g. `Blob`) type. */
    @multipartBody body: {
      file: HttpPart<string>;
    }
  ): {
    @statusCode statusCode: 202;
    @body body: ConnectionSyncResponse;
  } | AuthErrors | NotFoundError | BadRequestError | UnprocessableEntityError;
}
