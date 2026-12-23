// Build only the recovered, allowlisted fictional inputs. The Node parser,
// reconciliation, categorization and matching rules run unchanged here.
// D1 records the ordered events that determine which inputs actually exist.
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, cpSync, existsSync } from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'
import { openApp } from '../src/app.mjs'

const read = path => readFileSync(path, 'utf8')
const fixtures = {receipt:read('fixtures/receipt.svg'), statement:read('fixtures/uob.json')}
const media = {html:'text/html',js:'text/javascript',css:'text/css',svg:'image/svg+xml'}
const assets = {}
for (const name of ['index.html','demo.html','personal.html','personal.js','main.js','style.css','alfie.svg','wash.svg','birds.svg','seal.svg']) {
  assets[name==='index.html'?'/':name==='demo.html'?'/demo':'/'+name] = [read('public/'+name),media[name.split('.').pop()]]
}
assets['/snapshot.mjs']=[read('src/snapshot.mjs'),'text/javascript']
const projections = {}
for (const actions of [[],['receipt'],['statement'],['receipt','statement']]) {
  const dir = mkdtempSync('.acceptance-')
  const app = openApp(dir)
  try {
    for (const action of actions) app.execute({action,requestId:randomUUID()})
    const {audit,portfolio,...projection} = app.state()
    for (const {action,digest} of audit) {
      if (createHash('sha256').update(fixtures[action]).digest('hex') !== digest)
        throw Error('Unexpected fixture digest')
    }
    projections[actions.join('+')] = projection
  } finally {
    app.close()
    rmSync(dir,{recursive:true,force:true})
  }
}
mkdirSync('dist/server',{recursive:true})
const source = [read('src/snapshot.mjs'),read('worker/personal.mjs'),read('src/commands.mjs'),read('src/portfolio.mjs'),read('worker/handler.mjs')]
  .map(s=>s.replace(/^export (const|function) /gm, '$1 ')).join('\n')
writeFileSync('dist/server/index.js',
  'const {assets, fixtures, projections} = '+JSON.stringify({assets,fixtures,projections})+';\n'+source)
cpSync('drizzle','dist/drizzle',{recursive:true})
if (existsSync('.openai/hosting.json')) {
  mkdirSync('dist/.openai',{recursive:true})
  cpSync('.openai/hosting.json','dist/.openai/hosting.json')
}
