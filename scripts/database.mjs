import {loadProjectEnv} from './lib/load-env.mjs';
import {assertLocalDatabase} from './lib/database-target.mjs';
import {runNode} from './lib/run-command.mjs';

try {
  loadProjectEnv();
  const [target, action] = process.argv.slice(2);
  if (!['dev', 'test'].includes(target) || !['deploy', 'status', 'reset'].includes(action)) throw new Error('Usage: database.mjs <dev|test> <deploy|status|reset>');
  if (action === 'reset' && target !== 'test') throw new Error('Reset is only allowed for the disposable test database.');
  const url = assertLocalDatabase(target === 'test' ? process.env.TEST_DATABASE_URL : process.env.DATABASE_URL, target);
  const args = action === 'reset' ? ['migrate', 'reset', '--force'] : ['migrate', action];
  process.exitCode = runNode('node_modules/prisma/build/index.js', args, {...process.env, DATABASE_URL: url});
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
