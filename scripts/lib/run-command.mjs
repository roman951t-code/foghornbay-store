import {spawnSync} from 'node:child_process';

/** Never forward credentials in database/tool error messages. */
export function runNode(script, args, env = process.env) {
  const result = spawnSync(process.execPath, [script, ...args], {env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024});
  let output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  const sensitive = Object.entries(env).filter(([key, value]) => /SECRET|PASSWORD|API_KEY|DATABASE_URL|CLIENT_ID/.test(key) && value && value.length > 6);
  for (const [, value] of sensitive) output = output.split(value).join('[REDACTED]');
  output = output.replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, '[DATABASE_URL]');
  process.stdout.write(output);
  if (result.error) console.error('Command could not start; no environment values printed.');
  return result.status ?? 1;
}
