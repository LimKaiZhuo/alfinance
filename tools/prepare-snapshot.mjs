// Local, offline only. No network client. A trusted, read-only adapter provides
// a minimum-field projection on stdin. Its source identity digests never leave the device.
import {readFileSync,writeFileSync,statSync} from 'node:fs'
import {createHash,createHmac,randomBytes,createCipheriv,createDecipheriv} from 'node:crypto'
import {inspectPacket,maxPacket} from '../src/snapshot.mjs'

const hash=b=>createHash('sha256').update(b).digest('hex')
const save=(name,bytes)=>writeFileSync(name,bytes,{flag:'wx',mode:0o600})
const check=condition=>{if(!condition)throw Error()}
function unpack(bytes,key) {
  check(bytes.length>32 && bytes.length<=maxPacket+32 && bytes.subarray(0,4).toString()==='AF01')
  const decrypt=createDecipheriv('aes-256-gcm',key,bytes.subarray(4,16))
  decrypt.setAAD(bytes.subarray(0,4))
  decrypt.setAuthTag(bytes.subarray(16,32))
  const text=Buffer.concat([decrypt.update(bytes.subarray(32)),decrypt.final()]).toString()
  check(inspectPacket(JSON.parse(text))===text)
  return text
}
function report(text,privateTotals=false) {
  const p=JSON.parse(text)
  // Owner terminal only. Never copy aggregate financial values into logs or chat.
  const report={schema:p.schema,sha256:hash(text),rows:p.rows.length,positions:p.positions.length,reconciled:true}
  if (privateTotals && process.stdout.isTTY) Object.assign(report,
    {asOf:p.asOf,accounts:p.accounts,positionTotals:p.positionTotals})
  process.stdout.write(JSON.stringify(report)+'\n')
}
try {
  const [mode,keyFile,target,output]=process.argv.slice(2)
  if (mode==='init') save(keyFile,randomBytes(32))
  else {
    const info=statSync(keyFile)
    check(info.isFile() && info.size===32 && (process.platform==='win32'||(info.mode&0o077)===0))
    const key=readFileSync(keyFile)
    if (mode==='verify' || mode==='restore') {
      const backup=statSync(target)
      check(backup.isFile() && backup.size<=maxPacket+32)
      const text=unpack(readFileSync(target),key)
      if (mode==='restore') {
        // Require the independent, locally retained preparation report. Never
        // overwrite an existing export or silently restore a different version.
        check(output && !process.stdin.isTTY)
        const chunks=[]
        let length=0
        for await (const chunk of process.stdin) {
          length+=chunk.length
          check(length<=1024)
          chunks.push(chunk)
        }
        const expected=JSON.parse(Buffer.concat(chunks).toString('utf8'))
        const packet=JSON.parse(text)
        check(expected.sha256===hash(text) && expected.schema===packet.schema &&
          expected.reconciled===true && expected.rows===packet.rows.length &&
          expected.positions===packet.positions.length)
        save(output+'.afjson',text)
      }
      report(text,mode==='verify' && output==='--owner-totals')
    }
    else {
      const sealed=mode==='seal'
      check(target && !process.stdin.isTTY && (sealed ? process.argv.length===5 : mode==='prepare' && output))
      const chunks=[]
      let length=0
      for await (const chunk of process.stdin) {
        length+=chunk.length
        check(length<=maxPacket)
        chunks.push(chunk)
      }
      const input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
      const idKey=createHmac('sha256',key).update('alfinance-row-v1').digest()
      input.rows=input.rows.map(({sourceKey,...row})=>{
        check(typeof sourceKey==='string' && /^[a-f0-9]{64}$/.test(sourceKey) && !Object.hasOwn(row,'id'))
        const id=createHmac('sha256',idKey).update(JSON.stringify([row.alias,sourceKey])).digest('hex')
        return {id,...row}
      })
      const text=inspectPacket(input)
      const iv=randomBytes(12)
      const cipher=createCipheriv('aes-256-gcm',key,iv)
      const prefix=Buffer.from('AF01')
      cipher.setAAD(prefix)
      const body=Buffer.concat([cipher.update(text),cipher.final()])
      const backup=Buffer.concat([prefix,iv,cipher.getAuthTag(),body])
      check(unpack(backup,key)===text)
      save(target+'.afbackup',backup)
      check(unpack(readFileSync(target+'.afbackup'),key)===text)
      if (!sealed) save(output+'.afjson',text)
      report(text)
    }
  }
} catch {
  process.stderr.write('Stopped. Check the adapter schema, reconciliation, protected key and unused output paths.\n')
  process.exitCode=1
}
