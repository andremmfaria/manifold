/**
 * Node port of `manifold.alarm_engine.state_machine.AlarmStateMachine` (Python). States:
 * ok/pending/firing/resolved/muted. Defaults quoted here as constants, verified against source and
 * the parity inventory -- zero drift tolerated:
 *
 *   - `cooldown_minutes` default 60
 *   - `repeat_count` default 1
 *
 * Notify rule (load-bearing, plan line 334 / golden case 24): a notification fires on ANY
 * `previousState !== "firing" && newState === "firing"` transition (the check below is written
 * generically, exactly as Python -- it is not special-cased to "ok -> firing" only, which would
 * silently drop notifications for every `repeat_count > 1` alarm whose only path into "firing" is
 * pending -> firing).
 *
 * Empirically confirmed against the Python source (see the craftsman notes for this task): a
 * `previousState === "resolved"` input can NEVER produce `newState === "firing"` in a single
 * `transition()` call -- `resolveNextState`'s "resolved" branch always returns "pending" or "ok",
 * unconditionally (it does not consult `repeatCount`, unlike the "ok" branch). A "resolved" alarm
 * that re-fires does so over two evaluation cycles (resolved -> pending -> firing), and the
 * notify-triggering hop is the second one, classified as pending -> firing. The notify-rule
 * predicate below still reads generically (`previousState !== "firing"`) because that is the exact
 * Python condition; it simply has no live "resolved" input in practice, which is a property of
 * `resolveNextState`, not of the notify check itself.
 */

export const DEFAULT_COOLDOWN_MINUTES = 60;
export const DEFAULT_REPEAT_COUNT = 1;

export interface AlarmLike {
  repeatCount: number;
  cooldownMinutes: number;
  notifyOnResolve: boolean;
}

export interface AlarmStateLike {
  state: string;
  muteUntil: Date | null;
  consecutiveTrue: number;
  lastFiredAt: Date | null;
}

export interface TransitionResult {
  newState: string;
  shouldNotify: boolean;
}

export class AlarmStateMachine {
  transition(
    alarm: AlarmLike,
    currentState: AlarmStateLike | null,
    evalResult: boolean,
    now: Date,
  ): TransitionResult {
    let previousState = currentState !== null ? currentState.state : "ok";

    if (previousState === "muted") {
      const muteUntil = currentState !== null ? currentState.muteUntil : null;
      if (muteUntil !== null && muteUntil.getTime() > now.getTime()) {
        return { newState: "muted", shouldNotify: false };
      }
      previousState = "ok";
    }

    const newState = this.resolveNextState(alarm, currentState, previousState, evalResult);
    const shouldNotify = this.shouldNotify(alarm, currentState, previousState, newState, now);
    return { newState, shouldNotify };
  }

  private resolveNextState(
    alarm: AlarmLike,
    currentState: AlarmStateLike | null,
    previousState: string,
    evalResult: boolean,
  ): string {
    const repeatCount = Math.max(alarm.repeatCount, 1);
    const consecutiveTrue = currentState !== null ? currentState.consecutiveTrue : 0;

    if (previousState === "ok") {
      if (!evalResult) return "ok";
      return repeatCount <= 1 ? "firing" : "pending";
    }

    if (previousState === "pending") {
      if (!evalResult) return "ok";
      const nextConsecutive = consecutiveTrue + 1;
      return nextConsecutive >= repeatCount ? "firing" : "pending";
    }

    if (previousState === "firing") {
      return evalResult ? "firing" : "resolved";
    }

    if (previousState === "resolved") {
      return evalResult ? "pending" : "ok";
    }

    return evalResult ? "firing" : "ok";
  }

  private shouldNotify(
    alarm: AlarmLike,
    currentState: AlarmStateLike | null,
    previousState: string,
    newState: string,
    now: Date,
  ): boolean {
    if (newState === "firing" && previousState !== "firing") {
      return !this.withinCooldown(alarm, currentState, now);
    }
    if (previousState === "firing" && newState === "resolved" && alarm.notifyOnResolve) {
      return !this.withinCooldown(alarm, currentState, now);
    }
    return false;
  }

  private withinCooldown(
    alarm: AlarmLike,
    currentState: AlarmStateLike | null,
    now: Date,
  ): boolean {
    if (currentState === null || currentState.lastFiredAt === null) return false;
    const cooldownMinutes = Math.max(alarm.cooldownMinutes, 0);
    if (cooldownMinutes <= 0) return false;
    return currentState.lastFiredAt.getTime() + cooldownMinutes * 60_000 > now.getTime();
  }
}
