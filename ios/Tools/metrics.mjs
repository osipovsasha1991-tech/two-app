// Run locally on the exported artifact directory. JSON contains no raw messages.
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

function matches(text, regex) {
  return Array.from(text.matchAll(regex), m => m.slice(1))
}

function distribution(values) {
  if (!values.length) return null
  const sorted = [...values].sort((a,b) => a - b)
  const half = Math.floor(values.length / 2)
  const median = values.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2
  return { n: values.length, min: sorted[0], median, max: sorted.at(-1) }
}

export function summarize(ui, rss, life) {
  const starts = matches(ui, /TWO_PROFILE begin (\d+)-editor\.(cancel|done)/g)
  const profile = matches(ui, /TWO_PROFILE pass (\d+)-editor\.(cancel|done) ms=(\d+)/g)
  const events = matches(life, /TWO_NATIVE t=(\d+) event=(\w+) tab=(\w+) depth=(-?\d+) rev=(-?\d+) count=(-?\d+)/g)
  const names = ['beginEdit','saveStart','profileResponse','revision','saveEnd','saveFailed','requestDismiss',
    'didDismiss','rootReady','action','push','appeared','viewerOpen','viewerClose','raster','zoom','released','memoryWarning']
  const counts = Object.fromEntries(names.map(name => [name,events.filter(e => e[1] === name).length]))
  const delays = (from, to) => {
    let last = null
    const values = []
    for (const [ms,name] of events) {
      if (name === from) last = Number(ms)
      if (name === to && last !== null) {
        if (Number(ms) >= last) values.push(Number(ms) - last)
        last = null
      }
      if (name === 'reset' || name === 'background' || name === 'saveFailed') last = null
    }
    return distribution(values)
  }
  const points = matches(ui, /TWO_MEMORY phase=(\w+) cycle=(\d+) epoch=(\d+)/g)
    .map(([phase,n,t]) => ({phase,n:Number(n),t:Number(t)}))
  const samples = matches(rss, /^ *(\d+) +(\d+) +(\d+) *\r?$/gm)
    .map(([seconds,pid,kb]) => ({ms:Number(seconds)*1000,pid,kib:Number(kb)}))
    .filter(p => p.ms >= points[0]?.t && p.ms <= points.at(-1)?.t)
  const pids = new Set(samples.map(p => p.pid)).size
  const read = (lo,hi) => samples.filter(p => p.ms >= lo && p.ms < hi).map(p=>p.kib)
  const phases = ['open','page','zoom','closed']
  const cycles = []
  const baseline = points[0]?.phase === 'baseline' && points[0].n === 0
  for (let i=1; i<=30 && baseline; i++) {
    const index = 1 + (i-1)*4
    const group = points.slice(index,index+4)
    if (!phases.every((phase,j) => group[j]?.phase === phase && group[j].n === i)) break
    if (group.some((p,j) => p.t < points[index+j-1].t)) break
    const active = read(group[0].t,group[3].t)
    const rest = read(group[3].t,Math.min(group[3].t+3000,points[index+4]?.t ?? group[3].t))
    cycles.push({ cycle:i, durationMs:group[3].t-group[0].t, peakKiB:distribution(active)?.max ?? null,
      lastBeforeCloseKiB:active.at(-1) ?? null, idleKiB:rest.at(-1) ?? null })
  }
  const zoom = matches(ui,/TWO_ZOOM cycle=(\d+) percent=(\d+)/g)
  const tail = points.slice(121)
  const finished = cycles.length === 30 && tail.length === 3 &&
    ['home','logout','guest'].every((name,i) => tail[i].phase === name && tail[i].n === 30)
  const end = Object.fromEntries(['home','logout','guest'].map(name => {
    const point = points.find(p => p.phase === name)
    const value = point ? read(point.t - 3000,point.t + 1).at(-1) : null
    return [name,value ?? null]
  }))
  return {
    profile:{ starts:starts.length, complete:profile.length, saves:profile.filter(p=>p[1]==='done').length,
      buttonToContentMs:distribution(profile.map(p=>Number(p[2]))) },
    trace: { counts, saveToReplyMs:delays('saveStart','profileResponse'),
      requestToDismissMs:delays('requestDismiss','didDismiss'), actionToAppearMs:delays('action','appeared'),
      maxPixels:distribution(events.filter(e=>e[1]==='raster').map(e=>Number(e[5])))?.max ?? null,
      warningCacheBytes:events.filter(e=>e[1]==='memoryWarning').map(e=>Number(e[5])) },
    memory: { finished, pids, zoomPercent:distribution(zoom.map(entry => Number(entry[1]))),
      baselineKiB: baseline && points[1] ? read(points[0].t,points[1].t).at(-1) ?? null : null,
      observedKiB:distribution(samples.map(p=>p.kib)), endKiB:end, cycles },
    gestures: { attempted:matches(ui,/TWO_GESTURE (begin)/g).length, passed:matches(ui,/TWO_GESTURE (pass)/g).length }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.argv[2]
  if (!root || !existsSync(join(root,'ui.log'))) throw Error('Expected artifact directory with ui.log')
  const load = f => existsSync(join(root,f)) ? readFileSync(join(root,f),'utf8') : ''
  const trace = load('lifecycle.log')
  console.log(JSON.stringify(summarize(load('ui.log'),load('rss.log'),
    trace.includes('TWO_NATIVE') ? trace : load('lifecycle-recovered.log')),null,2))
}
