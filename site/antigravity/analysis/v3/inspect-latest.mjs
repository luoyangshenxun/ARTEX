import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {inspect} from '../v2/native-index.mjs';

const root='site/antigravity/analysis', out=root+'/v3';
const samples={
  W3:root+'/unpacked/windows-app-2.35.2/resources/bin/language_server.exe',
  M3:root+'/unpacked/macos-app-2.35.2/Antigravity.app/Contents/Resources/bin/language_server',
  C3:'site/antigravity/installer/Antigravity-CLI-1.5.18-windows-x64.exe',
};
const ids=process.argv.slice(2).length?process.argv.slice(2):Object.keys(samples);
const hash=b=>createHash('sha256').update(b).digest('hex');
const oldCatalog=JSON.parse(fs.readFileSync(root+'/v2/evidence-catalog.json','utf8'));
const oldIdentity=oldCatalog.evidence.find(e=>e.id==='IDENTITY-TEMPLATE');
for(const id of ids){
  const file=samples[id], r=inspect(file);
  const disassembler=root+'/tools/'+(r.arch==='arm64'?'macos-disasm.exe':'pe-disasm.exe');
  const p=spawnSync(disassembler,[file,'google3/base/go/build.ClientInfo$'],{encoding:'utf8',windowsHide:true,maxBuffer:8*1024*1024});
  if(p.status!==0)throw Error(p.stderr||p.error?.message);
  fs.writeFileSync(out+'/'+id+'-build.disasm.txt',p.stdout);
  const clCandidates=[];
  if(r.arch==='arm64'){
    const f=r.functions.find(f=>f.name==='google3/base/go/build.ClientInfo');
    const byAddress=new Map(r.functions.map(f=>[f.address,f.name]));
    const regs=new Map();let inputString;
    for(let o=f.offset;o<f.offset+f.size;o+=4){
      const w=r.raw.readUInt32LE(o),rd=w&31,rn=(w>>>5)&31;
      if(((w&0x9f000000)>>>0)===0x90000000){
        let imm=((w>>>29)&3)|(((w>>>5)&0x7ffff)<<2);if(imm&(1<<20))imm-=1<<21;
        regs.set(rd,Math.floor(r.va(o)/4096)*4096+imm*4096);
      }else if((w&0x7f000000)===0x11000000){
        if(regs.has(rn))regs.set(rd,regs.get(rn)+((w>>>10)&4095)*((w&(1<<22))?4096:1));else regs.delete(rd);
      }else if(((w&0xffc00000)>>>0)===0xa9400000&&regs.has(rn)){
        let imm=(w>>>15)&127;if(imm&64)imm-=128;
        const address=regs.get(rn)+imm*8;
        if(rd===0)inputString=r.stringAt(address);
      }else if(((w&0xfc000000)>>>0)===0x94000000){
        let imm=w&0x3ffffff;if(imm&0x2000000)imm-=0x4000000;
        if(byAddress.get(r.va(o)+imm*4)==='strconv.Atoi'&&inputString&&/^\d{10}$/.test(inputString.value))
          clCandidates.push({...inputString,atoi_call_offset:o});
        for(let k=0;k<19;k++)regs.delete(k);
        inputString=undefined;
      }
    }
  }else{
    let candidates=[];
    for(const line of p.stdout.split('\n')){
      for(const match of line.matchAll(/mem=0x([a-f0-9]+)/g)){
        const s=r.stringAt(parseInt(match[1],16));
        if(s&&/^\d{10}$/.test(s.value))candidates.push(s);
      }
      if(line.includes('strconv.Atoi')){
        if(candidates.length)clCandidates.push({...candidates[0],atoi_call_offset:Number(line.match(/file=(\d+)/)?.[1])});
        candidates=[];
      }
    }
  }
  if(!clCandidates.length)throw Error(id+': product CL not resolved from ClientInfo -> Atoi');
  const cl=clCandidates[0], secretHashes=[];
  for(let o=r.raw.indexOf('GOCSPX-');o>=0;o=r.raw.indexOf('GOCSPX-',o+1)){
    const bytes=r.raw.subarray(o,o+35);
    if(/^GOCSPX-[A-Za-z0-9_-]{28}$/.test(bytes.toString()))secretHashes.push({offset:o,bytes:35,sha256:hash(bytes),boundary:'candidate 35-byte literal; mapping and immediate lengths require config branch audit'});
  }
  const needles=['X-Goog-Api-Client','gl-node/22.21.1','streamGenerateContent','streamGenerateChat',
    'internalAtomicAgenticChat','auth_method=%s','os_type=%s','cl=%d','USE_AICODE',
    'https://daily-cloudcode-pa.googleapis.com','https://cloudcode-pa.googleapis.com',
    'http://localhost:%d/auth/callback','You are Antigravity','enabled_credit_types','user_prompt_id'];
  const literals={};
  for(const needle of needles){
    literals[needle]=[];
    for(let o=r.raw.indexOf(needle);o>=0;o=r.raw.indexOf(needle,o+1))literals[needle].push(o);
  }
  const identityOffset=r.raw.indexOf(Buffer.from(oldIdentity.text));
  const {raw,off,va,stringAt,functions,...index}=r;
  index.functionCount=functions.length;
  index.functions=functions.filter(f=>/codeassistclient|metadata_provider|build\.ClientInfo|authclient|AuthProvider|prompt.*identity|jetski\/cli/i.test(f.name));
  fs.writeFileSync(out+'/'+id+'-native-index.json',JSON.stringify(index,null,2)+'\n');
  fs.writeFileSync(out+'/'+id+'-functions.json',JSON.stringify(functions,null,2)+'\n');
  const record={file:path.relative(out,file).replaceAll('\\','/'),sha256:r.sha256,bytes:r.bytes,format:r.format,arch:r.arch,
    function_count:r.functions.length,cl,cl_candidates:clCandidates,client_secrets_sha256_only:secretHashes,literals,
    identity_v2_template:{bytes:oldIdentity.bytes,sha256:oldIdentity.sha256,found_unchanged:identityOffset>=0,offset:identityOffset},
    official_client_executed:false};
  fs.writeFileSync(out+'/'+id+'-native-facts.json',JSON.stringify(record,null,2)+'\n');
  console.log(JSON.stringify({sample:id,bytes:r.bytes,sha256:r.sha256,cl,functions:r.functions.length,identity_unchanged:identityOffset>=0}));
}
