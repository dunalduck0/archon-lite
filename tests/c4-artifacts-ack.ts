import { randomUUID } from 'node:crypto';
import pg from 'pg';
import './c4-postgres-ack-preload.ts';

// Test process only: commit a structurally valid but different marker and then
// lose the real COMMIT response. Reacquisition must not confirm this operation.
const query = pg.Client.prototype.query;
Object.defineProperty(pg.Client.prototype, 'query', {
  value(this: pg.Client, statement: unknown, values?: unknown, ...rest: unknown[]) {
    const parameters = typeof statement === 'string' && statement.startsWith('INSERT INTO public.c4_artifact_upgrade') &&
      Array.isArray(values) ? [values[0], randomUUID()] : values;
    return Reflect.apply(query, this, [statement, parameters, ...rest]);
  },
});
