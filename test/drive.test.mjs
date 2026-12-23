import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {statementPacket} from './synthetic-packet.mjs'

test('Drive restore accepts exact schema 5 bytes without a key and rejects altered decisions or report',()=>{
  const dir=mkdtempSync(join(tmpdir(),'drive-rehearsal-'))
  try {
    const file=join(dir,'sample.afjson')
    const packet=statementPacket()
    const original=JSON.stringify(packet)
    const hash=s=>createHash('sha256').update(s).digest('hex')
    const report={sha256:hash(original),schema:5,rows:2,positions:2,reconciled:true}
    const verify=(data,changes={},success=false)=>{
      writeFileSync(file,data)
      const result=spawnSync(process.execPath,['tools/verify-drive.mjs',file],
        {input:JSON.stringify({...report,...changes}),encoding:'utf8'})
      assert.equal(result.status,success?0:1)
      assert.equal(result.stdout,success?'Verified backup matches the independently reconciled snapshot.\n':'')
      assert.equal(result.stderr,success?'':'Backup verification failed. Do not import.\n')
    }
    verify(original,{},true)
    verify(original,{reconciled:false})
    verify(original,{rows:3})
    verify(original+' ')
    const changed=statementPacket()
    ;[changed.rows[0].id,changed.rows[1].id]=[changed.rows[1].id,changed.rows[0].id]
    verify(JSON.stringify(changed))
    packet.tiger.nav='2.76'
    const bad=JSON.stringify(packet)
    verify(bad,{sha256:hash(bad)})
  } finally {rmSync(dir,{recursive:true,force:true})}
})
