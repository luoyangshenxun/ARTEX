import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const installer = path.resolve(here, '../../installer');
const scratch = path.resolve(here, '../tools/v3-downloads');
fs.mkdirSync(scratch, {recursive:true});
const base = 'https://antigravity-hub-auto-updater-974169037036.us-central1.run.app/manifest/';
const channels = ['latest-x64-win', 'latest-arm64-win', 'latest-arm64-mac', 'latest-x64-mac'];
async function get(url, options={}) {
  for (let attempt=0; attempt<3; attempt++) {
    try {
      const response = await fetch(url, {...options, signal:AbortSignal.timeout(60000)});
      if (!response.ok) throw Error(`HTTP ${response.status}: ${url}`);
      return response;
    } catch(error) {
      if (attempt===2) throw error;
      console.log(JSON.stringify({retry:attempt+1,url,error:String(error)}));
    }
  }
}
async function downloadRange(url, chunk, total) {
  const headerFile=chunk.file+'.headers';
  const args=['--silent','--show-error','--location','--fail','--retry','4','--retry-all-errors','--retry-delay','1','--connect-timeout','15','--max-time','45',
    '--range',`${chunk.start}-${chunk.end}`,'-D',headerFile,'-o',chunk.file,url];
  const result=await new Promise(resolve=>{
    const p=spawn('curl.exe',args,{windowsHide:true});let stdout='',stderr='';
    p.stdout.on('data',b=>stdout+=b);p.stderr.on('data',b=>stderr+=b);
    p.on('error',e=>resolve({exit_status:-1,stdout,stderr:stderr+e.message}));
    p.on('exit',exit_status=>resolve({exit_status,stdout,stderr}));
  });
  fs.writeFileSync(chunk.file+'.result.json',JSON.stringify(result,null,2)+'\n');
  const headers=fs.existsSync(headerFile)?fs.readFileSync(headerFile,'utf8'):'';
  if(result.exit_status!==0||!headers.toLowerCase().includes(`content-range: bytes ${chunk.start}-${chunk.end}/${total}`))
    throw Error(`range download failed: ${JSON.stringify(result)}`);
  if(fs.statSync(chunk.file).size!==chunk.end-chunk.start+1)throw Error('truncated range');
}
const observedAt = new Date().toISOString();
const manifests = await Promise.all(channels.map(async channel=>{
  const url = base+channel+'.yml', response = await get(url, {headers:{'x-app-version':'2.32.1'}});
  const body = await response.text();
  fs.writeFileSync(path.join(here,channel+'.yml'),body);
  return {channel,url,status:response.status,version:body.match(/^version:\s*(\S+)/m)?.[1],
    asset_url:body.match(/url:\s*(\S+)/)?.[1],sha512_base64:body.match(/sha512:\s*(\S+)/)?.[1],
    size:Number(body.match(/size:\s*(\d+)/)?.[1]),manifest_sha256:createHash('sha256').update(body).digest('hex')};
}));
const cliUrl = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/windows_amd64.json';
const cliResponse = await get(cliUrl), cliBody=await cliResponse.text(), cli=JSON.parse(cliBody);
fs.writeFileSync(path.join(here,'cli-manifest-windows-amd64.json'),cliBody);
const references = await Promise.all(['download','docs/changelog'].map(async page=>{
  const url='https://antigravity.google/'+page, response=await get(url), body=await response.text();
  const file=path.join(scratch,page.replaceAll('/','-')+'.html');
  fs.writeFileSync(file,body);
  return {url,status:response.status,file:path.relative(here,file).replaceAll('\\','/'),bytes:Buffer.byteLength(body),sha256:createHash('sha256').update(body).digest('hex')};
}));
fs.writeFileSync(path.join(here,'update-sources.json'),JSON.stringify({observedAt,manifests,cli:{manifest_url:cliUrl,...cli},references},null,2)+'\n');
const selected = [
  ...[['W3','latest-x64-win','windows-x64.exe'],['M3','latest-arm64-mac','darwin-arm.zip']].map(([id,channel,suffix])=>{
    const m=manifests.find(m=>m.channel===channel);
    return {id,version:m.version,url:m.asset_url,size:m.size,expected_sha512:Buffer.from(m.sha512_base64,'base64').toString('hex'),name:`Antigravity-App-${m.version}-${suffix}`};
  }),
  {id:'C3',version:cli.version,url:cli.url,expected_sha512:cli.sha512,name:`Antigravity-CLI-${cli.version}-windows-x64.exe`},
];
const results=await Promise.allSettled(selected.map(async sample=>{
  if(!sample.size) {
    const head=await get(sample.url,{method:'HEAD'});
    sample.size=Number(head.headers.get('content-length'));
  }
  if(!Number.isSafeInteger(sample.size)||sample.size<=0)throw Error(`${sample.id}: invalid size`);
  const file=path.join(installer,sample.name), partDir=path.join(scratch,'pieces-1m',sample.id);
  fs.mkdirSync(partDir,{recursive:true});
  const block=1024*1024, chunks=Array.from({length:Math.ceil(sample.size/block)},(_,i)=>({
    start:i*block,end:Math.min(sample.size-1,(i+1)*block-1),file:path.join(partDir,String(i).padStart(3,'0')),
  }));
  let next=0,completed=0;
  await Promise.all(Array.from({length:8},async()=>{
    for(;;){
      const chunk=chunks[next++];if(!chunk)return;
      const expected=chunk.end-chunk.start+1;
      if(!fs.existsSync(chunk.file)||fs.statSync(chunk.file).size!==expected){
        await downloadRange(sample.url,chunk,sample.size);
      }
      completed++;
      if(completed%20===0||completed===chunks.length)console.log(`${sample.id} downloaded ${completed}/${chunks.length} ranges`);
    }
  }));
  const fd=fs.openSync(file,'w'), sha256=createHash('sha256'), sha512=createHash('sha512');
  try{for(const chunk of chunks){const bytes=fs.readFileSync(chunk.file);fs.writeSync(fd,bytes);sha256.update(bytes);sha512.update(bytes);}}
  finally{fs.closeSync(fd);}
  const digest=sha512.digest('hex');
  if(digest!==sample.expected_sha512)throw Error(`${sample.id}: SHA-512 mismatch`);
  const record={...sample,file:path.relative(here,file).replaceAll('\\','/'),build_dir_id:sample.url.match(/\/[\d.]+-(\d+)\//)?.[1],
    sha256:sha256.digest('hex'),sha512_hex:digest,sha512_verified:true,observedAt,official_client_executed:false};
  fs.writeFileSync(path.join(here,sample.id+'-provenance.json'),JSON.stringify(record,null,2)+'\n');
  console.log(JSON.stringify({VERIFIED:sample.id,version:sample.version,bytes:sample.size,sha256:record.sha256}));
}));
for(const [i,result] of results.entries())if(result.status==='rejected')console.error(JSON.stringify({sample:selected[i].id,error:String(result.reason)}));
if(results.some(r=>r.status==='rejected'))process.exitCode=1;
