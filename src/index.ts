import type { UsageCounter } from './usage-counter';

export { UsageCounter } from './usage-counter';

export interface Env {
  APP_VERSION: string;
  CHAT_ENABLED: string;
  GEMINI_API_KEY?: string;
  ALERT_EMAIL_TO?: string;
  USAGE: DurableObjectNamespace<UsageCounter>;
  EMAIL: SendEmail;
}

export default {
  fetch(request: Request, env: Env): Response {
    const { pathname } = new URL(request.url);

    if (pathname !== '/health') {
      return new Response('Not found', { status: 404 });
    }
    if (request.method !== 'GET') {
      return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET' } });
    }
    return Response.json({ status: 'ok', version: env.APP_VERSION || 'dev' });
  },
} satisfies ExportedHandler<Env>;
