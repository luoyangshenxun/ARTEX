import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
const root='site/antigravity/analysis';
const require=createRequire(path.resolve(root+'/unpacked/macos-app-2.32.0-verified/asar/package.json'));
const {fromBinary,toJson}=require('@bufbuild/protobuf');
const {FileDescriptorProtoSchema}=require('@bufbuild/protobuf/wkt');
function load(folder,id){
  const j=JSON.parse(fs.readFileSync(`${root}/${folder}/${id}-schemas.json`,'utf8'));
  const b=fs.readFileSync(j.sample);
  return j.schemas.map(s=>{
    const bytes=b.subarray(s.offset,s.offset+s.bytes);
    if(createHash('sha256').update(bytes).digest('hex')!==s.sha256)throw Error('descriptor hash mismatch');
    return {...s,full:toJson(FileDescriptorProtoSchema,fromBinary(FileDescriptorProtoSchema,bytes))};
  });
}
function flatten(file){
  const messages={},enums={};
  function walk(list,prefix=''){
    for(const m of list??[]){
      const name=prefix+m.name;messages[name]={fields:m.field??[],oneofs:m.oneofDecl??[],options:m.options??null};
      for(const e of m.enumType??[])enums[name+'.'+e.name]=e.value;
      walk(m.nestedType,name+'.');
    }
  }
  walk(file.messageType);
  for(const e of file.enumType??[])enums[e.name]=e.value;
  return {messages,enums,services:Object.fromEntries((file.service??[]).map(s=>[s.name,s.method]))};
}
function delta(a,b){
  const result={added:{},removed:{},changed:{}};
  for(const k of new Set([...Object.keys(a),...Object.keys(b)])){
    if(!(k in a))result.added[k]=b[k];
    else if(!(k in b))result.removed[k]=a[k];
    else if(JSON.stringify(a[k])!==JSON.stringify(b[k]))result.changed[k]={before:a[k],after:b[k]};
  }
  return result;
}
const before=load('v2','M1'),after=load('v3','M3'),windows=load('v3','W3');
const schemas=after.map(s=>{
  const old=before.find(p=>p.file===s.file),win=windows.find(p=>p.file===s.file),a=flatten(old.full),b=flatten(s.full);
  return {file:s.file,old:{offset:old.offset,bytes:old.bytes,sha256:old.sha256},new:{offset:s.offset,bytes:s.bytes,sha256:s.sha256},
    raw_descriptor_equal:old.sha256===s.sha256,windows_macos_descriptor_equal:win.sha256===s.sha256,
    selected_request_messages_equal:JSON.stringify(old.messages)===JSON.stringify(s.messages),
    messages:delta(a.messages,b.messages),enums:delta(a.enums,b.enums),services:delta(a.services,b.services)};
});
fs.writeFileSync(root+'/v3/schema-diff.json',JSON.stringify({baseline:'M1 Hub 2.32.1',modified:'M3 Hub 2.35.2',schemas},null,2)+'\n');
for(const s of schemas)console.log(JSON.stringify({schema:s.file,request_messages_equal:s.selected_request_messages_equal,
  messages:Object.fromEntries(Object.entries(s.messages).map(([k,v])=>[k,Object.keys(v)])),
  enums:Object.fromEntries(Object.entries(s.enums).map(([k,v])=>[k,Object.keys(v)])),
  services:Object.fromEntries(Object.entries(s.services).map(([k,v])=>[k,Object.keys(v)]))}));
