import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {httpError} from './httpError.js';

const runCommand = promisify(execFile);
const commandOptions = env => ({env, timeout: 10 * 60 * 1000, windowsHide: true, maxBuffer: 8 * 1024 * 1024});

// Only complete TABLE entries authorize dependency cleanup. Never infer tables
// from TABLE DATA, sequence, constraint or partial-name entries. Application
// archives use ordinary identifiers; fail closed for an ambiguous TOC line.
export function archiveRestoreTables(listing) {
  if (typeof listing !== 'string') throw httpError(400, 'อ่านโครงสร้างไฟล์ Backup ไม่สำเร็จ');
  const tables = new Map();
  for (const line of listing.split(/\r?\n/)) {
    const table = line.match(/^\d+;\s+\d+\s+\d+\s+TABLE\s+(?!DATA\s|ATTACH\s)(.*)$/);
    if (!table) continue;
    const names = table[1].trim().match(/^([A-Za-z_][A-Za-z_0-9$]*)\s+([A-Za-z_][A-Za-z_0-9$]*)\s+(?:[A-Za-z_][A-Za-z_0-9$]*|-)$/);
    if (!names) throw httpError(400, 'ชื่อ schema หรือตารางใน Backup นี้ต้องตรวจเพิ่มเติม ยังไม่ได้เปลี่ยนฐานข้อมูล');
    const [, schema, name] = names;
    if (schema === 'information_schema' || schema.startsWith('pg_')) throw httpError(400, 'ไม่รองรับการ Restore ตารางระบบ');
    tables.set(`${schema}.${name}`, {schema, name});
  }
  if (!tables.size) throw httpError(400, 'Backup นี้ไม่มีโครงสร้างตารางสำหรับ Restore ทั้งชุด');
  return [...tables.values()];
}

export function restoreDependencyPrelude(tables) {
  const literal = value => `'${value.replace(/'/g, "''")}'`;
  const rows = tables.map(({schema, name}) => `(${literal(schema)}, ${literal(name)})`).join(',\n      ');
  // Both ends must be replaced by this archive. Dependencies belonging to an
  // external table are left intact, so PostgreSQL refuses an unsafe drop.
  // This DO block and the generated restore SQL run in ONE psql transaction.
  return `DO $kumon_restore_dependencies$
DECLARE dependency record;
BEGIN
  FOR dependency IN
    WITH archive_tables(schema_name, table_name) AS (VALUES
      ${rows}
    )
    SELECT child_schema.nspname AS schema_name, child.relname AS table_name, fk.conname AS constraint_name
    FROM pg_catalog.pg_constraint fk
    JOIN pg_catalog.pg_class child ON child.oid = fk.conrelid
    JOIN pg_catalog.pg_namespace child_schema ON child_schema.oid = child.relnamespace
    JOIN pg_catalog.pg_class parent ON parent.oid = fk.confrelid
    JOIN pg_catalog.pg_namespace parent_schema ON parent_schema.oid = parent.relnamespace
    JOIN archive_tables owned_child ON owned_child.schema_name = child_schema.nspname AND owned_child.table_name = child.relname
    JOIN archive_tables owned_parent ON owned_parent.schema_name = parent_schema.nspname AND owned_parent.table_name = parent.relname
    WHERE fk.contype = 'f' AND fk.conparentid = 0
    ORDER BY child_schema.nspname, child.relname, fk.conname
  LOOP
    EXECUTE pg_catalog.format('ALTER TABLE %I.%I DROP CONSTRAINT %I', dependency.schema_name, dependency.table_name, dependency.constraint_name);
  END LOOP;
END
$kumon_restore_dependencies$;
`;
}

export async function restoreBackupFile({executable, host, port, user, dbName, tempFile, env}, run = runCommand) {
  // These first two commands never connect to a database. Generate to disk so
  // large dumps do not live in a Node buffer or pass through a shell/parser.
  const {stdout} = await run(executable, ['--list', tempFile], commandOptions(env));
  const tables = archiveRestoreTables(stdout);
  const temporary = await fsp.mkdtemp(path.join(os.tmpdir(), 'kumondb-restore-'));
  const prelude = path.join(temporary, 'dependencies.sql'), sql = path.join(temporary, 'archive.sql');
  try {
    await fsp.writeFile(prelude, restoreDependencyPrelude(tables), {encoding: 'utf8', flag: 'wx'});
    await run(executable, ['--clean', '--if-exists', '--no-owner', '--no-acl', '--file', sql, tempFile], commandOptions(env));
    const generated = await fsp.stat(sql);
    if (!generated.isFile() || generated.size === 0) throw httpError(500, 'เตรียมข้อมูล Restore ไม่สำเร็จ ยังไม่ได้เปลี่ยนฐานข้อมูล');
    const psql = path.join(path.dirname(executable), process.platform === 'win32' ? 'psql.exe' : 'psql');
    return await run(psql, ['--no-psqlrc', '--no-password', '--set=ON_ERROR_STOP=1', '--single-transaction',
      '-h', host, '-p', String(port || 5432), '-U', user, '-d', dbName, '--file', prelude, '--file', sql], commandOptions(env));
  } finally {
    // mkdtemp owns this exact directory; do not remove an archive/user path.
    const relative = path.relative(path.resolve(os.tmpdir()), path.resolve(temporary));
    if (path.dirname(relative) === '.' && relative.startsWith('kumondb-restore-')) {
      await fsp.rm(temporary, {recursive: true, force: true, maxRetries: 3, retryDelay: 100})
        .catch(() => console.warn('ลบไฟล์เตรียม Restore ชั่วคราวไม่สำเร็จ:', temporary));
    }
  }
}
