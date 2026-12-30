function StarRow() {
  return <svg viewBox="0 0 120 24" className="shrink-0"><use href="#store-rating-row" /></svg>;
}

export function RatingStars({rating}: {rating: number | null}) {
  return <span aria-hidden="true" className="rating-stars relative inline-flex">
    <StarRow />
    {rating !== null && <span className="absolute inset-y-0 start-0 flex overflow-hidden" style={{width: rating * 20 + '%'}}>
      <StarRow />
    </span>}
  </span>;
}
