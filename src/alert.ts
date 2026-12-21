import type { Env } from './index';
import { dailyLimit } from './usage-counter';

const SENDER = 'alertas@jpsalazarg.com';

export async function sendDailyLimitAlert(env: Env, day: string): Promise<void> {
  if (!env.ALERT_EMAIL_TO) {
    console.error('Daily limit reached, no alert sent: ALERT_EMAIL_TO is not set');
    return;
  }
  try {
    const { messageId } = await env.EMAIL.send({
      from: SENDER,
      to: env.ALERT_EMAIL_TO,
      subject: `jpsalazarg-bot: daily limit reached (${day})`,
      text: `The assistant reached its limit of ${dailyLimit(env)} requests for ${day} (Pacific time). New requests are rejected until the next day.`,
    });
    console.log('Daily limit alert sent', messageId);
  } catch (error) {
    // The error message may quote the destination address, so only its code is logged.
    const { code, name } = error as { code?: string; name?: string };
    console.error('Daily limit alert failed', code ?? name);
  }
}
