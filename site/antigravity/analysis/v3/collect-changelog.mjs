import fs from 'node:fs';
const root='site/antigravity/analysis';
const html=fs.readFileSync(root+'/tools/v3-downloads/docs-changelog.html','utf8');
const summaries={
  'hub-2.35.2':'运行中的对话允许切换模型；修复此前锁定选择器的问题。',
  'hub-2.35.1':'重启后恢复活跃会话，自动打开插件面板，压缩诊断上传并限制批次。',
  'hub-2.35.0':'默认保留无限本地会话历史，新增会话管理 API 和 HTML 产物搜索，调整权限与界面。',
  'hub-2.34.0':'新增 Gemini 4 Neon、MCP Apps，并扩展企业和 ADC 的编排模型支持。',
  'hub-2.33.0':'新增 SSH 远程 Linux 环境与 GitHub PR 集成，并扩展企业协作入口。',
  'hub-2.32.2':'侧问支持多轮与只读工具，修复诊断日志截断。',
  'cli-1.5.16':'新增恢复会话参数、实时步骤清单和用户级 skills 发现；官网尚无 1.5.18 条目。',
  'ide-2.8.0':'IDE 独立更新，与 Hub 单独计版；本轮未取得新版 IDE 二进制。',
};
const releases=[];
for(const [id,summary_zh]of Object.entries(summaries)){
  const article=html.match(new RegExp(`<article[^>]*id="rel-${id.replaceAll('.','\\.')}\"[\\s\\S]*?<\\/article>`));
  if(!article)throw Error(id+' missing');
  const block=article[0],offset=Buffer.byteLength(html.slice(0,article.index));
  releases.push({product:id.split('-')[0],version:id.slice(id.indexOf('-')+1),
    date:block.match(/<time[^>]*>([^<]+)<\/time>/)?.[1],offset,bytes:Buffer.byteLength(block),
    summary_zh,level:'E3',source_url:'https://antigravity.google/docs/changelog#rel-'+id});
}
fs.writeFileSync(root+'/v3/changelog-summary.json',JSON.stringify({
  observed_date:'2026-11-26',source_file:'../tools/v3-downloads/docs-changelog.html',releases,
},null,2)+'\n');
console.log(JSON.stringify({releases:releases.map(({product,version,date})=>({product,version,date}))}));
