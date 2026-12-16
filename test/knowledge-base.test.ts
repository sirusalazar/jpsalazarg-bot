import { describe, expect, it } from 'vitest';
import knowledgeBase from '../src/knowledge-base.json';

const LANGS = ['es', 'en'] as const;
const PROJECT_HEADINGS = { es: '## Proyectos destacados', en: '## Selected projects' };
const PROJECT_TITLES = {
  es: [
    'Motor de puntuación de madurez',
    'Aplicaciones bancarias de call center',
    'Visor de imágenes',
  ],
  en: [
    'Project-maturity scoring engine',
    'Call-center banking apps',
    'Radiotherapy diagnostic-image',
  ],
};
const PROJECT_FIELDS = {
  es: ['**Contexto:**', '**Rol:**', '**Stack:**', '**Resultado:**'],
  en: ['**Context:**', '**Role:**', '**Stack:**', '**Result:**'],
};
const SCHEDULE_OVERLAP = /se cruza|overlapping with US|business hours/i;

const sections = (lines: string[]) => lines.filter((line) => line.startsWith('## '));

describe('knowledge base', () => {
  it('has exactly the es and en languages', () => {
    expect(Object.keys(knowledgeBase).sort()).toEqual(['en', 'es']);
  });

  it('has the same number of sections in both languages', () => {
    expect(sections(knowledgeBase.es)).toHaveLength(sections(knowledgeBase.en).length);
    expect(sections(knowledgeBase.es).length).toBeGreaterThan(5);
  });

  it.each(LANGS)('has one title and a non-empty %s base', (lang) => {
    const lines = knowledgeBase[lang];

    expect(lines[0]).toMatch(/^# /);
    expect(lines.filter((line) => line.startsWith('# '))).toHaveLength(1);
    expect(lines.filter((line) => line.trim()).length).toBeGreaterThan(40);
  });

  it.each(LANGS)('leaves out the projects section in %s', (lang) => {
    const text = knowledgeBase[lang].join('\n');

    expect(knowledgeBase[lang]).not.toContain(PROJECT_HEADINGS[lang]);
    for (const title of PROJECT_TITLES[lang]) expect(text).not.toContain(title);
    for (const field of PROJECT_FIELDS[lang]) expect(text).not.toContain(field);
  });

  it.each(LANGS)('leaves out the generation note and the US schedule match in %s', (lang) => {
    const lines = knowledgeBase[lang];

    expect(lines.some((line) => line.startsWith('> '))).toBe(false);
    expect(lines.some((line) => SCHEDULE_OVERLAP.test(line))).toBe(false);
    expect(lines.join('\n')).not.toMatch(/content\/(es|en)\/|No editar a mano|Do not edit by hand/);
  });

  it.each(LANGS)('has no placeholder in %s', (lang) => {
    expect(knowledgeBase[lang].join('\n')).not.toContain('[PENDIENTE');
  });

  it.each(LANGS)('opens the contact section with the location in %s', (lang) => {
    const lines = knowledgeBase[lang];
    const [, contact] = lines
      .map((line, i) => (line.startsWith('## ') ? i : -1))
      .filter((i) => i >= 0);
    const location = `- Medellín, Colombia · ${lang === 'es' ? 'Remoto' : 'Remote'} (UTC−5)`;

    expect(lines[contact + 2]).toBe(location);
  });

  it.each(LANGS)('has contact@jpsalazarg.com as the only email in %s', (lang) => {
    const emails = knowledgeBase[lang].join('\n').match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g);

    expect(new Set(emails)).toEqual(new Set(['contact@jpsalazarg.com']));
  });

  it.each(LANGS)('has no line with a trailing newline or tab in %s', (lang) => {
    expect(knowledgeBase[lang].every((line) => !/[\n\r\t]/.test(line))).toBe(true);
  });
});
