// A connector for the Claude app (remote MCP server), so the coach can run on a Claude subscription
// instead of an API key. It sits behind the same Cloudflare Access check as everything else.
// It can read training data and save gym routines. It cannot delete anything or see GPS tracks.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { CATALOG } from '../public/js/strength.js';
import type { DataSource } from './data.js';
import type { DB } from './db.js';
import { nowDoing, sessionLog } from './log.js';
import { dayParts, partsText } from './day.js';
import { ROLE } from './role.js';
import { limitRoutine, parseRoutine, saveRoutine } from './train.js';

const INSTRUCTIONS = `${ROLE}

Tools: call get_training_summary before any advice; it is enough for most questions. Use get_day for one day part by part (steps, distance, calories, heart rate), get_activities for single sessions and get_daily_trends for longer lines. Ask for as few rows as you need.
When asked for a workout: call list_exercises, propose it, and call save_routine when the person wants it in their app.`;

export interface McpDeps { db: DB; summary: () => string; source: () => DataSource; today: () => string; tz: string }

function build({ db, summary, source, today, tz }: McpDeps) {
  const s = new McpServer({ name: 'fitbit-hub', version: '1.0.0' }, { instructions: INSTRUCTIONS });
  const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
  const read = { readOnlyHint: true, openWorldHint: false };

  s.registerTool('get_training_summary', { title: 'Training summary', description: 'Readiness, sleep, load, recent sessions, goals, injuries, each exercise with its last sets and next target, and the suggested session for today. Start here.', annotations: read }, async () => text(`YOUR JOB\n${ROLE}\n\nTHE DATA\n${summary()}`)); // some clients drop server instructions

  s.registerTool('get_day', { title: 'One day, part by part', description: 'What each part of a day added: sleep, every session and the ordinary hours in between, with steps, distance, calories and heart rate. Leave date empty for today.', inputSchema: { date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }, annotations: read }, async ({ date }) => {
    const src = source();
    return text(partsText(dayParts(db, src, date ?? today(), tz), tz).join('\n') || 'No band data for that day.');
  });

  s.registerTool('get_activities', { title: 'Recent activities', description: 'What the person is doing right now, then their sessions newest first: runs with pace and splits, gym, calisthenics, gymnastics, beach volleyball, plyometrics and others, with length, sets, effort, heart rate and their own notes.', inputSchema: { limit: z.number().int().min(1).max(10).default(3) }, annotations: read }, async ({ limit }) => {
    const now = nowDoing(db);
    const rows = [...(now ? [`IN PROGRESS: ${now}`] : []), ...sessionLog(db, limit, tz)];
    return text(rows.join('\n') || 'Nothing tracked yet.');
  });

  s.registerTool('get_daily_trends', { title: 'Daily trends', description: 'One line per day from the band: steps, active zone minutes, resting heart rate, HRV, sleep, weight. Empty means not measured.', inputSchema: { days: z.number().int().min(2).max(60).default(14) }, annotations: read }, async ({ days }) => {
    const src = source();
    if (src.demo) return text('No band data yet.');
    const t = src.trends(days, today());
    const keys = ['steps', 'azm', 'restingHr', 'hrv', 'sleepHours', 'weightKg'] as const;
    return text([`date,${keys.join(',')}`, ...t.dates.map((d, i) => [d, ...keys.map((k) => t.series[k][i] ?? '')].join(','))].join('\n'));
  });

  s.registerTool('list_exercises', { title: 'Exercises', description: 'Exercise ids that save_routine accepts, with group and usual rep range.', annotations: read }, async () => text(CATALOG.map((c) => `${c.id}: ${c.name}, ${c.group}, ${c.lo}-${c.hi} ${c.kind === 'time' ? 'seconds' : 'reps'}`).join('\n')));

  s.registerTool('save_routine', {
    title: 'Save a gym routine', description: 'Adds a new routine to the gym screen in the app. Put jumps and power first, then heavy lifts, then smaller exercises. lo and hi are the rep range, or seconds for holds.',
    inputSchema: { name: z.string().min(1).max(60), note: z.string().max(200).default(''), items: z.array(z.object({ id: z.string(), sets: z.number().int().min(1).max(10), lo: z.number().int().min(1).max(600), hi: z.number().int().min(1).max(600) })).min(1).max(15) },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, async (r) => {
    const unknown = r.items.filter((i) => !CATALOG.some((c) => c.id === i.id)).map((i) => i.id);
    if (unknown.length) return { ...text(`Not saved. Unknown exercise ids: ${unknown.join(', ')}. Use list_exercises.`), isError: true };
    const parsed = parseRoutine(`claude-${Date.now().toString(36)}`, r);
    if (!parsed) return { ...text('Not saved. The routine was not valid.'), isError: true };
    const routine = limitRoutine(parsed);
    saveRoutine(db, routine);
    return text(`Saved "${routine.name}"${JSON.stringify(routine.items) === JSON.stringify(parsed.items) ? '' : ', with sets or reps lowered to a safe range'}. It is in the app under Live, Gym & jumps.`);
  });
  return s;
}

/** Stateless: every request stands alone, so nothing is lost when the server restarts. */
export async function handleMcp(req: Request, deps: McpDeps): Promise<Response> {
  if (req.method !== 'POST') return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Method not allowed' } }, { status: 405, headers: { Allow: 'POST' } });
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await build(deps).connect(transport);
  return transport.handleRequest(req);
}
