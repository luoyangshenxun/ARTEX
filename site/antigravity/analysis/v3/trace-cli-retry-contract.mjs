import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const index = JSON.parse(fs.readFileSync(path.join(root, 'C3-native-index.json')));
const all = JSON.parse(fs.readFileSync(path.join(root, 'C3-functions.json')));
const bytes = fs.readFileSync(index.file);
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
assert.equal(hash(bytes), 'a3c1da45993afff85849d15c0c0bdfef1eed8d048489f9c03f046ec3f8d3221d');
const off = address => {
  const s = index.sections.find(s => s.offset && address >= s.address && address < s.address + s.bytes);
  assert(s, `Unmapped address ${address}`);
  return s.offset + address - s.address;
};
const va = offset => {
  const s = index.sections.find(s => s.offset && offset >= s.offset && offset < s.offset + s.bytes);
  assert(s);
  return s.address + offset - s.offset;
};
const byAddress = new Map(all.map(f => [f.address, f]));
function name(address) {
  let p = off(address) + 1, n = 0, shift = 0, c;
  do {
    c = bytes[p++];
    n += (c & 127) * 2 ** shift;
    shift += 7;
    assert(shift <= 28);
  } while (c & 128);
  assert(n <= 8192);
  return bytes.subarray(p, p + n).toString('utf8');
}
function typeName(address) {
  return name(index.types + bytes.readInt32LE(off(address) + 40));
}
function table(offset, count) {
  const interfaceAddress = Number(bytes.readBigUInt64LE(offset));
  const concreteAddress = Number(bytes.readBigUInt64LE(offset + 8));
  const interfaceOffset = off(interfaceAddress);
  const methodOffset = off(Number(bytes.readBigUInt64LE(interfaceOffset + 56)));
  assert.equal(Number(bytes.readBigUInt64LE(interfaceOffset + 64)), count);
  const methods = Array.from({length: count}, (_, i) => {
    const address = Number(bytes.readBigUInt64LE(offset + 24 + i * 8));
    const method = byAddress.get(address);
    return {
      name: name(index.types + bytes.readInt32LE(methodOffset + i * 8)),
      slot: 24 + i * 8, address, function: method?.name ?? null, offset: method?.offset ?? null,
    };
  });
  return {offset, interface: typeName(interfaceAddress), concrete: typeName(concreteAddress), methods};
}
const selected = all.filter(fn =>
  fn.name.startsWith('google3/third_party/jetski/model_api/transports/transports.') ||
  /model_api\/transports\/ccpahttp\/ccpahttp\.(?:\(\*Transport\)\.ClassifyTransportError|httpErrorFromResponse|normalizeHTTPError|normalizeCallError)/.test(fn.name) ||
  /codeassistclient\.\(\*ccpaHTTPTransport\)\.ClassifyTransportError/.test(fn.name) ||
  /cortex\/utils\/utils\.(?:ClassifyAPIErrorStrictMidStream|isRetryableAPIError|isMidStreamError|classifyMidStreamRetry|ExtractRetryDelayFromError)$/.test(fn.name) ||
  /common\/continuation\/continuation\./.test(fn.name)
);
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tool = path.resolve(root, '../tools/pe-disasm.exe');
const execution = spawnSync(tool, [index.file, '^(' + selected.map(f => escape(f.name)).join('|') + ')$'], {
  encoding: 'utf8', windowsHide: true, maxBuffer: 48 * 1024 * 1024,
});
assert.equal(execution.status, 0, execution.stderr || execution.error?.message);
const text = execution.stdout.split(/\r?\n/).map(l => l.replace(/ ref=0x.*$/, '')).join('\n');
const disassemblyPath = path.join(root, 'C3-retry-contract.disasm.txt');
fs.writeFileSync(disassemblyPath, text, 'utf8');
const byName = new Map(selected.map(fn => [fn.name, fn]));
const functions = [];
let current;
for (const line of text.split('\n')) {
  const h = /^FUNCTION (.+) VA=0x([0-9a-f]+) FILE=(\d+) SIZE=(\d+)$/.exec(line);
  if (h) {
    const fn = byName.get(h[1]);
    assert(fn);
    current = {...fn, sha256: hash(bytes.subarray(fn.offset, fn.offset + fn.size)), calls: [], indirect_calls: []};
    functions.push(current);
    continue;
  }
  const m = /^\s+[0-9a-f]+ file=(\d+) (.+?)(?:\s+target=0x([0-9a-f]+)(?: (.*))?)?$/.exec(line);
  if (!m || !current || !/\bcall\b/i.test(m[2])) continue;
  if (m[3]) {
    const address = parseInt(m[3], 16), fn = byAddress.get(address), at = Number(m[1]);
    assert.equal(bytes[at], 0xe8);
    assert.equal(current.address + at - current.offset + 5 + bytes.readInt32LE(at + 1), address);
    current.calls.push({instruction_offset: at, target: fn?.name ?? m[4]?.trim(), target_address: address, target_offset: fn?.offset ?? null});
  } else current.indirect_calls.push({instruction_offset: Number(m[1]), instruction: m[2].trim()});
}
assert.equal(functions.length, selected.length);
const transportTable = table(205650872, 3);
assert.equal(transportTable.concrete, '*codeassistclient.ccpaHTTPTransport');
assert.equal(transportTable.methods.find(m => m.slot === 24).offset, 38876512);
function functionValue(offset) {
  const address = Number(bytes.readBigUInt64LE(offset));
  const fn = byAddress.get(address);
  assert(fn, `Function value @ ${offset}`);
  return {offset, address, function: fn.name, function_offset: fn.offset};
}
const functionValues = [functionValue(205911224)];
const literalStrings = [
  [75368165, 17], [76033534, 26], [77119445, 66], [76524369, 38],
].map(([offset, count]) => ({offset, bytes: count, value: bytes.subarray(offset, offset + count).toString('utf8')}));
const primitives = [];
for (const offset of [221052896, 221052032, 221052912]) {
  const dataAddress = Number(bytes.readBigUInt64LE(offset + 8));
  const dataOffset = off(dataAddress);
  const stringAddress = Number(bytes.readBigUInt64LE(dataOffset));
  const size = Number(bytes.readBigUInt64LE(dataOffset + 8));
  assert(size > 0 && size < 128);
  primitives.push({interface_value_offset: offset, error_data_offset: dataOffset, string_offset: off(stringAddress), value: bytes.subarray(off(stringAddress), off(stringAddress) + size).toString('utf8')});
}
const result = {
  date: '2026-11-27', sample: 'C3', file: index.file, sha256: hash(bytes),
  official_client_executed: false, authenticated_end_to_end_tested: false,
  functions, verified_direct_calls: functions.reduce((n, f) => n + f.calls.length, 0),
  indirect_sites: functions.reduce((n, f) => n + f.indirect_calls.length, 0),
  transport_table: transportTable, function_values: functionValues,
  budget_error_literals: literalStrings, error_primitives: primitives,
  disassembly: {path: disassemblyPath, bytes: Buffer.byteLength(text), sha256: hash(Buffer.from(text))},
  tool: {path: tool, sha256: hash(fs.readFileSync(tool)), exit_status: execution.status, stderr: execution.stderr},
};
fs.writeFileSync(path.join(root, 'cli-retry-contract-evidence.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({
  functions: functions.length, calls: result.verified_direct_calls, indirect: result.indirect_sites,
  transport_table: transportTable, function_values: functionValues,
  budget_error_literals: literalStrings, error_primitives: primitives,
}, null, 2));
