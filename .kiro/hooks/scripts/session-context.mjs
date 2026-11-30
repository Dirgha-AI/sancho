// SessionStart hook: Kiro forwards stdout to the agent, so each headless
// worker starts knowing its branch and uncommitted files without spending
// tool calls to find out.
import { execFileSync } from 'node:child_process';

const git = (args) => {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};

const status = git(['status', '--short']).split('\n').filter(Boolean);
const shown = status.slice(0, 15).join('; ');
const more = status.length > 15 ? ` (+${status.length - 15} more)` : '';

console.log([
  'Sancho session context (from .kiro/hooks/session-context):',
  `- Branch: ${git(['branch', '--show-current']) || 'unknown'}`,
  `- Last commit: ${git(['log', '-1', '--oneline']) || 'none'}`,
  `- Uncommitted files: ${shown ? shown + more : 'none'}`,
  '- Gates: npm run gates. Commit locally with the work-package ID prefix. Never push.',
].join('\n'));
