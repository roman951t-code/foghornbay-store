import type {PoolConfig} from 'pg';

export const storefrontPoolLimits = {
  max: 5, connectionTimeoutMillis: 5000, idleTimeoutMillis: 10000
} as const;

type PoolOptions = Pick<PoolConfig, 'max' | 'idleTimeoutMillis' | 'connectionTimeoutMillis' | 'options'>;

export function prismaPoolConfig(connectionString: string, options: PoolOptions = {}): PoolConfig {
  // Prisma can issue several relation reads for one awaited operation. Let pg send
  // them in order on the transaction connection using its supported pipeline.
  // pg uses its own flag for SCRAM-SHA-256-PLUS when the TLS endpoint offers it.
  const enableChannelBinding = new URL(connectionString).searchParams.get('sslmode') === 'verify-full';
  return {...options, connectionString, pipeline: true, enableChannelBinding};
}
