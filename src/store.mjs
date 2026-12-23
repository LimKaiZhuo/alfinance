import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')

// Local R2 substitute. Only DB-referenced objects can be served.
export function objectStore(directory,db) {
  const root = join(directory,'objects')
  mkdirSync(root,{recursive:true})
  db.exec(`CREATE TABLE IF NOT EXISTS objects (
    digest TEXT PRIMARY KEY, mime TEXT NOT NULL, size INTEGER NOT NULL
  ) STRICT`)

  function verified(path, digest) {
    const bytes = readFileSync(path)
    if (hash(bytes) !== digest) throw Error('Object integrity failure')
    return bytes
  }

  function stage(bytes, mime) {
    const digest = hash(bytes)
    const destination = join(root,digest)
    if (!existsSync(destination)) {
      const temp = join(root,randomUUID())
      try {
        writeFileSync(temp,bytes,{flag:'wx',flush:true})
        verified(temp,digest)
        renameSync(temp,destination)
      } finally {
        if (existsSync(temp)) unlinkSync(temp)
      }
    }
    verified(destination,digest)
    db.prepare('INSERT OR IGNORE INTO objects VALUES(?,?,?)').run(digest,mime,bytes.length)
    return digest
  }

  function read(digest) {
    const meta = db.prepare('SELECT mime FROM objects WHERE digest=?').get(digest)
    if (!meta) throw Error('Unknown original')
    return {mime:meta.mime,bytes:verified(join(root,digest),digest)}
  }
  // Caller holds the same SQLite write lock as stage. A rollback or crash
  // between rename and commit can leave a published file without metadata.
  function sweep(fixtures) {
    const managed = new Set(fixtures.map(hash))
    const known = db.prepare('SELECT 1 FROM objects WHERE digest=?')
    for (const entry of readdirSync(root,{withFileTypes:true})) {
      if (!entry.isFile() || !managed.has(entry.name) || known.get(entry.name)) continue
      const file = join(root,entry.name)
      if (hash(readFileSync(file)) === entry.name) unlinkSync(file)
    }
  }

  return {stage,read,sweep}
}
