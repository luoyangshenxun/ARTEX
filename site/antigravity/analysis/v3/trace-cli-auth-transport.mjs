import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';

const root = path.resolve('site/antigravity/analysis/v3');
const index = JSON.parse(fs.readFileSync(path.join(root, 'C3-native-index.json'), 'utf8'));
const all = JSON.parse(fs.readFileSync(path.join(root, 'C3-functions.json'), 'utf8'));
const raw = fs.readFileSync(index.file);
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
assert.equal(hash(raw), index.sha256);
const byAddress = new Map(all.map(fn => [fn.address, fn]));
const codeassist = 'google3/third_party/jetski/language_server/code_assist_client/codeassistclient.';
const authclient = 'google3/third_party/jetski/language_server/auth_client/authclient.';
const cliauth = 'google3/third_party/jetski/cli/backend/auth/auth.';
const backend = 'google3/third_party/jetski/cli/backend/backend.';
const acp = 'google3/third_party/jetski/cli/acp/server/server.';
const ls = 'google3/third_party/jetski/language_server/language_server.';
const oauth = 'google3/third_party/golang/oauth2/oauth2.';
const selected = new Map();
const add = fn => selected.set(fn.name, fn);
const selectedSuffixes = {
  [codeassist]: [
    'New', 'NewCodeAssistClient', 'NewAntigravityHubAuthProvider',
    '(*AntigravityHubAuthProvider).GetTokenSource',
    '(*AntigravityHubAuthProvider).SetTokenInfo',
    '(*AntigravityHubAuthProvider).SetTokenSource',
    '(*AntigravityHubAuthProvider).GetHTTPClient',
    '(*AntigravityHubAuthProvider).SetHTTPHeaders',
    '(*AntigravityHubAuthProvider).UpdateEndpointURL',
    '(*CodeAssistClient).GetOAuthToken',
    '(*CodeAssistClient).GenerateStream',
    '(*CodeAssistClient).GenerateContent',
    '(*CodeAssistClient).openStreamGenerateContent',
    '(*CodeAssistClient).openStreamGenerateContentWithOptions',
    '(*CodeAssistClient).newCCPAHTTPTransport',
    '(*CodeAssistClient).openCCPAContinuationStream',
    '(*CodeAssistClient).setHeaders',
    '(*CodeAssistClient).getHTTPClient',
    '(*CodeAssistClient).updateTokenSource',
    '(*CodeAssistClient).FetchAvailableModels',
    '(*CodeAssistClient).LoadCodeAssist',
    '(*CodeAssistClient).OnboardUser',
    '(*CodeAssistClient).dispatchGenerate',
    '(*KeyringTokenStorage).LoadToken',
    '(*KeyringTokenStorage).SaveToken',
    '(*fileTokenStorage).LoadToken',
    '(*fileTokenStorage).SaveToken',
    '(*compositeTokenStorage).LoadToken',
    '(*compositeTokenStorage).SaveToken',
    'CreateCloudCodeHTTPClient', 'getOAuth2Config', 'sharedCloudCodeTransport',
    'newCloudCodeTransport', 'newHTTPTransport', 'defaultProxyFunc', 'userAgent',
    'resolveProxyEnvState', '(*oauthTransport).RoundTrip',
  ],
  [authclient]: [
    'NewAuthClient', 'getOAuthConfig',
    '(*AuthClient).Login', '(*AuthClient).acquireLoginToken',
    '(*AuthClient).persistLoginTokenLocked',
    '(*AuthClient).applyStoredToken', '(*AuthClient).normalizeStoredToken',
    '(*AuthClient).Refresh', '(*AuthClient).GetAuthStatus',
    '(*AuthClient).validateCurrentAuthWithCause',
    '(*AuthClient).syncTokenFromStorage',
  ],
  [acp]: [
    'Serve', 'bootBackend', '(*Server).bootWithBootMuHeld',
    '(*Server).handleAuthenticate', '(*Server).handleSessionNew',
    '(*Server).handleSessionPrompt', '(*Server).promptTurn',
    '(*Server).requireAuth',
  ],
  [backend]: [
    'New', 'Boot', 'NewServerBackend', '(*ServerBackend).applyAuthResult', '(*ServerBackend).loginTokenSource',
    '(*ServerBackend).Authenticate', '(*ServerBackend).EnsureAuthenticated',
  ],
  [ls]: [
    '(*Server).GetHubOAuthAccessToken', '(*Server).GetAuthStatus',
    '(*Server).GenerateContent',
    'isLoopbackListener', 'matchesBoundServerOrigin',
  ],
  [oauth]: [
    '(*Config).Exchange', '(*Config).TokenSource',
    '(*tokenRefresher).Token', '(*reuseTokenSource).Token',
    '(*Transport).RoundTrip', '(*Token).SetAuthHeader', 'NewClient',
    'retrieveToken', '(*Token).Valid', '(*Token).expired',
  ],
};
for (const fn of all) {
  for (const [prefix, suffixes] of Object.entries(selectedSuffixes)) {
    if (fn.name.startsWith(prefix) && suffixes.includes(fn.name.slice(prefix.length))) add(fn);
  }
  if (fn.name.startsWith(cliauth) && !/(deferwrap|gowrap|-fm$)/.test(fn.name)) add(fn);
  if (fn.name.startsWith(codeassist) &&
      /(?:\(\*CLIAuthProvider\)|\(\*refreshingTokenSource\)|\(\*CodeAssistClient\)\.newCCPAHTTPTransport\.func\d)/.test(fn.name) &&
      !/deferwrap|-fm$/.test(fn.name)) add(fn);
  if (/oauth2\/internal\/internal\.(newTokenRequest|RetrieveToken|doTokenRoundTrip)$/.test(fn.name)) add(fn);
  if (/webchannel\.(goNewHttpRequest|goHttpRequestSend|goHttpRequestAbort)(\.func1)?$/.test(fn.name)) add(fn);
  if (fn.name.startsWith(codeassist) && /\(\*ccpaHTTPTransport\)\.(Stream|Unary|ClassifyTransportError)$/.test(fn.name)) add(fn);
  if (/model_api\/common\/continuation\/continuation\./.test(fn.name) && !/deferwrap|\.func\d/.test(fn.name)) add(fn);
  if (/jetski\/model_api\/transports\/ccpahttp\//.test(fn.name)) add(fn);
  if (/jetski\/model_api\/codecs\/ccpa\/ccpa\.(BuildRequest|MarshalRequest|ComputeRequestID|normalizeConversationID|ConvertResponse|processToolCalls|processToolMessages|attachMasterMessageThoughtSignature|\(\*ResponseStream\)\.(Receive|receiveLocked|Close)|\(\*ccpaWireAdapter\)\.processResponse)$/.test(fn.name)) add(fn);
}
// Exact extra names may be supplied after inspecting the first graph.
const extraNames = process.argv.slice(2);
for (const name of extraNames) {
  const fn = all.find(item => item.name === name);
  if (!fn) throw new Error(`Function not found: ${name}`);
  add(fn);
}
const escapeRE = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pattern = '^(' + [...selected.keys()].map(escapeRE).join('|') + ')$';
const tool = path.resolve('site/antigravity/analysis/tools/pe-disasm.exe');
const run = spawnSync(tool, [index.file, pattern], {encoding: 'utf8', maxBuffer: 96 * 1024 * 1024});
if (run.error) throw run.error;
if (run.status !== 0) throw new Error(`Static disassembler exit ${run.status}: ${run.stderr}`);
// RIP-relative previews can include embedded credentials. Keep instructions,
// addresses and symbol edges; omit all previews before saving or displaying.
const sanitized = run.stdout.split(/\r?\n/).map(line => line.replace(/ ref=0x.*$/, '')).join('\n');
const disassemblyPath = path.join(root, 'C3-auth-transport.disasm.txt');
fs.writeFileSync(disassemblyPath, sanitized, 'utf8');
const nodes = [];
let current = null;
for (const line of sanitized.split('\n')) {
  const header = /^FUNCTION (.+) VA=0x([0-9a-f]+) FILE=(\d+) SIZE=(\d+)$/.exec(line);
  if (header) {
    const fn = selected.get(header[1]);
    assert(fn);
    current = {...fn, sha256: hash(raw.subarray(fn.offset, fn.offset + fn.size)), calls: [], indirect_calls: []};
    nodes.push(current);
    continue;
  }
  if (!current) continue;
  const instruction = /^\s+[0-9a-f]+ file=(\d+) (.+?)(?:\s+target=0x([0-9a-f]+)(?: (.*))?)?$/.exec(line);
  if (!instruction || !/\bcall\b/i.test(instruction[2])) continue;
  if (instruction[3]) {
    const targetAddress = parseInt(instruction[3], 16);
    const target = byAddress.get(targetAddress);
    current.calls.push({
      instruction_offset: Number(instruction[1]),
      target: target?.name ?? instruction[4]?.trim() ?? null,
      target_address: targetAddress,
      target_offset: target?.offset ?? null,
    });
  } else {
    current.indirect_calls.push({instruction_offset: Number(instruction[1]), instruction: instruction[2].trim()});
  }
}
assert.equal(nodes.length, selected.size);
const pe = raw.readUInt32LE(0x3c);
const optional = pe + 24;
assert.equal(raw.readUInt16LE(optional), 0x20b);
const characteristics = raw.readUInt16LE(pe + 22);
const exportRva = raw.readUInt32LE(optional + 112);
const exportSize = raw.readUInt32LE(optional + 116);
const sectionCount = raw.readUInt16LE(pe + 6);
const sectionStart = optional + raw.readUInt16LE(pe + 20);
const sections = Array.from({length: sectionCount}, (_, i) => {
  const at = sectionStart + i * 40;
  return {rva: raw.readUInt32LE(at + 12), bytes: Math.max(raw.readUInt32LE(at + 8), raw.readUInt32LE(at + 16)), file: raw.readUInt32LE(at + 20)};
});
const fileAt = rva => {
  const section = sections.find(section => rva >= section.rva && rva < section.rva + section.bytes);
  assert(section, `No PE section for RVA ${rva}`);
  return section.file + rva - section.rva;
};
const exports = [];
if (exportRva) {
  const at = fileAt(exportRva);
  const count = raw.readUInt32LE(at + 24);
  const names = fileAt(raw.readUInt32LE(at + 32));
  const ordinals = fileAt(raw.readUInt32LE(at + 36));
  const addresses = fileAt(raw.readUInt32LE(at + 28));
  for (let i = 0; i < count; i++) {
    const stringAt = fileAt(raw.readUInt32LE(names + i * 4));
    const name = raw.subarray(stringAt, raw.indexOf(0, stringAt)).toString('ascii');
    const ordinal = raw.readUInt16LE(ordinals + i * 2);
    const rva = raw.readUInt32LE(addresses + ordinal * 4);
    exports.push({name, rva, offset: fileAt(rva)});
  }
}
const graph = {
  date: '2026-11-27',
  sample: 'C3',
  version: 'agy 1.5.18 windows-amd64',
  file: index.file,
  bytes: raw.length,
  sha256: hash(raw),
  official_client_executed: false,
  analysis: 'Static x86-64 disassembly and direct CALL instruction edges',
  portable_executable: {is_dll: Boolean(characteristics & 0x2000), export_directory_rva: exportRva, export_directory_bytes: exportSize, exports},
  relevant_types: [
    ...index.structs.filter(type => /^\*?codeassistclient\.(CLIAuthProvider|AntigravityHubAuthProvider|CodeAssistClient)$/.test(type.name)),
    ...(fs.existsSync(path.join(root, 'C3-runtime-types.json')) ?
      JSON.parse(fs.readFileSync(path.join(root, 'C3-runtime-types.json'), 'utf8')).filter(type =>
        /^\*?(ccpahttp\.(Transport|sseReceiver|idleTimeoutReadCloser)|codeassistclient\.(ccpaHTTPTransport|oauthTransport)|oauth2\.(reuseTokenSource|tokenRefresher)|auth\.savingTokenSource)$/.test(type.name)) : []),
  ],
  tool: {path: tool, sha256: hash(fs.readFileSync(tool)), exit_status: run.status, stderr: run.stderr},
  omitted: 'All RIP-relative string previews, including possible embedded client secrets',
  disassembly: {path: disassemblyPath, bytes: Buffer.byteLength(sanitized), sha256: hash(Buffer.from(sanitized))},
  indirect_edge_policy: 'Indirect CALL sites are recorded, not treated as proven target edges',
  functions: nodes,
};
const outputPath = path.join(root, 'cli-auth-transport-chain.json');
fs.writeFileSync(outputPath, JSON.stringify(graph, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({
  output: outputPath,
  sample_sha256: graph.sha256,
  selected_functions: nodes.length,
  direct_calls: nodes.reduce((sum, fn) => sum + fn.calls.length, 0),
  indirect_calls: nodes.reduce((sum, fn) => sum + fn.indirect_calls.length, 0),
  portable_executable: {is_dll: graph.portable_executable.is_dll, export_count: exports.length},
  official_client_executed: false,
}));
