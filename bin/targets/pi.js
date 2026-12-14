import { collectManaged } from './shared.js';
import { syncTarget } from '../sync.js';

const identity = (rel) => rel;

// Skills only: Pi loads skills from .pi/skills/ (project) and ~/.pi/agent/skills/ (global).
// Rules need an owner decision (Pi reads AGENTS.md in the project root and ~/.pi/agent/, both shared files), so none are written.
const target = {
  name: 'pi',
  describe: 'Pi: skills in .pi/skills/ (global: ~/.pi/agent/skills/); no rules file yet',
  layouts: {
    project: { rootDir: '.pi', diskPath: identity, skillsOnly: true },
    global: { rootDir: '.pi/agent', diskPath: identity, skillsOnly: true }
  },
  managed: (src) => collectManaged(src),
  install: (ctx) => syncTarget(target, ctx)
};

export default target;
