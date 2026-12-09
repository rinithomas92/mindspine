import {test} from 'node:test';
import assert from 'node:assert/strict';
import {phoneInput, nationalPhoneDigits, phoneCountries} from '../src/lib/phone';

test('country-specific lengths reject short, excess and invalid backend input', () => {
  for (const country of phoneCountries) {
    const digits = '5'.repeat(country.lengths[0]);
    assert.equal(phoneInput.parse(country.code + digits), country.code + digits);
    assert(!phoneInput.safeParse(country.code + digits + '1').success);
    assert(!phoneInput.safeParse(country.code + digits.slice(1)).success);
    assert(!phoneInput.safeParse(country.code + digits.slice(1) + 'a').success);
  }
  assert.equal(phoneInput.parse('9876543210'), '+919876543210');
  assert.equal(phoneInput.parse('+91 (98765) 43210'), '+919876543210');
});

test('typing and pasted numbers are sanitized and limited by country', () => {
  assert.equal(nationalPhoneDigits('555555555555555555', '+91'), '5555555555');
  assert.equal(nationalPhoneDigits('+91 (98765) 43210 999', '+91'), '9876543210');
  assert.equal(nationalPhoneDigits('98abc765!43210', '+91'), '9876543210');
  assert.equal(nationalPhoneDigits('+65 1234 5678 999', '+65'), '12345678');
});
