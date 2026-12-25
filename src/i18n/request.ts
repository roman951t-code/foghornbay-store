import {getRequestConfig} from 'next-intl/server';
import {storeTimeZone} from './format';
import {storeLocale} from './routing';

export default getRequestConfig(async ({requestLocale}) => {
  const locale = storeLocale(await requestLocale);
  return {locale, timeZone: storeTimeZone, messages: (await import(`../../messages/${locale}.json`)).default};
});
