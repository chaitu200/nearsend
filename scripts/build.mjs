import { readFile, mkdir, writeFile, cp } from 'node:fs/promises';
const assets={};
const dir='browser/';
const html=(await readFile(dir+'shell.html','utf8'))
 .replace('<!-- ONE_TO_ONE -->',await readFile(dir+'index.html','utf8'))
 .replace('<!-- GROUP -->',await readFile(dir+'group.html','utf8'));
assets['/']=['text/html; charset=utf-8',html];
assets['/direct']=assets['/'];
assets['/direct/']=assets['/'];
for(const file of ['home.mjs','mode.mjs','group.mjs','ice.mjs','queue.mjs','app.mjs','transfer.mjs','batch.mjs','turn.mjs','disk-worker.mjs','style.css']){
 const type=file.endsWith('.css')?'text/css':'text/javascript';
 assets['/'+file]=[type+'; charset=utf-8',await readFile(dir+file,'utf8')];
}
await mkdir('dist/server',{recursive:true});
await mkdir('dist/.openai',{recursive:true});
await writeFile('dist/server/index.js','const assets = '+JSON.stringify(assets)+';\n'+await readFile('worker/source.mjs','utf8'));
await cp('.openai/hosting.json','dist/.openai/hosting.json');
await cp('drizzle','dist/drizzle',{recursive:true});
