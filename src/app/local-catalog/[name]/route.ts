import {getCatalogDatabase} from '@/server/catalog/publication';
import {localImageBytes} from '@/server/catalog/local-image';

export const dynamic = 'force-dynamic';
const headers = {'Cache-Control':'private, no-store', 'Netlify-CDN-Cache-Control':'no-store',
  'X-Content-Type-Options':'nosniff', 'X-Robots-Tag':'noindex, nofollow'};

export async function GET(_request:Request,{params}:{params:Promise<{name:string}>}) {
  const missing=()=>new Response(null,{status:404,headers});
  const {name}=await params;
  if (!/^[a-f0-9]{64}\.jpg$/.test(name)) return missing();
  try {
    const jpeg=await localImageBytes(await getCatalogDatabase(),'/local-catalog/'+name);
    if (!jpeg) return missing();
    return new Response(new Uint8Array(jpeg),{headers:{...headers,'Content-Type':'image/jpeg'}});
  } catch {
    return new Response(null,{status:503,headers});
  }
}
