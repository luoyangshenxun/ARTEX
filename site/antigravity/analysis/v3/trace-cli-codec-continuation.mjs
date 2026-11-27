import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const index = JSON.parse(fs.readFileSync(path.join(root, 'C3-native-index.json')));
const all = JSON.parse(fs.readFileSync(path.join(root, 'C3-functions.json')));
const raw = fs.readFileSync(index.file);
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
assert.equal(hash(raw), 'a3c1da45993afff85849d15c0c0bdfef1eed8d048489f9c03f046ec3f8d3221d');
const off = address => {
  const section = index.sections.find(s => s.offset && address >= s.address && address < s.address + s.bytes);
  return section ? section.offset + address - section.address : null;
};
const va = offset => {
  const section = index.sections.find(s => s.offset && offset >= s.offset && offset < s.offset + s.bytes);
  return section ? section.address + offset - section.offset : null;
};
function encodedName(address) {
  let cursor = off(address);
  if (cursor === null) return null;
  const flags = raw[cursor++];
  function text() {
    let size = 0, shift = 0, value;
    do {
      value = raw[cursor++];
      size += (value & 127) * 2 ** shift;
      shift += 7;
      if (shift > 28) return null;
    } while (value & 128);
    if (size > 8192 || cursor + size > raw.length) return null;
    const result = raw.subarray(cursor, cursor + size).toString('utf8');
    cursor += size;
    return result;
  }
  const name = text();
  return name === null ? null : {address, offset: off(address), flags, name, tag: flags & 2 ? text() : null};
}
function type(address) {
  const at = off(address);
  if (at === null || at + 48 >= raw.length) return null;
  const n = encodedName(index.types + raw.readInt32LE(at + 40));
  if (!n) return null;
  return {address, offset: at, name: n.name, kind: raw[at + 23] & 31, size: Number(raw.readBigUInt64LE(at))};
}
function fields(at) {
  const count = Number(raw.readBigUInt64LE(at + 64));
  const start = off(Number(raw.readBigUInt64LE(at + 56)));
  if (count > 128 || start === null || start + count * 24 > raw.length) return null;
  const out = [];
  for (let i = 0; i < count; i++) {
    const fieldAt = start + i * 24;
    const n = encodedName(Number(raw.readBigUInt64LE(fieldAt)));
    const t = type(Number(raw.readBigUInt64LE(fieldAt + 8)));
    if (!n || !t) return null;
    out.push({name: n.name, offset: Number(raw.readBigUInt64LE(fieldAt + 16)), descriptor_offset: fieldAt, name_offset: n.offset, tag: n.tag, type: t});
  }
  return out;
}
const exactTypes = /^\*?(ccpa\.[A-Za-z]+|continuation\.[A-Za-z]+|protojson\.MarshalOptions|modelapi\.(Response|Usage|UsageMetadata|ToolCall|GenerateOptions)|codeium_common_go_proto\.ChatToolCall|chat_go_proto\.ChatMessagePrompt|v1internal_prediction_service_go_proto\.GenerateContent(Request|Response)|prediction_service_go_proto\.GenerateContent(Response|Response_UsageMetadata|Request)|content_go_proto\.(Content|Part|Part_FunctionCall|FunctionCall|FunctionResponse|Candidate)|tool_go_proto\.Function(Call|Response))$/;
const types = [];
const typeSection = index.sections.find(s => index.types >= s.address && index.types < s.address + s.bytes);
for (let at = off(index.types); at + 80 < typeSection.offset + typeSection.bytes; at += 8) {
  if ((raw[at + 23] & 31) !== 25) continue;
  const t = type(va(at));
  if (!t || !exactTypes.test(t.name)) continue;
  const f = fields(at);
  if (f) types.push({...t, sha256: hash(raw.subarray(at, at + 80)), fields: f});
}
const prefixes = [
  'google3/third_party/jetski/model_api/codecs/ccpa/ccpa.',
  'google3/third_party/jetski/model_api/common/continuation/continuation.',
];
const selected = all.filter(fn =>
  prefixes.some(prefix => fn.name.startsWith(prefix)) ||
  /model_api\/transports\/ccpahttp\/ccpahttp\.MarshalRequest$/.test(fn.name) ||
  /codeassistclient\.\(\*CodeAssistClient\)\.openCCPAContinuationStream/.test(fn.name)
);
const tool = path.resolve(root, '../tools/pe-disasm.exe');
const escaped = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const execution = spawnSync(tool, [index.file, '^(' + selected.map(fn => escaped(fn.name)).join('|') + ')$'], {
  encoding: 'utf8', windowsHide: true, maxBuffer: 48 * 1024 * 1024,
});
assert.equal(execution.status, 0, execution.stderr || execution.error?.message);
const sanitized = execution.stdout.split(/\r?\n/).map(line => line.replace(/ ref=0x.*$/, '')).join('\n');
const disassemblyPath = path.join(root, 'C3-codec-continuation.disasm.txt');
fs.writeFileSync(disassemblyPath, sanitized, 'utf8');
const byAddress = new Map(all.map(fn => [fn.address, fn]));
const byName = new Map(selected.map(fn => [fn.name, fn]));
const functions = [];
let current;
for (const line of sanitized.split('\n')) {
  const header = /^FUNCTION (.+) VA=0x([0-9a-f]+) FILE=(\d+) SIZE=(\d+)$/.exec(line);
  if (header) {
    const fn = byName.get(header[1]);
    assert(fn);
    current = {...fn, sha256: hash(raw.subarray(fn.offset, fn.offset + fn.size)), calls: [], indirect_calls: []};
    functions.push(current);
    continue;
  }
  if (!current) continue;
  const instruction = /^\s+[0-9a-f]+ file=(\d+) (.+?)(?:\s+target=0x([0-9a-f]+)(?: (.*))?)?$/.exec(line);
  if (!instruction || !/\bcall\b/i.test(instruction[2])) continue;
  if (instruction[3]) {
    const address = parseInt(instruction[3], 16);
    const target = byAddress.get(address);
    current.calls.push({instruction_offset: Number(instruction[1]), target: target?.name ?? instruction[4]?.trim() ?? null, target_address: address, target_offset: target?.offset ?? null});
  } else current.indirect_calls.push({instruction_offset: Number(instruction[1]), instruction: instruction[2].trim()});
}
assert.equal(functions.length, selected.length);
let verifiedCalls = 0;
for (const fn of functions) for (const call of fn.calls) {
  assert.equal(raw[call.instruction_offset], 0xe8);
  assert.equal(fn.address + call.instruction_offset - fn.offset + 5 + raw.readInt32LE(call.instruction_offset + 1), call.target_address);
  verifiedCalls++;
}
const output = {
  date: '2026-11-27', sample: 'C3', file: index.file, bytes: raw.length, sha256: hash(raw),
  official_client_executed: false, authenticated_end_to_end_tested: false,
  evidence_levels: {E1: 'runtime capture (none)', E2: 'instruction/branch', E3: 'type/constant', E4: 'inference', E5: 'unresolved'},
  types, functions,
  verified_direct_call_instructions: verifiedCalls,
  unresolved_indirect_call_sites: functions.reduce((n, fn) => n + fn.indirect_calls.length, 0),
  disassembly: {path: disassemblyPath, bytes: Buffer.byteLength(sanitized), sha256: hash(Buffer.from(sanitized)), omitted: 'RIP-relative previews omitted to avoid credential disclosure'},
  tool: {path: tool, sha256: hash(fs.readFileSync(tool)), command: [tool, index.file, '<selected exact symbol regex>'], stderr: execution.stderr, exit_status: execution.status},
};
const outputPath = path.join(root, 'cli-codec-continuation-evidence.json');
fs.writeFileSync(outputPath, JSON.stringify(output, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({output: outputPath, functions: functions.length, verified_calls: verifiedCalls, indirect_sites: output.unresolved_indirect_call_sites, types: types.map(t => ({name: t.name, offset: t.offset, fields: t.fields.map(f => f.name + '@' + f.offset)}))}, null, 2));
