// What the user finally reads = the model's answer + notices added BY CODE.
// Rule of thumb: never ask the model to do what code can do reliably. A
// "these are sample data" warning depends on one boolean in a tool result,
// so code adds it every time instead of hoping the model remembers.
//
// Used by the chat AND the agent evals: evals must grade exactly what the
// user sees, not the raw model text.
import type { ModelMessage } from 'ai';

// User-facing, so in Spanish (code and comments stay in English).
export const SAMPLE_DATA_NOTICE =
  '⚠ Datos de muestra: estas promociones son FICTICIAS (datos de prueba del curso), no son ofertas reales.';

// True if any tool result in these messages says it came from sample data.
export function usedSampleData(messages: readonly ModelMessage[]): boolean {
  return messages.some((m) =>
    m.role === 'tool'
    && m.content.some((part) =>
      part.type === 'tool-result'
      && part.output.type === 'json'
      && typeof part.output.value === 'object'
      && part.output.value !== null
      && (part.output.value as Record<string, unknown>).isSampleData === true));
}

// `messages`: what THIS turn added (the agent loop's result.messages), so the
// notice shows on answers that actually used sample data, not on a greeting
// that comes after one.
export function finalizeAnswer(text: string, messages: readonly ModelMessage[]): string {
  return usedSampleData(messages) ? `${text}\n\n${SAMPLE_DATA_NOTICE}` : text;
}
