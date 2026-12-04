import assert from 'node:assert/strict';
import {test} from 'node:test';
import {studentStatusFixture} from './support/studentStatusFixture.js';

for (const embedded of [false, true]) test(`Resumed enrollment can return to Absent without editing dates or special status (${embedded ? 'desktop' : 'browser'})`, {
  skip: process.env.TEST_BROWSER_UI !== '1', timeout: 30000
}, async () => {
  const f = await studentStatusFixture(embedded, 'R');
  try {
    await f.load();
    const {page} = f;
    await page.locator('#enrollmentAbsentButton:visible:enabled').waitFor({timeout: 1500});
    assert.equal(await page.locator('#enrollmentOtButton').isVisible(), false);
    assert.equal(await page.locator('#enrollmentResumeButton').isVisible(), false);
    await page.locator('#enrollmentAbsentButton').click();
    await page.locator('#enrollmentResumeSave:enabled').waitFor();
    assert.match(await page.locator('#enrollmentStatusPreview').innerText(), /R → A/);
    assert.match(await page.locator('#enrollmentStatusPreview').innerText(), /คงเดิม/);
    assert.equal(await page.locator('#enrollmentResumeDate').isVisible(), false);
    await page.locator('#enrollmentResumeCancel').click();
    assert.deepEqual(f.writes(), []);
    await page.goto(`${f.origin}/student-manager.html?studentId=1&enrollmentId=10&focus=absent`);
    await page.waitForFunction(() => document.activeElement?.id === 'enrollmentAbsentButton');
    assert.deepEqual(f.writes(), [], 'Payment navigation only focuses the R enrollment; it never changes status');
    await page.locator('#enrollmentAbsentButton').click();
    await page.locator('#enrollmentResumeSave:enabled').click();
    await page.waitForFunction(() => document.getElementById('statusLine').textContent.includes('Fixture status saved'));
    assert.equal(f.config.status, 'A');
    assert.equal(await page.locator('#enrollmentAbsentButton').isVisible(), false);
    assert.equal(await page.locator('#enrollmentResumeButton').isVisible(), true);
    assert.deepEqual(f.writes().map(item => item.body), [{action: 'absent', expectedPlan: 'preview-1-absent-null'}]);
    assert.equal(await page.locator('#enrollmentForm [name=enStartDate]').inputValue(), '2026-01-01');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
