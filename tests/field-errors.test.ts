import {test} from 'node:test';
import assert from 'node:assert/strict';
import {collectFieldErrors} from '../src/lib/field-errors';

test('field errors preserve the first issue per field and omit form-wide errors', () => {
    assert.deepEqual(collectFieldErrors([
        {path: [], message: 'General failure'},
        {path: ['phone'], message: 'Invalid number'},
        {path: ['phone'], message: 'Second issue'},
        {path: ['password'], message: 'Invalid password'},
    ]), {phone: 'Invalid number', password: 'Invalid password'});
});
