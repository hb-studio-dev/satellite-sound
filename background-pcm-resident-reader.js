/* Assemble a complete asset off the audio thread and transfer ownership once.
   The existing revisioned one-second IndexedDB chunks remain compatible. */
import './background-pcm-store.js?v=1';
onmessage=async({data:m})=>{
  if(m.type!=='init')return;
  try{
    const db=await SatellitePCMStore.open(),port=m.port;
    port.onmessage=async({data:job})=>{
      if(job.type!=='load-file')return;
      const {id,length,chunk,token}=job;
      try{
        if(!Number.isSafeInteger(length)||length<=0||!Number.isSafeInteger(chunk)||chunk<=0)throw Error('Invalid PCM metadata');
        const pcm=new Float32Array(length);
        for(let offset=0;offset<length;offset+=chunk){
          const part=await SatellitePCMStore.read(db,id,offset/chunk);
          if(!(part instanceof Float32Array)||part.length!==Math.min(chunk,length-offset))throw Error('Missing or invalid PCM chunk');
          pcm.set(part,offset);
        }
        port.postMessage({type:'file',id,token,pcm},[pcm.buffer]);
      }catch(e){port.postMessage({type:'file-error',id,token,message:String(e)});}
    };
    postMessage({type:'ready'});
  }catch(e){postMessage({type:'error',message:String(e)});}
};
