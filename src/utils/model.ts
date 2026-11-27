import { KNOWN_MODELS } from '../config/schema.js';

/** Human-friendly name for a model id, used in the UI. */
export function modelDisplayName(id: string): string {
  if (id === 'openai/gpt-oss-120b') return 'Fable 5.2';
  const known = KNOWN_MODELS.find((model) => model.id === id);
  return known ? known.label : id;
}
