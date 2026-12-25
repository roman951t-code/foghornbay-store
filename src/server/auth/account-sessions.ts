import 'server-only';
import {createAuthEndpoint, sensitiveSessionMiddleware} from 'better-auth/api';
import {deleteSessionCookie} from 'better-auth/cookies';
import {z} from 'zod';
import type {AccountSessionList} from '@/lib/auth';
import type {PrismaClient} from '@/generated/prisma/client';

// Return coarse device information. The full user agent and IP stay on the server.
function describeBrowser(agent: string | null) {
  const ua = agent ?? '';
  const browser = /Edg(?:e|A|iOS)?\//i.test(ua) ? 'Edge'
    : /(?:OPR|Opera)\//i.test(ua) ? 'Opera'
    : /(?:Firefox|FxiOS)\//i.test(ua) ? 'Firefox'
    : /(?:Chrome|CriOS)\//i.test(ua) ? 'Chrome'
    : /Safari\//i.test(ua) ? 'Safari' : null;
  const platform = /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iPod/i.test(ua) ? 'iOS'
    : /Windows/i.test(ua) ? 'Windows' : /CrOS/i.test(ua) ? 'ChromeOS'
    : /Macintosh|Mac OS X/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : null;
  return {browser, platform};
}

export function accountSessions(db: Pick<PrismaClient, 'session'>) {
  return {
    id: 'store-account-sessions',
    endpoints: {
      listStoreSessions: createAuthEndpoint('/account-sessions', {
        method: 'GET', requireHeaders: true, use: [sensitiveSessionMiddleware]
      }, async ctx => {
        ctx.setHeader('cache-control', 'private, no-store');
        const {user, session} = ctx.context.session;
        const active = await db.session.findMany({
          where: {userId: user.id, expiresAt: {gt: new Date()}},
          select: {id: true, userAgent: true, createdAt: true, expiresAt: true},
          orderBy: [{createdAt: 'desc'}, {id: 'asc'}]
        });
        const sessions = active.map(row => ({
          id: row.id, current: row.id === session.id, ...describeBrowser(row.userAgent),
          started: row.createdAt.toISOString(), expires: row.expiresAt.toISOString()
        })).sort((a,b) => Number(b.current) - Number(a.current));
        return ctx.json({owner: user.id, sessions} satisfies AccountSessionList);
      }),
      endStoreSession: createAuthEndpoint('/end-account-session', {
        method: 'POST', requireHeaders: true, use: [sensitiveSessionMiddleware],
        body: z.strictObject({owner: z.string().min(1).max(128), id: z.string().min(1).max(128)})
      }, async ctx => {
        ctx.setHeader('cache-control', 'private, no-store');
        const {user, session} = ctx.context.session;
        if (user.id !== ctx.body.owner) throw ctx.error('CONFLICT', {code: 'ACCOUNT_CHANGED', message: 'Account changed.'});
        const removed = await db.session.deleteMany({where: {
          id: ctx.body.id, userId: user.id, expiresAt: {gt: new Date()}
        }});
        const signedOut = ctx.body.id === session.id;
        if (signedOut) deleteSessionCookie(ctx);
        return ctx.json({ended: removed.count > 0, signedOut});
      })
    }
  };
}
