<p align="center">
  <a href="../../releases/latest"><img src="docs/assets/repo/release-1.1.0.png" alt="CrockyPass v1.1.0: it is here!!" width="100%"></a>
</p>

<p align="center">
  <a href="../../releases/latest"><img src="https://img.shields.io/github/v/release/noussommesastra-tech/crockypass?label=release&color=17a455&labelColor=0c2f1a" alt="Latest release"></a>
  <a href="../../releases"><img src="https://img.shields.io/github/downloads/noussommesastra-tech/crockypass/total?color=17a455&labelColor=0c2f1a" alt="Downloads"></a>
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-17a455?labelColor=0c2f1a" alt="Windows 10 and 11">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-17a455?labelColor=0c2f1a" alt="MIT license"></a>
</p>

<p align="center">
  <a href="../../releases/latest"><b>Download</b></a> ·
  <a href="docs/CrockyPass-User-Manual-v1.1.0.pdf">User manual</a> ·
  <a href="docs/CrockyPass-Brand-Manual-v1.1.0.pdf">Brand manual</a> ·
  <a href="#security-model">Security model</a> ·
  <a href="#build-from-source">Build from source</a>
</p>

# CrockyPass

A simple, local, encrypted password manager for Windows, guarded by Croc Star the crocodile.

<p align="center">
  <img src="docs/assets/repo/banner.png" alt="CrockyPass. Your passwords, guarded by Croc Star." width="100%">
</p>

CrockyPass keeps your passwords in an encrypted vault on your own computer. There is no cloud, no email sign-up and no account on any server: the app never connects to the internet.

<p align="center">
  <img src="docs/assets/screens/24-board.webp" alt="The CrockyPass board with two Eggers and two Keepers" width="88%">
</p>

## <img src="docs/assets/app-icon.png" width="26" align="top" alt=""> Features

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/screens/06-panel-filled.webp" alt="A Keeper being edited">
      <h3>Keepers</h3>
      Save a name, logo, username, password and notes for each login. Copied usernames and passwords are cleared from the clipboard after 30 seconds.
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/screens/26-egger-open.webp" alt="An open Egger showing the Keepers inside">
      <h3><img src="docs/assets/egg.webp" height="22" align="top" alt=""> Eggers</h3>
      Drag one Keeper onto another to group them into an Egger. Give it a name and a color, and share the whole Egger at once.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/screens/11-share.webp" alt="Creating a .crocky share file">
      <h3>Share with a <code>.crocky</code> file</h3>
      <i>Create Backup</i> writes an encrypted copy of your Keepers that another person can load into their own account, or use to start a new one. Double-clicking a <code>.crocky</code> file opens it in CrockyPass.
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/screens/32-settings.webp" alt="The Settings screen">
      <h3>Locks itself</h3>
      After 10 minutes without activity (1 to 40, or off, in Settings) and whenever Windows locks or goes to sleep. Press <kbd>Ctrl</kbd> + <kbd>L</kbd> to lock at any time.
    </td>
  </tr>
</table>

- **Local-only vaults**: each account is one encrypted file on this device. Several people can have separate accounts on the same PC.
- **Hidden from screen capture**: the installed app keeps its window out of screenshots and screen sharing.

### <img src="docs/assets/crockstar.webp" height="26" align="top" alt=""> Crockstar Assistant

An optional small croc that floats over your other programs. Click it, type your 4-digit Instant PIN and copy a username or password without opening the main window. Five wrong PINs and it asks for your master password again.

<p align="center">
  <img src="docs/assets/screens/41-crockstar-pin.png" alt="Crockstar asking for the Instant PIN" width="24%">
  <img src="docs/assets/screens/43-crockstar-list.png" alt="Crockstar listing Keepers" width="24%">
  <img src="docs/assets/screens/44-crockstar-search.png" alt="Searching in Crockstar" width="24%">
  <img src="docs/assets/screens/46-crockstar-groups.png" alt="Eggers in Crockstar" width="24%">
</p>

## Download

Get the latest Windows installer from the [Releases](../../releases/latest) page: **CrockyPass-Setup** for a new install, **CrockyPass-Update** to update an existing one (it backs up your vaults first). You can also build CrockyPass yourself (see below).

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

## Brand

Croc Star, the CrockyPass name and the artwork follow the [brand manual](docs/CrockyPass-Brand-Manual-v1.1.0.pdf). The banner and release images are generated by `docs/tools/make-repo-art.js`.

| Croc Mint | Swamp Green | Deep Green | Forest | Night Ink | Sunny Lime |
|:-:|:-:|:-:|:-:|:-:|:-:|
| ![#7FFFB6](https://img.shields.io/badge/-7FFFB6-7fffb6?style=flat-square) | ![#17A455](https://img.shields.io/badge/-17A455-17a455?style=flat-square) | ![#0E7A3C](https://img.shields.io/badge/-0E7A3C-0e7a3c?style=flat-square) | ![#0A5A2C](https://img.shields.io/badge/-0A5A2C-0a5a2c?style=flat-square) | ![#0C2F1A](https://img.shields.io/badge/-0C2F1A-0c2f1a?style=flat-square) | ![#D6F56B](https://img.shields.io/badge/-D6F56B-d6f56b?style=flat-square) |

## License

[MIT](LICENSE) © 2026 ALBA Corp

<p align="center"><img src="docs/assets/croc-head.svg" width="72" alt="Croc Star"></p>
