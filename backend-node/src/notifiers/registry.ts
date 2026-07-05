import { EmailNotifier } from "./email-notifier.js";
import { SlackNotifier } from "./slack-notifier.js";
import { TelegramNotifier } from "./telegram-notifier.js";
import { WebhookNotifier } from "./webhook-notifier.js";
import type { Notifier } from "./types.js";

/** Node port of `manifold.notifiers.registry.NotifierRegistry`. */
export class NotifierRegistry {
  private readonly notifiers = new Map<string, () => Notifier>();

  register(notifierType: string, factory: () => Notifier): void {
    this.notifiers.set(notifierType, factory);
  }

  get(notifierType: string): Notifier {
    const factory = this.notifiers.get(notifierType);
    if (factory === undefined) {
      throw new Error(`notifier '${notifierType}' not registered`);
    }
    return factory();
  }

  listTypes(): string[] {
    return [...this.notifiers.keys()].sort();
  }
}

export const registry = new NotifierRegistry();

let registered = false;

/** Node port of `manifold.notifiers.registry.register_all`. */
export function registerAllNotifiers(): void {
  if (registered) {
    return;
  }
  registered = true;
  registry.register("email", () => new EmailNotifier());
  registry.register("webhook", () => new WebhookNotifier());
  registry.register("slack", () => new SlackNotifier());
  registry.register("telegram", () => new TelegramNotifier());
}
