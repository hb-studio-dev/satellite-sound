// Standalone diagnostic branch of the preview's index. No satellite preload.
document.title='SATELLITONE — Audio output diagnosis';
document.documentElement.dataset.view='output-test';
for(const style of document.querySelectorAll('style,link[rel=stylesheet]'))style.remove();
const style=document.createElement('style');style.textContent='\n:root{color-scheme:dark;font:16px/1.65 system-ui;background:#101a26;color:#e1edf4}body{max-width:42rem;margin:auto;padding:24px}h1{font-size:1.5rem;font-weight:500;letter-spacing:.05em}p{color:#a9bdc9}select,button{font:inherit;padding:10px;background:#142736;border:1px solid #68dcca;border-radius:6px;color:inherit}button:disabled{opacity:.5}label{display:block;margin:12px 0 5px}pre{white-space:pre-wrap;word-break:break-word;font-size:12px;border:1px solid #537b82;border-radius:6px;padding:12px}a{color:#68dcca}.controls{display:flex;gap:8px;flex-wrap:wrap}\n';document.head.append(style);
document.body.innerHTML='\n<h1>SATELLITONE / Audio output diagnosis</h1>\n<p>衛星・音源ストレージ・HRTF・リバーブ・描画をすべて外した、低音量の連続した220Hzのテスト音です。同じ端末・ブラウザで各モードを30秒程度ずつ聴き、音切れが起きたらメモしてレポートをコピーしてください。</p>\n<label for="mode">音声出力方式</label>\n<select id="mode">\n<option value="native">1. Native oscillator（AudioWorkletなし）</option>\n<option value="native-buffer">2. Native looped PCM（AudioWorkletなし）</option>\n<option value="worklet">3. AudioWorklet oscillator</option>\n<option value="buffered">4. Worker → AudioWorklet PCM（約256ms）</option>\n<option value="long">5. Worker → AudioWorklet PCM（約5秒）</option>\n</select>\n<label for="latency">AudioContext latencyHint</label>\n<select id="latency"><option value=".5">0.5秒（PR #17準拠）</option><option value="playback">playback</option><option value="interactive">interactive</option></select>\n<p><small>Nativeの2方式にはAudioWorkletを使用しません。残りの3方式では最終出力のAudioWorkletの稼働状況も記録します。</small></p>\n<div class="controls"><button id="start">再生</button><button id="stop" disabled>停止</button><button id="copy">レポートをコピー</button></div>\n<p id="status">停止中</p>\n<pre id="report"></pre>\n<p><a href="./?view=sky&amp;debug=1">SATELLITONE 本体のデバッグ画面</a></p>\n';

const $=id=>document.getElementById(id);
let ctx=null,worker=null,timer=null,source=null,last={},running=false,startedWall=0,startedAudio=0,report=null,probe=null,buffer=null;
function nativeStats(c){
  try{const p=c.playbackStats;if(!p)return null;return {underrunEvents:p.underrunEvents,underrunDuration:p.underrunDuration,totalDuration:p.totalDuration};}catch{return null;}
}
function update(){
  if(!ctx)return;
  const stamp=ctx.getOutputTimestamp?.();
  report={userAgent:navigator.userAgent,mode:last.mode,latencyHint:last.hint,sampleRate:ctx.sampleRate,baseLatency:ctx.baseLatency,outputLatency:ctx.outputLatency,
    renderQuantumSize:ctx.renderQuantumSize,contextState:ctx.state,wallSeconds:(performance.now()-startedWall)/1000,audioSeconds:ctx.currentTime-startedAudio,
    outputTimestamp:stamp??null,nativePlaybackStats:nativeStats(ctx),outputProbe:last.probe??null,buffer:last.buffer??null};
  $('report').textContent=JSON.stringify(report,null,2);
}
async function start(){
  if(running)return;running=true;$('start').disabled=true;$('stop').disabled=true;$('mode').disabled=$('latency').disabled=true;$('status').textContent='準備中…';
  const mode=$('mode').value,hint=$('latency').value;last={mode,hint};let latency=Number(hint)||hint;
  try{
    const AC=window.AudioContext||window.webkitAudioContext;
    try{ctx=new AC({sampleRate:48000,latencyHint:latency,renderSizeHint:1664});}catch{ctx=new AC({sampleRate:48000,latencyHint:latency});}
    await ctx.resume();
    if(mode==='native'){
      source=ctx.createOscillator();source.type='sine';source.frequency.value=220;
    }else if(mode==='native-buffer'){
      const size=ctx.sampleRate*2,pcm=ctx.createBuffer(1,size,ctx.sampleRate),data=pcm.getChannelData(0);
      for(let i=0;i<size;i++)data[i]=Math.sin(2*Math.PI*220*i/ctx.sampleRate);
      source=ctx.createBufferSource();source.buffer=pcm;source.loop=true;
    }else{
      await ctx.audioWorklet.addModule('./background-output-probe.js?v=1');
      if(mode==='worklet')source=new AudioWorkletNode(ctx,'satellite-diagnostic-tone',{numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[2]});
      else{
        await ctx.audioWorklet.addModule('./background-buffered-player.js?v=4');
        const chunk=mode==='long'?8192:1536,capacity=Math.ceil((mode==='long'?5:.256)*ctx.sampleRate/chunk);
        source=new AudioWorkletNode(ctx,'satellite-buffered-player',{numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[2],processorOptions:{chunk,capacity,prefill:Math.max(chunk,Math.floor(capacity*.8)*chunk)}});
        source.port.onmessage=({data:m})=>{if(m.type==='buffer-status')last.buffer=m;};
        worker=new Worker('./background-output-test-worker.js?v=1');
        const ch=new MessageChannel();source.port.postMessage({type:'attach',channel:ch.port1},[ch.port1]);
        worker.postMessage({type:'init',port:ch.port2,rate:ctx.sampleRate,chunk,capacity},[ch.port2]);
      }
      probe=new AudioWorkletNode(ctx,'satellite-output-probe',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[2]});
      probe.port.onmessage=({data:m})=>{if(m.type==='output-probe')last.probe=m;};
    }
    const gain=ctx.createGain(),now=ctx.currentTime;gain.gain.setValueAtTime(0,now);gain.gain.linearRampToValueAtTime(mode.startsWith('native')?.08:1,now+.1);
    source.connect(gain);if(probe)gain.connect(probe).connect(ctx.destination);else gain.connect(ctx.destination);
    startedWall=performance.now();startedAudio=ctx.currentTime;source.start?.();timer=setInterval(update,1000);update();
    $('status').textContent='再生中：'+$('mode').selectedOptions[0].textContent;$('stop').disabled=false;
  }catch(e){await stop();$('status').textContent='エラー: '+e.message;}
}
async function stop(){
  if(ctx){update();clearInterval(timer);worker?.terminate();worker=null;try{source?.stop?.();}catch{}source?.disconnect();probe?.disconnect();await ctx.close();ctx=null;}
  source=probe=null;running=false;$('mode').disabled=$('latency').disabled=$('start').disabled=false;$('stop').disabled=true;$('status').textContent='停止中';
}
$('start').onclick=start;$('stop').onclick=stop;$('copy').onclick=async()=>{if(!report)return;try{await navigator.clipboard.writeText(JSON.stringify(report,null,2));$('copy').textContent='コピー済み';}catch(e){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));a.download='audio-output-test.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);}};
