import assert from 'node:assert/strict';
import path from 'node:path';
import pg from 'pg';
import {restoreBackupFile} from '../../services/backupService.js';

export async function checkCrossCenterRestore(t, {database, bin, root, environment, run}) {
  const identity = (await database.query("SELECT current_user AS owner, inet_server_port() AS port, current_setting('data_directory') AS directory")).rows[0];
  assert.equal(identity.owner, 'kumondb_isolated_test');
  assert.equal(path.resolve(identity.directory), path.resolve(root, 'data'));
  assert.notEqual(identity.port, 5432);
  const sourceName = 'kumondb_restore_source', targetName = 'kumondb_restore_target';
  let source, target;
  const connectionArgs = name => ['-h', '127.0.0.1', '-p', String(identity.port), '-U', identity.owner, '-d', name];
  const executable = path.join(bin, 'pg_restore.exe');
  const restoreOptions = archive => ({executable, host: '127.0.0.1', port: identity.port, user: identity.owner,
    dbName: targetName, tempFile: archive, env: environment});
  async function dump(archive) {
    await run(path.join(bin, 'pg_dump.exe'), [...connectionArgs(sourceName), '-Fc', '--schema=kumon', '-f', archive], {env: environment, windowsHide: true});
  }
  async function snapshot(db) {
    return {
      roles: (await db.query('SELECT * FROM kumon.role_master ORDER BY role_code')).rows,
      permissions: (await db.query('SELECT * FROM kumon.role_permission ORDER BY role_code,permission_key')).rows,
      users: (await db.query('SELECT * FROM kumon.app_user ORDER BY username')).rows,
      constraints: (await db.query(`SELECT t.relname,c.conname,pg_get_constraintdef(c.oid) AS definition
        FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
        WHERE n.nspname='kumon' ORDER BY t.relname,c.conname`)).rows
    };
  }
  try {
    await database.query(`CREATE DATABASE ${sourceName}`);
    await database.query(`CREATE DATABASE ${targetName}`);
    source = new pg.Pool({...database.options, database: sourceName});
    target = new pg.Pool({...database.options, database: targetName});
    for (const [db, named, label] of [[source, true, 'source'], [target, false, 'target']]) {
      await db.query(`CREATE SCHEMA kumon;
        CREATE TABLE kumon.role_master(role_code text PRIMARY KEY,role_name text NOT NULL);
        CREATE TABLE kumon.permission_master(permission_key text PRIMARY KEY);
        CREATE TABLE kumon.role_permission(role_code text NOT NULL,permission_key text NOT NULL,
          ${named ? 'CONSTRAINT pk_role_permission' : ''} PRIMARY KEY(role_code,permission_key),
          ${named ? 'CONSTRAINT fk_role_permission_role' : ''} FOREIGN KEY(role_code) REFERENCES kumon.role_master(role_code),
          ${named ? 'CONSTRAINT fk_role_permission_permission' : ''} FOREIGN KEY(permission_key) REFERENCES kumon.permission_master(permission_key));
        CREATE TABLE kumon.app_user(username text PRIMARY KEY,role text NOT NULL REFERENCES kumon.role_master(role_code));
        INSERT INTO kumon.role_master VALUES('${label}_instructor','Synthetic ${label}');
        INSERT INTO kumon.permission_master VALUES('page:report');
        INSERT INTO kumon.role_permission VALUES('${label}_instructor','page:report');
        INSERT INTO kumon.app_user VALUES('${label}_user','${label}_instructor');`);
    }
    const archive = path.join(root, 'cross-center.backup');
    await dump(archive);
    await t.test('Legacy clean Restore reproduces the cross-center role FK name conflict and rolls back', async () => {
      const before = await snapshot(target);
      await assert.rejects(run(executable, [...connectionArgs(targetName), '--clean', '--if-exists', '--single-transaction', '--exit-on-error', archive],
        {env: environment, windowsHide: true}), error => /role_master_pkey/.test(error.stderr) && /depend/.test(error.stderr));
      assert.deepEqual(await snapshot(target), before);
    });
    await t.test('Cross-center Restore replaces data and constraints atomically despite different FK and PK names', async () => {
      const expected = await snapshot(source);
      await restoreBackupFile(restoreOptions(archive));
      assert.deepEqual(await snapshot(target), expected);
      await restoreBackupFile(restoreOptions(archive));
      assert.deepEqual(await snapshot(target), expected, 'An identical second restore remains valid');
    });
    await t.test('Cross-center Restore also handles an archive with generated constraint names', async () => {
      await source.query(`ALTER TABLE kumon.role_permission RENAME CONSTRAINT fk_role_permission_role TO role_permission_role_code_fkey;
        ALTER TABLE kumon.role_permission RENAME CONSTRAINT fk_role_permission_permission TO role_permission_permission_key_fkey;
        ALTER TABLE kumon.role_permission RENAME CONSTRAINT pk_role_permission TO role_permission_pkey;`);
      const reverse = path.join(root, 'cross-center-generated-names.backup');
      await dump(reverse);
      await restoreBackupFile(restoreOptions(reverse));
      assert.deepEqual(await snapshot(target), await snapshot(source));
    });
    await t.test('A dependency outside the archive stops Restore and preserves both the external table and original constraints', async () => {
      await target.query(`CREATE SCHEMA external;
        CREATE TABLE external.keep(role text REFERENCES kumon.role_master(role_code));
        INSERT INTO external.keep VALUES('source_instructor');`);
      try {
        const before = await snapshot(target);
        await assert.rejects(restoreBackupFile(restoreOptions(archive)));
        assert.deepEqual(await snapshot(target), before);
        assert.deepEqual((await target.query('SELECT role FROM external.keep')).rows, [{role: 'source_instructor'}]);
      } finally { await target.query('DROP TABLE external.keep; DROP SCHEMA external'); }
    });
    await t.test('A failed COPY after cross-center FK cleanup restores the original data and every old constraint', async () => {
      await source.query(`CREATE FUNCTION kumon.restore_allowed(text) RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT TRUE';
        ALTER TABLE kumon.role_master ADD CONSTRAINT restore_check CHECK(kumon.restore_allowed(role_code));
        CREATE OR REPLACE FUNCTION kumon.restore_allowed(text) RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT FALSE';`);
      const invalid = path.join(root, 'cross-center-invalid-copy.backup');
      await dump(invalid);
      const before = await snapshot(target);
      await assert.rejects(restoreBackupFile(restoreOptions(invalid)), error => /restore_check/.test(error.stderr));
      assert.deepEqual(await snapshot(target), before);
    });
  } finally {
    await source?.end(); await target?.end();
    // These fixed test databases exist only in the cluster verified above.
    await database.query(`DROP DATABASE IF EXISTS ${sourceName} WITH (FORCE)`);
    await database.query(`DROP DATABASE IF EXISTS ${targetName} WITH (FORCE)`);
  }
}
