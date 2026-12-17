import { handleChat } from './chat';
import type { UsageCounter } from './usage-counter';

export { UsageCounter } from './usage-counter';

export interface Env {
  APP_VERSION: string;
  CHAT_ENABLED: string;
  GEMINI_API_KEY?: string;
  CHAT_DEV_SECRET?: string;
  ALERT_EMAIL_TO?: string;
  DAILY_LIMIT_OVERRIDE?: string;
  USAGE: DurableObjectNamespace<UsageCounter>;
  EMAIL: SendEmail;
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === '/chat') return handleChat(request, env, ctx);

    if (pathname !== '/health') {
      return new Response('Not found', { status: 404 });
    }
    if (request.method !== 'GET') {
      return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET' } });
    }
    return Response.json({ status: 'ok', version: env.APP_VERSION || 'dev' });
  },
} satisfies ExportedHandler<Env>;
