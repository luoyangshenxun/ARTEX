import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
const out=path.resolve('site/antigravity/analysis/v3');
const read=f=>JSON.parse(fs.readFileSync(path.join(out,f),'utf8'));
const sha=(b,algorithm='sha256')=>createHash(algorithm).update(b).digest('hex');
const checks=[],cache=new Map();
const bytes=f=>{
  const absolute=path.resolve(out,f);
  if(!cache.has(absolute))cache.set(absolute,fs.readFileSync(absolute));
  return cache.get(absolute);
};
const pass=(name,details={})=>checks.push({name,pass:true,...details});
const {samples}=read('samples.json');
for(const id of ['W3','M3','C3']){
  const s=samples[id],installer=fs.readFileSync(path.resolve(out,s.file));
  assert.equal(installer.length,s.size,id+' installer bytes');
  assert.equal(sha(installer),s.sha256,id+' installer SHA-256');
  assert.equal(sha(installer,'sha512'),s.expected_sha512,id+' installer SHA-512');
  const n=bytes(s.native.file);
  assert.equal(n.length,s.native.bytes,id+' native bytes');
  assert.equal(sha(n),s.native.sha256,id+' native SHA-256');
  const cl=s.native.cl;
  assert.equal(n.subarray(cl.dataOffset,cl.dataOffset+cl.length).toString(),cl.value,id+' exact CL bytes');
  assert.equal(cl.value,id==='C3'?'1030252320':'1029311855');
  if(id!=='C3'){
    const yml=fs.readFileSync(path.join(out,id==='W3'?'latest-x64-win.yml':'latest-arm64-mac.yml'),'utf8');
    assert(yml.includes(s.url));assert.equal(Buffer.from(s.expected_sha512,'hex').toString('base64'),yml.match(/sha512:\s*(\S+)/)[1]);
  }else{
    const m=read('cli-manifest-windows-amd64.json');
    assert.equal(m.url,s.url);assert.equal(m.sha512,s.expected_sha512);
  }
  pass('sample_'+id,{version:s.version,cl:cl.value,installer_sha256:s.sha256,native_sha256:s.native.sha256});
}
const sources=read('update-sources.json');
assert.equal(sources.cli.manifest_url,'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/windows_amd64.json');
for(const m of sources.manifests){
  const b=fs.readFileSync(path.join(out,m.channel+'.yml'));
  assert.equal(sha(b),m.manifest_sha256);assert.equal(m.version,'2.35.2');
}
for(const source of sources.references){
  const b=bytes(source.file);assert.equal(sha(b),source.sha256);assert.equal(b.length,source.bytes);
}
const changes=read('changelog-summary.json');
for(const release of changes.releases){
  const text=bytes(changes.source_file).subarray(release.offset,release.offset+release.bytes).toString();
  assert(text.includes(`id="rel-${release.product}-${release.version}"`));
  assert(text.includes(release.date));
}
pass('primary_source_snapshots',{channels:sources.manifests.length,changelog_entries:changes.releases.length});
const {evidence}=read('evidence-catalog.json'),ids=new Set();
for(const e of evidence){
  assert(!ids.has(e.id),'duplicate evidence '+e.id);ids.add(e.id);
  const b=bytes(e.file);
  assert(e.offset>=0&&e.offset+e.bytes<=b.length,e.id+' region bounds');
  if(e.sha256)assert.equal(sha(b.subarray(e.offset,e.offset+e.bytes)),e.sha256,e.id+' SHA-256');
  for(const o of e.instruction_offsets??[]){
    assert(o>=0&&o+4<=b.length,e.id+' instruction bounds');
    // CL records identify a global Go string; atoi instruction is elsewhere.
    if(!e.id.startsWith('CL-'))assert(o>=e.offset&&o<e.offset+e.bytes,e.id+' instruction function bounds');
  }
  for(const l of e.locations??[])assert(l.offset>=0&&b.subarray(l.offset,l.offset+Buffer.byteLength(l.needle)).toString()===l.needle,e.id+' source location');
}
pass('evidence_regions',{count:evidence.length});
const schemas=read('M3-schemas.json').schemas,windows=read('W3-schemas.json').schemas;
assert.equal(schemas.length,5);
for(const s of schemas)assert.equal(windows.find(x=>x.file===s.file)?.sha256,s.sha256);
const schemaDiff=read('schema-diff.json');
assert(schemaDiff.schemas.every(s=>s.windows_macos_descriptor_equal&&s.selected_request_messages_equal));
assert(schemaDiff.schemas.find(s=>s.file.endsWith('/model_configs.proto')).messages.added.ModelVariantList);
assert(schemaDiff.schemas.find(s=>s.file.endsWith('/prediction_service.proto')).messages.added['GenerateContentResponse.Metadata.SafetySignals.IntrospectionScores']);
pass('schema_comparison',{cross_platform_descriptors:5,selected_request_definitions_equal:true});
const types=read('serialization-types.json');
assert.deepEqual(types.pointer_offsets,[40,168,272,24]);
assert.equal(types.checked_field,'request.generationConfig.thinkingConfig.thinkingLevel');
const n=bytes(types.file);
for(const type of [...types.chain,...types.signatures]){
  for(const field of type.fields){
    const at=field.descriptor_offset;
    assert.equal(Number(n.readBigUInt64LE(at+16)),field.offset,type.name+'.'+field.name+' offset');
    assert.equal(Number(n.readBigUInt64LE(at+8)),field.type.address,type.name+'.'+field.name+' type pointer');
  }
}
pass('wire_type_pointer_chain',{checked_field:types.checked_field,offsets:types.pointer_offsets});
const profile=read('antigravity-hub-profiles.json');
assert.equal(profile.profiles.length,2);
for(const p of profile.profiles){
  assert.equal(p.app_version,'2.35.2');assert.equal(p.cl,'1029311855');
  assert.equal(p.ua,`antigravity/hub/2.35.2 (aidev_client; os_type=${p.os_type}; arch=${p.arch}; cl=1029311855)`);
  assert.equal(p.requests.generation.serializer.enum_number_condition.field,types.checked_field);
  assert.equal(p.requests.generation.serializer.enum_number_condition.operator,'>');
  assert.equal(p.requests.generation.serializer.enum_number_condition.value,4);
  assert.deepEqual(p.requests.loadCodeAssist.metadata,{ideType:'ANTIGRAVITY'});
  assert.deepEqual(p.requests.onboardUser.metadata,{ideType:'ANTIGRAVITY'});
  assert.equal(p.metadata_platform_emitted,false);
  assert.equal(p.requests.generation.userPromptId.emitted,false);
  assert.equal(p.oauth.pkce,'S256');assert.equal(p.oauth.scopes.length,6);
  assert(p.oauth.scopes.includes('https://www.googleapis.com/auth/aicode'));
  assert.equal(p.runtime_capture,false);assert.equal(p.ready_as_unconditional_constants,false);
  for(const ref of p.evidence_refs)assert(ids.has(ref),'unknown evidence '+ref);
}
const sourceDiff=read('source-diff.json');
assert(sourceDiff.personal_business_wif_client_scope_block_identical);
assert(sourceDiff.secret_hash_inventory_equal);
pass('conditional_profiles',{count:2,oauth_config_unchanged:true});
const prior=read('pre-analysis-state.json');
const original=fs.readFileSync(prior.unchanged_source.path);
assert.equal(sha(original),prior.unchanged_source.sha256,'v2 source report changed');
const baseline=path.resolve(out,'../macos/transaction/BASELINE_FILE.md');
assert.equal(sha(fs.readFileSync(baseline)),'8e30933cc10c763aae28fa07eec7e1749248d819dd2d669f8c1b43a3001bd182');
pass('previous_reports_preserved',{v2_sha256:sha(original)});
const files=new Set([
  ...execFileSync('git',['ls-files','--others','--exclude-standard','--','site/antigravity'],{encoding:'utf8'}).trim().split(/\r?\n/),
  ...execFileSync('git',['diff','--name-only','--','site/antigravity'],{encoding:'utf8'}).trim().split(/\r?\n/)
].filter(Boolean));
let jsonFiles=0;
for(const file of files){
  if(!fs.statSync(file).isFile())continue;
  assert(!/\.(exe|zip|dmg|7z|asar|dll)$/i.test(file),'vendor binary in publishable set '+file);
  const b=fs.readFileSync(file),text=b.toString('utf8');
  assert(Buffer.from(text,'utf8').equals(b),'invalid UTF-8 '+file);
  assert(!/GOCSPX-[A-Za-z0-9_-]{28}/.test(text),'plaintext secret '+file);
  if(file.endsWith('.json')){JSON.parse(text);jsonFiles++;}
  if(file.endsWith('.md')&&!file.includes('/transaction/'))for(const hit of text.matchAll(/\]\(([^)]+)\)/g)){
    const target=hit[1];
    if(/^(https?:|#)/.test(target))continue;
    assert(fs.existsSync(path.resolve(path.dirname(file),target.split('#')[0])),'broken link '+file+' -> '+target);
  }
}
pass('publication_files',{count:files.size,json_files:jsonFiles,plaintext_secret_found:false,vendor_binary_found:false});
console.log(JSON.stringify({pass:true,official_client_executed:false,checks},null,2));
