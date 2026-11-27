import fs from 'node:fs';
import path from 'node:path';
const out='site/antigravity/analysis/v3';
const index=JSON.parse(fs.readFileSync(out+'/M3-native-index.json','utf8'));
const b=fs.readFileSync(index.file);
const off=a=>{
  const s=index.sections.find(s=>s.offset&&a>=s.address&&a<s.address+s.bytes);
  if(!s)throw Error('Unmapped address '+a);
  return s.offset+a-s.address;
};
function name(a){
  let p=off(a)+1,n=0,k=0,c;
  do{c=b[p++];n+=(c&127)*2**k;k+=7;}while(c&128);
  return b.subarray(p,p+n).toString();
}
function type(a){
  const p=off(a),kind=b[p+23]&31;
  return {name:name(index.types+b.readInt32LE(p+40)),address:a,offset:p,kind,
    ...(kind===22?{element_address:Number(b.readBigUInt64LE(p+48))}:{})};
}
function struct(a){
  let t=type(a);
  while(t.kind===22)t=type(t.element_address);
  if(t.kind!==25)throw Error('Expected struct: '+JSON.stringify(t));
  const p=t.offset,fieldAddress=Number(b.readBigUInt64LE(p+56));
  const count=Number(b.readBigUInt64LE(p+64)),start=off(fieldAddress),fields=[];
  for(let j=0,f=start;j<count;j++,f+=24){
    const fieldType=type(Number(b.readBigUInt64LE(f+8)));
    fields.push({name:name(Number(b.readBigUInt64LE(f))),offset:Number(b.readBigUInt64LE(f+16)),
      descriptor_offset:f,type:fieldType});
  }
  return {...t,size:Number(b.readBigUInt64LE(p)),fields};
}
const outer=JSON.parse(fs.readFileSync(out+'/M3-runtime-types.json','utf8'))
  .find(x=>x.name==='*v1internal_prediction_service_go_proto.GenerateContentRequest');
if(!outer)throw Error('GenerateContentRequest type missing');
const chain=[struct(outer.address)];
for(const field of ['Request','GenerationConfig','ThinkingConfig']){
  const parent=chain.at(-1),f=parent.fields.find(f=>f.name===field);
  if(!f)throw Error('Missing '+field);
  chain.push(struct(f.type.address));
}
const leaf=chain.at(-1).fields.find(f=>f.name==='ThinkingLevel');
if(!leaf)throw Error('ThinkingLevel missing');
const signatures=JSON.parse(fs.readFileSync(out+'/M3-runtime-types.json','utf8'))
  .filter(x=>/^\*(codeium_common_go_proto.ChatToolCall|chat_go_proto.ChatMessagePrompt)$/.test(x.name))
  .map(x=>struct(x.address));
fs.writeFileSync(path.join(out,'serialization-types.json'),JSON.stringify({
  sample:'M3',level:'E3',file:'../unpacked/macos-app-2.35.2/Antigravity.app/Contents/Resources/bin/language_server',
  chain,leaf,signatures,
  checked_field:'request.generationConfig.thinkingConfig.thinkingLevel',
  pointer_offsets:chain.slice(0,-1).map((x,i)=>x.fields.find(f=>f.name===['Request','GenerationConfig','ThinkingConfig'][i]).offset).concat(leaf.offset)
},null,2)+'\n');
console.log(JSON.stringify({chain:chain.map(t=>({name:t.name,offset:t.offset})),field:leaf.name,
  offsets:chain.slice(0,-1).map((x,i)=>x.fields.find(f=>f.name===['Request','GenerationConfig','ThinkingConfig'][i]).offset).concat(leaf.offset)}));
