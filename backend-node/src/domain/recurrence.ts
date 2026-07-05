/**
 * Node port of `manifold.domain.recurrence` (`backend/src/manifold/domain/recurrence.py`).
 *
 * Design note (deviation from the Python class shape, flagged deliberately): Python exposes the
 * pure group-analysis step as a "private" instance method (`RecurrenceDetector._analyze_group`)
 * that its own unit tests call directly with `session=None` (no DB touched). Node has no
 * equivalent "private but test-reachable" convention, so `analyzeGroup` is a standalone exported
 * pure function here -- same algorithm, same constants, testable with zero EntityManager/DEK
 * setup, and reused by the `RecurrenceDetector` class below for the DB-integrated flow.
 */
import type { EntityManager } from "@mikro-orm/core";
import { Decimal } from "decimal.js";

import { decryptBytes, dekMasterKey } from "../crypto/encryption.js";
import { withDekContext } from "../crypto/dek-context.js";
import { Account } from "../entities/accounts.js";
import { Event } from "../entities/events.js";
import { RecurrenceProfile } from "../entities/recurring.js";
import { Transaction } from "../entities/transactions.js";
import { User } from "../entities/users.js";

export const LOOKBACK_DAYS = 90;
export const PREDICTION_WINDOW_DAYS = 7;
export const MIN_OCCURRENCES = 3;
export const CV_THRESHOLD = 0.15;
export const CADENCE_BASES = [7, 14, 28, 29, 30, 31, 90, 365] as const;

const MS_PER_DAY = 86_400_000;

export interface TransactionObservation {
  transaction: Transaction;
  merchantPattern: string;
  merchantLabel: string | null;
  amount: Decimal | null;
  transactionAt: Date;
}

export interface RecurrenceMatch {
  observations: TransactionObservation[];
  amountMean: Decimal | null;
  amountStddev: Decimal | null;
  cadenceDays: number;
  cadenceStddev: number;
  confidence: number;
  firstSeen: Date;
  lastSeen: Date;
  nextPredictedAt: Date;
}

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** Sample stddev (n-1 denominator) -- matches Python's `statistics.stdev`, NOT population stdev. */
function sampleStdev(values: number[]): number {
  const m = mean(values);
  const sumSquaredDiff = values.reduce((sum, value) => sum + (value - m) ** 2, 0);
  return Math.sqrt(sumSquaredDiff / (values.length - 1));
}

function decimalMean(values: Decimal[]): Decimal {
  const sum = values.reduce((acc, value) => acc.plus(value), new Decimal(0));
  return sum.dividedBy(values.length);
}

/** Sample stddev over exact `Decimal` arithmetic, matching Python's `statistics.stdev` on Decimals. */
function decimalSampleStdev(values: Decimal[]): Decimal {
  const m = decimalMean(values);
  const sumSquaredDiff = values.reduce(
    (acc, value) => acc.plus(value.minus(m).pow(2)),
    new Decimal(0),
  );
  return sumSquaredDiff.dividedBy(values.length - 1).sqrt();
}

/**
 * Python's `round()` is round-half-to-even (banker's rounding); JS `Math.round()` is
 * round-half-up. They agree everywhere except exact `.5` fractions, which `cadence_days`
 * (`round(mean_cadence)`) can legitimately hit (e.g. a mean cadence of 7.5 days) -- ported
 * exactly rather than accepting silent drift on that edge case.
 */
function pythonRound(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** Whole-calendar-day delta (Python compares `.date()`, not full timestamp deltas). */
function dayDiff(later: Date, earlier: Date): number {
  const laterDay = Date.UTC(later.getUTCFullYear(), later.getUTCMonth(), later.getUTCDate());
  const earlierDay = Date.UTC(
    earlier.getUTCFullYear(),
    earlier.getUTCMonth(),
    earlier.getUTCDate(),
  );
  return Math.round((laterDay - earlierDay) / MS_PER_DAY);
}

/** Only positive day-deltas are kept -- same-day duplicates are dropped, never counted as a 0-day cadence. */
function computeInterArrivals(observations: TransactionObservation[]): number[] {
  const interArrivals: number[] = [];
  for (let i = 1; i < observations.length; i++) {
    const delta = dayDiff(observations[i].transactionAt, observations[i - 1].transactionAt);
    if (delta > 0) {
      interArrivals.push(delta);
    }
  }
  return interArrivals;
}

function matchesSupportedCadence(meanCadence: number): boolean {
  return CADENCE_BASES.some((base) => meanCadence >= base * 0.8 && meanCadence <= base * 1.2);
}

function selectLabel(observations: TransactionObservation[]): string | null {
  for (let i = observations.length - 1; i >= 0; i--) {
    const label = observations[i].merchantLabel;
    if (label) {
      return label;
    }
  }
  return null;
}

/**
 * Pure group-analysis step: given one merchant-pattern group's observations (already filtered to
 * booked, lookback-window transactions upstream), decide whether it's a recurring series and, if
 * so, compute its cadence/confidence/prediction. No I/O, no MIN_OCCURRENCES gate (that filter is
 * applied by the caller before invoking this, matching Python's `_detect_account_recurrence`).
 */
export function analyzeGroup(observations: TransactionObservation[]): RecurrenceMatch | null {
  const ordered = [...observations].sort(
    (a, b) => a.transactionAt.getTime() - b.transactionAt.getTime(),
  );
  const interArrivals = computeInterArrivals(ordered);
  if (interArrivals.length === 0) {
    return null;
  }

  const meanCadence = mean(interArrivals);
  if (meanCadence <= 0 || !matchesSupportedCadence(meanCadence)) {
    return null;
  }

  let cadenceStddev = 0;
  if (interArrivals.length >= 2) {
    cadenceStddev = sampleStdev(interArrivals);
  }
  const cv = interArrivals.length === 1 ? 0 : cadenceStddev / meanCadence;
  if (cv >= CV_THRESHOLD) {
    return null;
  }

  const amounts = ordered.map((o) => o.amount).filter((a): a is Decimal => a !== null);
  let amountMean: Decimal | null = null;
  let amountStddev: Decimal | null = null;
  if (amounts.length > 0) {
    amountMean = decimalMean(amounts);
    amountStddev = amounts.length === 1 ? new Decimal(0) : decimalSampleStdev(amounts);
  }

  const confidence = Math.min(1, (ordered.length / 10) * (1 - cv));
  const firstSeen = ordered[0].transactionAt;
  const lastSeen = ordered[ordered.length - 1].transactionAt;
  // Raw float mean cadence, NOT the rounded `cadenceDays` -- matches Python's
  // `last_seen + timedelta(days=mean_cadence)` exactly.
  const nextPredictedAt = new Date(lastSeen.getTime() + meanCadence * MS_PER_DAY);

  return {
    observations: ordered,
    amountMean,
    amountStddev,
    cadenceDays: Math.max(1, pythonRound(meanCadence)),
    cadenceStddev,
    confidence: Math.max(0, confidence),
    firstSeen,
    lastSeen,
    nextPredictedAt,
  };
}

function parseTransactionDate(value: string | null | undefined): Date | null {
  if (!value) {
    return null;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function buildObservation(transaction: Transaction, cutoff: Date): TransactionObservation | null {
  const transactionAt = parseTransactionDate(transaction.transactionDate);
  if (transactionAt === null || transactionAt.getTime() < cutoff.getTime()) {
    return null;
  }
  const merchantName = (transaction.merchantName ?? "").trim();
  return {
    transaction,
    merchantPattern: merchantName.toLowerCase(),
    merchantLabel: merchantName.length > 0 ? merchantName : null,
    amount: (transaction.amount as Decimal | null | undefined) ?? null,
    transactionAt,
  };
}

/**
 * DB-integrated port of `RecurrenceDetector` (detect flow). Every read of an encrypted column
 * here must happen inside `withDekContext` (Phase C's fail-closed rule) -- `detectForUser` owns
 * that context for the account's whole detection pass, matching Python's
 * `EncryptionService().user_dek_context(dek)` scope.
 */
export class RecurrenceDetector {
  constructor(
    private readonly em: EntityManager,
    private readonly secretKey: string,
  ) {}

  async detectForAllUsers(): Promise<void> {
    const accounts = await this.em.find(Account, {});
    const userIds = Array.from(new Set(accounts.map((account) => account.user.id))).sort();
    for (const userId of userIds) {
      await this.detectForUser(userId);
    }
  }

  async detectForUser(userId: string): Promise<void> {
    const owner = await this.em.findOne(User, { id: userId });
    if (owner === null) {
      return;
    }
    const dek = decryptBytes(owner.encryptedDek, dekMasterKey(this.secretKey));
    const now = new Date();
    const cutoff = new Date(now.getTime() - LOOKBACK_DAYS * MS_PER_DAY);
    const predictionWindowEnd = new Date(now.getTime() + PREDICTION_WINDOW_DAYS * MS_PER_DAY);

    await withDekContext(dek, async () => {
      const accounts = await this.loadAccounts(userId);
      for (const account of accounts) {
        await this.detectAccountRecurrence(account, now, cutoff, predictionWindowEnd);
      }
      await this.em.flush();
    });
  }

  private async loadAccounts(userId: string): Promise<Account[]> {
    return this.em.find(Account, { user: userId }, { orderBy: { createdAt: "asc" } });
  }

  private async loadBookedTransactions(accountId: string): Promise<Transaction[]> {
    return this.em.find(
      Transaction,
      { account: accountId, status: "booked" },
      { orderBy: { createdAt: "asc" } },
    );
  }

  private async loadProfilesForAccount(accountId: string): Promise<Map<string, RecurrenceProfile>> {
    const rows = await this.em.find(
      RecurrenceProfile,
      { account: accountId },
      { orderBy: { createdAt: "asc" } },
    );
    const profiles = new Map<string, RecurrenceProfile>();
    for (const profile of rows) {
      const key = (profile.merchantPattern ?? "").trim().toLowerCase();
      if (!profiles.has(key)) {
        profiles.set(key, profile);
      }
    }
    return profiles;
  }

  private async detectAccountRecurrence(
    account: Account,
    now: Date,
    cutoff: Date,
    predictionWindowEnd: Date,
  ): Promise<void> {
    const transactions = await this.loadBookedTransactions(account.id);
    // Group key is `(merchant_name or "").strip().lower()` -- empty-merchant transactions group
    // under `""`, they are NOT skipped (matches Python's `defaultdict(list)` grouping exactly).
    const groups = new Map<string, TransactionObservation[]>();
    for (const transaction of transactions) {
      const observation = buildObservation(transaction, cutoff);
      if (observation === null) {
        continue;
      }
      const bucket = groups.get(observation.merchantPattern);
      if (bucket === undefined) {
        groups.set(observation.merchantPattern, [observation]);
      } else {
        bucket.push(observation);
      }
    }

    const profiles = await this.loadProfilesForAccount(account.id);
    for (const [merchantPattern, observations] of groups) {
      if (observations.length < MIN_OCCURRENCES) {
        continue;
      }
      const match = analyzeGroup(observations);
      if (match === null) {
        continue;
      }
      const profile = await this.upsertProfile(account, merchantPattern, match, profiles);
      this.markTransactions(profile, match.observations);
      await this.createPredictionEventIfNeeded(account, profile, now, predictionWindowEnd);
    }
  }

  private async upsertProfile(
    account: Account,
    merchantPattern: string,
    match: RecurrenceMatch,
    profiles: Map<string, RecurrenceProfile>,
  ): Promise<RecurrenceProfile> {
    let profile = profiles.get(merchantPattern);
    if (profile === undefined) {
      profile = this.em.create(RecurrenceProfile, { account, merchantPattern });
      await this.em.flush();
      profiles.set(merchantPattern, profile);
    }

    profile.label = selectLabel(match.observations);
    profile.merchantPattern = merchantPattern;
    profile.amountMean = match.amountMean ?? undefined;
    profile.amountStddev = match.amountStddev ?? undefined;
    profile.cadenceDays = match.cadenceDays;
    profile.cadenceStddev = match.cadenceStddev.toFixed(2);
    profile.confidence = match.confidence.toFixed(4);
    profile.firstSeen = match.firstSeen;
    profile.lastSeen = match.lastSeen;
    profile.nextPredictedAt = match.nextPredictedAt;
    profile.nextPredictedAmount = match.amountMean ?? undefined;
    profile.status = "active";
    profile.dataSource = "observed";
    await this.em.flush();
    return profile;
  }

  private markTransactions(
    profile: RecurrenceProfile,
    observations: TransactionObservation[],
  ): void {
    for (const observation of observations) {
      observation.transaction.isRecurringCandidate = true;
      observation.transaction.recurrenceProfile = profile;
    }
  }

  private async createPredictionEventIfNeeded(
    account: Account,
    profile: RecurrenceProfile,
    now: Date,
    predictionWindowEnd: Date,
  ): Promise<void> {
    const predictedAt = profile.nextPredictedAt;
    if (
      predictedAt === null ||
      predictedAt === undefined ||
      predictedAt.getTime() < now.getTime() ||
      predictedAt.getTime() > predictionWindowEnd.getTime()
    ) {
      return;
    }

    const existingEvents = await this.loadPredictionEvents(account.id, predictedAt);
    for (const event of existingEvents) {
      const payload = (event.payload ?? {}) as Record<string, unknown>;
      if (String(payload.profile_id ?? "") === profile.id) {
        return;
      }
    }

    const event = this.em.create(Event, {
      eventType: "debit_predicted",
      sourceType: "predicted",
      user: account.user,
      account,
      occurredAt: predictedAt,
      recordedAt: now,
      confidence: profile.confidence ?? undefined,
      payload: {
        profile_id: profile.id,
        predicted_at: predictedAt.toISOString(),
        amount_mean: profile.amountMean != null ? String(profile.amountMean) : null,
      },
    });
    await this.em.flush();
  }

  private async loadPredictionEvents(accountId: string, occurredAt: Date): Promise<Event[]> {
    return this.em.find(
      Event,
      { account: accountId, eventType: "debit_predicted", sourceType: "predicted", occurredAt },
      { orderBy: { recordedAt: "desc" } },
    );
  }
}
