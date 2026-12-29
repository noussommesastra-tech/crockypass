# CrockyPass

A simple, local, encrypted password manager for Windows, guarded by Croc Star the crocodile.

![CrockyPass showing a grid of saved Keepers](docs/assets/screens/07-grid.webp)

CrockyPass keeps your passwords in an encrypted vault on your own computer. There is no cloud, no email sign-up and no account on any server: the app never connects to the internet.

## Features

- **Keepers**: save a name, logo, username, password and notes for each login.
- **Local-only vaults**: each account is one encrypted file on this device. Several people can have separate accounts on the same PC.
- **Eggers**: group Keepers into Eggers by dragging one onto another, and share a whole Egger at once.
- **Crockstar Assistant** (optional): a small croc that floats over your other programs. Click it, type your Instant PIN and copy a username or password without opening the main window.
- **Copy safely**: copied usernames and passwords are cleared from the clipboard after 30 seconds.
- **Locks itself**: after 10 minutes without activity, and whenever Windows locks or goes to sleep. Press `Ctrl+L` to lock at any time.
- **Share with a `.crocky` file**: *Create Crocky* writes an encrypted copy of your Keepers that another person can load into their own account, or use to start a new one. Double-clicking a `.crocky` file opens it in CrockyPass.
- **Hidden from screen capture**: the installed app keeps its window out of screenshots and screen sharing.

## Download

Prebuilt Windows installers, when available, are on the [Releases](../../releases) page. You can also build CrockyPass yourself (see below).

## Security model

- Your master password and username are turned into a 256-bit key with **scrypt** (N = 2^17, r = 8, p = 1, about 128 MB of memory per guess), so guessing passwords is slow and expensive.
- The vault is compressed and encrypted with **ChaCha20-Poly1305** (RFC 8439), with a fresh random nonce on every save. The file header is authenticated too, so any change to the file is detected.
- No key or password is ever stored. The key exists only in memory while the vault is open and is wiped when it locks (if the optional Crockstar Assistant is on, the key stays in memory behind the Instant PIN until you quit CrockyPass). The Instant PIN is stored only as a salted hash inside the encrypted vault. **If you forget your master password, your vault cannot be recovered.**
- Vault file names are derived from a hash, so they don't reveal usernames. Saves are atomic and every file is read back and checked before it replaces the old one.
- The interface runs in a sandboxed renderer with context isolation and a strict Content Security Policy. All network requests are blocked.
- A `.crocky` share file carries its own random key, so it opens in any copy of CrockyPass without a password. Treat it like the passwords inside it, and only send it to people you trust.

Electron does not include ChaCha20-Poly1305, so CrockyPass ships its own pure-JavaScript implementation ([`src/main/chacha20poly1305.js`](src/main/chacha20poly1305.js)). It is checked against the RFC 8439 test vectors and against Node's native implementation by the test suite. CrockyPass has **not** had an independent security audit.

Vaults created by CrockyPass 1.0.0 (Blowfish) are still readable. They are upgraded to the current format the first time they open, and the original file is kept as a backup.

## Build from source

You need Windows and [Node.js](https://nodejs.org/) 22.12 or newer (tested with Node 24).

```powershell
npm ci          # install the exact dependencies
npm start       # run the app
npm test        # crypto and vault tests
npm run smoke   # end-to-end test that drives the real app window
npm run dist    # build the installer into dist/
```

`npm run dist:update` (after `npm run dist`) builds an update-only installer that backs up existing vaults before updating.

Vaults live in `%APPDATA%\crockypass\vaults`. The smoke test uses a throwaway data folder and never touches them.

## Project layout

| Path | What it is |
|---|---|
| `src/main/` | Electron main process: window, IPC, vault encryption (`vault.js`), ChaCha20-Poly1305 and the legacy Blowfish reader |
| `src/renderer/` | The interface: plain HTML, CSS and JavaScript, no framework |
| `scripts/` | Tests (`test-crypto.js`, `smoke.js`) and icon generators |
| `build/` | App and file icons, and the NSIS script for the update installer |
| `docs/` | Manual sources (`user-manual.html`, `brand-manual.html`), with artwork and screenshots in `docs/assets/` |
| `docs/CrockyPass-User-Manual-v1.1.0.pdf` | User manual |
| `docs/CrockyPass-Brand-Manual-v1.1.0.pdf` | Brand manual: how CrockyPass and Croc Star look and behave |

## License

[MIT](LICENSE) © 2026 ALBA Corp
