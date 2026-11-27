import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

const root = path.resolve('site/antigravity/analysis/v3');
const index = JSON.parse(fs.readFileSync(path.join(root, 'C3-native-index.json'), 'utf8'));
const graph = JSON.parse(fs.readFileSync(path.join(root, 'cli-auth-transport-chain.json'), 'utf8'));
const all = JSON.parse(fs.readFileSync(path.join(root, 'C3-functions.json'), 'utf8'));
const raw = fs.readFileSync(index.file);
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
assert.equal(hash(raw), graph.sha256);
const byAddress = new Map(all.map(f => [f.address, f]));
const off = a => {
  const section = index.sections.find(s => s.offset && a >= s.address && a < s.address + s.bytes);
  return section ? section.offset + a - section.address : null;
};
function goName(a) {
  let p = off(a);
  if (p === null) return null;
  p++;
  let n = 0, shift = 0, c;
  do {
    c = raw[p++];
    n += (c & 127) * 2 ** shift;
    shift += 7;
    if (shift > 28) return null;
  } while (c & 128);
  return n < 1000 ? raw.subarray(p, p + n).toString('utf8') : null;
}
function typeName(a) {
  const p = off(a);
  return p === null ? null : goName(index.types + raw.readInt32LE(p + 40));
}
function itabAt(p, methodCount = 1) {
  return {
    offset: p,
    interface: typeName(Number(raw.readBigUInt64LE(p))),
    concrete: typeName(Number(raw.readBigUInt64LE(p + 8))),
    methods: Array.from({length: methodCount}, (_, i) => {
      const address = Number(raw.readBigUInt64LE(p + 24 + i * 8));
      const fn = byAddress.get(address);
      return {itab_byte: 24 + i * 8, address, function: fn?.name ?? null, offset: fn?.offset ?? null};
    }),
  };
}

let checkedEdges = 0;
for (const fn of graph.functions) {
  assert.equal(hash(raw.subarray(fn.offset, fn.offset + fn.size)), fn.sha256, fn.name);
  for (const call of fn.calls) {
    assert.equal(raw[call.instruction_offset], 0xe8, `CALL opcode at ${call.instruction_offset}`);
    const instructionVA = fn.address + call.instruction_offset - fn.offset;
    assert.equal(instructionVA + 5 + raw.readInt32LE(call.instruction_offset + 1), call.target_address);
    checkedEdges++;
  }
}
const requiredEdges = [
  ['GenerateStream', 'BuildRequest', 38873632],
  ['GenerateStream', 'openStreamGenerateContentWithOptions', 38873880],
  ['openStreamGenerateContentWithOptions', 'openCCPAContinuationStream', 38879488],
  ['openCCPAContinuationStream', 'newCCPAHTTPTransport', 38880077],
  ['newCCPAHTTPTransport', 'New', 38875221],
  ['Stream', 'Stream', 38875623],
  ['Stream', 'MarshalRequest', 30493559],
  ['Stream', 'newPostRequest', 30494148],
  ['Stream', 'clientForCall', 30494194],
  ['Stream', 'sendStreamRequestWithIdleTimeout', 30494240],
  ['sendStreamRequestWithIdleTimeout', 'do', 30485210],
  ['MarshalRequest', 'marshal', 30482432],
  ['applyAuthResult', 'SetTokenSource', 47563468],
  ['GetHTTPClient', 'GetTokenSource', 38755692],
  ['RoundTrip', 'SetAuthHeader', 38737838],
  ['completeOAuth.func1.1', 'Exchange', 39624106],
  ['StartInteractive', 'GenerateVerifier', 39598313],
  ['StartInteractive', 'S256ChallengeFromVerifier', 39598381],
  ['Token', 'retrieveToken', 14611991],
  ['doTokenRoundTrip', 'do', 14596281],
  ['Recv', 'parseSSEBlock', 30489856],
];
const anchors = requiredEdges.map(([source, target, offset]) => {
  const fn = graph.functions.find(f => f.calls.some(c => c.instruction_offset === offset));
  const call = fn?.calls.find(c => c.instruction_offset === offset);
  assert(fn?.name.endsWith('.' + source), `Source at ${offset}`);
  assert(call.target?.endsWith('.' + target), `Target at ${offset}`);
  return {source: fn.name, source_offset: fn.offset, instruction_offset: offset, target: call.target, target_offset: call.target_offset};
});

// Resolve the interface rather than guessing indirect targets from symbol names.
const providerField = graph.relevant_types.find(t => t.name === '*codeassistclient.CodeAssistClient')
  .fields.find(f => f.name === 'AuthProvider');
const interfaceAddress = providerField.typeAddress;
const interfaceOffset = off(interfaceAddress);
const methodsOffset = off(Number(raw.readBigUInt64LE(interfaceOffset + 56)));
const methodCount = Number(raw.readBigUInt64LE(interfaceOffset + 64));
const methods = Array.from({length: methodCount}, (_, i) => ({
  itab_byte: 24 + i * 8, name: goName(index.types + raw.readInt32LE(methodsOffset + i * 8)),
}));
const needle = Buffer.alloc(8);
needle.writeBigUInt64LE(BigInt(interfaceAddress));
const providerTables = [];
for (let p = raw.indexOf(needle); p !== -1; p = raw.indexOf(needle, p + 1)) {
  if (p % 8) continue;
  const concrete = typeName(Number(raw.readBigUInt64LE(p + 8)));
  if (!['*codeassistclient.CLIAuthProvider', '*codeassistclient.AntigravityHubAuthProvider'].includes(concrete)) continue;
  const table = itabAt(p, methodCount);
  table.methods = table.methods.map((method, i) => ({...method, name: methods[i].name}));
  providerTables.push(table);
}
const cliTable = providerTables.find(t => t.concrete === '*codeassistclient.CLIAuthProvider');
assert(cliTable);
assert.equal(cliTable.methods.find(m => m.itab_byte === 0x28).offset, 38756192);
assert.equal(cliTable.methods.find(m => m.itab_byte === 0x40).offset, 38755648);
const httpTable = itabAt(205310200);
assert.equal(httpTable.concrete, '*codeassistclient.oauthTransport');
assert.equal(httpTable.methods[0].offset, 38737472);
const hubGateTable = itabAt(205843752);
assert.equal(hubGateTable.concrete, '*codeassistclient.AntigravityHubAuthProvider');

const disassembly = fs.readFileSync(graph.disassembly.path, 'utf8');
assert(!disassembly.includes(' ref=0x'), 'String previews must remain omitted');
const lineAt = at => {
  const line = disassembly.split('\n').find(line => new RegExp(` file=${at} `).test(line));
  assert(line, `Instruction missing: ${at}`);
  return line.trim();
};
const sites = [
  [38874887, /file=39138624$/],
  [38874966, /file=39138464$/],
  [38875045, /file=39138240$/],
  [39138659, /\[rsi\+0x28\]/],
  [39138569, /\[rsi\+0x40\]/],
  [38755891, /file=205310200$/],
  [59897702, /file=205843752$/],
  [59897709, /cmp qword ptr \[rdx\+0x568\], rsi/],
  [38737884, /cmp qword ptr \[rax\+0x10\], 0x191/],
];
const instructionBindings = sites.map(([at, re]) => {
  const line = lineAt(at);
  assert(re.test(line), `Unexpected operands at ${at}`);
  return {instruction_offset: at, instruction: line};
});
const expectedStrings = [
  [76418396, 'https://cloudcode-pa.googleapis.com'],
  [74466734, '%s/%s:%s'],
  [74164866, 'alt'],
  [74164869, 'sse'],
  [75676321, 'streamGenerateContent'],
  [76345385, 'enable-remote-local-browser-hands'],
];
const strings = expectedStrings.map(([offset, expected]) => {
  const bytes = Buffer.from(expected);
  assert(raw.subarray(offset, offset + bytes.length).equals(bytes));
  return {offset, bytes: bytes.length, value: expected};
});
const result = {
  date: '2026-11-27',
  sample: 'C3',
  sample_sha256: graph.sha256,
  official_client_executed: false,
  authenticated_end_to_end_tested: false,
  runtime_hook_or_bridge_invoked: false,
  verification_kind: 'Raw-byte direct CALL verification, Go interface/itab decoding and selected instruction operands',
  verified_functions: graph.functions.length,
  verified_direct_call_instructions: checkedEdges,
  unresolved_indirect_call_sites: graph.functions.reduce((n, f) => n + f.indirect_calls.length, 0),
  anchors,
  auth_provider_interface: {address: interfaceAddress, offset: interfaceOffset, methods},
  provider_tables: providerTables,
  http_roundtripper: httpTable,
  hub_token_rpc_concrete_type_gate: hubGateTable,
  instruction_bindings: instructionBindings,
  strings,
  limitations: [
    'Interface tables establish conditional dispatch for the identified concrete type; they are not an execution trace.',
    'The selected calls are not an exhaustive whole-program graph. Unresolved callbacks remain explicit.',
    'OAuth redirects, credentials, refresh HTTP and generation HTTP were not executed.',
  ],
};
const output = path.join(root, 'cli-auth-transport-interface-evidence.json');
fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({
  output, verified_functions: result.verified_functions,
  verified_direct_call_instructions: checkedEdges, anchors: anchors.length,
  provider_tables: providerTables.length, instruction_bindings: instructionBindings.length,
  official_client_executed: false, authenticated_end_to_end_tested: false,
}));
