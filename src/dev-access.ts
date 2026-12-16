import type { Env } from './index';

const encoder = new TextEncoder();

async function sha256(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
}

export async function hasDevAccess(request: Request, env: Env): Promise<boolean> {
  const secret = env.CHAT_DEV_SECRET;
  if (!secret) {
    console.error('CHAT_DEV_SECRET is not set');
    return false;
  }
  const provided = request.headers.get('x-chat-dev-secret');
  if (provided === null) return false;

  const [expected, actual] = await Promise.all([sha256(secret), sha256(provided)]);
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= expected[i] ^ actual[i];
  return difference === 0;
}
