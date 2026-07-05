export * from "./base.js";
export * from "./users.js";
export * from "./accounts.js";
export * from "./cards.js";
export * from "./recurring.js";
export * from "./transactions.js";
export * from "./sync.js";
export * from "./events.js";
export * from "./oauth.js";
export * from "./alarms.js";
export * from "./instance.js";

import { AccountAccess, RefreshToken, User, UserSession } from "./users.js";
import {
  Account,
  AccountIdentifier,
  AccountIdentity,
  AccountIdentityAssertion,
  ProviderConnection,
} from "./accounts.js";
import { Balance, Card } from "./cards.js";
import { DirectDebit, RecurrenceProfile, StandingOrder } from "./recurring.js";
import { PendingTransaction, Transaction } from "./transactions.js";
import { SyncRun } from "./sync.js";
import { Event } from "./events.js";
import { OAuthState } from "./oauth.js";
import {
  AlarmAccountAssignment,
  AlarmDefinition,
  AlarmDefinitionVersion,
  AlarmEvaluationResult,
  AlarmFiringEvent,
  AlarmNotifierAssignment,
  AlarmState,
  NotificationDelivery,
  NotifierConfig,
} from "./alarms.js";
import {
  EmailSuppression,
  EmailWebhookEvent,
  InstanceEmailSettings,
  InstanceSessionSettings,
} from "./instance.js";

/**
 * Every alembic-head table this port models (32 of 32 -- `alembic_version` is the one
 * deliberately unmodeled table, per DRIFT D / docs/schema-baseline.md). Passed to
 * `MikroORM.init({ entities: ALL_ENTITIES })` and to `scripts/schema-diff.ts`.
 */
export const ALL_ENTITIES = [
  User,
  UserSession,
  RefreshToken,
  AccountAccess,
  ProviderConnection,
  Account,
  AccountIdentity,
  AccountIdentifier,
  AccountIdentityAssertion,
  Card,
  Balance,
  Transaction,
  PendingTransaction,
  DirectDebit,
  StandingOrder,
  RecurrenceProfile,
  SyncRun,
  Event,
  OAuthState,
  NotifierConfig,
  AlarmDefinition,
  AlarmState,
  AlarmEvaluationResult,
  AlarmFiringEvent,
  AlarmAccountAssignment,
  AlarmNotifierAssignment,
  AlarmDefinitionVersion,
  NotificationDelivery,
  InstanceEmailSettings,
  EmailSuppression,
  EmailWebhookEvent,
  InstanceSessionSettings,
] as const;
