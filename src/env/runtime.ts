import {readDeployment} from './deployment';

// Next replaces the explicit public reference at build time. Check it against the running environment.
export const deployment = readDeployment(process.env, 'runtime', process.env.NEXT_PUBLIC_APP_URL);
