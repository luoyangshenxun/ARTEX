import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
const out=path.resolve('site/antigravity/analysis/v3'),root=path.dirname(out);
const facts=JSON.parse(fs.readFileSync(path.join(out,'M3-native-facts.json'),'utf8'));
const native=path.resolve(out,facts.file),raw=fs.readFileSync(native);
const sha=b=>createHash('sha256').update(b).digest('hex');
if(sha(raw)!==facts.sha256)throw Error('Native sample hash changed');
const pattern=String.raw`codeassistclient\.(hasConfiguredProxyEnv|isProxyStrictSSLDisabled|resolveProxyEnvState|dynamicEnvProxy|cloudCodeProxyFunc\.func1|dialThroughProxy)$`;
const dis=spawnSync(path.join(root,'tools/macos-disasm.exe'),[native,pattern],{
  encoding:'utf8',windowsHide:true,maxBuffer:12*1024*1024
});
if(dis.status!==0)throw Error(dis.stderr||dis.error?.message);
fs.writeFileSync(path.join(out,'M3-proxy.disasm.txt'),dis.stdout);
const functions=[];
for(const block of dis.stdout.split(/(?=^FUNCTION )/m)){
  const lines=block.split(/\r?\n/),header=lines[0];
  const m=header.match(/^FUNCTION (.*?) VA=.*? FILE=(\d+) SIZE=(\d+)/);
  if(!m)continue;
  const offset=Number(m[2]),bytes=Number(m[3]);
  const selected=lines.filter(l=>/target=.*(Getenv|FromEnvironment|proxy|Proxy)|ref=.*(HTTP_PROXY|HTTPS_PROXY|http_proxy|https_proxy|ALL_PROXY|all_proxy|NO_PROXY|no_proxy|AGY_LLM_GATEWAY_PROXY_URL|STRICT|strict|socks)/.test(l))
    .map(l=>l.replace(/ref=(.*?file=\d+).*/,'ref=$1'));
  functions.push({symbol:m[1],offset,bytes,sha256:sha(raw.subarray(offset,offset+bytes)),selected_instructions:selected});
  console.log(header);
  for(const line of selected)console.log(line);
}
if(functions.length!==6)throw Error('Expected six native proxy functions');
const environmentLiterals=[
  ['AGY_LLM_GATEWAY_PROXY_URL',57724150],['HTTPS_PROXY',56643532],['https_proxy',56643543],
  ['HTTP_PROXY',56538709],['http_proxy',56538719],['ALL_PROXY',56438594],['all_proxy',56438603],
  ['NO_PROXY',56344129],['no_proxy',56344137],
].map(([name,offset])=>{
  if(raw.subarray(offset,offset+name.length).toString()!==name)throw Error('Environment literal mismatch '+name);
  return {name,offset,bytes:name.length};
});
const sourceRoot=path.join(root,'unpacked/macos-app-2.35.2/asar'),sources=[];
for(const [file,symbol,needles]of [
  ['dist/remote/transport.js','sshProxyConfig / routeSessionThroughSsh',
    ['function sshProxyConfig','mode: \'fixed_servers\'','socks5://127.0.0.1:','proxyBypassRules: \'<-loopback>\'','ses.setProxy','ses.closeAllConnections']],
  ['dist/remote/connectionInputs.js','ConnectionInputs.resolveArtifacts',['Electron\'s fetch: it honors the system proxy','electron_1.net.fetch']],
  ['dist/remote/sshArgs.js','buildControlSshArgs',['function buildControlSshArgs','127.0.0.1:${socksPort}']],
]){
  const full=path.join(sourceRoot,file),b=fs.readFileSync(full);
  const locations=needles.map(needle=>({needle,offset:b.indexOf(needle)}));
  if(locations.some(x=>x.offset<0))throw Error('Missing source evidence '+file);
  sources.push({file:path.relative(out,full).replaceAll('\\','/'),symbol,level:'E3',bytes:b.length,sha256:sha(b),locations});
}
const tx=path.join(root,'macos/transaction'),probe=path.join(out,'probe-report.mjs'),commands=[];
for(const [label,file]of [
  ['BASELINE',path.join(tx,'BASELINE_FILE.md')],
  ['MODIFIED',path.join(tx,'MODIFIED_FILE.md')],
  ['ROLLBACK',path.join(root,'tools/v3-transaction/rollback-copy.md')],
]){
  const args=[probe,file,'--mode','fingerprint'];
  const r=spawnSync('node',args,{encoding:'utf8',windowsHide:true});
  const record={label,command:['node',...args],stdout:r.stdout??'',stderr:r.stderr??'',exit_status:r.status};
  commands.push(record);if(r.status!==0)throw Error(JSON.stringify(record));
}
const roles={};
for(const [role,file]of Object.entries({
  MODIFIED_FILE:path.join(tx,'MODIFIED_FILE.md'),DIFF_FILE:path.join(tx,'DIFF_FILE.patch'),
  VERIFICATION:path.join(root,'macos/VERIFICATION.txt'),ROLLBACK:path.join(tx,'ROLLBACK.sh')
})){
  const b=fs.readFileSync(file);roles[role]={path:file,bytes:b.length,sha256:sha(b)};
}
const result={date:'2026-11-26',scope:'Proxy comparison supplement; original report transaction roles preserved',
  sample:'M3 Hub 2.35.2 macOS arm64',native_sha256:sha(raw),official_client_executed:false,
  functions,environment_literals:environmentLiterals,sources,
  subway_source:'User-provided f314f5d7 excerpts; no current Subway proxy implementation present',
  report_probes:commands,roles_reopened:roles,
  corrected_errors:[
    {source:'rg against guessed dist/lsManager.js',exit_status:1,error:'file not found',correction:'Enumerated packaged dist files; actual file is languageServer.js'},
    {source:'PowerShell inline node regex command',exit_status:1,error:'PowerShell ParserError from embedded quote escaping',correction:'Moved the static analysis command into this UTF-8 script'},
    {source:'Node JSON.parse on PowerShell-redirected validator stdout',exit_status:1,error:'UTF-16LE BOM and NUL bytes were decoded as UTF-8',correction:'Decode the scratch stdout using its UTF-16LE BOM; capture future subprocess output directly as UTF-8'}
  ]};
fs.writeFileSync(path.join(out,'proxy-comparison-evidence.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({functions:functions.length,sources:sources.length,behaviors:commands.map(x=>({label:x.label,stdout:x.stdout,exit_status:x.exit_status})),roles_reopened:roles},null,2));
