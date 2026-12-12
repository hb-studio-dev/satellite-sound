// Optional real-browser integration: node --test tests/pcm-browser.test.cjs
// With Playwright and SATELLITONE_CHROMIUM pointing to a Chromium executable.
const {test}=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const executablePath=process.env.SATELLITONE_CHROMIUM;
for(const mode of ['stream','resident'])test('Chromium IndexedDB cache, revision replacement and direct worker-to-worklet audio: '+mode, {skip:!executablePath,timeout:30000},async()=>{
  const {chromium}=require('playwright'),root=path.resolve(__dirname,'..');
  const server=http.createServer((req,res)=>{
    const file=new URL(req.url,'http://localhost').pathname;
    if(file==='/'){res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>PCM integration</title>');return;}
    const local=path.resolve(root,'.'+file);
    if(!local.startsWith(root+path.sep)||!fs.existsSync(local)){res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.json')?'application/json':'application/octet-stream');
    fs.createReadStream(local).pipe(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try{
    browser=await chromium.launch({executablePath,headless:true,args:['--no-sandbox','--autoplay-policy=no-user-gesture-required','--disable-dev-shm-usage']});
    const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(String(e)));
    await page.goto('http://127.0.0.1:'+server.address().port+'/');
    const result=await page.evaluate(async(mode)=>{
      await import('/background-pcm-store.js');await import('/sound-config.js');
      const check=(x,message)=>{if(!x)throw Error(message)};
      const wav=(amplitude)=>{
        const length=48000*7+48,b=new ArrayBuffer(44+length*2),d=new DataView(b);
        const str=(i,s)=>{for(let j=0;j<s.length;j++)d.setUint8(i+j,s.charCodeAt(j));};
        str(0,'RIFF');d.setUint32(4,b.byteLength-8,true);str(8,'WAVE');str(12,'fmt ');d.setUint32(16,16,true);d.setUint16(20,1,true);d.setUint16(22,1,true);d.setUint32(24,48000,true);d.setUint32(28,96000,true);d.setUint16(32,2,true);d.setUint16(34,16,true);str(36,'data');d.setUint32(40,length*2,true);
        for(let i=0;i<length;i++)d.setInt16(44+i*2,Math.round(amplitude*Math.sin(i*.05)),true);
        return b;
      };
      const hash=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('');
      const original=wav(12000),replaced=wav(6000),db=await SatellitePCMStore.open(),decoder=new OfflineAudioContext(2,1,48000),asset={kind:'short',url:'./audio/test.wav'};
      let fetches=0;const fetcher=async()=>{fetches++;return new Response(original.slice(0));};
      const revision=await hash(original),meta=await SatellitePCMStore.prepare(db,asset,revision,decoder,fetcher);
      check(!meta.hit&&meta.length===48000*7+48,'initial cache metadata');
      const hit=await SatellitePCMStore.prepare(db,asset,revision,decoder,fetcher);
      check(hit.hit&&fetches===1,'cache hit must not fetch/decode');
      const changed=await SatellitePCMStore.prepare(db,asset,await hash(replaced),decoder,async()=>new Response(replaced.slice(0)));
      check(!changed.hit&&changed.id!==meta.id,'file replacement invalidates PCM');
      const head=await SatellitePCMStore.read(db,meta.id,0),tail=await SatellitePCMStore.read(db,meta.id,7);
      check(head.length===48000&&tail.length===48,'exact chunk lengths');
      db.close();
      const context=new AudioContext({sampleRate:48000});await context.resume();
      await context.audioWorklet.addModule('/background-processor.js');
      const config={...SatelliteConfig.normalize(await (await fetch('/config.json')).json()),entryDelayMin:0,entryDelayMax:0};
      const node=new AudioWorkletNode(context,'satellite-background',{numberOfInputs:0,numberOfOutputs:2,outputChannelCount:[2,2],processorOptions:{config,assetCount:1}});
      const gain=context.createGain();gain.gain.value=.001;node.connect(gain).connect(context.destination);
      const channel=new MessageChannel(),worker=new Worker(mode==='resident'?'/background-pcm-resident-reader.js':'/background-pcm-reader.js',{type:'module'});
      await new Promise((resolve,reject)=>{worker.onmessage=({data:m})=>m.type==='ready'?resolve():reject(Error(m.message));worker.onerror=reject;worker.postMessage({type:'init',port:channel.port2},[channel.port2]);});
      const reports=[],errors=[],meters=[];
      const ready=new Promise(resolve=>{node.port.onmessage=({data:m})=>{if(m.type==='ready')resolve();else if(m.type==='error')errors.push(m.message);else if(m.type==='telemetry')reports.push(m);else if(m.type==='meters')meters.push(m.meters);};});
      node.onprocessorerror=()=>errors.push('processorerror');
      const bank=new Float32Array(9*36*512*4);
      for(let i=0;i<9*36;i++){bank.fill(1,i*512*4,i*512*4+512);bank.fill(1,i*512*4+1024,i*512*4+1536);}
      if(mode==='resident'){
        node.port.postMessage({type:'assets-begin',bank,residentPort:channel.port1},[bank.buffer,channel.port1]);
        node.port.postMessage({type:'asset',kind:'short',asset:meta});
      }else{
        node.port.postMessage({type:'assets-begin',bank,streamPort:channel.port1},[bank.buffer,channel.port1]);
        node.port.postMessage({type:'asset',kind:'short',asset:{...meta,head}},[head.buffer]);
      }
      node.port.postMessage({type:'assets-end'});await ready;
      node.port.postMessage({type:'records-begin'});
      node.port.postMessage({type:'records-chunk',records:[{id:'1',orbit:'other',satrec:{}}]});
      node.port.postMessage({type:'records-end'});
      const start=Math.floor(Date.now()/1800000)*1800000,data=new Float32Array(33*3);
      for(let i=0;i<33;i++)data[i*3]=7000;
      node.port.postMessage({type:'orbit-data',starts:[start],blocks:[{start,data}]},[data.buffer]);
      node.port.postMessage({type:'observer',observer:{latitude:0,longitude:0,height:0}});
      node.port.postMessage({type:'start'});
      await new Promise(r=>setTimeout(r,4500));
      node.port.postMessage({type:'snapshot',id:1});await new Promise(r=>setTimeout(r,150));
      const report=reports.findLast(x=>x.id===1);
      node.port.postMessage({type:'stop'});await new Promise(r=>setTimeout(r,100));
      node.port.postMessage({type:'snapshot',id:2});await new Promise(r=>setTimeout(r,100));
      const stopped=reports.findLast(x=>x.id===2);
      worker.terminate();await context.close();
      return {report,stopped,errors,positiveMeter:meters.flat().some(([id,m])=>id==='1'&&m>0)};
    },mode);
    assert.deepEqual(errors,[]);assert.deepEqual(result.errors,[]);
    assert.ok(result.report.events>0&&result.positiveMeter,JSON.stringify(result));
    assert.ok((mode==='resident'?result.report.pcm.loadedFiles:result.report.pcm.receivedChunks)>0,JSON.stringify(result));
    assert.equal(result.report.pcm.readErrors,0);assert.equal(result.report.pcm.missingSourceFrames,0);
    assert.equal(result.stopped.pcm.pcmBytes,mode==='resident'?0:48000*4);
    console.log('Live worklet/worker:',result.report.pcm,'stopped bytes:',result.stopped.pcm.pcmBytes);
  }finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
});
