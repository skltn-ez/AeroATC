import type { GroundCommand, TaxiGoal } from '../core/ground/types';

export interface GroundReadbackError {
  /** Commands as the pilot read them back (one value wrong). */
  commands: GroundCommand[];
  /** e.g. "cleared via F, P, read back via H, P" */
  detail: string;
}

export interface GroundReadbackChoices {
  holds: readonly string[];
  stands: readonly string[];
  taxiways: readonly string[];
  callsigns: readonly string[];
}

function pickOther<T>(items: readonly T[], current: T, rand: () => number): T | null {
  const pool = items.filter((x) => x !== current);
  if (pool.length === 0) return null;
  return pool[Math.floor(rand() * pool.length)]!;
}

function goalLabel(goal: TaxiGoal): string {
  return goal.kind === 'stand' ? `stand ${goal.id}` : `holding point ${goal.id}`;
}

function viaLabel(via: readonly string[]): string {
  return `via ${via.join(', ')}`;
}

type Candidate = {
  apply: () => GroundReadbackError | null;
};

/**
 * Corrupt one value in a ground readback (Pro mode). `rand` is a 0..1 source so the caller controls seeding.
 * Returns null if there is nothing to corrupt.
 * The simulation keeps the right clearance; only the spoken readback is wrong.
 */
export function corruptGroundReadback(
  cmds: readonly GroundCommand[],
  choices: GroundReadbackChoices,
  rand: () => number,
): GroundReadbackError | null {
  const candidates: Candidate[] = [];

  for (let i = 0; i < cmds.length; i++) {
    const cmd = cmds[i]!;

    if (cmd.type === 'taxi') {
      // Wrong goal of the same kind.
      const goalPool = cmd.to.kind === 'hold' ? choices.holds : choices.stands;
      if (pickOther(goalPool, cmd.to.id, () => 0.5) !== null) {
        candidates.push({
          apply: () => {
            const other = pickOther(goalPool, cmd.to.id, rand);
            if (!other) return null;
            const wrongGoal: TaxiGoal = { kind: cmd.to.kind, id: other };
            const commands = cmds.slice();
            commands[i] = { ...cmd, to: wrongGoal };
            return {
              commands,
              detail: `cleared ${goalLabel(cmd.to)}, read back ${goalLabel(wrongGoal)}`,
            };
          },
        });
      }

      // Wrong via taxiway (swap one).
      for (let j = 0; j < cmd.via.length; j++) {
        const name = cmd.via[j]!;
        // Not one already in the route: "via Papa, Papa" gives the error away.
        const names = choices.taxiways.filter((t) => t === name || !cmd.via.includes(t));
        if (pickOther(names, name, () => 0.5) !== null) {
          candidates.push({
            apply: () => {
              const other = pickOther(names, name, rand);
              if (!other) return null;
              const via = cmd.via.slice();
              via[j] = other;
              const commands = cmds.slice();
              commands[i] = { ...cmd, via };
              return {
                commands,
                detail: `cleared ${viaLabel(cmd.via)}, read back ${viaLabel(via)}`,
              };
            },
          });
        }
      }

      // Wrong hold short on a taxi.
      if (cmd.holdShort) {
        const hsPool = [...choices.holds, ...choices.taxiways];
        if (pickOther(hsPool, cmd.holdShort, () => 0.5) !== null) {
          candidates.push({
            apply: () => {
              const other = pickOther([...choices.holds, ...choices.taxiways], cmd.holdShort!, rand);
              if (!other) return null;
              const commands = cmds.slice();
              commands[i] = { ...cmd, holdShort: other };
              return {
                commands,
                detail: `cleared hold short of ${cmd.holdShort}, read back hold short of ${other}`,
              };
            },
          });
        }
      }
    }

    if (cmd.type === 'holdShort') {
      const hsPool = [...choices.holds, ...choices.taxiways];
      if (pickOther(hsPool, cmd.of, () => 0.5) !== null) {
        candidates.push({
          apply: () => {
            const other = pickOther([...choices.holds, ...choices.taxiways], cmd.of, rand);
            if (!other) return null;
            const commands = cmds.slice();
            commands[i] = { type: 'holdShort', of: other };
            return {
              commands,
              detail: `cleared hold short of ${cmd.of}, read back hold short of ${other}`,
            };
          },
        });
      }
    }

    if (cmd.type === 'giveWay') {
      if (pickOther(choices.callsigns, cmd.to, () => 0.5) !== null) {
        candidates.push({
          apply: () => {
            const other = pickOther(choices.callsigns, cmd.to, rand);
            if (!other) return null;
            const commands = cmds.slice();
            commands[i] = { type: 'giveWay', to: other };
            return {
              commands,
              detail: `cleared give way to ${cmd.to}, read back give way to ${other}`,
            };
          },
        });
      }
    }
  }

  if (candidates.length === 0) return null;
  const chosen = candidates[Math.floor(rand() * candidates.length)]!;
  return chosen.apply();
}
