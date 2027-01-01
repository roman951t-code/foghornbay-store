import {loadHostedCatalog} from '../../prisma/seed/hosted';

if (process.argv.length !== 3 || process.argv[2] !== 'review') {
  console.error('Only offline catalog review is available.');
  process.exit(1);
}

const {data, files, digest, examples} = await loadHostedCatalog();
const galleries = data.products.map(product => product.media.length);
console.log(JSON.stringify({
  digest, products: data.products.length, variants: data.products.flatMap(p => p.variants).length,
  soldOut: data.products.filter(p => p.variants.every(v => v.initialStock === 0)).length,
  discountedSkus: examples.markdowns.length, sampleReviews: examples.reviews.length,
  photos: files.length, bytes: files.reduce((total, file) => total + file.bytes, 0),
  galleries: [2, 3, 4].map(views => ({views, models: galleries.filter(n => n === views).length}))
}));
