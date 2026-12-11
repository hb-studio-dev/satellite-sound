/* Float32 mono PCM cache. Only this module/reader worker touches IndexedDB;
   the realtime worklet receives transferable, bounded one-second windows. */
(function(g){
  'use strict';
  const NAME='satellitone-pcm-v1',RATE=48000,CHUNK=RATE;
  const request=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  const completed=t=>new Promise((resolve,reject)=>{t.oncomplete=resolve;t.onabort=()=>reject(t.error||Error('PCM cache transaction aborted'));t.onerror=()=>reject(t.error);});
  async function open(){
    const r=indexedDB.open(NAME,1);
    r.onupgradeneeded=()=>{const db=r.result;db.createObjectStore('assets',{keyPath:'id'});db.createObjectStore('chunks');};
    const db=await new Promise((resolve,reject)=>{
      r.onblocked=()=>reject(Error('PCM cache blocked by another tab'));
      r.onerror=()=>reject(r.error);r.onsuccess=()=>resolve(r.result);
    });db.onversionchange=()=>db.close();return db;
  }
  const get=(db,store,key)=>request(db.transaction(store,'readonly').objectStore(store).get(key));
  const read=(db,id,index)=>get(db,'chunks',[id,index]);
  async function write(db,meta,pcm){
    // One atomic transaction per file: incomplete writes never become hits.
    const t=db.transaction(['assets','chunks'],'readwrite'),done=completed(t);
    const store=t.objectStore('chunks');
    for(let i=0;i<pcm.length;i+=CHUNK)store.put(pcm.slice(i,i+CHUNK),[meta.id,i/CHUNK]);
    t.objectStore('assets').put(meta);
    await done;
  }
  const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
  async function prepare(db,asset,revision,decoder,fetchFile){
    // The generated manifest provides the content hash, not just a filename,
    // so replacing a FLAC invalidates the old cached PCM.
    let bytes,id;
    const url=new URL(asset.url,location.href).href;
    if(!revision){bytes=await (await fetchFile(asset.url)).arrayBuffer();revision=await hash(bytes);}
    id=url+'#'+revision;
    const old=await get(db,'assets',id);
    if(old?.rate===RATE&&old.length>0&&old.chunk===CHUNK){
      return {...asset,id,rate:old.rate,length:old.length,chunk:CHUNK,hit:true};
    }
    if(!bytes){
      bytes=await (await fetchFile(asset.url)).arrayBuffer();
      if(await hash(bytes)!==revision)throw Error('FLAC revision mismatch: '+asset.url);
    }
    const buffer=await decoder.decodeAudioData(bytes);
    if(buffer.numberOfChannels!==1||buffer.sampleRate!==RATE||!buffer.length)throw Error('Expected 48 kHz mono: '+asset.url);
    const meta={id,rate:RATE,length:buffer.length,chunk:CHUNK,created:Date.now()};
    await write(db,meta,buffer.getChannelData(0));
    return {...asset,id,rate:RATE,length:meta.length,chunk:CHUNK,hit:false};
  }
  // Keep old revisions for a grace period for already-open tabs. Removal is
  // transactional; active current manifest entries are never removed here.
  async function prune(db,keep,now=Date.now()){
    const list=await request(db.transaction('assets','readonly').objectStore('assets').getAll());
    const scope=new URL('./audio/',location.href).href;
    const obsolete=list.filter(x=>x.id.startsWith(scope)&&!keep.has(x.id)&&now-x.created>7*86400000);
    if(!obsolete.length)return;
    const t=db.transaction(['assets','chunks'],'readwrite'),done=completed(t);
    for(const x of obsolete){
      t.objectStore('assets').delete(x.id);
      t.objectStore('chunks').delete(IDBKeyRange.bound([x.id,0],[x.id,Number.MAX_SAFE_INTEGER]));
    }
    await done;
  }
  g.SatellitePCMStore={open,read,prepare,prune,RATE,CHUNK};
})(globalThis);
