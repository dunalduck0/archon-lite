import { Pool } from "pg";

export function badDbQuery() {
  return new Pool();
}
