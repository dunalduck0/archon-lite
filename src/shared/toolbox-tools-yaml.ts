import fs from 'node:fs';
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
  /\b(?:INSERT|UPDATE|DELETE|MERGE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE|COPY|SET|RESET|CALL|DO|EXECUTE|PREPARE|DEALLOCATE|VACUUM|ANALYZE|CLUSTER|REINDEX|LOCK)\b/i;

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
  lineCounter: LineCounter,
  violations: ToolboxToolsYamlViolation[],
): void {
  if (!node || typeof node !== 'object') {
    return;
  }
  if ('anchor' in node && typeof (node as { anchor?: unknown }).anchor === 'string') {
    violations.push({
      ruleId: 'A-09',
      line: getNodeLine(node, lineCounter),
      message: `YAML anchor "&${(node as { anchor: string }).anchor}" is forbidden in deploy/toolbox/tools.yaml.`,
      remediation:
        'Remove all YAML anchors, aliases, and merge keys from deploy/toolbox/tools.yaml; declare every source and tool explicitly.',
    });
  }
  if (YAML.isAlias(node)) {
    violations.push({
      ruleId: 'A-09',
      line: getNodeLine(node, lineCounter),
      message: `YAML alias "*${node.source}" is forbidden in deploy/toolbox/tools.yaml.`,
      remediation:
        'Remove all YAML aliases and anchors from deploy/toolbox/tools.yaml; declare every source and tool explicitly.',
    });
    return;
  }
  if (YAML.isScalar(node)) {
    if (typeof node.value === 'string' && PRIVILEGED_ROLE_REGEX.test(node.value)) {
      violations.push({
        ruleId: 'A-05',
        line: getNodeLine(node, lineCounter),
        message: `Privileged database role referenced in deploy/toolbox/tools.yaml ("${node.value}").`,
        remediation:
          'Never reference archon_app, archon_migrator, or archon_admin in deploy/toolbox/tools.yaml; bind strictly to ${TOOLBOX_PG_SEARCH_RO_USER} and ${TOOLBOX_PG_MEMORY_RW_USER}.',
      });
    }
    return;
  }
  if (YAML.isMap(node)) {
    const seenKeys = new Set<string>();
    for (const pair of node.items) {
      const keyStr = YAML.isScalar(pair.key) ? String(pair.key.value ?? '') : String(pair.key);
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
          message: `Duplicate YAML key "${keyStr}" in deploy/toolbox/tools.yaml.`,
          remediation: `Remove duplicate key "${keyStr}" from deploy/toolbox/tools.yaml.`,
        });
      }
      seenKeys.add(keyStr);
      scanYamlAstForForbiddenConstructs(pair.key, lineCounter, violations);
      scanYamlAstForForbiddenConstructs(pair.value, lineCounter, violations);
    }
    return;
  }
  if (YAML.isSeq(node)) {
    for (const item of node.items) {
      scanYamlAstForForbiddenConstructs(item, lineCounter, violations);
    }
  }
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
    const key = YAML.isScalar(pair.key) ? String(pair.key.value ?? '') : String(pair.key);
    if (!ALLOWED_PARAM_KEYS.has(key)) {
      violations.push({
        ruleId: 'A-09',
        line: getNodeLine(pair.key, lineCounter),
        message: `Unknown parameter key "${key}" on tool "${toolName}".`,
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
      message: `Tool "${toolName}" parameter "${name || '<unnamed>'}" has invalid type "${type}".`,
      remediation: `Set parameter type to one of: ${[...ALLOWED_PARAM_TYPES].join(', ')}.`,
    });
  }
  if (description.length === 0) {
    violations.push({
      ruleId: 'A-09',
      line: getNodeLine(paramNode, lineCounter),
      message: `Tool "${toolName}" parameter "${name || '<unnamed>'}" is missing a non-empty "description".`,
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
        message: `Array parameter "${name || '<unnamed>'}" on tool "${toolName}" is missing "items".`,
        remediation: 'Define an "items" mapping specifying the element type for array parameters.',
      });
    } else {
      const parsedItem = validateParameterMap(itemsNode, `${toolName}.${name}.items`, lineCounter, violations);
      itemType = parsedItem?.type;
    }
  } else if (itemsNode !== undefined) {
    violations.push({
      ruleId: 'A-09',
      line: getNodeLine(itemsNode, lineCounter),
      message: `Non-array parameter "${name || '<unnamed>'}" on tool "${toolName}" must not define "items".`,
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
        message: `pg_memory_rw tool "${toolName}" argument ${expectedPos} ("${rawArgs[i]}") must be positional placeholder $${expectedPos}.`,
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
    try {
      const st = fs.lstatSync(options.filePath);
      if (st.isSymbolicLink()) {
        violations.push({
          ruleId: 'A-09',
          line: 1,
          message: `Symlinked deploy/toolbox/tools.yaml ("${options.filePath}") is forbidden.`,
          remediation:
            'Replace symlinked tools.yaml with a regular, admin-owned, non-group/world-writable file.',
        });
        return { valid: false, violations };
      }
      if (!st.isFile()) {
        violations.push({
          ruleId: 'A-09',
          line: 1,
          message: `Toolbox tools file ("${options.filePath}") must be a regular file.`,
          remediation: 'Point TOOLBOX_TOOLS_FILE to a regular deploy/toolbox/tools.yaml file.',
        });
        return { valid: false, violations };
      }
    } catch {
      violations.push({
        ruleId: 'A-09',
        line: 1,
        message: `Unable to inspect toolbox tools file "${options.filePath}".`,
        remediation: 'Ensure deploy/toolbox/tools.yaml exists as a readable regular file.',
      });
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
    violations.push({
      ruleId: 'A-09',
      line: errLine,
      message: `YAML parse/policy error in deploy/toolbox/tools.yaml: ${err.message}`,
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

  scanYamlAstForForbiddenConstructs(doc.contents, lineCounter, violations);

  // Check top-level keys
  for (const pair of doc.contents.items) {
    const key = YAML.isScalar(pair.key) ? String(pair.key.value ?? '') : String(pair.key);
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
      violations.push({
        ruleId: 'A-09',
        line: getNodeLine(pair.key, lineCounter),
        message: `Unknown top-level key "${key}" in deploy/toolbox/tools.yaml.`,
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
          message: `Unexpected or disallowed source "${sourceName}" for mode "${mode}" in deploy/toolbox/tools.yaml.`,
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
          : String(sPair.key);
        if (!ALLOWED_SOURCE_KEYS.has(sKey)) {
          violations.push({
            ruleId: 'A-09',
            line: getNodeLine(sPair.key, lineCounter),
            message: `Unknown key "${sKey}" on source "${sourceName}".`,
            remediation: `Use only allowed source keys (${[...ALLOWED_SOURCE_KEYS].join(', ')}).`,
          });
        }
      }

      const kindVal = getScalarString(pair.value.get('kind', true));
      if (kindVal !== 'postgres') {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(pair.value.get('kind', true) ?? pair.key, lineCounter),
          message: `Source "${sourceName}" has invalid kind "${String(kindVal)}"; expected "postgres".`,
          remediation: `Set kind: postgres on source "${sourceName}".`,
        });
      }

      const hostVal = getScalarString(pair.value.get('host', true));
      if (hostVal !== '${TOOLBOX_PG_HOST}') {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(pair.value.get('host', true) ?? pair.key, lineCounter),
          message: `Source "${sourceName}" must bind host strictly to "\${TOOLBOX_PG_HOST}" (got "${String(hostVal)}").`,
          remediation: 'Set `host: ${TOOLBOX_PG_HOST}` so connection host is controlled by validated daemon config.',
        });
      }

      const portVal = getScalarString(pair.value.get('port', true));
      if (portVal !== '${TOOLBOX_PG_PORT}') {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(pair.value.get('port', true) ?? pair.key, lineCounter),
          message: `Source "${sourceName}" must bind port strictly to "\${TOOLBOX_PG_PORT}" (got "${String(portVal)}").`,
          remediation: 'Set `port: ${TOOLBOX_PG_PORT}`.',
        });
      }

      const dbVal = getScalarString(pair.value.get('database', true));
      if (dbVal !== '${TOOLBOX_PG_DATABASE}') {
        violations.push({
          ruleId: 'A-09',
          line: getNodeLine(pair.value.get('database', true) ?? pair.key, lineCounter),
          message: `Source "${sourceName}" must bind database strictly to "\${TOOLBOX_PG_DATABASE}" (got "${String(dbVal)}").`,
          remediation: 'Set `database: ${TOOLBOX_PG_DATABASE}`.',
        });
      }

      const userVal = getScalarString(pair.value.get('user', true));
      if (userVal !== spec.userEnv) {
        violations.push({
          ruleId: 'A-05',
          line: getNodeLine(pair.value.get('user', true) ?? pair.key, lineCounter),
          message: `Source "${sourceName}" must bind user strictly to "${spec.userEnv}" (got "${String(userVal)}").`,
          remediation: `Use env-var reference \`user: ${spec.userEnv}\`; never hardcode usernames or privileged roles.`,
        });
      }

      const passwordVal = getScalarString(pair.value.get('password', true));
      if (passwordVal !== spec.passwordEnv) {
        violations.push({
          ruleId: 'A-05',
          line: getNodeLine(pair.value.get('password', true) ?? pair.key, lineCounter),
          message: `Source "${sourceName}" must bind password strictly to "${spec.passwordEnv}" (no plaintext DB passwords).`,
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
            : String(qPair.key);
          if (!ALLOWED_QUERY_PARAM_KEYS.has(qKey)) {
            violations.push({
              ruleId: 'A-09',
              line: getNodeLine(qPair.key, lineCounter),
              message: `Unknown queryParams key "${qKey}" on source "${sourceName}".`,
              remediation: 'Allow only `sslmode` and `sslrootcert` under `queryParams`.',
            });
          }
        }
        const sslmodeVal = getScalarString(queryParamsNode.get('sslmode', true));
        if (sslmodeVal !== '${TOOLBOX_PG_SSLMODE}') {
          violations.push({
            ruleId: 'A-05',
            line: getNodeLine(queryParamsNode.get('sslmode', true) ?? queryParamsNode, lineCounter),
            message: `Source "${sourceName}" queryParams.sslmode must be "\${TOOLBOX_PG_SSLMODE}" (got "${String(sslmodeVal)}").`,
            remediation: 'Set `sslmode: ${TOOLBOX_PG_SSLMODE}` so mandatory verify-full TLS cannot be bypassed.',
          });
        }
        const sslrootcertNode = queryParamsNode.get('sslrootcert', true);
        const sslrootcertVal = getScalarString(sslrootcertNode);
        if (sslrootcertVal !== '${TOOLBOX_PG_SSLROOTCERT}') {
          violations.push({
            ruleId: 'A-05',
            line: getNodeLine(sslrootcertNode ?? queryParamsNode, lineCounter),
            message: `Source "${sourceName}" queryParams.sslrootcert must be "\${TOOLBOX_PG_SSLROOTCERT}" (got "${String(sslrootcertVal)}").`,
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
          message: `Unexpected or disallowed tool "${toolName}" in deploy/toolbox/tools.yaml (mode: ${mode}).`,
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
              message: `Unknown or forbidden key "${tKey}" on tool "query_readonly_views".`,
              remediation: 'Use only `kind: postgres-execute-sql`, `source: pg_search_ro`, and `description`.',
            });
          }
        }
        if (kindVal !== 'postgres-execute-sql') {
          violations.push({
            ruleId: 'A-09',
            line: getNodeLine(pair.value.get('kind', true) ?? pair.key, lineCounter),
            message: `Tool "query_readonly_views" must use kind "postgres-execute-sql" (got "${String(kindVal)}").`,
            remediation: 'Set `kind: postgres-execute-sql` on `query_readonly_views` bound to `pg_search_ro`.',
          });
        }
        if (sourceVal !== 'pg_search_ro') {
          violations.push({
            ruleId: 'A-09',
            line: getNodeLine(pair.value.get('source', true) ?? pair.key, lineCounter),
            message: `Tool "query_readonly_views" (postgres-execute-sql) MUST bind strictly to "pg_search_ro" (got "${String(sourceVal)}").`,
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
            message: `Unknown key "${tKey}" on tool "${toolName}".`,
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
          message: `Unknown or forbidden tool kind "${String(kindVal)}" on tool "${toolName}".`,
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
          message: `Tool "${toolName}" must bind to source "${expectedSource}" (got "${String(sourceVal)}").`,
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
                message: `Duplicate parameter "${parsed.name}" on tool "${toolName}".`,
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
        const trimmedStmt = statement.replace(/;\s*$/, '');
        if (trimmedStmt.includes(';')) {
          violations.push({
            ruleId: 'A-09',
            line: statementLine,
            message: `Multi-statement SQL is forbidden on pg_search_ro tool "${toolName}".`,
            remediation: `Use a single parameterized SELECT statement on "${toolName}".`,
          });
        }
        if (
          !/^(?:SELECT|WITH)\b/i.test(trimmedStmt) ||
          FORBIDDEN_RO_SQL_KEYWORDS_REGEX.test(trimmedStmt)
        ) {
          violations.push({
            ruleId: 'A-09',
            line: statementLine,
            message: `pg_search_ro tool "${toolName}" statement must be a read-only SELECT/WITH query.`,
            remediation: `Remove write/DDL/session statements from "${toolName}".`,
          });
        }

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
          const positionalIndex = allowedRepoIdx + 1;
          const posRegex = new RegExp(`\\$${positionalIndex}(?!\\d)`);
          if (!posRegex.test(statement)) {
            violations.push({
              ruleId: 'A-09',
              line: statementLine,
              message: `pg_search_ro tool "${toolName}" statement does not bind positional parameter $${positionalIndex} (allowed_repo_ids).`,
              remediation: `Filter rows in "${toolName}" using positional placeholder $${positionalIndex} (allowed_repo_ids).`,
            });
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
        const tsName = YAML.isScalar(tsPair.key)
          ? String(tsPair.key.value ?? '')
          : String(tsPair.key);
        if (!YAML.isSeq(tsPair.value)) {
          violations.push({
            ruleId: 'A-09',
            line: getNodeLine(tsPair.value ?? tsPair.key, lineCounter),
            message: `Toolset "${tsName}" must be a YAML sequence of tool names.`,
            remediation: `List valid tool names under toolset "${tsName}".`,
          });
          continue;
        }
        for (const item of tsPair.value.items) {
          const refTool = getScalarString(item);
          if (!refTool || !expectedToolSet.has(refTool)) {
            violations.push({
              ruleId: 'A-09',
              line: getNodeLine(item, lineCounter),
              message: `Toolset "${tsName}" references unknown or out-of-scope tool "${String(refTool)}".`,
              remediation: `Reference only allowlisted tools for mode "${mode}" inside toolset "${tsName}".`,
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

  return serialized;
}
