import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const LOCALES = ['es', 'en'];
const PROJECTS_HEADING = { es: '## Proyectos destacados', en: '## Selected projects' };
const DEFAULT_OUTPUT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../src/knowledge-base.json',
);

function gitShow(repo, path) {
  return execFileSync('git', ['-C', repo, 'show', `origin/main:${path}`], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
}

function removeOnce(lines, matches, what) {
  const index = lines.findIndex(matches);
  if (index === -1 || lines.findLastIndex(matches) !== index) {
    throw new Error(`Expected exactly one ${what} in the knowledge base`);
  }
  return index;
}

export function filterKnowledgeBase(markdown, profile, locale) {
  const lines = markdown.replace(/\n$/, '').split('\n');

  const note = removeOnce(lines, (line) => line.startsWith('> '), 'generation note');
  lines.splice(note, lines[note + 1] === '' ? 2 : 1);

  const start = removeOnce(lines, (line) => line === PROJECTS_HEADING[locale], 'projects section');
  let end = lines.findIndex((line, i) => i > start && line.startsWith('## '));
  if (end === -1) end = lines.length;
  lines.splice(start, end - start);

  const { location, workingStyle } = profile.person;
  if (!location || !workingStyle)
    throw new Error('person.location and person.workingStyle are required');
  const working = removeOnce(lines, (line) => line === `- ${workingStyle}`, 'working-style line');
  lines[working] = `- ${location}`;

  while (lines.at(-1) === '') lines.pop();
  return lines;
}

export function buildKnowledgeBase(repo) {
  const result = {};
  for (const locale of LOCALES) {
    const markdown = gitShow(repo, `content/${locale}/knowledge-base.md`);
    const profile = JSON.parse(gitShow(repo, `content/${locale}/profile.json`));
    result[locale] = filterKnowledgeBase(markdown, profile, locale);
  }
  return `${JSON.stringify(result, null, 2)}\n`;
}

function parseArguments(argv) {
  const options = { check: false, repo: '../jpsalazarg-web', output: DEFAULT_OUTPUT };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--check') options.check = true;
    else if (argv[i] === '--out') options.output = resolve(argv[++i] ?? '');
    else positional.push(argv[i]);
  }
  if (positional[0]) options.repo = positional[0];
  return options;
}

function main() {
  const { check, repo, output } = parseArguments(process.argv.slice(2));
  const expected = buildKnowledgeBase(repo);
  if (check) {
    if (readFileSync(output, 'utf8') !== expected) {
      console.error('src/knowledge-base.json is out of date. Run npm run knowledge:sync.');
      process.exit(1);
    }
    console.log('src/knowledge-base.json is up to date.');
    return;
  }
  writeFileSync(output, expected);
  console.log(`Wrote ${output}`);
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
