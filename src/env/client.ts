import {parseClientEnv} from './schema';

// Next only inlines explicitly named public variables; never spread process.env here.
export const clientEnv = parseClientEnv({NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL});
