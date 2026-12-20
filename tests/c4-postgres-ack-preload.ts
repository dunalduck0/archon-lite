import pg from 'pg';
import { postgresAckFilter } from './c4-postgres-ack.ts';

// Test process only: intercept the CLI client's real socket in place. The
// fixture needs no extra listener, port forward, credentials or runtime hook.
let armed = true;
const connect = pg.Client.prototype.connect;
Object.defineProperty(pg.Client.prototype, 'connect', {
  value(this: pg.Client, ...args: unknown[]) {
    const socket = this.connection.stream;
    const emit = socket.emit.bind(socket);
    const filter = postgresAckFilter(tag => armed && tag === 'COMMIT', frame => emit('data', frame), () => {
      armed = false;
      socket.destroy();
    });
    socket.emit = (event: string | symbol, ...values: unknown[]) => {
      if (event !== 'data' || !Buffer.isBuffer(values[0])) return emit(event, ...values);
      filter(values[0]);
      return true;
    };
    return Reflect.apply(connect, this, args);
  },
});
