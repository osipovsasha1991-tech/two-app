import test from 'node:test'
import assert from 'node:assert/strict'
import {summarize} from './metrics.mjs'

test('partial runs stay partial and never leak unrelated data',()=>{
  const text = 'sensitive-fixture\nTWO_PROFILE begin 1-editor.done\nTWO_MEMORY phase=baseline cycle=0 epoch=1000\nTWO_MEMORY phase=open cycle=1 epoch=1100'
  const result = summarize(text,'1 33 120\n2 33 500','')
  assert.equal(result.profile.complete,0)
  assert.equal(result.memory.finished,false)
  assert.equal(result.memory.cycles.length,0)
  assert.equal(result.memory.observedKiB.max,120)
  assert.equal(result.trace.actionToAppearMs,null)
  assert.equal(JSON.stringify(result).includes('sensitive-fixture'),false)
})

test('all four phases, tail, process IDs, missing samples and log timings',()=>{
  const lines=[]
  const mark = (p,n)=>lines.push('TWO_MEMORY phase='+p+' cycle='+n+' epoch='+(lines.length+1)*1000)
  mark('baseline',0)
  for(let i=1;i<=30;i++) for(const p of ['open','page','zoom','closed']) mark(p,i)
  for(const p of ['home','logout','guest']) mark(p,30)
  const life = ['action','push','appeared'].map((e,i)=>'TWO_NATIVE t='+(100+i*2)+' event='+e+' tab=profile depth=1 rev=-1 count=-1').join('\n')
  const ok = summarize(lines.join('\n'),'2 10 100\n3 10 200\n6 11 700',life)
  assert.equal(ok.memory.finished,true)
  assert.equal(ok.memory.pids,2)
  assert.equal(ok.memory.cycles[0].peakKiB,200)
  assert.equal(ok.memory.cycles[0].idleKiB,null)
  assert.equal(ok.trace.actionToAppearMs.median,4)
  assert.equal(summarize(lines.toSpliced(3,1).join('\n'),'','').memory.finished,false)
})

test('use the grid baseline and only idle samples before the next image or the 3s boundary',()=>{
  const phases = ['baseline','open','page','zoom','closed','open','page','zoom','closed']
  const ui = phases.map((name,i) =>
    'TWO_MEMORY phase='+name+' cycle='+Math.ceil(i/4)+' epoch='+[1,4,5,6,7,12,13,14,15][i]*1000)
  ui.push('TWO_ZOOM cycle=1 percent=156','TWO_ZOOM cycle=2 percent=172')
  const rows = [0,1,3,4,6,7,9,10,12,13,14,15,16].map(second => second+' 19 '+second*100)
  const {memory} = summarize(ui.join('\n'),rows.join('\n'),'')
  assert.equal(memory.finished,false)
  assert.equal(memory.pids,1)
  assert.equal(memory.baselineKiB,300)
  assert.equal(memory.cycles[0].peakKiB,600)
  assert.equal(memory.cycles[0].idleKiB,900)
  assert.equal(memory.observedKiB.max,1500)
  assert.deepEqual(memory.zoomPercent,{n:2,min:156,median:164,max:172})
})
