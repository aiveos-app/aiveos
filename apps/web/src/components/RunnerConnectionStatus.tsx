import type { RunnerInfo } from '@aiveos/protocol'
import { useEffect, useState } from 'react'
import { useRunnerConnectionLabel, workbenchRuntime } from '../lib/runtime'
import { getRunnerSocket, measureRunnerLatency } from '../lib/ws'

export default function RunnerConnectionStatus({
  runner,
}: {
  runner: Pick<RunnerInfo, 'id' | 'online' | 'workbenchEnabled'>
}) {
  const connectionLabel = useRunnerConnectionLabel()
  if (!runner.online) return '离线'
  if (runner.workbenchEnabled === false) return '在线'
  if (workbenchRuntime().transport) {
    const label = connectionLabel(runner.id)
    if (label === '转发') return <RunnerLatency scope={runner.id} />
    return label ?? '在线'
  }
  return <RunnerLatency scope={runner.id} />
}

function RunnerLatency({ scope }: { scope: string }) {
  const [latency, setLatency] = useState<number>()
  useEffect(() => {
    const socket = getRunnerSocket(scope)
    return socket.started ? socket.onLatency(setLatency) : measureRunnerLatency(scope, setLatency)
  }, [scope])
  return formatLatency(latency)
}

function formatLatency(latency: number | undefined) {
  if (latency !== undefined) return `${latency === 0 ? '<1' : latency} ms`
}

export function RunnerConnectionDetails({ scope }: { scope: string }) {
  const connection = useRunnerConnectionLabel()(scope)
  const method = connection?.split(' · ', 1)[0]
  const mode = method === 'P2P' || method === '转发' || method === '中继' ? method : undefined
  const reportedLatency = connection?.match(/(?:^| · )((?:<1|\d+(?:\.\d+)?) ms)$/)?.[1]
  const sampleNeeded = !reportedLatency
  const [sample, setSample] = useState<number>()
  useEffect(() => {
    if (sampleNeeded) return getRunnerSocket(scope).onLatency(setSample)
  }, [scope, sampleNeeded])
  const latency = reportedLatency ?? formatLatency(sample)
  const label = [mode, latency].filter(Boolean).join(' · ')
  if (!label) return null
  return (
    <span className="shrink-0 whitespace-nowrap text-[11px] tabular-nums" title={label}>
      {mode && <span>{mode}</span>}
      {mode && latency && ' · '}
      {latency && <span>{latency}</span>}
    </span>
  )
}
