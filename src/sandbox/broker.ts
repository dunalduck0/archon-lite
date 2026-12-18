import {
  SandboxPolicyError, type GenerationLease, type GithubRepoId, type PatchEditRequest,
} from '../shared/index.js';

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
  read(request: WorkspaceRequest, path: string): Promise<{text: string; hash: string}>;
  patch(request: WorkspaceRequest, edit: PatchEditRequest): Promise<{hash: string}>;
}

export class WorkspaceBroker {
  constructor(readonly root: string, readonly fence: WorkspaceFence) {}

  readonly turns: TurnWorkspace = {
    create: unavailable, inspect: unavailable, read: unavailable, patch: unavailable,
  };

  withStableTree<T>(_request: WorkspaceRequest, _run: (path: string, tree: TreeInspection) => Promise<T>): Promise<T> {
    return unavailable();
  }
}

async function unavailable(): Promise<never> {
  throw new SandboxPolicyError('Broker-owned linked trees are not available.');
}
