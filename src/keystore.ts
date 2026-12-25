import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto'
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts'
import type { Disk } from './disk.ts'
import type { Hex } from './types.ts'

const FILE = 'wallet.json'
export const MIN_PASSPHRASE = 12
/** scrypt cost: about a quarter of a second and 128 MiB per unlock on a typical laptop. */
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }

interface Sealed {
  kind: 'fourseat-wallet'
  version: 1
  address: Hex
  kdf: { name: 'scrypt'; N: number; r: number; p: number; salt: string }
  cipher: { name: 'aes-256-gcm'; iv: string; tag: string; text: string }
  created: string
}

function stretch(passphrase: string, salt: Buffer, N = SCRYPT.N, r = SCRYPT.r, p = SCRYPT.p): Promise<Buffer> {
  return new Promise((done, fail) => scrypt(passphrase.normalize('NFKC'), salt, 32, { N, r, p, maxmem: SCRYPT.maxmem }, (e, key) => e ? fail(e) : done(key)))
}

/**
 * The trading wallet. It is made here, only for Fourseat, so your main wallet never has to touch this app.
 * The key is sealed on disk with your passphrase (scrypt, then AES-256-GCM with the address as extra
 * authenticated data) and is held in memory only while the wallet is unlocked.
 * There is no import and no way for the agents to send ETH anywhere except into a swap.
 */
export class Keystore {
  account: PrivateKeyAccount | null = null
  private disk: Disk
  private knownAddress: Hex | '' | undefined
  constructor(disk: Disk) { this.disk = disk }

  get exists() { return this.disk.has(FILE) }
  get address(): Hex | '' {
    this.knownAddress ??= this.disk.load<Sealed>(FILE)?.address ?? ''
    return this.knownAddress
  }
  get unlocked() { return this.account !== null }

  async create(passphrase: string) {
    if (this.exists) throw new Error('A trading wallet already exists')
    if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE) throw new Error(`The passphrase needs at least ${MIN_PASSPHRASE} characters`)
    const key = generatePrivateKey()
    const account = privateKeyToAccount(key)
    const salt = randomBytes(32), iv = randomBytes(12)
    const c = createCipheriv('aes-256-gcm', await stretch(passphrase, salt), iv)
    c.setAAD(Buffer.from(account.address, 'utf8'))
    const text = Buffer.concat([c.update(Buffer.from(key.slice(2), 'hex')), c.final()])
    const sealed: Sealed = {
      kind: 'fourseat-wallet', version: 1, address: account.address,
      kdf: { name: 'scrypt', N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt: salt.toString('hex') },
      cipher: { name: 'aes-256-gcm', iv: iv.toString('hex'), tag: c.getAuthTag().toString('hex'), text: text.toString('hex') },
      created: new Date().toISOString(),
    }
    // Checked again after the slow key stretch, so two quick clicks cannot make two wallets.
    if (this.exists) throw new Error('A trading wallet already exists')
    this.disk.save(FILE, sealed, true)
    this.knownAddress = account.address
    this.account = account
  }

  private async open(passphrase: string): Promise<Hex> {
    const s = this.disk.load<Sealed>(FILE)
    if (!s) throw new Error('Create a trading wallet first')
    if (typeof passphrase !== 'string' || !passphrase) throw new Error('Enter the passphrase')
    const key = await stretch(passphrase, Buffer.from(s.kdf.salt, 'hex'), s.kdf.N, s.kdf.r, s.kdf.p)
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(s.cipher.iv, 'hex'))
    d.setAAD(Buffer.from(s.address, 'utf8'))
    d.setAuthTag(Buffer.from(s.cipher.tag, 'hex'))
    let plain: Buffer
    try { plain = Buffer.concat([d.update(Buffer.from(s.cipher.text, 'hex')), d.final()]) } catch { throw new Error('That passphrase does not open this wallet') }
    const hex = `0x${plain.toString('hex')}` as Hex
    if (privateKeyToAccount(hex).address !== s.address) throw new Error('The wallet file does not match its address')
    return hex
  }

  async unlock(passphrase: string) { this.account = privateKeyToAccount(await this.open(passphrase)) }
  lock() { this.account = null }
  /** The private key, for moving funds to another wallet app. Always needs the passphrase. */
  exportKey(passphrase: string) { return this.open(passphrase) }
}
