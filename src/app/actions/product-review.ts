'use server';

import {checkLimit} from '@/server/limits/store';

import {revalidatePath} from 'next/cache';
import {z} from 'zod';
import {Prisma} from '@/generated/prisma/client';
import {readStoreAuth} from '@/server/auth/store-session';
import {getDatabase} from '@/server/db';
import {getCatalogDatabase} from '@/server/catalog/publication';
import {createOwnReview, deleteOwnReview, updateOwnReview, type ReviewInput, type ReviewEdit} from '@/server/reviews/reviews';

type Result = 'reviewPosted' | 'reviewEdited' | 'reviewDeleted' | 'reviewChanged';

async function writeReview(expectedUser: string, mutate: (userId: string) => Promise<Result>) {
  try {
    const {session} = await readStoreAuth();
    if (session.status === 'unavailable') return 'reviewFailed';
    if (session.status !== 'authenticated' || session.user.id !== expectedUser) return 'reviewSignIn';
    if (await checkLimit('review', session.user.id)) return 'reviewFailed';
    const result = await mutate(session.user.id);
    for (const route of ['/[locale]/p/[slug]', '/[locale]/cabinet/feedback', '/[locale]/catalog', '/[locale]/c/[...segments]', '/[locale]/wishlist']) {
      revalidatePath(route, 'page');
    }
    return result;
  } catch (error) {
    if (error instanceof z.ZodError) return 'reviewInvalid';
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return 'reviewExists';
    return 'reviewFailed';
  }
}

export async function submitProductReview(expectedUser: string, productId: string, input: ReviewInput) {
  return writeReview(expectedUser, async owner => {
    await createOwnReview(await getCatalogDatabase(), owner, productId, input);
    return 'reviewPosted';
  });
}

export async function changeProductReview(expectedUser: string, id: string, revision: string, edit: ReviewEdit | null) {
  return writeReview(expectedUser, async owner => {
    const seen = new Date(z.iso.datetime().parse(revision));
    if (edit === null) return await deleteOwnReview(getDatabase(), owner, id, seen) ? 'reviewDeleted' : 'reviewChanged';
    return await updateOwnReview(getDatabase(), owner, id, edit, seen) ? 'reviewEdited' : 'reviewChanged';
  });
}
