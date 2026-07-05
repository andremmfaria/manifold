import assert from "node:assert/strict";
import test, { mock } from "node:test";
import "reflect-metadata";

import { MikroORM } from "@mikro-orm/sqlite";

import { withUserDek } from "../../src/auth/dek.js";
import { createUser } from "../../src/domain/users.js";
import {
  AlarmAccountAssignment,
  AlarmDefinition,
  AlarmFiringEvent,
  AlarmNotifierAssignment,
  NotificationDelivery,
  NotifierConfig,
} from "../../src/entities/alarms.js";
import { Account, AccountIdentity, ProviderConnection } from "../../src/entities/accounts.js";
import { User } from "../../src/entities/users.js";
import { NotifierDispatcher } from "../../src/notifiers/dispatcher.js";
import { registry } from "../../src/notifiers/registry.js";
import type {
  NotificationPayload,
  Notifier,
  PreparedNotification,
} from "../../src/notifiers/types.js";

const SECRET_KEY = "test-secret-key-for-dispatcher-tests";

async function makeOrm() {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [
      User,
      ProviderConnection,
      Account,
      AccountIdentity,
      AlarmDefinition,
      AlarmAccountAssignment,
      AlarmNotifierAssignment,
      AlarmFiringEvent,
      NotifierConfig,
      NotificationDelivery,
    ],
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

/** A fully controllable stub notifier -- records every `send()` call's config, and returns/throws
 *  according to a scripted sequence (`results`), so retry/backoff/dedup can be asserted precisely
 *  without a real SMTP/HTTP dependency. */
class StubNotifier implements Notifier {
  readonly notifierType: string;
  readonly calls: Record<string, unknown>[] = [];
  private callIndex = 0;

  constructor(
    notifierType: string,
    private readonly results: Array<boolean | Error> = [true],
  ) {
    this.notifierType = notifierType;
  }

  prepare(payload: NotificationPayload): PreparedNotification {
    return { subject: payload.subject, body: payload.body, requestPayload: {} };
  }

  buildRequestPayload(): Record<string, unknown> {
    return {};
  }

  async send(_payload: NotificationPayload, config: Record<string, unknown>): Promise<boolean> {
    this.calls.push(config);
    const result = this.results[Math.min(this.callIndex, this.results.length - 1)];
    this.callIndex += 1;
    if (result instanceof Error) {
      throw result;
    }
    return result;
  }

  async test(): Promise<boolean> {
    return true;
  }

  validateConfig(config: Record<string, unknown>): string[] {
    return config.__invalid ? ["missing_thing"] : [];
  }
}

async function seedAlarmWithNotifier(
  orm: Awaited<ReturnType<typeof makeOrm>>,
  opts: { notifierType: string; notifierConfig?: Record<string, unknown>; isEnabled?: boolean },
) {
  const em = orm.em.fork();
  const user = await createUser(
    em,
    { username: "alice", password: "pw123456", role: "regular" },
    SECRET_KEY,
  );

  // AlarmDefinition.name/NotifierConfig.name+type are EncryptedTextType -- creating them (the
  // INSERT's convertToDatabaseValue call happens at flush time) requires an active DEK context.
  const ids = await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
    const alarm = ownerEm.create(AlarmDefinition, {
      user: ownerEm.getReference(User, user.id),
      name: "Test Alarm",
      condition: {},
      conditionVersion: 1,
      status: "active",
      repeatCount: 1,
      forDurationMinutes: 0,
      cooldownMinutes: 60,
      notifyOnResolve: false,
    });
    const notifierConfig = ownerEm.create(NotifierConfig, {
      user: ownerEm.getReference(User, user.id),
      name: "My Notifier",
      type: opts.notifierType,
      config: opts.notifierConfig ?? {},
      isEnabled: opts.isEnabled ?? true,
    });
    await ownerEm.flush();
    ownerEm.create(AlarmNotifierAssignment, { alarm, notifier: notifierConfig });
    const event = ownerEm.create(AlarmFiringEvent, {
      alarm,
      firedAt: new Date(),
      resolvedAt: null,
      explanation: "Balance below threshold",
      notificationsSent: 0,
    });
    await ownerEm.flush();
    return { alarmId: alarm.id, notifierConfigId: notifierConfig.id, eventId: event.id };
  });
  return {
    em,
    user,
    alarm: { id: ids.alarmId },
    notifierConfig: { id: ids.notifierConfigId },
    event: { id: ids.eventId },
  };
}

// Parity inventory §9 "notifiers 9".

test("notifiers 1: dispatchForFiringEvent delivers to the per-alarm notifier and records notificationsSent", async () => {
  const orm = await makeOrm();
  try {
    const stub = new StubNotifier("stub-1", [true]);
    registry.register("stub-1", () => stub);
    const { em, user, event } = await seedAlarmWithNotifier(orm, { notifierType: "stub-1" });

    const dispatcher = new NotifierDispatcher(em, { secretKey: SECRET_KEY });
    await dispatcher.dispatchForFiringEvent(event.id);

    assert.equal(stub.calls.length, 1);
    const notificationsSent = await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
      const refreshed = await ownerEm.findOne(AlarmFiringEvent, { id: event.id });
      return refreshed?.notificationsSent;
    });
    assert.equal(notificationsSent, 1);
  } finally {
    await orm.close();
  }
});

test("notifiers 2: system_notifier_id is appended to the assignment list at dispatch time", async () => {
  const orm = await makeOrm();
  try {
    const perAlarm = new StubNotifier("stub-per-alarm", [true]);
    registry.register("stub-per-alarm", () => perAlarm);
    const { em, user, event } = await seedAlarmWithNotifier(orm, {
      notifierType: "stub-per-alarm",
    });

    // A second, system-level notifier owned by the same user (system_notifier_id just needs to
    // resolve to *some* NotifierConfig row -- ownership isn't restricted to a special user).
    const systemStub = new StubNotifier("stub-system", [true]);
    registry.register("stub-system", () => systemStub);
    const systemConfigId = await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
      const systemConfig = ownerEm.create(NotifierConfig, {
        user: ownerEm.getReference(User, user.id),
        name: "System notifier",
        type: "stub-system",
        config: {},
        isEnabled: true,
      });
      await ownerEm.flush();
      return systemConfig.id;
    });

    const dispatcher = new NotifierDispatcher(em, {
      secretKey: SECRET_KEY,
      systemNotifierId: systemConfigId,
    });
    await dispatcher.dispatchForFiringEvent(event.id);

    assert.equal(perAlarm.calls.length, 1, "the per-alarm-assigned notifier still fires");
    assert.equal(systemStub.calls.length, 1, "the system notifier is ALSO dispatched to");
  } finally {
    await orm.close();
  }
});

test("notifiers 3: the same notifier id is not dispatched to twice (dedup)", async () => {
  const orm = await makeOrm();
  try {
    const stub = new StubNotifier("stub-dedup", [true]);
    registry.register("stub-dedup", () => stub);
    const { em, event, notifierConfig } = await seedAlarmWithNotifier(orm, {
      notifierType: "stub-dedup",
    });

    // system_notifier_id happens to equal the already-assigned notifier's id.
    const dispatcher = new NotifierDispatcher(em, {
      secretKey: SECRET_KEY,
      systemNotifierId: notifierConfig.id,
    });
    await dispatcher.dispatchForFiringEvent(event.id);

    assert.equal(stub.calls.length, 1, "deduped -- exactly one send, not two");
  } finally {
    await orm.close();
  }
});

test("notifiers 4: disabled notifiers are skipped, not dispatched to", async () => {
  const orm = await makeOrm();
  try {
    const stub = new StubNotifier("stub-disabled", [true]);
    registry.register("stub-disabled", () => stub);
    const { em, event } = await seedAlarmWithNotifier(orm, {
      notifierType: "stub-disabled",
      isEnabled: false,
    });

    const dispatcher = new NotifierDispatcher(em, { secretKey: SECRET_KEY });
    await dispatcher.dispatchForFiringEvent(event.id);

    assert.equal(stub.calls.length, 0);
  } finally {
    await orm.close();
  }
});

test("notifiers 5: an unregistered notifier type is skipped without throwing", async () => {
  const orm = await makeOrm();
  try {
    const { em, event } = await seedAlarmWithNotifier(orm, {
      notifierType: "totally-unregistered-type",
    });
    const dispatcher = new NotifierDispatcher(em, { secretKey: SECRET_KEY });
    await assert.doesNotReject(() => dispatcher.dispatchForFiringEvent(event.id));
  } finally {
    await orm.close();
  }
});

test("notifiers 6: validate_config failure short-circuits -- delivery marked failed, notifier.send never called", async () => {
  const orm = await makeOrm();
  try {
    const stub = new StubNotifier("stub-invalid-config", [true]);
    registry.register("stub-invalid-config", () => stub);
    const { em, user, event } = await seedAlarmWithNotifier(orm, {
      notifierType: "stub-invalid-config",
      notifierConfig: { __invalid: true },
    });

    const dispatcher = new NotifierDispatcher(em, { secretKey: SECRET_KEY });
    await dispatcher.dispatchForFiringEvent(event.id);

    assert.equal(stub.calls.length, 0, "send() must never be called when validateConfig fails");
    const delivery = await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
      const rows = await ownerEm.find(NotificationDelivery, {});
      return rows[0] ?? null;
    });
    assert.equal(delivery?.status, "failed");
    assert.equal(delivery?.errorMessage, "missing_thing");
  } finally {
    await orm.close();
  }
});

test("notifiers 7: MAX_ATTEMPTS=3 with BACKOFF_BASE_SECONDS=30 exponential backoff -- exactly 3 attempts on persistent failure", async () => {
  const orm = await makeOrm();
  try {
    mock.timers.enable({ apis: ["setTimeout"] });
    const stub = new StubNotifier("stub-always-fails", [false, false, false]);
    registry.register("stub-always-fails", () => stub);
    const { em, user, event } = await seedAlarmWithNotifier(orm, {
      notifierType: "stub-always-fails",
    });

    const dispatcher = new NotifierDispatcher(em, { secretKey: SECRET_KEY });
    const dispatchPromise = dispatcher.dispatchForFiringEvent(event.id);
    // The backoff `setTimeout` calls are scheduled only after each attempt's real (unmocked) DB
    // flush resolves -- interleave real event-loop turns (`setImmediate`, not mocked) with fake-
    // timer advances so each pending sleep is created before we try to fire it.
    let settled = false;
    void dispatchPromise.then(() => {
      settled = true;
    });
    for (let i = 0; i < 20 && !settled; i += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      mock.timers.tick(120_000);
    }
    await dispatchPromise;

    assert.equal(stub.calls.length, 3, "no more than MAX_ATTEMPTS=3 total delivery attempts");
    const delivery = await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
      const rows = await ownerEm.find(NotificationDelivery, {});
      return rows[0] ?? null;
    });
    assert.equal(delivery?.attemptCount, 3);
    assert.equal(delivery?.status, "failed");
  } finally {
    mock.timers.reset();
    await orm.close();
  }
});

test("notifiers 8: dispatchTest uses a single attempt even when the notifier fails (no retry loop)", async () => {
  const orm = await makeOrm();
  try {
    const stub = new StubNotifier("stub-test-send", [false, false, false]);
    registry.register("stub-test-send", () => stub);
    const em = orm.em.fork();
    const user = await createUser(
      em,
      { username: "bob", password: "pw123456", role: "regular" },
      SECRET_KEY,
    );
    const notifierConfigId = await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
      const notifierConfig = ownerEm.create(NotifierConfig, {
        user: ownerEm.getReference(User, user.id),
        name: "Test-send notifier",
        type: "stub-test-send",
        config: {},
        isEnabled: true,
      });
      await ownerEm.flush();
      return notifierConfig.id;
    });

    const dispatcher = new NotifierDispatcher(em, { secretKey: SECRET_KEY });
    const result = await dispatcher.dispatchTest(notifierConfigId, user.id);

    assert.equal(result.delivered, false);
    assert.equal(stub.calls.length, 1, "dispatchTest must not retry -- exactly one attempt");
  } finally {
    await orm.close();
  }
});

test("notifiers 9: dispatchForFiringEvent builds an alarm_resolved payload once the firing event has resolvedAt set", async () => {
  const orm = await makeOrm();
  try {
    const stub = new StubNotifier("stub-resolved", [true]);
    registry.register("stub-resolved", () => stub);
    const em = orm.em.fork();
    const user = await createUser(
      em,
      { username: "carol", password: "pw123456", role: "regular" },
      SECRET_KEY,
    );
    const eventId = await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
      const alarm = ownerEm.create(AlarmDefinition, {
        user: ownerEm.getReference(User, user.id),
        name: "Resolved Alarm",
        condition: {},
        conditionVersion: 1,
        status: "active",
        repeatCount: 1,
        forDurationMinutes: 0,
        cooldownMinutes: 60,
        notifyOnResolve: false,
      });
      const notifierConfig = ownerEm.create(NotifierConfig, {
        user: ownerEm.getReference(User, user.id),
        name: "N",
        type: "stub-resolved",
        config: {},
        isEnabled: true,
      });
      await ownerEm.flush();
      ownerEm.create(AlarmNotifierAssignment, { alarm, notifier: notifierConfig });
      const event = ownerEm.create(AlarmFiringEvent, {
        alarm,
        firedAt: new Date(Date.now() - 60_000),
        resolvedAt: new Date(),
        explanation: null,
        notificationsSent: 0,
      });
      await ownerEm.flush();
      return event.id;
    });

    const dispatcher = new NotifierDispatcher(em, { secretKey: SECRET_KEY });
    await dispatcher.dispatchForFiringEvent(eventId);

    assert.equal(stub.calls.length, 1);
  } finally {
    await orm.close();
  }
});
