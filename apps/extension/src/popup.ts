/** Popup UI (privileged): onboarding, accounts, balance, send, and the dapp
 * approval prompt. Talks only to the background worker. */
import { baseUnitsToNg, ngToBaseUnits } from '@ngchain/sdk';

const app = document.getElementById('app')!;
const netEl = document.getElementById('net')!;

function bg<T = unknown>(action: string, args: Record<string, unknown> = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type: 'popup', action, args }, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      res?.ok ? resolve(res.result) : reject(new Error(res?.error ?? 'failed'));
    });
  });
}

const el = (html: string): HTMLElement => {
  const d = document.createElement('div');
  d.innerHTML = html.trim();
  return d.firstElementChild as HTMLElement;
};
const short = (a: string) => `${a.slice(0, 8)}…${a.slice(-6)}`;

interface State {
  hasVault: boolean;
  unlocked: boolean;
  accounts: string[];
  settings: { rpcUrl: string; network: number };
  pending: { id: string; kind: string; origin: string; summary: any }[];
}

async function render(): Promise<void> {
  const state = await bg<State>('getState');
  netEl.textContent = ['ZERONET', 'TESTNET', 'MAINNET'][state.settings.network] ?? '';

  const hash = location.hash;
  if (hash.startsWith('#approve')) return renderApprove(state);
  if (!state.hasVault) return renderCreate();
  if (!state.unlocked) return renderUnlock();
  return renderMain(state);
}

function renderCreate(): void {
  app.replaceChildren(
    el(`<div><h2>Create wallet</h2>
      <p class="muted">A password encrypts your key locally. There is no recovery — back up your key.</p>
      <input id="pw" type="password" placeholder="Password (min 8)" />
      <label class="muted" for="scheme">Signature scheme</label>
      <select id="scheme">
        <option value="1">secp256k1 (classical)</option>
        <option value="17">ML-DSA-44 (post-quantum)</option>
        <option value="18">SLH-DSA-128s (post-quantum)</option>
      </select>
      <div class="err" id="err"></div>
      <button id="go">Create new wallet</button>
      <button class="secondary" id="imp">Import a private key</button></div>`),
  );
  document.getElementById('go')!.onclick = guard(async () => {
    const pw = (document.getElementById('pw') as HTMLInputElement).value;
    if (pw.length < 8) throw new Error('password too short');
    const scheme = Number((document.getElementById('scheme') as HTMLSelectElement).value);
    await bg('create', { password: pw, scheme });
    render();
  });
  document.getElementById('imp')!.onclick = () => renderImport();
}

function renderImport(): void {
  app.replaceChildren(
    el(`<div><h2>Import key</h2>
      <input id="pk" placeholder="Private key hex (64 chars)" />
      <input id="pw" type="password" placeholder="New password" />
      <div class="err" id="err"></div>
      <button id="go">Import</button>
      <button class="secondary" id="back">Back</button></div>`),
  );
  document.getElementById('go')!.onclick = guard(async () => {
    const pk = (document.getElementById('pk') as HTMLInputElement).value.trim();
    const pw = (document.getElementById('pw') as HTMLInputElement).value;
    await bg('import', { password: pw, privateKey: pk });
    render();
  });
  document.getElementById('back')!.onclick = () => renderCreate();
}

function renderUnlock(): void {
  app.replaceChildren(
    el(`<div><h2>Unlock</h2>
      <input id="pw" type="password" placeholder="Password" autofocus />
      <div class="err" id="err"></div>
      <button id="go">Unlock</button></div>`),
  );
  const go = guard(async () => {
    await bg('unlock', { password: (document.getElementById('pw') as HTMLInputElement).value });
    render();
  });
  document.getElementById('go')!.onclick = go;
  (document.getElementById('pw') as HTMLInputElement).onkeydown = (e) => e.key === 'Enter' && go();
}

async function renderMain(state: State): Promise<void> {
  const addr = state.accounts[0];
  app.replaceChildren(
    el(`<div>
      <div class="card">
        <div class="muted">Account</div>
        <div class="addr">${addr}</div>
        <div class="bal" id="bal">…</div>
        <div class="muted" id="matu"></div>
      </div>
      <h2>Send</h2>
      <input id="to" placeholder="Recipient address (bs58)" />
      <input id="amt" placeholder="Amount (NG)" />
      <div class="err" id="err"></div>
      <button id="send">Send</button>
      <div class="row">
        <button class="secondary" id="lock">Lock</button>
        <button class="secondary" id="copy">Copy address</button>
      </div>
    </div>`),
  );
  bg<{ total: string; mature: string }>('balanceNg', { address: addr })
    .then((b) => {
      (document.getElementById('bal') as HTMLElement).textContent = `${b.total} NG`;
      (document.getElementById('matu') as HTMLElement).textContent = `mature: ${b.mature} NG`;
    })
    .catch(() => ((document.getElementById('bal') as HTMLElement).textContent = '— (node offline?)'));

  document.getElementById('send')!.onclick = guard(async () => {
    const to = (document.getElementById('to') as HTMLInputElement).value.trim();
    const amt = (document.getElementById('amt') as HTMLInputElement).value.trim();
    const txid = await bg<string>('send', { from: addr, to, value: ngToBaseUnits(amt).toString() });
    (document.getElementById('err') as HTMLElement).style.color = '#c6ff3a';
    (document.getElementById('err') as HTMLElement).textContent = `sent: ${txid.slice(0, 16)}…`;
  });
  document.getElementById('lock')!.onclick = guard(async () => {
    await bg('lock');
    render();
  });
  document.getElementById('copy')!.onclick = () => navigator.clipboard.writeText(addr);
}

function renderApprove(state: State): void {
  const id = new URLSearchParams(location.hash.split('?')[1] ?? '').get('id')!;
  const req = state.pending.find((p) => p.id === id);
  if (!req) {
    app.replaceChildren(el(`<div><h2>Nothing to approve</h2><p class="muted">The request expired.</p></div>`));
    return;
  }
  if (!state.unlocked) {
    app.replaceChildren(
      el(`<div><h2>Unlock to continue</h2>
        <p class="muted">${req.origin} needs your approval.</p>
        <input id="pw" type="password" placeholder="Password" />
        <div class="err" id="err"></div>
        <button id="go">Unlock</button></div>`),
    );
    document.getElementById('go')!.onclick = guard(async () => {
      await bg('unlock', { password: (document.getElementById('pw') as HTMLInputElement).value });
      renderApprove(await bg<State>('getState'));
    });
    return;
  }

  let body = '';
  if (req.kind === 'connect') body = `<p>Connect this site to your wallet?</p><div class="addr">${state.accounts[0]}</div>`;
  else if (req.kind === 'sign') body = `<p>Sign message:</p><div class="card">${escapeHtml(req.summary.message)}</div>`;
  else {
    const p = req.summary.params ?? {};
    const detail =
      req.summary.method === 'ng_sendTransfer'
        ? `<div>To <span class="addr">${short(String(p.to))}</span></div><div class="bal">${baseUnitsToNg(BigInt(String(p.value ?? '0')))} NG</div>`
        : req.summary.method === 'ng_deploy'
          ? `<div>Deploy a contract</div>`
          : `<div>Call <span class="addr">${short(String(p.contract))}</span> · ${escapeHtml(String(p.method ?? ''))}</div>`;
    body = `<p>Approve transaction</p><div class="card">${detail}</div>`;
  }

  app.replaceChildren(
    el(`<div><h2>${escapeHtml(req.origin)}</h2>${body}
      <div class="err" id="err"></div>
      <button id="ok">Approve</button>
      <button class="secondary" id="no">Reject</button></div>`),
  );
  document.getElementById('ok')!.onclick = guard(async () => {
    await bg('approve', { id });
    window.close();
  });
  document.getElementById('no')!.onclick = guard(async () => {
    await bg('reject', { id });
    window.close();
  });
}

function guard(fn: () => Promise<void>) {
  return async () => {
    const err = document.getElementById('err');
    if (err) err.textContent = '';
    try {
      await fn();
    } catch (e) {
      if (err) err.textContent = (e as Error).message;
    }
  };
}
function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

render();
