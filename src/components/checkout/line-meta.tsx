import {VariantSummary} from '@/components/catalog/variant-summary';

type Line = {variantLabel: string | null; sku: string | null; quantity: number};

export function CheckoutLineMeta({line}: {line: Line}) {
  return <small>
    {line.sku && <VariantSummary label={line.variantLabel} sku={line.sku} />}
    <span className="whitespace-nowrap">× {line.quantity}</span>
  </small>;
}
