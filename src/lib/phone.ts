import { z } from 'zod';

export const phoneCountries = [
  {code: '+91', name: 'India', lengths: [10]},
  {code: '+1', name: 'US / Canada', lengths: [10]},
  {code: '+44', name: 'United Kingdom', lengths: [10]},
  {code: '+61', name: 'Australia', lengths: [9]},
  {code: '+971', name: 'UAE', lengths: [9]},
  {code: '+65', name: 'Singapore', lengths: [8]},
] as const;

export function nationalPhoneDigits(value: string, code: string) {
  const compact = value.trim().replace(/[\s()-]/g, '');
  const national = compact.startsWith(code) ? compact.slice(code.length) : compact;
  const country = phoneCountries.find(c => c.code === code);
  return national.replace(/\D/g, '').slice(0, country ? Math.max(...country.lengths) : 0);
}

export function normalizePhone(value: string) {
  const compact = value.trim().replace(/[\s()-]/g, '');
  return /^\d{10}$/.test(compact) ? '+91' + compact : compact;
}

export const phoneInput = z.string().transform(normalizePhone).refine(value => {
  const country = phoneCountries.find(c => value.startsWith(c.code));
  if (!country) return false;
  const national = value.slice(country.code.length);
  return /^\d+$/.test(national) && country.lengths.some(length => national.length === length);
}, 'Enter the correct number of digits for the selected country code (+91 requires exactly 10 digits).');
