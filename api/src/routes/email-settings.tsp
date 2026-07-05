import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/email-settings.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/email_settings.py, mounted at
 * `/api/v1/email-settings`. Superadmin only throughout. */
@tag("EmailSettings")
@route("/api/v1/email-settings")
interface EmailSettingsResource {
  @get
  @operationId("getEmailSettings")
  getEmailSettings(): EmailSettings | AuthErrors;

  @put
  @operationId("updateEmailSettings")
  updateEmailSettings(
    @body body: EmailSettingsUpdateRequest
  ): EmailSettings | AuthErrors | UnprocessableEntityError;

  /** Always responds 200, even when the send fails — failures are reported in the body
   * (`ok: false, error: "..."`), not as an HTTP error status. */
  @post
  @route("/test")
  @operationId("testEmailSettings")
  testEmailSettings(
    @body body: EmailSettingsTestRequest
  ): EmailTestResult | AuthErrors | UnprocessableEntityError;

  @get
  @route("/suppressions")
  @operationId("listEmailSuppressions")
  listEmailSuppressions(
    @query @minValue(1) page?: int32 = 1,
    @query @minValue(1) @maxValue(100) page_size?: int32 = 50
  ): EmailSuppressionList | AuthErrors | UnprocessableEntityError;

  /** NOTE: 200, not 201 — this is an idempotent upsert-by-address-hmac, not a strict create;
   * re-submitting the same address returns the existing row. */
  @post
  @route("/suppressions")
  @operationId("createEmailSuppression")
  createEmailSuppression(
    @body body: EmailSuppressionCreateRequest
  ): EmailSuppression | AuthErrors | UnprocessableEntityError;

  @delete
  @route("/suppressions/{suppression_id}")
  @operationId("deleteEmailSuppression")
  deleteEmailSuppression(@path suppression_id: string): {
    @statusCode statusCode: 204;
  } | AuthErrors | NotFoundError;
}
