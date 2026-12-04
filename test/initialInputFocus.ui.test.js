import assert from 'node:assert/strict';
import {test} from 'node:test';
import {controlFixture} from './support/controlFixture.js';

for (const embedded of [false, true]) {
  test(`Opening WS accepts ID typing and recovers late initial window focus without stealing later work (${embedded ? 'desktop' : 'browser'})`, {
    skip: process.env.TEST_BROWSER_UI !== '1', timeout: 30000
  }, async () => {
    const f = await controlFixture('worksheet', async (req, res) => {
      if (req.path === '/worksheet/search') { res.json({rows: []}); return true; }
      return false;
    }, {embedded});
    try {
      const {page} = f;
      await page.waitForFunction(() => document.activeElement?.id === 'studentSearch');
      // Opening/activating a native window can finish after the renderer's
      // initial focus. Reproduce that late loss without clicking an input.
      await page.evaluate(() => { document.activeElement.blur(); window.dispatchEvent(new Event('focus')); });
      await page.waitForFunction(() => document.activeElement?.id === 'studentSearch', null, {timeout: 1500});
      await page.keyboard.type('2955');
      assert.equal(await page.locator('#studentSearch').inputValue(), '2955');
      await page.locator('#appMenuButton').click();
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      assert.notEqual(await page.evaluate(() => document.activeElement?.id), 'studentSearch');
      assert.deepEqual(f.writes(), []);
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  });
}

test('Login focuses the account field when the window opens and leaves Guest input and dialogs alone', {
  skip: process.env.TEST_BROWSER_UI !== '1', timeout: 30000
}, async () => {
  const f = await controlFixture('login', async () => false);
  try {
    const {page} = f;
    await page.waitForFunction(() => document.activeElement?.name === 'username');
    await page.evaluate(() => { document.activeElement.blur(); window.dispatchEvent(new Event('focus')); });
    await page.waitForFunction(() => document.activeElement?.name === 'username', null, {timeout: 1500});
    await page.keyboard.type('fixture-account');
    assert.equal(await page.locator('[name=username]').inputValue(), 'fixture-account');
    await page.locator('[data-tab=guest]').click();
    await page.locator('[name=displayName]').focus();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    assert.equal(await page.evaluate(() => document.activeElement?.name), 'displayName');
    assert.deepEqual(f.writes(), []);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
