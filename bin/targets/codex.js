import fs from 'node:fs';
import path from 'node:path';
import { collectManaged, readText } from './shared.js';
import { syncTarget } from '../sync.js';

const RULES_FILE = 'AGENTS.md';
const RULES_START = '<!-- ai-standards:codex:start -->';
const RULES_END = '<!-- ai-standards:codex:end -->';
const RULES_BLOCK = new RegExp(`^${RULES_START}\\r?\\n[\\s\\S]*?^${RULES_END}(?:\\r?\\n|$)`, 'm');

function ruleBlock(text, file) {
  const starts = text.split('<!-- ai-standards:codex:start').length - 1;
  const ends = text.split('<!-- ai-standards:codex:end').length - 1;
  if (starts === 0 && ends === 0) return null;
  const bom = text.startsWith('\uFEFF') ? 1 : 0;
  const block = text.slice(bom).match(RULES_BLOCK);
  if (starts !== 1 || ends !== 1 || !block) {
    throw new Error(`Invalid Codex rules markers in ${file}. Restore one start and one end marker on separate lines.`);
  }
  block.index += bom;
  return block;
}

export function composeRules({ core, adapter }) {
  return `${RULES_START}\n${core}\n\n${adapter}\n${RULES_END}\n`;
}

function managed(src) {
  const core = readText(src, 'AGENTS.md');
  const adapter = readText(src, 'targets/codex/adapter.md');
  if (core === null || adapter === null) return null;
  const result = collectManaged(src);
  result.files.set(RULES_FILE, Buffer.from(composeRules({ core, adapter })));
  return { ...result, rules: RULES_FILE };
}

const projectDiskPath = (rel) => rel.startsWith('skills/')
  ? `.agents/${rel}`
  : rel;
const globalDiskPath = (rel) => rel === RULES_FILE
  ? '.codex/AGENTS.md'
  : projectDiskPath(rel);

const identity = (rel) => rel;
const target = {
  name: 'codex',
  describe: 'OpenAI Codex: AGENTS.md and .agents/skills/ (global: ~/.codex/AGENTS.md and ~/.agents/skills/)',
  layouts: {
    project: { rootDir: '.', diskPath: projectDiskPath, rulesOnly: true },
    global: { rootDir: '.', diskPath: globalDiskPath }
  },
  managed,
  ruleBlock,
  async install(ctx) {
    const layout = target.layouts[ctx.global ? 'global' : 'project'];
    const file = path.join(ctx.targetDir, layout.diskPath(RULES_FILE));
    if (fs.existsSync(file)) ruleBlock(fs.readFileSync(file, 'utf8'), file);
    if (!ctx.global) {
      const project = { rootDir: '.agents', diskPath: identity, skillsOnly: true, sharedProjectSkills: true };
      await syncTarget({ ...target, layouts: { project } }, ctx);
    }
    await syncTarget(target, ctx);
  }
};

export default target;
