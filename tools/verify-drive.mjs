// Offline verification only. Feed the independently prepared report on stdin.
// Never derive an expected report from the downloaded file.
import {createHash} from 'node:crypto'
import {openSync,closeSync,readSync,fstatSync,lstatSync} from 'node:fs'
import {inspectPacket,maxPacket} from '../src/snapshot.mjs'

function check(ok){if(!ok) throw Error()}
try {
  check(process.argv.length===3 && !process.stdin.isTTY)
  const chunks=[]
  let length=0
  for await(const chunk of process.stdin) {
    length+=chunk.length
    check(length<=1024)
    chunks.push(chunk)
  }
  const expected=JSON.parse(Buffer.concat(chunks).toString('utf8'))
  const path=process.argv[2]
  const stat=lstatSync(path)
  check(stat.isFile() && stat.nlink===1 && stat.size>0 && stat.size<=maxPacket)
  const fd=openSync(path,'r')
  const bytes=Buffer.alloc(stat.size+1)
  try {
    const opened=fstatSync(fd)
    check(opened.isFile() && opened.dev===stat.dev && opened.ino===stat.ino)
    let n=0
    while(n<bytes.length){
      const got=readSync(fd,bytes,n,bytes.length-n,null)
      if(!got) break
      n+=got
    }
    check(n===stat.size && fstatSync(fd).size===n)
  } finally {closeSync(fd)}
  const data=bytes.subarray(0,stat.size)
  check(expected.reconciled===true && expected.sha256===createHash('sha256').update(data).digest('hex'))
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data)
  const p=JSON.parse(text)
  check(inspectPacket(p)===text && p.schema===expected.schema && p.rows.length===expected.rows &&
    p.positions.length===expected.positions)
  process.stdout.write('Verified backup matches the independently reconciled snapshot.\n')
} catch {
  process.stderr.write('Backup verification failed. Do not import.\n')
  process.exitCode=1
}
