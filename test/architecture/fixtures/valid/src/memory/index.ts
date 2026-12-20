import { Pool } from "pg";
import { redact } from "../redaction/index.ts";

export function initMemory() {
  void Pool;
  return redact("memory");
}
