const ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent';

export interface GeminiClient {
  generateContent(body: unknown): Promise<Response>;
}

export function createGeminiClient(apiKey: string, fetcher: typeof fetch = fetch): GeminiClient {
  return {
    generateContent: (body) =>
      fetcher(ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      }),
  };
}
