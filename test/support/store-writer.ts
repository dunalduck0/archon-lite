// Child process for the interrupted-write proof (A-10): saves two large versions of one
// session record in turn through the real file store, forever, until the parent kills it.
// Usage: node test/support/store-writer.ts <sessions folder>
import { createFileStore } from "../../src/store/file-store.ts";
import { assertTestFolder } from "./isolation.ts";
import { OWNER_ID, writerRecords } from "./store-records.ts";

const dir = process.argv[2] ?? "";
assertTestFolder(dir);
const store = createFileStore(dir, { ownerId: OWNER_ID, log: () => {} });
const [a, b] = writerRecords();
let saves = 0;
for (;;) {
  await store.save(saves % 2 === 0 ? a : b);
  saves++;
  if (saves === 3) process.stdout.write("ready\n");
}
