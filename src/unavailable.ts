export type UnavailableReason =
  'disabled' | 'region' | 'daily_limit' | 'visitor_limit' | 'rate_limit' | 'error';

interface Unavailable {
  status: number;
  message: { es: string; en: string };
}

const REASONS: Record<UnavailableReason, Unavailable> = {
  disabled: {
    status: 503,
    message: {
      es: 'El chat no está disponible en este momento. Puedes escribir al correo de contacto.',
      en: 'The chat is not available right now. You can write to the contact email.',
    },
  },
  region: {
    status: 451,
    message: {
      es: 'El chat no está disponible en tu región. Puedes escribir al correo de contacto.',
      en: 'The chat is not available in your region. You can write to the contact email.',
    },
  },
  daily_limit: {
    status: 429,
    message: {
      es: 'El chat alcanzó su límite por hoy. Vuelve más tarde o escribe al correo de contacto.',
      en: 'The chat has reached its limit for today. Come back later or write to the contact email.',
    },
  },
  visitor_limit: {
    status: 429,
    message: {
      es: 'Alcanzaste tu límite de preguntas por hoy. Puedes escribir al correo de contacto.',
      en: 'You have reached your question limit for today. You can write to the contact email.',
    },
  },
  rate_limit: {
    status: 429,
    message: {
      es: 'El chat está recibiendo muchas preguntas. Espera un momento o escribe al correo de contacto.',
      en: 'The chat is receiving too many questions. Wait a moment or write to the contact email.',
    },
  },
  error: {
    status: 503,
    message: {
      es: 'El chat no puede responder en este momento. Puedes escribir al correo de contacto.',
      en: 'The chat cannot answer right now. You can write to the contact email.',
    },
  },
};

export function unavailableResponse(reason: UnavailableReason): Response {
  const { status, message } = REASONS[reason];
  return Response.json(
    { error: 'unavailable', reason, message, contact: 'mailto:contact@jpsalazarg.com' },
    { status, headers: { 'cache-control': 'no-store' } },
  );
}
