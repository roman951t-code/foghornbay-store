import {MdStar} from '@/components/ui/store-icons';

export function RatingStars({rating}: {rating: number | null}) {
  const stars = [1, 2, 3, 4, 5];
  return <span aria-hidden="true" className="rating-stars relative inline-flex">
    {stars.map(n => <MdStar key={n} className="size-4"/>)}
    {rating !== null && <span className="absolute inset-y-0 start-0 flex overflow-hidden" style={{width: rating * 20 + '%'}}>
      {stars.map(n => <MdStar key={n} className="size-4 shrink-0" />)}
    </span>}
  </span>;
}
