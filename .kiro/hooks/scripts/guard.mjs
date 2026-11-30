// PreToolUse guard for Sancho agents. Exit 2 blocks the tool call and
// Kiro shows stderr to the agent. Permissions already deny these commands when
// they start a command line; this hook also catches them inside chains such as
// `npm test; gh repo create`.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';

const raw = readFileSync(0, 'utf8').replace(/^\uFEFF/, '');
let event = null;
try { event = JSON.parse(raw); } catch { /* scan raw text below */ }

const SHELL_KEYS = new Set(['command', 'cmd', 'script']);
const TEXT_KEYS = new Set(['text', 'content', 'contents', 'file_text', 'new_str', 'newStr']);
const PATH_KEYS = new Set(['path', 'file_path', 'filePath', 'target_file']);
const INPUT_KEYS = ['tool_input', 'toolInput', 'input', 'arguments', 'args', 'parameters', 'params'];

const found = { shell: [], text: [], path: [] };
function walk(value, key) {
  if (typeof value === 'string') {
    if (SHELL_KEYS.has(key)) found.shell.push(value);
    else if (TEXT_KEYS.has(key)) found.text.push(value);
    else if (PATH_KEYS.has(key)) found.path.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) walk(item, key);
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) walk(v, k);
  }
}
if (event) {
  const inputKey = INPUT_KEYS.find((k) => event[k] && typeof event[k] === 'object');
  walk(inputKey ? event[inputKey] : event, '');
} else {
  found.shell.push(raw);
}

const SHELL_DENY = [
  [/\bgit\s+push\s+(?!local\b)/i, 'git push is allowed ONLY to the private local Gitea remote (`git push local ...`), never to GitHub/origin.'],
  [/\bgit\s+remote\s+(add|set-url)\b/i, 'Adding git remotes is forbidden.'],
  [/\bgh\s+(repo|pr|release|gist)\b/i, 'GitHub CLI publishing commands are forbidden.'],
  [/\bnpm\s+(publish|login|adduser|token)\b/i, 'npm publish and npm login are forbidden.'],
  [/\bgit\s+reset\s+--hard\b|\bgit\s+clean\s+-\w*f/i, 'Destructive git commands are forbidden.'],
  [/\b(kiro-cli|kirocrew|opencode)\b/i, 'Workers must not start other agents. Ask the orchestrator.'],
  [/\brm\s+-\w*r\w*f|\bRemove-Item\b[^\n]*-Recurse/i, 'Recursive deletes are forbidden. Use git rm for tracked files.'],
];
const SECRET = /\b(sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const PHI_URL = /\bwa\.me\/|api\.whatsapp\.com\/send|whatsapp:\/\/send/i;
const SOURCE_PATH = /(^|[\\/])(apps|packages)[\\/]/;

let reason = null;
for (const cmd of found.shell) {
  const hit = SHELL_DENY.find(([re]) => re.test(cmd));
  if (hit) { reason = hit[1]; break; }
}
if (!reason && found.text.some((t) => SECRET.test(t))) {
  reason = 'The content looks like a secret or API key. Keys come only from environment variables.';
}
if (!reason && found.path.some((p) => SOURCE_PATH.test(p)) && found.text.some((t) => PHI_URL.test(t))) {
  reason = 'WhatsApp share URLs put health data in a URL. Use navigator.share or copy-to-clipboard (product-safety.md).';
}

if (reason) {
  try {
    mkdirSync('orchestration/logs', { recursive: true });
    const tool = event?.tool_name ?? event?.toolName ?? 'unknown-tool';
    appendFileSync('orchestration/logs/guard.log', `${new Date().toISOString()}\t${tool}\t${reason}\n`);
  } catch { /* logging must never unblock the call */ }
  process.stderr.write(`Blocked by .kiro/hooks/guard: ${reason}\n`);
  process.exit(2);
}
process.exit(0);
