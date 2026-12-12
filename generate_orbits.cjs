/* Build shared time-indexed ECF positions from the existing CSV. No upstream HTTP. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const satellite=require('./vendor/satellite.min.js');
require('./background-orbits.js');
const {STEP,CHUNK,FRAMES}=SatelliteOrbits;
function parseCSV(text){
  let rows=[],row=[],field='',quoted=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quoted){if(c==='"'&&text[i+1]==='"'){field+='"';i++;}else if(c==='"')quoted=false;else field+=c;}
    else if(c==='"'&&field==='')quoted=true;
    else if(c===','){row.push(field);field='';}
    else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(field);if(row.some(Boolean))rows.push(row);row=[];field='';}
    else field+=c;
  }
  if(quoted)throw Error('Unclosed CSV quote');
  if(field||row.length){row.push(field);rows.push(row);}
  const header=rows.shift().map(x=>x.trim());
  return rows.filter(r=>r.length===header.length).map(r=>Object.fromEntries(header.map((k,i)=>[k,r[i]])));
}
function catalog(csv){
  return parseCSV(csv).flatMap(row=>{
    try{
      for(const k of ['MEAN_MOTION','ECCENTRICITY','INCLINATION','RA_OF_ASC_NODE','ARG_OF_PERICENTER','MEAN_ANOMALY','EPHEMERIS_TYPE','NORAD_CAT_ID','ELEMENT_SET_NO','REV_AT_EPOCH','BSTAR','MEAN_MOTION_DOT','MEAN_MOTION_DDOT'])if(k in row)row[k]=Number(row[k]);
      if(!Number.isFinite(row.NORAD_CAT_ID)||row.NORAD_CAT_ID<=0||!Number.isFinite(row.MEAN_MOTION)||row.MEAN_MOTION<=0)return [];
      const satrec=satellite.json2satrec(row);
      return satrec&&!satrec.error?[{id:String(row.NORAD_CAT_ID),satrec}]:[];
    }catch{return [];}
  });
}
function frame(records,ms){
  const time=new Date(ms),gmst=satellite.gstime(time),data=new Float32Array(records.length*3);
  data.fill(NaN);
  for(let i=0;i<records.length;i++){
    try{
      const p=satellite.propagate(records[i].satrec,time);
      if(!p?.position||typeof p.position!=='object')continue;
      const {x,y,z}=satellite.eciToEcf(p.position,gmst);
      if([x,y,z].every(Number.isFinite)){data[i*3]=x;data[i*3+1]=y;data[i*3+2]=z;}
    }catch{}
  }
  return data;
}
function generate(csvFile,dest,now=Date.now(),chunks=48){
  const csv=fs.readFileSync(csvFile,'utf8').replace(/^\uFEFF/,''),records=catalog(csv);
  if(!records.length)throw Error('Empty catalog');
  const sha256=crypto.createHash('sha256').update(csv).digest('hex');
  const start=Math.floor(now/CHUNK)*CHUNK,end=start+chunks*CHUNK;
  fs.mkdirSync(dest,{recursive:true});
  const frames=new Map();
  for(let s=start;s<end;s+=CHUNK){
    const stride=records.length*3,buffer=Buffer.alloc(FRAMES*stride*4);
    for(let j=0;j<FRAMES;j++){
      const ms=s+(j-1)*STEP;
      if(!frames.has(ms))frames.set(ms,frame(records,ms));
      const values=frames.get(ms);
      if(new Uint8Array(new Uint32Array([1]).buffer)[0]===1)Buffer.from(values.buffer).copy(buffer,j*stride*4);
      else for(let i=0;i<stride;i++)buffer.writeFloatLE(values[i],(j*stride+i)*4);
    }
    fs.writeFileSync(path.join(dest,sha256+'-'+s+'.bin'),buffer);
    for(const ms of frames.keys())if(ms<s+CHUNK-STEP)frames.delete(ms);
  }
  const manifest={version:1,sha256,step:STEP,chunk:CHUNK,start,end,ids:records.map(r=>r.id)};
  fs.writeFileSync(path.join(dest,'index.json'),JSON.stringify(manifest));
  console.log('Generated '+chunks+' chunks for '+records.length+' satellites: '+new Date(start).toISOString()+' – '+new Date(end).toISOString());
  return manifest;
}
if(require.main===module)generate(process.argv[2]||'satellites.csv',process.argv[3]||'_site/orbit-data');
module.exports={generate,catalog,frame};
