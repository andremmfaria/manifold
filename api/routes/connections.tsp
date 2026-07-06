using Http;
using Rest;

namespace Manifold;

enum ImportAuthKind {
  none,
  basic,
  bearer,
}

model ImportAuth {
  kind: ImportAuthKind;
  username?: string;
  password?: string;
  token?: string;
}

@discriminator("kind")
model JsonImportSource {
  kind: string;
}

model JsonImportSourceFile extends JsonImportSource {
  kind: "file";
  filename: string;
  /** Base64-encoded UTF-8 JSON payload — validated + size-capped before write (system-design.md §9). */
  content_base64: string;
}

model JsonImportSourceUrl extends JsonImportSource {
  kind: "url";
  url: string;
  auth?: ImportAuth;
}

@discriminator("provider")
model CreateConnectionRequest {
  provider: string;
}

model CreateJsonImportConnectionRequest extends CreateConnectionRequest {
  provider: "json_import";
  display_name: string;
  source: JsonImportSourceFile | JsonImportSourceUrl;
}

model CreateTrueLayerConnectionRequest extends CreateConnectionRequest {
  provider: "truelayer";
  display_name: string;
}

@route("/connections")
namespace Connections {
  @get
  op list(): Connection[];

  @post
  op create(
    @body body: CreateJsonImportConnectionRequest | CreateTrueLayerConnectionRequest,
  ): {
    @statusCode statusCode: 201;
    @body body: Connection;
  } | ValidationError;

  @get
  @route("/{id}")
  op get(@path id: string): Connection | NotFoundError;

  @delete
  @route("/{id}")
  op remove(@path id: string): {
    @statusCode statusCode: 204;
  } | NotFoundError;

  @post
  @route("/{id}/sync-now")
  op syncNow(@path id: string): {
    @statusCode statusCode: 202;
  } | NotFoundError;

  /** Re-issues OAuth consent for a REAUTH_REQUIRED connection (truelayer only; wired M7). */
  @post
  @route("/{id}/reauthorize")
  op reauthorize(@path id: string): Connection | NotFoundError;

  @get
  @route("/{id}/sync-runs")
  op syncRuns(@path id: string): SyncRun[] | NotFoundError;
}
