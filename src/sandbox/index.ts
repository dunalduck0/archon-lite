import { WorkspaceBroker, type TurnWorkspace, type WorkspaceFence } from './broker.js';

export type { TreeInspection, TurnWorkspace, WorkspaceFence, WorkspaceRequest } from './broker.js';

export function createWorkspaceBroker(root: string, fence: WorkspaceFence): TurnWorkspace {
  return new WorkspaceBroker(root, fence).turns;
}
