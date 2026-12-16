import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = resolve(import.meta.dirname, '../scripts/sync-knowledge.mjs');

const SOURCES = {
  es: {
    working: 'Trabajo en remoto desde Medellín, con horario que se cruza con el de EE. UU.',
    location: 'Medellín, Colombia · Remoto (UTC−5)',
    projects: '## Proyectos destacados',
    other: '## Educación',
  },
  en: {
    working: 'I work remotely from Medellín, overlapping with US business hours.',
    location: 'Medellín, Colombia · Remote (UTC−5)',
    projects: '## Selected projects',
    other: '## Education',
  },
} as const;

function markdown(lang: 'es' | 'en', { projects = true, note = true, working = true } = {}) {
  const source = SOURCES[lang];
  return [
    '# Juan Pablo Salazar — Engineer',
    '',
    ...(note ? ['> Generated note. Do not edit.', ''] : []),
    '## Contact',
    '',
    ...(working ? [`- ${source.working}`] : ['- Something else']),
    '- Email: contact@jpsalazarg.com',
    '',
    ...(projects ? [source.projects, '', '### Private card', '', '- **Stack:** Secret', ''] : []),
    source.other,
    '',
    '- Public degree',
    '',
  ].join('\n');
}

function profile(lang: 'es' | 'en') {
  const { working: workingStyle, location } = SOURCES[lang];
  return JSON.stringify({ person: { workingStyle, location } });
}

let root: string;

function git(repo: string, ...args: string[]) {
  execFileSync(
    'git',
    [
      '-C',
      repo,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.com',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { stdio: 'pipe' },
  );
}

function webRepo(options: Parameters<typeof markdown>[1] = {}) {
  const repo = join(root, 'web');
  rmSync(repo, { recursive: true, force: true });
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  for (const lang of ['es', 'en'] as const) {
    mkdirSync(join(repo, 'content', lang), { recursive: true });
    writeFileSync(join(repo, 'content', lang, 'knowledge-base.md'), markdown(lang, options));
    writeFileSync(join(repo, 'content', lang, 'profile.json'), profile(lang));
  }
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'content');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return repo;
}

function run(repo: string, ...flags: string[]) {
  const output = join(root, 'knowledge-base.json');
  const result = spawnSync('node', [SCRIPT, repo, '--out', output, ...flags], { encoding: 'utf8' });
  return { ...result, output };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sync-knowledge-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('knowledge:sync', () => {
  it('writes both languages without the note, the projects and the schedule line', () => {
    const result = run(webRepo());

    expect(result.status).toBe(0);
    const written = readFileSync(result.output, 'utf8');
    expect(JSON.parse(written)).toEqual({
      es: [
        '# Juan Pablo Salazar — Engineer',
        '',
        '## Contact',
        '',
        '- Medellín, Colombia · Remoto (UTC−5)',
        '- Email: contact@jpsalazarg.com',
        '',
        '## Educación',
        '',
        '- Public degree',
      ],
      en: [
        '# Juan Pablo Salazar — Engineer',
        '',
        '## Contact',
        '',
        '- Medellín, Colombia · Remote (UTC−5)',
        '- Email: contact@jpsalazarg.com',
        '',
        '## Education',
        '',
        '- Public degree',
      ],
    });
    expect(written).not.toMatch(/Private card|Secret|US business|EE\. UU\./);
    expect(written.endsWith('}\n')).toBe(true);
    expect(written).toBe(`${JSON.stringify(JSON.parse(written), null, 2)}\n`);
  });

  it('removes the projects section when it is the last one', () => {
    const repo = webRepo();
    const file = join(repo, 'content/en/knowledge-base.md');
    const lines = markdown('en').split('\n');
    const start = lines.indexOf('## Selected projects');
    const end = lines.indexOf('## Education');
    const reordered = [...lines.slice(0, start), ...lines.slice(end), ...lines.slice(start, end)];
    writeFileSync(file, reordered.join('\n'));
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'reorder');
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');

    const result = run(repo);

    expect(result.status).toBe(0);
    expect(readFileSync(result.output, 'utf8')).not.toContain('Private card');
  });

  it('reads origin/main and ignores uncommitted edits', () => {
    const repo = webRepo();
    writeFileSync(join(repo, 'content/es/knowledge-base.md'), 'changed after the commit');

    const result = run(repo);

    expect(result.status).toBe(0);
    expect(readFileSync(result.output, 'utf8')).toContain('Public degree');
  });

  it.each([
    ['the projects section', { projects: false }, 'projects section'],
    ['the generation note', { note: false }, 'generation note'],
    ['the working-style line', { working: false }, 'working-style line'],
  ])('fails when %s is missing', (_, options, message) => {
    const result = run(webRepo(options));

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`Expected exactly one ${message}`);
    expect(() => readFileSync(result.output)).toThrow();
  });

  it('fails when origin/main does not exist', () => {
    const repo = webRepo();
    git(repo, 'update-ref', '-d', 'refs/remotes/origin/main');

    const result = run(repo);

    expect(result.status).toBe(1);
    expect(() => readFileSync(result.output)).toThrow();
  });
});

describe('knowledge:check', () => {
  it('passes when the file matches', () => {
    const repo = webRepo();
    run(repo);

    const result = run(repo, '--check');

    expect(result.status).toBe(0);
  });

  it('fails when the file differs', () => {
    const repo = webRepo();
    run(repo);
    writeFileSync(join(root, 'knowledge-base.json'), '{"es":[],"en":[]}\n');

    const result = run(repo, '--check');

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('out of date');
  });

  it('fails when the source gained a line', () => {
    const repo = webRepo();
    run(repo);
    const file = join(repo, 'content/en/knowledge-base.md');
    writeFileSync(file, `${readFileSync(file, 'utf8')}- New line\n`);
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'more');
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');

    expect(run(repo, '--check').status).toBe(1);
  });
});
