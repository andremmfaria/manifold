import "@typespec/http";
import "@typespec/openapi";
import "../models/common.tsp";
import "../models/alarms.tsp";

using TypeSpec.Http;
using TypeSpec.OpenAPI;

namespace Manifold;

/** Ground truth: backend/src/manifold/api/alarms.py, mounted at `/api/v1/alarms`. Every
 * operation except `evaluateAlarmsNow` (superadmin-only) 403s for superadmin callers on the
 * regular-user path — alarms are a per-user financial feature superadmins don't have scope
 * over. Path is `/evaluate`, not `/evaluate-now`, despite the clean operationId name. */
@tag("Alarms")
@route("/api/v1/alarms")
interface Alarms {
  @post
  @route("/evaluate")
  @operationId("evaluateAlarmsNow")
  evaluateAlarmsNow(): {
    @statusCode statusCode: 202;
    @body body: StatusResponse;
  } | AuthErrors;

  @get
  @operationId("listAlarms")
  listAlarms(
    @query @minValue(1) page?: int32 = 1,
    @query @minValue(1) @maxValue(100) page_size?: int32 = 50
  ): AlarmList | AuthErrors | UnprocessableEntityError;

  @post
  @operationId("createAlarm")
  createAlarm(@body body: AlarmCreateRequest): {
    @statusCode statusCode: 201;
    @body body: Alarm;
  } | AuthErrors | UnprocessableEntityError;

  @get
  @route("/{alarm_id}")
  @operationId("getAlarm")
  getAlarm(@path alarm_id: string): Alarm | AuthErrors | NotFoundError;

  @patch
  @route("/{alarm_id}")
  @operationId("updateAlarm")
  updateAlarm(
    @path alarm_id: string,
    @body body: AlarmUpdateRequest
  ): Alarm | AuthErrors | NotFoundError | UnprocessableEntityError;

  /** NOTE: this is a soft delete — the Python handler sets `status="archived"` and returns the
   * full updated `AlarmResponse` with a 200, it does NOT return 204/empty body like most other
   * `delete*` operations in this API. */
  @delete
  @route("/{alarm_id}")
  @operationId("deleteAlarm")
  deleteAlarm(@path alarm_id: string): Alarm | AuthErrors | NotFoundError;

  @post
  @route("/{alarm_id}/mute")
  @operationId("muteAlarm")
  muteAlarm(
    @path alarm_id: string,
    @body body: MuteRequest
  ): Alarm | AuthErrors | NotFoundError | UnprocessableEntityError;

  @post
  @route("/{alarm_id}/unmute")
  @operationId("unmuteAlarm")
  unmuteAlarm(@path alarm_id: string): Alarm | AuthErrors | NotFoundError;

  @get
  @route("/{alarm_id}/history")
  @operationId("getAlarmHistory")
  getAlarmHistory(
    @path alarm_id: string,
    @query @minValue(1) page?: int32 = 1,
    @query @minValue(1) @maxValue(100) page_size?: int32 = 50
  ): AlarmEvaluationHistoryResponse | AuthErrors | NotFoundError | UnprocessableEntityError;

  @get
  @route("/{alarm_id}/firings")
  @operationId("getAlarmFirings")
  getAlarmFirings(
    @path alarm_id: string,
    @query @minValue(1) page?: int32 = 1,
    @query @minValue(1) @maxValue(100) page_size?: int32 = 50
  ): AlarmFiringEventResponse | AuthErrors | NotFoundError | UnprocessableEntityError;
}
