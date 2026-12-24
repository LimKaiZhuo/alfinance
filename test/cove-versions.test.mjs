import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {versionStore,revisionOf} from '../worker/versions.mjs'
import {statementPacket} from './synthetic-packet.mjs'
import {localSite} from './finance-site.mjs'
const record=(i,kind='report')=>({kind,artifact:'analysis-'+i,expected:0,
 requestId:'request-'+i,body:{period:'2026-01',title:'Synthetic analysis '+i}})
function fixture(t){
 const {db,digest,env}=localSite(JSON.stringify(statementPacket()));t.after(()=>db.close())
 db.exec(readFileSync('drizzle/0004_cove.sql','utf8'))
 const create=owner=>versionStore(env.DB,owner??env.PILOT_OWNER_ID_HASH,digest)
 return {db,create,...create()}
}
test('Two reports reopen independently. Replay is idempotent, revision history immutable',async t=>{
 const {create,select,append}=fixture(t)
 const first=record(1),second=record(2),items=[first,second]
 assert.equal((await append(items,[],'0:0:0:0')).added,2)
 const rows=await create().select()
 assert.deepEqual(rows.map(x=>x.body),items.map(x=>x.body))
 assert.equal((await append(items,rows,'0:0:0:2')).added,0)
 assert.equal(await append([{...first,body:second.body}],rows,'0:0:0:2'),null)
 assert.equal(await append([record(3),{...first,requestId:'new-attempt'}],rows,'0:0:0:2'),null)
 assert.equal((await select()).length,2)
 const revision={...first,expected:1,requestId:'request-revise',body:{title:'Revised'}}
 assert.equal((await append([revision],rows,'0:0:0:2')).added,1)
 const reopened=await create().select()
 assert.deepEqual(reopened.map(x=>x.version),[1,1,2])
 assert.deepEqual(reopened[0].body,first.body)
 assert.deepEqual(await create('different-owner').select(),[])
})
test('Racing requests, input changes, rollback and invalid item fail closed',async t=>{
 const {db,select,append,unchanged}=fixture(t)
 const race=await Promise.all([1,2].map(i=>append([record(i,'broker')],[],'0:0:0:0')))
 assert.equal(race.filter(Boolean).length,1)
 const rows=await select(),{revision,input}=revisionOf([],[],rows)
 assert.equal(input,'0:0:1')
 assert.equal(await unchanged(revision),true)
 await assert.rejects(append([record(3),{...record(4),body:{payload:'z'.repeat(270000)}}],rows,revision))
 assert.equal((await select()).length,1)
 db.exec("INSERT INTO finance_decisions SELECT owner_hash,digest,'x',1,'{}' FROM personal_imports")
 assert.equal(await append([record(5)],rows,revision),null)
 db.exec("UPDATE personal_imports SET rolled_back_at='retired'")
 assert.equal(await append([record(6)],rows,'0:1:1:1'),null)
 assert.deepEqual(await select(),[])
 assert.equal(db.prepare('SELECT count(*) n FROM cove_versions').get().n,1)
})
