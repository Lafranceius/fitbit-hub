// The AI coach. Arithmetic is done elsewhere for free; the model only gets a short text summary.
// Every call is logged with its cost and refused once the monthly budget is used up.
import { ROLE } from './role.js';
import { createHash } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { CATALOG } from '../public/js/strength.js';
import type { Config } from './config.js';
import type { DB } from './db.js';
import { limitRoutine, parseRoutine, type Routine } from './train.js';

// USD per million tokens. An unknown model is counted at the highest price, so the budget holds.
const PRICES: Record<string, [number, number]> = { 'claude-haiku-5-5': [0.1, 0.5], 'claude-sonnet-5-6': [2, 10], 'claude-opus-5-6': [4, 20] };
const HISTORY = 6;

const SYSTEM = `${ROLE}

You get a summary of their data with each question.
- They read this on a phone, often between sets. Keep it under 120 words unless asked for more. No headings and no tables.`;

const PLAN_SYSTEM = `You write one gym or jump session for one person, from a summary of their training and their request.
Only use exercise ids from this list (id: name, group, unit of lo/hi):
${CATALOG.map((c) => `${c.id}: ${c.name}, ${c.group}, ${c.kind === 'time' ? 'seconds' : 'reps'}`).join('\n')}
Order: jumps and power first, then heavy lifts, then smaller exercises, then core. Usually 4 to 7 exercises. Respect injuries, equipment and time in the request. "note" is one short sentence on the point of the session.`;

const PLAN_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['name', 'note', 'items'],
  properties: {
    name: { type: 'string' }, note: { type: 'string' },
    items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'sets', 'lo', 'hi'], properties: { id: { type: 'string' }, sets: { type: 'integer' }, lo: { type: 'integer' }, hi: { type: 'integer' } } } },
  },
};

export class AiError extends Error { constructor(public status: 402 | 429 | 502 | 503, message: string) { super(message); } }
export type ProviderId = 'builtin' | 'openai' | 'local';
interface Ask { system: string[]; messages: { role: 'user' | 'assistant'; content: string }[]; max: number; schema?: object }
interface Answer { text: string; stop: 'ok' | 'refused' | 'cut'; input: number; output: number; read: number; write: number }
interface Provider { id: ProviderId; name: string; model: string; price: [number, number]; run: (q: Ask) => Promise<Answer> }
export type Messages = Pick<Anthropic['messages'], 'create'>;

const claude = (api: Messages, model: string) => async (q: Ask): Promise<Answer> => {
  let r: Anthropic.Message;
  try {
    r = await api.create({
      model, max_tokens: q.max, messages: q.messages,
      output_config: { effort: 'low', ...(q.schema ? { format: { type: 'json_schema' as const, schema: q.schema as Record<string, unknown> } } : {}) },
      system: q.system.map((text, i) => ({ type: 'text' as const, text, ...(i === q.system.length - 1 ? { cache_control: { type: 'ephemeral' as const } } : {}) })),
    });
  } catch (e) {
    console.error('ai:', (e as Error).message);
    if (e instanceof Anthropic.AuthenticationError) throw new AiError(502, 'Anthropic refused the API key.');
    if (e instanceof Anthropic.RateLimitError) throw new AiError(429, 'Too many questions at once. Try again in a minute.');
    if (e instanceof Anthropic.BadRequestError && /credit balance/i.test(e.message)) throw new AiError(502, 'The Anthropic account has no credits left.');
    throw new AiError(502, 'The AI did not answer. Try again.');
  }
  const u = r.usage;
  return {
    text: r.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('').trim(),
    stop: r.stop_reason === 'end_turn' ? 'ok' : r.stop_reason === 'refusal' ? 'refused' : 'cut',
    input: u.input_tokens, output: u.output_tokens, read: u.cache_read_input_tokens ?? 0, write: u.cache_creation_input_tokens ?? 0,
  };
};

/** OpenAI, and local servers that copy its chat format (Ollama, LM Studio, llama.cpp). */
const openAiStyle = (base: string, model: string, key: string) => async (q: Ask): Promise<Answer> => {
  let res: Response;
  try {
    res = await fetch(`${base}/chat/completions`, {
      method: 'POST', signal: AbortSignal.timeout(90_000),
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({
        model, [key ? 'max_completion_tokens' : 'max_tokens']: q.max,
        messages: [{ role: 'system', content: q.system.join('\n\n') }, ...q.messages],
        ...(q.schema ? { response_format: { type: 'json_schema', json_schema: { name: 'session', strict: true, schema: q.schema } } } : {}),
      }),
    });
  } catch (e) {
    console.error('ai:', (e as Error).message);
    throw new AiError(502, (e as Error).name === 'TimeoutError' ? 'The AI took too long. Try a smaller model.' : 'Could not reach the AI. Is it running?');
  }
  if (!res.ok) {
    console.error('ai:', res.status, (await res.text().catch(() => '')).slice(0, 300));
    if (res.status === 401) throw new AiError(502, 'The AI refused the API key.');
    if (res.status === 429) throw new AiError(429, 'Too many questions, or no credits left. Try again later.');
    if (res.status === 404) throw new AiError(502, `The AI does not have the model "${model}".`);
    throw new AiError(502, 'The AI did not answer. Try again.');
  }
  const b = (await res.json().catch(() => null)) as { choices?: { finish_reason?: string; message?: { content?: string | null; refusal?: string | null } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } } | null;
  const c = b?.choices?.[0];
  return {
    text: (c?.message?.content ?? '').replace(/^\s*<think>[\s\S]*?<\/think>/, '').trim(),
    stop: c?.message?.refusal || c?.finish_reason === 'content_filter' ? 'refused' : c?.finish_reason === 'length' ? 'cut' : 'ok',
    input: b?.usage?.prompt_tokens ?? 0, output: b?.usage?.completion_tokens ?? 0, read: 0, write: 0,
  };
};

export class Coach {
  private list: Provider[] = [];
  constructor(private cfg: Config, private db: DB, mock?: Messages) {
    const api = mock ?? (cfg.anthropicApiKey ? new Anthropic({ apiKey: cfg.anthropicApiKey, timeout: 60_000, maxRetries: 1 }).messages : null);
    if (api) this.list.push({ id: 'builtin', name: 'Claude', model: cfg.aiModel, price: PRICES[cfg.aiModel] ?? [10, 50], run: claude(api, cfg.aiModel) });
    const { openai, localAi } = cfg;
    if (openai.key && openai.model) this.list.push({ id: 'openai', name: 'OpenAI', model: openai.model, price: openai.price, run: openAiStyle('https://api.openai.com/v1', openai.model, openai.key) });
    if (localAi.url && localAi.model) this.list.push({ id: 'local', name: 'Local model', model: localAi.model, price: [0, 0], run: openAiStyle(localAi.url, localAi.model, '') });
  }

  /** The chosen AI, or the first one that is set up. */
  private pick(id?: string) { return this.list.find((p) => p.id === id) ?? this.list[0]; }

  status(id?: string) {
    const p = this.pick(id);
    const d = new Date();
    const since = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    const u = this.db.prepare('SELECT COUNT(*) AS calls, COALESCE(SUM(usd), 0) AS usd FROM ai_usage WHERE at >= ?').get(since) as { calls: number; usd: number };
    return { ready: Boolean(p), provider: p?.id ?? null, model: p?.model ?? this.cfg.aiModel, free: p ? p.price[1] === 0 : false, providers: this.list.map((x) => ({ id: x.id, name: x.name, model: x.model })), calls: u.calls, usd: u.usd, budgetUsd: this.cfg.aiMonthlyBudgetUsd };
  }

  messages(limit = 40) {
    return (this.db.prepare('SELECT id, role, text, at FROM ai_messages ORDER BY id DESC LIMIT ?').all(limit) as { id: number; role: 'user' | 'assistant'; text: string; at: number }[]).reverse();
  }
  clear() { this.db.exec('DELETE FROM ai_messages'); }

  private async call(p: Provider | undefined, kind: string, q: Ask): Promise<string> {
    if (!p) throw new AiError(503, 'No AI is set up on the server yet.');
    const s = this.status();
    if (p.price[1] > 0 && s.usd >= s.budgetUsd) throw new AiError(402, `The AI budget for this month ($${s.budgetUsd}) is used up.`);
    const r = await p.run(q);
    const [pi, po] = p.price;
    this.db.prepare('INSERT INTO ai_usage (at, model, kind, input, output, cache_read, cache_write, usd) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(Date.now(), p.model, kind, r.input, r.output, r.read, r.write, (r.input * pi + r.write * pi * 1.25 + r.read * pi * 0.1 + r.output * po) / 1e6);
    if (r.stop === 'refused') throw new AiError(502, 'The AI would not answer that. Try asking another way.');
    if (r.stop === 'cut') throw new AiError(502, 'The answer was cut off. Try a shorter question.');
    if (!r.text) throw new AiError(502, 'The AI sent an empty answer. Try again.');
    return r.text;
  }

  async ask(question: string, summary: string, id?: string): Promise<{ text: string; cached: boolean }> {
    const p = this.pick(id);
    const past = this.messages(HISTORY);
    while (past[0]?.role === 'assistant') past.shift();
    const hash = createHash('sha256').update(JSON.stringify([p?.id, p?.model, SYSTEM, summary, past.map((m) => m.text), question])).digest('hex');
    const hit = this.db.prepare('SELECT text FROM ai_cache WHERE hash = ?').get(hash) as { text: string } | undefined;
    const text = hit?.text ?? await this.call(p, 'chat', {
      max: 3000,
      system: [SYSTEM, `Current data:\n${summary}`],
      messages: [...past.map((m) => ({ role: m.role, content: m.text })), { role: 'user', content: question }],
    });
    if (!hit) {
      this.db.prepare('INSERT OR REPLACE INTO ai_cache (hash, text, at) VALUES (?, ?, ?)').run(hash, text, Date.now());
      this.db.prepare('DELETE FROM ai_cache WHERE at < ?').run(Date.now() - 7 * 86_400_000);
    }
    const add = this.db.prepare('INSERT INTO ai_messages (role, text, at) VALUES (?, ?, ?)');
    add.run('user', question, Date.now());
    add.run('assistant', text, Date.now());
    return { text, cached: Boolean(hit) };
  }

  /** A session as data. It is only stored when the person saves it. */
  async routine(request: string, summary: string, id?: string): Promise<Routine> {
    const text = await this.call(this.pick(id), 'routine', {
      max: 6000,
      schema: PLAN_SCHEMA,
      system: [PLAN_SYSTEM],
      messages: [{ role: 'user', content: `${summary}\n\nRequest: ${request || 'The best session for today.'}` }],
    });
    let r: Routine | null = null;
    try { r = parseRoutine(`ai-${Date.now().toString(36)}`, JSON.parse(text)); } catch { /* handled below */ }
    if (!r) throw new AiError(502, 'The AI sent a session I could not read. Try again.');
    return limitRoutine(r);
  }
}
