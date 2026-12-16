import { answerQuestion, type Lang } from './answer';
import { hasDevAccess } from './dev-access';
import { withGemini } from './guard';
import type { Env } from './index';

const MAX_BODY_BYTES = 4096;
const MAX_QUESTION_LENGTH = 500;

const noStore = { 'cache-control': 'no-store' };

function reject(error: string, status: number): Response {
  return Response.json({ error }, { status, headers: noStore });
}

async function readBody(request: Request): Promise<string | 'too_large'> {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return 'too_large';
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
}

function parseChat(text: string): { question: string; lang: Lang } | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return undefined;
  const { question, lang, ...rest } = data as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || typeof question !== 'string') return undefined;
  if (lang !== 'es' && lang !== 'en') return undefined;
  const trimmed = question.trim();
  const length = Array.from(trimmed).length;
  if (length < 1 || length > MAX_QUESTION_LENGTH) return undefined;
  return { question: trimmed, lang };
}

export async function handleChat(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
  }
  if (!(await hasDevAccess(request, env))) return reject('unauthorized', 401);

  let text: string | 'too_large';
  try {
    text = await readBody(request);
  } catch {
    return reject('invalid_request', 400);
  }
  if (text === 'too_large') return reject('payload_too_large', 413);

  const input = parseChat(text);
  if (!input) return reject('invalid_request', 400);

  return withGemini(request, env, ctx, (gemini) =>
    answerQuestion(gemini, input.question, input.lang),
  );
}
