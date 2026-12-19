import { redactForOutput } from '../redaction/index.js';
import { IdentityStore } from './roster-store.js';

export interface RosterCliResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

function parseFlag(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1 || index + 1 >= args.length) {
    return undefined;
  }
  return args[index + 1];
}

/**
 * Operator-side roster administration CLI (outside the browser, per design §1).
 * Supports `admit`, `set-cap`, and `status`. Member removal is intentionally absent (§8).
 */
export async function runRosterCli(
  args: readonly string[],
  store: IdentityStore,
): Promise<RosterCliResult> {
  const command = args[0];

  if (!command || command === '--help' || command === '-h') {
    return {
      exitCode: 0,
      stdout: [
        'Usage: roster <command> [options]',
        '  admit --github-id <id> --login <login> [--by <operator>]',
        '  set-cap --cap <2..10> [--owner-approval <ref>]',
        '  status',
      ].join('\n'),
      stderr: '',
    };
  }

  if (command === 'remove' || command === 'delete') {
    return {
      exitCode: 2,
      stdout: '',
      stderr: 'Member removal is deferred and not supported in this release (design §8).',
    };
  }

  try {
    if (command === 'admit') {
      const githubAccountId = parseFlag(args, '--github-id');
      const githubLogin = parseFlag(args, '--login');
      const admittedBy = parseFlag(args, '--by') ?? 'operator';
      if (!githubAccountId || !githubLogin) {
        return {
          exitCode: 2,
          stdout: '',
          stderr: 'admit requires --github-id <id> and --login <login>.',
        };
      }
      const member = await store.admitMember({
        githubAccountId,
        githubLogin,
        admittedBy,
      });
      return {
        exitCode: 0,
        stdout: `Admitted GitHub account ${member.githubAccountId} (${member.githubLogin}) by ${member.admittedBy}.`,
        stderr: '',
      };
    }

    if (command === 'set-cap') {
      const capRaw = parseFlag(args, '--cap');
      const ownerApprovalRef = parseFlag(args, '--owner-approval');
      if (!capRaw || !/^\d+$/.test(capRaw)) {
        return {
          exitCode: 2,
          stdout: '',
          stderr: 'set-cap requires an integer --cap <2..10>.',
        };
      }
      const updated = await store.setRosterCap({
        maxMembers: Number(capRaw),
        ...(ownerApprovalRef !== undefined ? { ownerApprovalRef } : {}),
      });
      return {
        exitCode: 0,
        stdout: `Roster cap set to ${updated.maxMembers} (owner approval: ${updated.ownerApprovalRef ?? 'not required at default cap'}).`,
        stderr: '',
      };
    }

    if (command === 'status') {
      const status = await store.getRosterStatus();
      const lines = [
        `Roster cap: ${status.members.length}/${status.maxMembers}`,
        `Owner approval: ${status.ownerApprovalRef ?? 'none'}`,
        ...status.members.map(
          (m) => `- ${m.githubAccountId} (${m.githubLogin}) admitted by ${m.admittedBy}`,
        ),
      ];
      return {
        exitCode: 0,
        stdout: lines.join('\n'),
        stderr: '',
      };
    }

    return {
      exitCode: 2,
      stdout: '',
      stderr: `Unknown roster command: "${command}".`,
    };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    return {
      exitCode: 1,
      stdout: '',
      stderr: redactForOutput(raw).output,
    };
  }
}
