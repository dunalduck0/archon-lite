import {
  ArchonError, parseGenerationLease, parseGithubRepoId, parsePatchEditRequest, SandboxPolicyError,
  type GenerationLease, type GithubRepoId, type PatchEditRequest, type SessionId,
} from '../shared/index.js';
import { createLinkedTree, inspectLinkedTree, type LinkedTree } from './git.js';
import { patchFile, readFile } from './files.js';

export interface WorkspaceRequest {
  readonly lease: GenerationLease;
  readonly githubRepoId: GithubRepoId;
  readonly expectedHead: string;
}

export interface TreeInspection {
  readonly branch: string;
  readonly head: string;
  readonly dirty: boolean;
}

/** The coordinator serializes final handoff with Stop and current actor/repo authority. */
export type WorkspaceFence = <T>(
  request: WorkspaceRequest, operation: 'create' | 'inspect' | 'read' | 'patch' | 'hold',
  dispatch: () => Promise<T>,
) => Promise<T>;

export interface TurnWorkspace {
  create(request: WorkspaceRequest): Promise<TreeInspection>;
  inspect(request: WorkspaceRequest): Promise<TreeInspection>;
  read(request: WorkspaceRequest, path: string): Promise<{text: string; hash: string | null}>;
  patch(request: WorkspaceRequest, edit: PatchEditRequest): Promise<{hash: string}>;
}

function snapshot(input: WorkspaceRequest): WorkspaceRequest {
  const { expectedHead } = input;
  if (typeof expectedHead !== 'string' || !/^[0-9a-f]{40}$/.test(expectedHead)) {
    throw new SandboxPolicyError('Expected a full commit ID.');
  }
  return Object.freeze({
    lease: Object.freeze(parseGenerationLease(input.lease)),
    githubRepoId: parseGithubRepoId(input.githubRepoId),
    expectedHead,
  });
}

class Serial<K> {
  private readonly tails = new Map<K, Promise<void>>();

  async run<T>(key: K, work: () => Promise<T>): Promise<T> {
    const result = (this.tails.get(key) ?? Promise.resolve()).then(work);
    const tail = result.then(() => {}, () => {});
    this.tails.set(key, tail);
    try {
      return await result;
    } finally {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}

// Never propagate filesystem paths, child output, or arbitrary callback diagnostics.
async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ArchonError && error.code !== 'VALIDATION_ERROR') throw error;
    throw new SandboxPolicyError('Unsafe or unavailable workspace operation.');
  }
}

/** One instance in the owning daemon. Runner capabilities stay within sandbox. */
export class WorkspaceBroker {
  private readonly repos = new Serial<GithubRepoId>();
  private readonly sessions = new Serial<SessionId>();
  private readonly trees = new Map<SessionId, LinkedTree>();

  constructor(private readonly root: string, private readonly fence: WorkspaceFence) {}

  readonly turns: TurnWorkspace = {
    create: input => guarded(() => {
      const request = snapshot(input);
      const { githubRepoId, lease: { sessionId } } = request;
      return this.sessions.run(sessionId, () => this.repos.run(githubRepoId, () =>
        this.fence(request, 'create', async () => {
          if (this.trees.has(sessionId)) throw new SandboxPolicyError('Session already has a tree.');
          const tree = await createLinkedTree(this.root, request);
          const observation = await inspectLinkedTree(tree);
          this.trees.set(sessionId, tree);
          return observation;
        }),
      ));
    }),
    inspect: input => this.locked(input, async (_path, observation) => observation),
    read: (input, path) => this.locked(input, (root, _tree, req) =>
      this.fence(req, 'read', () => readFile(root, path))),
    patch: (input, edit) => guarded(() => {
      const parsed = parsePatchEditRequest(edit);
      return this.locked(input, (root, _tree, req) =>
        this.fence(req, 'patch', () => patchFile(root, parsed)));
    }),
  };

  withStableTree<T>(input: WorkspaceRequest, run: (path: string, tree: TreeInspection) => Promise<T>): Promise<T> {
    return this.locked(input, (root, observation, req) =>
      this.fence(req, 'hold', () => run(root, observation)));
  }

  private locked<T>(
    input: WorkspaceRequest,
    run: (root: string, observation: TreeInspection, request: WorkspaceRequest) => Promise<T>,
  ): Promise<T> {
    return guarded(() => {
      const request = snapshot(input);
      const { sessionId } = request.lease;
      return this.sessions.run(sessionId, async () => {
        const tree = this.trees.get(sessionId);
        if (!tree || tree.repoId !== request.githubRepoId || tree.head !== request.expectedHead) {
          throw new SandboxPolicyError('No matching owned tree at expected head.');
        }
        // Revalidate after queueing. Never hold the shared admin lock across a runner.
        const observation = await this.repos.run(tree.repoId, () =>
          this.fence(request, 'inspect', () => inspectLinkedTree(tree)));
        return run(tree.path, observation, request);
      });
    });
  }
}
