import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
const cwd=process.cwd(),out=path.resolve('site/antigravity/analysis/v3'),root=path.dirname(out);
const tx=path.join(root,'macos/transaction'),scratch=path.join(root,'tools/v3-transaction');
fs.mkdirSync(scratch,{recursive:true});
const live=path.join(out,'antigravity-2.35.2-changes.md'),baseline=path.join(tx,'BASELINE_FILE.md');
const modified=path.join(tx,'MODIFIED_FILE.md'),patch=path.join(tx,'DIFF_FILE.patch');
const verification=path.join(root,'macos/VERIFICATION.txt'),rollback=path.join(tx,'ROLLBACK.sh');
const gitbin='C:/Program Files/Git/usr/bin',slash=s=>s.replaceAll('\\','/'),commands=[];
const sha=b=>createHash('sha256').update(b).digest('hex');
const env={...process.env,PATH:gitbin.replaceAll('/','\\')+';'+process.env.PATH};
function run(label,exe,args,expected=0){
  const r=spawnSync(exe,args,{cwd,env,encoding:'utf8',windowsHide:true,maxBuffer:32*1024*1024});
  const record={label,command:[exe,...args],cwd,stdout:r.stdout??'',stderr:r.stderr??'',exit_status:r.status,spawn_error:r.error?.message??null};
  commands.push(record);
  if(r.status!==expected){
    fs.writeFileSync(path.join(out,'verification-errors.json'),JSON.stringify(commands,null,2)+'\n');
    throw Error(JSON.stringify(record));
  }
  return record;
}
const prior=JSON.parse(fs.readFileSync(path.join(out,'pre-analysis-state.json'),'utf8'));
assert.equal(sha(fs.readFileSync(prior.unchanged_source.path)),prior.unchanged_source.sha256);
const original=fs.readFileSync(baseline),changed=fs.readFileSync(live);
assert.equal(sha(original),'8e30933cc10c763aae28fa07eec7e1749248d819dd2d669f8c1b43a3001bd182');
assert(!original.equals(changed));
fs.writeFileSync(modified,changed);
const probe=path.join(out,'probe-report.mjs'),probeArgs=file=>[probe,file,'--mode','fingerprint'];
const b=run('BASELINE','node',probeArgs(baseline)),m=run('MODIFIED','node',probeArgs(modified));
const d=run('DIFF',gitbin+'/diff.exe',['-U0','--label','antigravity-macos-fingerprint.md','--label','antigravity-macos-fingerprint.md',slash(baseline),slash(modified)],1);
fs.writeFileSync(patch,d.stdout);
const replay=path.join(scratch,'patch-replay.md');
fs.writeFileSync(replay,original);
run('PATCH_REPLAY',gitbin+'/patch.exe',['--binary','--batch','--forward',slash(replay),slash(patch)]);
assert(fs.readFileSync(replay).equals(changed),'patch reconstruction');
const restored=path.join(scratch,'rollback-copy.md');
fs.writeFileSync(restored,changed);
run('ROLLBACK_SCRIPT',gitbin+'/sh.exe',[slash(rollback),slash(restored)]);
const r=run('ROLLBACK','node',probeArgs(restored));
assert.equal(sha(fs.readFileSync(restored)),sha(original),'rollback pristine hash');
assert.equal(r.stdout,b.stdout,'rollback observable result');
fs.writeFileSync(modified,changed);
const resultFile=path.join(out,'verification-results.json');
fs.writeFileSync(resultFile,JSON.stringify({status:'in_progress',date:'2026-11-26',commands},null,2)+'\n');
const v=run('OFFLINE_VALIDATION','node',[path.join(out,'validate-deliverables.mjs')]);
const g=run('GIT_WHITESPACE','git',['diff','--check','--','site/antigravity']);
const marker='\n\n[ROUND_V3_2026-11-26]\n';
const ledger=marker+
  `ACTIVE_OBJECT: ${root}\nSOURCE_REPORT_UNCHANGED: ${prior.unchanged_source.path}\nMODIFIED_REPORT: ${live}\n`+
  'CHANGED_FIELDS: app_version/CL; generation codec/transport; thinkingLevel enum condition; conversation UUID normalization; conditional quota headers; response schema.\n'+
  'PROBE_SCOPE: Parse report UA only. No official client runtime or network behavior was tested.\n'+
  commands.map(c=>`LABEL: ${c.label}\nCOMMAND_JSON: ${JSON.stringify(c.command)}\nINPUT: ${['BASELINE','MODIFIED','ROLLBACK'].includes(c.label)?'--mode fingerprint':'see command JSON'}\nEXIT_STATUS: ${c.exit_status}\nSTDOUT_BEGIN\n${c.stdout}STDOUT_END\nSTDERR_BEGIN\n${c.stderr}STDERR_END\n`).join('\n')+
  `BASELINE_SHA256=${sha(original)}\nMODIFIED_SHA256=${sha(changed)}\nRESTORED_SHA256=${sha(fs.readFileSync(restored))}\nPATCH_REPLAY_MATCH=true\nROLLBACK_MATCH=true\nREAPPLY_MATCH=true\nOFFICIAL_CLIENT_EXECUTED=false\n`;
fs.writeFileSync(verification,fs.readFileSync(verification,'utf8').split(marker)[0]+ledger);
const roles={MODIFIED_FILE:modified,DIFF_FILE:patch,VERIFICATION:verification,ROLLBACK:rollback},reopened={};
for(const [role,file]of Object.entries(roles)){
  const bytes=fs.readFileSync(file);reopened[role]={path:file,bytes:bytes.length,sha256:sha(bytes)};
}
const result={
  date:'2026-11-26',target:root,changed_report:live,status:'pass',
  source_report_preserved:prior.unchanged_source,
  original_baseline:{path:baseline,bytes:original.length,sha256:sha(original)},
  commands,behaviors:{BASELINE:JSON.parse(b.stdout),MODIFIED:JSON.parse(m.stdout),ROLLBACK:JSON.parse(r.stdout)},
  patch_reconstructs_modified:true,restored_hash_equals_original:true,reapplied_modified:true,
  official_client_executed:false,roles_reopened:reopened,verification_result:JSON.parse(v.stdout),
  corrected_errors:[
    {source:'fetch-latest.mjs initial fetch range downloader',exit_status:1,error:'TimeoutError while downloading 8 MiB ranges',correction:'Use curl range downloader with bounded connection/body retries'},
    {source:'curl.exe 8 MiB range attempt',exit_status:56,error:'Recv failure: Connection was reset',correction:'Reduce ranges to 1 MiB; final three samples verified against manifest SHA-512'},
    {source:'PowerShell piped inline changelog generator',exit_status:0,error:'Chinese literal text was converted to question marks by the pipeline encoding',correction:'Regenerated through the UTF-8 collect-changelog.mjs source file'},
    {source:'fetch-latest.mjs update source serialization',exit_status:0,error:'cli manifest URL key was overwritten by asset URL spread',correction:'Store manifest_url and asset url as separate fields; retain original manifest snapshot'},
  ],
  git:'No commit, push or merge performed in round v3'
};
fs.writeFileSync(resultFile,JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({pass:true,behaviors:result.behaviors,roles_reopened:reopened},null,2));
