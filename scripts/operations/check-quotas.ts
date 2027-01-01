import {execFile} from 'node:child_process';
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {createInterface} from 'node:readline/promises';
import {setTimeout as wait} from 'node:timers/promises';
import {liveReadings, meters, names, quotaReport, recordReading, snapshot, type Snapshot} from './quotas';

const path = '.local/quota-usage.json';

async function read(): Promise<Snapshot> {
  try {
    return snapshot.parse(JSON.parse(await readFile(path, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error('Invalid snapshot', {cause: error});
  }
}

async function record(provider: string) {
  if (!process.stdin.isTTY || !['netlify', 'neon', 'resend'].includes(provider)) throw new Error('Invalid provider');
  const values = await read();
  const terminal = createInterface({input: process.stdin, output: process.stdout});
  try {
    for (const name of names.filter(key => key.startsWith(provider))) {
      const answer = (await terminal.question(meters[name] + ' used/limit (Enter to skip) ')).trim();
      if (!answer) continue;
      if (!/^\d+(?:\.\d+)?\/\d+(?:\.\d+)?$/.test(answer)) throw new Error('Expected numbers');
      const [used, limit] = answer.split('/').map(Number);
      recordReading(values,name,{used, limit, at: new Date().toISOString()});
    }
    const data = JSON.stringify(snapshot.parse(values), null, 2) + '\n';
    await mkdir('.local', {recursive: true, mode: 0o700});
    const temp = path + '.' + process.pid;
    await writeFile(temp, data, {mode: 0o600, flag: 'wx'});
    await rename(temp, path);
  } finally { terminal.close(); }
}

async function main() {
  const args = process.argv.slice(2);
  const watch = args.includes('--watch');
  const live = args.includes('--live');
  if (args[0] === '--record' && args.length === 2) await record(args[1]);
  else if (args.some(option => !['--watch', '--live'].includes(option))) throw new Error('Unexpected option');
  if (live && !process.env.QUOTA_NEON_TOKEN && !process.env.QUOTA_RESEND_TOKEN) throw new Error('No live sources');
  let previous = '';
  do {
    const now = new Date();
    const local = await read();
    const report = quotaReport(live ? await liveReadings(local, process.env, now) : local, now);
    // Alert on a sudden jump even if a team meter was already critical.
    const levels = report.rows.map(row => row.level + (row.spike ? '+' : '')).join(',');
    console.log(now.toISOString(), live ? 'Dashboard and configured API readings' : 'Dashboard readings');
    for (const row of report.rows) console.log(row.text);
    if (!watch) {
      process.exitCode = report.exit;
      return;
    }
    if (report.exit && levels !== previous) {
      process.stdout.write('\x07');
      if (process.platform === 'darwin') {
        const title = ['OK', 'Incomplete', 'Warning', 'Critical'][report.exit];
        execFile('/usr/bin/osascript', ['-e', 'display notification "Review the quota monitor in Terminal." with title "Store quotas · ' + title + '"'],
          {timeout: 5000}, error => {if (error) console.error('Desktop notification unavailable.');});
      }
    }
    previous = levels;
    await wait(3_600_000);
  } while (watch);
}

main().catch(() => {
  console.error('Quota check stopped. Check numeric used/limit values, the snapshot and options. Use --record netlify, neon or resend, or --watch with optional --live.');
  process.exitCode = 1;
});
