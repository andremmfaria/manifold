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
export * from "./preferences.js";
export * from "./notification-preferences.js";
export * from "./job-run-status.js";
export * from "./invites.js";
export * from "./audit-log.js";
export * from "./two-factor.js";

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
  InstanceSettings,
} from "./instance.js";
import { UserPreferences } from "./preferences.js";
import { NotificationPreferences } from "./notification-preferences.js";
import { JobRunStatus } from "./job-run-status.js";
import { UserInvite } from "./invites.js";
import { AuditLogEntry } from "./audit-log.js";
import { MfaThrottle, RecoveryCode, UserTotp, WebauthnChallenge, WebauthnCredential } from "./two-factor.js";

/**
 * The 32 alembic-head tables this port originally modeled (`alembic_version` deliberately
 * unmodeled, per DRIFT D / docs/schema-baseline.md), PLUS net-new Node-only tables added by
 * Phase I (plan §9) items with no Python/alembic counterpart at all -- each such addition is
 * flagged in its own entity file's doc comment (e.g. `preferences.ts`'s `UserPreferences`, Phase
 * I.2). Passed to `MikroORM.init({ entities: ALL_ENTITIES })` and to `scripts/schema-diff.ts`
 * (whose target-schema comparison naturally now includes these too -- see Phase I.5's own
 * migration-tooling doc comments for why that is the CORRECT behavior, not schema drift).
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
  UserPreferences,
  NotificationPreferences,
  InstanceSettings,
  JobRunStatus,
  UserInvite,
  AuditLogEntry,
  WebauthnCredential,
  UserTotp,
  RecoveryCode,
  WebauthnChallenge,
  MfaThrottle,
] as const;
