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

export type ToolboxFixedSqlToolName =
  | 'list_sessions'
  | 'get_session_events'
  | 'search_sessions_lexical'
  | 'search_memory_lexical'
  | 'save_memory'
  | 'update_memory'
  | 'archive_memory';

/**
 * Exact approved canonical SQL statements for every fixed parameterized tool in
 * `deploy/toolbox/tools.yaml` (whitespace-normalized). Any deviation by even a single
 * token fails closed during both `arch-lint` and `toolbox-mcp` startup validation.
 */
export const APPROVED_TOOLBOX_SQL_TEMPLATES: Readonly<Record<ToolboxFixedSqlToolName, string>> = {
  list_sessions:
    "SELECT session_id, title, github_repo_id, repo_full_name, github_login, display_name, status, created_at, updated_at FROM v_sessions WHERE github_repo_id = ANY($1::bigint[]) AND ($2::text IS NULL OR $2::text = '' OR lower(github_login) = lower($2::text) OR lower(display_name) = lower($2::text)) AND ($3::text IS NULL OR $3::text = '' OR lower(repo_full_name) = lower($3::text)) AND ($4::text IS NULL OR $4::text = '' OR status = $4::text) AND ($5::timestamptz IS NULL OR created_at >= $5::timestamptz) AND ($6::timestamptz IS NULL OR created_at <= $6::timestamptz) ORDER BY updated_at DESC LIMIT LEAST(GREATEST(COALESCE($7::int, 25), 1), 100)",
  get_session_events:
    'SELECT session_id, seq, event_type, actor_user_id, redacted_text, source_repo_ids, created_at FROM v_session_events WHERE github_repo_id = ANY($1::bigint[]) AND source_repo_ids <@ $1::bigint[] AND session_id = $2::uuid AND seq > COALESCE($3::bigint, 0) ORDER BY seq ASC LIMIT LEAST(GREATEST(COALESCE($4::int, 50), 1), 100)',
  search_sessions_lexical:
    "SELECT id, session_id, github_repo_id, repo_full_name, github_login, display_name, status, content, source_repo_ids, created_at FROM v_searchable_messages WHERE github_repo_id = ANY($1::bigint[]) AND source_repo_ids <@ $1::bigint[] AND ($3::text IS NULL OR $3::text = '' OR lower(github_login) = lower($3::text) OR lower(display_name) = lower($3::text)) AND ($4::text IS NULL OR $4::text = '' OR lower(repo_full_name) = lower($4::text)) AND ($5::text IS NULL OR $5::text = '' OR status = $5::text) AND ($6::timestamptz IS NULL OR created_at >= $6::timestamptz) AND ($7::timestamptz IS NULL OR created_at <= $7::timestamptz) AND (search_tsv @@ websearch_to_tsquery('english', $2::text) OR strpos(lower(content), lower($2::text)) > 0) ORDER BY ts_rank_cd(search_tsv, websearch_to_tsquery('english', $2::text)) DESC, created_at DESC LIMIT LEAST(GREATEST(COALESCE($8::int, 25), 1), 100)",
  search_memory_lexical:
    "SELECT memory_id, github_repo_id, title, content, revision, updated_at FROM v_memories WHERE cardinality($1::bigint[]) > 0 AND (github_repo_id IS NULL OR github_repo_id = ANY($1::bigint[])) AND ($3::text IS NULL OR $3::text = '' OR lower(repo_full_name) = lower($3::text)) AND ($4::timestamptz IS NULL OR updated_at >= $4::timestamptz) AND ($5::timestamptz IS NULL OR updated_at <= $5::timestamptz) AND (search_tsv @@ websearch_to_tsquery('english', $2::text) OR strpos(lower(title), lower($2::text)) > 0 OR strpos(lower(content), lower($2::text)) > 0) ORDER BY ts_rank_cd(search_tsv, websearch_to_tsquery('english', $2::text)) DESC, updated_at DESC LIMIT LEAST(GREATEST(COALESCE($6::int, 25), 1), 100)",
  save_memory:
    'SELECT * FROM public.save_candidate_memory($1::bigint, $2::bigint, $3::uuid, $4::bigint, $5::bigint, $6::text, $7::text)',
  update_memory:
    'SELECT * FROM public.edit_candidate_memory($1::bigint, $2::uuid, $3::bigint, $4::bigint, $5::bigint[], $6::uuid, $7::text, $8::text, $9::text)',
  archive_memory:
    'SELECT * FROM public.archive_memory($1::bigint, $2::uuid, $3::bigint, $4::bigint, $5::bigint[], $6::uuid, $7::text)',
};

export function normalizeToolboxSqlStatement(statement: string): string {
  return statement.trim().replace(/;\s*$/, '').replace(/\s+/g, ' ').trim();
}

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

const EXPECTED_FIXED_TOOL_PARAMS: Readonly<Record<ToolboxFixedSqlToolName, readonly string[]>> = {
  list_sessions: ['allowed_repo_ids', 'actor', 'repo', 'status', 'since', 'until', 'limit'],
  get_session_events: ['allowed_repo_ids', 'session_id', 'after_seq', 'limit'],
  search_sessions_lexical: [
    'allowed_repo_ids',
    'query',
    'actor',
    'repo',
    'status',
    'since',
    'until',
    'limit',
  ],
  search_memory_lexical: ['allowed_repo_ids', 'query', 'repo', 'since', 'until', 'limit'],
  save_memory: [
    'actor_user_id',
    'github_repo_id',
    'session_id',
    'expected_generation',
    'instance_epoch',
    'title',
    'content',
  ],
  update_memory: [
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
  archive_memory: [
    'actor_user_id',
    'session_id',
    'expected_generation',
    'instance_epoch',
    'allowed_repo_ids',
    'memory_id',
    'reason',
  ],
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

function validateFixedToolStatement(
  toolName: ToolboxFixedSqlToolName,
  statement: string,
  statementLine: number,
  params: readonly ParsedParameterMeta[],
  paramsLine: number,
  violations: ToolboxToolsYamlViolation[],
): void {
  const expectedParams = EXPECTED_FIXED_TOOL_PARAMS[toolName];
  const paramNames = params.map((p) => p.name);
  if (
    paramNames.length !== expectedParams.length ||
    !expectedParams.every((expected, idx) => paramNames[idx] === expected)
  ) {
    violations.push({
      ruleId: 'A-09',
      line: paramsLine,
      message: `Fixed tool "${toolName}" parameters must match exact ordered signature (${expectedParams.join(', ')}).`,
      remediation: `Declare exact positional parameters (${expectedParams.join(', ')}) on "${toolName}".`,
    });
  }

  const allowedRepoParam = params.find((p) => p.name === 'allowed_repo_ids');
  if (expectedParams.includes('allowed_repo_ids')) {
    if (!allowedRepoParam || allowedRepoParam.type !== 'array' || allowedRepoParam.itemType !== 'integer') {
      violations.push({
        ruleId: 'A-09',
        line: paramsLine,
        message: `Tool "${toolName}" parameter "allowed_repo_ids" must have type: array with integer items.`,
        remediation: 'Declare `allowed_repo_ids` as `type: array` with `items: { type: integer }`.',
      });
    }
  }

  if (statement.includes('--') || statement.includes('/*')) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `SQL comments are forbidden in fixed tool "${toolName}" statement.`,
      remediation: `Match the exact approved canonical SQL template in APPROVED_TOOLBOX_SQL_TEMPLATES.${toolName} without comments.`,
    });
    return;
  }

  const withoutTrailingSemi = statement.trim().replace(/;\s*$/, '');
  if (withoutTrailingSemi.includes(';')) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `Multi-statement SQL is forbidden in fixed tool "${toolName}" statement.`,
      remediation: `Match the exact approved canonical SQL template in APPROVED_TOOLBOX_SQL_TEMPLATES.${toolName}.`,
    });
    return;
  }

  const normalized = normalizeToolboxSqlStatement(statement);
  const canonical = APPROVED_TOOLBOX_SQL_TEMPLATES[toolName];
  if (normalized !== canonical) {
    violations.push({
      ruleId: 'A-09',
      line: statementLine,
      message: `Tool "${toolName}" SQL statement deviates from the approved canonical template in APPROVED_TOOLBOX_SQL_TEMPLATES.`,
      remediation: `Set "${toolName}" statement strictly to the approved canonical SQL template in APPROVED_TOOLBOX_SQL_TEMPLATES.${toolName}.`,
    });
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

      validateFixedToolStatement(
        toolName as ToolboxFixedSqlToolName,
        statement,
        statementLine,
        parsedParams,
        getNodeLine(paramsNode ?? pair.key, lineCounter),
        violations,
      );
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
