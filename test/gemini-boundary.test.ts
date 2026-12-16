import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { createGeminiClient } from '../src/gemini';

const SRC = resolve(import.meta.dirname, '../src');
const GEMINI = join(SRC, 'gemini.ts');

function valueSpecifiers(code: string): (string | null)[] {
  const found: (string | null)[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) {
      found.push((node.moduleSpecifier as ts.StringLiteral).text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly) {
      found.push((node.moduleSpecifier as ts.StringLiteral).text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [argument] = node.arguments;
      found.push(ts.isStringLiteralLike(argument) ? argument.text : null);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('file.ts', code, ts.ScriptTarget.Latest, true));
  return found;
}

function reachesGemini(file: string, code: string): boolean {
  return valueSpecifiers(code).some((specifier) => {
    if (specifier === null) return true;
    if (!specifier.startsWith('.')) return false;
    const target = resolve(dirname(file), specifier.replace(/\.js$/, '.ts'));
    return [target, `${target}.ts`].includes(GEMINI);
  });
}

describe('Gemini boundary', () => {
  it('is imported as a value only by the guard', () => {
    const importers = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.ts'))
      .map((name) => join(SRC, name))
      .filter((file) => reachesGemini(file, readFileSync(file, 'utf8')))
      .map((file) => relative(SRC, file));

    expect(importers).toEqual(['guard.ts']);
  });

  it.each([
    "import { createGeminiClient } from '../src/gemini';",
    "import { createGeminiClient } from './gemini.ts';",
    "import * as gemini from './gemini.js';",
    "export * from './gemini';",
    "const gemini = await import('./gemini');",
    'const gemini = await import(path);',
  ])('detects %s', (code) => {
    expect(reachesGemini(join(SRC, 'other.ts'), code)).toBe(true);
  });

  it.each([
    "import type { GeminiClient } from './gemini';",
    "export type { GeminiClient } from './gemini';",
    "import { pacificDay } from './pacific-day';",
  ])('allows %s', (code) => {
    expect(reachesGemini(join(SRC, 'other.ts'), code)).toBe(false);
  });
});

describe('createGeminiClient', () => {
  it('posts to the model with the key in a header and never in the URL', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'));

    await createGeminiClient('test-key', fetcher).generateContent({ contents: [] });

    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': 'test-key' },
        body: '{"contents":[]}',
        signal: expect.any(AbortSignal),
      },
    );
  });
});
