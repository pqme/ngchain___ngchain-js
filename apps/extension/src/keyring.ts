/**
 * Encrypted keyring. The vault (AES-256-GCM over a PBKDF2-derived key) lives in
 * chrome.storage.local; unlocked keys live only in chrome.storage.session
 * (in-memory, cleared when the browser closes), so keys never sit unencrypted
 * on disk and survive service-worker restarts within a session.
 */
import { KeyPair, bytesToHex, hexToBytes } from '@ngchain/sdk';

interface Vault {
  salt: string;
  iv: string;
  ct: string;
}

const te = new TextEncoder();
const PBKDF2_ITERS = 210_000;

async function deriveAesKey(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERS, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export class Keyring {
  private keys: KeyPair[] = [];

  async hasVault(): Promise<boolean> {
    const { vault } = await chrome.storage.local.get('vault');
    return !!vault;
  }

  get isUnlocked(): boolean {
    return this.keys.length > 0;
  }

  addresses(): string[] {
    return this.keys.map((k) => k.address);
  }

  getKey(address: string): KeyPair | undefined {
    return this.keys.find((k) => k.address === address);
  }

  /** Re-hydrate unlocked keys from the session store after a worker restart. */
  async restoreSession(): Promise<void> {
    const { unlocked } = await chrome.storage.session.get('unlocked');
    if (Array.isArray(unlocked)) this.keys = unlocked.map((h: string) => KeyPair.deserialize(hexToBytes(h)));
  }

  private async persistSession(): Promise<void> {
    await chrome.storage.session.set({ unlocked: this.keys.map((k) => bytesToHex(k.serialize())) });
  }

  private async writeVault(password: string): Promise<void> {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const aes = await deriveAesKey(password, salt);
    const plain = te.encode(JSON.stringify(this.keys.map((k) => bytesToHex(k.serialize()))));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, plain));
    const vault: Vault = { salt: bytesToHex(salt), iv: bytesToHex(iv), ct: bytesToHex(ct) };
    await chrome.storage.local.set({ vault });
    await this.persistSession();
  }

  async create(password: string): Promise<string> {
    this.keys = [KeyPair.generate()];
    await this.writeVault(password);
    return this.keys[0].address;
  }

  async importPrivateKey(password: string, priv: Uint8Array): Promise<string> {
    const kp = KeyPair.fromPrivateKey(priv);
    if (!this.keys.find((k) => k.address === kp.address)) this.keys.push(kp);
    await this.writeVault(password);
    return kp.address;
  }

  /** Add a fresh account to an already-unlocked keyring (re-encrypts the vault). */
  async addAccount(password: string): Promise<string> {
    const kp = KeyPair.generate();
    this.keys.push(kp);
    await this.writeVault(password);
    return kp.address;
  }

  async unlock(password: string): Promise<void> {
    const { vault } = (await chrome.storage.local.get('vault')) as { vault?: Vault };
    if (!vault) throw new Error('no vault');
    const aes = await deriveAesKey(password, hexToBytes(vault.salt));
    let plain: ArrayBuffer;
    try {
      plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: hexToBytes(vault.iv) }, aes, hexToBytes(vault.ct));
    } catch {
      throw new Error('wrong password');
    }
    const list = JSON.parse(new TextDecoder().decode(plain)) as string[];
    this.keys = list.map((h) => KeyPair.deserialize(hexToBytes(h)));
    await this.persistSession();
  }

  async lock(): Promise<void> {
    this.keys = [];
    await chrome.storage.session.remove('unlocked');
  }

  /** Reveal a private key (for backup) — password-gated by the caller. */
  exportPrivateKey(address: string): string | undefined {
    const k = this.getKey(address);
    return k ? bytesToHex(k.privateKey) : undefined;
  }
}
