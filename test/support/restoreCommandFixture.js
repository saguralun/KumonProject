import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';

export const restoreInput = {executable: 'fake-pg_restore', host: 'fixture.invalid', port: 5544,
  user: 'fixture-user', dbName: 'fixture-target', tempFile: 'fixture.backup', env: {PGPASSWORD: 'fixture-password'}};
export const restoreListing = `; Synthetic archive, no student data
1; 1259 1 TABLE kumon role_master fixture_owner
2; 1259 2 TABLE kumon role_permission fixture_owner
3; 0 1 TABLE DATA kumon role_master fixture_owner
4; 2606 3 FK CONSTRAINT kumon role_permission fk_role_permission_role fixture_owner
`;

export function restoreCommandFixture({failStage, listing = restoreListing, emptySql = false, skipSql = false} = {}) {
  const calls = [];
  let directory;
  async function run(executable, args, options) {
    const stage = args.includes('--list') ? 'list' : args.includes('--clean') ? 'generate' : 'apply';
    calls.push({executable, args, options, stage});
    if (stage === 'generate') directory = path.dirname(args[args.indexOf('--file') + 1]);
    if (stage === failStage) throw Object.assign(Error(`Synthetic ${stage} failure`), {stderr: `Synthetic ${stage} failure`});
    if (stage === 'list') return {stdout: listing};
    if (stage === 'generate') {
      if (!skipSql) await fs.writeFile(args[args.indexOf('--file') + 1], emptySql ? '' : '-- Synthetic SQL only\nSELECT 1;\n');
      return {stdout: ''};
    }
    assert.equal(stage, 'apply');
    assert.match(executable, /psql(?:\.exe)?$/);
    return {stdout: 'Synthetic commit'};
  }
  return {calls, run, directory: () => directory};
}
