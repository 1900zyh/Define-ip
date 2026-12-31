import { useLayoutEffect, useRef, useState } from 'react'

export type QuickBinding = { browserId: string; routeId: string } & ({ port: number } | { nodeId: string })
export type ExitTarget = { binding: QuickBinding; key: string; revision: string; blocked?: string; expected?: string }
export type ExitLookup = (binding: QuickBinding) => Promise<{ ip: string; country: string }>
type Outcome = 'ok' | 'mismatch' | 'skipped' | 'failed'
export type ExitResult = { state: 'queued' | 'running' } |
  { state: 'ok' | 'mismatch'; ip: string; country: string; time: Date } |
  { state: 'failed' | 'skipped'; message: string }

export function useExitChecks(targets: ExitTarget[], lookup: ExitLookup) {
  const live = useRef(new Map<string, ExitTarget>())
  const latestLookup = useRef(lookup)
  const single = useRef(new Set<string>())
  const batch = useRef(false)
  const mounted = useRef(false)
  const [results, setResults] = useState(new Map<ExitTarget, ExitResult>())
  const [progress, setProgress] = useState<{ total: number; done: number } & Record<Outcome, number>>()

  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; live.current.clear() }
  }, [])
  useLayoutEffect(() => {
    latestLookup.current = lookup
    const previous = live.current
    live.current = new Map(targets.map(target => {
      const old = previous.get(target.key)
      const same = old && old.revision === target.revision && old.blocked === target.blocked && old.expected === target.expected
      return [target.key, same ? old : target]
    }))
    setResults(previousResults => {
      if ([...previousResults.keys()].every(target => live.current.get(target.key) === target)) return previousResults
      return new Map([...previousResults].filter(([target]) => live.current.get(target.key) === target))
    })
  }, [targets, lookup])

  const publish = (target: ExitTarget, result: ExitResult) => {
    if (live.current.get(target.key) === target) setResults(previous => new Map(previous).set(target, result))
  }

  async function check(target: ExitTarget): Promise<Outcome> {
    if (live.current.get(target.key) !== target) return 'skipped'
    if (target.blocked) {
      publish(target, { state: 'skipped', message: target.blocked })
      return 'skipped'
    }
    publish(target, { state: 'running' })
    try {
      const { ip, country } = await latestLookup.current(target.binding)
      if (live.current.get(target.key) !== target) return 'skipped'
      const code = country.toUpperCase()
      const state = target.expected && target.expected !== code ? 'mismatch' : 'ok'
      publish(target, { state, ip, country: code, time: new Date() })
      return state
    } catch (err) {
      if (live.current.get(target.key) !== target) return 'skipped'
      publish(target, { state: 'failed', message: err instanceof Error ? err.message : '出口检测失败，请检查连接后重试' })
      return 'failed'
    }
  }

  async function checkOne(key: string) {
    const target = live.current.get(key)
    if (!target || target.blocked || batch.current || single.current.has(key)) return
    single.current.add(key)
    try { await check(target) } finally { single.current.delete(key) }
  }

  async function checkSelected(keys: string[]) {
    if (batch.current || single.current.size) return
    const queue = [...new Set(keys)].flatMap(key => {
      const target = live.current.get(key)
      return target ? [target] : []
    })
    if (!queue.length) return
    batch.current = true
    const summary = { total: queue.length, done: 0, ok: 0, mismatch: 0, skipped: 0, failed: 0 }
    setProgress({ ...summary })
    setResults(previous => {
      const next = new Map(previous)
      for (const target of queue) next.set(target, { state: 'queued' })
      return next
    })
    let cursor = 0
    try {
      await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
        while (cursor < queue.length && live.current.size) {
          const outcome = await check(queue[cursor++])
          summary[outcome]++
          summary.done++
          if (mounted.current) setProgress({ ...summary })
        }
      }))
    } finally {
      batch.current = false
      // Removed or changed bindings count as skipped, including a list cleared during the run.
      summary.skipped += queue.length - summary.done
      summary.done = queue.length
      if (mounted.current) setProgress({ ...summary })
    }
  }

  return {
    results: new Map(targets.map(target => {
      const current = live.current.get(target.key)
      return [target.key, current?.revision === target.revision && current.blocked === target.blocked && current.expected === target.expected ? results.get(current) : undefined]
    })),
    checkOne, checkSelected, progress,
    batching: !!progress && progress.done < progress.total,
    checking: [...results.values()].some(result => result.state === 'running'),
  }
}
