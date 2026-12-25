import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Small JSON files in the data folder. The folder and its files are readable only by your user.
 * Writes go to a temporary file first and are then renamed, so a crash never leaves half a file.
 */
export class Disk {
  readonly dir: string
  constructor(dir: string) {
    this.dir = dir
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
  }

  has(name: string) { return existsSync(join(this.dir, name)) }

  load<T>(name: string): T | undefined {
    const file = join(this.dir, name)
    if (!existsSync(file)) return undefined
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as T
    } catch {
      const kept = `${file}.unreadable-${Date.now()}`
      renameSync(file, kept)
      console.warn(`${name} could not be read. It was set aside as ${kept} and a fresh one was started.`)
      return undefined
    }
  }

  /** `durable` waits until the bytes are on the disk itself. Used for the wallet and real trades. */
  save(name: string, value: unknown, durable = false) {
    const file = join(this.dir, name), temp = `${file}.writing`
    const fd = openSync(temp, 'w', 0o600)
    try {
      writeSync(fd, JSON.stringify(value))
      if (durable) fsyncSync(fd)
    } finally { closeSync(fd) }
    renameSync(temp, file)
    chmodSync(file, 0o600)
  }
}
