/**
 * Notifier tier barrel -- the seam the concurrent handler-layer agent's notifier routes
 * (`POST /notifiers/{id}/test`, alarm/notifier CRUD) consume. `testSend` wraps
 * `NotifierDispatcher.dispatchTest` so the handler doesn't need to construct a dispatcher itself.
 */
import type { EntityManager } from "@mikro-orm/core";

import { NotifierDispatcher } from "./dispatcher.js";

export { NotifierDispatcher } from "./dispatcher.js";
export { registry, registerAllNotifiers } from "./registry.js";
export * from "./types.js";

export interface TestSendParams {
  em: EntityManager;
  notifierId: string;
  ownerUserId: string;
  secretKey: string;
  systemNotifierId?: string;
}

/** Port of the `POST /notifiers/{id}/test` handler's business logic (`api/notifiers.py`'s
 *  `dispatch_test` call), exposed as a plain service function for the handler layer. */
export async function testSend(params: TestSendParams): Promise<{ delivered: boolean }> {
  const dispatcher = new NotifierDispatcher(params.em, {
    secretKey: params.secretKey,
    systemNotifierId: params.systemNotifierId,
  });
  return dispatcher.dispatchTest(params.notifierId, params.ownerUserId);
}
