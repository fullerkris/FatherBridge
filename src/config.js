import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';

export const home = resolve(process.env.FATHERBRIDGE_HOME || join(import.meta.dirname, '../.fatherbridge'));
export const port = z.coerce.number().int().min(1).max(65535).parse(process.env.FATHERBRIDGE_PORT ?? 8787);
export const agentName = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/);
export const owner = 'opencode';
export class BridgeError extends Error {}

const url = z.url().refine(value => {
  const u = URL.parse(value);
  return u && !u.username && !u.password &&
    (u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === '127.0.0.1'));
});

const profile = z.strictObject({
  description: z.string().trim().min(1).max(300),
  allowedOrigins: z.array(url.refine(value => value === URL.parse(value)?.origin)),
  allowSubmit: z.boolean(),
  webhookUrl: z.union([z.literal(''), url]),
  webhookKey: z.string().regex(/^[\x21-\x7e]*$/),
  connectorToken: z.string().regex(/^[a-f0-9]{64}$/),
}).refine(bot => Boolean(bot.webhookUrl) === Boolean(bot.webhookKey), { path: ['webhookUrl', 'webhookKey'] });

export function addBot(name, directory = home) {
  if (!agentName.safeParse(name).success || name === owner) {
    throw new BridgeError('Usage: npm run add-bot -- qa (lowercase name, digits, - or _; opencode is reserved)');
  }
  const folder = join(directory, 'bots');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, `${name}.json`);
  const template = {
    description: `Grok Bot for ${name} testing`,
    allowedOrigins: [],
    allowSubmit: false,
    webhookUrl: '',
    webhookKey: '',
    connectorToken: randomBytes(32).toString('hex'),
  };
  writeFileSync(path, `${JSON.stringify(template, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  return path;
}

// Read on demand so bot registration and token rotation work across both processes.
export function profiles(directory = home) {
  const folder = join(directory, 'bots');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const bots = new Map();
  const tokens = new Map();
  for (const file of readdirSync(folder)) {
    const name = file.slice(0, -5);
    if (!file.endsWith('.json') || !agentName.safeParse(name).success || name === owner) continue;
    let result;
    try {
      result = profile.safeParse(JSON.parse(readFileSync(join(folder, file), 'utf8')));
    } catch {
      bots.set(name, { name, problem: 'Cannot read bot JSON' });
      continue;
    }
    if (!result.success) {
      const fields = new Set(result.error.issues.map(issue => issue.path[0] || 'profile'));
      bots.set(name, { name, problem: `Check settings: ${[...fields].join(', ')}` });
      continue;
    }
    const { connectorToken, webhookKey } = result.data;
    const other = tokens.get(connectorToken);
    if (other || connectorToken === webhookKey) {
      const problem = 'Each connector needs its own unique token';
      if (other) bots.set(other, { name: other, problem });
      bots.set(name, { name, problem });
      continue;
    }
    tokens.set(connectorToken, name);
    bots.set(name, { name, ...result.data });
  }
  return bots;
}

export function requireBot(name, directory) {
  const bot = profiles(directory).get(name);
  if (!bot || bot.problem) throw new BridgeError('Bot unavailable. Check list_agents for configured bots.');
  return bot;
}

export function checkScope(bot, test) {
  if (!test) return;
  const target = URL.parse(test.url);
  if (!target || target.username || target.password || !bot.allowedOrigins.includes(target.origin)
      || !['https:', 'http:'].includes(target.protocol)) {
    throw new BridgeError('Use a test URL on an allowed origin without embedded credentials.');
  }
  if (test.mode === 'submit' && !bot.allowSubmit) {
    throw new BridgeError('This bot is not configured to submit forms.');
  }
  if (test.mode === 'inspect' && test.fields.length) {
    throw new BridgeError('Choose fill or submit to supply form fields.');
  }
}
