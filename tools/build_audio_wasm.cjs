// Dependency-free WebAssembly binary generator for the radix-2 FFT and real-time DSP kernels.
// The kernel intentionally uses f64 arithmetic on f32 arrays, reproducing
// JavaScript Number intermediates and rounding at each Float32 store.
const fs=require('node:fs'),path=require('node:path');
const u=n=>{const b=[];do{const v=n&127;n>>>=7;b.push(v|(n?128:0));}while(n);return b;};
const s=n=>{const b=[];for(;;){const v=n&127;n>>=7;const done=(n===0&&!(v&64))||(n===-1&&(v&64));b.push(v|(done?0:128));if(done)return b;}};
const str=x=>[...u(x.length),...Buffer.from(x)];
const sec=(id,bytes)=>[id,...u(bytes.length),...bytes];
const get=i=>[0x20,...u(i)],set=(i,e)=>[...e,0x21,...u(i)],tee=(i,e)=>[...e,0x22,...u(i)];
const c=x=>[0x41,...s(x)],op=(code,...args)=>[...args.flat(),code];
const add=(a,b)=>op(0x6a,a,b),sub=(a,b)=>op(0x6b,a,b),mul=(a,b)=>op(0x6c,a,b),div=(a,b)=>op(0x6e,a,b);
const lt=(a,b)=>op(0x49,a,b),gt=(a,b)=>op(0x4b,a,b),le=(a,b)=>op(0x4d,a,b);
const addr=(p,i)=>add(get(p),mul(i,c(4)));
const iLoad=(p,i)=>[...addr(p,i),0x28,2,0];
const fLoad=(p,i)=>[...addr(p,i),0x2a,2,0,0xbb]; // f32.load, f64.promote_f32
const fStore=(p,i,e)=>[...addr(p,i),...e,0xb6,0x38,2,0]; // f32.demote_f64, f32.store
const fadd=(a,b)=>op(0xa0,a,b),fsub=(a,b)=>op(0xa1,a,b),fmul=(a,b)=>op(0xa2,a,b),fdiv=(a,b)=>op(0xa3,a,b),fneg=a=>op(0x9a,a);
const fd=i=>op(0xb8,get(i)); // f64.convert_i32_u
const iff=(cond,yes,no=[])=>[...cond,0x04,0x40,...yes,...(no.length?[0x05,...no]:[]),0x0b];
const loop=(init,cond,body,step)=>[...init,0x02,0x40,0x03,0x40,...cond,0x45,0x0d,1,...body,...step,0x0c,0,0x0b,0x0b];
// fft(n, inverse, realPtr, imagPtr, revPtr, cosPtr, sinPtr)
const [N,INV,RE,IM,REV,CO,SI,I,J,LEN,H,STEP,K,A,B,C,S,R,T,X,Y]=Array.from({length:21},(_,i)=>i);
const inc=(i,n=1)=>set(i,add(get(i),c(n)));
const swap=ptr=>[...set(X,fLoad(ptr,get(I))),...fStore(ptr,get(I),fLoad(ptr,get(J))),...fStore(ptr,get(J),get(X))];
const body=[
  ...loop(set(I,c(0)),lt(get(I),get(N)),[
    ...set(J,iLoad(REV,get(I))),...iff(lt(get(I),get(J)),[...swap(RE),...swap(IM)])
  ],inc(I)),
  ...loop(set(LEN,c(2)),le(get(LEN),get(N)),[
    ...set(H,div(get(LEN),c(2))),...set(STEP,div(get(N),get(LEN))),
    // Independent butterflies in each stage can be traversed by twiddle.
    // Load each twiddle once rather than once per butterfly.
    ...loop([...set(J,c(0)),...set(K,c(0))],lt(get(J),get(H)),[
      ...set(C,fLoad(CO,get(K))),...set(S,fLoad(SI,get(K))),...iff(op(0x45,get(INV)),set(S,fneg(get(S)))),
      ...loop(set(A,get(J)),lt(get(A),get(N)),[
        ...set(B,add(get(A),get(H))),
        ...set(R,fsub(fmul(fLoad(RE,get(B)),get(C)),fmul(fLoad(IM,get(B)),get(S)))),
        ...set(T,fadd(fmul(fLoad(RE,get(B)),get(S)),fmul(fLoad(IM,get(B)),get(C)))),
        ...set(X,fLoad(RE,get(A))),...set(Y,fLoad(IM,get(A))),
        ...fStore(RE,get(B),fsub(get(X),get(R))),...fStore(IM,get(B),fsub(get(Y),get(T))),
        ...fStore(RE,get(A),fadd(get(X),get(R))),...fStore(IM,get(A),fadd(get(Y),get(T)))
      ],set(A,add(get(A),get(LEN))))
    ],[...inc(J),...set(K,add(get(K),get(STEP)))])
  ],set(LEN,mul(get(LEN),c(2)))),
  ...iff(get(INV),loop(set(I,c(0)),lt(get(I),get(N)),[
    ...fStore(RE,get(I),fdiv(fLoad(RE,get(I)),fd(N))),...fStore(IM,get(I),fdiv(fLoad(IM,get(I)),fd(N)))
  ],inc(I))),
  0x0b
];
// 8 i32 locals (I..B), 6 f64 locals (C..Y).
const code=[2,8,0x7f,6,0x7c,...body];
// Additional DSP kernels use the same f64 intermediates and f32 stores.
// smooth(length, filter, target, alpha) -> changed (bit comparison includes -0).
const smooth=[2,3,0x7f,1,0x7c,
  ...set(5,c(0)),...loop(set(4,c(0)),lt(get(4),get(0)),[
    ...set(6,iLoad(1,get(4))),...set(7,fLoad(1,get(4))),
    ...fStore(1,get(4),fadd(get(7),fmul(fsub(fLoad(2,get(4)),get(7)),get(3)))),
    ...iff(op(0x47,get(6),iLoad(1,get(4))),set(5,c(1)))
  ],inc(4)),...get(5),0x0b];
// multiply(n, re, im, filterRe, filterIm, outputRe, outputIm).
const multiply=[2,1,0x7f,4,0x7c,
  ...loop(set(7,c(0)),lt(get(7),get(0)),[
    ...set(8,fLoad(1,get(7))),...set(9,fLoad(2,get(7))),
    ...set(10,fLoad(3,get(7))),...set(11,fLoad(4,get(7))),
    ...fStore(5,get(7),fsub(fmul(get(8),get(10)),fmul(get(9),get(11)))),
    ...fStore(6,get(7),fadd(fmul(get(9),get(10)),fmul(get(8),get(11))))
  ],inc(7)),0x0b];
// mix(block, offset, convolution, gain, wetAmount, dryOutput, wetOutput).
const one=op(0xb8,c(1));
const mix=[2,1,0x7f,2,0x7c,
  ...loop(set(7,c(0)),lt(get(7),get(0)),[
    ...set(8,fmul(fLoad(2,add(get(1),get(7))),fLoad(3,get(7)))),
    ...set(9,fLoad(4,get(7))),
    ...fStore(5,get(7),fadd(fLoad(5,get(7)),fmul(get(8),fsub(one,get(9))))),
    ...fStore(6,get(7),fadd(fLoad(6,get(7)),fmul(get(8),get(9))))
  ],inc(7)),0x0b];
// envelope(block, monoF64, gain, wets, stateF64, g, w, goal, wet, alpha) -> power.
const doubleAddr=(p,i)=>add(get(p),mul(i,c(8)));
const dLoad=(p,i)=>[...doubleAddr(p,i),0x2b,3,0];
const dStore=(p,i,e)=>[...doubleAddr(p,i),...e,0x39,3,0];
const zero=op(0xb8,c(0));
const envelope=[2,1,0x7f,2,0x7c,
  ...set(11,zero),
  ...loop(set(10,c(0)),lt(get(10),get(0)),[
    ...set(5,fadd(get(5),fmul(fsub(get(7),get(5)),get(9)))),
    ...set(6,fadd(get(6),fmul(fsub(get(8),get(6)),get(9)))),
    ...fStore(2,get(10),get(5)),...fStore(3,get(10),get(6)),
    ...set(12,dLoad(1,get(10))),
    ...set(11,fadd(get(11),fmul(fmul(fmul(get(12),get(12)),get(5)),get(5))))
  ],inc(10)),...dStore(4,c(0),get(5)),...dStore(4,c(1),get(6)),...get(11),0x0b];
const functions=[
  {name:'fft',params:Array(7).fill(0x7f),results:[],code},
  {name:'smooth',params:[0x7f,0x7f,0x7f,0x7c],results:[0x7f],code:smooth},
  {name:'multiply',params:Array(7).fill(0x7f),results:[],code:multiply},
  {name:'mix',params:Array(7).fill(0x7f),results:[],code:mix},
  {name:'envelope',params:[...Array(5).fill(0x7f),...Array(5).fill(0x7c)],results:[0x7c],code:envelope}
];
const binary=Buffer.from([0,97,115,109,1,0,0,0,
  ...sec(1,[...u(functions.length),...functions.flatMap(f=>[0x60,...u(f.params.length),...f.params,...u(f.results.length),...f.results])]),
  ...sec(2,[1,...str('env'),...str('memory'),2,0,1]),
  ...sec(3,[...u(functions.length),...functions.map((f,i)=>i)]),
  ...sec(7,[...u(functions.length),...functions.flatMap((f,i)=>[...str(f.name),0,...u(i)])]),
  ...sec(10,[...u(functions.length),...functions.flatMap(f=>[...u(f.code.length),...f.code])])
]);
if(!WebAssembly.validate(binary))throw Error('Invalid generated DSP module');
const target=path.join(__dirname,'../background-wasm-bytes.js');
fs.writeFileSync(target,'/* Generated by tools/build_audio_wasm.cjs. Do not edit. */\n(globalThis.SatelliteWasmBytes=new Uint8Array(['+Array.from(binary).join(',')+']));\n');
console.log('Generated '+binary.length+' byte DSP kernel');
