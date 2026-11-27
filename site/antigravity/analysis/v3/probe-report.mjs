import fs from 'node:fs';
const [file,flag,mode]=process.argv.slice(2);
if(flag!=='--mode'||mode!=='fingerprint')throw Error('usage: probe-report.mjs FILE --mode fingerprint');
const text=fs.readFileSync(file,'utf8');
const m=text.match(/antigravity\/hub\/([\d.]+) \(aidev_client; os_type=darwin; arch=arm64; cl=(\d+)\)/);
if(!m)throw Error('macOS core UA missing');
console.log(JSON.stringify({app_version:m[1],cl:m[2],
  round:text.includes('第三轮')?'v3':text.includes('第二轮')?'v2':'v1'}));
