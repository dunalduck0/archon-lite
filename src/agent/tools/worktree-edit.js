import { ServiceError } from '../../store/common.js';

export function worktreeEdit(worktree, scope) {
  return {
    name: 'worktree_edit',
    description: 'Create a regular file or update/delete a tracked file inside the original retained worktree; no Git mutation, shell, network or foreign paths.',
    parameters: { type: 'object', properties: { operation: { type: 'string', enum: ['create', 'update', 'delete'] }, path: { type: 'string' }, content: { type: 'string' } }, required: ['operation', 'path'], additionalProperties: false },
    handler: async args => {
      if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(key => !['operation', 'path', 'content'].includes(key))) throw new ServiceError(403, 'Worktree edit inputs cannot change scope or paths.');
      let value;
      try { value = typeof scope === 'function' ? await scope() : scope; }
      catch (error) { if (error instanceof ServiceError) throw error; throw new ServiceError(503, 'Worktree scope is unavailable.'); }
      return worktree.edit(value, args);
    }
  };
}
