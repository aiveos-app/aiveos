let connected = false

export function setRunnerConnected(value: boolean): void {
  connected = value
}

export function runnerConnected(): boolean {
  return connected
}
