import type { RunnerInfo } from '@aiveos/protocol'
import { useCallback, useContext, useState } from 'react'
import { useRunnerApi } from '../../lib/api'
import { runnerSwitchUrl } from '../../lib/runner'
import { runnerAdminError } from '../../lib/runnerAdmin'
import { SwitchRunnerContext } from '../../lib/runnerScope'
import { preferredRunner, readRunnerSnapshot } from '../../lib/runnerSnapshot'
import type { RunnerInstall, RunnerSheet } from './RunnersSection'

export function useRunnerAdmin({
  runnerId,
  onRunnerRemoved,
  hasTarget,
  setRunnerInstall,
}: {
  runnerId: string
  hasTarget: boolean
  onRunnerRemoved?: (runnerId: string) => void
  setRunnerInstall: (install: RunnerInstall | undefined) => void
}) {
  const api = useRunnerApi()
  const switchRunner = useContext(SwitchRunnerContext)
  const [runnerSheet, setRunnerSheet] = useState<RunnerSheet | null>(null)
  const [runnerName, setRunnerName] = useState('')
  const [runnerBusy, setRunnerBusy] = useState(false)
  const [runnerSheetError, setRunnerSheetError] = useState<string | null>(null)

  const reloadRunners = () => readRunnerSnapshot(true)

  const closeRunnerSheet = useCallback(() => {
    setRunnerSheet(null)
    setRunnerSheetError(null)
  }, [])

  const openCreate = useCallback(() => {
    setRunnerName('')
    setRunnerSheetError(null)
    setRunnerSheet({ kind: 'create' })
  }, [])

  const openMenu = useCallback((runner: RunnerInfo) => {
    setRunnerSheetError(null)
    setRunnerSheet({ kind: 'menu', runner })
  }, [])

  async function createRunner() {
    const name = runnerName.trim()
    if (!name || runnerBusy) return
    setRunnerBusy(true)
    setRunnerSheetError(null)
    try {
      const created = await api.createRunner(name)
      setRunnerName('')
      closeRunnerSheet()
      setRunnerInstall({ id: created.id, name: created.name, token: created.token, rotated: false })
      await reloadRunners().catch(() => undefined)
    } catch (error) {
      setRunnerSheetError(runnerAdminError(error))
    } finally {
      setRunnerBusy(false)
    }
  }

  async function rotateRunnerToken(runner: RunnerInfo) {
    if (runnerBusy) return
    setRunnerBusy(true)
    setRunnerSheetError(null)
    try {
      const rotated = await api.refreshRunnerToken(runner.id)
      closeRunnerSheet()
      setRunnerInstall({ id: rotated.id, name: rotated.name, token: rotated.token, rotated: true })
      await reloadRunners().catch(() => undefined)
    } catch (error) {
      setRunnerSheetError(runnerAdminError(error))
    } finally {
      setRunnerBusy(false)
    }
  }

  async function deleteRunner(runner: RunnerInfo) {
    if (runnerBusy) return
    setRunnerBusy(true)
    setRunnerSheetError(null)
    try {
      await api.deleteRunner(runner.id)
      closeRunnerSheet()
      onRunnerRemoved?.(runner.id)
      const result = await reloadRunners().catch(() => undefined)
      const fallback = result && preferredRunner(result)
      if (!hasTarget && runner.id === runnerId && fallback) {
        const nextUrl = runnerSwitchUrl(fallback.id)
        if (switchRunner) switchRunner(nextUrl)
        else window.location.assign(nextUrl)
      }
    } catch (error) {
      setRunnerSheetError(runnerAdminError(error))
    } finally {
      setRunnerBusy(false)
    }
  }

  return {
    runnerSheet,
    setRunnerSheet,
    runnerName,
    setRunnerName,
    runnerBusy,
    runnerSheetError,
    closeRunnerSheet,
    openCreate,
    openMenu,
    createRunner,
    rotateRunnerToken,
    deleteRunner,
  }
}
