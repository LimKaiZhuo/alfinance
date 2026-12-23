"""Local private preview. No telemetry, hosted deployment or bank access."""
import argparse,base64,json,os,secrets,sys,webbrowser,tempfile
from http.server import BaseHTTPRequestHandler,HTTPServer
from pathlib import Path
from store import connect,write,require,batch,encode,sources,baseline,Check
from finance import evidence,reconcile,overview,decide,CATEGORIES
from investments import snapshot,approve_main,portfolio,export
from migration import backup,preflight,replica_check

ROOT=Path(__file__).parent
MAX=24*1024*1024

def state(db):
    data=overview(db)
    meta={s['id']:s for s in sources(db,'statement')}
    data['coverage']=[{'bank':meta[i]['bank'],'end':meta[i]['end'],'reason':reason} for i,reason in data['coverage']]
    cards=[{k:x[k] for k in ('end','bank','currency','opening','closing')} for x in meta.values() if x['kind']=='card']
    return dict(data,cards=cards,version=1,portfolio=portfolio(db),categories=CATEGORIES,
                statements=len(meta),evidenceCount=len(sources(db,'evidence')))

def recap(db,day):
    from datetime import date
    require(date.fromisoformat(day).isoformat()==day,'invalid recap date')
    matched={r[0] for r in db.execute("select origin from links where role='evidence'")}
    entries=[x for x in sources(db,'evidence') if x['date']==day and x['id'] not in matched]
    # Do not add a receipt, an alert and wallet activity together as separate costs.
    return {'date':day,'provisional':True,'unmatched':[{
        k:e[k] for k in ('type','bank','merchant','currency','total','confidence') if k in e
    } for e in entries]}

def intake(db,key,packet):
    require(isinstance(packet,list) and 0<len(packet)<=2000,'expected a bounded array')
    with write(db):
        n=sum(evidence(db,key,d) for d in packet)
        reconcile(db)
    return {'evidence':n}

def run_import(db,key,files):
    return batch(db,key,files,after=reconcile)

def json_safe(raw):
    def obj(items):
        require(len(dict(items))==len(items),'duplicate field')
        return dict(items)
    return json.loads(raw, object_pairs_hook=obj,parse_constant=lambda _: (_ for _ in ()).throw(Check('invalid number')))

def dispatch(db,key,route,payload):
    if route=='/state':return state(db)
    if route=='/decision':
        require(isinstance(payload,dict) and set(payload)<={'rid','revision','action','category','remember'},'invalid decision')
        with write(db):decide(db,**payload)
        return state(db)
    if route=='/statements':
        require(isinstance(payload,list) and 0<len(payload)<=120,'statement count')
        files=[('upload.pdf',base64.b64decode(s,validate=True)) for s in payload]
        return run_import(db,key,files)
    if route=='/evidence':return intake(db,key,payload)
    if route=='/research':
        folder=Path(db.execute('pragma database_list').fetchone()[2]).parent
        name='research-'+secrets.token_hex(6)+'.private.json'
        with open(folder/name,'x',opener=lambda path,flags:os.open(path,flags,0o600)) as f:
            f.write(encode(export(db)))
        return {'filename':name}
    raise Check('unsupported action')

class Private(BaseHTTPRequestHandler):
    timeout=5
    def log_message(self,*args):pass
    def reply(self,code,data,html=False):
        blob=(ROOT/'dashboard.html').read_bytes() if html else encode(data).encode()
        self.send_response(code)
        self.send_header('Content-Type','text/html; charset=utf-8' if html else 'application/json')
        self.send_header('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'")
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Content-Length',str(len(blob)))
        self.end_headers();self.wfile.write(blob)
    def do_GET(self):
        if self.path!='/' or self.headers.get('Host')!=self.server.host:return self.reply(404,{})
        self.reply(200,{},True)
    def do_POST(self):
        if (self.headers.get('Host')!=self.server.host or self.headers.get('Origin')!='http://'+self.server.host
            or self.headers.get('Content-Type')!='application/json' or
            not secrets.compare_digest(self.headers.get('Authorization','').encode(),self.server.auth)):
            return self.reply(403,{})
        try:
            n=int(self.headers.get('Content-Length','0'))
            require(0<n<=MAX and not self.headers.get('Transfer-Encoding'),'request size')
            result=dispatch(self.server.db,self.server.key,self.path,json_safe(self.rfile.read(n)))
        except (Check,ValueError,TypeError,KeyError,AttributeError,OverflowError,IndexError):
            return self.reply(422,{'error':'Could not verify this update. Check the source and reload.'})
        except Exception:
            return self.reply(500,{'error':'Operation unavailable. Reload and check the local ledger.'})
        self.reply(200,result)

def server(db,key):
    srv=HTTPServer(('127.0.0.1',0),Private)
    srv.host='127.0.0.1:'+str(srv.server_port)
    srv.auth=('Bearer '+secrets.token_urlsafe(32)).encode()
    srv.db=db;srv.key=key
    return srv

def replica_inputs(folder):
    """Read owner-supplied pins only from the local private store."""
    pins=folder/'pins.private.json'
    missing=[name for name in ('v10.private.sqlite','pins.private.json') if not (folder/name).is_file()]
    require(not missing,'missing private inputs: '+', '.join(missing))
    meta=pins.lstat()
    require(not pins.is_symlink() and meta.st_nlink==1 and meta.st_uid==os.getuid()
            and not meta.st_mode & 0o077 and meta.st_size<=65536,'private pins file required')
    return json_safe(pins.read_bytes())

def main():
    os.umask(0o077)
    ap=argparse.ArgumentParser()
    ap.add_argument('--store',type=Path,default=Path.home()/'.alfie-private')
    sub=ap.add_subparsers(dest='cmd',required=True)
    sub.add_parser('replica-check')
    sub.add_parser('open')
    sub.add_parser('recap').add_argument('day')
    sub.add_parser('import').add_argument('files',type=Path,nargs='+')
    for op in ('evidence','broker','approve-main','backup','view-file','baseline','preflight'):
        q=sub.add_parser(op)
        q.add_argument('path',type=Path)
        if op in ('baseline','preflight'):
            q.add_argument('--digest',required=True)
            if op=='preflight':q.add_argument('--aliases',type=Path)
    args=ap.parse_args()
    db,key=connect(args.store)
    op=args.cmd
    try:
        if op=='open':
            with server(db,key) as srv:
                url='http://'+srv.host+'/#'+srv.auth.decode().split()[1]
                # Never pass session credentials to the browser command line.
                with tempfile.NamedTemporaryFile(dir=args.store,suffix='.html',delete=False,mode='w') as f:
                    f.write('<meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url='+url+'">')
                    launcher=Path(f.name)
                try:
                    require(webbrowser.open(launcher.as_uri()),'local browser required')
                    print('Private preview running on loopback. Close with Ctrl+C.')
                    srv.serve_forever()
                finally:launcher.unlink(missing_ok=True)
            return
        if op=='import':
            require(all(p.suffix.lower() in ('.txt','.pdf') and p.stat().st_size<=16_000_000 for p in args.files),'statement files')
            result=run_import(db,key,[(p.name,p.read_bytes()) for p in args.files])
        elif op=='replica-check':
            result=replica_check(db,args.store,replica_inputs(args.store))
        elif op=='recap':
            require(not sys.stdout.isatty(),'use only an owner-private agent pipe')
            result=recap(db,args.day)
        elif op=='backup':result=backup(db,args.store,args.path)
        elif op=='view-file':
            output=args.path.resolve()
            require(output.parent==args.store.resolve() and output.suffix=='.afstage','save under private directory')
            with output.open('x') as f:f.write(encode(state(db)))
            result={'created':True}
        elif op=='baseline':result={'loaded':baseline(db,args.path.read_bytes(),args.digest)}
        elif op=='preflight':result=preflight(db,args.path.read_bytes(),args.digest,json_safe(args.aliases.read_bytes()) if args.aliases else {})
        else:
            raw=sys.stdin.buffer.read(MAX+1) if op=='evidence' and str(args.path)=='-' else args.path.read_bytes()
            require(len(raw)<=MAX,'large file')
            data=json_safe(raw)
            if op=='evidence':result=intake(db,key,data)
            else:
                with write(db):
                    if op=='broker':snapshot(db,data,key);reconcile(db)
                    else:approve_main(db,data)
                result={'validated':True}
        print(encode(result))
    finally:db.close()

if __name__=='__main__':
    try:main()
    except KeyboardInterrupt:pass
    except Check as e:sys.exit('Held for review: '+str(e))
    except Exception:sys.exit('Could not validate operation. Check private inputs and retry.')
