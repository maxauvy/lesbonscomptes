import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, makeZip } from '../zip.js';

test('crc32 : valeur de référence', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array()), 0);
});

// Relit l'archive avec le répertoire central, comme le ferait un logiciel de décompression.
function readZip(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const end = buf.length - 22;
  assert.equal(dv.getUint32(end, true), 0x06054b50);
  const count = dv.getUint16(end + 10, true);
  let p = dv.getUint32(end + 16, true);
  const out = [];
  for (let i = 0; i < count; i++) {
    assert.equal(dv.getUint32(p, true), 0x02014b50);
    assert.equal(dv.getUint16(p + 8, true) & 0x0800, 0x0800);       // noms UTF-8
    const crc = dv.getUint32(p + 16, true), size = dv.getUint32(p + 20, true), nlen = dv.getUint16(p + 28, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nlen));
    assert.equal(dv.getUint32(local, true), 0x04034b50);
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const data = buf.subarray(start, start + size);
    assert.equal(crc32(data), crc, name);
    out.push({ name, data });
    p += 46 + nlen;
  }
  return out;
}

test('makeZip : noms accentués, texte et binaire, relisible', () => {
  const bin = new Uint8Array([0, 255, 1, 2, 3]);
  const zip = makeZip([{ name: 'LISEZMOI.txt', data: 'Été ✓' }, { name: 'justificatifs/2026-12-01 Cantine (ab).jpg', data: bin }], new Date(2026, 11, 20, 10, 30));
  const files = readZip(zip);
  assert.deepEqual(files.map((f) => f.name), ['LISEZMOI.txt', 'justificatifs/2026-12-01 Cantine (ab).jpg']);
  assert.equal(new TextDecoder().decode(files[0].data), 'Été ✓');
  assert.deepEqual([...files[1].data], [...bin]);
  // Et l'outil système, s'il est là (CI : Ubuntu).
  let unzip = true;
  try { execFileSync('unzip', ['-v'], { stdio: 'ignore' }); } catch { unzip = false; }
  if (unzip) {
    const dir = mkdtempSync(join(tmpdir(), 'lbc-zip-'));
    writeFileSync(join(dir, 'a.zip'), zip);
    execFileSync('unzip', ['-tq', join(dir, 'a.zip')]);
    execFileSync('unzip', ['-q', join(dir, 'a.zip'), '-d', join(dir, 'x')]);
    assert.equal(readFileSync(join(dir, 'x', 'LISEZMOI.txt'), 'utf8'), 'Été ✓');
  }
});
