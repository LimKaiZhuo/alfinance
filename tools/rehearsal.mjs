// Local integration exercise only. No connection to the running demo or external storage.
// Every invocation generates its own fixture directory and ephemeral key.
import { DatabaseSync, backup } from 'node:sqlite'
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { initPortfolio, openApp, storedPortfolio } from '../src/app.mjs'
import { rehearsalSnapshot } from '../src/portfolio.mjs'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')

function inventory(file) {
  const db = new DatabaseSync(file, {readOnly:true})
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
    const counts = {}
    for (const {name} of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()) {
      assert.match(name,/^[a-z_]+$/)
      counts[name]=db.prepare('SELECT COUNT(*) AS n FROM '+name).get().n
    }
    const objects = db.prepare('SELECT digest FROM objects ORDER BY digest').all().map(r=>r.digest)
    const last = db.prepare('SELECT MAX(sequence) AS n FROM audit').get().n
    const {asOf,total} = storedPortfolio(db)
    return {schema:2,counts,objects,last,portfolio:{asOf,total},databaseDigest:hash(readFileSync(file))}
  } finally {
    db.close()
  }
}

async function pack(dir, source, snapshot, key) {
  const db = new DatabaseSync(join(dir,'local.sqlite'), {readOnly:true})
  try {
    await backup(db,snapshot)
  } finally {
    db.close()
  }
  const manifest = inventory(snapshot)
  const originals = manifest.objects.map(digest=>{
    const bytes = source.file(digest).bytes
    return bytes.toString('base64')
  })
  const payload = JSON.stringify({manifest,originals,portfolio:source.state().portfolio,
    database:readFileSync(snapshot).toString('base64')})
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm',key,iv)
  const body = Buffer.concat([cipher.update(payload),cipher.final()])
  return Buffer.concat([iv,cipher.getAuthTag(),body])
}

function restore(bytes,key,target,writeSidecar = writeFileSync) {
  const decipher = createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12))
  decipher.setAuthTag(bytes.subarray(12,28))
  const payload = Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()])
  const {manifest,originals,portfolio:snapshot,database} = JSON.parse(payload)
  assert.equal(manifest.schema,2)
  const image = Buffer.from(database,'base64')
  assert.equal(hash(image),manifest.databaseDigest)
  assert.equal(originals.length,manifest.objects.length)
  const files = originals.map((encoded,i)=>{
    const data = Buffer.from(encoded,'base64')
    assert.equal(hash(data),manifest.objects[i])
    return data
  })
  // Work in a private sibling so a failed write cannot block a retry.
  if (existsSync(target)) throw new Error('EEXIST: restore target already present')
  const staging = mkdtempSync(target+'-staging-')
  try {
    const path = join(staging,'local.sqlite')
    writeFileSync(path,image,{flag:'wx'})
    assert.deepEqual(inventory(path),manifest)
    mkdirSync(join(staging,'objects'))
    files.forEach((data,i)=>{
      const file = join(staging,'objects',manifest.objects[i])
      writeFileSync(file,data,{flag:'wx'})
      assert.equal(hash(readFileSync(file)),manifest.objects[i])
    })
    // Cross-check the sidecar against the restored app after opening the copy.
    const sidecar = join(staging,'portfolio.json')
    writeSidecar(sidecar,JSON.stringify(snapshot),{flag:'wx'})
    assert.deepEqual(JSON.parse(readFileSync(sidecar)),snapshot)
    renameSync(staging,target)
    return manifest
  } finally {
    rmSync(staging,{recursive:true,force:true})
  }
}

export async function rehearse() {
  mkdirSync('.local',{recursive:true})
  const work = mkdtempSync('.local/rehearsal-')
  const dir = join(work,'source')
  mkdirSync(dir)
  const seed = new DatabaseSync(join(dir,'local.sqlite'))
  try {
    initPortfolio(seed,rehearsalSnapshot)
  } finally {
    seed.close()
  }
  const source = openApp(dir)
  const key = randomBytes(32)
  try {
    for (const action of ['receipt','statement']) source.execute({action,requestId:randomUUID()})
    const match = source.state().cases.find(c=>c.kind==='match')
    source.execute({action:'link',requestId:randomUUID(),caseId:match.id,revision:match.revision,
      lineId:match.candidates[1]})
    const before = source.state()
    const archive = await pack(dir,source,join(work,'snapshot.sqlite'),key)
    const damaged = Buffer.from(archive)
    damaged[damaged.length-1] ^= 1
    const target = join(work,'restored')
    assert.throws(()=>restore(damaged,key,target),/authenticat/i)
    assert.throws(()=>restore(archive.subarray(0,-1),key,target),/authenticat/i)
    assert.throws(()=>restore(archive,randomBytes(32),target),/authenticat/i)
    const interrupt = () => { throw new Error('Interrupted sidecar write') }
    assert.throws(()=>restore(archive,key,target,interrupt),/Interrupted sidecar write/)
    assert.equal(existsSync(target),false)
    const manifest = restore(archive,key,target)
    assert.throws(()=>restore(archive,key,target),/EEXIST/)
    const copy = openApp(target)
    try {
      assert.deepEqual(copy.state(),before)
      assert.deepEqual(JSON.parse(readFileSync(join(target,'portfolio.json'))),copy.state().portfolio)
      for(const digest of manifest.objects) assert.deepEqual(copy.file(digest),source.file(digest))
    } finally {
      copy.close()
    }
    return manifest
  } finally {
    source.close()
    key.fill(0)
    rmSync(work,{recursive:true,force:true})
  }
}

if (import.meta.main) console.log('Local rehearsal verified',await rehearse())
