// Production allowlist. Fixture inputs and the local simulator never enter this bundle.
import { readFileSync, writeFileSync, mkdirSync, cpSync, existsSync } from 'node:fs'
const read = path => readFileSync(path, 'utf8')
const media = {html:'text/html',js:'text/javascript',css:'text/css',svg:'image/svg+xml'}
const assets = {}
for (const name of ['index.html','personal.html','personal.js','evidence.js','style.css','wash.svg','birds.svg','seal.svg']) {
  assets[name==='index.html'?'/':'/'+name] = [read('public/'+name),media[name.split('.').pop()]]
}
assets['/snapshot.mjs']=[read('src/snapshot.mjs'),'text/javascript']
mkdirSync('dist/server',{recursive:true})
const source = [read('src/snapshot.mjs'),read('worker/personal.mjs'),read('worker/evidence.mjs'),read('worker/handler.mjs')]
  .map(s=>s.replace(/^export (const|function) /gm, '$1 ')).join('\n')
writeFileSync('dist/server/index.js',
  'const assets = '+JSON.stringify(assets)+';\n'+source)
// Candidate migrations require an explicit release decision.
mkdirSync('dist/drizzle',{recursive:true})
for(const migration of ['0000_pilot.sql','0001_personal.sql','0002_evidence.sql'])
  cpSync('drizzle/'+migration,'dist/drizzle/'+migration)
if (existsSync('.openai/hosting.json')) {
  mkdirSync('dist/.openai',{recursive:true})
  cpSync('.openai/hosting.json','dist/.openai/hosting.json')
}
