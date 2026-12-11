// Same transfer/recycle protocol as the satellite PCM producer, without DSP.
let port,rate,chunk,free=[],generation=1,frame=0,running=true;
let produced=0;
function pump(){
  if(!running)return;
  while(free.length){
    const buffer=free.pop(),pcm=new Float32Array(buffer);
    for(let i=0;i<chunk;i++){const x=.08*Math.sin(2*Math.PI*220*(frame+i)/rate);pcm[i]=pcm[chunk+i]=x;}
    frame+=chunk;port.postMessage({type:'pcm',generation,buffer},[buffer]);produced++;
  }
}
onmessage=({data:m})=>{
  if(m.type==='init'){
    port=m.port;rate=m.rate;chunk=m.chunk;
    for(let i=0;i<m.capacity;i++)free.push(new ArrayBuffer(2*chunk*4));
    port.onmessage=({data:x})=>{if(x.type==='recycle'){free.push(x.buffer);pump();}};
    port.postMessage({type:'begin',generation});pump();
  }else if(m.type==='stop'){running=false;port?.postMessage({type:'stop',generation});}
};
