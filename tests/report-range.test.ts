import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reportRange} from '../src/lib/report-range';

test('report ranges allow open ends and reject invalid or reversed dates', () => {
    assert(reportRange.safeParse({start:'',end:'2026-12-08'}).success);
    assert(!reportRange.safeParse({start:'2026-02-30',end:''}).success);
    const reversed = reportRange.safeParse({start:'2026-12-08',end:'2026-12-07'});
    assert(!reversed.success);
    assert.deepEqual(reversed.error.issues[0].path,['end']);
});
