import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const root='site/antigravity/analysis', out=root+'/v3';
const read=f=>JSON.parse(fs.readFileSync(out+'/'+f,'utf8'));
const write=(f,v)=>fs.writeFileSync(out+'/'+f,JSON.stringify(v,null,2)+'\n');
const hash=b=>createHash('sha256').update(b).digest('hex');
const samples={}, indexes={}, raw={};
for(const id of ['W3','M3','C3']){
  const provenance=read(id+'-provenance.json'), native=read(id+'-native-facts.json');
  samples[id]={...provenance,native};
  indexes[id]=read(id+'-functions.json');
  raw[id]=fs.readFileSync(path.resolve(out,native.file));
}
write('samples.json',{observed_date:'2026-11-26',baseline:'../v2/samples.json',samples});
const evidence=[];
function fn(id,sample,pattern,note,points=[]){
  const matches=indexes[sample].filter(f=>new RegExp(pattern).test(f.name));
  if(matches.length!==1)throw Error(id+': expected one function, got '+matches.length);
  const f=matches[0];
  evidence.push({id,sample,level:'E2',file:samples[sample].native.file,symbol:f.name,offset:f.offset,bytes:f.size,
    sha256:hash(raw[sample].subarray(f.offset,f.offset+f.size)),instruction_offsets:points,note});
}
for(const sample of ['M3','W3']){
  fn('UA-'+sample,sample,'codeassistclient\\.userAgent$','Core UA format plus conditional provider comments; not a runtime capture');
  fn('OS-'+sample,sample,'metadata_provider\\.Initialize\\.func1$','Compile-target platform constants');
  fn('LOAD-'+sample,sample,'CodeAssistClient\\)\\.fetchLoadCodeAssistResponse$','Metadata stores IdeType=9, PluginType=0; zero-valued fields omitted');
  fn('ONBOARD-'+sample,sample,'CodeAssistClient\\)\\.OnboardUser$','Same metadata assignment; no IDE version/name/platform store');
  const c=samples[sample].native.cl;
  evidence.push({id:'CL-'+sample,sample,level:'E2',file:samples[sample].native.file,
    symbol:'build.ClientInfo -> first strconv.Atoi input (fallback product changelist)',
    offset:c.offset,bytes:16,data_offset:c.dataOffset,value:c.value,instruction_offsets:[c.atoi_call_offset]});
  const folder=sample==='M3'?'macos-app-2.35.2':'windows-app-2.35.2';
  for(const [name,file,needles]of [
    ['LAUNCH','dist/lsDefaults.js',['--subclient_type','--override_ide_version','opts.csrfToken !== undefined']],
    ['OAUTH-SOURCE','dist/remote/signInUrls.js',['const SIGN_IN_CLIENTS','https://www.googleapis.com/auth/aicode','classifyLoopbackSignInUrl','withState','withConsentPrompt']],
  ]){
    const relative='../unpacked/'+folder+'/asar/'+file,b=fs.readFileSync(path.resolve(out,relative));
    evidence.push({id:name+'-'+sample,sample,level:'E3',file:relative,symbol:file,offset:0,bytes:b.length,sha256:hash(b),
      locations:needles.map(needle=>({needle,offset:b.indexOf(needle)}))});
  }
  for(const s of read(sample+'-schemas.json').schemas)evidence.push({id:`SCHEMA-${sample}-${path.basename(s.file,'.proto')}`,
    sample,level:'E3',file:samples[sample].native.file,symbol:s.file,offset:s.offset,bytes:s.bytes,sha256:s.sha256});
}
for(const [id,pattern,note,points]of [
  ['GENERATE','CodeAssistClient\\)\\.GenerateStream$','Traced calls into new codec then dispatch',[37704244,37704400]],
  ['BUILD','codecs/ccpa/ccpa\\.BuildRequest$','New CCPA codec, caller request type, conditional credits',[30862048,30862080,30862120]],
  ['DISPATCH','CodeAssistClient\\)\\.openStreamGenerateContent$','Recompute request ID; clear userPromptId; auth dispatch',[37708360,37708520,37708548,37709080]],
  ['CONTINUATION','CodeAssistClient\\)\\.openCCPAContinuationStream$','CCPA HTTP transport bound to continuation stream',[37709688,37710156]],
  ['HTTP-BRIDGE','CodeAssistClient\\)\\.newCCPAHTTPTransport$','Binds provider endpoint/client/header callbacks',[37705696]],
  ['REQUEST-ID','codecs/ccpa/ccpa\\.ComputeRequestID$','Slash-delimited forms; conversation ID normalization',[30856364,30856548,30856692,30856820]],
  ['NORMALIZE-ID','codecs/ccpa/ccpa\\.normalizeConversationID$','Use suffix after last slash only when it parses as UUID',[30856984,30857052,30857076]],
  ['MARSHAL','ccpahttp\\.MarshalRequest$','Default lowerCamel protojson; UseEnumNumbers when request.generationConfig.thinkingConfig.thinkingLevel >4',[30909764,30909772,30909780,30909792,30909856]],
  ['STAMP','ccpahttp\\.shallowCloneAndStamp$','Clone selective fields; transport stamping; omit user_prompt_id',[30910080,30910132,30910564]],
  ['HTTP-STREAM','ccpahttp\\.\\(\\*Transport\\)\\.Stream$','POST streamGenerateContent and alt=sse',[30919500,30919548,30919572]],
  ['HTTP-UNARY','ccpahttp\\.\\(\\*Transport\\)\\.Unary$','Transport supports nonstream generateContent; caller selection remains conditional',[30920980]],
  ['HTTP-POST','ccpahttp\\.\\(\\*Transport\\)\\.newPostRequest$','POST application/json, UA, static/call headers and setHeaders callback',[30925824,30925884,30925932,30926056]],
  ['MODELS','ccpahttp\\.\\(\\*Transport\\)\\.FetchAvailableModels$','Models fetch in extracted HTTP transport',[]],
  ['HEADERS','CodeAssistClient\\)\\.setHeaders$','Quota context override now also gated by isAICodeRequestURL, in addition to remote path',[37730200,37730240]],
  ['HEADERS-PROVIDER','AntigravityHubAuthProvider\\)\\.SetHTTPHeaders$','Provider-specific quota project policy retained',[]],
  ['AICODE-URL','codeassistclient\\.isAICodeRequestURL$','Recognizes AICode URLs and configured overrides, excludes non-AICode Google hosts',[37730628,37730640,37730656]],
  ['ENDPOINT','AntigravityHubAuthProvider\\)\\.UpdateEndpointURL$','Account-mode selection with CLOUD_CODE_URL/dev/custom guards',[37624788,37624828]],
  ['AICODE-FLOW','CodeAssistClient\\)\\.useAICodePredictionFlow$','Environment bool or global feature/cooldown, same function shape as baseline',[37713608,37713616,37713652]],
  ['THOUGHT-SEND','codecs/ccpa/ccpa\\.processToolCalls$','Per-call signature reinjection in codec',[]],
  ['THOUGHT-RECEIVE','codecs/ccpa/ccpa\\.ConvertResponse$','Per-call signature response conversion in codec',[]],
  ['OAUTH-CONFIG','authclient\\.getOAuthConfig$','Personal/business/WIF config; secret inventory SHA-256 only',[]],
  ['OAUTH-URL','authclient\\.buildAuthCodeURL$','S256/offline/consent retained',[]],
])fn(id,'M3',pattern,note,points);
const identity=samples.M3.native.identity_v2_template;
evidence.push({id:'IDENTITY',sample:'M3',level:'E3',file:samples.M3.native.file,symbol:'embedded antigravity_identity template',
  offset:identity.offset,bytes:identity.bytes,sha256:identity.sha256,note:'Exact 1133-byte v2 template still present; final rendered prompt remains runtime dependent'});
const wireTypes=read('serialization-types.json');
for(const [i,t]of wireTypes.chain.entries())evidence.push({id:'WIRE-TYPE-'+i,sample:'M3',level:'E3',
  file:samples.M3.native.file,symbol:t.name,offset:t.offset,bytes:80,sha256:hash(raw.M3.subarray(t.offset,t.offset+80)),
  note:'Go runtime struct descriptor; see serialization-types.json for exact field descriptor offsets'});
for(const [i,t]of wireTypes.signatures.entries())evidence.push({id:'SIGNATURE-TYPE-'+i,sample:'M3',level:'E3',
  file:samples.M3.native.file,symbol:t.name,offset:t.offset,bytes:80,sha256:hash(raw.M3.subarray(t.offset,t.offset+80))});
for(const sample of ['W3','C3']){
  fn('MARSHAL-'+sample,sample,'ccpahttp\\.MarshalRequest$','Matching new transport serializer; detailed condition audited on M3');
  fn('BUILD-'+sample,sample,'codecs/ccpa/ccpa\\.BuildRequest$','New codec symbol present; detailed trace on M3');
}
const cli=samples.C3.native.cl;
evidence.push({id:'CL-C3',sample:'C3',level:'E2',file:samples.C3.native.file,symbol:'build.ClientInfo -> first strconv.Atoi input',
  offset:cli.offset,bytes:16,data_offset:cli.dataOffset,value:cli.value,instruction_offsets:[cli.atoi_call_offset]});
write('evidence-catalog.json',{offset_convention:'Zero-based file byte offsets; ASAR source offsets relative to extracted file',levels:{
  E1:'Exact sample runtime capture (none)',E2:'Static instructions and traced branch',E3:'Packaged source, descriptor, manifest, exact bytes',
  E4:'Explicitly bounded inference across samples',E5:'Unresolved runtime state'},evidence});

const old=JSON.parse(fs.readFileSync(root+'/v2/antigravity-hub-profiles.json','utf8'));
const profiles=structuredClone(old.profiles);
for(const profile of profiles){
  const sample=profile.os_type==='windows'?'W3':'M3',p=samples[sample],cl=p.native.cl.value;
  profile.id=`hub-${p.version}-${profile.os_type}-${profile.arch}-personal-ccpa`;
  profile.sample=sample;profile.app_version=p.version;profile.ide_version=p.version;profile.build_dir_id=p.build_dir_id;profile.cl=cl;
  profile.ua=`antigravity/hub/${p.version} (aidev_client; os_type=${profile.os_type}; arch=${profile.arch}; cl=${cl})`;
  profile.oauth.client_secret_sha256_candidates=p.native.client_secrets_sha256_only.map(s=>s.sha256);
  profile.requests.generation.implementation_chain=['codeassistclient.GenerateStream','ccpa.BuildRequest','openStreamGenerateContent',
    'openCCPAContinuationStream','ccpahttp.Transport.Stream','ccpahttp.MarshalRequest'];
  profile.requests.generation.userPromptId.reason='Cleared by openStreamGenerateContent after ComputeRequestID; not restored by shallowCloneAndStamp';
  profile.requests.generation.requestId.prompt_and_session='<REQUEST_TYPE>/<NORMALIZED_CONVERSATION_ID>/<TIMESTAMP_MS>/<USER_PROMPT_ID>/<REASON_ENUM>';
  profile.requests.generation.requestId.conversation_id_normalization='If the suffix after the final slash parses as UUID, use that suffix; otherwise keep original conversation ID';
  delete profile.requests.generation.requestType_maps;
  profile.requests.generation.requestType_source='GenerateStreamRequest.RequestType supplied by agent caller; no unconditional two-value restriction inferred';
  profile.requests.generation.enabledCreditTypes.enum_number_exception='MarshalRequest uses UseEnumNumbers when request.generationConfig.thinkingConfig.thinkingLevel >4 (signed comparison); baseline only accepted 5 or 6';
  profile.requests.generation.serializer={function:'ccpahttp.MarshalRequest',format:'protojson',field_names:'lowerCamelCase',
    enum_number_condition:{field:'request.generationConfig.thinkingConfig.thinkingLevel',operator:'>',value:4,comparison:'signed',
      baseline_values:[5,6],scope:'UseEnumNumbers applies to enum fields throughout the marshaled message'}};
  profile.requests.generation.systemInstruction.identity_template_evidence='IDENTITY';
  profile.requests.generation.non_stream_generateContent='Confirmed in ccpahttp.Transport.Unary; does not establish ordinary chat caller selection';
  profile.header_policy['X-Goog-User-Project']='Provider account/host/project gate; context override extends from remote path to isAICodeRequestURL-qualified URLs. Do not add universally.';
  profile.requests.fetchAvailableModels.response_extensions=['groupedModels','ModelVariantList.supportedThinkingLevels','ModelVariantList.defaultThinkingSuffix'];
  profile.evidence_refs=evidence.filter(e=>e.sample===sample||e.sample==='M3').map(e=>e.id);
  profile.cross_platform_note=sample==='W3'?'Windows UA/metadata individually checked. Five descriptors match M3; detailed generation branch trace is macOS E2 and Windows E4.':null;
  profile.ready_as_unconditional_constants=false;profile.runtime_capture=false;
  profile.unresolved.push('Final payload after caller CustomMetadata/transport CallMetadata.Headers overrides');
}
write('antigravity-hub-profiles.json',{schema_version:3,analysis_date:'2026-11-26',status:'static_branch_specification',
  baseline_profile:'../v2/antigravity-hub-profiles.json',evidence_catalog:'evidence-catalog.json',
  official_client_executed:false,secret_policy:'SHA-256 inventory only; client-to-secret mapping not asserted',
  version_changelist:['W3','M3','C3'].map(sample=>({sample,app_version:samples[sample].version,build_dir_id:samples[sample].build_dir_id,cl:samples[sample].native.cl.value})),
  cl_derivation:'Extract exact pinned native product CL; manifest and build directory provide no verified formula',profiles});

const srcFiles=['dist/lsDefaults.js','dist/remote/signInUrls.js','dist/remote/signInCallback.js','package.json'];
const sourceDiff=srcFiles.map(file=>{
  const a=fs.readFileSync(root+'/unpacked/macos-app-2.32.1/asar/'+file),b=fs.readFileSync(root+'/unpacked/macos-app-2.35.2/asar/'+file);
  return {file,before:{bytes:a.length,sha256:hash(a)},after:{bytes:b.length,sha256:hash(b)},equal:a.equals(b)};
});
const beforeSource=fs.readFileSync(root+'/unpacked/macos-app-2.32.1/asar/dist/remote/signInUrls.js','utf8');
const afterSource=fs.readFileSync(root+'/unpacked/macos-app-2.35.2/asar/dist/remote/signInUrls.js','utf8');
const config=s=>s.slice(s.indexOf('const LS_GOOGLE_SCOPES'),s.indexOf('/**\n * A workforce pool'));
write('source-diff.json',{files:sourceDiff,personal_business_wif_client_scope_block_identical:config(beforeSource)===config(afterSource),
  changes:['Optional --csrf_token when undefined','Additional consent/state validation and loopback relaying for remote plugin/MCP sign-ins'],
  secret_hash_inventory_equal:JSON.stringify(samples.M3.native.client_secrets_sha256_only.map(x=>x.sha256))===
    JSON.stringify(JSON.parse(fs.readFileSync(root+'/v2/native-constants.json','utf8')).M1.client_secrets_sha256_only.map(x=>x.sha256))});
const names=Object.fromEntries(Object.entries(indexes).map(([id,functions])=>[id,functions.filter(f=>/model_api\/(codecs\/ccpa|transports\/ccpahttp)/.test(f.name))]));
write('native-refactor.json',{samples:Object.fromEntries(Object.entries(names).map(([id,functions])=>[id,{function_count:functions.length,functions}])),
  baseline_removed_symbols:['codeassistclient.BuildGenerateContentRequest','codeassistclient.computeRequestID','codeassistclient.marshalCCPARequest','CodeAssistClient.StreamGenerateContent'],
  note:'Symbol migration plus direct M3 calls establishes refactoring; does not by itself prove unchanged wire behavior'});
// Publish narrow instruction windows, with adjacent rodata previews redacted.
const selected={
  'M3-generation.disasm.txt':[[30856352,30856396],[30856544,30856572],[30856964,30857088],[30862044,30862124],
    [30909764,30909800],[30910016,30910136],[30919500,30919584],[30920964,30920992],[37708224,37708372],[37708512,37708556]],
  'M3-core.disasm.txt':[[37847112,37847128],[37851044,37851056],[37730148,37730244],[37624776,37624840]],
  'M3-bridge.disasm.txt':[[37704200,37704248],[37704376,37704404],[37705688,37705700]],
  'M3-routes.disasm.txt':[[37709680,37709692],[37710148,37710160]],
};
let excerpts='Static instructions only; FILE is a decimal byte offset. No official client executed.\n';
for(const [file,ranges]of Object.entries(selected)){
  for(const block of fs.readFileSync(out+'/'+file,'utf8').split(/(?=^FUNCTION )/m)){
    const lines=block.split(/\r?\n/),kept=lines.slice(1).filter(line=>{
      const o=Number(line.match(/^  .*?file=(\d+)/)?.[1]);return ranges.some(([a,b])=>o>=a&&o<b);
    });
    if(kept.length)excerpts+='\nSOURCE '+file+'\n'+lines[0]+'\n'+kept.map(x=>x.trimEnd()).join('\n')+'\n';
  }
}
if(/GOCSPX-[A-Za-z0-9_-]{28}/.test(excerpts))throw Error('secret in excerpts');
fs.writeFileSync(out+'/evidence-excerpts.log',excerpts);
console.log(JSON.stringify({samples:Object.keys(samples),evidence:evidence.length,profiles:profiles.length,
  source_config_equal:config(beforeSource)===config(afterSource),cl:samples.M3.native.cl.value}));
