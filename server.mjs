import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openApp } from './src/app.mjs'

const assets = new Map([
  ['index.html','text/html'],['demo.html','text/html'],['main.js','text/javascript'],['style.css','text/css'],
  ...['alfie','wash','birds','seal'].map(name=>[name+'.svg','image/svg+xml'])
])

export function localServer(app) {
  // Test double only. Any local visitor opening the shell gets the mock owner cookie.
  const session = randomUUID()
  return createServer(async (req,res) => {
    const host = '127.0.0.1:' + req.socket.localPort
    // Windows on the same host share cookies, even across different ports.
    const owner = 'af_local_' + req.socket.localPort + '=' + session
    const path = req.url
    function send(status,body,mime='application/json') {
      res.writeHead(status, {
        'Content-Type':mime+'; charset=utf-8','X-Content-Type-Options':'nosniff',
        'Cache-Control':'no-store', 'Cross-Origin-Resource-Policy':'same-origin',
        'Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
      })
      res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
    }
    try {
      if (req.headers.host !== host) return send(403,{error:'Local access only'})
      const asset = path === '/' || path === '/personal.html' ? 'index.html' : path === '/demo' ? 'demo.html' : path.slice(1)
      if (req.method === 'GET' && assets.has(asset)) {
        if (asset === 'index.html' || asset === 'demo.html')
          res.setHeader('Set-Cookie',owner+'; HttpOnly; SameSite=Strict; Path=/')
        return send(200,readFileSync(new URL('./public/'+asset,import.meta.url)),assets.get(asset))
      }
      if (!req.headers.cookie?.split(/; */).includes(owner)) return send(403,{error:'Reopen the local app'})
      if (req.method === 'GET' && path === '/api/state') return send(200,app.state())
      if (req.method === 'GET' && /^\/api\/files\/[a-f0-9]{64}$/.test(path)) {
        const file = app.file(path.slice(11))
        return send(200,file.bytes,file.mime)
      }
      if (req.method === 'POST' && path === '/api/actions') {
        if (req.headers.origin !== 'http://'+host || req.headers['content-type'] !== 'application/json')
          return send(403,{error:'Same-origin JSON required'})
        let body = ''
        for await (const chunk of req) {
          body += chunk
          if (body.length > 2048) return send(413,{error:'Command too large'})
        }
        const result = app.execute(JSON.parse(body))
        return send(200,{result,state:app.state()})
      }
      send(404,{error:'Not found'})
    } catch (e) {
      if (/conflict/i.test(e.message)) return send(409,{error:'Review changed. Check the latest decision.'})
      if (e.message === 'Unknown original') return send(404,{error:'Unknown original'})
      send(400,{error:'Unable to complete this request. Reload to check the latest state.'})
    }
  })
}

export function seedDemo(app) {
  // A restart can occur between the two independent commits.
  const {receipts,statements} = app.state()
  if (!receipts.length) app.execute({action:'receipt',requestId:randomUUID()})
  if (!statements.length) app.execute({action:'statement',requestId:randomUUID()})
}

if (import.meta.main) {
  const empty = process.argv.includes('--empty')
  mkdirSync('.local',{recursive:true})
  const directory = empty ? mkdtempSync('.local/run-') : join('.local','demo')
  const app = openApp(directory)
  if (!empty) seedDemo(app)
  const server = localServer(app)
  server.listen(Number(process.env.PORT ?? (empty ? 3211 : 3210)), '127.0.0.1', () => {
    console.log('Local ledger available at http://127.0.0.1:'+server.address().port+'   '+directory)
  })
  server.on('close',app.close)
}
