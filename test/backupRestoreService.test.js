import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {archiveRestoreTables, restoreDependencyPrelude, restoreBackupFile} from '../services/backupRestoreService.js';
import {restoreInput, restoreListing, restoreCommandFixture} from './support/restoreCommandFixture.js';

test('Only full, unambiguous archive TABLE entries authorize dependency cleanup', () => {
  assert.deepEqual(archiveRestoreTables(restoreListing), [{schema: 'kumon', name: 'role_master'}, {schema: 'kumon', name: 'role_permission'}]);
  assert.deepEqual(archiveRestoreTables(restoreListing + restoreListing), archiveRestoreTables(restoreListing));
  for (const listing of [undefined, '', '3; 0 1 TABLE DATA kumon role_master owner',
    '1; 1259 1 TABLE kumon odd table owner', '1; 1259 1 TABLE kumon table;DROP owner',
    '1; 1259 1 TABLE pg_catalog pg_authid owner']) {
    assert.throws(() => archiveRestoreTables(listing), {statusCode: 400});
  }
});

test('Preparation limits both ends of an FK to archived tables, quotes target names and never uses CASCADE or disables checks', () => {
  const sql = restoreDependencyPrelude(archiveRestoreTables(restoreListing));
  assert.match(sql, /JOIN archive_tables owned_child/);
  assert.match(sql, /JOIN archive_tables owned_parent/);
  assert.match(sql, /fk\.conparentid = 0/);
  assert.match(sql, /ALTER TABLE %I\.%I DROP CONSTRAINT %I/);
  assert.doesNotMatch(sql, /CASCADE|DISABLE TRIGGER|session_replication_role|DROP SCHEMA|DROP DATABASE|COMMIT/i);
});

test('Restore validates and generates locally, then applies preparation and archive together in exactly one transaction', async () => {
  const f = restoreCommandFixture();
  await restoreBackupFile(restoreInput, async (exe, args, options) => {
    const result = await f.run(exe, args, options);
    if (args.includes('--single-transaction')) {
      const files = args.flatMap((arg, index) => arg === '--file' ? [args[index + 1]] : []);
      assert.equal(files.length, 2);
      assert.match(await fs.readFile(files[0], 'utf8'), /DROP CONSTRAINT/);
      assert.match(await fs.readFile(files[1], 'utf8'), /Synthetic SQL only/);
    }
    return result;
  });
  assert.deepEqual(f.calls.map(call => call.stage), ['list', 'generate', 'apply']);
  for (const call of f.calls.slice(0, 2)) {
    assert.ok(!call.args.includes('-d') && !call.args.includes('-h'), 'Archive preparation never connects to the target');
  }
  assert.ok(f.calls[1].args.includes('--no-owner') && f.calls[1].args.includes('--no-acl'));
  const apply = f.calls[2];
  assert.equal(apply.args.filter(arg => arg === '--single-transaction').length, 1);
  for (const flag of ['--set=ON_ERROR_STOP=1', '--no-psqlrc', '--no-password']) assert.ok(apply.args.includes(flag));
  assert.equal(apply.args[apply.args.indexOf('-d') + 1], 'fixture-target');
  assert.equal(apply.options.env.PGPASSWORD, 'fixture-password');
  assert.ok(!apply.args.some(arg => arg.includes('fixture-password')));
  assert.equal(apply.options.windowsHide, true);
  await assert.rejects(fs.stat(f.directory()), {code: 'ENOENT'});
});

for (const failStage of ['list', 'generate', 'apply']) test(`Restore stops at ${failStage} failure, never retries and removes generated files`, async () => {
  const f = restoreCommandFixture({failStage});
  await assert.rejects(restoreBackupFile(restoreInput, f.run), new RegExp(`Synthetic ${failStage} failure`));
  assert.equal(f.calls.filter(call => call.stage === failStage).length, 1);
  assert.equal(f.calls.some(call => call.stage === 'apply'), failStage === 'apply');
  if (f.directory()) await assert.rejects(fs.stat(f.directory()), {code: 'ENOENT'});
});

for (const config of [{emptySql: true}, {skipSql: true}]) test(`Missing or empty generated SQL cannot start a target transaction (${JSON.stringify(config)})`, async () => {
  const f = restoreCommandFixture(config);
  await assert.rejects(restoreBackupFile(restoreInput, f.run));
  assert.deepEqual(f.calls.map(call => call.stage), ['list', 'generate']);
  await assert.rejects(fs.stat(f.directory()), {code: 'ENOENT'});
});

test('Invalid archive metadata refuses Restore before any generation or database connection', async () => {
  const f = restoreCommandFixture({listing: '1; 1259 1 TABLE kumon odd table owner'});
  await assert.rejects(restoreBackupFile(restoreInput, f.run), {statusCode: 400});
  assert.deepEqual(f.calls.map(call => call.stage), ['list']);
});

test('Temporary cleanup cannot turn a committed Restore into a reported database failure', async t => {
  const f = restoreCommandFixture(), originalRm = fs.rm;
  t.mock.method(fs, 'rm', async directory => { assert.equal(directory, f.directory()); throw Error('Synthetic locked file'); });
  t.mock.method(console, 'warn', () => {});
  try {
    assert.deepEqual(await restoreBackupFile(restoreInput, f.run), {stdout: 'Synthetic commit'});
  } finally {
    const directory = f.directory(), relative = path.relative(os.tmpdir(), directory);
    assert.ok(path.dirname(relative) === '.' && relative.startsWith('kumondb-restore-'));
    await originalRm(directory, {recursive: true, force: true});
  }
});
