'use client';
import {useTranslations} from 'next-intl';
import type {AddressFields as Values} from '@/lib/profile';

export function AddressFields({fields, countries, update, error, hasOthers}: {
  fields: Values; countries: Record<string, string>; update: (patch: Partial<Values>) => void;
  hasOthers?: boolean;
  error?: {field: string; description: string};
}) {
  const t = useTranslations('Checkout');
  const profile = useTranslations('Profile');
  const invalid = (key: keyof Values) => error?.field === key ? {'aria-invalid': true, 'aria-describedby': error.description} : {};
  function field(key: keyof Values, autoComplete: string, required = false) {
    return <label className="checkout-field"><span>{t(key)}{required && <span className="checkout-required"> *</span>}</span>
      <input name={key} autoComplete={autoComplete} required={required} value={fields[key]} {...invalid(key)} maxLength={key === 'postalCode' ? 32 : 200}
        onChange={e => update({[key]: e.target.value})} /></label>;
  }
  return <div className="checkout-grid"><label className="checkout-field"><span>{t('countryCode')} <span className="checkout-required">*</span></span>
    <select name="countryCode" autoComplete="country" value={fields.countryCode} required {...invalid('countryCode')} onChange={e => update({countryCode: e.target.value})}>
      {Object.entries(countries).map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
    {field('region','address-level1')}{field('city','address-level2',true)}{field('postalCode','postal-code')}
    {field('addressLine1','address-line1',true)}{field('addressLine2','address-line2')}
    {hasOthers && <label className="address-replace">
      <input type="checkbox" name="replaceOthers" required />{profile('replaceOthers')}
    </label>}
  </div>;
}
