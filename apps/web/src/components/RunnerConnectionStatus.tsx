import type { RunnerInfo } from '@aiveos/protocol'
import { useEffect, useState } from 'react'
import { useRunnerConnectionLabel, workbenchRuntime } from '../lib/runtime'
import { measureRunnerLatency } from '../lib/ws'

export default function RunnerConnectionStatus({ runner }: { runner: Pick<RunnerInfo, 'id' | 'online'> }) {
  const connectionLabel = useRunnerConnectionLabel()
  if (!runner.online) return '离线'
  if (workbenchRuntime().transport) return connectionLabel(runner.id) ?? '在线'
  return <RunnerLatency scope={runner.id} />
}

function RunnerLatency({ scope }: { scope: string }) {
  const [latency, setLatency] = useState<number>()
  useEffect(() => measureRunnerLatency(scope, setLatency), [scope])
  if (latency === undefined) return null
  return `${latency === 0 ? '<1' : latency} ms`
}
