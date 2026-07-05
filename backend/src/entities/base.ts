import type { Opt } from "@mikro-orm/core";
import { Entity, PrimaryKey, Property } from "@mikro-orm/decorators/es";

/**
 * Node port of `manifold.models.base.UUIDPrimaryKeyMixin` / `TimestampMixin`. All 32 alembic-head
 * tables use `String(36)` app-generated uuid4 PKs (never a native PG `uuid` column -- schema-truth.md
 * quirk 1) and, where present, ORM-level (never DB-level) `created_at`/`updated_at` timestamps.
 *
 * `onCreate`/`onUpdate` (not `default`/`defaultRaw`) are used for timestamps so no DB-level
 * DEFAULT is emitted -- matching the Python mixin, which sets these via ORM `default=`/`onupdate=`
 * callables, never `server_default`.
 */
@Entity({ abstract: true })
export abstract class UuidEntity {
  @PrimaryKey({ type: "string", length: 36 })
  id: string = crypto.randomUUID();
}

@Entity({ abstract: true })
export abstract class TimestampedUuidEntity extends UuidEntity {
  // `Opt<Date>` (not plain `Date`): tells MikroORM's `em.create()` typing this property is
  // populated even though nothing here is a static/literal default -- `onCreate`/`onUpdate` are
  // imperative callbacks MikroORM can't statically see the way it can a field initializer, so
  // without `Opt<>` every call site constructing this entity would be type-forced to pass
  // `createdAt`/`updatedAt` explicitly, defeating the point of the ORM-level default.
  @Property({ type: "datetime", onCreate: () => new Date() })
  createdAt!: Opt<Date>;

  @Property({ type: "datetime", onCreate: () => new Date(), onUpdate: () => new Date() })
  updatedAt!: Opt<Date>;
}

/** Only `createdAt`, no `updatedAt` -- most data tables (transactions, balances, events, ...). */
@Entity({ abstract: true })
export abstract class CreatedAtUuidEntity extends UuidEntity {
  @Property({ type: "datetime", onCreate: () => new Date() })
  createdAt!: Opt<Date>;
}
