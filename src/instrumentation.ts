import type {Instrumentation} from 'next';

export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const {deployment} = await import('./env/runtime');
  const commit = process.env.STORE_BUILD_COMMIT;
  // Keep the deployed runtime evidence in the private function log, off public health responses.
  if (deployment?.stage === 'preview' && commit && /^[a-f0-9]{40}$/.test(commit)) {
    console.info(JSON.stringify({event: 'preview-start', commit, node: process.versions.node}));
  }
}

export const onRequestError: Instrumentation.onRequestError = async (error, _request, context) => {
  // Keep the PostgreSQL dependency out of Webpack's Edge instrumentation bundle.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    try {
      const {reportFailure} = await import('./server/diagnostics/report');
      reportFailure(context.routeType, context.routePath, error);
    } catch {
      // A failed diagnostics import must preserve the original response.
    }
  }
};
