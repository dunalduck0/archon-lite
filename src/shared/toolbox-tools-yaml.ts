import fs from 'node:fs';
import path from 'node:path';
import YAML, { LineCounter } from 'yaml';
import { ValidationError } from './errors.js';

export type ToolboxSourceName = 'pg_search_ro' | 'pg_memory_rw';
export type ToolboxYamlProfile = 'toolbox_ro' | 'toolbox_rw';
export type ToolboxYamlValidationMode = 'full' | ToolboxYamlProfile;
export type ToolboxYamlRuleId = 'A-05' | 'A-09';

export interface ToolboxToolsYamlViolation {
  readonly ruleId: ToolboxYamlRuleId;
  readonly line: number;
  readonly message: string;
  readonly remediation: string;
}

export interface ToolboxToolsYamlValidationResult {
  readonly valid: boolean;
  readonly violations: readonly ToolboxToolsYamlViolation[];
}

export interface ValidateToolboxToolsYamlOptions {
  readonly mode?: ToolboxYamlValidationMode;
  readonly filePath?: string;
  readonly rootDir?: string;
}

export const ALLOWED_TOOLBOX_READ_TOOLS = [
  'list_sessions',
  'get_session_events',
  'search_sessions_lexical',
  'search_memory_lexical',
  'query_readonly_views',
] as const;

export const ALLOWED_TOOLBOX_WRITE_TOOLS = [
  'save_memory',
  'update_memory',
  'archive_memory',
] as const;

const ALLOWED_TOP_LEVEL_KEYS = new Set(['sources', 'tools', 'toolsets']);
const ALLOWED_SOURCE_KEYS = new Set([
  'kind',
  'host',
  'port',
  'database',
  'user',
  'password',
  'queryParams',
]);
const ALLOWED_QUERY_PARAM_KEYS = new Set(['sslmode', 'sslrootcert']);
const ALLOWED_SQL_TOOL_KEYS = new Set([
  'kind',
  'source',
  'description',
  'parameters',
  'statement',
]);
const ALLOWED_EXECUTE_SQL_TOOL_KEYS = new Set(['kind', 'source', 'description']);
const ALLOWED_PARAM_KEYS = new Set([
  'name',
  'type',
  'description',
  'required',
  'default',
  'items',
]);
const ALLOWED_PARAM_TYPES = new Set(['string', 'integer', 'float', 'boolean', 'array']);

const PRIVILEGED_ROLE_REGEX = /\b(?:archon_app|archon_migrator|archon_admin)\b/i;
const FORBIDDEN_RO_SQL_KEYWORDS_REGEX =
  /\b(?:INSERT|UPDATE|DELETE|MERGE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE|COPY|SET|RESET|CALL|DO|EXECUTE|PREPARE|DEALLOCATE|VACUUM|ANALYZE|CLUSTER|REINDEX|LOCK|UNION|INTERSECT|EXCEPT)\b/i;
const FORBIDDEN_RO_RELATIONS_REGEX =
  /\b(?:pg_catalog|information_schema|pg_stat_[a-z0-9_]*|pg_roles|pg_authid|pg_shadow|pg_settings|user_credentials|audit_log|broker_operations|oauth_states|browser_sessions)\b/i;

/**
 * Explicit positive SQL function allowlist for `pg_search_ro` parameterized read tools.
 * Excludes all SQL-executing (`query_to_xml`, `dblink`, etc.), XML, set-returning,
 * catalog/admin (`set_config`, `pg_sleep`, `pg_read_file`), and accumulating-aggregate
 * (`array_agg`, `string_agg`, `json_agg`, `jsonb_agg`, `xmlagg`) functions.
 */
const ALLOWED_RO_SQL_FUNCTIONS = new Set<string>([
  'least',
  'greatest',
  'coalesce',
  'cardinality',
  'left',
  'lower',
  'upper',
  'trim',
  'btrim',
  'replace',
  'substr',
  'substring',
  'length',
  'char_length',
  'octet_length',
  'websearch_to_tsquery',
  'plainto_tsquery',
  'ts_rank',
  'ts_rank_cd',
  'ts_headline',
  'similarity',
  'word_similarity',
  'any',
]);

const ALLOWED_RO_PAREN_KEYWORDS = new Set<string>([
  'select',
  'where',
  'and',
  'or',
  'not',
  'in',
  'like',
  'ilike',
  'limit',
  'offset',
  'order',
  'by',
  'distinct',
  'cast',
]);

const ALLOWED_RO_CAST_TYPES = new Set<string>([
  'varchar',
  'char',
  'character',
  'numeric',
  'decimal',
  'timestamp',
  'timestamptz',
  'time',
  'timetz',
  'interval',
]);

const ALLOWED_ENV_INTERPOLATION_PATHS = new Set<string>([
  'sources.pg_search_ro.host',
  'sources.pg_search_ro.port',
  'sources.pg_search_ro.database',
  'sources.pg_search_ro.user',
  'sources.pg_search_ro.password',
  'sources.pg_search_ro.queryParams.sslmode',
  'sources.pg_search_ro.queryParams.sslrootcert',
  'sources.pg_memory_rw.host',
  'sources.pg_memory_rw.port',
  'sources.pg_memory_rw.database',
  'sources.pg_memory_rw.user',
  'sources.pg_memory_rw.password',
  'sources.pg_memory_rw.queryParams.sslmode',
  'sources.pg_memory_rw.queryParams.sslrootcert',
]);

const PROFILE_ALLOWED_ENV_VARS: Readonly<Record<ToolboxYamlProfile, ReadonlySet<string>>> = {
  toolbox_ro: new Set([
    'TOOLBOX_PG_HOST',
    'TOOLBOX_PG_PORT',
    'TOOLBOX_PG_DATABASE',
    'TOOLBOX_PG_SSLMODE',
    'TOOLBOX_PG_SSLROOTCERT',
    'TOOLBOX_PG_SEARCH_RO_USER',
    'TOOLBOX_PG_SEARCH_RO_PASSWORD',
  ]),
  toolbox_rw: new Set([
    'TOOLBOX_PG_HOST',
    'TOOLBOX_PG_PORT',
    'TOOLBOX_PG_DATABASE',
    'TOOLBOX_PG_SSLMODE',
    'TOOLBOX_PG_SSLROOTCERT',
    'TOOLBOX_PG_MEMORY_RW_USER',
    'TOOLBOX_PG_MEMORY_RW_PASSWORD',
  ]),
};

interface ExpectedReadToolSpec {
  readonly viewName: string;
  readonly requireSourceRepoSubset: boolean;
  readonly allowNullRepoId: boolean;
}

const EXPECTED_READ_TOOL_SPECS: Readonly<Record<string, ExpectedReadToolSpec>> = {
  list_sessions: {
    viewName: 'v_sessions',
    requireSourceRepoSubset: false,
    allowNullRepoId: false,
  },
  get_session_events: {
    viewName: 'v_session_events',
    requireSourceRepoSubset: true,
    allowNullRepoId: false,
  },
  search_sessions_lexical: {
    viewName: 'v_searchable_messages',
    requireSourceRepoSubset: true,
    allowNullRepoId: false,
  },
  search_memory_lexical: {
    viewName: 'v_memories',
    requireSourceRepoSubset: false,
    allowNullRepoId: true,
  },
};

interface ExpectedSourceSpec {
  readonly userEnv: string;
  readonly passwordEnv: string;
}

const EXPECTED_SOURCE_SPECS: Readonly<Record<ToolboxSourceName, ExpectedSourceSpec>> = {
  pg_search_ro: {
    userEnv: '${TOOLBOX_PG_SEARCH_RO_USER}',
    passwordEnv: '${TOOLBOX_PG_SEARCH_RO_PASSWORD}',
  },
  pg_memory_rw: {
    userEnv: '${TOOLBOX_PG_MEMORY_RW_USER}',
    passwordEnv: '${TOOLBOX_PG_MEMORY_RW_PASSWORD}',
  },
};

interface ExpectedWriteToolSpec {
  readonly fnName: string;
  readonly expectedParams: readonly string[];
}

const EXPECTED_WRITE_TOOL_SPECS: Readonly<Record<string, ExpectedWriteToolSpec>> = {
  save_memory: {
    fnName: 'save_candidate_memory',
    expectedParams: [
      'actor_user_id',
      'github_repo_id',
      'session_id',
      'expected_generation',
      'instance_epoch',
      'title',
      'content',
    ],
  },
  update_memory: {
    fnName: 'edit_candidate_memory',
    expectedParams: [
      'actor_user_id',
      'session_id',
      'expected_generation',
      'instance_epoch',
      'allowed_repo_ids',
      'memory_id',
      'title',
      'content',
      'reason',
    ],
  },
  archive_memory: {
    fnName: 'archive_memory',
    expectedParams: [
      'actor_user_id',
      'session_id',
      'expected_generation',
      'instance_epoch',
      'allowed_repo_ids',
      'memory_id',
      'reason',
    ],
  },
};

const READ_SQL_TOOL_NAMES = new Set<string>([
  'list_sessions',
  'get_session_events',
  'search_sessions_lexical',
  'search_memory_lexical',
]);

function getNodeLine(node: unknown, lineCounter: LineCounter): number {
  if (
    node &&
    typeof node === 'object' &&
    'range' in node &&
    Array.isArray((node as { range?: unknown }).range)
  ) {
    const start = (node as { range: [number, number] }).range[0];
    if (typeof start === 'number' && start >= 0) {
      return lineCounter.linePos(start).line;
    }
  }
  return 1;
}

function getScalarString(node: unknown): string | null {
  if (YAML.isScalar(node) && typeof node.value === 'string') {
    return node.value;
  }
  return null;
}

function expectedSourcesForMode(mode: ToolboxYamlValidationMode): readonly ToolboxSourceName[] {
  if (mode === 'toolbox_ro') {
    return ['pg_search_ro'];
  }
  if (mode === 'toolbox_rw') {
    return ['pg_memory_rw'];
  }
  return ['pg_search_ro', 'pg_memory_rw'];
}

function expectedToolsForMode(mode: ToolboxYamlValidationMode): readonly string[] {
  if (mode === 'toolbox_ro') {
    return [...ALLOWED_TOOLBOX_READ_TOOLS];
  }
  if (mode === 'toolbox_rw') {
    return [...ALLOWED_TOOLBOX_WRITE_TOOLS];
  }
  return [...ALLOWED_TOOLBOX_READ_TOOLS, ...ALLOWED_TOOLBOX_WRITE_TOOLS];
}

function scanYamlAstForForbiddenConstructs(
  node: unknown,
  pathSegments: readonly string[],
  lineCounter: LineCounter,
  violations: ToolboxToolsYamlViolation[],
  isKey = false,
): void {
  if (!node || typeof node !== 'object') {
    return;
  }
  const joinedPath = pathSegments.join('.') || '<root>';
  if ('anchor' in node && typeof (node as { anchor?: unknown }).anchor === 'string') {
    violations.push({
      ruleId: 'A-09',
      line: getNodeLine(node, lineCounter),
      message: 'YAML anchor is forbidden in deploy/toolbox/tools.yaml.',
      remediation:
        'Remove all YAML anchors, aliases, and merge keys from deploy/toolbox/tools.yaml; declare every source and tool explicitly.',
    });
  }
  if (YAML.isAlias(node)) {
    violations.push({
      ruleId: 'A-09',
      line: getNodeLine(node, lineCounter),
      message: 'YAML alias is forbidden in deploy/toolbox/tools.yaml.',
      remediation:
        'Remove all YAML aliases and anchors from deploy/toolbox/tools.yaml; declare every source and tool explicitly.',
    });
    return;
  }
  if (YAML.isScalar(node)) {
    if (typeof node.value === 'string') {
      if (PRIVILEGED_ROLE_REGEX.test(node.value)) {
        violations.push({
          ruleId: 'A-05',
          line: getNodeLine(node, lineCounter),
          message: 'Privileged database role referenced in deploy/toolbox/tools.yaml.',
          remediation:
            'Never reference archon_app, archon_migrator, or archon_admin in deploy/toolbox/tools.yaml; bind strictly to ${TOOLBOX_PG_SEARCH_RO_USER} and ${TOOLBOX_PG_MEMORY_RW_USER}.',
        });
      }
      if (node.value.includes('${') && (isKey || !ALLOWED_ENV_INTERPOLATION_PATHS.has(joinedPath))) {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(node, lineCounter),
          message: 'Forbidden environment variable interpolation outside allowlisted source connection fields.',
          remediation:
            'Remove `${...}` environment variable interpolation outside `sources.<name>.{host,port,database,user,password,queryParams.sslmode,queryParams.sslrootcert}`.',
        });
      }
    }
    return;
  }
  if (YAML.isMap(node)) {
    const seenKeys = new Set<string>();
    for (const pair of node.items) {
      const keyStr = YAML.isScalar(pair.key) ? String(pair.key.value ?? '') : '<non-scalar-key>';
      const childPath = [...pathSegments, keyStr];
      if (keyStr === '<<') {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(pair.key, lineCounter),
          message: 'YAML merge key "<<" is forbidden in deploy/toolbox/tools.yaml.',
          remediation: 'Remove YAML merge keys and declare all fields explicitly.',
        });
      }
      if (seenKeys.has(keyStr)) {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(pair.key, lineCounter),
          message: 'Duplicate YAML key detected in deploy/toolbox/tools.yaml.',
          remediation: 'Remove duplicate keys from deploy/toolbox/tools.yaml.',
        });
      }
      seenKeys.add(keyStr);
      scanYamlAstForForbiddenConstructs(pair.key, childPath, lineCounter, violations, true);
      scanYamlAstForForbiddenConstructs(pair.value, childPath, lineCounter, violations, false);
    }
    return;
  }
  if (YAML.isSeq(node)) {
    for (let i = 0; i < node.items.length; i++) {
      scanYamlAstForForbiddenConstructs(
        node.items[i],
        [...pathSegments, `[${i}]`],
        lineCounter,
        violations,
        false,
      );
    }
  }
}

function stripSqlStringLiterals(sql: string): string {
  return sql.replace(/'(?:''|[^'])*'/g, "''");
}

function extractTopLevelFromClause(sqlNoStrings: string): string | null {
  let depth = 0;
  let fromStart = -1;
  const upper = sqlNoStrings.toUpperCase();
  const len = sqlNoStrings.length;
  const isWordChar = (ch: string | undefined): boolean =>
    ch !== undefined && /[A-Z0-9_]/.test(ch);

  const matchKeywordAt = (idx: number, kw: string): boolean => {
    if (!upper.startsWith(kw, idx)) {
      return false;
    }
    if (idx > 0 && isWordChar(upper[idx - 1])) {
      return false;
    }
    if (idx + kw.length < len && isWordChar(upper[idx + kw.length])) {
      return false;
    }
    return true;
  };

  for (let i = 0; i < len; i++) {
    const ch = sqlNoStrings[i]!;
    if (ch === '(') {
      depth++;
      continue;
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth !== 0) {
      continue;
    }
    if (fromStart === -1) {
      if (matchKeywordAt(i, 'FROM')) {
        fromStart = i + 4;
        i += 3;
      }
    } else if (
      matchKeywordAt(i, 'WHERE') ||
      matchKeywordAt(i, 'GROUP') ||
      matchKeywordAt(i, 'HAVING') ||
      matchKeywordAt(i, 'ORDER') ||
      matchKeywordAt(i, 'LIMIT') ||
      matchKeywordAt(i, 'OFFSET') ||
      matchKeywordAt(i, 'FETCH')
    ) {
      return sqlNoStrings.slice(fromStart, i).trim();
    }
  }
  return fromStart === -1 ? null : sqlNoStrings.slice(fromStart).trim();
}

function extractTopLevelWhereClause(sqlNoStrings: string): string | null {
  let depth = 0;
  let whereStart = -1;
  const upper = sqlNoStrings.toUpperCase();
  const len = sqlNoStrings.length;

  const isWordChar = (ch: string | undefined): boolean =>
    ch !== undefined && /[A-Z0-9_]/.test(ch);

  const matchKeywordAt = (idx: number, kw: string): boolean => {
    if (!upper.startsWith(kw, idx)) {
      return false;
    }
    if (idx > 0 && isWordChar(upper[idx - 1])) {
      return false;
    }
    if (idx + kw.length < len && isWordChar(upper[idx + kw.length])) {
      return false;
    }
    return true;
  };

  for (let i = 0; i < len; i++) {
    const ch = sqlNoStrings[i]!;
    if (ch === '(') {
      depth++;
      continue;
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth !== 0) {
      continue;
    }
    if (whereStart === -1) {
      if (matchKeywordAt(i, 'WHERE')) {
        whereStart = i + 5;
        i += 4;
      }
    } else if (
      matchKeywordAt(i, 'GROUP') ||
      matchKeywordAt(i, 'HAVING') ||
      matchKeywordAt(i, 'ORDER') ||
      matchKeywordAt(i, 'LIMIT') ||
      matchKeywordAt(i, 'OFFSET') ||
      matchKeywordAt(i, 'FETCH')
    ) {
      return sqlNoStrings.slice(whereStart, i).trim();
    }
  }

  return whereStart === -1 ? null : sqlNoStrings.slice(whereStart).trim();
}

function splitTopLevelByKeyword(expr: string, keyword: 'AND' | 'OR'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  const upper = expr.toUpperCase();
  const len = expr.length;
  const kwLen = keyword.length;
  const isWordChar = (ch: string | undefined): boolean =>
    ch !== undefined && /[A-Z0-9_]/.test(ch);

  for (let i = 0; i < len; i++) {
    const ch = expr[i]!;
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
    } else if (
      depth === 0 &&
      upper.startsWith(keyword, i) &&
      (i === 0 || !isWordChar(upper[i - 1])) &&
      (i + kwLen >= len || !isWordChar(upper[i + kwLen]))
    ) {
      parts.push(expr.slice(start, i).trim());
      start = i + kwLen;
      i += kwLen - 1;
    }
  }
  parts.push(expr.slice(start).trim());
  return parts;
}

function unwrapOuterParens(expr: string): string {
  let current = expr.trim();
  while (current.startsWith('(') && current.endsWith(')')) {
    let depth = 0;
    let wrapsEntire = true;
    for (let i = 0; i < current.length; i++) {
      if (current[i] === '(') {
        depth++;
      } else if (current[i] === ')') {
        depth--;
        if (depth === 0 && i < current.length - 1) {
          wrapsEntire = false;
          break;
        }
      }
    }
    if (!wrapsEntire || depth !== 0) {
      break;
    }
    current = current.slice(1, -1).trim();
  }
  return current;
}

function splitTopLevelCommas(expr: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!;
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
    } else if (ch === ',' && depth === 0) {
      parts.push(expr.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(expr.slice(start).trim());
  return parts;
}

function hasDisallowedReadToolFunctionCall(sqlNoStrings: string): boolean {
  const fnCallRegex = /([a-z_][a-z0-9_]*(?:\s*\.\s*[a-z_][a-z0-9_]*)*)\s*\(/gi;
  let match: RegExpExecArray | null;
  while ((match = fnCallRegex.exec(sqlNoStrings)) !== null) {
    const rawIdent = match[1]!;
    const matchStart = match.index;

    // Schema-qualified function calls (e.g. `pg_catalog.lower(...)`, `public.query_to_xml(...)`) are forbidden
    if (rawIdent.includes('.')) {
      return true;
    }

    const lower = rawIdent.toLowerCase();

    // Check if this is a PostgreSQL `::type(precision)` cast modifier rather than a function call
    const before = sqlNoStrings.slice(0, matchStart).trimEnd();
    if (before.endsWith('::')) {
      if (!ALLOWED_RO_CAST_TYPES.has(lower)) {
        return true;
      }
      continue;
    }

    if (ALLOWED_RO_PAREN_KEYWORDS.has(lower) || ALLOWED_RO_SQL_FUNCTIONS.has(lower)) {
      continue;
    }

    return true;
  }
  return false;
}

function extractTopLevelLimitClause(sqlNoStrings: string): {
  readonly count: number;
  readonly expr: string | null;
} {
  let depth = 0;
  let limitCount = 0;
  let limitStart = -1;
  let limitEnd = sqlNoStrings.length;
  const upper = sqlNoStrings.toUpperCase();
  const len = sqlNoStrings.length;
  const isWordChar = (ch: string | undefined): boolean =>
    ch !== undefined && /[A-Z0-9_]/.test(ch);

  const matchKeywordAt = (idx: number, kw: string): boolean => {
    if (!upper.startsWith(kw, idx)) {
      return false;
    }
    if (idx > 0 && isWordChar(upper[idx - 1])) {
      return false;
    }
    if (idx + kw.length < len && isWordChar(upper[idx + kw.length])) {
      return false;
    }
    return true;
  };

  for (let i = 0; i < len; i++) {
    const ch = sqlNoStrings[i]!;
    if (ch === '(') {
      depth++;
      continue;
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth !== 0) {
      continue;
    }
    if (matchKeywordAt(i, 'LIMIT')) {
      limitCount++;
      if (limitStart === -1) {
        limitStart = i + 5;
      }
      i += 4;
    } else if (limitStart !== -1 && limitEnd === len && matchKeywordAt(i, 'OFFSET')) {
      limitEnd = i;
    }
  }

  return {
    count: limitCount,
    expr: limitStart === -1 ? null : sqlNoStrings.slice(limitStart, limitEnd).trim(),
  };
}

const POSITIVE_INT_1_TO_100_REGEX = /^([1-9]\d?|100)$/;
const POSITIVE_INT_GE_1_REGEX = /^[1-9]\d*$/;
const BOUNDED_PARAM_INT_REGEX = /^\$[1-9]\d*(?:::(?:int|int4|integer|bigint))?$/i;

function isBoundedLimitParamExpr(raw: string): boolean {
  const expr = unwrapOuterParens(raw).replace(/\s+/g, ' ').trim();
  if (BOUNDED_PARAM_INT_REGEX.test(expr)) {
    return true;
  }
  const greatestMatch = /^GREATEST\s*\((.*)\)$/i.exec(expr);
  if (!greatestMatch) {
    return false;
  }
  const args = splitTopLevelCommas(greatestMatch[1] ?? '');
  if (args.length !== 2) {
    return false;
  }
  const a = unwrapOuterParens(args[0]!).replace(/\s+/g, ' ').trim();
  const b = unwrapOuterParens(args[1]!).replace(/\s+/g, ' ').trim();
  return (
    (BOUNDED_PARAM_INT_REGEX.test(a) && POSITIVE_INT_GE_1_REGEX.test(b)) ||
    (POSITIVE_INT_GE_1_REGEX.test(a) && BOUNDED_PARAM_INT_REGEX.test(b))
  );
}

function isValidBoundedOuterLimit(rawLimitExpr: string): boolean {
  const expr = unwrapOuterParens(rawLimitExpr).replace(/\s+/g, ' ').trim();
  if (POSITIVE_INT_1_TO_100_REGEX.test(expr)) {
    return true;
  }
  const leastMatch = /^LEAST\s*\((.*)\)$/i.exec(expr);
  if (!leastMatch) {
    return false;
  }
  const args = splitTopLevelCommas(leastMatch[1] ?? '');
  if (args.length !== 2) {
    return false;
  }
  const a = unwrapOuterParens(args[0]!).replace(/\s+/g, ' ').trim();
  const b = unwrapOuterParens(args[1]!).replace(/\s+/g, ' ').trim();
  return (
    (isBoundedLimitParamExpr(a) && POSITIVE_INT_1_TO_100_REGEX.test(b)) ||
    (POSITIVE_INT_1_TO_100_REGEX.test(a) && isBoundedLimitParamExpr(b))
  );
}

function validateReadToolStatement(
  toolName: string,
  statement: string,
  statementLine: number,
  positionalIndex: number,
  spec: ExpectedReadToolSpec,
  violations: ToolboxToolsYamlViolation[],
): void {
  if (statement.includes('--') || statement.includes('/*')) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `SQL comments are forbidden in pg_search_ro tool "${toolName}" statement.`,
      remediation: `Remove SQL comments from "${toolName}" statement.`,
    });
    return;
  }

  // Fail closed on PostgreSQL quoting/escape forms not modeled by standard SQL literals:
  // dollar-quoting (`$$`, `$tag$`), `E'...'`, `U&'...'`, backslashes, and unbalanced single quotes.
  if (
    /\$(?![1-9]\d*\b)/.test(statement) ||
    /(?:^|[^a-zA-Z0-9_])(?:E|U&)'/i.test(statement) ||
    statement.includes('\\')
  ) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `pg_search_ro tool "${toolName}" statement uses forbidden dollar-quoting, escape strings, or backslashes.`,
      remediation: `Use only standard single-quoted SQL literals and positional $1..$n placeholders in "${toolName}".`,
    });
    return;
  }

  const trimmedStmt = statement.trim().replace(/;\s*$/, '');
  const noStrings = stripSqlStringLiterals(trimmedStmt);
  // Any surviving single quote outside replaced `''` pairs indicates an unbalanced literal.
  // Reject double-quoted identifiers (`"..."`) outside string literals so quoted aliases
  // cannot spoof FROM/WHERE/LIMIT clauses.
  if (noStrings.replace(/''/g, '').includes("'") || noStrings.includes('"')) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `pg_search_ro tool "${toolName}" statement contains unbalanced quotes or forbidden double-quoted identifiers.`,
      remediation: `Use standard unquoted identifiers and single-quoted literals only in "${toolName}".`,
    });
    return;
  }

  if (noStrings.includes(';')) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `Multi-statement SQL is forbidden on pg_search_ro tool "${toolName}".`,
      remediation: `Use a single parameterized SELECT statement on "${toolName}".`,
    });
    return;
  }

  // Enforce strictly ONE SELECT query (no CTEs, subqueries, joins, LATERAL, BETWEEN, CASE/WHEN/THEN/ELSE/END,
  // ARRAY constructors, non-type-cast [...] brackets, set ops, DDL/DML, or forbidden relations)
  const selectMatches = noStrings.match(/\bSELECT\b/gi) ?? [];
  const withoutArrayTypeSuffixes = noStrings.replace(/\b[a-z_][a-z0-9_]*\[\]/gi, '');
  const hasDisallowedBrackets =
    withoutArrayTypeSuffixes.includes('[') || withoutArrayTypeSuffixes.includes(']');
  if (
    !/^SELECT\b/i.test(noStrings) ||
    selectMatches.length !== 1 ||
    /\b(?:WITH|JOIN|LATERAL|VALUES|BETWEEN|CASE|WHEN|THEN|ELSE|END|ARRAY)\b/i.test(noStrings) ||
    hasDisallowedBrackets ||
    FORBIDDEN_RO_SQL_KEYWORDS_REGEX.test(noStrings) ||
    FORBIDDEN_RO_RELATIONS_REGEX.test(noStrings)
  ) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `pg_search_ro tool "${toolName}" statement contains forbidden SQL keywords, CASE/array-bracket expressions, subqueries/joins, BETWEEN, or non-view relations.`,
      remediation: `Query ONLY safe view "${spec.viewName}" via a single flat bounded SELECT without joins, subqueries, CTEs, CASE, BETWEEN, array brackets, or base/system tables.`,
    });
    return;
  }

  // Positive SQL function allowlist: reject any schema-qualified or unlisted function call (e.g. query_to_xml, set_config, pg_sleep, array_agg)
  if (hasDisallowedReadToolFunctionCall(noStrings)) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `pg_search_ro tool "${toolName}" statement calls an unlisted or schema-qualified SQL function outside the positive function allowlist.`,
      remediation: `Use only allowlisted unqualified scalar/search functions in "${toolName}" (never SQL-executing, XML, catalog, admin, or accumulating-aggregate functions).`,
    });
    return;
  }

  // Strictly enforce a SINGLE table reference in FROM (rejecting comma joins, cross-views, and self-joins)
  const fromClause = extractTopLevelFromClause(noStrings);
  if (!fromClause || fromClause.length === 0) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `pg_search_ro tool "${toolName}" must select from designated safe view "${spec.viewName}".`,
      remediation: `Query \`FROM ${spec.viewName}\` in "${toolName}".`,
    });
    return;
  }

  const singleFromRegex = new RegExp(
    `^(?:public\\.)?${spec.viewName}(?:\\s+(?:AS\\s+)?([a-z_][a-z0-9_]*))?$`,
    'i',
  );
  const fromMatch = singleFromRegex.exec(fromClause.replace(/\s+/g, ' '));
  if (!fromMatch) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `pg_search_ro tool "${toolName}" FROM clause must reference strictly a single instance of safe view "${spec.viewName}" (no comma joins, self-joins, or extra relations).`,
      remediation: `Restrict the FROM clause in "${toolName}" strictly to \`FROM ${spec.viewName}\` (with optional single alias).`,
    });
    return;
  }
  const tableAlias = fromMatch[1];

  const outerLimit = extractTopLevelLimitClause(noStrings);
  if (
    outerLimit.count !== 1 ||
    !outerLimit.expr ||
    !isValidBoundedOuterLimit(outerLimit.expr)
  ) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `pg_search_ro tool "${toolName}" statement must enforce a bounded outer LIMIT ceiling of 1..100 rows (e.g., LIMIT LEAST($N::int, 100) or LIMIT <1..100>).`,
      remediation: `Add a single outer \`LIMIT LEAST($N::int, 100)\` (or positive integer literal 1..100) clause to "${toolName}"; never use NULL, ALL, NULLIF, >100, or unbounded parameter LIMIT.`,
    });
  }

  const whereClause = extractTopLevelWhereClause(noStrings);
  if (!whereClause || whereClause.length === 0) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `pg_search_ro tool "${toolName}" statement is missing a WHERE clause enforcing allowed_repo_ids ($${positionalIndex}).`,
      remediation: `Add a conjunctive WHERE clause enforcing \`github_repo_id = ANY($${positionalIndex}::bigint[])\` in "${toolName}".`,
    });
    return;
  }

  // Reject any top-level OR in WHERE (prevents `WHERE github_repo_id = ANY($1) OR TRUE`)
  const topOrBranches = splitTopLevelByKeyword(whereClause, 'OR');
  if (topOrBranches.length > 1) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `pg_search_ro tool "${toolName}" WHERE clause must be strictly conjunctive (top-level OR is forbidden so allowed_repo_ids cannot be bypassed).`,
      remediation: `Combine top-level WHERE predicates with AND and parenthesize any allowed nullable-repo predicate.`,
    });
    return;
  }

  const allowedQualifier = tableAlias
    ? `(?:(?:${tableAlias}|${spec.viewName})\\.)?`
    : `(?:${spec.viewName}\\.)?`;
  const conjuncts = splitTopLevelByKeyword(whereClause, 'AND').map(unwrapOuterParens);
  const exactRepoPredicate = new RegExp(
    `^${allowedQualifier}github_repo_id\\s*=\\s*ANY\\s*\\(\\s*\\$${positionalIndex}(?:::[a-z0-9_]+\\[\\])?\\s*\\)$`,
    'i',
  );
  const nullableRepoPredicate = new RegExp(
    `^(?:${allowedQualifier}github_repo_id\\s+IS\\s+NULL\\s+OR\\s+${allowedQualifier}github_repo_id\\s*=\\s*ANY\\s*\\(\\s*\\$${positionalIndex}(?:::[a-z0-9_]+\\[\\])?\\s*\\)|${allowedQualifier}github_repo_id\\s*=\\s*ANY\\s*\\(\\s*\\$${positionalIndex}(?:::[a-z0-9_]+\\[\\])?\\s*\\)\\s+OR\\s+${allowedQualifier}github_repo_id\\s+IS\\s+NULL)$`,
    'i',
  );

  const enforcesStrictRepoScope = conjuncts.some((c) =>
    exactRepoPredicate.test(c.replace(/\s+/g, ' ')),
  );
  const enforcesNullableRepoScope =
    spec.allowNullRepoId &&
    conjuncts.some((c) => nullableRepoPredicate.test(c.replace(/\s+/g, ' ')));

  if (!enforcesStrictRepoScope && !enforcesNullableRepoScope) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `pg_search_ro tool "${toolName}" WHERE clause does not enforce a conjunctive allowed_repo_ids ($${positionalIndex}) repository-scope predicate on "${spec.viewName}".`,
      remediation: spec.allowNullRepoId
        ? `Include top-level conjunctive predicates \`cardinality($${positionalIndex}::bigint[]) > 0\` AND \`(github_repo_id IS NULL OR github_repo_id = ANY($${positionalIndex}::bigint[]))\` in "${toolName}".`
        : `Include top-level conjunctive predicate \`github_repo_id = ANY($${positionalIndex}::bigint[])\` in "${toolName}".`,
    });
  } else if (enforcesNullableRepoScope && !enforcesStrictRepoScope) {
    // When nullable global rows (`github_repo_id IS NULL`) are permitted, require an explicit
    // outer nonempty-scope conjunct so empty `allowed_repo_ids` fails closed and returns zero rows.
    const nonemptyScopePredicates: readonly RegExp[] = [
      new RegExp(
        `^cardinality\\s*\\(\\s*\\$${positionalIndex}(?:::[a-z0-9_]+\\[\\])?\\s*\\)\\s*>\\s*0$`,
        'i',
      ),
      new RegExp(
        `^0\\s*<\\s*cardinality\\s*\\(\\s*\\$${positionalIndex}(?:::[a-z0-9_]+\\[\\])?\\s*\\)$`,
        'i',
      ),
      new RegExp(
        `^cardinality\\s*\\(\\s*\\$${positionalIndex}(?:::[a-z0-9_]+\\[\\])?\\s*\\)\\s*>=\\s*1$`,
        'i',
      ),
      new RegExp(
        `^coalesce\\s*\\(\\s*cardinality\\s*\\(\\s*\\$${positionalIndex}(?:::[a-z0-9_]+\\[\\])?\\s*\\)\\s*,\\s*0\\s*\\)\\s*>\\s*0$`,
        'i',
      ),
    ];
    const enforcesNonemptyScope = conjuncts.some((c) => {
      const normalized = c.replace(/\s+/g, ' ');
      return nonemptyScopePredicates.some((re) => re.test(normalized));
    });
    if (!enforcesNonemptyScope) {
      violations.push({
        ruleId: 'A-09',
        line: statementLine,
        message: `pg_search_ro tool "${toolName}" allows github_repo_id IS NULL without an outer nonempty-scope conjunct (e.g., \`cardinality($${positionalIndex}::bigint[]) > 0\`), which would leak global rows when allowed_repo_ids is empty.`,
        remediation: `Add a top-level conjunctive \`cardinality($${positionalIndex}::bigint[]) > 0\` predicate alongside \`(github_repo_id IS NULL OR github_repo_id = ANY($${positionalIndex}::bigint[]))\` in "${toolName}".`,
      });
    }
  }

  if (spec.requireSourceRepoSubset) {
    const sourceRepoSubsetPredicate = new RegExp(
      `^${allowedQualifier}source_repo_ids\\s*<@\\s*\\$${positionalIndex}(?:::[a-z0-9_]+\\[\\])?$`,
      'i',
    );
    const enforcesSourceRepos = conjuncts.some((c) =>
      sourceRepoSubsetPredicate.test(c.replace(/\s+/g, ' ')),
    );
    if (!enforcesSourceRepos) {
      violations.push({
        ruleId: 'A-09',
        line: statementLine,
        message: `pg_search_ro tool "${toolName}" WHERE clause must also enforce \`source_repo_ids <@ $${positionalIndex}\` provenance containment on "${spec.viewName}".`,
        remediation: `Include top-level conjunctive predicate \`source_repo_ids <@ $${positionalIndex}::bigint[]\` in "${toolName}".`,
      });
    }
  }
}

function checkSymlinkFreeFilePath(
  filePath: string,
  rootDir: string | undefined,
  violations: ToolboxToolsYamlViolation[],
): boolean {
  const resolvedTarget = path.resolve(filePath);
  if (rootDir !== undefined) {
    const resolvedRoot = path.resolve(rootDir);
    const rel = path.relative(resolvedRoot, resolvedTarget);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      violations.push({
        ruleId: 'A-09',
        line: 1,
        message: 'Toolbox tools file path escapes the configured root directory.',
        remediation: 'Keep deploy/toolbox/tools.yaml inside the expected repository/deployment root.',
      });
      return false;
    }
  }

  // Always inspect EVERY ancestor component from filesystem root down to resolvedTarget
  // (including rootDir itself and its ancestors) so symlinks anywhere on the path fail closed.
  const fsRoot = path.parse(resolvedTarget).root;
  const fullRel = path.relative(fsRoot, resolvedTarget);
  const segments = fullRel.split(path.sep).filter((s) => s.length > 0);
  let current = fsRoot;
  for (let i = 0; i < segments.length; i++) {
    current = path.join(current, segments[i]!);
    try {
      const st = fs.lstatSync(current);
      if (st.isSymbolicLink()) {
        violations.push({
          ruleId: 'A-09',
          line: 1,
          message:
            i === segments.length - 1
              ? 'Symlinked deploy/toolbox/tools.yaml file is forbidden.'
              : 'Symlinked ancestor directory on deploy/toolbox/tools.yaml path is forbidden.',
          remediation:
            'Replace any symlinked ancestor directory or tools.yaml file with real, admin-owned, non-group/world-writable directories and regular files.',
        });
        return false;
      }
      if (i === segments.length - 1 && !st.isFile()) {
        violations.push({
          ruleId: 'A-09',
          line: 1,
          message: 'Toolbox tools file must be a regular file.',
          remediation: 'Point TOOLBOX_TOOLS_FILE to a regular deploy/toolbox/tools.yaml file.',
        });
        return false;
      }
    } catch {
      violations.push({
        ruleId: 'A-09',
        line: 1,
        message: 'Unable to inspect toolbox tools file path.',
        remediation: 'Ensure deploy/toolbox/tools.yaml exists as a readable regular file.',
      });
      return false;
    }
  }
  return true;
}

interface ParsedParameterMeta {
  readonly name: string;
  readonly type: string;
  readonly itemType?: string;
}

function validateParameterMap(
  paramNode: unknown,
  toolName: string,
  lineCounter: LineCounter,
  violations: ToolboxToolsYamlViolation[],
): ParsedParameterMeta | null {
  if (!YAML.isMap(paramNode)) {
    violations.push({
      ruleId: 'A-09',
      line: getNodeLine(paramNode, lineCounter),
      message: `Tool "${toolName}" has a non-mapping entry in parameters.`,
      remediation: 'Declare each tool parameter as a YAML mapping with name, type, and description.',
    });
    return null;
  }

  for (const pair of paramNode.items) {
    const key = YAML.isScalar(pair.key) ? String(pair.key.value ?? '') : '<non-scalar-key>';
    if (!ALLOWED_PARAM_KEYS.has(key)) {
      violations.push({
        ruleId: 'A-09',
        line: getNodeLine(pair.key, lineCounter),
        message: `Unknown parameter key on tool "${toolName}".`,
        remediation: `Use only allowed parameter keys (${[...ALLOWED_PARAM_KEYS].join(', ')}).`,
      });
    }
  }

  const name = getScalarString(paramNode.get('name', true))?.trim() ?? '';
  const type = getScalarString(paramNode.get('type', true))?.trim() ?? '';
  const description = getScalarString(paramNode.get('description', true))?.trim() ?? '';

  if (name.length === 0) {
    violations.push({
      ruleId: 'A-09',
      line: getNodeLine(paramNode, lineCounter),
      message: `Tool "${toolName}" parameter is missing a non-empty string "name".`,
      remediation: 'Provide a non-empty string "name" for every parameter.',
    });
  }
  if (!ALLOWED_PARAM_TYPES.has(type)) {
    violations.push({
      ruleId: 'A-09',
      line: getNodeLine(paramNode.get('type', true) ?? paramNode, lineCounter),
      message: `Tool "${toolName}" parameter has an invalid parameter type.`,
      remediation: `Set parameter type to one of: ${[...ALLOWED_PARAM_TYPES].join(', ')}.`,
    });
  }
  if (description.length === 0) {
    violations.push({
      ruleId: 'A-09',
      line: getNodeLine(paramNode, lineCounter),
      message: `Tool "${toolName}" parameter is missing a non-empty "description".`,
      remediation: 'Provide a non-empty string "description" for every parameter.',
    });
  }

  let itemType: string | undefined;
  const itemsNode = paramNode.get('items', true);
  if (type === 'array') {
    if (!itemsNode) {
      violations.push({
        ruleId: 'A-09',
        line: getNodeLine(paramNode, lineCounter),
        message: `Array parameter on tool "${toolName}" is missing "items".`,
        remediation: 'Define an "items" mapping specifying the element type for array parameters.',
      });
    } else {
      const parsedItem = validateParameterMap(itemsNode, `${toolName}.items`, lineCounter, violations);
      itemType = parsedItem?.type;
    }
  } else if (itemsNode !== undefined) {
    violations.push({
      ruleId: 'A-09',
      line: getNodeLine(itemsNode, lineCounter),
      message: `Non-array parameter on tool "${toolName}" must not define "items".`,
      remediation: 'Remove "items" from non-array parameters.',
    });
  }

  return {
    name,
    type,
    ...(itemType !== undefined ? { itemType } : {}),
  };
}

function validateWriteToolStatement(
  toolName: string,
  statement: string,
  statementLine: number,
  params: readonly ParsedParameterMeta[],
  spec: ExpectedWriteToolSpec,
  violations: ToolboxToolsYamlViolation[],
): void {
  const paramNames = params.map((p) => p.name);
  const exactParamCount = spec.expectedParams.length;
  if (
    paramNames.length !== exactParamCount ||
    !spec.expectedParams.every((expected, idx) => paramNames[idx] === expected)
  ) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `pg_memory_rw tool "${toolName}" parameters must match exact ordered signature (${spec.expectedParams.join(', ')}).`,
      remediation: `Declare exact positional parameters (${spec.expectedParams.join(', ')}) for "${toolName}" calling ${spec.fnName}(...).`,
    });
  }

  if (statement.includes('--') || statement.includes('/*')) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `SQL comments are forbidden in pg_memory_rw tool "${toolName}" statement.`,
      remediation: `Use a single clean SELECT * FROM public.${spec.fnName}($1, ..., $${exactParamCount}) statement.`,
    });
    return;
  }

  const trimmed = statement.trim().replace(/;\s*$/, '');
  if (trimmed.includes(';')) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `Multi-statement SQL is forbidden in pg_memory_rw tool "${toolName}".`,
      remediation: `Execute only a single SELECT * FROM public.${spec.fnName}(...) call.`,
    });
    return;
  }

  const callMatch = new RegExp(
    `^SELECT\\s+\\*\\s+FROM\\s+(?:public\\.)?${spec.fnName}\\s*\\(([^)]*)\\)$`,
    'i',
  ).exec(trimmed.replace(/\s+/g, ' '));

  if (!callMatch) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `pg_memory_rw tool "${toolName}" must call ONLY candidate-only function ${spec.fnName}(...) with positional binds (zero arbitrary write SQL).`,
      remediation: `Replace statement with \`SELECT * FROM public.${spec.fnName}($1, ..., $${exactParamCount})\`.`,
    });
    return;
  }

  const rawArgs = (callMatch[1] ?? '')
    .split(',')
    .map((arg) => arg.trim())
    .filter((arg) => arg.length > 0);

  if (rawArgs.length !== exactParamCount) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `pg_memory_rw tool "${toolName}" calls ${spec.fnName} with ${rawArgs.length} argument(s); expected ${exactParamCount}.`,
      remediation: `Pass positional placeholders $1..$${exactParamCount} to ${spec.fnName}.`,
    });
    return;
  }

  for (let i = 0; i < exactParamCount; i++) {
    const expectedPos = i + 1;
    const argRegex = new RegExp(`^\\$${expectedPos}(?:::[a-z0-9_]+(?:\\[\\])?)?$`, 'i');
    if (!argRegex.test(rawArgs[i]!)) {
      violations.push({
        ruleId: 'A-09',
        line: statementLine,
        message: `pg_memory_rw tool "${toolName}" argument ${expectedPos} must be positional placeholder $${expectedPos}.`,
        remediation: `Bind argument ${expectedPos} strictly as $${expectedPos} (with optional Postgres type cast).`,
      });
    }
  }
}

export function validateToolboxToolsYaml(
  input: string | Uint8Array,
  options: ValidateToolboxToolsYamlOptions = {},
): ToolboxToolsYamlValidationResult {
  const mode: ToolboxYamlValidationMode = options.mode ?? 'full';
  const violations: ToolboxToolsYamlViolation[] = [];

  if (options.filePath !== undefined) {
    if (!checkSymlinkFreeFilePath(options.filePath, options.rootDir, violations)) {
      return { valid: false, violations };
    }
  }

  const raw = typeof input === 'string' ? input : Buffer.from(input).toString('utf8');
  if (raw.includes('\0') || raw.trim().length === 0) {
    violations.push({
      ruleId: 'A-09',
      line: 1,
      message: 'deploy/toolbox/tools.yaml must be a non-empty UTF-8 YAML document without null bytes.',
      remediation: 'Provide a valid declarative deploy/toolbox/tools.yaml configuration.',
    });
    return { valid: false, violations };
  }

  const lineCounter = new LineCounter();
  const docs = YAML.parseAllDocuments(raw, {
    lineCounter,
    strict: true,
    uniqueKeys: true,
  });

  if (docs.length !== 1) {
    violations.push({
      ruleId: 'A-09',
      line: 1,
      message: `deploy/toolbox/tools.yaml must contain exactly one YAML document (found ${docs.length}).`,
      remediation: 'Remove multi-document YAML separators from deploy/toolbox/tools.yaml.',
    });
    return { valid: false, violations };
  }

  const doc = docs[0]!;
  for (const err of doc.errors) {
    const errLine =
      err.pos && err.pos.length > 0 ? lineCounter.linePos(err.pos[0]).line : 1;
    const errCode = typeof err.code === 'string' && err.code.length > 0 ? err.code : 'YAML_ERROR';
    violations.push({
      ruleId: 'A-09',
      line: errLine,
      message: `YAML parse/policy error (${errCode}) in deploy/toolbox/tools.yaml.`,
      remediation:
        'Fix invalid YAML syntax, duplicate keys, or forbidden constructs in deploy/toolbox/tools.yaml.',
    });
  }

  if (!YAML.isMap(doc.contents)) {
    violations.push({
      ruleId: 'A-09',
      line: 1,
      message: 'Root of deploy/toolbox/tools.yaml must be a YAML mapping.',
      remediation: 'Declare top-level "sources" and "tools" mappings in deploy/toolbox/tools.yaml.',
    });
    return { valid: false, violations };
  }

  scanYamlAstForForbiddenConstructs(doc.contents, [], lineCounter, violations);

  // Check top-level keys
  for (const pair of doc.contents.items) {
    const key = YAML.isScalar(pair.key) ? String(pair.key.value ?? '') : '<non-scalar-key>';
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
      violations.push({
        ruleId: 'A-09',
        line: getNodeLine(pair.key, lineCounter),
        message: 'Unknown top-level key in deploy/toolbox/tools.yaml.',
        remediation: 'Declare only allowed top-level keys ("sources", "tools", optional "toolsets").',
      });
    }
  }

  // Validate sources
  const expectedSources = expectedSourcesForMode(mode);
  const expectedSourceSet = new Set<string>(expectedSources);
  const sourcesNode = doc.get('sources', true);
  if (!YAML.isMap(sourcesNode)) {
    violations.push({
      ruleId: 'A-09',
      line: getNodeLine(sourcesNode ?? doc.contents, lineCounter),
      message: 'deploy/toolbox/tools.yaml must declare a "sources" mapping.',
      remediation: `Configure exact Postgres source(s): ${expectedSources.join(', ')}.`,
    });
  } else {
    const seenSources = new Set<string>();
    for (const pair of sourcesNode.items) {
      const sourceName = YAML.isScalar(pair.key)
        ? String(pair.key.value ?? '')
        : String(pair.key);
      const sourceLine = getNodeLine(pair.key, lineCounter);
      seenSources.add(sourceName);

      if (!expectedSourceSet.has(sourceName)) {
        violations.push({
          ruleId: 'A-09',
          line: sourceLine,
          message: `Unexpected or disallowed source entry for mode "${mode}" in deploy/toolbox/tools.yaml.`,
          remediation: `Configure ONLY exact source(s): ${expectedSources.join(', ')}.`,
        });
        continue;
      }

      if (!YAML.isMap(pair.value)) {
        violations.push({
          ruleId: 'A-09',
          line: sourceLine,
          message: `Source "${sourceName}" must be a YAML mapping.`,
          remediation: `Define kind, host, port, database, user, password, and queryParams on "${sourceName}".`,
        });
        continue;
      }

      const spec = EXPECTED_SOURCE_SPECS[sourceName as ToolboxSourceName];
      for (const sPair of pair.value.items) {
        const sKey = YAML.isScalar(sPair.key)
          ? String(sPair.key.value ?? '')
          : '<non-scalar-key>';
        if (!ALLOWED_SOURCE_KEYS.has(sKey)) {
          violations.push({
            ruleId: 'A-09',
            line: getNodeLine(sPair.key, lineCounter),
            message: `Unknown key on source "${sourceName}".`,
            remediation: `Use only allowed source keys (${[...ALLOWED_SOURCE_KEYS].join(', ')}).`,
          });
        }
      }

      const kindVal = getScalarString(pair.value.get('kind', true));
      if (kindVal !== 'postgres') {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(pair.value.get('kind', true) ?? pair.key, lineCounter),
          message: `Source "${sourceName}" has invalid kind; expected "postgres".`,
          remediation: `Set kind: postgres on source "${sourceName}".`,
        });
      }

      const hostVal = getScalarString(pair.value.get('host', true));
      if (hostVal !== '${TOOLBOX_PG_HOST}') {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(pair.value.get('host', true) ?? pair.key, lineCounter),
          message: `Source "${sourceName}" field "host" must bind strictly to "\${TOOLBOX_PG_HOST}".`,
          remediation: 'Set `host: ${TOOLBOX_PG_HOST}` so connection host is controlled by validated daemon config.',
        });
      }

      const portVal = getScalarString(pair.value.get('port', true));
      if (portVal !== '${TOOLBOX_PG_PORT}') {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(pair.value.get('port', true) ?? pair.key, lineCounter),
          message: `Source "${sourceName}" field "port" must bind strictly to "\${TOOLBOX_PG_PORT}".`,
          remediation: 'Set `port: ${TOOLBOX_PG_PORT}`.',
        });
      }

      const dbVal = getScalarString(pair.value.get('database', true));
      if (dbVal !== '${TOOLBOX_PG_DATABASE}') {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(pair.value.get('database', true) ?? pair.key, lineCounter),
          message: `Source "${sourceName}" field "database" must bind strictly to "\${TOOLBOX_PG_DATABASE}".`,
          remediation: 'Set `database: ${TOOLBOX_PG_DATABASE}`.',
        });
      }

      const userVal = getScalarString(pair.value.get('user', true));
      if (userVal !== spec.userEnv) {
        violations.push({
          ruleId: 'A-05',
          line: getNodeLine(pair.value.get('user', true) ?? pair.key, lineCounter),
          message: `Source "${sourceName}" field "user" must bind strictly to "${spec.userEnv}" (no hardcoded usernames or privileged roles).`,
          remediation: `Use env-var reference \`user: ${spec.userEnv}\`; never hardcode usernames or privileged roles.`,
        });
      }

      const passwordVal = getScalarString(pair.value.get('password', true));
      if (passwordVal !== spec.passwordEnv) {
        violations.push({
          ruleId: 'A-05',
          line: getNodeLine(pair.value.get('password', true) ?? pair.key, lineCounter),
          message: `Source "${sourceName}" field "password" must bind strictly to "${spec.passwordEnv}" (no plaintext DB passwords).`,
          remediation: `Replace hardcoded/invalid password with \`password: ${spec.passwordEnv}\` injected via SecretKeyProvider.`,
        });
      }

      const queryParamsNode = pair.value.get('queryParams', true);
      if (!YAML.isMap(queryParamsNode)) {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(queryParamsNode ?? pair.key, lineCounter),
          message: `Source "${sourceName}" must declare queryParams binding sslmode and sslrootcert via env vars.`,
          remediation:
            'Add `queryParams: { sslmode: ${TOOLBOX_PG_SSLMODE}, sslrootcert: ${TOOLBOX_PG_SSLROOTCERT} }` on every Postgres source.',
        });
      } else {
        for (const qPair of queryParamsNode.items) {
          const qKey = YAML.isScalar(qPair.key)
            ? String(qPair.key.value ?? '')
            : '<non-scalar-key>';
          if (!ALLOWED_QUERY_PARAM_KEYS.has(qKey)) {
            violations.push({
              ruleId: 'A-09',
              line: getNodeLine(qPair.key, lineCounter),
              message: `Unknown queryParams key on source "${sourceName}".`,
              remediation: 'Allow only `sslmode` and `sslrootcert` under `queryParams`.',
            });
          }
        }
        const sslmodeVal = getScalarString(queryParamsNode.get('sslmode', true));
        if (sslmodeVal !== '${TOOLBOX_PG_SSLMODE}') {
          violations.push({
            ruleId: 'A-05',
            line: getNodeLine(queryParamsNode.get('sslmode', true) ?? queryParamsNode, lineCounter),
            message: `Source "${sourceName}" field "queryParams.sslmode" must bind strictly to "\${TOOLBOX_PG_SSLMODE}".`,
            remediation: 'Set `sslmode: ${TOOLBOX_PG_SSLMODE}` so mandatory verify-full TLS cannot be bypassed.',
          });
        }
        const sslrootcertNode = queryParamsNode.get('sslrootcert', true);
        const sslrootcertVal = getScalarString(sslrootcertNode);
        if (sslrootcertVal !== '${TOOLBOX_PG_SSLROOTCERT}') {
          violations.push({
            ruleId: 'A-05',
            line: getNodeLine(sslrootcertNode ?? queryParamsNode, lineCounter),
            message: `Source "${sourceName}" field "queryParams.sslrootcert" must bind strictly to "\${TOOLBOX_PG_SSLROOTCERT}".`,
            remediation: 'Set `sslrootcert: ${TOOLBOX_PG_SSLROOTCERT}` on every Postgres source.',
          });
        }
      }
    }

    for (const requiredSource of expectedSources) {
      if (!seenSources.has(requiredSource)) {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(sourcesNode, lineCounter),
          message: `Missing required source "${requiredSource}" in deploy/toolbox/tools.yaml (mode: ${mode}).`,
          remediation: `Declare source "${requiredSource}" in deploy/toolbox/tools.yaml.`,
        });
      }
    }
  }

  // Validate tools
  const expectedTools = expectedToolsForMode(mode);
  const expectedToolSet = new Set<string>(expectedTools);
  const toolsNode = doc.get('tools', true);
  if (!YAML.isMap(toolsNode)) {
    violations.push({
      ruleId: 'A-09',
      line: getNodeLine(toolsNode ?? doc.contents, lineCounter),
      message: 'deploy/toolbox/tools.yaml must declare a "tools" mapping.',
      remediation: `Declare exact allowlisted tools: ${expectedTools.join(', ')}.`,
    });
  } else {
    const seenTools = new Set<string>();
    for (const pair of toolsNode.items) {
      const toolName = YAML.isScalar(pair.key)
        ? String(pair.key.value ?? '')
        : String(pair.key);
      const toolLine = getNodeLine(pair.key, lineCounter);
      seenTools.add(toolName);

      if (!expectedToolSet.has(toolName)) {
        violations.push({
          ruleId: 'A-09',
          line: toolLine,
          message: `Unexpected or disallowed tool entry in deploy/toolbox/tools.yaml (mode: ${mode}).`,
          remediation: `Expose ONLY allowlisted tools for mode "${mode}": ${expectedTools.join(', ')}.`,
        });
        continue;
      }

      if (!YAML.isMap(pair.value)) {
        violations.push({
          ruleId: 'A-09',
          line: toolLine,
          message: `Tool "${toolName}" must be a YAML mapping.`,
          remediation: `Declare kind, source, and description on tool "${toolName}".`,
        });
        continue;
      }

      // Explicit check for templateParameters first for clear diagnostics
      const templateParamsNode = pair.value.get('templateParameters', true);
      if (templateParamsNode !== undefined) {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(templateParamsNode, lineCounter),
          message: `Forbidden "templateParameters" declared on tool "${toolName}".`,
          remediation:
            'Remove `templateParameters` from deploy/toolbox/tools.yaml; use only positional `$1..$n` `parameters` binds.',
        });
      }

      const kindVal = getScalarString(pair.value.get('kind', true));
      const sourceVal = getScalarString(pair.value.get('source', true));
      const descVal = getScalarString(pair.value.get('description', true))?.trim() ?? '';

      if (descVal.length === 0) {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(pair.value.get('description', true) ?? pair.key, lineCounter),
          message: `Tool "${toolName}" is missing a non-empty string "description".`,
          remediation: `Provide a non-empty description for tool "${toolName}".`,
        });
      }

      if (toolName === 'query_readonly_views') {
        for (const tPair of pair.value.items) {
          const tKey = YAML.isScalar(tPair.key)
            ? String(tPair.key.value ?? '')
            : String(tPair.key);
          if (tKey !== 'templateParameters' && !ALLOWED_EXECUTE_SQL_TOOL_KEYS.has(tKey)) {
            violations.push({
              ruleId: 'A-09',
              line: getNodeLine(tPair.key, lineCounter),
              message: 'Unknown or forbidden key on tool "query_readonly_views".',
              remediation: 'Use only `kind: postgres-execute-sql`, `source: pg_search_ro`, and `description`.',
            });
          }
        }
        if (kindVal !== 'postgres-execute-sql') {
          violations.push({
            ruleId: 'A-09',
            line: getNodeLine(pair.value.get('kind', true) ?? pair.key, lineCounter),
            message: 'Tool "query_readonly_views" must use kind "postgres-execute-sql".',
            remediation: 'Set `kind: postgres-execute-sql` on `query_readonly_views` bound to `pg_search_ro`.',
          });
        }
        if (sourceVal !== 'pg_search_ro') {
          violations.push({
            ruleId: 'A-09',
            line: getNodeLine(pair.value.get('source', true) ?? pair.key, lineCounter),
            message: 'Tool "query_readonly_views" (postgres-execute-sql) MUST bind strictly to "pg_search_ro".',
            remediation:
              'Bind `query_readonly_views` strictly to `pg_search_ro`; `postgres-execute-sql` is strictly forbidden on `pg_memory_rw` or any other source.',
          });
        }
        continue;
      }

      // All other tools MUST be kind: postgres-sql
      for (const tPair of pair.value.items) {
        const tKey = YAML.isScalar(tPair.key)
          ? String(tPair.key.value ?? '')
          : String(tPair.key);
        if (tKey !== 'templateParameters' && !ALLOWED_SQL_TOOL_KEYS.has(tKey)) {
          violations.push({
            ruleId: 'A-09',
            line: getNodeLine(tPair.key, lineCounter),
            message: `Unknown key on tool "${toolName}".`,
            remediation: `Use only allowed keys (${[...ALLOWED_SQL_TOOL_KEYS].join(', ')}) on "${toolName}".`,
          });
        }
      }

      if (kindVal === 'postgres-execute-sql') {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(pair.value.get('kind', true) ?? pair.key, lineCounter),
          message: `Forbidden kind "postgres-execute-sql" on tool "${toolName}"; allowed ONLY on "query_readonly_views" bound to "pg_search_ro".`,
          remediation: `Use \`kind: postgres-sql\` with positional parameters on "${toolName}".`,
        });
      } else if (kindVal !== 'postgres-sql') {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(pair.value.get('kind', true) ?? pair.key, lineCounter),
          message: `Unknown or forbidden tool kind on tool "${toolName}".`,
          remediation: `Set \`kind: postgres-sql\` on "${toolName}".`,
        });
      }

      const expectedSource: ToolboxSourceName = READ_SQL_TOOL_NAMES.has(toolName)
        ? 'pg_search_ro'
        : 'pg_memory_rw';
      if (sourceVal !== expectedSource) {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(pair.value.get('source', true) ?? pair.key, lineCounter),
          message: `Tool "${toolName}" must bind to source "${expectedSource}".`,
          remediation: `Set \`source: ${expectedSource}\` on tool "${toolName}".`,
        });
      }

      // Validate parameters array
      const paramsNode = pair.value.get('parameters', true);
      const parsedParams: ParsedParameterMeta[] = [];
      if (!YAML.isSeq(paramsNode) || paramsNode.items.length === 0) {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(paramsNode ?? pair.key, lineCounter),
          message: `Tool "${toolName}" must declare a non-empty positional "parameters" sequence.`,
          remediation: `Declare explicit positional parameters on "${toolName}".`,
        });
      } else {
        const seenParamNames = new Set<string>();
        for (const pItem of paramsNode.items) {
          const parsed = validateParameterMap(pItem, toolName, lineCounter, violations);
          if (parsed) {
            if (seenParamNames.has(parsed.name)) {
              violations.push({
                ruleId: 'A-09',
                line: getNodeLine(pItem, lineCounter),
                message: `Duplicate parameter name on tool "${toolName}".`,
                remediation: `Ensure every parameter name on "${toolName}" is unique.`,
              });
            }
            seenParamNames.add(parsed.name);
            parsedParams.push(parsed);
          }
        }
      }

      // Validate statement
      const statementNode = pair.value.get('statement', true);
      const statement = getScalarString(statementNode)?.trim() ?? '';
      const statementLine = getNodeLine(statementNode ?? pair.key, lineCounter);
      if (statement.length === 0) {
        violations.push({
          ruleId: 'A-09',
          line: statementLine,
          message: `Tool "${toolName}" is missing a non-empty SQL "statement".`,
          remediation: `Provide a parameterized SQL statement on "${toolName}".`,
        });
        continue;
      }

      if (expectedSource === 'pg_search_ro') {
        const allowedRepoIdx = parsedParams.findIndex((p) => p.name === 'allowed_repo_ids');
        if (allowedRepoIdx === -1) {
          violations.push({
            ruleId: 'A-09',
            line: getNodeLine(paramsNode ?? pair.key, lineCounter),
            message: `pg_search_ro tool "${toolName}" is missing required "allowed_repo_ids" array parameter.`,
            remediation: `Declare \`allowed_repo_ids\` (type: array, items.type: integer) and bind its positional placeholder in "${toolName}".`,
          });
        } else {
          const allowedRepoParam = parsedParams[allowedRepoIdx]!;
          if (allowedRepoParam.type !== 'array' || allowedRepoParam.itemType !== 'integer') {
            violations.push({
              ruleId: 'A-09',
              line: getNodeLine(paramsNode ?? pair.key, lineCounter),
              message: `pg_search_ro tool "${toolName}" parameter "allowed_repo_ids" must have type: array with integer items.`,
              remediation: 'Declare `allowed_repo_ids` as `type: array` with `items: { type: integer }`.',
            });
          }
          const readSpec = EXPECTED_READ_TOOL_SPECS[toolName];
          if (readSpec) {
            validateReadToolStatement(
              toolName,
              statement,
              statementLine,
              allowedRepoIdx + 1,
              readSpec,
              violations,
            );
          }
        }
      } else {
        const writeSpec = EXPECTED_WRITE_TOOL_SPECS[toolName];
        if (writeSpec) {
          validateWriteToolStatement(
            toolName,
            statement,
            statementLine,
            parsedParams,
            writeSpec,
            violations,
          );
        }
      }
    }

    for (const requiredTool of expectedTools) {
      if (!seenTools.has(requiredTool)) {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(toolsNode, lineCounter),
          message: `Missing required tool "${requiredTool}" in deploy/toolbox/tools.yaml (mode: ${mode}).`,
          remediation: `Declare tool "${requiredTool}" in deploy/toolbox/tools.yaml.`,
        });
      }
    }
  }

  // Validate optional toolsets
  const toolsetsNode = doc.get('toolsets', true);
  if (toolsetsNode !== undefined) {
    if (!YAML.isMap(toolsetsNode)) {
      violations.push({
        ruleId: 'A-09',
        line: getNodeLine(toolsetsNode, lineCounter),
        message: 'Optional "toolsets" in deploy/toolbox/tools.yaml must be a YAML mapping.',
        remediation: 'Map each toolset name to a list of allowlisted tool names.',
      });
    } else {
      for (const tsPair of toolsetsNode.items) {
        if (!YAML.isSeq(tsPair.value)) {
          violations.push({
            ruleId: 'A-09',
            line: getNodeLine(tsPair.value ?? tsPair.key, lineCounter),
            message: 'Toolset entry must be a YAML sequence of tool names.',
            remediation: 'List valid tool names under each toolset entry.',
          });
          continue;
        }
        for (const item of tsPair.value.items) {
          const refTool = getScalarString(item);
          if (!refTool || !expectedToolSet.has(refTool)) {
            violations.push({
              ruleId: 'A-09',
              line: getNodeLine(item, lineCounter),
              message: 'Toolset entry references an unknown or out-of-scope tool.',
              remediation: `Reference only allowlisted tools for mode "${mode}" inside each toolset.`,
            });
          }
        }
      }
    }
  }

  return {
    valid: violations.length === 0,
    violations,
  };
}

/**
 * Validates the full `deploy/toolbox/tools.yaml` bytes and projects them into an isolated
 * single-source YAML document for either the `toolbox_ro` (`pg_search_ro`) or `toolbox_rw`
 * (`pg_memory_rw`) child process so neither scrubbed child references the other role's
 * environment variables.
 */
export function projectToolboxToolsYaml(
  yamlBytes: string | Uint8Array,
  profile: ToolboxYamlProfile,
): string {
  if (profile !== 'toolbox_ro' && profile !== 'toolbox_rw') {
    throw new ValidationError(
      `Invalid toolbox YAML projection profile "${String(profile)}"; expected "toolbox_ro" or "toolbox_rw".`,
    );
  }

  const fullValidation = validateToolboxToolsYaml(yamlBytes, { mode: 'full' });
  if (!fullValidation.valid) {
    const summary = fullValidation.violations
      .map((v) => `[${v.ruleId}] line ${v.line}: ${v.message}`)
      .join('; ');
    throw new ValidationError(`Invalid deploy/toolbox/tools.yaml: ${summary}`);
  }

  const raw = typeof yamlBytes === 'string' ? yamlBytes : Buffer.from(yamlBytes).toString('utf8');
  const parsed = YAML.parse(raw) as {
    sources: Record<string, unknown>;
    tools: Record<string, unknown>;
    toolsets?: Record<string, string[]>;
  };

  const targetSource: ToolboxSourceName =
    profile === 'toolbox_ro' ? 'pg_search_ro' : 'pg_memory_rw';
  const targetToolNames: readonly string[] =
    profile === 'toolbox_ro' ? ALLOWED_TOOLBOX_READ_TOOLS : ALLOWED_TOOLBOX_WRITE_TOOLS;
  const targetToolSet = new Set<string>(targetToolNames);

  const projectedTools: Record<string, unknown> = {};
  for (const toolName of targetToolNames) {
    projectedTools[toolName] = parsed.tools[toolName];
  }

  const projectedDoc: Record<string, unknown> = {
    sources: {
      [targetSource]: parsed.sources[targetSource],
    },
    tools: projectedTools,
  };

  if (parsed.toolsets && typeof parsed.toolsets === 'object') {
    const projectedToolsets: Record<string, string[]> = {};
    for (const [tsName, tsTools] of Object.entries(parsed.toolsets)) {
      if (Array.isArray(tsTools) && tsTools.every((t) => targetToolSet.has(t))) {
        projectedToolsets[tsName] = [...tsTools];
      }
    }
    if (Object.keys(projectedToolsets).length > 0) {
      projectedDoc.toolsets = projectedToolsets;
    }
  }

  const serialized = YAML.stringify(projectedDoc, { aliasDuplicateObjects: false });
  const projectedValidation = validateToolboxToolsYaml(serialized, { mode: profile });
  if (!projectedValidation.valid) {
    const summary = projectedValidation.violations
      .map((v) => `[${v.ruleId}] line ${v.line}: ${v.message}`)
      .join('; ');
    throw new ValidationError(
      `Projected ${profile} tools.yaml failed validation: ${summary}`,
    );
  }

  // Defense-in-depth: assert EVERY remaining `${...}` reference in the serialized projection
  // belongs strictly to this profile's env-var allowlist (zero cross-role or stray refs).
  const allowedProfileVars = PROFILE_ALLOWED_ENV_VARS[profile];
  for (const match of serialized.matchAll(/\$\{([^}]*)\}/g)) {
    const envName = match[1] ?? '';
    if (!allowedProfileVars.has(envName)) {
      throw new ValidationError(
        `Projected ${profile} tools.yaml contains disallowed environment interpolation reference.`,
      );
    }
  }

  return serialized;
}
