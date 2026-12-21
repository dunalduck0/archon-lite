// Minimal server-sent events client for offline stream checks: one request on a
// fresh loopback connection, parsed into events, with bounded waits.
import { request as httpRequest } from "node:http";
import type { ClientRequest, IncomingHttpHeaders } from "node:http";

const WAIT_MS = 5000;

export interface StreamEvent {
  event: string;
  /** The event's `id:` line, if it had one (C-02: committed updates only). */
  id?: string;
  /** Parsed JSON data. */
  data: unknown;
}

export interface EventStream {
  status: number;
  headers: IncomingHttpHeaders;
  /** Everything received so far, unparsed (a stream, or the page of a refused request). */
  raw: string;
  events: StreamEvent[];
  /** Resolves with the first event (from `from` on) matching the predicate. */
  next(predicate: (e: StreamEvent) => boolean, what: string, from?: number): Promise<StreamEvent>;
  /** Resolves when the server ends or drops the stream. */
  ended: Promise<void>;
  /** Drops the connection from the client side. */
  close(): void;
}

/** Opens `path` on 127.0.0.1:port with a matching Host header (overridable), and any other headers such as Last-Event-ID. */
export function openEvents(port: number, path: string, headers: Record<string, string> = {}): Promise<EventStream> {
  return new Promise((resolve, reject) => {
    const req: ClientRequest = httpRequest(
      { host: "127.0.0.1", port, path, agent: false, headers: { Host: `127.0.0.1:${port}`, Accept: "text/event-stream", ...headers } },
      (res) => {
        let buffer = "";
        const waiters = new Set<() => void>();
        let endStream = () => {};
        const ended = new Promise<void>((done) => (endStream = done));
        const stream: EventStream = {
          status: res.statusCode ?? 0,
          headers: res.headers,
          raw: "",
          events: [],
          ended,
          async next(predicate, what, from = 0) {
            const deadline = Date.now() + WAIT_MS;
            for (;;) {
              const found = stream.events.slice(from).find(predicate);
              if (found) return found;
              if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; got ${stream.events.map((e) => e.event).join(", ")}`);
              await new Promise<void>((wake) => {
                const timer = setTimeout(() => {
                  waiters.delete(wake);
                  wake();
                }, 50);
                waiters.add(() => {
                  clearTimeout(timer);
                  wake();
                });
              });
            }
          },
          close() {
            req.destroy();
          },
        };
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          stream.raw += chunk;
          buffer += chunk;
          let split: number;
          while ((split = buffer.indexOf("\n\n")) >= 0) {
            const block = buffer.slice(0, split);
            buffer = buffer.slice(split + 2);
            let event = "message";
            let id: string | undefined;
            const data: string[] = [];
            for (const line of block.split("\n")) {
              if (line.startsWith("event: ")) event = line.slice(7);
              else if (line.startsWith("id: ")) id = line.slice(4);
              else if (line.startsWith("data: ")) data.push(line.slice(6));
            }
            if (data.length) stream.events.push({ event, ...(id !== undefined ? { id } : {}), data: JSON.parse(data.join("\n")) });
          }
          for (const wake of [...waiters]) wake();
        });
        res.on("end", endStream);
        res.on("close", endStream);
        res.on("error", endStream);
        resolve(stream);
      },
    );
    req.on("error", (error) => reject(error));
    req.end();
  });
}
