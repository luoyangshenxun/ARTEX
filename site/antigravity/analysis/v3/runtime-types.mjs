import fs from 'node:fs';
const [id,pattern='(modelapi|ccpahttp|ccpa|AuthProvider|ClientMetadata|GenerateContentRequest|CallOptions|Envelope|Session)']=process.argv.slice(2);
const root='site/antigravity/analysis/v3';
const index=JSON.parse(fs.readFileSync(`${root}/${id}-native-index.json`,'utf8'));
const b=fs.readFileSync(index.file), re=new RegExp(pattern);
const off=a=>{const s=index.sections.find(s=>s.offset&&a>=s.address&&a<s.address+s.bytes);return s?s.offset+a-s.address:null;};
const va=o=>{const s=index.sections.find(s=>s.offset&&o>=s.offset&&o<s.offset+s.bytes);return s?s.address+o-s.offset:null;};
function name(a){
  let p=off(a);if(p===null)return;
  p++;let n=0,k=0,c;
  do{c=b[p++];n+=(c&127)*2**k;k+=7;if(k>28)return;}while(c&128);
  if(n>1000)return;return b.subarray(p,p+n).toString();
}
const section=index.sections.find(s=>index.types>=s.address&&index.types<s.address+s.bytes), types=[];
for(let o=off(index.types);o+80<section.offset+section.bytes;o+=8){
  if((b[o+23]&31)!==25)continue;
  const typeName=name(index.types+b.readInt32LE(o+40));
  if(!typeName||!re.test(typeName))continue;
  const fieldsOffset=off(Number(b.readBigUInt64LE(o+56))), count=Number(b.readBigUInt64LE(o+64));
  if(fieldsOffset===null||count>1000)continue;
  const fields=[];
  for(let i=0,p=fieldsOffset;i<count;i++,p+=24){
    const f=name(Number(b.readBigUInt64LE(p))),t=off(Number(b.readBigUInt64LE(p+8)));
    fields.push({name:f,offset:Number(b.readBigUInt64LE(p+16)),type:t!==null?name(index.types+b.readInt32LE(t+40)):null});
  }
  types.push({name:typeName,address:va(o),offset:o,size:Number(b.readBigUInt64LE(o)),fields});
}
fs.writeFileSync(`${root}/${id}-runtime-types.json`,JSON.stringify(types,null,2)+'\n');
for(const t of types)console.log(`${t.name} FILE=${t.offset} SIZE=${t.size} ${t.fields.map(f=>`${f.name}@${f.offset}:${f.type}`).join(' ')}`);
