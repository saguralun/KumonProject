import assert from 'node:assert/strict';
import { test } from 'node:test';
import { restoreBackupFile } from '../services/backupService.js';
import {restoreInput, restoreCommandFixture} from './support/restoreCommandFixture.js';

test('Restore rejects a failed command rather than swallowing or retrying it', async () => {
    const f = restoreCommandFixture({failStage: 'apply'});
    await assert.rejects(restoreBackupFile(restoreInput, f.run), /Synthetic apply failure/);
    const calls = f.calls.filter(call => call.stage === 'apply');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].args.filter(arg => arg === '--single-transaction').length, 1);
    assert.ok(calls[0].args.includes('--set=ON_ERROR_STOP=1'));
    assert.ok(!calls[0].args.includes('--jobs'));
});
